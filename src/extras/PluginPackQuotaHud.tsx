/**
 * Kitsune Live Plugin Account & Quota HUD:
 *   1. `PluginPackComposerQuotaPill`  — Compact 24px pill in the chat composer footer left row showing
 *                                       the active plugin account + remaining credits for the
 *                                       currently selected model, with a portaled upward popover
 *                                       for package breakdown, daily check-in, quick account
 *                                       switching, and jumping straight to the plugin panel modal.
 *                                       Mounts `PluginPackPanelModalHost` when `client` is available
 *                                       and `renderModalHost !== false` (single-owner singleton).
 *   2. `PluginPackPickerQuotaBadge`   — Sleek right-aligned inline pill inside the model picker's
 *                                       custom provider group header.
 *
 * Strictly plugin-agnostic: all metadata comes from `pluginPanelStore` and `/api/plugin-panels/accounts`.
 */

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import type {
  PluginPanelAccountActionRequest,
  PluginPanelAccountCreditPackage,
  PluginPanelAccountEntry,
  PluginPanelAccountSourceBucket,
  PluginPanelAccountsSnapshot,
  PluginPanelSummary,
} from '../../shared/plugin-panel-types';
import {
  getPluginPanelAccounts,
  normalizeLocale,
  runPluginPanelAccountAction,
  type ExtrasLocale,
} from './api';
import {
  PluginPackPanelModalHost,
  openPluginPanelModal,
  pluginPanelStore,
} from './PluginPackPanel';

export interface PluginPackComposerQuotaPillProps {
  agentId?: string | null;
  modelId?: string | null;
  models?: Array<Record<string, unknown>>;
  routeLabel?: string | null;
  busy?: boolean;
  locale?: string;
  client?: unknown;
  toast?: (msg: string, ok?: boolean) => void;
  renderModalHost?: boolean;
}

export interface PluginPackPickerQuotaBadgeProps {
  providerId?: string | null;
  providerName?: string | null;
  locale?: string;
  onClosePicker?: () => void;
}

type Tone = 'ok' | 'warn' | 'err';

const ACCOUNTS_DIRTY_EVENT = 'kitsune:plugin-accounts-dirty';
const POLL_INTERVAL_MS = 60_000;
const FOCUS_THROTTLE_MS = 15_000;
const BUSY_FINISH_DEBOUNCE_MS = 600;
const POPOVER_WIDTH_PX = 324;
const VIEWPORT_MARGIN_PX = 8;

// ---------------------------------------------------------------------------
// 1. i18n (zh-CN / en / ja)
// ---------------------------------------------------------------------------

interface HudCopy {
  creditsUnit: string;
  expired: string;
  accountExpired: string;
  cooling: string;
  activeNow: string;
  current: string;
  switchTo: string;
  switching: string;
  switchAccount: string;
  otherSources: string;
  openPool: string;
  refresh: string;
  refreshed: string;
  refreshFailed: string;
  checkedInToday: string;
  checkInNow: string;
  checkingIn: string;
  checkInSuccess: string;
  checkInFailed: string;
  switchedSuccess: string;
  switchFailed: string;
  noAccounts: string;
  noAccountsHint: string;
  expiringSoon: string;
  resetLabel: string;
  expiresLabel: string;
  usedOf: string;
  morePackages: string;
  accountCount: string;
  streakDays: string;
}

const COPY_BY_LOCALE: Record<ExtrasLocale, HudCopy> = {
  'zh-CN': {
    creditsUnit: '积分',
    expired: '已过期',
    accountExpired: '账号已过期',
    cooling: '冷却中',
    activeNow: '当前使用',
    current: '当前',
    switchTo: '切换',
    switching: '切换中…',
    switchAccount: '切换账号',
    otherSources: '其他来源',
    openPool: '打开账号池管理',
    refresh: '刷新额度',
    refreshed: '已刷新账号额度',
    refreshFailed: '刷新额度失败',
    checkedInToday: '今日已签到',
    checkInNow: '立即签到',
    checkingIn: '签到中…',
    checkInSuccess: '签到成功',
    checkInFailed: '签到失败',
    switchedSuccess: '已切换优先账号',
    switchFailed: '切换账号失败',
    noAccounts: '暂无账号',
    noAccountsHint: '请在账号池面板中添加或导入账号',
    expiringSoon: '即将过期',
    resetLabel: '重置',
    expiresLabel: '到期',
    usedOf: '已用',
    morePackages: '另有 {n} 项额度包',
    accountCount: '{active}/{total} 可用',
    streakDays: '连续 {n} 天',
  },
  en: {
    creditsUnit: 'cr',
    expired: 'Expired',
    accountExpired: 'Account expired',
    cooling: 'Cooling',
    activeNow: 'Active',
    current: 'Current',
    switchTo: 'Switch',
    switching: 'Switching…',
    switchAccount: 'Switch account',
    otherSources: 'Other sources',
    openPool: 'Open account pool',
    refresh: 'Refresh credits',
    refreshed: 'Account credits refreshed',
    refreshFailed: 'Failed to refresh credits',
    checkedInToday: 'Checked in today',
    checkInNow: 'Check in',
    checkingIn: 'Checking in…',
    checkInSuccess: 'Check-in succeeded',
    checkInFailed: 'Check-in failed',
    switchedSuccess: 'Switched preferred account',
    switchFailed: 'Failed to switch account',
    noAccounts: 'No accounts',
    noAccountsHint: 'Add or import accounts in the plugin panel',
    expiringSoon: 'Expiring soon',
    resetLabel: 'Resets',
    expiresLabel: 'Expires',
    usedOf: 'Used',
    morePackages: '+{n} more packages',
    accountCount: '{active}/{total} active',
    streakDays: '{n}d streak',
  },
  ja: {
    creditsUnit: 'cr',
    expired: '期限切れ',
    accountExpired: '期限切れ',
    cooling: 'クールダウン',
    activeNow: '使用中',
    current: '現在',
    switchTo: '切替',
    switching: '切替中…',
    switchAccount: 'アカウント切替',
    otherSources: 'その他のソース',
    openPool: 'アカウント管理を開く',
    refresh: '残高を更新',
    refreshed: 'アカウント残高を更新しました',
    refreshFailed: '残高の更新に失敗しました',
    checkedInToday: '本日チェックイン済',
    checkInNow: 'チェックイン',
    checkingIn: '処理中…',
    checkInSuccess: 'チェックインしました',
    checkInFailed: 'チェックインに失敗しました',
    switchedSuccess: '優先アカウントを切り替えました',
    switchFailed: 'アカウント切替に失敗しました',
    noAccounts: 'アカウントなし',
    noAccountsHint: 'プラグインパネルからアカウントを追加してください',
    expiringSoon: '期限間近',
    resetLabel: 'リセット',
    expiresLabel: '期限',
    usedOf: '使用済',
    morePackages: '他 {n} 件のパッケージ',
    accountCount: '{active}/{total} 有効',
    streakDays: '{n}日連続',
  },
};

