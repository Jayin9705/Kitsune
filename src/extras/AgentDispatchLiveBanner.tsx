/**
 * Live Multi-Agent Progress Dock for the Main Agent Chat Dialog.
 *
 * Mounted directly above the main chat composer in `vendor/renderer/assets/back-link-CjrrYOzb.js`.
 * Displays real-time worker execution status (active tool, elapsed time, changed files,
 * watchdog alerts, correction rounds) with 1-click "View Sub-session" and "Stop" controls.
 * Renders `null` when no delegated workers are currently running for this chat.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  formatDispatchModelLabel,
  type DispatchWatchdogAlert,
  type DispatchWorkerLiveProgress,
} from '../../shared/dispatch-types';
import { normalizeLocale, type ExtrasLocale } from './api';
import { DispatchRouteIcon, type NativeBrandIconComponent } from './AgentDispatchPicker';
import { agentDispatchApi, agentDispatchStore, getAgentDispatchSummary } from './agentDispatchStore';

export interface AgentDispatchLiveBannerProps {
  sessionKey?: string | null;
  agentId?: string | null;
  locale?: string;
  BrandIcon?: NativeBrandIconComponent;
  onOpenSession?: (sessionKey: string) => void;
  /** Optional polling interval override (ms) for testing. */
  pollIntervalMs?: number;
}

interface LiveBannerCopy {
  runningTitle: (n: number) => string;
  filesCount: (n: number) => string;
  toolsCount: (n: number) => string;
  openSubSession: string;
  stopWorker: string;
  stopping: string;
  expand: string;
  collapse: string;
  phaseWorking: string;
  correctionBadge: (n: number) => string;
  alerts: Record<DispatchWatchdogAlert, string>;
}

const LIVE_COPY: Record<ExtrasLocale, LiveBannerCopy> = {
  'zh-CN': {
    runningTitle: (n) => (n === 1 ? '协同执行中 · 1 个执行器' : `协同执行中 · ${n} 个执行器`),
    filesCount: (n) => `${n} 文件`,
    toolsCount: (n) => `${n} 步工具`,
    openSubSession: '查看子会话',
    stopWorker: '停止',
    stopping: '停止中…',
    expand: '展开进度',
    collapse: '收起进度',
    phaseWorking: '执行中…',
    correctionBadge: (n) => `纠偏 #${n}`,
    alerts: {
      stalled: '疑似停滞',
      blocked_interaction: '等待审批',
      error_loop: '连续出错',
      milestone: '巡检中',
    },
  },
  en: {
    runningTitle: (n) => (n === 1 ? 'Dispatch Running · 1 worker' : `Dispatch Running · ${n} workers`),
    filesCount: (n) => `${n} file${n === 1 ? '' : 's'}`,
    toolsCount: (n) => `${n} tool${n === 1 ? '' : 's'}`,
    openSubSession: 'View Sub-session',
    stopWorker: 'Stop',
    stopping: 'Stopping…',
    expand: 'Expand progress',
    collapse: 'Collapse progress',
    phaseWorking: 'Working…',
    correctionBadge: (n) => `Steer #${n}`,
    alerts: {
      stalled: 'Stalled',
      blocked_interaction: 'Needs Approval',
      error_loop: 'Error Loop',
      milestone: 'Check-in',
    },
  },
  ja: {
    runningTitle: (n) => `連携実行中 · ${n} 件の実行先`,
    filesCount: (n) => `${n} ファイル`,
    toolsCount: (n) => `${n} ステップ`,
    openSubSession: '子セッション',
    stopWorker: '停止',
    stopping: '停止中…',
    expand: '進捗を展開',
    collapse: '進捗を折りたたむ',
    phaseWorking: '実行中…',
    correctionBadge: (n) => `修正 #${n}`,
    alerts: {
      stalled: '停滞検知',
      blocked_interaction: '承認待ち',
      error_loop: '連続エラー',
      milestone: '定期確認',
    },
  },
};

