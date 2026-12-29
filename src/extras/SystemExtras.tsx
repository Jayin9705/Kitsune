/**
 * Kitsune v1.2.2 Settings -> System Cards:
 *   1. 「版本与自动更新」 (Portable GitHub Auto-Updater status, download progress, restart-to-apply,
 *      autoCheckOnStart toggle, optional GitHub mirror prefix, GitHub Releases link)
 *   2. 「会话自动起名」 (Clean 3-control card: Enable toggle, dynamic Local Agent selector,
 *      dynamic Local Model selector with refresh icon)
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_TITLE_GEN_CONFIG,
  type TitleGenConfig,
  type TitleGenState,
  type UpdateStatus,
} from '../../shared/v122-types';
import type { WorklogAgentOption, WorklogModelOption } from '../../shared/worklog-types';
import {
  createIdleUpdateStatus,
  formatBytes,
  normalizeLocale,
  parseVersionFromTitle,
  titleGenApi,
  updaterApi,
  type ExtrasLocale,
} from './api';

export interface SystemExtrasProps {
  /** Preserved version title e.g. "Kitsune v1.2.2" */
  title?: string;
  locale?: string;
  onRelaunch?: () => void;
}

interface SystemCopy {
  updCardTitle: string;
  updOpenReleases: string;
  updDirsSubtitle: string;
  updCheckedAt: string;
  updPortableBadge: string;
  updChecking: string;
  updUpToDate: string;
  updAvailablePrefix: string;
  updDownloading: string;
  updVerifying: string;
  updReady: string;
  updInstalling: string;
  updFailed: string;
  pkgApp: string;
  pkgPortable: string;
  btnCheck: string;
  btnChecking: string;
  btnDownload: string;
  btnCancel: string;
  btnRestartAndUpdate: string;
  btnViewReleases: string;
  btnRelaunch: string;
  verifyingDetail: string;
  devModeHint: string;
  autoCheckTitle: string;
  autoCheckSub: string;
  mirrorTitle: string;
  mirrorSub: string;
  mirrorPlaceholder: string;
  btnSave: string;
  btnClear: string;
  saved: string;
  // Title-Gen card
  tgCardTitle: string;
  tgCardSub: string;
  tgEnableTitle: string;
  tgEnableSub: string;
  tgAgentTitle: string;
  tgAgentSubFallback: string;
  tgAgentResolved: string;
  tgAgentAuto: string;
  tgAgentInstalled: string;
  tgAgentNotInstalled: string;
  tgModelTitle: string;
  tgModelSubFallback: string;
  tgModelResolved: string;
  tgModelAuto: string;
  tgModelLoading: string;
  tgModelRefreshAria: string;
  tgLoadError: string;
  tgRetry: string;
}