function getCopy(locale: ExtrasLocale): HudCopy {
  return COPY_BY_LOCALE[locale] ?? COPY_BY_LOCALE['zh-CN'];
}

// ---------------------------------------------------------------------------
// 2. Shared Lightweight Accounts Store (useSyncExternalStore)
// ---------------------------------------------------------------------------

interface PluginAccountsStoreSnapshot {
  snapshots: Record<string, PluginPanelAccountsSnapshot>;
  loading: boolean;
  refreshing: boolean;
  loadedAt: number;
}

let accountsSnap: PluginAccountsStoreSnapshot = {
  snapshots: {},
  loading: false,
  refreshing: false,
  loadedAt: 0,
};

let inflightAll: Promise<void> | null = null;
const inflightByPlugin = new Map<string, Promise<void>>();
const accountsListeners = new Set<() => void>();
let lastFocusRefreshAt = 0;
let pollingRefCount = 0;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let panelDiscoveryTriggered = false;

function emitAccountsStore(): void {
  for (const listener of accountsListeners) {
    try {
      listener();
    } catch {
      // ignore subscriber errors
    }
  }
}

function hasRunningConnectedPlugin(panels: PluginPanelSummary[]): boolean {
  return panels.some((p) => p.enabled && p.daemonStatus === 'running' && Boolean(p.modelSync?.connected));
}

function mergeSnapshots(
  prev: Record<string, PluginPanelAccountsSnapshot>,
  incoming: PluginPanelAccountsSnapshot[],
  scopedPluginId?: string,
): Record<string, PluginPanelAccountsSnapshot> {
  const next: Record<string, PluginPanelAccountsSnapshot> = scopedPluginId ? { ...prev } : {};
  if (scopedPluginId) {
    delete next[scopedPluginId];
  }
  for (const snap of incoming) {
    if (snap && snap.pluginId) {
      next[snap.pluginId] = snap;
    }
  }
  return next;
}

export const pluginAccountsStore = {
  getSnapshot(): PluginAccountsStoreSnapshot {
    return accountsSnap;
  },

  subscribe(listener: () => void): () => void {
    accountsListeners.add(listener);
    return () => {
      accountsListeners.delete(listener);
    };
  },

  setSnapshot(snapshot: PluginPanelAccountsSnapshot | null | undefined): void {
    if (!snapshot || !snapshot.pluginId) return;
    accountsSnap = {
      ...accountsSnap,
      snapshots: {
        ...accountsSnap.snapshots,
        [snapshot.pluginId]: snapshot,
      },
      loadedAt: Date.now(),
    };
    emitAccountsStore();
  },

  async load(opts: { pluginId?: string; fresh?: boolean } = {}): Promise<void> {
    const pluginId = opts.pluginId?.trim() || undefined;
    const fresh = Boolean(opts.fresh);

    const panels = pluginPanelStore.getSnapshot().panels;
    if (!hasRunningConnectedPlugin(panels)) {
      return;
    }

    if (pluginId) {
      const existing = inflightByPlugin.get(pluginId);
      if (existing && !fresh) return existing;
    } else if (inflightAll && !fresh) {
      return inflightAll;
    }

    const isInitial = accountsSnap.loadedAt === 0;
    accountsSnap = {
      ...accountsSnap,
      loading: isInitial,
      refreshing: !isInitial || fresh,
    };
    emitAccountsStore();

    const task = getPluginPanelAccounts(pluginId, fresh)
      .then((res) => {
        const list = Array.isArray(res?.snapshots) ? res.snapshots : [];
        accountsSnap = {
          snapshots: mergeSnapshots(accountsSnap.snapshots, list, pluginId),
          loading: false,
          refreshing: false,
          loadedAt: Date.now(),
        };
        emitAccountsStore();
      })
      .catch(() => {
        accountsSnap = {
          ...accountsSnap,
          loading: false,
          refreshing: false,
        };
        emitAccountsStore();
      })
      .finally(() => {
        if (pluginId) {
          if (inflightByPlugin.get(pluginId) === task) {
            inflightByPlugin.delete(pluginId);
          }
        } else if (inflightAll === task) {
          inflightAll = null;
        }
      });

    if (pluginId) {
      inflightByPlugin.set(pluginId, task);
    } else {
      inflightAll = task;
    }
    return task;
  },
};

function handleFocusOrVisible(): void {
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
  const now = Date.now();
  if (now - lastFocusRefreshAt < FOCUS_THROTTLE_MS) return;
  const panels = pluginPanelStore.getSnapshot().panels;
  if (!hasRunningConnectedPlugin(panels)) return;
  lastFocusRefreshAt = now;
  void pluginAccountsStore.load({ fresh: false });
}

function handleDirtyEvent(ev: Event): void {
  const detail = (ev as CustomEvent<{ pluginId?: unknown }>)?.detail;
  const pluginId = typeof detail?.pluginId === 'string' && detail.pluginId.trim() ? detail.pluginId.trim() : undefined;
  const prevPanels = pluginPanelStore.getSnapshot().panels;
  const alreadyActive = hasRunningConnectedPlugin(prevPanels);
  const prevPanelReady = pluginId
    ? prevPanels.some((p) => p.pluginId === pluginId && p.enabled && p.daemonStatus === 'running' && Boolean(p.modelSync?.connected))
    : alreadyActive;
  if (alreadyActive) {
    void pluginAccountsStore.load({ pluginId, fresh: true });
  }
  void pluginPanelStore
    .load(true)
    .then((nextPanels) => {
      if (!prevPanelReady && hasRunningConnectedPlugin(nextPanels)) {
        void pluginAccountsStore.load({ pluginId, fresh: true });
      }
    })
    .catch(() => undefined);
}

function acquireAccountsPolling(): () => void {
  pollingRefCount += 1;
  if (pollingRefCount === 1 && typeof window !== 'undefined') {
    pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (!hasRunningConnectedPlugin(pluginPanelStore.getSnapshot().panels)) return;
      void pluginAccountsStore.load({ fresh: false });
    }, POLL_INTERVAL_MS);
    window.addEventListener('focus', handleFocusOrVisible);
    window.addEventListener(ACCOUNTS_DIRTY_EVENT, handleDirtyEvent);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleFocusOrVisible);
    }
  }
  return () => {
    pollingRefCount = Math.max(0, pollingRefCount - 1);
    if (pollingRefCount === 0 && typeof window !== 'undefined') {
      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      window.removeEventListener('focus', handleFocusOrVisible);
      window.removeEventListener(ACCOUNTS_DIRTY_EVENT, handleDirtyEvent);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleFocusOrVisible);
      }
    }
  };
}

