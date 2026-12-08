/**
 * High-craft Kitsune v1.2.2 Fox-Icon Top Update Micro-Badge & Floating Popover Card.
 *
 * Mounted inside `.mx-rail` in the empty `--mx-caption-pad` space right above the Kitsune fox icon.
 * Renders `null` when idle / checking / up-to-date / error (closed) — pure minimalist restraint.
 * Clicking the micro-pill opens a native-styled portal Popover Card anchored cleanly to the right of `.mx-rail`.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { UpdateStatus } from '../../shared/v122-types';
import {
  createIdleUpdateStatus,
  formatBytes,
  normalizeLocale,
  updaterApi,
  type ExtrasLocale,
} from './api';

export interface RailUpdateBadgeProps {
  locale?: string;
  onOpenSettings?: () => void;
}

interface CopyTable {
  pillNew: string;
  pillVerify: string;
  pillReady: string;
  pillInstalling: string;
  titleAvailable: string;
  titleDownloading: string;
  titleVerifying: string;
  titleReady: string;
  titleInstalling: string;
  titleError: string;
  pkgApp: string;
  pkgPortable: string;
  notesEmpty: string;
  verifyingDetail: string;
  cancel: string;
  retry: string;
  ctaDownload: string;
  ctaApply: string;
  ctaReleases: string;
  ctaDownloading: string;
  ctaVerifying: string;
  ctaInstalling: string;
  devModeNote: string;
  linkNotes: string;
  linkSettings: string;
  closeLabel: string;
  ariaTrigger: string;
}

const COPY: Record<ExtrasLocale, CopyTable> = {
  'zh-CN': {
    pillNew: '新版',
    pillVerify: '校验',
    pillReady: '更新',
    pillInstalling: '安装',
    titleAvailable: '发现新版本',
    titleDownloading: '正在下载更新',
    titleVerifying: '正在校验更新包',
    titleReady: '更新已就绪',
    titleInstalling: '正在应用更新',
    titleError: '更新未完成',
    pkgApp: '增量',
    pkgPortable: '完整',
    notesEmpty: '包含新功能改进与稳定性修复，点击下方「发布说明」查看完整变更日志。',
    verifyingDetail: '正在校验 SHA-256 并解压准备更新…',
    cancel: '取消',
    retry: '重试',
    ctaDownload: '立即下载更新',
    ctaApply: '重启并更新生效',
    ctaReleases: '查看发布页',
    ctaDownloading: '下载中',
    ctaVerifying: '校验中…',
    ctaInstalling: '正在重启更新…',
    devModeNote: '当前为开发模式运行，请前往 GitHub Releases 手动获取便携版。',
    linkNotes: '发布说明',
    linkSettings: '更新设置',
    closeLabel: '关闭',
    ariaTrigger: 'Kitsune 版本更新',
  },
  en: {
    pillNew: 'New',
    pillVerify: 'Chk',
    pillReady: 'Upd',
    pillInstalling: '…',
    titleAvailable: 'Update Available',
    titleDownloading: 'Downloading Update',
    titleVerifying: 'Verifying Package',
    titleReady: 'Ready to Update',
    titleInstalling: 'Applying Update',
    titleError: 'Update Failed',
    pkgApp: 'Delta',
    pkgPortable: 'Full',
    notesEmpty: 'Includes improvements and fixes. Open Release Notes below for the full changelog.',
    verifyingDetail: 'Verifying SHA-256 and staging update package…',
    cancel: 'Cancel',
    retry: 'Retry',
    ctaDownload: 'Download Update',
    ctaApply: 'Restart & Apply Update',
    ctaReleases: 'Open Releases',
    ctaDownloading: 'Downloading',
    ctaVerifying: 'Verifying…',
    ctaInstalling: 'Restarting…',
    devModeNote: 'Running in dev mode — download the portable release from GitHub.',
    linkNotes: 'Release notes',
    linkSettings: 'Update settings',
    closeLabel: 'Close',
    ariaTrigger: 'Kitsune update available',
  },
  ja: {
    pillNew: '新版',
    pillVerify: '検証',
    pillReady: '更新',
    pillInstalling: '適用',
    titleAvailable: '新しいバージョン',
    titleDownloading: '更新をダウンロード中',
    titleVerifying: 'パッケージを検証中',
    titleReady: '更新の準備完了',
    titleInstalling: '更新を適用中',
    titleError: '更新に失敗しました',
    pkgApp: '差分',
    pkgPortable: '完全版',
    notesEmpty: '新機能と不具合修正が含まれます。下の「リリースノート」で詳細を確認できます。',
    verifyingDetail: 'SHA-256 を検証して更新を展開しています…',
    cancel: 'キャンセル',
    retry: '再試行',
    ctaDownload: '今すぐダウンロード',
    ctaApply: '再起動して更新を適用',
    ctaReleases: 'リリースページを開く',
    ctaDownloading: 'ダウンロード中',
    ctaVerifying: '検証中…',
    ctaInstalling: '再起動中…',
    devModeNote: '開発モードで実行中です。GitHub Releases からポータブル版を取得してください。',
    linkNotes: 'リリースノート',
    linkSettings: '更新設定',
    closeLabel: '閉じる',
    ariaTrigger: 'Kitsune のアップデート',
  },
};

interface ParsedNoteLine {
  kind: 'heading' | 'bullet' | 'text';
  text: string;
}

/**
 * Parses GitHub Release markdown into clean concise display lines,
 * skipping noisy checksum/SHA-256 boilerplate lines.
 */