const COPY: Record<ExtrasLocale, SystemCopy> = {
  'zh-CN': {
    updCardTitle: '版本与自动更新',
    updOpenReleases: '打开 GitHub Releases',
    updDirsSubtitle: '账号目录：.\\accounts\\ · 配置目录：.\\.kitsune-data\\',
    updCheckedAt: '上次检查',
    updPortableBadge: '便携版',
    updChecking: '检查更新中…',
    updUpToDate: '已是最新版本',
    updAvailablePrefix: '发现',
    updDownloading: '下载中',
    updVerifying: '校验中…',
    updReady: '已就绪 · 重启生效',
    updInstalling: '正在应用更新…',
    updFailed: '更新检查失败',
    pkgApp: '增量',
    pkgPortable: '完整',
    btnCheck: '检查更新',
    btnChecking: '检查中…',
    btnDownload: '下载更新',
    btnCancel: '取消',
    btnRestartAndUpdate: '重启并更新',
    btnViewReleases: '查看发布页',
    btnRelaunch: '重启应用',
    verifyingDetail: '正在校验 SHA-256 并准备更新包…',
    devModeHint: '开发模式运行，无法就地热替换，请从 GitHub Releases 下载便携版。',
    autoCheckTitle: '每次启动自动检查更新',
    autoCheckSub: '启动后静默检查 GitHub Releases，有新版本时在左上角图标上方轻提示',
    mirrorTitle: 'GitHub 下载镜像前缀（可选）',
    mirrorSub: '下载缓慢时可填写加速前缀；镜像失败将自动回退直连 GitHub',
    mirrorPlaceholder: '留空直连 GitHub，例如 https://mirror.example/',
    btnSave: '保存',
    btnClear: '清空',
    saved: '已保存',
    tgCardTitle: '会话自动起名',
    tgCardSub: '新对话自动生成简短标题，使用本地已登录智能体（不走云端额度）',
    tgEnableTitle: '启用自动起名',
    tgEnableSub: '关闭后不再后台生成标题，保留默认首句摘要',
    tgAgentTitle: '起名智能体',
    tgAgentSubFallback: '选择用于生成会话标题的本地智能体',
    tgAgentResolved: '当前自动选用',
    tgAgentAuto: '自动（跟随默认本地智能体）',
    tgAgentInstalled: '已安装',
    tgAgentNotInstalled: '未安装',
    tgModelTitle: '起名模型',
    tgModelSubFallback: '推荐使用响应快的轻量模型以减少等待',
    tgModelResolved: '当前自动选用',
    tgModelAuto: '自动（智能体默认/轻量模型）',
    tgModelLoading: '正在加载模型列表…',
    tgModelRefreshAria: '刷新模型列表',
    tgLoadError: '无法加载自动起名配置，请确认本地服务已就绪。',
    tgRetry: '重试',
  },
  en: {
    updCardTitle: 'Version & Auto-Update',
    updOpenReleases: 'Open GitHub Releases',
    updDirsSubtitle: 'Accounts: .\\accounts\\ · Data: .\\.kitsune-data\\',
    updCheckedAt: 'Checked',
    updPortableBadge: 'Portable',
    updChecking: 'Checking…',
    updUpToDate: 'Up to date',
    updAvailablePrefix: 'Available',
    updDownloading: 'Downloading',
    updVerifying: 'Verifying…',
    updReady: 'Ready · Restart to apply',
    updInstalling: 'Applying update…',
    updFailed: 'Update failed',
    pkgApp: 'Delta',
    pkgPortable: 'Full',
    btnCheck: 'Check for updates',
    btnChecking: 'Checking…',
    btnDownload: 'Download update',
    btnCancel: 'Cancel',
    btnRestartAndUpdate: 'Restart & Update',
    btnViewReleases: 'View releases',
    btnRelaunch: 'Relaunch',
    verifyingDetail: 'Verifying SHA-256 and staging update…',
    devModeHint: 'Running in dev mode; download portable builds from GitHub Releases.',
    autoCheckTitle: 'Check for updates on startup',
    autoCheckSub: 'Silently check GitHub Releases on launch and show a quiet badge above the rail icon',
    mirrorTitle: 'GitHub download mirror prefix (optional)',
    mirrorSub: 'Optional proxy prefix for faster ZIP downloads; automatically falls back to GitHub',
    mirrorPlaceholder: 'Leave empty for direct GitHub, e.g. https://mirror.example/',
    btnSave: 'Save',
    btnClear: 'Clear',
    saved: 'Saved',
    tgCardTitle: 'Session Auto-Title',
    tgCardSub: 'Automatically name new conversations using a signed-in local agent (no cloud quota)',
    tgEnableTitle: 'Enable auto-titling',
    tgEnableSub: 'When disabled, keeps the initial prompt snippet without background naming',
    tgAgentTitle: 'Naming agent',
    tgAgentSubFallback: 'Choose the local CLI agent used for background session titles',
    tgAgentResolved: 'Auto-selected',
    tgAgentAuto: 'Auto (follow default local agent)',
    tgAgentInstalled: 'Installed',
    tgAgentNotInstalled: 'Not installed',
    tgModelTitle: 'Naming model',
    tgModelSubFallback: 'A fast lightweight model is recommended for instant titles',
    tgModelResolved: 'Auto-selected',
    tgModelAuto: 'Auto (agent default / light model)',
    tgModelLoading: 'Loading models…',
    tgModelRefreshAria: 'Refresh models',
    tgLoadError: 'Unable to load auto-title settings. Make sure the local backend is ready.',
    tgRetry: 'Retry',
  },
  ja: {
    updCardTitle: 'バージョンと自動更新',
    updOpenReleases: 'GitHub Releases を開く',
    updDirsSubtitle: 'アカウント: .\\accounts\\ · データ: .\\.kitsune-data\\',
    updCheckedAt: '最終確認',
    updPortableBadge: 'ポータブル版',
    updChecking: '更新を確認中…',
    updUpToDate: '最新バージョンです',
    updAvailablePrefix: '新版',
    updDownloading: 'ダウンロード中',
    updVerifying: '検証中…',
    updReady: '準備完了・再起動で適用',
    updInstalling: '更新を適用中…',
    updFailed: '更新の確認に失敗',
    pkgApp: '差分',
    pkgPortable: '完全版',
    btnCheck: '更新を確認',
    btnChecking: '確認中…',
    btnDownload: '更新をダウンロード',
    btnCancel: 'キャンセル',
    btnRestartAndUpdate: '再起動して更新',
    btnViewReleases: 'リリースページ',
    btnRelaunch: '再起動',
    verifyingDetail: 'SHA-256 を検証して更新パッケージを準備しています…',
    devModeHint: '開発モードでは自動適用できません。GitHub Releases から取得してください。',
    autoCheckTitle: '起動時に更新を自動確認',
    autoCheckSub: '起動後に GitHub Releases をバックグラウンド確認し、左上のアイコン上に通知します',
    mirrorTitle: 'GitHub ダウンロードミラー（任意）',
    mirrorSub: 'ダウンロードが遅い場合に指定します。失敗時は自動で GitHub へフォールバックします',
    mirrorPlaceholder: '空欄で直接 GitHub（例: https://mirror.example/）',
    btnSave: '保存',
    btnClear: 'クリア',
    saved: '保存済み',
    tgCardTitle: 'セッション自動命名',
    tgCardSub: '新しい会話の短いタイトルをローカルのログイン済みエージェントで自動生成します',
    tgEnableTitle: '自動命名を有効にする',
    tgEnableSub: 'オフにするとバックグラウンド命名を行いません',
    tgAgentTitle: '命名エージェント',
    tgAgentSubFallback: 'タイトル生成に使うローカルエージェントを選択します',
    tgAgentResolved: '現在の自動選択',
    tgAgentAuto: '自動（デフォルトのローカルエージェント）',
    tgAgentInstalled: '導入済み',
    tgAgentNotInstalled: '未導入',
    tgModelTitle: '命名モデル',
    tgModelSubFallback: '高速な軽量モデルの使用をおすすめします',
    tgModelResolved: '現在の自動選択',
    tgModelAuto: '自動（エージェント既定 / 軽量モデル）',
    tgModelLoading: 'モデル一覧を読み込み中…',
    tgModelRefreshAria: 'モデル一覧を更新',
    tgLoadError: '自動命名の設定を読み込めませんでした。ローカルサービスを確認してください。',
    tgRetry: '再試行',
  },
};

