/**
 * Overlays & Drawers for Kitsune Work Log:
 * - WorklogMarkdown (native Kitsune Markdown wrapper + clean fallback renderer)
 * - AddEntryModal (manual entry creation)
 * - BackfillDrawer (recent sessions scanner & batch/single summarization)
 * - DigestModal (date-range summary / weekly report generator)
 * - ActivityDrawer (background auto/manual summarization audit log + force retry)
 */

import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  WorklogActivityItem,
  WorklogActivityStatus,
  WorklogDigestResult,
  WorklogSessionCandidate,
} from '../../../shared/worklog-types';
import { copyTextToClipboard, revealPathInExplorer, worklogApi } from '../api';
import {
  fmt,
  formatDurationMs,
  formatShortTimestamp,
  formatTodayIso,
  getDict,
  getPresetRange,
} from '../i18n';
import {
  basenameOfPath,
  getModuleColor,
  resolveEffectiveSettings,
  sameWorkspacePath,
  useWorklogStore,
  worklogStore,
} from '../store';
import {
  IconActivity,
  IconAlertCircle,
  IconArrowUpRight,
  IconBarChart,
  IconCheck,
  IconCheckCircle,
  IconClock,
  IconCopy,
  IconExternalLink,
  IconFileText,
  IconHistory,
  IconLoader,
  IconMinusCircle,
  IconPlus,
  IconRefresh,
  IconSave,
  IconSparkles,
  IconX,
} from './Icons';

export type HostMarkdownComponent = React.ComponentType<{
  text: string;
  className?: string;
  dense?: boolean;
}>;

/**
 * Renders inline Markdown fragments (bold, inline code, links) safely without innerHTML.
 */
function renderInlineMd(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\[([^\]]+)\]\((https?:\/\/[^)]+)\))/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null = pattern.exec(text);
  let key = 0;

  while (match !== null) {
    if (match.index > lastIdx) {
      nodes.push(text.slice(lastIdx, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code key={key++} className="wl-md-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (match[2] && match[3]) {
      nodes.push(
        <a key={key++} href={match[3]} target="_blank" rel="noreferrer" className="wl-md-link">
          {match[2]}
        </a>,
      );
    }
    lastIdx = match.index + token.length;
    match = pattern.exec(text);
  }
  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx));
  }
  return nodes;
}

/**
 * Clean fallback Markdown renderer used only if Kitsune's native Markdown component is unavailable.
 */