function parseReleaseNotes(raw?: string): ParsedNoteLine[] {
  if (!raw || !raw.trim()) return [];
  const out: ParsedNoteLine[] = [];
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^[-*_]{3,}$/.test(trimmed)) continue;
    if (/sha-?256/i.test(trimmed) && /[a-f0-9]{32,}/i.test(trimmed)) continue;
    if (/^\|.*\|$/.test(trimmed)) continue;

    const cleanInline = (s: string) =>
      s
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/__([^_]+)__/g, '$1')
        .trim();

    if (/^#{1,4}\s+/.test(trimmed)) {
      const h = cleanInline(trimmed.replace(/^#{1,4}\s+/, ''));
      if (h) out.push({ kind: 'heading', text: h });
    } else if (/^[-*•]\s+/.test(trimmed)) {
      const b = cleanInline(trimmed.replace(/^[-*•]\s+/, ''));
      if (b) out.push({ kind: 'bullet', text: b });
    } else {
      const t = cleanInline(trimmed);
      if (t) out.push({ kind: 'text', text: t });
    }
    if (out.length >= 16) break;
  }
  return out;
}

function renderInlineCode(text: string): React.ReactNode {
  const parts = text.split(/(`[^`]+`)/g);
  if (parts.length === 1) return text;
  return parts.map((part, idx) =>
    part.startsWith('`') && part.endsWith('`') && part.length > 2 ? (
      <code key={idx} className="kx-inline-code">
        {part.slice(1, -1)}
      </code>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    ),
  );
}

function ArrowUpIcon({ size = 10 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <path d="M8 12.5V3.5" />
      <path d="M4 7.5L8 3.5L12 7.5" />
    </svg>
  );
}

function RefreshArrowIcon({ size = 10 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6" />
      <path d="M13.5 2.75V6h-3.25" />
    </svg>
  );
}

function SparkleUpIcon(): React.ReactElement {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 19V5" />
      <path d="m6 11 6-6 6 6" />
    </svg>
  );
}

function CheckReadyIcon(): React.ReactElement {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

function CloseIcon(): React.ReactElement {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

function ExternalIcon(): React.ReactElement {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <path d="M6.5 3.5H3.5v9h9v-3" />
      <path d="M9.5 2.5h4v4" />
      <path d="M7.5 8.5l6-6" />
    </svg>
  );
}

function SlidersIcon(): React.ReactElement {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <path d="M2.5 4.5h11M2.5 11.5h11" />
      <circle cx="6" cy="4.5" r="1.6" fill="currentColor" />
      <circle cx="10.5" cy="11.5" r="1.6" fill="currentColor" />
    </svg>
  );
}

export function RailUpdateBadge({ locale, onOpenSettings }: RailUpdateBadgeProps): React.ReactElement | null {
  const loc = normalizeLocale(locale);
  const t = COPY[loc];

  const [status, setStatus] = useState<UpdateStatus>(() => createIdleUpdateStatus());
  const [open, setOpen] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [popPos, setPopPos] = useState<{ left: number; top: number }>({ left: 68, top: 14 });

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let alive = true;
    const unsubscribe = updaterApi.subscribe((next) => {
      if (!alive) return;
      setStatus(next);
      setBusyAction(false);
    });
    void updaterApi.getStatus().then((initial) => {
      if (!alive) return;
      setStatus(initial);
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  const isActionablePhase =
    status.phase === 'available' ||
    status.phase === 'downloading' ||
    status.phase === 'verifying' ||
    status.phase === 'ready' ||
    status.phase === 'installing';

  // Auto-close popover if state returns to idle / up-to-date
  useEffect(() => {
    if (status.phase === 'idle' || status.phase === 'up-to-date') {
      setOpen(false);
    }
  }, [status.phase]);

  const computePopoverPos = useCallback(() => {
    const el = triggerRef.current;
    if (!el || typeof window === 'undefined') {
      setPopPos({ left: 68, top: 14 });
      return;
    }
    const rect = el.getBoundingClientRect();
    const rail = el.closest('.mx-rail');
    const railRight = rail ? rail.getBoundingClientRect().right : rect.right;
    const left = Math.max(64, Math.min(Math.round(railRight + 10), window.innerWidth - 340));
    const top = Math.max(12, Math.min(Math.round(rect.top), window.innerHeight - 320));
    setPopPos({ left, top });
  }, []);

  useEffect(() => {
    if (!open) return;
    computePopoverPos();
    const onResize = () => computePopoverPos();
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        setOpen(false);
      }
    };
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (!target) return;
      if (popRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open, computePopoverPos]);

  const noteLines = useMemo(() => parseReleaseNotes(status.releaseNotes), [status.releaseNotes]);

  const handlePrimaryAction = useCallback(async () => {
    if (busyAction) return;
    if (!status.canAutoApply && (status.phase === 'available' || status.phase === 'ready')) {
      updaterApi.openReleasesPage();
      setOpen(false);
      return;
    }
    setBusyAction(true);
    try {
      if (status.phase === 'ready') {
        const next = await updaterApi.apply(status.currentVersion);
        if (next) setStatus(next);
      } else if (status.phase === 'available' || status.phase === 'error') {
        const next = await updaterApi.download(status.currentVersion);
        if (next) setStatus(next);
      }
    } finally {
      setBusyAction(false);
    }
  }, [busyAction, status.canAutoApply, status.currentVersion, status.phase]);

  const handleCancel = useCallback(async () => {
    const next = await updaterApi.cancel(status.currentVersion);
    if (next) setStatus(next);
  }, [status.currentVersion]);

  const handleOpenSettings = useCallback(() => {
    setOpen(false);
    onOpenSettings?.();
  }, [onOpenSettings]);

  const handleOpenReleases = useCallback(() => {
    updaterApi.openReleasesPage();
  }, []);

  // Pure minimalist restraint: completely invisible unless there's an actionable update
  // (keep visible only while popover is actively open in error state so user can retry).
  if (!isActionablePhase && !(status.phase === 'error' && open)) {
    return null;
  }

  const pct = typeof status.progress === 'number' ? Math.round(status.progress) : 0;
  const totalStr = formatBytes(status.totalBytes);
  const downloadedStr = formatBytes(status.downloadedBytes);
  const pkgLabel =
    status.packageKind === 'app'
      ? `${t.pkgApp}${totalStr ? ` ${totalStr}` : ''}`
      : status.packageKind === 'portable'
        ? `${t.pkgPortable}${totalStr ? ` ${totalStr}` : ''}`
        : totalStr;

  const pillTone =
    status.phase === 'ready'
      ? 'is-ready'
      : status.phase === 'downloading' || status.phase === 'verifying'
        ? 'is-progress'
        : status.phase === 'installing'
          ? 'is-installing'
          : status.phase === 'error'
            ? 'is-error'
            : 'is-available';

  const popHeading =
    status.phase === 'ready'
      ? t.titleReady
      : status.phase === 'downloading'
        ? t.titleDownloading
        : status.phase === 'verifying'
          ? t.titleVerifying
          : status.phase === 'installing'
            ? t.titleInstalling
            : status.phase === 'error'
              ? t.titleError
              : t.titleAvailable;

  const versionRange =
    status.currentVersion && status.latestVersion
      ? `v${status.currentVersion} → v${status.latestVersion}`
      : status.latestVersion
        ? `v${status.latestVersion}`
        : status.currentVersion
          ? `v${status.currentVersion}`
          : '';

  const primaryDisabled =
    busyAction ||
    status.phase === 'downloading' ||
    status.phase === 'verifying' ||
    status.phase === 'installing';

  const primaryLabel =
    status.phase === 'downloading'
      ? `${t.ctaDownloading} ${pct}%`
      : status.phase === 'verifying'
        ? t.ctaVerifying
        : status.phase === 'installing'
          ? t.ctaInstalling
          : status.phase === 'error'
            ? t.retry
            : !status.canAutoApply
              ? t.ctaReleases
              : status.phase === 'ready'
                ? t.ctaApply
                : t.ctaDownload;

  const popoverNode =
    open && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={popRef}
            className="kx-upd-pop"
            role="dialog"
            aria-label={popHeading}
            data-kitsune-update-popover=""
            data-update-phase={status.phase}
            style={{ left: `${popPos.left}px`, top: `${popPos.top}px` }}
          >
            {/* Header */}
            <div className="kx-upd-pop-hd">
              <div className={`kx-upd-pop-emblem ${pillTone}`}>
                {status.phase === 'ready' ? (
                  <CheckReadyIcon />
                ) : status.phase === 'installing' || status.phase === 'verifying' ? (
                  <span className="kx-spinner kx-spinner-md" aria-hidden="true" />
                ) : (
                  <SparkleUpIcon />
                )}
              </div>
              <div className="kx-upd-pop-hd-copy">
                <div className="kx-upd-pop-title">{popHeading}</div>
                <div className="kx-upd-pop-pills">
                  {versionRange && <span className="kx-ver-pill kx-mono">{versionRange}</span>}
                  {pkgLabel && (
                    <span
                      className={`kx-pkg-pill ${status.packageKind === 'app' ? 'is-app' : 'is-portable'}`}
                    >
                      {pkgLabel}
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                className="kx-icon-btn"
                aria-label={t.closeLabel}
                onClick={() => setOpen(false)}
              >
                <CloseIcon />
              </button>
            </div>

            {/* Release Notes Body */}
            <div className="kx-upd-pop-notes">
              {noteLines.length > 0 ? (
                noteLines.map((line, i) =>
                  line.kind === 'heading' ? (
                    <div key={i} className="kx-note-h">
                      {renderInlineCode(line.text)}
                    </div>
                  ) : line.kind === 'bullet' ? (
                    <div key={i} className="kx-note-li">
                      <span className="kx-note-dot" aria-hidden="true" />
                      <span>{renderInlineCode(line.text)}</span>
                    </div>
                  ) : (
                    <p key={i} className="kx-note-p">
                      {renderInlineCode(line.text)}
                    </p>
                  ),
                )
              ) : (
                <p className="kx-note-empty">{t.notesEmpty}</p>
              )}
            </div>

            {/* Live Progress Area */}
            {(status.phase === 'downloading' || status.phase === 'verifying') && (
              <div className="kx-upd-pop-progress" data-update-progress="">
                <div className="kx-prog-track" aria-hidden="true">
                  <div
                    className={`kx-prog-fill ${status.phase === 'verifying' ? 'is-indeterminate' : ''}`}
                    style={status.phase === 'verifying' ? undefined : { width: `${Math.max(3, pct)}%` }}
                  />
                </div>
                <div className="kx-prog-meta">
                  <span className="kx-mono">
                    {status.phase === 'verifying'
                      ? t.verifyingDetail
                      : downloadedStr && totalStr
                        ? `${downloadedStr} / ${totalStr} · ${pct}%`
                        : `${pct}%`}
                  </span>
                  {status.phase === 'downloading' && (
                    <button type="button" className="kx-ghost-xs" onClick={handleCancel}>
                      {t.cancel}
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Dev mode notice */}
            {!status.canAutoApply && (status.phase === 'available' || status.phase === 'ready') && (
              <div className="kx-upd-pop-hint">{t.devModeNote}</div>
            )}

            {/* Error Banner */}
            {status.phase === 'error' && (
              <div className="kx-upd-pop-err" role="alert">
                <span className="kx-upd-pop-err-msg">{status.error || t.titleError}</span>
                <button type="button" className="kx-err-retry" onClick={handlePrimaryAction}>
                  {t.retry}
                </button>
              </div>
            )}

            {/* Action Footer */}
            <div className="kx-upd-pop-foot">
              <button
                type="button"
                className={`kx-btn kx-btn-full ${status.phase === 'ready' && status.canAutoApply ? 'kx-btn-ok' : 'kx-btn-primary'}`}
                disabled={primaryDisabled}
                onClick={handlePrimaryAction}
              >
                {(busyAction ||
                  status.phase === 'downloading' ||
                  status.phase === 'verifying' ||
                  status.phase === 'installing') && <span className="kx-spinner kx-spinner-sm" aria-hidden="true" />}
                {status.phase === 'ready' && status.canAutoApply && !busyAction && <RefreshArrowIcon size={12} />}
                <span>{primaryLabel}</span>
              </button>

              <div className="kx-upd-pop-links">
                <button type="button" className="kx-link-btn" onClick={handleOpenReleases}>
                  <ExternalIcon />
                  <span>{t.linkNotes}</span>
                </button>
                {onOpenSettings && (
                  <button type="button" className="kx-link-btn" onClick={handleOpenSettings}>
                    <SlidersIcon />
                    <span>{t.linkSettings}</span>
                  </button>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <div className="kx-rail-badge-wrap" data-kitsune-rail-update={status.phase}>
      <button
        ref={triggerRef}
        type="button"
        className={`kx-rail-badge ${pillTone} ${open ? 'is-open' : ''}`}
        aria-label={`${t.ariaTrigger}${status.latestVersion ? ` v${status.latestVersion}` : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={
          status.latestVersion
            ? `${popHeading} · v${status.latestVersion}`
            : popHeading
        }
        onClick={() => setOpen((prev) => !prev)}
      >
        {status.phase === 'available' && (
          <>
            <ArrowUpIcon size={9} />
            <span className="kx-rail-badge-txt">{t.pillNew}</span>
          </>
        )}
        {status.phase === 'downloading' && (
          <>
            <span className="kx-rail-badge-txt kx-mono">{pct}%</span>
            <span className="kx-rail-badge-bar" aria-hidden="true">
              <span className="kx-rail-badge-bar-fill" style={{ width: `${Math.max(6, pct)}%` }} />
            </span>
          </>
        )}
        {status.phase === 'verifying' && (
          <>
            <span className="kx-rail-badge-txt">{t.pillVerify}</span>
            <span className="kx-rail-badge-bar" aria-hidden="true">
              <span className="kx-rail-badge-bar-fill is-indeterminate" />
            </span>
          </>
        )}
        {status.phase === 'ready' && (
          <>
            <RefreshArrowIcon size={9} />
            <span className="kx-rail-badge-txt">{t.pillReady}</span>
          </>
        )}
        {status.phase === 'installing' && (
          <>
            <span className="kx-spinner kx-spinner-xs" aria-hidden="true" />
            <span className="kx-rail-badge-txt">{t.pillInstalling}</span>
          </>
        )}
        {status.phase === 'error' && (
          <span className="kx-rail-badge-txt">!</span>
        )}
      </button>
      {popoverNode}
    </div>
  );
}