function formatClockTime(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const dt = new Date(ts);
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function ExternalLinkIcon(): React.ReactElement {
  return (
    <svg
      width="12"
      height="12"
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

function RefreshIcon({ spinning = false }: { spinning?: boolean }): React.ReactElement {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`kx-ico ${spinning ? 'kx-spin' : ''}`}
    >
      <path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6" />
      <path d="M13.5 2.75V6h-3.25" />
    </svg>
  );
}

function CheckMarkIcon(): React.ReactElement {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <path d="M3.2 8.4 6.5 11.7 12.8 4.8" />
    </svg>
  );
}

interface SwitchControlProps {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}

function SwitchControl({ checked, disabled, label, onChange }: SwitchControlProps): React.ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`kx-switch ${checked ? 'is-on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="kx-switch-thumb" aria-hidden="true" />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Card 1: Version & Auto-Update
// ---------------------------------------------------------------------------

interface UpdateCardProps {
  fallbackVersion: string;
  t: SystemCopy;
  onRelaunch?: () => void;
}

function VersionUpdateCard({ fallbackVersion, t, onRelaunch }: UpdateCardProps): React.ReactElement {
  const [status, setStatus] = useState<UpdateStatus>(() => createIdleUpdateStatus(fallbackVersion));
  const [mirrorDraft, setMirrorDraft] = useState('');
  const [mirrorDirty, setMirrorDirty] = useState(false);
  const [savingMirror, setSavingMirror] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [checkingManual, setCheckingManual] = useState(false);

  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mirrorDirtyRef = useRef(false);
  mirrorDirtyRef.current = mirrorDirty;

  const flashSaved = useCallback(() => {
    setSavedNotice(true);
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    savedTimerRef.current = setTimeout(() => setSavedNotice(false), 2000);
  }, []);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const applyIncoming = (next: UpdateStatus) => {
      if (!alive) return;
      setStatus(next);
      if (next.phase !== 'checking') {
        setCheckingManual(false);
      }
      if (!mirrorDirtyRef.current) {
        setMirrorDraft(next.mirrorPrefix ?? '');
      }
    };

    const off = updaterApi.subscribe(applyIncoming, fallbackVersion);
    void updaterApi.getStatus(fallbackVersion).then((initial) => {
      applyIncoming(initial);
    });
    return () => {
      alive = false;
      off();
    };
  }, [fallbackVersion]);

  const handleCheck = useCallback(async () => {
    setCheckingManual(true);
    try {
      const next = await updaterApi.check(fallbackVersion);
      setStatus(next);
    } finally {
      setCheckingManual(false);
    }
  }, [fallbackVersion]);

  const handleDownload = useCallback(async () => {
    if (!status.canAutoApply) {
      updaterApi.openReleasesPage();
      return;
    }
    const next = await updaterApi.download(fallbackVersion);
    if (next) setStatus(next);
  }, [fallbackVersion, status.canAutoApply]);

  const handleApply = useCallback(async () => {
    if (!status.canAutoApply) {
      updaterApi.openReleasesPage();
      return;
    }
    const next = await updaterApi.apply(fallbackVersion);
    if (next) setStatus(next);
  }, [fallbackVersion, status.canAutoApply]);

  const handleCancel = useCallback(async () => {
    const next = await updaterApi.cancel(fallbackVersion);
    if (next) setStatus(next);
  }, [fallbackVersion]);

  const handleToggleAutoCheck = useCallback(
    async (checked: boolean) => {
      setStatus((prev) => ({ ...prev, autoCheckOnStart: checked }));
      const next = await updaterApi.setConfig({ autoCheckOnStart: checked }, fallbackVersion);
      if (next) setStatus(next);
      flashSaved();
    },
    [fallbackVersion, flashSaved],
  );

  const handleSaveMirror = useCallback(
    async (nextValue?: string) => {
      const cleaned = (nextValue ?? mirrorDraft).trim();
      setSavingMirror(true);
      try {
        const next = await updaterApi.setConfig({ mirrorPrefix: cleaned }, fallbackVersion);
        if (next) {
          setStatus(next);
          setMirrorDraft(next.mirrorPrefix ?? '');
        } else {
          setStatus((prev) => ({ ...prev, mirrorPrefix: cleaned }));
          setMirrorDraft(cleaned);
        }
        setMirrorDirty(false);
        flashSaved();
      } finally {
        setSavingMirror(false);
      }
    },
    [fallbackVersion, flashSaved, mirrorDraft],
  );

  const displayVersion = status.currentVersion || fallbackVersion || '1.2.12';
  const isChecking = checkingManual || status.phase === 'checking';
  const pct = typeof status.progress === 'number' ? Math.round(status.progress) : 0;
  const totalStr = formatBytes(status.totalBytes);
  const downloadedStr = formatBytes(status.downloadedBytes);
  const checkedClock = formatClockTime(status.checkedAt);

  const pkgChip =
    status.packageKind === 'app'
      ? `${t.pkgApp}${totalStr ? ` ${totalStr}` : ''}`
      : status.packageKind === 'portable'
        ? `${t.pkgPortable}${totalStr ? ` ${totalStr}` : ''}`
        : '';

  const statusPill = useMemo(() => {
    if (isChecking) return { tone: 'info', label: t.updChecking, spin: true };
    switch (status.phase) {
      case 'up-to-date':
        return { tone: 'ok', label: t.updUpToDate, spin: false };
      case 'available':
        return {
          tone: 'ok',
          label: status.latestVersion ? `${t.updAvailablePrefix} v${status.latestVersion}` : t.updAvailablePrefix,
          spin: false,
        };
      case 'downloading':
        return { tone: 'info', label: `${t.updDownloading} ${pct}%`, spin: true };
      case 'verifying':
        return { tone: 'info', label: t.updVerifying, spin: true };
      case 'ready':
        return { tone: 'ready', label: t.updReady, spin: false };
      case 'installing':
        return { tone: 'info', label: t.updInstalling, spin: true };
      case 'error':
        return { tone: 'err', label: t.updFailed, spin: false };
      default:
        return { tone: 'muted', label: t.updPortableBadge, spin: false };
    }
  }, [isChecking, pct, status.latestVersion, status.phase, t]);

  const savedMirror = status.mirrorPrefix ?? '';
  const canSaveMirror = mirrorDraft.trim() !== savedMirror;
  const showClearMirror = mirrorDraft.length > 0 || savedMirror.length > 0;

  return (
    <section className="kx-card" data-setting="system.update" data-kitsune-update-card="">
      {/* Card Header */}
      <div className="kx-card-hd">
        <div className="kx-card-hd-l">
          <h3 className="kx-card-title">{t.updCardTitle}</h3>
        </div>
        <div className="kx-card-hd-r">
          {savedNotice && (
            <span className="kx-saved-pill" role="status">
              <CheckMarkIcon />
              <span>{t.saved}</span>
            </span>
          )}
          <button
            type="button"
            className="kx-link-btn"
            onClick={() => updaterApi.openReleasesPage()}
          >
            <span>{t.updOpenReleases}</span>
            <ExternalLinkIcon />
          </button>
        </div>
      </div>

      <div className="kx-card-rows">
        {/* Row 1: Version & Live Update Actions */}
        <div className="kx-row-block">
          <div className="kx-row">
            <div className="kx-row-copy">
              <div className="kx-ver-line">
                <span className="kx-ver-name">Kitsune v{displayVersion}</span>
                <span className={`kx-status-pill is-${statusPill.tone}`} data-update-status-pill={status.phase}>
                  {statusPill.spin && <span className="kx-spinner kx-spinner-xs" aria-hidden="true" />}
                  <span>{statusPill.label}</span>
                </span>
                {(status.phase === 'available' || status.phase === 'ready') && pkgChip && (
                  <span
                    className={`kx-pkg-pill ${status.packageKind === 'app' ? 'is-app' : 'is-portable'}`}
                  >
                    {pkgChip}
                  </span>
                )}
              </div>
              <div className="kx-row-sub">
                <span>{t.updDirsSubtitle}</span>
                {checkedClock && status.phase === 'up-to-date' && (
                  <span className="kx-sub-sep">
                    {' · '}
                    {t.updCheckedAt} {checkedClock}
                  </span>
                )}
              </div>
            </div>

            <div className="kx-row-actions">
              {status.phase === 'ready' ? (
                <button
                  type="button"
                  className={`kx-btn kx-btn-sm ${status.canAutoApply ? 'kx-btn-ok' : 'kx-btn-primary'}`}
                  onClick={handleApply}
                >
                  {status.canAutoApply ? t.btnRestartAndUpdate : t.btnViewReleases}
                </button>
              ) : status.phase === 'available' ? (
                <button
                  type="button"
                  className="kx-btn kx-btn-sm kx-btn-primary"
                  onClick={handleDownload}
                >
                  {status.canAutoApply ? t.btnDownload : t.btnViewReleases}
                </button>
              ) : status.phase === 'downloading' ? (
                <button type="button" className="kx-btn kx-btn-sm kx-btn-secondary" onClick={handleCancel}>
                  {t.btnCancel}
                </button>
              ) : status.phase === 'verifying' || status.phase === 'installing' ? (
                <button type="button" className="kx-btn kx-btn-sm kx-btn-secondary" disabled>
                  <span className="kx-spinner kx-spinner-xs" aria-hidden="true" />
                  <span>{status.phase === 'verifying' ? t.updVerifying : t.updInstalling}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="kx-btn kx-btn-sm kx-btn-secondary"
                  disabled={isChecking}
                  onClick={handleCheck}
                >
                  {isChecking && <span className="kx-spinner kx-spinner-xs" aria-hidden="true" />}
                  <span>{isChecking ? t.btnChecking : t.btnCheck}</span>
                </button>
              )}

              <button
                type="button"
                className="kx-btn kx-btn-sm kx-btn-secondary"
                onClick={() => updaterApi.relaunch(onRelaunch)}
              >
                {t.btnRelaunch}
              </button>
            </div>
          </div>

          {/* Inline Progress Bar */}
          {(status.phase === 'downloading' || status.phase === 'verifying') && (
            <div className="kx-inline-progress" data-settings-update-progress="">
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
                {status.latestVersion && <span className="kx-mono">v{status.latestVersion}</span>}
              </div>
            </div>
          )}

          {/* Dev mode hint */}
          {!status.canAutoApply && (status.phase === 'available' || status.phase === 'ready') && (
            <div className="kx-inline-note">{t.devModeHint}</div>
          )}

          {/* Error Banner */}
          {status.phase === 'error' && status.error && (
            <div className="kx-inline-err" role="alert">
              {status.error}
            </div>
          )}
        </div>

        {/* Row 2: Auto-check on startup toggle */}
        <div className="kx-row">
          <div className="kx-row-copy">
            <div className="kx-row-title">{t.autoCheckTitle}</div>
            <div className="kx-row-sub">{t.autoCheckSub}</div>
          </div>
          <div className="kx-row-ctrl">
            <SwitchControl
              checked={status.autoCheckOnStart}
              label={t.autoCheckTitle}
              onChange={handleToggleAutoCheck}
            />
          </div>
        </div>

        {/* Row 3: Optional GitHub Download Mirror Prefix */}
        <div className="kx-row-block">
          <div className="kx-row-copy">
            <div className="kx-row-title">{t.mirrorTitle}</div>
            <div className="kx-row-sub">{t.mirrorSub}</div>
          </div>
          <div className="kx-mirror-bar">
            <input
              type="url"
              className="kx-input kx-mono"
              value={mirrorDraft}
              placeholder={t.mirrorPlaceholder}
              aria-label={t.mirrorTitle}
              spellCheck={false}
              autoComplete="off"
              onChange={(ev) => {
                setMirrorDraft(ev.target.value);
                setMirrorDirty(true);
              }}
              onKeyDown={(ev) => {
                if (ev.key === 'Enter' && canSaveMirror && !savingMirror) {
                  void handleSaveMirror();
                }
              }}
            />
            <button
              type="button"
              className="kx-btn kx-btn-sm kx-btn-secondary"
              disabled={!canSaveMirror || savingMirror}
              onClick={() => void handleSaveMirror()}
            >
              {t.btnSave}
            </button>
            {showClearMirror && (
              <button
                type="button"
                className="kx-btn kx-btn-sm kx-btn-ghost"
                disabled={savingMirror}
                onClick={() => void handleSaveMirror('')}
              >
                {t.btnClear}
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Card 2: Session Auto-Title (Clean 3-control card)
// ---------------------------------------------------------------------------

interface TitleGenCardProps {
  t: SystemCopy;
  loc: ExtrasLocale;
}

function TitleGenCard({ t, loc }: TitleGenCardProps): React.ReactElement {
  const [config, setConfig] = useState<TitleGenState>({
    ...DEFAULT_TITLE_GEN_CONFIG,
    resolvedAgent: null,
    resolvedModel: null,
  });
  const [agents, setAgents] = useState<WorklogAgentOption[]>([]);
  const [models, setModels] = useState<WorklogModelOption[]>([]);
  const [loadingInit, setLoadingInit] = useState(true);
  const [loadingModels, setLoadingModels] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const modelReqSeqRef = useRef(0);

  const flashSaved = useCallback(() => {
    setSavedNotice(true);
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    savedTimerRef.current = setTimeout(() => setSavedNotice(false), 2000);
  }, []);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    };
  }, []);

  const fetchModelsForAgent = useCallback(async (agentId: string, refresh = false) => {
    const seq = ++modelReqSeqRef.current;
    if (!agentId) {
      setModels([]);
      setLoadingModels(false);
      return;
    }
    setLoadingModels(true);
    try {
      const catalog = await titleGenApi.getModels(agentId, refresh);
      if (modelReqSeqRef.current !== seq) return;
      setModels(Array.isArray(catalog?.models) ? catalog.models : []);
    } catch {
      if (modelReqSeqRef.current !== seq) return;
      setModels([]);
    } finally {
      if (modelReqSeqRef.current === seq) {
        setLoadingModels(false);
      }
    }
  }, []);

  const loadAll = useCallback(async () => {
    setLoadingInit(true);
    setLoadError(null);
    try {
      const [cfgRes, agentsRes] = await Promise.all([titleGenApi.getConfig(), titleGenApi.getAgents()]);
      setConfig(cfgRes);
      setAgents(agentsRes);
      const effectiveAgent = cfgRes.agentId || cfgRes.resolvedAgent || agentsRes.find((a) => a.installed)?.id || '';
      if (effectiveAgent) {
        void fetchModelsForAgent(effectiveAgent, false);
      } else {
        setModels([]);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : t.tgLoadError);
    } finally {
      setLoadingInit(false);
    }
  }, [fetchModelsForAgent, t.tgLoadError]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const sortedAgents = useMemo(() => {
    const visible = agents.filter((a) => !a.hidden || a.id === config.agentId);
    return [...visible].sort((a, b) => {
      if (a.installed !== b.installed) return a.installed ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
  }, [agents, config.agentId]);

  const effectiveAgent =
    config.agentId || config.resolvedAgent || sortedAgents.find((a) => a.installed)?.id || '';

  const agentLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of agents) map.set(a.id, a.label);
    return map;
  }, [agents]);

  const persistPatch = useCallback(
    async (patch: Partial<TitleGenConfig>, reloadAgentModels?: string) => {
      setSaving(true);
      setLoadError(null);
      try {
        const next = await titleGenApi.saveConfig(patch);
        setConfig(next);
        flashSaved();
        if (reloadAgentModels !== undefined) {
          const targetAgent =
            reloadAgentModels || next.agentId || next.resolvedAgent || sortedAgents.find((a) => a.installed)?.id || '';
          void fetchModelsForAgent(targetAgent, false);
        }
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : t.tgLoadError);
      } finally {
        setSaving(false);
      }
    },
    [fetchModelsForAgent, flashSaved, sortedAgents, t.tgLoadError],
  );

  const handleToggleEnabled = useCallback(
    (enabled: boolean) => {
      setConfig((prev) => ({ ...prev, enabled }));
      void persistPatch({ enabled });
    },
    [persistPatch],
  );

  const handleSelectAgent = useCallback(
    (nextAgent: string) => {
      // Clear modelId whenever agent changes so we never send a cross-agent model ID
      setConfig((prev) => ({ ...prev, agentId: nextAgent, modelId: '' }));
      void persistPatch({ agentId: nextAgent, modelId: '' }, nextAgent);
    },
    [persistPatch],
  );

  const handleSelectModel = useCallback(
    (nextModel: string) => {
      // When choosing a specific model while agent is Auto, bind agentId to the effective agent owning this model
      const boundAgent = nextModel && !config.agentId && effectiveAgent ? effectiveAgent : config.agentId;
      setConfig((prev) => ({ ...prev, agentId: boundAgent, modelId: nextModel }));
      void persistPatch({ agentId: boundAgent, modelId: nextModel });
    },
    [config.agentId, effectiveAgent, persistPatch],
  );

  const handleRefreshModels = useCallback(() => {
    if (!effectiveAgent || loadingModels) return;
    void fetchModelsForAgent(effectiveAgent, true);
  }, [effectiveAgent, fetchModelsForAgent, loadingModels]);

  const resolvedAgentDisplay = config.resolvedAgent
    ? agentLabelMap.get(config.resolvedAgent) ?? config.resolvedAgent
    : null;

  const hasCurrentModelOption =
    !config.modelId || models.some((m) => m.id === config.modelId);

  const hasCurrentAgentOption =
    !config.agentId || sortedAgents.some((a) => a.id === config.agentId);

  return (
    <section className="kx-card" data-setting="system.titleGen" data-kitsune-titlegen-card="">
      {/* Card Header */}
      <div className="kx-card-hd">
        <div className="kx-card-hd-l">
          <h3 className="kx-card-title">{t.tgCardTitle}</h3>
          <p className="kx-card-desc">{t.tgCardSub}</p>
        </div>
        <div className="kx-card-hd-r">
          {(loadingInit || saving) && <span className="kx-spinner kx-spinner-sm" aria-hidden="true" />}
          {savedNotice && !saving && (
            <span className="kx-saved-pill" role="status">
              <CheckMarkIcon />
              <span>{t.saved}</span>
            </span>
          )}
        </div>
      </div>

      {loadError && (
        <div className="kx-inline-err kx-inline-err-row" role="alert">
          <span>{loadError}</span>
          <button type="button" className="kx-err-retry" onClick={() => void loadAll()}>
            {t.tgRetry}
          </button>
        </div>
      )}

      <div className="kx-card-rows">
        {/* Control 1: Enable auto-title toggle */}
        <div className="kx-row">
          <div className="kx-row-copy">
            <div className="kx-row-title">{t.tgEnableTitle}</div>
            <div className="kx-row-sub">{t.tgEnableSub}</div>
          </div>
          <div className="kx-row-ctrl">
            <SwitchControl
              checked={config.enabled}
              disabled={loadingInit}
              label={t.tgEnableTitle}
              onChange={handleToggleEnabled}
            />
          </div>
        </div>

        {/* Control 2: Local Agent Selector */}
        <div className={`kx-row ${!config.enabled ? 'is-dimmed' : ''}`}>
          <div className="kx-row-copy">
            <div className="kx-row-title">{t.tgAgentTitle}</div>
            <div className="kx-row-sub">
              {!config.agentId && resolvedAgentDisplay
                ? `${t.tgAgentResolved}${loc === 'en' ? ': ' : '：'}${resolvedAgentDisplay}`
                : t.tgAgentSubFallback}
            </div>
          </div>
          <div className="kx-row-ctrl">
            <select
              className="kx-select"
              aria-label={t.tgAgentTitle}
              value={config.agentId}
              disabled={!config.enabled || loadingInit}
              onChange={(ev) => handleSelectAgent(ev.target.value)}
            >
              <option value="">{t.tgAgentAuto}</option>
              {!hasCurrentAgentOption && config.agentId && (
                <option value={config.agentId}>{config.agentId}</option>
              )}
              {sortedAgents.map((agent) => {
                const suffix = agent.installed
                  ? agent.version
                    ? `${t.tgAgentInstalled} · ${agent.version}`
                    : t.tgAgentInstalled
                  : t.tgAgentNotInstalled;
                return (
                  <option key={agent.id} value={agent.id}>
                    {agent.label} ({suffix})
                  </option>
                );
              })}
            </select>
          </div>
        </div>

        {/* Control 3: Local Model Selector + Refresh Icon */}
        <div className={`kx-row ${!config.enabled ? 'is-dimmed' : ''}`}>
          <div className="kx-row-copy">
            <div className="kx-row-title">{t.tgModelTitle}</div>
            <div className="kx-row-sub">
              {loadingModels
                ? t.tgModelLoading
                : !config.modelId && config.resolvedModel
                  ? `${t.tgModelResolved}${loc === 'en' ? ': ' : '：'}${config.resolvedModel}`
                  : t.tgModelSubFallback}
            </div>
          </div>
          <div className="kx-row-ctrl kx-select-group">
            <select
              className="kx-select"
              aria-label={t.tgModelTitle}
              value={config.modelId}
              disabled={!config.enabled || loadingInit}
              onChange={(ev) => handleSelectModel(ev.target.value)}
            >
              <option value="">{t.tgModelAuto}</option>
              {!hasCurrentModelOption && config.modelId && (
                <option value={config.modelId}>{config.modelId}</option>
              )}
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="kx-icon-btn kx-refresh-btn"
              aria-label={t.tgModelRefreshAria}
              title={t.tgModelRefreshAria}
              disabled={!config.enabled || !effectiveAgent || loadingModels}
              onClick={handleRefreshModels}
            >
              <RefreshIcon spinning={loadingModels} />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Combined Settings -> System Extras Export
// ---------------------------------------------------------------------------

export function SystemExtras({ title, locale, onRelaunch }: SystemExtrasProps): React.ReactElement {
  const loc = normalizeLocale(locale);
  const t = COPY[loc];
  const fallbackVersion = useMemo(() => parseVersionFromTitle(title), [title]);

  return (
    <>
      <VersionUpdateCard fallbackVersion={fallbackVersion} t={t} onRelaunch={onRelaunch} />
      <TitleGenCard t={t} loc={loc} />
    </>
  );
}