function usePluginQuotaData(): {
  panels: PluginPanelSummary[];
  accountsState: PluginAccountsStoreSnapshot;
} {
  const panelState = useSyncExternalStore(
    pluginPanelStore.subscribe,
    pluginPanelStore.getSnapshot,
    pluginPanelStore.getSnapshot,
  );
  const accountsState = useSyncExternalStore(
    pluginAccountsStore.subscribe,
    pluginAccountsStore.getSnapshot,
    pluginAccountsStore.getSnapshot,
  );

  const active = hasRunningConnectedPlugin(panelState.panels);

  useEffect(() => {
    if (!panelDiscoveryTriggered && panelState.loadedAt === 0 && !panelState.loading) {
      panelDiscoveryTriggered = true;
      void pluginPanelStore.load(false).catch(() => {
        panelDiscoveryTriggered = false;
      });
    }
  }, [panelState.loadedAt, panelState.loading]);

  useEffect(() => acquireAccountsPolling(), []);

  useEffect(() => {
    if (active && accountsState.loadedAt === 0 && !accountsState.loading) {
      void pluginAccountsStore.load({ fresh: false });
    }
  }, [active, accountsState.loadedAt, accountsState.loading]);

  return { panels: panelState.panels, accountsState };
}

// ---------------------------------------------------------------------------
// 3. Model & Provider Matcher + Active Account Resolution
// ---------------------------------------------------------------------------

interface MatchedPlugin {
  panel: PluginPanelSummary;
  hintModelIds: string[];
  hintSourceIds: string[];
  hintSourceLabel: string | null;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function stripKnownModelPrefixes(raw: string): string[] {
  const out = new Set<string>();
  const trimmed = raw.trim();
  if (!trimmed) return [];
  out.add(trimmed);
  for (const prefix of ['profile:', 'custom:']) {
    if (trimmed.startsWith(prefix)) {
      const rest = trimmed.slice(prefix.length).trim();
      if (rest) out.add(rest);
    }
  }
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx > 0 && slashIdx < trimmed.length - 1) {
    out.add(trimmed.slice(slashIdx + 1).trim());
  }
  return [...out];
}

function matchRouteNameAgainstPanel(
  label: string | null | undefined,
  panel: PluginPanelSummary,
): { matched: boolean; sourceLabel: string | null } {
  const raw = asNonEmptyString(label);
  if (!raw) return { matched: false, sourceLabel: null };
  const lower = raw.toLowerCase();
  const providerName = (panel.modelSync?.providerName || '').trim();
  const providerLower = providerName.toLowerCase();
  const titleLower = (panel.title || '').trim().toLowerCase();

  if ((providerLower && lower === providerLower) || (titleLower && lower === titleLower)) {
    return { matched: true, sourceLabel: null };
  }
  if (providerLower) {
    const perSourcePrefix = `${providerLower} · `;
    if (lower.startsWith(perSourcePrefix)) {
      const suffix = raw.slice(perSourcePrefix.length).trim();
      return { matched: true, sourceLabel: suffix || null };
    }
  }
  return { matched: false, sourceLabel: null };
}

function matchProviderToPlugin(
  panels: PluginPanelSummary[],
  providerId?: string | null,
  providerName?: string | null,
): MatchedPlugin | null {
  const running = panels.filter(
    (p) => p.enabled && p.daemonStatus === 'running' && Boolean(p.modelSync?.connected),
  );
  if (running.length === 0) return null;

  const cleanId = asNonEmptyString(providerId);
  if (cleanId) {
    for (const panel of running) {
      const ids = panel.modelSync?.managedProviderIds;
      if (Array.isArray(ids) && ids.includes(cleanId)) {
        const nameCheck = matchRouteNameAgainstPanel(providerName, panel);
        return { panel, hintModelIds: [], hintSourceIds: [], hintSourceLabel: nameCheck.sourceLabel };
      }
    }
  }

  for (const panel of running) {
    const nameCheck = matchRouteNameAgainstPanel(providerName, panel);
    if (nameCheck.matched) {
      return { panel, hintModelIds: [], hintSourceIds: [], hintSourceLabel: nameCheck.sourceLabel };
    }
  }
  return null;
}