function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return `${mins}m${String(secs).padStart(2, '0')}s`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h${String(remMins).padStart(2, '0')}m`;
}

function getAgentMonogram(agent: string): string {
  const clean = agent.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return (clean.slice(0, 2) || 'AI').padEnd(2, '·').slice(0, 2);
}

function describeWorkerStep(worker: DispatchWorkerLiveProgress, fallback: string): string {
  if (worker.pendingInteraction) {
    return worker.pendingInteraction;
  }
  if (worker.activeTool) {
    return worker.activeTool.summary
      ? `${worker.activeTool.name}: ${worker.activeTool.summary}`
      : worker.activeTool.name;
  }
  const lastTool = worker.recentTools[worker.recentTools.length - 1];
  if (lastTool) {
    return lastTool.summary ? `${lastTool.name}: ${lastTool.summary}` : lastTool.name;
  }
  if (worker.textPreview) {
    return worker.textPreview;
  }
  return fallback;
}

function ChevronIcon({ expanded }: { expanded: boolean }): React.ReactElement {
  return (
    <svg
      width={12}
      height={12}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`ad-live-chev${expanded ? ' is-open' : ''}`}
      aria-hidden="true"
    >
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

function ExternalIcon(): React.ReactElement {
  return (
    <svg
      width={11}
      height={11}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <path d="M15 3h6v6M10 14 21 3" />
    </svg>
  );
}

function StopIcon(): React.ReactElement {
  return (
    <svg
      width={10}
      height={10}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <rect x="5" y="5" width="14" height="14" rx="2.5" />
    </svg>
  );
}

export function AgentDispatchLiveBanner({
  sessionKey,
  agentId,
  locale,
  BrandIcon,
  onOpenSession,
  pollIntervalMs,
}: AgentDispatchLiveBannerProps): React.ReactElement | null {
  const loc = normalizeLocale(locale);
  const copy = LIVE_COPY[loc];

  const cleanKey = typeof sessionKey === 'string' && sessionKey.trim() ? sessionKey.trim() : null;
  const effectiveAgent = useMemo(() => {
    if (typeof agentId === 'string' && agentId.trim()) return agentId.trim();
    if (cleanKey && cleanKey.includes(':')) return cleanKey.split(':')[0];
    return '';
  }, [agentId, cleanKey]);

  const [storeSnap, setStoreSnap] = useState(() => agentDispatchStore.getSnapshot());
  const [workers, setWorkers] = useState<DispatchWorkerLiveProgress[]>([]);
  const [expanded, setExpanded] = useState(true);
  const [stoppingKeys, setStoppingKeys] = useState<Record<string, boolean>>({});
  const [nowTick, setNowTick] = useState(() => Date.now());
  const mountedRef = useRef(true);
  const runningCountRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    const off = agentDispatchStore.subscribe(() => {
      if (mountedRef.current) setStoreSnap(agentDispatchStore.getSnapshot());
    });
    setStoreSnap(agentDispatchStore.getSnapshot());
    void agentDispatchStore.load().catch(() => {});
    return () => {
      mountedRef.current = false;
      off();
    };
  }, []);

  const dispatchEnabled = useMemo(() => {
    if (!effectiveAgent) return true;
    if (!storeSnap.state) return true;
    const summary = getAgentDispatchSummary(storeSnap.state, effectiveAgent);
    if (summary.enabled) return true;
    // Also poll if store already knows a running worker for this session.
    return Boolean(
      cleanKey && storeSnap.state.workers.some((w) => w.parentSessionKey === cleanKey && w.status === 'running'),
    );
  }, [cleanKey, effectiveAgent, storeSnap.state]);

  const fetchProgress = useCallback(async () => {
    if (!cleanKey) return;
    try {
      const res = await agentDispatchApi.getProgress(cleanKey);
      if (!mountedRef.current) return;
      const running = res.workers.filter((w) => w.status === 'running');
      runningCountRef.current = running.length;
      setWorkers(running);
      setNowTick(Date.now());
    } catch {
      // keep silent; retry on next poll
    }
  }, [cleanKey]);

  useEffect(() => {
    if (!cleanKey || !dispatchEnabled) {
      setWorkers([]);
      runningCountRef.current = 0;
      return;
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const scheduleNext = () => {
      if (cancelled) return;
      const baseMs =
        typeof pollIntervalMs === 'number' && pollIntervalMs > 0
          ? pollIntervalMs
          : runningCountRef.current > 0
            ? 1500
            : 4000;
      timer = setTimeout(() => {
        if (cancelled) return;
        if (typeof document !== 'undefined' && document.hidden) {
          scheduleNext();
          return;
        }
        void fetchProgress().finally(scheduleNext);
      }, baseMs);
    };

    void fetchProgress().finally(scheduleNext);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [cleanKey, dispatchEnabled, fetchProgress, pollIntervalMs]);

  // Smooth 1s elapsed timer tick while workers are running.
  useEffect(() => {
    if (workers.length === 0) return;
    const id = setInterval(() => {
      if (mountedRef.current) setNowTick(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, [workers.length]);

  const handleStopWorker = useCallback(
    async (worker: DispatchWorkerLiveProgress) => {
      setStoppingKeys((prev) => ({ ...prev, [worker.workerSessionKey]: true }));
      try {
        const res = await agentDispatchApi.stopWorker({
          workerSessionKey: worker.workerSessionKey,
          parentSessionKey: cleanKey ?? undefined,
        });
        if (!mountedRef.current) return;
        const stillRunning = res.workers.filter((w) => w.status === 'running');
        runningCountRef.current = stillRunning.length;
        setWorkers(stillRunning);
      } catch {
        // ignore
      } finally {
        if (mountedRef.current) {
          setStoppingKeys((prev) => ({ ...prev, [worker.workerSessionKey]: false }));
        }
      }
    },
    [cleanKey],
  );

  if (!cleanKey || workers.length === 0) return null;

  const hasWarningAlert = workers.some(
    (w) => w.alert === 'stalled' || w.alert === 'blocked_interaction' || w.alert === 'error_loop',
  );
  const totalChangedFiles = workers.reduce((acc, w) => acc + w.changedFilesCount, 0);
  const primaryStep = describeWorkerStep(workers[0], copy.phaseWorking);

  return (
    <div
      className={`ad-live-dock${hasWarningAlert ? ' has-warn' : ''}${expanded ? ' is-open' : ''}`}
      data-kitsune-dispatch-live=""
      data-running-count={workers.length}
      role="status"
      aria-live="polite"
    >
      <div className="ad-live-hd">
        <button
          type="button"
          className="ad-live-toggle"
          aria-expanded={expanded}
          aria-label={expanded ? copy.collapse : copy.expand}
          onClick={() => setExpanded((v) => !v)}
        >
          <span className={`ad-live-dot${hasWarningAlert ? ' is-warn' : ''}`} aria-hidden="true" />
          <span className="ad-live-ico" aria-hidden="true">
            <DispatchRouteIcon size={12} />
          </span>
          <span className="ad-live-title">{copy.runningTitle(workers.length)}</span>
          {!expanded && (
            <span className="ad-live-summary" title={primaryStep}>
              {primaryStep}
            </span>
          )}
          <span className="ad-live-meta">
            {totalChangedFiles > 0 && (
              <span className="ad-live-chip">{copy.filesCount(totalChangedFiles)}</span>
            )}
            <ChevronIcon expanded={expanded} />
          </span>
        </button>
      </div>

      {expanded && (
        <div className="ad-live-list">
          {workers.map((w) => {
            const isStopping = Boolean(stoppingKeys[w.workerSessionKey]);
            const modelLabel = formatDispatchModelLabel(w.workerModel);
            const liveElapsed =
              w.startedAt > 0 ? Math.max(w.elapsedMs, nowTick - w.startedAt) : w.elapsedMs;
            const stepText = describeWorkerStep(w, copy.phaseWorking);
            const isWarn =
              w.alert === 'stalled' || w.alert === 'blocked_interaction' || w.alert === 'error_loop';

            return (
              <div
                key={w.workerSessionKey}
                className={`ad-live-row${isWarn ? ' is-warn' : ''}`}
                data-dispatch-live-worker={w.workerSessionKey}
              >
                <div className="ad-live-row-main">
                  <div className="ad-live-row-top">
                    <span className="ad-live-brand" aria-hidden="true">
                      {BrandIcon ? (
                        <BrandIcon brand={w.workerAgent} size={13} />
                      ) : (
                        <span className="ad-live-monogram">{getAgentMonogram(w.workerAgent)}</span>
                      )}
                    </span>
                    <span className="ad-live-alias" title={w.targetAlias}>
                      {w.targetAlias}
                    </span>
                    {modelLabel && (
                      <span className="ad-live-model" title={modelLabel}>
                        {modelLabel}
                      </span>
                    )}
                    {w.alert && (
                      <span
                        className={`ad-live-alert${isWarn ? ' is-warn' : ' is-info'}`}
                        title={w.alertDetail ?? copy.alerts[w.alert]}
                        data-dispatch-live-alert={w.alert}
                      >
                        {copy.alerts[w.alert]}
                      </span>
                    )}
                    {w.correctionRounds > 0 && (
                      <span className="ad-live-corr">{copy.correctionBadge(w.correctionRounds)}</span>
                    )}
                    <span className="ad-live-dur">{formatElapsed(liveElapsed)}</span>
                  </div>

                  <div className="ad-live-row-step" title={stepText}>
                    <span className="ad-live-step-txt">{stepText}</span>
                    <span className="ad-live-row-stats">
                      {w.toolCallCount > 0 && <span>{copy.toolsCount(w.toolCallCount)}</span>}
                      {w.changedFilesCount > 0 && <span>{copy.filesCount(w.changedFilesCount)}</span>}
                    </span>
                  </div>
                </div>

                <div className="ad-live-row-acts">
                  {onOpenSession && (
                    <button
                      type="button"
                      className="ad-live-btn"
                      data-dispatch-live-open={w.workerSessionKey}
                      title={copy.openSubSession}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        onOpenSession(w.workerSessionKey);
                      }}
                    >
                      <ExternalIcon />
                      <span>{copy.openSubSession}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="ad-live-btn is-danger"
                    data-dispatch-live-stop={w.workerSessionKey}
                    disabled={isStopping}
                    title={copy.stopWorker}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      void handleStopWorker(w);
                    }}
                  >
                    <StopIcon />
                    <span>{isStopping ? copy.stopping : copy.stopWorker}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