function FallbackMarkdown({ text, className }: { text: string; className?: string }): React.ReactElement {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <pre key={key++} className="wl-md-pre">
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // Headings
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = renderInlineMd(headingMatch[2]);
      if (level === 1) blocks.push(<h1 key={key++}>{content}</h1>);
      else if (level === 2) blocks.push(<h2 key={key++}>{content}</h2>);
      else if (level === 3) blocks.push(<h3 key={key++}>{content}</h3>);
      else blocks.push(<h4 key={key++}>{content}</h4>);
      i += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('> ')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('> ')) {
        quoteLines.push(lines[i].trim().slice(2));
        i += 1;
      }
      blocks.push(<blockquote key={key++}>{renderInlineMd(quoteLines.join(' '))}</blockquote>);
      continue;
    }

    // Horizontal rule
    if (/^---+$/.test(trimmed)) {
      blocks.push(<hr key={key++} />);
      i += 1;
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: React.ReactNode[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const rawItem = lines[i];
        const indent = rawItem.search(/\S/);
        const itemText = rawItem.replace(/^\s*[-*+]\s+/, '').replace(/<!--.*?-->/g, '').trim();
        items.push(
          <li key={items.length} className={indent >= 2 ? 'wl-md-li-nested' : undefined}>
            {renderInlineMd(itemText)}
          </li>,
        );
        i += 1;
      }
      blocks.push(<ul key={key++}>{items}</ul>);
      continue;
    }

    // Paragraph
    const paraLines: string[] = [trimmed];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4}\s+|[-*+]\s+|>\s+|```|---+$)/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(<p key={key++}>{renderInlineMd(paraLines.join(' '))}</p>);
  }

  return <div className={`wl-md-fallback ${className || ''}`.trim()}>{blocks}</div>;
}

export function WorklogMarkdown({
  text,
  Markdown,
  className,
  dense,
}: {
  text: string;
  Markdown?: HostMarkdownComponent;
  className?: string;
  dense?: boolean;
}): React.ReactElement {
  if (Markdown) {
    return (
      <div className={`wl-md-host ${className || ''}`.trim()}>
        <Markdown text={text} dense={dense} />
      </div>
    );
  }
  return <FallbackMarkdown text={text} className={className} />;
}

/* ============================================================================
 * 1. AddEntryModal
 * ========================================================================== */

export function AddEntryModal(): React.ReactElement | null {
  const state = useWorklogStore();
  const dict = getDict(state.locale);
  const open = state.addEntryModalOpen;

  const defaultWs =
    state.selectedWorkspace ||
    state.selectedDocWorkspace ||
    state.workspaces[0]?.workspacePath ||
    '';

  const [workspacePath, setWorkspacePath] = useState(defaultWs);
  const [date, setDate] = useState(state.selectedDate || formatTodayIso());
  const [moduleName, setModuleName] = useState('');
  const [title, setTitle] = useState('');
  const [bulletsText, setBulletsText] = useState('');
  const [filesText, setFilesText] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const effectiveSettings = useMemo(
    () => resolveEffectiveSettings(state.config, workspacePath || null),
    [state.config, workspacePath],
  );

  useEffect(() => {
    if (!open) return;
    const targetWs =
      state.selectedWorkspace ||
      state.selectedDocWorkspace ||
      state.workspaces[0]?.workspacePath ||
      '';
    setWorkspacePath(targetWs);
    setDate(state.selectedDate || formatTodayIso());
    const eff = resolveEffectiveSettings(state.config, targetWs || null);
    setModuleName(eff.modules[0]?.name || '');
    setTitle('');
    setBulletsText('');
    setFilesText('');
    // Only on open: background refreshes replace `state.workspaces` and would wipe what the user typed
  }, [open]);

  useEffect(() => {
    if (open && !workspacePath && defaultWs) setWorkspacePath(defaultWs);
  }, [open, workspacePath, defaultWs]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') worklogStore.closeAddEntry();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspacePath || !title.trim()) return;
    setSubmitting(true);
    try {
      const bullets = bulletsText
        .split('\n')
        .map((s) => s.replace(/^[-*•]\s*/, '').trim())
        .filter(Boolean);
      const files = filesText
        .split(/[\n,，]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const ok = await worklogStore.addManualEntry({
        workspacePath,
        date: date || formatTodayIso(),
        module: moduleName || effectiveSettings.modules[0]?.name || '其他变更',
        title: title.trim(),
        bullets,
        files,
      });
      if (ok) {
        worklogStore.closeAddEntry();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const modal = (
    <div
      className="wl-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) worklogStore.closeAddEntry();
      }}
    >
      <form className="wl-modal wl-modal-md" role="dialog" aria-modal="true" onSubmit={(e) => void handleSubmit(e)}>
        <div className="wl-modal-head">
          <div className="wl-modal-title-row">
            <IconPlus size={16} />
            <h3>{dict.addEntryTitle}</h3>
          </div>
          <button
            type="button"
            className="wl-icon-btn"
            onClick={() => worklogStore.closeAddEntry()}
            aria-label={dict.close}
          >
            <IconX size={16} />
          </button>
        </div>

        <div className="wl-modal-body wl-form-stack">
          <div className="wl-grid-2">
            <div className="wl-field-group">
              <label className="wl-field-label" htmlFor="wl-add-ws">
                {dict.targetWorkspace}
              </label>
              <select
                id="wl-add-ws"
                className="wl-select"
                value={workspacePath}
                onChange={(e) => setWorkspacePath(e.target.value)}
                required
              >
                {state.workspaces.map((ws) => (
                  <option key={ws.workspacePath} value={ws.workspacePath}>
                    {ws.displayName || basenameOfPath(ws.workspacePath)}
                  </option>
                ))}
              </select>
            </div>

            <div className="wl-field-group">
              <label className="wl-field-label" htmlFor="wl-add-date">
                {dict.entryDate}
              </label>
              <input
                id="wl-add-date"
                type="date"
                className="wl-input"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                required
              />
            </div>
          </div>

          <div className="wl-field-group">
            <label className="wl-field-label">{dict.entryModule}</label>
            <div className="wl-chip-grid">
              {effectiveSettings.modules.map((mod) => {
                const active = moduleName === mod.name;
                return (
                  <button
                    key={mod.id || mod.name}
                    type="button"
                    className="wl-chip"
                    data-active={active ? 'true' : undefined}
                    onClick={() => setModuleName(mod.name)}
                  >
                    <span
                      className="wl-mod-dot"
                      style={{ backgroundColor: getModuleColor(mod.name, effectiveSettings.modules) }}
                    />
                    <span>{mod.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="wl-field-group">
            <label className="wl-field-label" htmlFor="wl-add-title">
              {dict.entryTitleLabel}
            </label>
            <input
              id="wl-add-title"
              type="text"
              className="wl-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={dict.entryTitlePlaceholder}
              autoFocus
              required
            />
          </div>

          <div className="wl-field-group">
            <label className="wl-field-label" htmlFor="wl-add-bullets">
              {dict.entryBulletsLabel}
            </label>
            <textarea
              id="wl-add-bullets"
              className="wl-textarea"
              rows={3}
              value={bulletsText}
              onChange={(e) => setBulletsText(e.target.value)}
              placeholder={dict.entryBulletsPlaceholder}
            />
          </div>

          <div className="wl-field-group">
            <label className="wl-field-label" htmlFor="wl-add-files">
              {dict.entryFilesLabel}
            </label>
            <input
              id="wl-add-files"
              type="text"
              className="wl-input wl-mono"
              value={filesText}
              onChange={(e) => setFilesText(e.target.value)}
              placeholder={dict.entryFilesPlaceholder}
            />
          </div>
        </div>

        <div className="wl-modal-foot">
          <button
            type="button"
            className="wl-btn wl-btn-ghost"
            onClick={() => worklogStore.closeAddEntry()}
          >
            {dict.cancel}
          </button>
          <button
            type="submit"
            className="wl-btn wl-btn-primary"
            disabled={submitting || !workspacePath || !title.trim()}
          >
            {submitting && <IconLoader size={14} />}
            <span>{dict.submitEntry}</span>
          </button>
        </div>
      </form>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
}

/* ============================================================================
 * 2. BackfillDrawer
 * ========================================================================== */

export function BackfillDrawer(): React.ReactElement | null {
  const state = useWorklogStore();
  const dict = getDict(state.locale);
  const open = state.backfillDrawerOpen;

  const [targetWs, setTargetWs] = useState(
    state.selectedWorkspace || state.selectedDocWorkspace || state.workspaces[0]?.workspacePath || '',
  );
  const [sessions, setSessions] = useState<WorklogSessionCandidate[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Record<string, boolean>>({});
  const [forceOverwrite, setForceOverwrite] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [summaryBanner, setSummaryBanner] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const nextWs =
      state.selectedWorkspace ||
      state.selectedDocWorkspace ||
      state.workspaces[0]?.workspacePath ||
      '';
    setTargetWs(nextWs);
    setSummaryBanner(null);
    setSelectedKeys({});
    // Only on open: a background refresh must not clear the result banner or the selection
  }, [open]);

  const fallbackWs = state.workspaces[0]?.workspacePath || '';
  useEffect(() => {
    if (open && !targetWs && fallbackWs) setTargetWs(fallbackWs);
  }, [open, targetWs, fallbackWs]);

  const fetchSessions = async (ws: string) => {
    if (!ws) {
      setSessions([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await worklogApi.getSessions(ws, 50);
      setSessions(res.sessions || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : dict.unknownError);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open || !targetWs) return;
    void fetchSessions(targetWs);
  }, [open, targetWs]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') worklogStore.closeBackfill();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  const checkedList = Object.entries(selectedKeys)
    .filter(([, v]) => v)
    .map(([k]) => k);

  const toggleKey = (key: string) => {
    setSelectedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleSingleSummarize = async (s: WorklogSessionCandidate) => {
    if (!targetWs) return;
    setBusyKey(s.sessionKey);
    setSummaryBanner(null);
    try {
      const res = await worklogApi.summarizeSession({
        workspacePath: targetWs,
        sessionKey: s.sessionKey,
        force: s.status !== 'pending' || forceOverwrite,
      });
      await worklogStore.refreshState({ reloadCurrentDoc: true, silent: true });
      if (res.doc?.date) {
        void worklogStore.selectDate(res.doc.workspacePath || targetWs, res.doc.date);
      }
      if (res.status === 'logged') {
        worklogStore.showToast('ok', `${dict.statusLogged}: ${res.entry?.title || s.title}`);
      } else if (res.status === 'skipped') {
        worklogStore.showToast('info', `${dict.statusSkipped}: ${res.reason || s.title}`);
      } else {
        worklogStore.showToast('err', res.reason || dict.unknownError);
      }
      await fetchSessions(targetWs);
    } catch (err) {
      worklogStore.showToast('err', err instanceof Error ? err.message : dict.unknownError);
    } finally {
      setBusyKey(null);
    }
  };

  const handleBatchBackfill = async (opts: { sessionKeys?: string[]; days?: number }) => {
    if (!targetWs) return;
    setBatchBusy(true);
    setSummaryBanner(null);
    try {
      const res = await worklogApi.backfillSessions({
        workspacePath: targetWs,
        sessionKeys: opts.sessionKeys,
        days: opts.days,
        force: forceOverwrite,
      });
      const msg = fmt(dict.backfillDoneSummary, {
        logged: res.logged,
        skipped: res.skipped,
        failed: res.failed,
      });
      setSummaryBanner(msg);
      worklogStore.showToast(res.failed > 0 && res.logged === 0 ? 'err' : 'ok', msg);
      setSelectedKeys({});
      await worklogStore.refreshState({ reloadCurrentDoc: true, silent: true });
      await fetchSessions(targetWs);
    } catch (err) {
      worklogStore.showToast('err', err instanceof Error ? err.message : dict.unknownError);
    } finally {
      setBatchBusy(false);
    }
  };

  const drawer = (
    <div
      className="wl-overlay wl-overlay-drawer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) worklogStore.closeBackfill();
      }}
    >
      <div className="wl-drawer" role="dialog" aria-modal="true" aria-label={dict.backfillTitle}>
        <div className="wl-modal-head">
          <div className="wl-modal-title-row">
            <IconHistory size={16} />
            <h3>{dict.backfillTitle}</h3>
          </div>
          <div className="wl-inline-actions">
            <button
              type="button"
              className="wl-icon-btn"
              disabled={loading || !targetWs}
              onClick={() => void fetchSessions(targetWs)}
              title={dict.refresh}
            >
              <IconRefresh size={14} className={loading ? 'wl-spin' : undefined} />
            </button>
            <button
              type="button"
              className="wl-icon-btn"
              onClick={() => worklogStore.closeBackfill()}
              aria-label={dict.close}
            >
              <IconX size={16} />
            </button>
          </div>
        </div>

        <div className="wl-drawer-sub">
          <p className="wl-field-desc">{dict.backfillDesc}</p>
          <div className="wl-drawer-controls">
            <select
              className="wl-select wl-select-sm"
              value={targetWs}
              onChange={(e) => setTargetWs(e.target.value)}
            >
              {state.workspaces.map((ws) => (
                <option key={ws.workspacePath} value={ws.workspacePath}>
                  {ws.displayName || basenameOfPath(ws.workspacePath)}
                </option>
              ))}
            </select>
          </div>

          <div className="wl-drawer-action-row">
            <button
              type="button"
              className="wl-btn wl-btn-primary wl-btn-sm"
              disabled={batchBusy || !targetWs}
              onClick={() => void handleBatchBackfill({ days: 1 })}
            >
              {batchBusy ? <IconLoader size={13} /> : <IconSparkles size={13} />}
              <span>{dict.scanToday}</span>
            </button>
            <button
              type="button"
              className="wl-btn wl-btn-secondary wl-btn-sm"
              disabled={batchBusy || checkedList.length === 0 || !targetWs}
              onClick={() => void handleBatchBackfill({ sessionKeys: checkedList })}
            >
              <span>{fmt(dict.summarizeSelected, { count: checkedList.length })}</span>
            </button>
          </div>

          <label className="wl-checkbox-row">
            <input
              type="checkbox"
              checked={forceOverwrite}
              onChange={(e) => setForceOverwrite(e.target.checked)}
            />
            <span>{dict.forceOverwrite}</span>
          </label>

          {summaryBanner && <div className="wl-info-banner">{summaryBanner}</div>}
        </div>

        <div className="wl-drawer-body">
          {!targetWs ? (
            <div className="wl-drawer-empty">{dict.selectWorkspaceFirst}</div>
          ) : loading && sessions.length === 0 ? (
            <div className="wl-drawer-empty">
              <IconLoader size={18} />
              <span>{dict.loading}</span>
            </div>
          ) : error ? (
            <div className="wl-drawer-empty wl-text-err">{error}</div>
          ) : sessions.length === 0 ? (
            <div className="wl-drawer-empty">{dict.noSessionsFound}</div>
          ) : (
            <div className="wl-session-list">
              {sessions.map((s) => {
                const isBusy = busyKey === s.sessionKey;
                const badgeClass =
                  s.status === 'logged'
                    ? 'wl-badge wl-badge-ok'
                    : s.status === 'skipped'
                      ? 'wl-badge wl-badge-muted'
                      : 'wl-badge wl-badge-info';
                const badgeLabel =
                  s.status === 'logged'
                    ? dict.sessionLogged
                    : s.status === 'skipped'
                      ? dict.sessionSkipped
                      : dict.sessionPending;
                return (
                  <div key={s.sessionKey} className="wl-session-row">
                    <input
                      type="checkbox"
                      className="wl-session-check"
                      checked={!!selectedKeys[s.sessionKey]}
                      onChange={() => toggleKey(s.sessionKey)}
                    />
                    <div className="wl-session-main">
                      <div className="wl-session-head">
                        <span className="wl-session-title" title={s.title}>
                          {s.title || s.sessionId}
                        </span>
                        <span className={badgeClass}>{badgeLabel}</span>
                      </div>
                      {s.preview && <div className="wl-session-preview">{s.preview}</div>}
                      <div className="wl-session-meta">
                        <span>{s.agent}</span>
                        <span>·</span>
                        <span>{formatShortTimestamp(s.updatedAt)}</span>
                        {s.lastDate && (
                          <>
                            <span>·</span>
                            <span>{s.lastDate}</span>
                          </>
                        )}
                        {s.lastModule && (
                          <>
                            <span>·</span>
                            <span>{s.lastModule}</span>
                          </>
                        )}
                      </div>
                      {s.lastReason && s.status === 'skipped' && (
                        <div className="wl-session-reason">{s.lastReason}</div>
                      )}
                    </div>
                    <button
                      type="button"
                      className="wl-btn wl-btn-secondary wl-btn-xs"
                      disabled={isBusy || batchBusy}
                      onClick={() => void handleSingleSummarize(s)}
                    >
                      {isBusy ? <IconLoader size={12} /> : null}
                      <span>{s.status === 'pending' ? dict.summarizeNow : dict.resummarize}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(drawer, document.body) : drawer;
}

/* ============================================================================
 * 3. DigestModal
 * ========================================================================== */

export function DigestModal({ Markdown }: { Markdown?: HostMarkdownComponent }): React.ReactElement | null {
  const state = useWorklogStore();
  const dict = getDict(state.locale);
  const open = state.digestModalOpen;

  const [targetWs, setTargetWs] = useState(
    state.selectedWorkspace || state.selectedDocWorkspace || state.workspaces[0]?.workspacePath || '',
  );
  const [preset, setPreset] = useState<'week' | 'last7' | 'month' | 'custom'>('week');
  const [fromDate, setFromDate] = useState(() => getPresetRange('week').fromDate);
  const [toDate, setToDate] = useState(() => getPresetRange('week').toDate);
  const [polish, setPolish] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [savingFile, setSavingFile] = useState(false);
  const [result, setResult] = useState<WorklogDigestResult | null>(null);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    const nextWs =
      state.selectedWorkspace ||
      state.selectedDocWorkspace ||
      state.workspaces[0]?.workspacePath ||
      '';
    setTargetWs(nextWs);
    const rng = getPresetRange('week');
    setPreset('week');
    setFromDate(rng.fromDate);
    setToDate(rng.toDate);
    setResult(null);
    setSavedPath(null);
    // Only on open: a background refresh must not discard a generated report
  }, [open]);

  const fallbackWs = state.workspaces[0]?.workspacePath || '';
  useEffect(() => {
    if (open && !targetWs && fallbackWs) setTargetWs(fallbackWs);
  }, [open, targetWs, fallbackWs]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') worklogStore.closeDigest();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  const applyPreset = (p: 'week' | 'last7' | 'month') => {
    const rng = getPresetRange(p);
    setPreset(p);
    setFromDate(rng.fromDate);
    setToDate(rng.toDate);
  };

  const handleGenerate = async (saveAsFile = false) => {
    if (!targetWs || !fromDate || !toDate) return;
    if (saveAsFile) setSavingFile(true);
    else setGenerating(true);
    try {
      const res = await worklogApi.generateDigest({
        workspacePath: targetWs,
        fromDate,
        toDate,
        polish,
        saveAsFile,
      });
      setResult(res.digest);
      if (res.savedPath) {
        setSavedPath(res.savedPath);
        worklogStore.showToast('ok', fmt(dict.digestSavedToast, { path: res.savedPath }));
      }
    } catch (err) {
      worklogStore.showToast('err', err instanceof Error ? err.message : dict.unknownError);
    } finally {
      setGenerating(false);
      setSavingFile(false);
    }
  };

  const handleCopy = async () => {
    if (!result?.markdown) return;
    const ok = await copyTextToClipboard(result.markdown);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  const modal = (
    <div
      className="wl-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) worklogStore.closeDigest();
      }}
    >
      <div className="wl-modal wl-modal-lg" role="dialog" aria-modal="true" aria-label={dict.digestTitle}>
        <div className="wl-modal-head">
          <div className="wl-modal-title-row">
            <IconBarChart size={16} />
            <h3>{dict.digestTitle}</h3>
          </div>
          <button
            type="button"
            className="wl-icon-btn"
            onClick={() => worklogStore.closeDigest()}
            aria-label={dict.close}
          >
            <IconX size={16} />
          </button>
        </div>

        <div className="wl-modal-body wl-digest-body">
          <p className="wl-field-desc">{dict.digestDesc}</p>

          <div className="wl-digest-controls">
            <div className="wl-digest-row">
              <select
                className="wl-select wl-select-sm"
                value={targetWs}
                onChange={(e) => setTargetWs(e.target.value)}
              >
                {state.workspaces.map((ws) => (
                  <option key={ws.workspacePath} value={ws.workspacePath}>
                    {ws.displayName || basenameOfPath(ws.workspacePath)}
                  </option>
                ))}
              </select>

              <div className="wl-seg">
                {(
                  [
                    ['week', dict.rangeThisWeek],
                    ['last7', dict.rangeLast7Days],
                    ['month', dict.rangeThisMonth],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className="wl-seg-btn"
                    data-active={preset === key ? 'true' : undefined}
                    onClick={() => applyPreset(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="wl-digest-row">
              <div className="wl-date-range">
                <input
                  type="date"
                  className="wl-input wl-input-sm"
                  value={fromDate}
                  aria-label={dict.fromDate}
                  onChange={(e) => {
                    setPreset('custom');
                    setFromDate(e.target.value);
                  }}
                />
                <span className="wl-date-sep">→</span>
                <input
                  type="date"
                  className="wl-input wl-input-sm"
                  value={toDate}
                  aria-label={dict.toDate}
                  onChange={(e) => {
                    setPreset('custom');
                    setToDate(e.target.value);
                  }}
                />
              </div>

              <label className="wl-checkbox-row">
                <input
                  type="checkbox"
                  checked={polish}
                  onChange={(e) => setPolish(e.target.checked)}
                />
                <span>{dict.polishWithModel}</span>
              </label>

              <button
                type="button"
                className="wl-btn wl-btn-primary wl-btn-sm"
                disabled={generating || !targetWs}
                onClick={() => void handleGenerate(false)}
              >
                {generating ? <IconLoader size={13} /> : <IconSparkles size={13} />}
                <span>{generating ? dict.generatingDigest : dict.generateDigest}</span>
              </button>
            </div>
          </div>

          {result && (
            <div className="wl-digest-result">
              <div className="wl-digest-stats-bar">
                <span>{fmt(dict.digestStats, { days: result.daysCount, entries: result.entriesCount })}</span>
                <div className="wl-digest-mod-pills">
                  {result.modules.map((m) => (
                    <span key={m.name} className="wl-badge wl-badge-muted">
                      {m.name} ({m.count})
                    </span>
                  ))}
                  {result.polishedBy && (
                    <span className="wl-badge wl-badge-accent">
                      {fmt(dict.polishedBy, { model: result.polishedBy })}
                    </span>
                  )}
                </div>
              </div>

              {result.entriesCount === 0 ? (
                <div className="wl-drawer-empty">{dict.digestEmpty}</div>
              ) : (
                <div className="wl-digest-preview">
                  <WorklogMarkdown text={result.markdown} Markdown={Markdown} />
                </div>
              )}
            </div>
          )}
        </div>

        <div className="wl-modal-foot wl-modal-foot-between">
          <div>
            {savedPath && (
              <button
                type="button"
                className="wl-link-btn"
                onClick={() => void revealPathInExplorer(savedPath)}
              >
                <IconExternalLink size={13} />
                <span>{dict.revealFile}</span>
              </button>
            )}
          </div>
          <div className="wl-inline-actions">
            {result && result.entriesCount > 0 && (
              <>
                <button
                  type="button"
                  className="wl-btn wl-btn-secondary wl-btn-sm"
                  onClick={() => void handleCopy()}
                >
                  {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
                  <span>{copied ? dict.copied : dict.copyMd}</span>
                </button>
                <button
                  type="button"
                  className="wl-btn wl-btn-secondary wl-btn-sm"
                  disabled={savingFile}
                  onClick={() => void handleGenerate(true)}
                >
                  {savingFile ? <IconLoader size={13} /> : <IconSave size={13} />}
                  <span>{dict.saveToLogsDir}</span>
                </button>
              </>
            )}
            <button
              type="button"
              className="wl-btn wl-btn-ghost wl-btn-sm"
              onClick={() => worklogStore.closeDigest()}
            >
              {dict.close}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
}

/* ============================================================================
 * 4. ActivityDrawer
 * ========================================================================== */

export function ActivityDrawer(): React.ReactElement | null {
  const state = useWorklogStore();
  const dict = getDict(state.locale);
  const open = state.activityDrawerOpen;

  const [items, setItems] = useState<WorklogActivityItem[]>(state.recentActivity);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<'all' | WorklogActivityStatus>('all');
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const loadActivity = async () => {
    setLoading(true);
    try {
      const res = await worklogApi.getActivity(state.selectedWorkspace || undefined, 80);
      setItems(res.items || []);
    } catch {
      setItems(state.recentActivity);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    void loadActivity();
  }, [open, state.selectedWorkspace]);

  useEffect(() => {
    if (open) {
      setItems(state.recentActivity);
    }
  }, [state.recentActivity, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') worklogStore.closeActivity();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  const filteredItems = items.filter((item) => {
    if (state.selectedWorkspace && !sameWorkspacePath(item.workspacePath, state.selectedWorkspace)) {
      return false;
    }
    if (filter !== 'all' && item.status !== filter) return false;
    return true;
  });

  const handleForceRetry = async (item: WorklogActivityItem) => {
    if (!item.sessionKey || !item.workspacePath) return;
    setRetryingId(item.id);
    try {
      const res = await worklogApi.summarizeSession({
        workspacePath: item.workspacePath,
        sessionKey: item.sessionKey,
        force: true,
      });
      await worklogStore.refreshState({ reloadCurrentDoc: true, silent: true });
      await loadActivity();
      if (res.status === 'logged') {
        worklogStore.showToast('ok', `${dict.statusLogged}: ${res.entry?.title || item.sessionTitle || ''}`);
      } else if (res.status === 'skipped') {
        worklogStore.showToast('info', `${dict.statusSkipped}: ${res.reason || ''}`);
      } else {
        worklogStore.showToast('err', res.reason || dict.unknownError);
      }
    } catch (err) {
      worklogStore.showToast('err', err instanceof Error ? err.message : dict.unknownError);
    } finally {
      setRetryingId(null);
    }
  };

  const triggerLabel = (t: WorklogActivityItem['trigger']): string => {
    if (t === 'auto') return dict.triggerAuto;
    if (t === 'manual') return dict.triggerManual;
    if (t === 'backfill') return dict.triggerBackfill;
    return dict.triggerTest;
  };

  const renderStatusBadge = (status: WorklogActivityStatus) => {
    if (status === 'logged') {
      return (
        <span className="wl-badge wl-badge-ok">
          <IconCheckCircle size={11} />
          {dict.statusLogged}
        </span>
      );
    }
    if (status === 'failed') {
      return (
        <span className="wl-badge wl-badge-err">
          <IconAlertCircle size={11} />
          {dict.statusFailed}
        </span>
      );
    }
    if (status === 'running') {
      return (
        <span className="wl-badge wl-badge-info">
          <IconLoader size={11} />
          {dict.statusActive}
        </span>
      );
    }
    return (
      <span className="wl-badge wl-badge-muted">
        <IconMinusCircle size={11} />
        {dict.statusSkipped}
      </span>
    );
  };

  const drawer = (
    <div
      className="wl-overlay wl-overlay-drawer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) worklogStore.closeActivity();
      }}
    >
      <div className="wl-drawer" role="dialog" aria-modal="true" aria-label={dict.activityTitle}>
        <div className="wl-modal-head">
          <div className="wl-modal-title-row">
            <IconActivity size={16} />
            <h3>{dict.activityTitle}</h3>
            {state.activeJobs > 0 && (
              <span className="wl-badge wl-badge-info">
                <IconLoader size={11} />
                {state.activeJobs}
              </span>
            )}
          </div>
          <div className="wl-inline-actions">
            <button
              type="button"
              className="wl-icon-btn"
              disabled={loading}
              onClick={() => void loadActivity()}
              title={dict.refresh}
            >
              <IconRefresh size={14} className={loading ? 'wl-spin' : undefined} />
            </button>
            <button
              type="button"
              className="wl-icon-btn"
              onClick={() => worklogStore.closeActivity()}
              aria-label={dict.close}
            >
              <IconX size={16} />
            </button>
          </div>
        </div>

        <div className="wl-drawer-sub">
          <p className="wl-field-desc">{dict.activityDesc}</p>
          <div className="wl-chip-grid">
            {(
              [
                ['all', dict.filterAll],
                ['logged', dict.statusLogged],
                ['skipped', dict.statusSkipped],
                ['failed', dict.statusFailed],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className="wl-chip wl-chip-sm"
                data-active={filter === k ? 'true' : undefined}
                onClick={() => setFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="wl-drawer-body">
          {filteredItems.length === 0 ? (
            <div className="wl-drawer-empty">{dict.noActivityYet}</div>
          ) : (
            <div className="wl-activity-list">
              {filteredItems.map((item) => {
                const canRetry =
                  !!item.sessionKey &&
                  !!item.workspacePath &&
                  (item.status === 'skipped' || item.status === 'failed');
                const isRetrying = retryingId === item.id;
                return (
                  <div key={item.id} className="wl-activity-card">
                    <div className="wl-activity-top">
                      <div className="wl-activity-badges">
                        {renderStatusBadge(item.status)}
                        <span className="wl-mini-tag">{triggerLabel(item.trigger)}</span>
                        {item.module && <span className="wl-mini-tag">{item.module}</span>}
                      </div>
                      <span className="wl-activity-time">
                        <IconClock size={11} />
                        {formatShortTimestamp(item.timestamp)}
                      </span>
                    </div>

                    <div className="wl-activity-title">
                      {item.title || item.sessionTitle || item.displayName}
                    </div>

                    {item.reason && (
                      <div
                        className={`wl-activity-reason ${item.status === 'failed' ? 'wl-text-err' : ''}`}
                      >
                        {item.reason}
                      </div>
                    )}

                    <div className="wl-activity-foot">
                      <div className="wl-activity-meta">
                        <span>{item.displayName}</span>
                        {(item.agentId || item.modelId) && (
                          <>
                            <span>·</span>
                            <span>{[item.agentId, item.modelId].filter(Boolean).join('/')}</span>
                          </>
                        )}
                        {item.durationMs !== undefined && (
                          <>
                            <span>·</span>
                            <span>{formatDurationMs(item.durationMs)}</span>
                          </>
                        )}
                      </div>

                      <div className="wl-inline-actions">
                        {item.status === 'logged' && item.date && item.workspacePath && (
                          <button
                            type="button"
                            className="wl-link-btn"
                            onClick={() => {
                              void worklogStore.selectDate(item.workspacePath, item.date!);
                              worklogStore.closeActivity();
                            }}
                          >
                            <IconFileText size={12} />
                            <span>{dict.viewDoc}</span>
                            <IconArrowUpRight size={11} />
                          </button>
                        )}
                        {canRetry && (
                          <button
                            type="button"
                            className="wl-btn wl-btn-secondary wl-btn-xs"
                            disabled={isRetrying}
                            onClick={() => void handleForceRetry(item)}
                          >
                            {isRetrying ? <IconLoader size={11} /> : <IconRefresh size={11} />}
                            <span>{dict.forceRetry}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(drawer, document.body) : drawer;
}