function matchModelToPlugin(
  panels: PluginPanelSummary[],
  modelId?: string | null,
  models?: Array<Record<string, unknown>>,
  routeLabel?: string | null,
): MatchedPlugin | null {
  const running = panels.filter(
    (p) => p.enabled && p.daemonStatus === 'running' && Boolean(p.modelSync?.connected),
  );
  if (running.length === 0) return null;

  const cleanModelId = asNonEmptyString(modelId);
  const modelObj =
    cleanModelId && Array.isArray(models)
      ? models.find((m) => m && typeof m === 'object' && m.id === cleanModelId)
      : undefined;

  const providerIds = new Set<string>();
  const profileCandidates = new Set<string>();
  const modelKeyCandidates = new Set<string>();
  const hintModelIds: string[] = [];
  const hintSourceIds: string[] = [];

  if (cleanModelId) {
    hintModelIds.push(cleanModelId);
    for (const v of stripKnownModelPrefixes(cleanModelId)) {
      profileCandidates.add(v);
      modelKeyCandidates.add(v);
    }
  }

  if (modelObj) {
    const nestedProvider =
      modelObj.provider && typeof modelObj.provider === 'object'
        ? (modelObj.provider as Record<string, unknown>)
        : null;
    for (const cand of [modelObj.providerId, modelObj.keyId, nestedProvider?.id]) {
      const s = asNonEmptyString(cand);
      if (s) providerIds.add(s);
    }
    // Unified profiles carry their pool source explicitly; use it before any
    // suffix/order guessing (two sources can share the same native model id).
    for (const cand of [modelObj.sourceId, modelObj.source, modelObj.sourceKey]) {
      const s = asNonEmptyString(cand);
      if (s) hintSourceIds.push(s);
    }
    const prefixedId = asNonEmptyString(modelObj.prefixedId);
    if (prefixedId) {
      const slash = prefixedId.indexOf('/');
      if (slash > 0) hintSourceIds.push(prefixedId.slice(0, slash));
    }
    for (const cand of [modelObj.profileId, modelObj.id]) {
      const s = asNonEmptyString(cand);
      if (s) {
        for (const v of stripKnownModelPrefixes(s)) {
          profileCandidates.add(v);
        }
      }
    }
    for (const cand of [modelObj.modelId, modelObj.rawId, modelObj.upstreamModel, modelObj.id]) {
      const s = asNonEmptyString(cand);
      if (s) {
        hintModelIds.push(s);
        for (const v of stripKnownModelPrefixes(s)) {
          modelKeyCandidates.add(v);
        }
      }
    }
  }

  const modelProviderName = modelObj ? asNonEmptyString(modelObj.providerName) : null;
  const effectiveRouteLabel = modelProviderName || asNonEmptyString(routeLabel);

  // 1. Exact managedProviderIds match
  if (providerIds.size > 0) {
    for (const panel of running) {
      const managed = panel.modelSync?.managedProviderIds;
      if (Array.isArray(managed) && managed.some((id) => providerIds.has(id))) {
        const nameCheck = matchRouteNameAgainstPanel(effectiveRouteLabel, panel);
        return { panel, hintModelIds, hintSourceIds, hintSourceLabel: nameCheck.sourceLabel };
      }
    }
  }

  // 2. Exact managedProfileIds match
  if (profileCandidates.size > 0) {
    for (const panel of running) {
      const managed = panel.modelSync?.managedProfileIds;
      if (Array.isArray(managed) && managed.some((id) => profileCandidates.has(id))) {
        const nameCheck = matchRouteNameAgainstPanel(effectiveRouteLabel, panel);
        return { panel, hintModelIds, hintSourceIds, hintSourceLabel: nameCheck.sourceLabel };
      }
    }
  }

  // 3. selectedModelKeys match (exact or native suffix when unique)
  if (modelKeyCandidates.size > 0) {
    for (const panel of running) {
      const keys = panel.modelSync?.selectedModelKeys;
      if (!Array.isArray(keys) || keys.length === 0) continue;
      const hit = keys.some((key) => {
        if (modelKeyCandidates.has(key)) return true;
        const slash = key.indexOf('/');
        if (slash > 0 && modelKeyCandidates.has(key.slice(slash + 1))) return true;
        return false;
      });
      if (hit) {
        const nameCheck = matchRouteNameAgainstPanel(effectiveRouteLabel, panel);
        return { panel, hintModelIds, hintSourceIds, hintSourceLabel: nameCheck.sourceLabel };
      }
    }
  }

  // 4. Fallback: routeLabel / modelObj.providerName vs providerName or title (including `per-source` ` · ` prefix)
  for (const candidateLabel of [modelProviderName, routeLabel]) {
    if (!asNonEmptyString(candidateLabel)) continue;
    for (const panel of running) {
      const nameCheck = matchRouteNameAgainstPanel(candidateLabel, panel);
      if (nameCheck.matched) {
        return { panel, hintModelIds, hintSourceIds, hintSourceLabel: nameCheck.sourceLabel };
      }
    }
  }

  return null;
}

function resolvePreferredSourceId(
  snapshot: PluginPanelAccountsSnapshot,
  matched: MatchedPlugin,
): string | null {
  const sourceIds = new Set<string>();
  for (const s of snapshot.sources) sourceIds.add(s.id);
  for (const a of snapshot.accounts) sourceIds.add(a.sourceId);

  // 0. Explicit source hint carried by the model object
  for (const sid of matched.hintSourceIds) {
    if (sourceIds.has(sid)) return sid;
  }

  // 1. Prefix from modelId (e.g. `<sourceId>/<model>`)
  for (const raw of matched.hintModelIds) {
    for (const candidate of [raw, raw.replace(/^(?:profile|custom):/, '')]) {
      const slash = candidate.indexOf('/');
      if (slash > 0) {
        const prefix = candidate.slice(0, slash).trim();
        if (sourceIds.has(prefix)) return prefix;
      }
    }
  }

  // 2. per-source suffix label match
  if (matched.hintSourceLabel) {
    const targetLower = matched.hintSourceLabel.toLowerCase();
    const byLabel = snapshot.sources.find(
      (s) => s.label.toLowerCase() === targetLower || s.id.toLowerCase() === targetLower,
    );
    if (byLabel) return byLabel.id;
  }

  // 3. selectedModelKeys prefix matching a model suffix
  //    Multiple sources can expose the same native model id (e.g. workbuddy-cn
  //    and workbuddy-global both have deepseek-v4.1-flash). Only trust this step
  //    when every hit points at the same source; otherwise guessing the first
  //    key would silently pin the wrong source.
  const keys = matched.panel.modelSync?.selectedModelKeys ?? [];
  const prefixHits = new Set<string>();
  for (const raw of matched.hintModelIds) {
    const clean = raw.replace(/^(?:profile|custom):/, '');
    for (const key of keys) {
      const slash = key.indexOf('/');
      if (slash <= 0) continue;
      if (key === clean || key.slice(slash + 1) === clean) {
        const prefix = key.slice(0, slash);
        if (sourceIds.has(prefix)) prefixHits.add(prefix);
      }
    }
  }
  if (prefixHits.size === 1) return [...prefixHits][0];

  // 4. Single source or first source with active accounts
  if (snapshot.sources.length === 1) return snapshot.sources[0].id;
  const activeSrc = snapshot.sources.find((s) => s.activeAccounts > 0);
  if (activeSrc) return activeSrc.id;
  const activeAcct = snapshot.accounts.find((a) => a.active);
  if (activeAcct) return activeAcct.sourceId;
  return snapshot.sources[0]?.id ?? snapshot.accounts[0]?.sourceId ?? null;
}

function pickActiveAccount(
  snapshot: PluginPanelAccountsSnapshot,
  preferredSourceId: string | null,
): {
  source: PluginPanelAccountSourceBucket | null;
  account: PluginPanelAccountEntry | null;
} {
  const source = preferredSourceId
    ? snapshot.sources.find((s) => s.id === preferredSourceId) ?? null
    : null;
  const pool = preferredSourceId
    ? snapshot.accounts.filter((a) => a.sourceId === preferredSourceId)
    : snapshot.accounts;

  const pickFrom = (list: PluginPanelAccountEntry[], bucket: PluginPanelAccountSourceBucket | null) => {
    if (list.length === 0) return null;
    if (bucket?.activeAccountId) {
      const byId = list.find((a) => a.id === bucket.activeAccountId);
      if (byId) return byId;
    }
    return (
      list.find((a) => a.active && !a.expired) ??
      list.find((a) => a.active) ??
      list.find((a) => a.preferred && !a.expired && a.enabled) ??
      list.find((a) => !a.expired && a.enabled) ??
      list[0]
    );
  };

  let account = pickFrom(pool, source);
  if (!account && pool !== snapshot.accounts) {
    account = pickFrom(snapshot.accounts, null);
  }
  const resolvedSource =
    source ?? (account ? snapshot.sources.find((s) => s.id === account.sourceId) ?? null : null);
  return { source: resolvedSource, account };
}

// ---------------------------------------------------------------------------
// 4. Formatting & Tone Helpers
// ---------------------------------------------------------------------------

function shortenAccountLabel(label: string, maxLen = 14): string {
  const trimmed = (label || '').trim();
  if (!trimmed) return '';
  const atIdx = trimmed.indexOf('@');
  const base = atIdx > 0 ? trimmed.slice(0, atIdx) : trimmed;
  if (base.length <= maxLen) return base;
  return `${base.slice(0, maxLen - 1)}…`;
}

function shortenText(label: string, maxLen = 14): string {
  const trimmed = (label || '').trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

function formatNumber(val: number): string {
  if (!Number.isFinite(val)) return '0';
  if (Math.abs(val) >= 1_000_000) return `${(val / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (Math.abs(val) >= 100_000) return `${Math.round(val / 1000)}k`;
  if (Number.isInteger(val)) return val.toLocaleString('en-US');
  return Number(val.toFixed(2)).toString();
}

function formatCredits(val: number, unit: string | null | undefined, locale: ExtrasLocale): string {
  const copy = getCopy(locale);
  const rawUnit = (unit || '').trim();
  const lower = rawUnit.toLowerCase();
  if (rawUnit === '$' || lower === 'usd') {
    return `$${val.toFixed(2)}`;
  }
  if (rawUnit === '%') {
    return `${Math.round(val)}%`;
  }
  const num = formatNumber(val);
  if (!rawUnit || lower === 'credits' || lower === 'credit' || lower === 'points' || lower === 'point' || lower === 'cr') {
    return `${num} ${copy.creditsUnit}`;
  }
  return `${num} ${rawUnit}`;
}

function computePackagePct(pkg: PluginPanelAccountCreditPackage): number {
  if (pkg.size <= 0) return pkg.remain > 0 ? 100 : 0;
  return Math.max(0, Math.min(100, (pkg.remain / pkg.size) * 100));
}

function pctTone(pct: number): Tone {
  if (pct <= 15) return 'err';
  if (pct <= 35) return 'warn';
  return 'ok';
}

function computeAccountTone(
  account: PluginPanelAccountEntry | null,
  snapshot: PluginPanelAccountsSnapshot,
): Tone {
  if (snapshot.totalAccounts === 0) return 'warn';
  if (snapshot.activeAccounts === 0) return 'err';
  if (!account) return 'warn';
  if (account.expired) return 'err';
  if (account.cooling) return 'warn';
  const credits = account.credits;
  if (credits) {
    if (typeof credits.expiringSoon === 'number' && credits.expiringSoon > 0) return 'warn';
    if (typeof credits.total === 'number' && typeof credits.limit === 'number' && credits.limit > 0) {
      if (credits.total / credits.limit <= 0.2) return 'warn';
    } else if (credits.packages.length > 0) {
      const totalSize = credits.packages.reduce((sum, p) => sum + (p.size > 0 ? p.size : 0), 0);
      const totalRemain = credits.packages.reduce((sum, p) => sum + Math.max(0, p.remain), 0);
      if (totalSize > 0 && totalRemain / totalSize <= 0.2) return 'warn';
    }
  }
  return 'ok';
}

function formatShortClock(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const diffMs = ms - Date.now();
  if (diffMs > 0 && diffMs < 7 * 24 * 60 * 60 * 1000) {
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${mm}/${dd} ${hh}:${min}`;
  }
  return `${mm}/${dd}`;
}

function formatCountdown(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '';
  const diff = ms - Date.now();
  if (diff <= 0) return '';
  const totalMin = Math.floor(diff / 60_000);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;
  if (days >= 1) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours >= 1) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${Math.max(1, mins)}m`;
}

function formatPillSummary(
  account: PluginPanelAccountEntry | null,
  source: PluginPanelAccountSourceBucket | null,
  snapshot: PluginPanelAccountsSnapshot,
  panelTitle: string,
  locale: ExtrasLocale,
): { text: string; tooltip: string } {
  const copy = getCopy(locale);
  const sourceLabel = source?.label || (account?.sourceId ?? '');

  if (snapshot.totalAccounts === 0) {
    return {
      text: `${shortenText(panelTitle, 12)} · ${copy.noAccounts}`,
      tooltip: `${panelTitle} · ${copy.noAccounts}`,
    };
  }

  if (snapshot.activeAccounts === 0 && (!account || account.expired)) {
    return {
      text: copy.accountExpired,
      tooltip: account
        ? `${panelTitle} · ${account.label}${sourceLabel ? ` (${sourceLabel})` : ''} · ${copy.accountExpired}`
        : `${panelTitle} · ${copy.accountExpired}`,
    };
  }

  if (!account) {
    return {
      text: shortenText(panelTitle, 18),
      tooltip: panelTitle,
    };
  }

  const shortName = shortenAccountLabel(account.label, 14);
  const hasCredits = account.credits !== null && typeof account.credits.total === 'number';
  const creditStr = hasCredits ? formatCredits(account.credits!.total!, account.credits!.unit, locale) : '';

  const text = hasCredits
    ? `${shortName} · ${creditStr}`
    : sourceLabel
      ? `${shortName} · ${shortenText(sourceLabel, 12)}`
      : shortName;

  const parts = [panelTitle, account.label];
  if (sourceLabel) parts.push(sourceLabel);
  if (creditStr) parts.push(creditStr);
  if (account.cooling) parts.push(copy.cooling);
  if (account.expired) parts.push(copy.expired);
  return { text, tooltip: parts.join(' · ') };
}

function formatTpl(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (_m, key: string) => String(vars[key] ?? ''));
}

// ---------------------------------------------------------------------------
// 5. Inline SVG Icons (tiny, crisp, zero dependency)
// ---------------------------------------------------------------------------

function RefreshIcon({ spinning }: { spinning?: boolean }): React.ReactElement {
  return (
    <svg
      viewBox="0 0 16 16"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={spinning ? 'kx-pq-spin' : undefined}
      aria-hidden="true"
    >
      <path d="M13.5 8a5.5 5.5 0 1 1-1.42-3.7" />
      <path d="M13.5 2.75v2.75h-2.75" />
    </svg>
  );
}

function CheckIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 16 16"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.2 8.4 6.5 11.7 12.8 4.8" />
    </svg>
  );
}

function ChevronRightIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 16 16"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 3.5 10.5 8 6 12.5" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// 6. Component A: `PluginPackComposerQuotaPill`
// ---------------------------------------------------------------------------

interface PopoverPosition {
  left: number;
  bottom?: number;
  top?: number;
  maxHeight: number;
}

export function PluginPackComposerQuotaPill(
  props: PluginPackComposerQuotaPillProps,
): React.ReactElement | null {
  const { modelId, models, routeLabel, busy, locale, client, toast, renderModalHost = true } = props;
  const loc = normalizeLocale(locale);
  const copy = getCopy(loc);

  const { panels, accountsState } = usePluginQuotaData();

  const matched = useMemo(
    () => matchModelToPlugin(panels, modelId, models, routeLabel),
    [panels, modelId, models, routeLabel],
  );

  const snapshot = matched ? accountsState.snapshots[matched.panel.pluginId] ?? null : null;

  const [preferredSourceOverride, setPreferredSourceOverride] = useState<string | null>(null);
  const preferredSourceId = useMemo(() => {
    if (!snapshot || !matched) return null;
    if (preferredSourceOverride && snapshot.sources.some((s) => s.id === preferredSourceOverride)) {
      return preferredSourceOverride;
    }
    return resolvePreferredSourceId(snapshot, matched);
  }, [snapshot, matched, preferredSourceOverride]);

  const { source: activeSource, account: activeAccount } = useMemo(() => {
    if (!snapshot) return { source: null, account: null };
    return pickActiveAccount(snapshot, preferredSourceId);
  }, [snapshot, preferredSourceId]);

  // Refresh remaining credits right after each AI reply finishes (`busy: true -> false`).
  const prevBusyRef = useRef<boolean>(Boolean(busy));
  const busyPluginId = matched?.panel.pluginId ?? null;
  useEffect(() => {
    const wasBusy = prevBusyRef.current;
    prevBusyRef.current = Boolean(busy);
    if (!wasBusy || busy || !busyPluginId) return;
    const timer = setTimeout(() => {
      void pluginAccountsStore.load({ pluginId: busyPluginId, fresh: true });
    }, BUSY_FINISH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [busy, busyPluginId]);

  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<PopoverPosition | null>(null);
  const [busyActionKey, setBusyActionKey] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);

  // Close popover when active model changes or plugin disconnects.
  useEffect(() => {
    setOpen(false);
    setPreferredSourceOverride(null);
  }, [modelId, matched?.panel.pluginId]);

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(POPOVER_WIDTH_PX, vw - VIEWPORT_MARGIN_PX * 2);
    const left = Math.max(VIEWPORT_MARGIN_PX, Math.min(rect.left, vw - width - VIEWPORT_MARGIN_PX));
    const spaceAbove = rect.top - VIEWPORT_MARGIN_PX * 2;
    const spaceBelow = vh - rect.bottom - VIEWPORT_MARGIN_PX * 2;
    if (spaceAbove >= 220 || spaceAbove >= spaceBelow) {
      setPos({
        left,
        bottom: vh - rect.top + 8,
        maxHeight: Math.max(180, Math.min(520, spaceAbove - 8)),
      });
    } else {
      setPos({
        left,
        top: rect.bottom + 8,
        maxHeight: Math.max(180, Math.min(520, spaceBelow - 8)),
      });
    }
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const onRelayout = () => updatePosition();
    window.addEventListener('resize', onRelayout);
    window.addEventListener('scroll', onRelayout, true);
    return () => {
      window.removeEventListener('resize', onRelayout);
      window.removeEventListener('scroll', onRelayout, true);
    };
  }, [open, updatePosition, snapshot]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const executeAction = useCallback(
    async (
      key: string,
      req: PluginPanelAccountActionRequest,
      successMsg: string,
      failMsg: string,
      fallbackFreshOnUnsupported = false,
    ) => {
      if (busyActionKey) return;
      setBusyActionKey(key);
      try {
        const res = await runPluginPanelAccountAction(req);
        if (res.snapshot) {
          pluginAccountsStore.setSnapshot(res.snapshot);
        } else if (res.ok) {
          await pluginAccountsStore.load({ pluginId: req.pluginId, fresh: true });
        }
        if (res.ok) {
          if (req.action === 'prefer' && req.sourceId) {
            setPreferredSourceOverride(req.sourceId);
          }
          toast?.(res.message || successMsg, true);
        } else {
          toast?.(res.error || failMsg, false);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (fallbackFreshOnUnsupported && /does not support account actions/i.test(msg)) {
          await pluginAccountsStore.load({ pluginId: req.pluginId, fresh: true });
          toast?.(successMsg, true);
        } else {
          toast?.(msg || failMsg, false);
        }
      } finally {
        setBusyActionKey(null);
      }
    },
    [busyActionKey, toast],
  );

  const handleToggleOpen = useCallback(() => {
    setOpen((prev) => {
      const next = !prev;
      if (next && matched) {
        if (Date.now() - accountsSnap.loadedAt > 10_000) {
          void pluginAccountsStore.load({ pluginId: matched.panel.pluginId, fresh: false });
        }
      }
      return next;
    });
  }, [matched]);

  const modalHost =
    renderModalHost && client ? (
      <PluginPackPanelModalHost
        client={client as NonNullable<Parameters<typeof PluginPackPanelModalHost>[0]>['client']}
        locale={locale}
        toast={toast}
      />
    ) : null;

  if (!matched || !snapshot) {
    return modalHost;
  }

  const pluginId = matched.panel.pluginId;
  const panelTitle = snapshot.title || matched.panel.title;
  const tone = computeAccountTone(activeAccount, snapshot);
  const { text: pillText, tooltip: pillTooltip } = formatPillSummary(
    activeAccount,
    activeSource,
    snapshot,
    panelTitle,
    loc,
  );

  const sourceLabelMap = new Map<string, string>();
  for (const s of snapshot.sources) sourceLabelMap.set(s.id, s.label);

  const sameSourceAccounts = activeSource
    ? snapshot.accounts.filter((a) => a.sourceId === activeSource.id)
    : snapshot.accounts;
  const otherSourceAccounts = activeSource
    ? snapshot.accounts.filter((a) => a.sourceId !== activeSource.id)
    : [];
  const showSameSourceList = sameSourceAccounts.length >= 2;
  const showOtherSourceList = otherSourceAccounts.length > 0;

  const isRefreshing = busyActionKey === 'refresh' || accountsState.refreshing;
  const packages = activeAccount?.credits?.packages ?? [];
  const visiblePackages = packages.slice(0, 4);
  const hiddenPackageCount = Math.max(0, packages.length - visiblePackages.length);

  const renderAccountRow = (acct: PluginPanelAccountEntry, showSourceTag: boolean) => {
    const isCurrent = activeAccount ? acct.id === activeAccount.id && acct.sourceId === activeAccount.sourceId : false;
    const rowTone: Tone = acct.expired ? 'err' : acct.cooling ? 'warn' : 'ok';
    const actionKey = `prefer:${acct.sourceId}:${acct.id}`;
    const isSwitching = busyActionKey === actionKey;
    const creditLabel =
      acct.credits !== null && typeof acct.credits.total === 'number'
        ? formatCredits(acct.credits.total, acct.credits.unit, loc)
        : acct.expired
          ? copy.expired
          : acct.cooling
            ? copy.cooling
            : '';
    const srcTag = showSourceTag ? sourceLabelMap.get(acct.sourceId) || acct.sourceId : '';

    return (
      <div
        key={`${acct.sourceId}:${acct.id}`}
        className={`kx-pq-row${isCurrent ? ' is-current' : ''}${acct.expired ? ' is-expired' : ''}`}
      >
        <span className={`kx-pq-dot is-${rowTone}`} aria-hidden="true" />
        <div className="kx-pq-row-main">
          <span className="kx-pq-row-label" title={acct.label}>
            {acct.label}
          </span>
          {srcTag && (
            <span className="kx-pq-row-src" title={srcTag}>
              {srcTag}
            </span>
          )}
        </div>
        {creditLabel && <span className="kx-pq-row-val">{creditLabel}</span>}
        {isCurrent ? (
          <span className="kx-pq-row-cur">{copy.current}</span>
        ) : (
          <button
            type="button"
            className="kx-pq-row-btn"
            disabled={Boolean(busyActionKey) || acct.expired}
            onClick={() => {
              void executeAction(
                actionKey,
                {
                  pluginId,
                  action: 'prefer',
                  sourceId: acct.sourceId,
                  vendor: acct.vendor,
                  region: acct.region,
                  accountId: acct.id,
                },
                copy.switchedSuccess,
                copy.switchFailed,
              );
            }}
          >
            {isSwitching ? copy.switching : copy.switchTo}
          </button>
        )}
      </div>
    );
  };

  const popoverNode =
    open && pos && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={popRef}
            className="kx-pq-pop"
            role="dialog"
            aria-label={panelTitle}
            data-plugin-quota-popover={pluginId}
            style={{
              left: `${pos.left}px`,
              ...(pos.bottom !== undefined ? { bottom: `${pos.bottom}px` } : {}),
              ...(pos.top !== undefined ? { top: `${pos.top}px` } : {}),
              maxHeight: `${pos.maxHeight}px`,
            }}
          >
            <div className="kx-pq-pop-hd">
              <div className="kx-pq-pop-hd-left">
                <span className="kx-pq-pop-title" title={panelTitle}>
                  {panelTitle}
                </span>
                {activeSource && (
                  <span className="kx-pq-src-pill" title={activeSource.label}>
                    {activeSource.label}
                  </span>
                )}
              </div>
              <button
                type="button"
                className="kx-pq-icon-btn"
                title={copy.refresh}
                aria-label={copy.refresh}
                disabled={Boolean(busyActionKey)}
                onClick={() => {
                  void executeAction(
                    'refresh',
                    {
                      pluginId,
                      action: 'refresh',
                      sourceId: activeSource?.id,
                      vendor: activeSource?.vendor,
                      region: activeSource?.region,
                    },
                    copy.refreshed,
                    copy.refreshFailed,
                    true,
                  );
                }}
              >
                <RefreshIcon spinning={isRefreshing} />
              </button>
            </div>

            <div className="kx-pq-pop-body">
              {activeAccount ? (
                <div className={`kx-pq-card is-${tone}`}>
                  <div className="kx-pq-card-top">
                    <div className="kx-pq-card-id">
                      <span className="kx-pq-card-email" title={activeAccount.label}>
                        {activeAccount.label}
                      </span>
                      {activeAccount.plan && (
                        <span className="kx-pq-plan-pill">{activeAccount.plan}</span>
                      )}
                    </div>
                    <span className={`kx-pq-status-pill is-${tone}`}>
                      {activeAccount.expired
                        ? copy.expired
                        : activeAccount.cooling
                          ? copy.cooling
                          : copy.activeNow}
                    </span>
                  </div>

                  {activeAccount.credits && typeof activeAccount.credits.total === 'number' && (
                    <div className="kx-pq-total-row">
                      <span className="kx-pq-total-val">
                        {formatCredits(activeAccount.credits.total, activeAccount.credits.unit, loc)}
                      </span>
                      {typeof activeAccount.credits.expiringSoon === 'number' &&
                      activeAccount.credits.expiringSoon > 0 ? (
                        <span className="kx-pq-total-sub is-warn">
                          {copy.expiringSoon} {formatNumber(activeAccount.credits.expiringSoon)}
                        </span>
                      ) : typeof activeAccount.credits.limit === 'number' &&
                        activeAccount.credits.limit > 0 &&
                        typeof activeAccount.credits.used === 'number' ? (
                        <span className="kx-pq-total-sub">
                          {copy.usedOf} {formatNumber(activeAccount.credits.used)} /{' '}
                          {formatNumber(activeAccount.credits.limit)}
                        </span>
                      ) : null}
                    </div>
                  )}

                  {visiblePackages.length > 0 && (
                    <div className="kx-pq-pkgs">
                      {visiblePackages.map((pkg, idx) => {
                        const pct = computePackagePct(pkg);
                        const pTone = pctTone(pct);
                        const pctText = `${Math.round(pct)}%`;
                        const targetMs = pkg.resetAtMs ?? pkg.expiresAtMs ?? null;
                        const isReset = Boolean(pkg.resetAtMs);
                        const clock = formatShortClock(targetMs);
                        const cd = formatCountdown(targetMs);
                        const dateHint = clock
                          ? `${isReset ? copy.resetLabel : copy.expiresLabel} ${clock}`
                          : cd;

                        return (
                          <div key={`${pkg.name}:${idx}`} className={`kx-pq-pkg is-${pTone}`}>
                            <div className="kx-pq-pkg-top">
                              <span className="kx-pq-pkg-name" title={pkg.name}>
                                {pkg.name}
                              </span>
                              <span className={`kx-pq-pkg-pct is-${pTone}`}>{pctText}</span>
                            </div>
                            <div className="kx-pq-bar" aria-hidden="true">
                              <div
                                className={`kx-pq-bar-fill is-${pTone}`}
                                style={{ width: `${Math.max(pct > 0 ? 2 : 0, pct)}%` }}
                              />
                            </div>
                            <div className="kx-pq-pkg-foot">
                              <span className="kx-pq-pkg-nums">
                                {formatNumber(pkg.remain)} / {formatNumber(pkg.size)}
                              </span>
                              {dateHint && <span className="kx-pq-pkg-date">{dateHint}</span>}
                            </div>
                          </div>
                        );
                      })}
                      {hiddenPackageCount > 0 && (
                        <div className="kx-pq-pkg-more">
                          {formatTpl(copy.morePackages, { n: hiddenPackageCount })}
                        </div>
                      )}
                    </div>
                  )}

                  {activeAccount.checkin?.supported && (
                    <div className="kx-pq-checkin">
                      {activeAccount.checkin.todayCheckedIn ? (
                        <span className="kx-pq-checkin-done">
                          <CheckIcon />
                          <span>
                            {copy.checkedInToday}
                            {(activeAccount.checkin.todayCredit || activeAccount.checkin.dailyCredit) > 0
                              ? ` (+${formatNumber(
                                  activeAccount.checkin.todayCredit || activeAccount.checkin.dailyCredit,
                                )})`
                              : ''}
                          </span>
                          {activeAccount.checkin.streakDays > 1 && (
                            <span className="kx-pq-checkin-streak">
                              {formatTpl(copy.streakDays, { n: activeAccount.checkin.streakDays })}
                            </span>
                          )}
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="kx-pq-checkin-btn"
                          disabled={Boolean(busyActionKey)}
                          onClick={() => {
                            void executeAction(
                              `checkin:${activeAccount.id}`,
                              {
                                pluginId,
                                action: 'checkin',
                                sourceId: activeAccount.sourceId,
                                vendor: activeAccount.vendor,
                                region: activeAccount.region,
                                accountId: activeAccount.id,
                              },
                              copy.checkInSuccess,
                              copy.checkInFailed,
                            );
                          }}
                        >
                          {busyActionKey === `checkin:${activeAccount.id}`
                            ? copy.checkingIn
                            : `${copy.checkInNow}${
                                activeAccount.checkin.dailyCredit > 0
                                  ? ` +${formatNumber(activeAccount.checkin.dailyCredit)}`
                                  : ''
                              }`}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="kx-pq-empty">
                  <div className="kx-pq-empty-title">{copy.noAccounts}</div>
                  <div className="kx-pq-empty-sub">{copy.noAccountsHint}</div>
                </div>
              )}

              {showSameSourceList && (
                <div className="kx-pq-section">
                  <div className="kx-pq-sec-hd">
                    <span>{copy.switchAccount}</span>
                    <span className="kx-pq-sec-meta">
                      {formatTpl(copy.accountCount, {
                        active: sameSourceAccounts.filter((a) => !a.expired).length,
                        total: sameSourceAccounts.length,
                      })}
                    </span>
                  </div>
                  <div className="kx-pq-list">
                    {sameSourceAccounts.map((acct) => renderAccountRow(acct, false))}
                  </div>
                </div>
              )}

              {showOtherSourceList && (
                <div className="kx-pq-section">
                  <div className="kx-pq-sec-hd">
                    <span>{copy.otherSources}</span>
                    <span className="kx-pq-sec-meta">{otherSourceAccounts.length}</span>
                  </div>
                  <div className="kx-pq-list">
                    {otherSourceAccounts.map((acct) => renderAccountRow(acct, true))}
                  </div>
                </div>
              )}
            </div>

            <div className="kx-pq-pop-ft">
              <button
                type="button"
                className="kx-pq-open-btn"
                onClick={() => {
                  setOpen(false);
                  openPluginPanelModal(pluginId, 'panel', {
                    locale,
                    client: client as NonNullable<Parameters<typeof PluginPackPanelModalHost>[0]>['client'],
                    toast,
                  });
                }}
              >
                <span>{copy.openPool}</span>
                <ChevronRightIcon />
              </button>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`kx-pq-pill is-${tone}${open ? ' is-open' : ''}`}
        title={pillTooltip}
        aria-label={pillTooltip}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-plugin-quota-pill={pluginId}
        onClick={handleToggleOpen}
      >
        <span className={`kx-pq-dot is-${tone}`} aria-hidden="true" />
        <span className="kx-pq-pill-text">{pillText}</span>
      </button>
      {popoverNode}
      {modalHost}
    </>
  );
}

// ---------------------------------------------------------------------------
// 7. Component B: `PluginPackPickerQuotaBadge`
// ---------------------------------------------------------------------------

export function PluginPackPickerQuotaBadge(
  props: PluginPackPickerQuotaBadgeProps,
): React.ReactElement | null {
  const { providerId, providerName, locale, onClosePicker } = props;
  const loc = normalizeLocale(locale);
  const { panels, accountsState } = usePluginQuotaData();

  const matched = useMemo(
    () => matchProviderToPlugin(panels, providerId, providerName),
    [panels, providerId, providerName],
  );

  const snapshot = matched ? accountsState.snapshots[matched.panel.pluginId] ?? null : null;

  const { source, account } = useMemo(() => {
    if (!snapshot || !matched) return { source: null, account: null };
    const prefSrc = resolvePreferredSourceId(snapshot, matched);
    return pickActiveAccount(snapshot, prefSrc);
  }, [snapshot, matched]);

  if (!matched || !snapshot) return null;

  // A unified provider group can hold models from several pool sources (e.g.
  // workbuddy-cn + workbuddy-global). Showing one account here would falsely
  // imply every model in the group uses that account; the footer pill already
  // resolves the account from the selected model's source, so hide the badge.
  const activeSourceCount = snapshot.sources.filter((s) => s.totalAccounts > 0).length;
  if (activeSourceCount > 1) return null;

  const pluginId = matched.panel.pluginId;
  const panelTitle = snapshot.title || matched.panel.title;
  const tone = computeAccountTone(account, snapshot);
  const { text, tooltip } = formatPillSummary(account, source, snapshot, panelTitle, loc);

  return (
    <button
      type="button"
      className={`kx-pq-picker-badge is-${tone}`}
      title={tooltip}
      aria-label={tooltip}
      data-plugin-picker-quota={pluginId}
      onClick={(ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        onClosePicker?.();
        openPluginPanelModal(pluginId, 'panel', { locale });
      }}
    >
      <span className={`kx-pq-dot is-${tone}`} aria-hidden="true" />
      <span className="kx-pq-picker-text">{text}</span>
    </button>
  );
}
