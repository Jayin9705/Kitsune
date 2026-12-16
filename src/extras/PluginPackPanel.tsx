/**
 * Kitsune Native Plugin Pack Panels & One-Click Model Sync UI:
 *   1. `PluginPackCardAction`     — Compact card bottom bar (`打开面板 ›` + sync status pill)
 *                                   mounted inside enabled installed Plugin Pack cards (`vwe`).
 *   2. `PluginPackDrawerSection`  — Live daemon + model connection card mounted near the top
 *                                   of the right-side Plugin Pack detail drawer (`nC`).
 *   3. `PluginPackModelsSection`  — Native Settings -> Models card right below `ModelShareSection`
 *                                   showing enabled model-sync plugin packs with 1-click sync.
 *   4. `PluginPackPanelModal` &   — Singleton portaled large modal (`min(1140px, 94vw) x min(840px, 90vh)`)
 *      `PluginPackPanelModalHost`   housing the persistent embedded Web Panel iframe (Tab 1) and
 *                                   Native One-Click Model Sync configurator (Tab 2).
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  PluginModelSyncMode,
  PluginModelSyncProtocol,
  PluginPanelAgentOption,
  PluginPanelModelCatalog,
  PluginPanelModelItem,
  PluginPanelModelSource,
  PluginPanelProfileCapacity,
  PluginPanelSummary,
  PluginPanelSyncState,
  PluginPanelTestResponse,
} from '../../shared/plugin-panel-types';
import {
  controlPluginPanelDaemon,
  disconnectPluginPanelModels,
  getPluginPanelModels,
  listPluginPanels,
  normalizeLocale,
  openExternalUrl,
  openPluginPanel,
  syncPluginPanelModels,
  testPluginPanelModel,
  type ExtrasLocale,
} from './api';
import { formatContextWindow, type KitsuneWsClientLike } from './ModelShareModal';

export type PluginPanelModalTab = 'panel' | 'models';

export type PluginPanelToastFn = (msg: string, ok?: boolean) => void;

export interface PluginPackCardActionProps {
  pluginId: string;
  enabled: boolean;
  locale?: string;
  client?: KitsuneWsClientLike | null;
  toast?: PluginPanelToastFn | null;
}

export interface PluginPackDrawerSectionProps {
  pluginId: string;
  installed?: boolean;
  enabled: boolean;
  locale?: string;
  client?: KitsuneWsClientLike | null;
  toast?: PluginPanelToastFn | null;
  onEnable?: (() => void) | null;
}

export interface PluginPackModelsSectionProps {
  locale?: string;
  client?: KitsuneWsClientLike | null;
  toast?: PluginPanelToastFn | null;
}

export interface PluginPackPanelModalHostProps {
  locale?: string;
  client?: KitsuneWsClientLike | null;
  toast?: PluginPanelToastFn | null;
}

// ---------------------------------------------------------------------------
// 1. Shared Lightweight Store (`pluginPanelStore`) + Global Modal Controller
// ---------------------------------------------------------------------------

export interface PluginPanelStoreSnapshot {
  panels: PluginPanelSummary[];
  loading: boolean;
  error: string | null;
  loadedAt: number;
}

let panelStoreSnap: PluginPanelStoreSnapshot = {
  panels: [],
  loading: false,
  error: null,
  loadedAt: 0,
};
let panelStoreInflight: Promise<PluginPanelSummary[]> | null = null;
const panelStoreListeners = new Set<() => void>();

function emitPanelStore(): void {
  for (const fn of panelStoreListeners) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

export const pluginPanelStore = {
  getSnapshot(): PluginPanelStoreSnapshot {
    return panelStoreSnap;
  },

  subscribe(listener: () => void): () => void {
    panelStoreListeners.add(listener);
    return () => {
      panelStoreListeners.delete(listener);
    };
  },

  upsertSummary(summary: PluginPanelSummary | null | undefined): void {
    if (!summary || !summary.pluginId) return;
    const idx = panelStoreSnap.panels.findIndex((p) => p.pluginId === summary.pluginId);
    const nextPanels =
      idx === -1
        ? [...panelStoreSnap.panels, summary]
        : panelStoreSnap.panels.map((p, i) => (i === idx ? summary : p));
    panelStoreSnap = {
      ...panelStoreSnap,
      panels: nextPanels,
      loadedAt: Date.now(),
    };
    emitPanelStore();
  },

  async load(force = false): Promise<PluginPanelSummary[]> {
    if (!force && panelStoreSnap.loadedAt > 0 && Date.now() - panelStoreSnap.loadedAt < 3000) {
      return panelStoreSnap.panels;
    }
    if (panelStoreInflight && !force) {
      return panelStoreInflight;
    }
    panelStoreSnap = { ...panelStoreSnap, loading: true, error: null };
    emitPanelStore();

    const promise = listPluginPanels()
      .then((res) => {
        const panels = Array.isArray(res?.panels) ? res.panels : [];
        panelStoreSnap = {
          panels,
          loading: false,
          error: null,
          loadedAt: Date.now(),
        };
        emitPanelStore();
        return panels;
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        panelStoreSnap = {
          ...panelStoreSnap,
          loading: false,
          error: msg,
        };
        emitPanelStore();
        throw err;
      })
      .finally(() => {
        if (panelStoreInflight === promise) {
          panelStoreInflight = null;
        }
      });

    panelStoreInflight = promise;
    return promise;
  },

  reset(): void {
    panelStoreInflight = null;
    panelStoreSnap = { panels: [], loading: false, error: null, loadedAt: 0 };
    emitPanelStore();
  },
};

function usePluginPanelsStore(): PluginPanelStoreSnapshot {
  const [snap, setSnap] = useState<PluginPanelStoreSnapshot>(() => pluginPanelStore.getSnapshot());
  useEffect(() => {
    setSnap(pluginPanelStore.getSnapshot());
    return pluginPanelStore.subscribe(() => {
      setSnap(pluginPanelStore.getSnapshot());
    });
  }, []);
  return snap;
}

// Global Modal Event Bus + Singleton Host Ownership
interface ModalBusState {
  open: boolean;
  pluginId: string | null;
  initialTab: PluginPanelModalTab;
  openSeq: number;
  locale?: string;
  client: KitsuneWsClientLike | null;
  toast: PluginPanelToastFn | null;
}

let modalBusState: ModalBusState = {
  open: false,
  pluginId: null,
  initialTab: 'panel',
  openSeq: 0,
  locale: undefined,
  client: null,
  toast: null,
};
const modalBusListeners = new Set<() => void>();

// Track latest runtime client/toast from any mounted Kitsune host so WS refresh & toasts always work
let ambientClient: KitsuneWsClientLike | null = null;
let ambientToast: PluginPanelToastFn | null = null;
let ambientLocale: string | undefined;

function registerAmbientContext(
  client?: KitsuneWsClientLike | null,
  toast?: PluginPanelToastFn | null,
  locale?: string,
): void {
  if (client) ambientClient = client;
  if (toast) ambientToast = toast;
  if (locale) ambientLocale = locale;
}

function emitModalBus(): void {
  for (const fn of modalBusListeners) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

export function openPluginPanelModal(
  pluginId: string,
  initialTab: PluginPanelModalTab = 'panel',
  ctx?: {
    locale?: string;
    client?: KitsuneWsClientLike | null;
    toast?: PluginPanelToastFn | null;
  },
): void {
  if (!pluginId) return;
  registerAmbientContext(ctx?.client, ctx?.toast, ctx?.locale);
  modalBusState = {
    open: true,
    pluginId,
    initialTab,
    openSeq: modalBusState.openSeq + 1,
    locale: ctx?.locale ?? ambientLocale ?? modalBusState.locale,
    client: ctx?.client ?? ambientClient ?? modalBusState.client,
    toast: ctx?.toast ?? ambientToast ?? modalBusState.toast,
  };
  emitModalBus();
}

export function closePluginPanelModal(): void {
  if (!modalBusState.open) return;
  modalBusState = {
    ...modalBusState,
    open: false,
  };
  emitModalBus();
}

function useModalBusState(): ModalBusState {
  const [st, setSt] = useState<ModalBusState>(() => modalBusState);
  useEffect(() => {
    setSt(modalBusState);
    const fn = () => setSt(modalBusState);
    modalBusListeners.add(fn);
    return () => {
      modalBusListeners.delete(fn);
    };
  }, []);
  return st;
}

// Singleton portal dedup registry so even when multiple Cards + Drawer + ModelsSection
// are mounted simultaneously, only ONE PluginPackPanelModal is ever portaled.
let nextHostId = 1;
let activeHostOwnerId: number | null = null;
const registeredHostIds: number[] = [];
const hostOwnerListeners = new Set<() => void>();

function emitHostOwner(): void {
  for (const fn of hostOwnerListeners) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

function useSingletonHostOwnership(): boolean {
  const hostIdRef = useRef<number>(0);
  if (hostIdRef.current === 0) {
    hostIdRef.current = nextHostId++;
  }
  const myId = hostIdRef.current;

  const [isOwner, setIsOwner] = useState<boolean>(() => activeHostOwnerId === myId);

  useLayoutEffect(() => {
    const onOwnerChange = () => {
      setIsOwner(activeHostOwnerId === myId);
    };
    hostOwnerListeners.add(onOwnerChange);
    registeredHostIds.push(myId);
    if (activeHostOwnerId === null) {
      activeHostOwnerId = myId;
      emitHostOwner();
    } else {
      setIsOwner(activeHostOwnerId === myId);
    }

    return () => {
      hostOwnerListeners.delete(onOwnerChange);
      const idx = registeredHostIds.indexOf(myId);
      if (idx !== -1) registeredHostIds.splice(idx, 1);
      if (activeHostOwnerId === myId) {
        activeHostOwnerId = registeredHostIds[0] ?? null;
        emitHostOwner();
      }
    };
  }, [myId]);

  return isOwner;
}

// ---------------------------------------------------------------------------
// 2. Theme Observer (`<html data-theme>`) & WS Refresh Helpers
// ---------------------------------------------------------------------------

function readCurrentKitsuneTheme(): 'dark' | 'light' {
  if (typeof document === 'undefined') return 'dark';
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr === 'dark') return 'dark';
  if (attr === 'light') return 'light';
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

function useKitsuneTheme(): 'dark' | 'light' {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => readCurrentKitsuneTheme());

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    setTheme(readCurrentKitsuneTheme());
    const observer = new MutationObserver(() => {
      setTheme(readCurrentKitsuneTheme());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-theme-name'],
    });
    return () => observer.disconnect();
  }, []);

  return theme;
}

function notifyModelLayerRefresh(
  client: KitsuneWsClientLike | null | undefined,
  affectedAgents?: string[],
): void {
  const targetClient = client ?? ambientClient;
  if (!targetClient?.post) return;
  try {
    targetClient.post({ type: 'getModelLayer', balances: true });
  } catch {
    // ignore transient ws error
  }
  if (affectedAgents && affectedAgents.length > 0) {
    for (const ag of affectedAgents) {
      const clean = ag.trim();
      if (!clean) continue;
      try {
        targetClient.post({ type: 'getCatalog', agent: clean, refresh: true });
      } catch {
        // ignore transient ws error
      }
    }
  }
}

function resolveOrigin(url: string | null | undefined): string {
  if (!url) return '*';
  try {
    return new URL(url).origin;
  } catch {
    return '*';
  }
}

// ---------------------------------------------------------------------------
// 3. Recommended Model Picker Heuristic & Formatters
// ---------------------------------------------------------------------------

const FLAGSHIP_PATTERNS: Array<{ re: RegExp; weight: number }> = [
  { re: /claude[-_.\s]*(?:sonnet|opus)[-_.\s]*4/i, weight: 100 },
  { re: /claude[-_.\s]*(?:3\.7|3\.5|sonnet|opus)/i, weight: 92 },
  { re: /gpt[-_.\s]*5/i, weight: 95 },
  { re: /gpt[-_.\s]*4\.1|gpt[-_.\s]*4o|o3|o4-mini/i, weight: 88 },
  { re: /gemini[-_.\s]*(?:3|2\.5)[-_.\s]*pro/i, weight: 90 },
  { re: /gemini[-_.\s]*(?:3|2\.5)[-_.\s]*flash/i, weight: 80 },
  { re: /deepseek[-_.\s]*(?:r1|v3|reasoner|chat)/i, weight: 86 },
  { re: /glm[-_.\s]*(?:5|4\.7|4\.6|4\.5|4)/i, weight: 84 },
  { re: /qwen[-_.\s]*(?:3|2\.5)[-_.\s]*(?:coder|max|plus)/i, weight: 82 },
  { re: /kimi[-_.\s]*k2/i, weight: 81 },
  { re: /minimax[-_.\s]*m2|minimax[-_.\s]*m1/i, weight: 78 },
  { re: /doubao|seed/i, weight: 74 },
];

function scoreModelForRecommendation(item: PluginPanelModelItem): number {
  const hay = `${item.id} ${item.name}`;
  let score = 10;
  for (const p of FLAGSHIP_PATTERNS) {
    if (p.re.test(hay)) {
      score = Math.max(score, p.weight);
    }
  }
  if (item.thinkingLevels && item.thinkingLevels.length > 0) score += 4;
  if (item.supportsImages) score += 3;
  if (item.contextWindow && item.contextWindow >= 128_000) score += 2;
  return score;
}

function pickRecommendedModelKeys(
  sources: PluginPanelModelSource[],
  selectedSources: string[],
  limit = 12,
): string[] {
  const safeLimit = Math.max(0, Math.min(12, limit));
  if (safeLimit === 0) return [];

  const activeSet = new Set(selectedSources);
  const candidateSources = sources.filter(
    (s) => s.models.length > 0 && (activeSet.size === 0 || activeSet.has(s.id)),
  );
  const poolSources =
    candidateSources.length > 0 ? candidateSources : sources.filter((s) => s.models.length > 0);
  if (poolSources.length === 0) return [];

  const rankedQueues = poolSources.map((src) =>
    [...src.models]
      .map((m, idx) => ({ item: m, idx, score: scoreModelForRecommendation(m) }))
      .sort((a, b) => b.score - a.score || a.idx - b.idx)
      .map((x) => x.item.prefixedId),
  );

  const picked: string[] = [];
  const seen = new Set<string>();
  let round = 0;
  while (picked.length < safeLimit) {
    let addedInRound = false;
    for (const queue of rankedQueues) {
      if (picked.length >= safeLimit) break;
      if (round < queue.length) {
        const key = queue[round];
        if (!seen.has(key)) {
          seen.add(key);
          picked.push(key);
          addedInRound = true;
        }
      }
    }
    if (!addedInRound) break;
    round += 1;
  }
  return picked;
}

function formatSyncTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

// ---------------------------------------------------------------------------
// 4. Localized Copy (`zh-CN` / `en` / `ja`)
// ---------------------------------------------------------------------------

interface PluginPanelCopy {
  // Card Action
  cardOpenPanel: string;
  cardSynced: (count: number) => string;
  cardDrifted: string;
  cardConnect: string;
  // Drawer Section
  drawerTitle: string;
  drawerEnablePrompt: string;
  drawerEnableBtn: string;
  drawerDaemonRunning: (port: number | null, accounts: number, models: number) => string;
  drawerDaemonStarting: string;
  drawerDaemonStopped: string;
  drawerDaemonError: string;
  drawerSyncConnected: (providerName: string, count: number) => string;
  drawerSyncDrifted: string;
  drawerSyncDisconnected: string;
  drawerOpenPanelBtn: string;
  drawerConnectBtn: string;
  drawerManageModelsBtn: string;
  drawerUpdateModelsBtn: string;
  // Settings -> Models Section
  modelsSecTitle: string;
  modelsSecDesc: string;
  modelsSecRefreshAria: string;
  modelsSecOpenPanel: string;
  modelsSecSyncModels: string;
  modelsSecUpdateSync: string;
  modelsSecStatusRunningSynced: (accounts: number, synced: number) => string;
  modelsSecStatusRunningIdle: (accounts: number) => string;
  modelsSecStatusDrifted: string;
  modelsSecStatusStarting: string;
  modelsSecStatusStopped: string;
  modelsSecStatusError: string;
  // Modal Header & Tabs
  statusRunning: (port: number | null) => string;
  statusStarting: string;
  statusStopped: string;
  statusError: string;
  countsBadge: (accounts: number, models: number) => string;
  tabPanel: string;
  tabModels: string;
  tabSyncedBadge: (count: number) => string;
  tabDriftedBadge: string;
  tabNotConnectedBadge: string;
  actRefresh: string;
  actRestart: string;
  actRestarting: string;
  actOpenExternal: string;
  actClose: string;
  // Tab 1 (Iframe)
  iframeLoading: string;
  iframeStartingHint: string;
  iframeRetry: string;
  stripNotConnected: (modelsCount: number) => string;
  stripNotConnectedCta: string;
  stripDrifted: (port: number | null) => string;
  stripDriftedCta: string;
  // Tab 2 (Model Sync)
  bannerConnected: (providers: number, models: number) => string;
  bannerDrifted: string;
  bannerDisconnected: string;
  gatewayUrlLabel: string;
  apiKeyLabel: string;
  capacityLabel: (selected: number, remaining: number, maxProfiles: number) => string;
  capacityExceeded: (overBy: number, remaining: number) => string;
  modeLabel: string;
  modeUnified: string;
  modeUnifiedHint: string;
  modePerSource: string;
  modePerSourceHint: string;
  protocolLabel: string;
  protocolOpenai: string;
  protocolAnthropic: string;
  providerNameLabel: string;
  providerNamePlaceholder: string;
  providerNamePerSourceHint: string;
  agentsLabel: string;
  agentsAll: string;
  agentsNotInstalled: string;
  sourcesLabel: string;
  sourceMeta: (accounts: number, models: number) => string;
  searchPlaceholder: string;
  searchClearAria: string;
  btnSelectAllVisible: string;
  btnClearAll: string;
  btnRecommended: string;
  groupSelectAll: string;
  groupClear: string;
  groupAccounts: (n: number) => string;
  badgeVision: string;
  badgeThinking: string;
  badgeMaxTokens: (txt: string) => string;
  emptyCatalogTitle: string;
  emptyCatalogDesc: string;
  emptyCatalogCta: string;
  emptySearch: string;
  // Test Result
  testSuccess: (latencyMs: number) => string;
  testFailed: (latencyMs: number) => string;
  // Footer
  lastSyncedAt: (time: string) => string;
  btnDisconnect: string;
  confirmDisconnectPrompt: string;
  btnConfirmDisconnect: string;
  btnCancel: string;
  btnTest: string;
  btnTesting: string;
  btnSync: string;
  btnUpdateSync: string;
  btnSyncing: string;
  // Toasts / Errors
  toastRestarted: (title: string, port: number | null) => string;
  toastRestartFailed: string;
  toastSynced: (providers: number, profiles: number) => string;
  toastSyncFailed: string;
  toastDisconnected: (providers: number, profiles: number) => string;
  toastDisconnectFailed: string;
  toastCappedSelection: (limit: number) => string;
  errOpenPanel: string;
  errLoadModels: string;
}

const COPY: Record<ExtrasLocale, PluginPanelCopy> = {
  'zh-CN': {
    cardOpenPanel: '打开面板',
    cardSynced: (n) => `已连接 ${n} 模型`,
    cardDrifted: '端口已变更',
    cardConnect: '连接模型',
    drawerTitle: '管理面板与模型连接',
    drawerEnablePrompt: '请先启用插件',
    drawerEnableBtn: '启用插件',
    drawerDaemonRunning: (port, accounts, models) =>
      `网关运行中${port ? ` :${port}` : ''} · ${accounts} 个账号 · ${models} 个模型`,
    drawerDaemonStarting: '网关启动中…',
    drawerDaemonStopped: '网关未启动',
    drawerDaemonError: '网关启动异常',
    drawerSyncConnected: (name, count) => `已连接到模型（${name} · ${count} 个模型）`,
    drawerSyncDrifted: '端口已变更，点击更新',
    drawerSyncDisconnected: '未连接到模型',
    drawerOpenPanelBtn: '打开管理面板',
    drawerConnectBtn: '连接到模型',
    drawerManageModelsBtn: '管理模型连接',
    drawerUpdateModelsBtn: '更新模型连接',
    modelsSecTitle: '插件账号池',
    modelsSecDesc: '将已启用插件包管理的本地账号池一键接入 Kitsune 模型列表，实时生效无需重启。',
    modelsSecRefreshAria: '刷新插件账号池状态',
    modelsSecOpenPanel: '打开面板',
    modelsSecSyncModels: '同步模型',
    modelsSecUpdateSync: '更新同步',
    modelsSecStatusRunningSynced: (a, m) => `运行中 · ${a} 个账号 · 已同步 ${m} 个模型`,
    modelsSecStatusRunningIdle: (a) => `运行中 · ${a} 个账号 · 未连接`,
    modelsSecStatusDrifted: '端口已变更 · 点击更新同步',
    modelsSecStatusStarting: '网关启动中…',
    modelsSecStatusStopped: '未启动',
    modelsSecStatusError: '网关异常',
    statusRunning: (port) => (port ? `运行中 :${port}` : '运行中'),
    statusStarting: '启动中…',
    statusStopped: '已停止',
    statusError: '异常',
    countsBadge: (a, m) => `${a} 个账号 · ${m} 个模型`,
    tabPanel: '账号与网关面板',
    tabModels: '连接到 Kitsune 模型',
    tabSyncedBadge: (n) => `已同步 ${n}`,
    tabDriftedBadge: '需更新',
    tabNotConnectedBadge: '未连接',
    actRefresh: '刷新',
    actRestart: '重启网关',
    actRestarting: '重启中…',
    actOpenExternal: '外部浏览器打开',
    actClose: '关闭',
    iframeLoading: '正在启动插件网关并加载管理面板…',
    iframeStartingHint: '首次启动可能需要数秒以发现本地客户端账号',
    iframeRetry: '重新加载',
    stripNotConnected: (m) =>
      m > 0
        ? `尚未将账号池模型连接到 Kitsune（当前已发现 ${m} 个可用模型）`
        : '尚未将账号池模型连接到 Kitsune',
    stripNotConnectedCta: '去一键连接模型 →',
    stripDrifted: (port) =>
      `检测到网关端口已变更为 ${port ? `:${port}` : '新端口'}，已同步的模型端点需要更新`,
    stripDriftedCta: '去更新连接 →',
    bannerConnected: (p, m) => `已连接（${p} 个提供商 · ${m} 个模型）`,
    bannerDrifted: '端口已变更（点击下方「更新同步」即可自动修正端点）',
    bannerDisconnected: '未连接到 Kitsune 模型',
    gatewayUrlLabel: '网关地址',
    apiKeyLabel: '凭据',
    capacityLabel: (sel, rem, max) => `已选 ${sel} / 剩余配额 ${rem}，Kitsune 总上限 ${max}`,
    capacityExceeded: (over, rem) =>
      `已超出可用配额 ${over} 个（最多可选 ${rem} 个），请取消勾选部分模型后再同步`,
    modeLabel: '提供商模式',
    modeUnified: '统一提供商（推荐）',
    modeUnifiedHint: '创建 1 个提供商，模型 ID 自动加来源前缀（如 workbuddy-cn/...）',
    modePerSource: '按来源独立提供商',
    modePerSourceHint: '每个来源独立创建提供商，保留原生模型 ID',
    protocolLabel: '接入协议',
    protocolOpenai: 'OpenAI 兼容（推荐）',
    protocolAnthropic: 'Anthropic 兼容',
    providerNameLabel: '提供商显示名称',
    providerNamePlaceholder: 'WTQ Pool',
    providerNamePerSourceHint: '按来源拆分时作为名称前缀（如 WTQ Pool · WorkBuddy CN）',
    agentsLabel: '生效智能体',
    agentsAll: '全部智能体',
    agentsNotInstalled: '未安装',
    sourcesLabel: '账号来源筛选',
    sourceMeta: (a, m) => `${a} 账号 · ${m} 模型`,
    searchPlaceholder: '搜索模型名称或 ID，如 claude / gpt / deepseek…',
    searchClearAria: '清空搜索',
    btnSelectAllVisible: '全选当前来源',
    btnClearAll: '清空',
    btnRecommended: '推荐精选 (最多 12 个)',
    groupSelectAll: '全选本组',
    groupClear: '取消本组',
    groupAccounts: (n) => `${n} 个活跃账号`,
    badgeVision: '视觉',
    badgeThinking: '思考',
    badgeMaxTokens: (txt) => `输出 ${txt}`,
    emptyCatalogTitle: '暂未检测到可用账号或模型',
    emptyCatalogDesc: '请先在账号面板中扫描本机桌面端、浏览器登录或导入 Qoder PAT，完成后此列表将自动刷新。',
    emptyCatalogCta: '前往账号面板扫描/登录 →',
    emptySearch: '没有匹配的模型，请尝试其他关键词或勾选更多来源',
    testSuccess: (ms) => `连通性测试成功 · ${ms}ms`,
    testFailed: (ms) => `连通性测试失败 · ${ms}ms`,
    lastSyncedAt: (t) => `上次同步 ${t}`,
    btnDisconnect: '断开连接',
    confirmDisconnectPrompt: '确定移除所有已同步的提供商和模型？',
    btnConfirmDisconnect: '确认断开',
    btnCancel: '取消',
    btnTest: '测试对话连通性',
    btnTesting: '测试中…',
    btnSync: '一键同步到 Kitsune 模型',
    btnUpdateSync: '更新同步',
    btnSyncing: '同步中…',
    toastRestarted: (title, port) => `已重启「${title}」网关${port ? ` (:${port})` : ''}`,
    toastRestartFailed: '重启插件网关失败',
    toastSynced: (p, m) => `同步成功：已写入 ${p} 个提供商、${m} 个模型`,
    toastSyncFailed: '同步模型到 Kitsune 失败',
    toastDisconnected: (p, m) => `已断开连接（移除 ${p} 个提供商、${m} 个模型）`,
    toastDisconnectFailed: '断开模型连接失败',
    toastCappedSelection: (lim) => `已按剩余配额上限自动选中前 ${lim} 个模型`,
    errOpenPanel: '无法启动或连接插件管理面板',
    errLoadModels: '获取插件模型目录失败',
  },
  en: {
    cardOpenPanel: 'Open Panel',
    cardSynced: (n) => `${n} synced`,
    cardDrifted: 'Port changed',
    cardConnect: 'Connect models',
    drawerTitle: 'Control Panel & Model Sync',
    drawerEnablePrompt: 'Enable plugin first',
    drawerEnableBtn: 'Enable',
    drawerDaemonRunning: (port, accounts, models) =>
      `Gateway running${port ? ` :${port}` : ''} · ${accounts} accounts · ${models} models`,
    drawerDaemonStarting: 'Starting gateway…',
    drawerDaemonStopped: 'Gateway stopped',
    drawerDaemonError: 'Gateway error',
    drawerSyncConnected: (name, count) => `Connected to Models (${name} · ${count} models)`,
    drawerSyncDrifted: 'Port changed — click to update',
    drawerSyncDisconnected: 'Not connected to Models',
    drawerOpenPanelBtn: 'Open Panel',
    drawerConnectBtn: 'Connect Models',
    drawerManageModelsBtn: 'Manage Sync',
    drawerUpdateModelsBtn: 'Update Sync',
    modelsSecTitle: 'Plugin Account Pools',
    modelsSecDesc: 'Sync local account pools from enabled plugin packs directly into Kitsune Models with one click.',
    modelsSecRefreshAria: 'Refresh plugin pools',
    modelsSecOpenPanel: 'Open Panel',
    modelsSecSyncModels: 'Sync Models',
    modelsSecUpdateSync: 'Update Sync',
    modelsSecStatusRunningSynced: (a, m) => `Running · ${a} accounts · ${m} models synced`,
    modelsSecStatusRunningIdle: (a) => `Running · ${a} accounts · Not connected`,
    modelsSecStatusDrifted: 'Port changed — click to update',
    modelsSecStatusStarting: 'Starting…',
    modelsSecStatusStopped: 'Stopped',
    modelsSecStatusError: 'Error',
    statusRunning: (port) => (port ? `Running :${port}` : 'Running'),
    statusStarting: 'Starting…',
    statusStopped: 'Stopped',
    statusError: 'Error',
    countsBadge: (a, m) => `${a} accounts · ${m} models`,
    tabPanel: 'Accounts & Gateway',
    tabModels: 'Connect to Kitsune Models',
    tabSyncedBadge: (n) => `Synced ${n}`,
    tabDriftedBadge: 'Update',
    tabNotConnectedBadge: 'Not connected',
    actRefresh: 'Refresh',
    actRestart: 'Restart Gateway',
    actRestarting: 'Restarting…',
    actOpenExternal: 'Open in Browser',
    actClose: 'Close',
    iframeLoading: 'Starting plugin gateway and loading control panel…',
    iframeStartingHint: 'First start may take a few seconds to discover local accounts',
    iframeRetry: 'Retry',
    stripNotConnected: (m) =>
      m > 0
        ? `Pool models are not connected to Kitsune yet (${m} models available)`
        : 'Pool models are not connected to Kitsune yet',
    stripNotConnectedCta: 'One-click Connect →',
    stripDrifted: (port) =>
      `Gateway port changed${port ? ` to :${port}` : ''}; synced provider endpoints need an update`,
    stripDriftedCta: 'Update Sync →',
    bannerConnected: (p, m) => `Connected (${p} provider${p === 1 ? '' : 's'} · ${m} model${m === 1 ? '' : 's'})`,
    bannerDrifted: 'Port changed (click Update Sync below to refresh endpoints)',
    bannerDisconnected: 'Not connected to Kitsune Models',
    gatewayUrlLabel: 'Gateway',
    apiKeyLabel: 'Key',
    capacityLabel: (sel, rem, max) => `Selected ${sel} / ${rem} available (Kitsune cap ${max})`,
    capacityExceeded: (over, rem) =>
      `${over} over capacity (max ${rem} selectable). Uncheck some models before syncing.`,
    modeLabel: 'Provider Mode',
    modeUnified: 'Unified Provider (Recommended)',
    modeUnifiedHint: 'Single provider with source-prefixed IDs (e.g. workbuddy-cn/...)',
    modePerSource: 'Per-Source Providers',
    modePerSourceHint: 'Separate provider per source with native unprefixed model IDs',
    protocolLabel: 'Protocol',
    protocolOpenai: 'OpenAI-Compatible (Recommended)',
    protocolAnthropic: 'Anthropic-Compatible',
    providerNameLabel: 'Provider Display Name',
    providerNamePlaceholder: 'WTQ Pool',
    providerNamePerSourceHint: 'Used as name prefix per source (e.g. WTQ Pool · WorkBuddy CN)',
    agentsLabel: 'Target Agents',
    agentsAll: 'All Agents',
    agentsNotInstalled: 'Not installed',
    sourcesLabel: 'Account Sources',
    sourceMeta: (a, m) => `${a} accts · ${m} models`,
    searchPlaceholder: 'Search models by name or ID, e.g. claude / gpt / deepseek…',
    searchClearAria: 'Clear search',
    btnSelectAllVisible: 'Select Visible',
    btnClearAll: 'Clear',
    btnRecommended: 'Recommended (up to 12)',
    groupSelectAll: 'Select group',
    groupClear: 'Clear group',
    groupAccounts: (n) => `${n} active`,
    badgeVision: 'Vision',
    badgeThinking: 'Thinking',
    badgeMaxTokens: (txt) => `max ${txt}`,
    emptyCatalogTitle: 'No accounts or models detected yet',
    emptyCatalogDesc: 'Scan local desktop apps, sign in via browser, or add a Qoder PAT in the Accounts panel — this list updates automatically.',
    emptyCatalogCta: 'Go to Accounts Panel →',
    emptySearch: 'No models match your search or selected sources',
    testSuccess: (ms) => `Connection test passed · ${ms}ms`,
    testFailed: (ms) => `Connection test failed · ${ms}ms`,
    lastSyncedAt: (t) => `Synced ${t}`,
    btnDisconnect: 'Disconnect',
    confirmDisconnectPrompt: 'Remove all synced providers & models?',
    btnConfirmDisconnect: 'Confirm',
    btnCancel: 'Cancel',
    btnTest: 'Test Chat Connectivity',
    btnTesting: 'Testing…',
    btnSync: 'Sync to Kitsune Models',
    btnUpdateSync: 'Update Sync',
    btnSyncing: 'Syncing…',
    toastRestarted: (title, port) => `Restarted ${title} gateway${port ? ` (:${port})` : ''}`,
    toastRestartFailed: 'Failed to restart plugin gateway',
    toastSynced: (p, m) => `Synced ${m} model${m === 1 ? '' : 's'} across ${p} provider${p === 1 ? '' : 's'}`,
    toastSyncFailed: 'Failed to sync models to Kitsune',
    toastDisconnected: (p, m) => `Disconnected (removed ${p} provider${p === 1 ? '' : 's'}, ${m} model${m === 1 ? '' : 's'})`,
    toastDisconnectFailed: 'Failed to disconnect synced models',
    toastCappedSelection: (lim) => `Selected the first ${lim} models to stay within quota`,
    errOpenPanel: 'Unable to start or open plugin panel',
    errLoadModels: 'Failed to load plugin model catalog',
  },
  ja: {
    cardOpenPanel: 'パネルを開く',
    cardSynced: (n) => `${n} モデル連携済`,
    cardDrifted: 'ポート変更',
    cardConnect: 'モデル連携',
    drawerTitle: '管理パネル・モデル連携',
    drawerEnablePrompt: '先にプラグインを有効化してください',
    drawerEnableBtn: '有効化',
    drawerDaemonRunning: (port, accounts, models) =>
      `ゲートウェイ稼働中${port ? ` :${port}` : ''} · ${accounts} アカウント · ${models} モデル`,
    drawerDaemonStarting: 'ゲートウェイ起動中…',
    drawerDaemonStopped: 'ゲートウェイ停止中',
    drawerDaemonError: 'ゲートウェイエラー',
    drawerSyncConnected: (name, count) => `モデル連携済み（${name} · ${count} モデル）`,
    drawerSyncDrifted: 'ポート変更あり・更新が必要',
    drawerSyncDisconnected: 'モデル未連携',
    drawerOpenPanelBtn: '管理パネルを開く',
    drawerConnectBtn: 'モデルへ接続',
    drawerManageModelsBtn: 'モデル連携を管理',
    drawerUpdateModelsBtn: 'モデル連携を更新',
    modelsSecTitle: 'プラグインアカウントプール',
    modelsSecDesc: '有効なプラグインのアカウントプールをワンクリックで Kitsune モデルへ同期します。',
    modelsSecRefreshAria: 'プラグインアカウントプールを更新',
    modelsSecOpenPanel: 'パネルを開く',
    modelsSecSyncModels: 'モデル同期',
    modelsSecUpdateSync: '同期を更新',
    modelsSecStatusRunningSynced: (a, m) => `稼働中 · ${a} アカウント · ${m} モデル同期済`,
    modelsSecStatusRunningIdle: (a) => `稼働中 · ${a} アカウント · 未接続`,
    modelsSecStatusDrifted: 'ポート変更・同期更新が必要',
    modelsSecStatusStarting: '起動中…',
    modelsSecStatusStopped: '停止中',
    modelsSecStatusError: 'エラー',
    statusRunning: (port) => (port ? `稼働中 :${port}` : '稼働中'),
    statusStarting: '起動中…',
    statusStopped: '停止中',
    statusError: 'エラー',
    countsBadge: (a, m) => `${a} アカウント · ${m} モデル`,
    tabPanel: 'アカウント・ゲートウェイ',
    tabModels: 'Kitsune モデルへ接続',
    tabSyncedBadge: (n) => `同期済 ${n}`,
    tabDriftedBadge: '要更新',
    tabNotConnectedBadge: '未接続',
    actRefresh: '更新',
    actRestart: '再起動',
    actRestarting: '再起動中…',
    actOpenExternal: 'ブラウザで開く',
    actClose: '閉じる',
    iframeLoading: 'プラグインゲートウェイを起動しパネルを読み込み中…',
    iframeStartingHint: '初回起動時はアカウント検出に数秒かかる場合があります',
    iframeRetry: '再試行',
    stripNotConnected: (m) =>
      m > 0
        ? `アカウントプールのモデルはまだ Kitsune に未接続です（${m} 件利用可能）`
        : 'アカウントプールのモデルはまだ Kitsune に未接続です',
    stripNotConnectedCta: 'ワンクリック接続へ →',
    stripDrifted: (port) =>
      `ゲートウェイポートが${port ? ` :${port} に` : ''}変更されました。同期の更新が必要です`,
    stripDriftedCta: '接続を更新 →',
    bannerConnected: (p, m) => `接続済み（${p} プロバイダー · ${m} モデル）`,
    bannerDrifted: 'ポート変更あり（下の「同期を更新」で自動修復）',
    bannerDisconnected: 'Kitsune モデル未接続',
    gatewayUrlLabel: 'ゲートウェイ',
    apiKeyLabel: 'キー',
    capacityLabel: (sel, rem, max) => `選択 ${sel} / 残り枠 ${rem}（Kitsune 上限 ${max}）`,
    capacityExceeded: (over, rem) =>
      `残り枠を ${over} 件超過しています（最大 ${rem} 件）。モデルを減らしてください`,
    modeLabel: 'プロバイダー構成',
    modeUnified: '統合プロバイダー（推奨）',
    modeUnifiedHint: '1 つのプロバイダーにソース接頭辞付きモデル ID（workbuddy-cn/...）を登録',
    modePerSource: 'ソース別プロバイダー',
    modePerSourceHint: 'ソースごとに独立したプロバイダーを作成しネイティブ ID を維持',
    protocolLabel: 'プロトコル',
    protocolOpenai: 'OpenAI 互換（推奨）',
    protocolAnthropic: 'Anthropic 互換',
    providerNameLabel: 'プロバイダー表示名',
    providerNamePlaceholder: 'WTQ Pool',
    providerNamePerSourceHint: 'ソース別モードでは接頭辞として使用（例: WTQ Pool · WorkBuddy CN）',
    agentsLabel: '対象エージェント',
    agentsAll: 'すべてのエージェント',
    agentsNotInstalled: '未導入',
    sourcesLabel: 'アカウントソース',
    sourceMeta: (a, m) => `${a}件 · ${m}モデル`,
    searchPlaceholder: 'モデル名・ID を検索（例: claude / gpt / deepseek）…',
    searchClearAria: '検索をクリア',
    btnSelectAllVisible: '表示中を全選択',
    btnClearAll: 'クリア',
    btnRecommended: 'おすすめ（最大 12 件）',
    groupSelectAll: 'すべて選択',
    groupClear: '解除',
    groupAccounts: (n) => `有効 ${n} 件`,
    badgeVision: '画像',
    badgeThinking: '思考',
    badgeMaxTokens: (txt) => `出力 ${txt}`,
    emptyCatalogTitle: '利用可能なアカウントまたはモデルが見つかりません',
    emptyCatalogDesc: '先にアカウントパネルでデスクトップ検出・ログイン・Qoder PAT 登録を行うと自動で反映されます。',
    emptyCatalogCta: 'アカウントパネルへ戻る →',
    emptySearch: '条件に一致するモデルがありません',
    testSuccess: (ms) => `疎通テスト成功 · ${ms}ms`,
    testFailed: (ms) => `疎通テスト失敗 · ${ms}ms`,
    lastSyncedAt: (t) => `前回同期 ${t}`,
    btnDisconnect: '接続解除',
    confirmDisconnectPrompt: '同期済みプロバイダーとモデルを削除しますか？',
    btnConfirmDisconnect: '解除する',
    btnCancel: 'キャンセル',
    btnTest: 'チャット疎通テスト',
    btnTesting: 'テスト中…',
    btnSync: 'Kitsune モデルへ一括同期',
    btnUpdateSync: '同期を更新',
    btnSyncing: '同期中…',
    toastRestarted: (title, port) => `「${title}」ゲートウェイを再起動しました${port ? ` (:${port})` : ''}`,
    toastRestartFailed: 'ゲートウェイの再起動に失敗しました',
    toastSynced: (p, m) => `${p} プロバイダー・${m} モデルを同期しました`,
    toastSyncFailed: 'モデルの同期に失敗しました',
    toastDisconnected: (p, m) => `接続解除完了（${p} プロバイダー・${m} モデルを削除）`,
    toastDisconnectFailed: '接続解除に失敗しました',
    toastCappedSelection: (lim) => `枠上限に合わせて先頭 ${lim} 件を選択しました`,
    errOpenPanel: 'プラグインパネルを起動・接続できませんでした',
    errLoadModels: 'モデル一覧の取得に失敗しました',
  },
};

// ---------------------------------------------------------------------------
// 5. Compact Crisp Inline SVG Icons
// ---------------------------------------------------------------------------

function PanelIcon({ size = 14 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <rect x="2" y="2.5" width="12" height="11" rx="2" />
      <path d="M2 6h12" />
      <path d="M6.2 6v7.5" />
    </svg>
  );
}

function PlugSyncIcon({ size = 13 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <path d="M6.5 3.5h5.2a2.3 2.3 0 0 1 0 4.6H9.8" />
      <path d="M9.5 12.5H4.3a2.3 2.3 0 0 1 0-4.6h1.9" />
      <path d="M5.6 8h4.8" />
    </svg>
  );
}

function RefreshIcon({ spinning = false, size = 13 }: { spinning?: boolean; size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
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

function RestartIcon({ spinning = false, size = 13 }: { spinning?: boolean; size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`kx-ico ${spinning ? 'kx-spin' : ''}`}
    >
      <path d="M8 2.2v3.6" />
      <path d="M4.6 3.9a5.2 5.2 0 1 0 6.8 0" />
    </svg>
  );
}

function ExternalLinkIcon({ size = 13 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <path d="M9.5 2.5h4v4" />
      <path d="M6.8 9.2 13.5 2.5" />
      <path d="M12.5 9.2v3a1.3 1.3 0 0 1-1.3 1.3H3.8a1.3 1.3 0 0 1-1.3-1.3V4.8a1.3 1.3 0 0 1 1.3-1.3h3" />
    </svg>
  );
}

function CloseIcon({ size = 14 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

function SearchIcon({ size = 13 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <circle cx="7.2" cy="7.2" r="4.6" />
      <path d="M10.6 10.6 13.8 13.8" />
    </svg>
  );
}

function CheckIcon({ size = 10 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <path d="M3.2 8.4 6.5 11.7 12.8 4.8" />
    </svg>
  );
}

function BoltIcon({ size = 12 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <path d="M8.8 1.8 3.2 9h4.4l-.6 5.2L12.8 7H8.4l.4-5.2Z" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// 6. Core Portaled Modal (`PluginPackPanelModal`)
// ---------------------------------------------------------------------------

interface PluginPackPanelModalProps {
  open: boolean;
  pluginId: string | null;
  initialTab: PluginPanelModalTab;
  openSeq: number;
  locale?: string;
  client?: KitsuneWsClientLike | null;
  toast?: PluginPanelToastFn | null;
  onClose: () => void;
}

function PluginPackPanelModal({
  open,
  pluginId,
  initialTab,
  openSeq,
  locale,
  client,
  toast,
  onClose,
}: PluginPackPanelModalProps): React.ReactElement | null {
  const loc = normalizeLocale(locale);
  const t = COPY[loc];
  const theme = useKitsuneTheme();

  const [activeTab, setActiveTab] = useState<PluginPanelModalTab>(initialTab);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [restarting, setRestarting] = useState(false);

  const [panelPath, setPanelPath] = useState<string | null>(null);
  const [kitsuneBaseUrl, setKitsuneBaseUrl] = useState<string | null>(null);
  const [directPanelUrl, setDirectPanelUrl] = useState<string | null>(null);
  const [iframeInitAppearance, setIframeInitAppearance] = useState<{ base: 'dark' | 'light'; lang: ExtrasLocale }>({
    base: theme,
    lang: loc,
  });
  const [iframeReloadKey, setIframeReloadKey] = useState(0);

  const [summary, setSummary] = useState<PluginPanelSummary | null>(null);
  const [catalog, setCatalog] = useState<PluginPanelModelCatalog | null>(null);
  const [syncState, setSyncState] = useState<PluginPanelSyncState | null>(null);
  const [capacity, setCapacity] = useState<PluginPanelProfileCapacity>({
    maxProfiles: 50,
    totalProfilesNow: 0,
    managedProfilesNow: 0,
    remainingForPlugin: 50,
  });
  const [agents, setAgents] = useState<PluginPanelAgentOption[]>([]);

  // Tab 2 editable form state
  const [mode, setMode] = useState<PluginModelSyncMode>('unified');
  const [protocol, setProtocol] = useState<PluginModelSyncProtocol>('openai-compatible');
  const [providerName, setProviderName] = useState<string>('WTQ Pool');
  const [selectedSources, setSelectedSources] = useState<string[]>([]);
  const [selectedModelKeys, setSelectedModelKeys] = useState<string[]>([]);
  const [selectedAgents, setSelectedAgents] = useState<string[]>([]);
  const [modelSearch, setModelSearch] = useState<string>('');

  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<PluginPanelTestResponse | null>(null);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const userDirtyRef = useRef(false);
  const reqSeqRef = useRef(0);
  const themeRef = useRef(theme);
  const locRef = useRef(loc);
  const copyRef = useRef(t);
  themeRef.current = theme;
  locRef.current = loc;
  copyRef.current = t;

  // Escape handler in window capture phase so it closes ONLY this modal (not drawer / SettingsModal beneath)
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, onClose]);

  const hydrateSyncForm = useCallback(
    (
      nextSummary: PluginPanelSummary,
      nextCatalog: PluginPanelModelCatalog | null,
      nextSync: PluginPanelSyncState,
      nextCap: PluginPanelProfileCapacity,
      forceReset: boolean,
    ) => {
      const sources = nextCatalog?.sources ?? [];
      const validKeys = new Set<string>();
      for (const src of sources) {
        for (const m of src.models) {
          validKeys.add(m.prefixedId);
        }
      }

      if (!forceReset && userDirtyRef.current) {
        // Keep user's in-progress form edits, only drop truly vanished keys if catalog is populated
        if (validKeys.size > 0) {
          setSelectedModelKeys((prev) => prev.filter((k) => validKeys.has(k)));
        }
        return;
      }

      setMode(nextSync.mode || 'unified');
      setProtocol(nextSync.protocol || 'openai-compatible');
      setProviderName(
        (nextSync.providerName || nextSummary.modelSync?.providerName || nextSummary.title || 'WTQ Pool').trim(),
      );
      setSelectedAgents(Array.isArray(nextSync.agents) ? [...nextSync.agents] : []);

      if (nextSync.connected && nextSync.selectedModelKeys.length > 0) {
        const keptKeys =
          validKeys.size > 0
            ? nextSync.selectedModelKeys.filter((k) => validKeys.has(k))
            : [...nextSync.selectedModelKeys];
        const keptSources =
          nextSync.selectedSources.length > 0
            ? [...nextSync.selectedSources]
            : [...new Set(keptKeys.map((k) => k.split('/')[0]).filter(Boolean))];
        setSelectedSources(keptSources);
        setSelectedModelKeys(keptKeys);
      } else {
        const populatedSourceIds = sources.filter((s) => s.models.length > 0).map((s) => s.id);
        const defaultSources =
          populatedSourceIds.length > 0 ? populatedSourceIds : sources.map((s) => s.id);
        setSelectedSources(defaultSources);
        const recommended = pickRecommendedModelKeys(
          sources,
          defaultSources,
          Math.min(12, Math.max(0, nextCap.remainingForPlugin)),
        );
        setSelectedModelKeys(recommended);
      }
      userDirtyRef.current = false;
    },
    [],
  );

  const performOpen = useCallback(
    async (targetPluginId: string, resetIframe = true) => {
      const seq = ++reqSeqRef.current;
      setOpening(true);
      setOpenError(null);
      setSyncError(null);
      setTestResult(null);
      setConfirmDisconnect(false);
      if (resetIframe) {
        setIframeInitAppearance({ base: themeRef.current, lang: locRef.current });
      }
      try {
        const res = await openPluginPanel(targetPluginId, true);
        if (reqSeqRef.current !== seq) return;
        setPanelPath(res.panelPath);
        setKitsuneBaseUrl(res.kitsuneBaseUrl);
        setDirectPanelUrl(res.directPanelUrl ?? res.summary.directPanelUrl ?? null);
        setSummary(res.summary);
        setCatalog(res.catalog ?? null);
        setSyncState(res.syncState);
        setCapacity(res.capacity);
        setAgents(Array.isArray(res.agents) ? res.agents : []);
        pluginPanelStore.upsertSummary(res.summary);
        hydrateSyncForm(res.summary, res.catalog ?? null, res.syncState, res.capacity, true);
        if (resetIframe) {
          setIframeReloadKey((k) => k + 1);
        }
      } catch (err) {
        if (reqSeqRef.current !== seq) return;
        setOpenError(err instanceof Error ? err.message : copyRef.current.errOpenPanel);
      } finally {
        if (reqSeqRef.current === seq) {
          setOpening(false);
        }
      }
    },
    [hydrateSyncForm],
  );

  const refreshModelsData = useCallback(
    async (showSpinner = true, forceHydrate = false) => {
      if (!pluginId) return;
      if (showSpinner) setRefreshing(true);
      try {
        const res = await getPluginPanelModels(pluginId);
        setSummary(res.summary);
        setCatalog(res.catalog ?? null);
        setSyncState(res.syncState);
        setCapacity(res.capacity);
        setAgents(Array.isArray(res.agents) ? res.agents : []);
        setDirectPanelUrl(res.summary.directPanelUrl ?? res.catalog?.panelUrl ?? null);
        pluginPanelStore.upsertSummary(res.summary);
        hydrateSyncForm(res.summary, res.catalog ?? null, res.syncState, res.capacity, forceHydrate);
      } catch (err) {
        if (showSpinner) {
          toast?.(err instanceof Error ? err.message : t.errLoadModels, false);
        }
      } finally {
        if (showSpinner) setRefreshing(false);
      }
    },
    [pluginId, hydrateSyncForm, toast, t.errLoadModels],
  );

  // Open/reset whenever modal opens or target plugin/tab changes
  useEffect(() => {
    if (!open || !pluginId) return;
    setActiveTab(initialTab);
    setModelSearch('');
    userDirtyRef.current = false;
    void performOpen(pluginId, true);
  }, [open, pluginId, openSeq, initialTab, performOpen]);

  // If daemon just booted and catalog isn't ready yet, gently poll up to 3 times until ready
  useEffect(() => {
    if (!open || !pluginId || opening || openError) return;
    const isWarming = !catalog || !catalog.ready || summary?.daemonStatus === 'starting';
    if (!isWarming) return;

    let cancelled = false;
    let attempts = 0;
    const timer = setInterval(() => {
      attempts += 1;
      if (cancelled || attempts > 3) {
        clearInterval(timer);
        return;
      }
      void refreshModelsData(false, !userDirtyRef.current);
    }, 1800);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [open, pluginId, opening, openError, catalog, summary?.daemonStatus, refreshModelsData]);

  // Sync appearance (theme + locale) into embedded iframe without reloading it
  const pushAppearanceToIframe = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    const targetOrigin = resolveOrigin(kitsuneBaseUrl);
    try {
      win.postMessage({ type: 'kitsune:appearance', base: theme, lang: loc }, targetOrigin);
    } catch {
      // ignore cross-origin transient state
    }
  }, [kitsuneBaseUrl, theme, loc]);

  useEffect(() => {
    if (!open || !panelPath) return;
    pushAppearanceToIframe();
  }, [open, panelPath, theme, loc, pushAppearanceToIframe]);

  // Listen for `kitsune:panel-data-changed` from embedded iframe and refresh Tab 2 catalog
  useEffect(() => {
    if (!open || !pluginId) return;
    const onMessage = (ev: MessageEvent) => {
      const iframeWin = iframeRef.current?.contentWindow;
      if (!iframeWin || ev.source !== iframeWin) return;
      const data = ev.data;
      if (!data || typeof data !== 'object') return;
      const msgType = (data as { type?: unknown }).type;
      if (msgType === 'kitsune:panel-data-changed') {
        void refreshModelsData(false, false);
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, [open, pluginId, refreshModelsData]);

  const handleHeaderRefresh = useCallback(async () => {
    if (!pluginId) return;
    if (activeTab === 'panel') {
      setIframeInitAppearance({ base: themeRef.current, lang: locRef.current });
      setIframeReloadKey((k) => k + 1);
    }
    await refreshModelsData(true, false);
  }, [pluginId, activeTab, refreshModelsData]);

  const handleRestartDaemon = useCallback(async () => {
    if (!pluginId || restarting) return;
    setRestarting(true);
    try {
      const res = await controlPluginPanelDaemon(pluginId, 'restart');
      if (res?.summary) {
        setSummary(res.summary);
        pluginPanelStore.upsertSummary(res.summary);
      }
      await performOpen(pluginId, true);
      toast?.(t.toastRestarted(res?.summary?.title || summary?.title || pluginId, res?.summary?.port ?? null), true);
    } catch (err) {
      toast?.(err instanceof Error ? err.message : t.toastRestartFailed, false);
    } finally {
      setRestarting(false);
    }
  }, [pluginId, restarting, performOpen, toast, t, summary?.title]);

  // Model catalog helpers
  const sources = useMemo(() => catalog?.sources ?? [], [catalog?.sources]);
  const totalCatalogModels = useMemo(
    () => sources.reduce((acc, s) => acc + s.models.length, 0),
    [sources],
  );
  const selectedSourceSet = useMemo(() => new Set(selectedSources), [selectedSources]);
  const selectedModelSet = useMemo(() => new Set(selectedModelKeys), [selectedModelKeys]);

  const filteredGroups = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    const groups: Array<{ source: PluginPanelModelSource; models: PluginPanelModelItem[] }> = [];
    for (const src of sources) {
      if (src.models.length === 0) continue;
      if (selectedSourceSet.size > 0 && !selectedSourceSet.has(src.id)) continue;
      const models = q
        ? src.models.filter(
            (m) =>
              m.name.toLowerCase().includes(q) ||
              m.id.toLowerCase().includes(q) ||
              m.prefixedId.toLowerCase().includes(q) ||
              src.label.toLowerCase().includes(q),
          )
        : src.models;
      if (models.length > 0) {
        groups.push({ source: src, models });
      }
    }
    return groups;
  }, [sources, selectedSourceSet, modelSearch]);

  const allVisibleKeys = useMemo(() => {
    const keys: string[] = [];
    for (const g of filteredGroups) {
      for (const m of g.models) keys.push(m.prefixedId);
    }
    return keys;
  }, [filteredGroups]);

  const toggleSource = useCallback(
    (source: PluginPanelModelSource) => {
      userDirtyRef.current = true;
      setSyncError(null);
      const isSelected = selectedSourceSet.has(source.id);
      if (isSelected) {
        setSelectedSources((prev) => prev.filter((id) => id !== source.id));
        const dropSet = new Set(source.models.map((m) => m.prefixedId));
        setSelectedModelKeys((prev) => prev.filter((k) => !dropSet.has(k)));
      } else {
        setSelectedSources((prev) => [...prev, source.id]);
        if (source.models.length > 0) {
          setSelectedModelKeys((prev) => {
            const existing = new Set(prev);
            const hasAny = source.models.some((m) => existing.has(m.prefixedId));
            if (hasAny) return prev;
            const room = Math.max(0, capacity.remainingForPlugin - prev.length);
            if (room === 0) return prev;
            const toAdd = source.models.slice(0, room).map((m) => m.prefixedId);
            return [...prev, ...toAdd];
          });
        }
      }
    },
    [selectedSourceSet, capacity.remainingForPlugin],
  );

  const toggleModelKey = useCallback((item: PluginPanelModelItem) => {
    userDirtyRef.current = true;
    setSyncError(null);
    setSelectedModelKeys((prev) => {
      if (prev.includes(item.prefixedId)) {
        return prev.filter((k) => k !== item.prefixedId);
      }
      return [...prev, item.prefixedId];
    });
    setSelectedSources((prev) => (prev.includes(item.sourceId) ? prev : [...prev, item.sourceId]));
  }, []);

  const toggleGroupModels = useCallback(
    (src: PluginPanelModelSource, models: PluginPanelModelItem[]) => {
      userDirtyRef.current = true;
      setSyncError(null);
      const groupKeys = models.map((m) => m.prefixedId);
      const allChecked = groupKeys.length > 0 && groupKeys.every((k) => selectedModelSet.has(k));
      if (allChecked) {
        const drop = new Set(groupKeys);
        setSelectedModelKeys((prev) => prev.filter((k) => !drop.has(k)));
      } else {
        setSelectedModelKeys((prev) => {
          const next = [...prev];
          const seen = new Set(prev);
          const cap = Math.max(0, capacity.remainingForPlugin);
          let truncated = false;
          for (const k of groupKeys) {
            if (seen.has(k)) continue;
            if (next.length >= cap) {
              truncated = true;
              break;
            }
            seen.add(k);
            next.push(k);
          }
          if (truncated) {
            toast?.(t.toastCappedSelection(cap), true);
          }
          return next;
        });
        setSelectedSources((prev) => (prev.includes(src.id) ? prev : [...prev, src.id]));
      }
    },
    [selectedModelSet, capacity.remainingForPlugin, toast, t],
  );

  const handleSelectAllVisible = useCallback(() => {
    userDirtyRef.current = true;
    setSyncError(null);
    const cap = Math.max(0, capacity.remainingForPlugin);
    setSelectedModelKeys((prev) => {
      const next = [...prev];
      const seen = new Set(prev);
      let truncated = false;
      for (const k of allVisibleKeys) {
        if (seen.has(k)) continue;
        if (next.length >= cap) {
          truncated = true;
          break;
        }
        seen.add(k);
        next.push(k);
      }
      if (truncated) {
        toast?.(t.toastCappedSelection(cap), true);
      }
      return next;
    });
  }, [allVisibleKeys, capacity.remainingForPlugin, toast, t]);

  const handleClearModels = useCallback(() => {
    userDirtyRef.current = true;
    setSyncError(null);
    setSelectedModelKeys([]);
  }, []);

  const handlePickRecommended = useCallback(() => {
    userDirtyRef.current = true;
    setSyncError(null);
    const rec = pickRecommendedModelKeys(
      sources,
      selectedSources,
      Math.min(12, Math.max(0, capacity.remainingForPlugin)),
    );
    setSelectedModelKeys(rec);
    const recSources = [...new Set(rec.map((k) => k.split('/')[0]).filter(Boolean))];
    if (recSources.length > 0) {
      setSelectedSources((prev) => [...new Set([...prev, ...recSources])]);
    }
  }, [sources, selectedSources, capacity.remainingForPlugin]);

  const toggleAgent = useCallback((agentId: string) => {
    userDirtyRef.current = true;
    setSelectedAgents((prev) =>
      prev.includes(agentId) ? prev.filter((id) => id !== agentId) : [...prev, agentId],
    );
  }, []);

  const handleSync = useCallback(async () => {
    if (!pluginId || syncing) return;
    if (selectedModelKeys.length === 0) return;
    if (selectedModelKeys.length > capacity.remainingForPlugin) return;

    setSyncing(true);
    setSyncError(null);
    setConfirmDisconnect(false);
    try {
      const effectiveSources = [
        ...new Set(selectedModelKeys.map((k) => k.split('/')[0]).filter(Boolean)),
      ];
      const res = await syncPluginPanelModels({
        pluginId,
        mode,
        protocol,
        providerName: providerName.trim() || summary?.title || 'WTQ Pool',
        selectedSources: effectiveSources,
        selectedModelKeys: [...selectedModelKeys],
        agents: [...selectedAgents],
      });
      setSummary(res.summary);
      setSyncState(res.syncState);
      setCapacity(res.capacity);
      userDirtyRef.current = false;
      pluginPanelStore.upsertSummary(res.summary);
      notifyModelLayerRefresh(client, selectedAgents);
      toast?.(t.toastSynced(res.providerCount, res.profileCount), true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : t.toastSyncFailed;
      setSyncError(msg);
      toast?.(msg, false);
    } finally {
      setSyncing(false);
    }
  }, [
    pluginId,
    syncing,
    selectedModelKeys,
    capacity.remainingForPlugin,
    mode,
    protocol,
    providerName,
    summary?.title,
    selectedAgents,
    client,
    toast,
    t,
  ]);

  const handleDisconnect = useCallback(async () => {
    if (!pluginId || disconnecting) return;
    setDisconnecting(true);
    setSyncError(null);
    try {
      const res = await disconnectPluginPanelModels(pluginId);
      setSummary(res.summary);
      setSyncState(res.syncState);
      setCapacity(res.capacity);
      setConfirmDisconnect(false);
      setTestResult(null);
      userDirtyRef.current = false;
      pluginPanelStore.upsertSummary(res.summary);
      notifyModelLayerRefresh(client);
      toast?.(t.toastDisconnected(res.removedProviders, res.removedProfiles), true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : t.toastDisconnectFailed;
      setSyncError(msg);
      toast?.(msg, false);
    } finally {
      setDisconnecting(false);
    }
  }, [pluginId, disconnecting, client, toast, t]);

  const handleTestConnectivity = useCallback(async () => {
    if (!pluginId || testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const candidateKey =
        selectedModelKeys[0] ??
        syncState?.selectedModelKeys?.[0] ??
        sources.find((s) => s.models.length > 0)?.models[0]?.prefixedId;
      let candidateItem: PluginPanelModelItem | undefined;
      if (candidateKey) {
        for (const s of sources) {
          candidateItem = s.models.find((m) => m.prefixedId === candidateKey);
          if (candidateItem) break;
        }
      }
      const res = await testPluginPanelModel({
        pluginId,
        providerId: syncState?.managedProviderIds?.[0],
        modelId: candidateItem?.id,
        prefixedModelId: candidateItem?.prefixedId ?? candidateKey,
      });
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  }, [pluginId, testing, selectedModelKeys, syncState, sources]);

  if (!open || !pluginId || typeof document === 'undefined') {
    return null;
  }

  const iframeSrc =
    kitsuneBaseUrl && panelPath
      ? `${kitsuneBaseUrl}${panelPath}?embed=kitsune&base=${encodeURIComponent(iframeInitAppearance.base)}&lang=${encodeURIComponent(iframeInitAppearance.lang)}`
      : null;

  const modelSyncSupported = summary ? summary.modelSync.supported : true;
  const isConnected = Boolean(syncState?.connected ?? summary?.modelSync.connected);
  const isDrifted = Boolean(syncState?.endpointDrifted ?? summary?.modelSync.endpointDrifted);
  const syncedProviderCount =
    syncState?.managedProviderIds?.length ?? summary?.modelSync.syncedProviderCount ?? 0;
  const syncedModelCount =
    syncState?.selectedModelKeys?.length ?? summary?.modelSync.syncedModelCount ?? 0;

  const daemonStatus = summary?.daemonStatus ?? (opening ? 'starting' : 'stopped');
  const daemonStatusText =
    daemonStatus === 'running'
      ? t.statusRunning(summary?.port ?? catalog?.port ?? null)
      : daemonStatus === 'starting'
        ? t.statusStarting
        : daemonStatus === 'error'
          ? t.statusError
          : t.statusStopped;

  const displayAccounts = summary?.totalAccounts ?? sources.reduce((acc, s) => acc + s.accountCount, 0);
  const displayModels = summary?.totalModels ?? totalCatalogModels;

  const activeGatewayUrl =
    protocol === 'anthropic'
      ? catalog?.anthropicBaseUrl || catalog?.baseUrl || ''
      : catalog?.baseUrl || '';

  const overCapBy = Math.max(0, selectedModelKeys.length - capacity.remainingForPlugin);
  const capPct =
    capacity.remainingForPlugin > 0
      ? Math.min(100, Math.round((selectedModelKeys.length / capacity.remainingForPlugin) * 100))
      : selectedModelKeys.length > 0
        ? 100
        : 0;
  const capTone = overCapBy > 0 ? 'is-err' : capPct >= 85 ? 'is-warn' : 'is-ok';

  const sortedAgents = [...agents].sort((a, b) => Number(b.installed) - Number(a.installed));
  const lastSyncClock = formatSyncTime(syncState?.lastSyncedAt ?? summary?.modelSync.lastSyncedAt);

  const canSync =
    !syncing &&
    !disconnecting &&
    !opening &&
    Boolean(catalog) &&
    selectedModelKeys.length > 0 &&
    overCapBy === 0;

  const canTest =
    !testing &&
    !opening &&
    daemonStatus === 'running' &&
    (isConnected || totalCatalogModels > 0 || selectedModelKeys.length > 0);

  const modalNode = (
    <div
      className="kx-pp-overlay"
      data-plugin-panel-modal={pluginId}
      onMouseDown={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <div
        className="kx-pp-modal"
        role="dialog"
        aria-modal="true"
        aria-label={summary?.title || pluginId}
      >
        {/* Header Bar */}
        <header className="kx-pp-hd">
          <div className="kx-pp-hd-left">
            <span className="kx-pp-hd-emblem" aria-hidden="true">
              <PanelIcon size={15} />
            </span>
            <div className="kx-pp-hd-ident">
              <div className="kx-pp-hd-title-row">
                <h2 className="kx-pp-hd-title">{summary?.title || pluginId}</h2>
                <span className={`kx-pp-status-pill is-${daemonStatus}`} title={summary?.lastError || undefined}>
                  <span className="kx-pp-dot" aria-hidden="true" />
                  <span>{daemonStatusText}</span>
                </span>
              </div>
              <div className="kx-pp-hd-meta">
                <span>{t.countsBadge(displayAccounts, displayModels)}</span>
                {summary?.version && <span className="kx-mono">v{summary.version}</span>}
              </div>
            </div>
          </div>

          {/* 2 Segmented Tabs */}
          {modelSyncSupported && (
            <div className="kx-pp-tabs" role="tablist" aria-label={summary?.title || pluginId}>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'panel'}
                className={`kx-pp-tab ${activeTab === 'panel' ? 'is-active' : ''}`}
                data-pp-tab="panel"
                onClick={() => setActiveTab('panel')}
              >
                <PanelIcon size={13} />
                <span>{t.tabPanel}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'models'}
                className={`kx-pp-tab ${activeTab === 'models' ? 'is-active' : ''}`}
                data-pp-tab="models"
                onClick={() => setActiveTab('models')}
              >
                <PlugSyncIcon size={13} />
                <span>{t.tabModels}</span>
                {isConnected && !isDrifted ? (
                  <span className="kx-pp-tab-badge is-ok">{t.tabSyncedBadge(syncedModelCount)}</span>
                ) : isDrifted ? (
                  <span className="kx-pp-tab-badge is-warn">
                    <span className="kx-pp-dot-xs" aria-hidden="true" />
                    <span>{t.tabDriftedBadge}</span>
                  </span>
                ) : (
                  <span className="kx-pp-tab-badge is-idle">
                    <span className="kx-pp-dot-xs" aria-hidden="true" />
                    <span>{t.tabNotConnectedBadge}</span>
                  </span>
                )}
              </button>
            </div>
          )}

          {/* Compact Quick Actions */}
          <div className="kx-pp-hd-acts">
            <button
              type="button"
              className="kx-pp-tool-btn"
              title={t.actRefresh}
              aria-label={t.actRefresh}
              disabled={refreshing || opening || restarting}
              onClick={() => void handleHeaderRefresh()}
            >
              <RefreshIcon spinning={refreshing} size={13} />
              <span className="kx-pp-tool-lbl">{t.actRefresh}</span>
            </button>
            <button
              type="button"
              className="kx-pp-tool-btn"
              title={t.actRestart}
              aria-label={t.actRestart}
              disabled={restarting || opening}
              onClick={() => void handleRestartDaemon()}
            >
              <RestartIcon spinning={restarting} size={13} />
              <span className="kx-pp-tool-lbl">{restarting ? t.actRestarting : t.actRestart}</span>
            </button>
            {directPanelUrl && (
              <button
                type="button"
                className="kx-pp-tool-btn is-icon-only"
                title={t.actOpenExternal}
                aria-label={t.actOpenExternal}
                onClick={() => openExternalUrl(directPanelUrl)}
              >
                <ExternalLinkIcon size={13} />
              </button>
            )}
            <button
              type="button"
              className="kx-pp-close-btn"
              title={t.actClose}
              aria-label={t.actClose}
              onClick={onClose}
            >
              <CloseIcon size={14} />
            </button>
          </div>
        </header>

        {/* Body */}
        <div className="kx-pp-body">
          {/* TAB 1: Embedded Web Panel Iframe — stays mounted while modal is open */}
          <div
            className={`kx-pp-panel-pane ${activeTab !== 'panel' ? 'is-hidden' : ''}`}
            role="tabpanel"
            aria-hidden={activeTab !== 'panel'}
          >
            {modelSyncSupported && !opening && !openError && (!isConnected || isDrifted) && (
              <div className={`kx-pp-cta-strip ${isDrifted ? 'is-warn' : 'is-info'}`}>
                <div className="kx-pp-cta-copy">
                  <span className="kx-pp-dot" aria-hidden="true" />
                  <span>
                    {isDrifted
                      ? t.stripDrifted(summary?.port ?? catalog?.port ?? null)
                      : t.stripNotConnected(displayModels)}
                  </span>
                </div>
                <button
                  type="button"
                  className="kx-pp-cta-btn"
                  onClick={() => setActiveTab('models')}
                >
                  {isDrifted ? t.stripDriftedCta : t.stripNotConnectedCta}
                </button>
              </div>
            )}

            {opening && !iframeSrc ? (
              <div className="kx-pp-center-state">
                <span className="kx-spinner kx-spinner-md" aria-hidden="true" />
                <div className="kx-pp-center-title">{t.iframeLoading}</div>
                <div className="kx-pp-center-sub">{t.iframeStartingHint}</div>
              </div>
            ) : openError && !iframeSrc ? (
              <div className="kx-pp-center-state">
                <div className="kx-pp-center-err">{openError}</div>
                <button
                  type="button"
                  className="kx-btn kx-btn-sm kx-btn-primary"
                  onClick={() => void performOpen(pluginId, true)}
                >
                  {t.iframeRetry}
                </button>
              </div>
            ) : iframeSrc ? (
              <iframe
                key={`${pluginId}:${iframeReloadKey}`}
                ref={iframeRef}
                className="kx-pp-iframe"
                src={iframeSrc}
                title={summary?.title || pluginId}
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
                allow="clipboard-read; clipboard-write"
                referrerPolicy="no-referrer"
                onLoad={pushAppearanceToIframe}
              />
            ) : null}
          </div>

          {/* TAB 2: Native One-Click Model Sync */}
          {modelSyncSupported && activeTab === 'models' && (
            <div className="kx-pp-models-pane" role="tabpanel">
              <div className="kx-pp-models-scroll">
                {opening && !catalog ? (
                  <div className="kx-pp-center-state">
                    <span className="kx-spinner kx-spinner-md" aria-hidden="true" />
                    <div className="kx-pp-center-title">{t.iframeLoading}</div>
                  </div>
                ) : openError && !catalog ? (
                  <div className="kx-pp-center-state">
                    <div className="kx-pp-center-err">{openError}</div>
                    <button
                      type="button"
                      className="kx-btn kx-btn-sm kx-btn-primary"
                      onClick={() => void performOpen(pluginId, false)}
                    >
                      {t.iframeRetry}
                    </button>
                  </div>
                ) : (
                  <>
                    {/* 1. Status & Capacity Banner */}
                    <section
                      className={`kx-pp-banner ${
                        isDrifted ? 'is-warn' : isConnected ? 'is-ok' : 'is-idle'
                      }`}
                    >
                      <div className="kx-pp-banner-top">
                        <div className="kx-pp-banner-status">
                          <span className="kx-pp-dot" aria-hidden="true" />
                          <span className="kx-pp-banner-title">
                            {isDrifted
                              ? t.bannerDrifted
                              : isConnected
                                ? t.bannerConnected(syncedProviderCount, syncedModelCount)
                                : t.bannerDisconnected}
                          </span>
                        </div>
                        <div className="kx-pp-banner-creds">
                          {activeGatewayUrl && (
                            <span className="kx-pp-cred-pill" title={activeGatewayUrl}>
                              <span className="kx-pp-cred-k">{t.gatewayUrlLabel}</span>
                              <span className="kx-mono kx-pp-cred-v">{activeGatewayUrl}</span>
                            </span>
                          )}
                          {catalog?.apiKeyPreview && (
                            <span className="kx-pp-cred-pill">
                              <span className="kx-pp-cred-k">{t.apiKeyLabel}</span>
                              <span className="kx-mono kx-pp-cred-v">{catalog.apiKeyPreview}</span>
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="kx-pp-cap">
                        <div className="kx-pp-cap-row">
                          <span className={`kx-pp-cap-txt ${capTone}`}>
                            {t.capacityLabel(
                              selectedModelKeys.length,
                              capacity.remainingForPlugin,
                              capacity.maxProfiles,
                            )}
                          </span>
                          <span className="kx-pp-cap-pct kx-mono">{capPct}%</span>
                        </div>
                        <div className="kx-pp-cap-track" aria-hidden="true">
                          <div className={`kx-pp-cap-fill ${capTone}`} style={{ width: `${capPct}%` }} />
                        </div>
                        {overCapBy > 0 && (
                          <div className="kx-pp-cap-warn" role="alert">
                            {t.capacityExceeded(overCapBy, capacity.remainingForPlugin)}
                          </div>
                        )}
                      </div>
                    </section>

                    {/* 2. Sync Options */}
                    <section className="kx-pp-card">
                      <div className="kx-pp-opt-grid">
                        {/* Provider Mode */}
                        <div className="kx-pp-field">
                          <label className="kx-pp-label">{t.modeLabel}</label>
                          <div className="kx-pp-seg-group" role="radiogroup" aria-label={t.modeLabel}>
                            <button
                              type="button"
                              role="radio"
                              aria-checked={mode === 'unified'}
                              className={`kx-pp-seg-btn ${mode === 'unified' ? 'is-active' : ''}`}
                              onClick={() => {
                                userDirtyRef.current = true;
                                setMode('unified');
                              }}
                            >
                              {t.modeUnified}
                            </button>
                            <button
                              type="button"
                              role="radio"
                              aria-checked={mode === 'per-source'}
                              className={`kx-pp-seg-btn ${mode === 'per-source' ? 'is-active' : ''}`}
                              onClick={() => {
                                userDirtyRef.current = true;
                                setMode('per-source');
                              }}
                            >
                              {t.modePerSource}
                            </button>
                          </div>
                          <div className="kx-pp-hint">
                            {mode === 'unified' ? t.modeUnifiedHint : t.modePerSourceHint}
                          </div>
                        </div>

                        {/* Protocol */}
                        <div className="kx-pp-field">
                          <label className="kx-pp-label">{t.protocolLabel}</label>
                          <div className="kx-pp-seg-group" role="radiogroup" aria-label={t.protocolLabel}>
                            <button
                              type="button"
                              role="radio"
                              aria-checked={protocol === 'openai-compatible'}
                              className={`kx-pp-seg-btn ${protocol === 'openai-compatible' ? 'is-active' : ''}`}
                              onClick={() => {
                                userDirtyRef.current = true;
                                setProtocol('openai-compatible');
                              }}
                            >
                              {t.protocolOpenai}
                            </button>
                            <button
                              type="button"
                              role="radio"
                              aria-checked={protocol === 'anthropic'}
                              className={`kx-pp-seg-btn ${protocol === 'anthropic' ? 'is-active' : ''}`}
                              onClick={() => {
                                userDirtyRef.current = true;
                                setProtocol('anthropic');
                              }}
                            >
                              {t.protocolAnthropic}
                            </button>
                          </div>
                        </div>

                        {/* Provider Display Name */}
                        <div className="kx-pp-field">
                          <label className="kx-pp-label" htmlFor="kx-pp-provider-name">
                            {t.providerNameLabel}
                          </label>
                          <input
                            id="kx-pp-provider-name"
                            type="text"
                            className="kx-input kx-pp-text-input"
                            value={providerName}
                            placeholder={t.providerNamePlaceholder}
                            maxLength={48}
                            onChange={(ev) => {
                              userDirtyRef.current = true;
                              setProviderName(ev.target.value);
                            }}
                          />
                          {mode === 'per-source' && (
                            <div className="kx-pp-hint">{t.providerNamePerSourceHint}</div>
                          )}
                        </div>

                        {/* Target Agents */}
                        {sortedAgents.length > 0 && (
                          <div className="kx-pp-field">
                            <label className="kx-pp-label">{t.agentsLabel}</label>
                            <div className="kx-pp-chips">
                              <button
                                type="button"
                                className={`kx-pp-chip ${selectedAgents.length === 0 ? 'is-active' : ''}`}
                                onClick={() => {
                                  userDirtyRef.current = true;
                                  setSelectedAgents([]);
                                }}
                              >
                                {t.agentsAll}
                              </button>
                              {sortedAgents.map((ag) => {
                                const active = selectedAgents.includes(ag.id);
                                return (
                                  <button
                                    key={ag.id}
                                    type="button"
                                    className={`kx-pp-chip ${active ? 'is-active' : ''} ${
                                      !ag.installed ? 'is-muted' : ''
                                    }`}
                                    onClick={() => toggleAgent(ag.id)}
                                  >
                                    <span>{ag.label}</span>
                                    {!ag.installed && (
                                      <span className="kx-pp-chip-tag">{t.agentsNotInstalled}</span>
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    </section>

                    {/* 3. Source Filter & Scrollable Model Picker */}
                    <section className="kx-pp-card kx-pp-picker-card">
                      {sources.length > 0 && (
                        <div className="kx-pp-sources-wrap">
                          <div className="kx-pp-label">{t.sourcesLabel}</div>
                          <div className="kx-pp-source-pills">
                            {sources.map((src) => {
                              const checked = selectedSourceSet.has(src.id);
                              const empty = src.models.length === 0;
                              return (
                                <button
                                  key={src.id}
                                  type="button"
                                  role="checkbox"
                                  aria-checked={checked}
                                  className={`kx-pp-src-pill ${checked ? 'is-checked' : ''} ${
                                    empty ? 'is-empty' : ''
                                  }`}
                                  onClick={() => toggleSource(src)}
                                >
                                  <span
                                    className={`kx-pp-check ${checked ? 'is-checked' : ''}`}
                                    aria-hidden="true"
                                  >
                                    {checked && <CheckIcon size={9} />}
                                  </span>
                                  <span className="kx-pp-src-name">{src.label}</span>
                                  <span className="kx-pp-src-meta kx-mono">
                                    ({t.sourceMeta(src.accountCount, src.models.length)})
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* Search & Quick Buttons Toolbar */}
                      <div className="kx-pp-toolbar">
                        <div className="kx-pp-search-wrap">
                          <span className="kx-pp-search-ico" aria-hidden="true">
                            <SearchIcon size={13} />
                          </span>
                          <input
                            type="text"
                            className="kx-input kx-pp-search-input"
                            value={modelSearch}
                            placeholder={t.searchPlaceholder}
                            aria-label={t.searchPlaceholder}
                            spellCheck={false}
                            autoComplete="off"
                            onChange={(ev) => setModelSearch(ev.target.value)}
                          />
                          {modelSearch && (
                            <button
                              type="button"
                              className="kx-pp-search-clear"
                              aria-label={t.searchClearAria}
                              onClick={() => setModelSearch('')}
                            >
                              <CloseIcon size={12} />
                            </button>
                          )}
                        </div>
                        <div className="kx-pp-quick-acts">
                          <button
                            type="button"
                            className="kx-pp-mini-btn is-accent"
                            disabled={totalCatalogModels === 0}
                            onClick={handlePickRecommended}
                          >
                            {t.btnRecommended}
                          </button>
                          <button
                            type="button"
                            className="kx-pp-mini-btn"
                            disabled={allVisibleKeys.length === 0}
                            onClick={handleSelectAllVisible}
                          >
                            {t.btnSelectAllVisible}
                          </button>
                          <button
                            type="button"
                            className="kx-pp-mini-btn"
                            disabled={selectedModelKeys.length === 0}
                            onClick={handleClearModels}
                          >
                            {t.btnClearAll}
                          </button>
                        </div>
                      </div>

                      {/* Grouped Scrollable Model List */}
                      {totalCatalogModels === 0 ? (
                        <div className="kx-pp-empty-box">
                          <div className="kx-pp-empty-title">{t.emptyCatalogTitle}</div>
                          <div className="kx-pp-empty-desc">{t.emptyCatalogDesc}</div>
                          <button
                            type="button"
                            className="kx-btn kx-btn-sm kx-btn-primary"
                            onClick={() => setActiveTab('panel')}
                          >
                            {t.emptyCatalogCta}
                          </button>
                        </div>
                      ) : filteredGroups.length === 0 ? (
                        <div className="kx-pp-inline-empty">{t.emptySearch}</div>
                      ) : (
                        <div className="kx-pp-model-list">
                          {filteredGroups.map(({ source, models }) => {
                            const selectedInGroup = models.filter((m) =>
                              selectedModelSet.has(m.prefixedId),
                            ).length;
                            const allInGroup = selectedInGroup === models.length && models.length > 0;
                            return (
                              <div key={source.id} className="kx-pp-group">
                                <div className="kx-pp-group-hd">
                                  <div className="kx-pp-group-l">
                                    <span className="kx-pp-group-title">{source.label}</span>
                                    <span className="kx-pp-group-count kx-mono">
                                      {selectedInGroup} / {models.length}
                                    </span>
                                    <span className="kx-pp-group-acct">
                                      {t.groupAccounts(source.activeAccountCount || source.accountCount)}
                                    </span>
                                  </div>
                                  <button
                                    type="button"
                                    className="kx-pp-group-btn"
                                    onClick={() => toggleGroupModels(source, models)}
                                  >
                                    {allInGroup ? t.groupClear : t.groupSelectAll}
                                  </button>
                                </div>
                                <div className="kx-pp-group-rows">
                                  {models.map((item) => {
                                    const checked = selectedModelSet.has(item.prefixedId);
                                    const shownId = mode === 'unified' ? item.prefixedId : item.id;
                                    const ctxTxt = formatContextWindow(item.contextWindow);
                                    const maxTxt = formatContextWindow(item.maxTokens);
                                    const hasThinking =
                                      Array.isArray(item.thinkingLevels) && item.thinkingLevels.length > 0;
                                    return (
                                      <button
                                        key={item.prefixedId}
                                        type="button"
                                        role="checkbox"
                                        aria-checked={checked}
                                        className={`kx-pp-model-row ${checked ? 'is-selected' : ''}`}
                                        onClick={() => toggleModelKey(item)}
                                      >
                                        <span
                                          className={`kx-pp-check ${checked ? 'is-checked' : ''}`}
                                          aria-hidden="true"
                                        >
                                          {checked && <CheckIcon size={9} />}
                                        </span>
                                        <span className="kx-pp-model-copy">
                                          <span className="kx-pp-model-name" title={item.name}>
                                            {item.name}
                                          </span>
                                          <span className="kx-pp-model-id kx-mono" title={shownId}>
                                            {shownId}
                                          </span>
                                        </span>
                                        <span className="kx-pp-model-badges">
                                          {ctxTxt && (
                                            <span className="kx-pp-meta-pill is-ctx kx-mono">{ctxTxt}</span>
                                          )}
                                          {maxTxt && (
                                            <span className="kx-pp-meta-pill kx-mono">
                                              {t.badgeMaxTokens(maxTxt)}
                                            </span>
                                          )}
                                          {item.supportsImages && (
                                            <span className="kx-pp-meta-pill is-cap">{t.badgeVision}</span>
                                          )}
                                          {hasThinking && (
                                            <span className="kx-pp-meta-pill is-think">{t.badgeThinking}</span>
                                          )}
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </section>

                    {/* Inline Test Result or Sync Error */}
                    {testResult && (
                      <div
                        className={`kx-pp-test-res ${testResult.ok ? 'is-ok' : 'is-err'}`}
                        role="status"
                      >
                        <div className="kx-pp-test-hd">
                          <span className="kx-pp-test-title">
                            {testResult.ok
                              ? t.testSuccess(testResult.latencyMs)
                              : t.testFailed(testResult.latencyMs)}
                          </span>
                          {testResult.modelId && (
                            <span className="kx-pp-test-model kx-mono">{testResult.modelId}</span>
                          )}
                        </div>
                        {testResult.ok && testResult.reply && (
                          <div className="kx-pp-test-body">{testResult.reply}</div>
                        )}
                        {!testResult.ok && (testResult.error || testResult.diagnostic) && (
                          <div className="kx-pp-test-body">
                            {testResult.error}
                            {testResult.diagnostic && testResult.diagnostic !== testResult.error
                              ? ` — ${testResult.diagnostic}`
                              : ''}
                          </div>
                        )}
                      </div>
                    )}

                    {syncError && (
                      <div className="kx-inline-err" role="alert">
                        {syncError}
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Footer Actions */}
              <footer className="kx-pp-ft">
                <div className="kx-pp-ft-left">
                  {isConnected &&
                    (confirmDisconnect ? (
                      <div className="kx-pp-confirm-bar">
                        <span className="kx-pp-confirm-txt">{t.confirmDisconnectPrompt}</span>
                        <button
                          type="button"
                          className="kx-btn kx-btn-sm kx-pp-btn-danger"
                          disabled={disconnecting}
                          onClick={() => void handleDisconnect()}
                        >
                          {disconnecting && <span className="kx-spinner kx-spinner-xs" aria-hidden="true" />}
                          <span>{t.btnConfirmDisconnect}</span>
                        </button>
                        <button
                          type="button"
                          className="kx-btn kx-btn-sm kx-btn-ghost"
                          disabled={disconnecting}
                          onClick={() => setConfirmDisconnect(false)}
                        >
                          {t.btnCancel}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="kx-pp-disconnect-btn"
                        disabled={syncing || disconnecting}
                        onClick={() => setConfirmDisconnect(true)}
                      >
                        {t.btnDisconnect}
                      </button>
                    ))}
                  {!confirmDisconnect && lastSyncClock && (
                    <span className="kx-pp-ft-meta">{t.lastSyncedAt(lastSyncClock)}</span>
                  )}
                </div>

                <div className="kx-pp-ft-acts">
                  <button
                    type="button"
                    className="kx-btn kx-btn-sm kx-btn-secondary"
                    disabled={!canTest}
                    onClick={() => void handleTestConnectivity()}
                  >
                    {testing ? (
                      <span className="kx-spinner kx-spinner-xs" aria-hidden="true" />
                    ) : (
                      <BoltIcon size={12} />
                    )}
                    <span>{testing ? t.btnTesting : t.btnTest}</span>
                  </button>
                  <button
                    type="button"
                    className="kx-btn kx-btn-sm kx-btn-primary"
                    disabled={!canSync}
                    onClick={() => void handleSync()}
                  >
                    {syncing && <span className="kx-spinner kx-spinner-xs" aria-hidden="true" />}
                    <span>
                      {syncing ? t.btnSyncing : isConnected ? t.btnUpdateSync : t.btnSync}
                    </span>
                  </button>
                </div>
              </footer>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(modalNode, document.body);
}

// ---------------------------------------------------------------------------
// 7. Singleton Portaled Modal Host (`PluginPackPanelModalHost`)
// ---------------------------------------------------------------------------

export function PluginPackPanelModalHost({
  locale,
  client,
  toast,
}: PluginPackPanelModalHostProps = {}): React.ReactElement | null {
  const isOwner = useSingletonHostOwnership();
  const modalState = useModalBusState();

  useEffect(() => {
    registerAmbientContext(client, toast, locale);
  }, [client, toast, locale]);

  if (!isOwner || !modalState.open || !modalState.pluginId) {
    return null;
  }

  return (
    <PluginPackPanelModal
      open={modalState.open}
      pluginId={modalState.pluginId}
      initialTab={modalState.initialTab}
      openSeq={modalState.openSeq}
      locale={modalState.locale ?? locale ?? ambientLocale}
      client={modalState.client ?? client ?? ambientClient}
      toast={modalState.toast ?? toast ?? ambientToast}
      onClose={closePluginPanelModal}
    />
  );
}

// ---------------------------------------------------------------------------
// 8. Mount Point 1 — Plugin Pack Card Action (`PluginPackCardAction`)
// ---------------------------------------------------------------------------

export function PluginPackCardAction({
  pluginId,
  enabled,
  locale,
  client,
  toast,
}: PluginPackCardActionProps): React.ReactElement | null {
  const loc = normalizeLocale(locale);
  const t = COPY[loc];
  const snap = usePluginPanelsStore();
  const prevEnabledRef = useRef<boolean>(enabled);

  useEffect(() => {
    registerAmbientContext(client, toast, locale);
  }, [client, toast, locale]);

  useEffect(() => {
    if (snap.loadedAt === 0 && !snap.loading) {
      void pluginPanelStore.load(false).catch(() => {
        // fail-soft while local backend starts
      });
    }
  }, [snap.loadedAt, snap.loading]);

  useEffect(() => {
    if (prevEnabledRef.current !== enabled) {
      prevEnabledRef.current = enabled;
      const timer = setTimeout(() => {
        void pluginPanelStore.load(true).catch(() => {});
      }, 450);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [enabled]);

  const panel = useMemo(
    () => snap.panels.find((p) => p.pluginId === pluginId) ?? null,
    [snap.panels, pluginId],
  );

  if (!panel) {
    return null;
  }

  if (!enabled) {
    return <PluginPackPanelModalHost locale={locale} client={client} toast={toast} />;
  }

  const sync = panel.modelSync;
  const statusTone = panel.daemonStatus;

  return (
    <>
      <div
        className="kx-pp-card-bar"
        data-plugin-panel-card-action={pluginId}
        onClick={(ev) => ev.stopPropagation()}
        onMouseDown={(ev) => ev.stopPropagation()}
      >
        <div className="kx-pp-card-bar-l">
          <span
            className={`kx-pp-status-dot is-${statusTone}`}
            title={
              statusTone === 'running'
                ? t.statusRunning(panel.port)
                : statusTone === 'starting'
                  ? t.statusStarting
                  : statusTone === 'error'
                    ? panel.lastError || t.statusError
                    : t.statusStopped
            }
          />
          {sync.supported && (
            <button
              type="button"
              className={`kx-pp-card-sync-pill ${
                sync.endpointDrifted ? 'is-warn' : sync.connected ? 'is-ok' : 'is-idle'
              }`}
              onClick={(ev) => {
                ev.stopPropagation();
                openPluginPanelModal(pluginId, 'models', { locale, client, toast });
              }}
            >
              {sync.endpointDrifted
                ? t.cardDrifted
                : sync.connected
                  ? t.cardSynced(sync.syncedModelCount)
                  : t.cardConnect}
            </button>
          )}
        </div>
        <button
          type="button"
          className="kx-pp-card-open-btn"
          onClick={(ev) => {
            ev.stopPropagation();
            openPluginPanelModal(pluginId, 'panel', { locale, client, toast });
          }}
        >
          <span>{t.cardOpenPanel}</span>
          <span className="kx-pp-chev" aria-hidden="true">
            ›
          </span>
        </button>
      </div>
      <PluginPackPanelModalHost locale={locale} client={client} toast={toast} />
    </>
  );
}

// ---------------------------------------------------------------------------
// 9. Mount Point 2 — Plugin Pack Detail Drawer Section (`PluginPackDrawerSection`)
// ---------------------------------------------------------------------------

export function PluginPackDrawerSection({
  pluginId,
  installed = true,
  enabled,
  locale,
  client,
  toast,
  onEnable,
}: PluginPackDrawerSectionProps): React.ReactElement | null {
  const loc = normalizeLocale(locale);
  const t = COPY[loc];
  const snap = usePluginPanelsStore();

  useEffect(() => {
    registerAmbientContext(client, toast, locale);
  }, [client, toast, locale]);

  useEffect(() => {
    void pluginPanelStore.load(true).catch(() => {
      // fail-soft
    });
  }, [pluginId, enabled]);

  const panel = useMemo(
    () => snap.panels.find((p) => p.pluginId === pluginId) ?? null,
    [snap.panels, pluginId],
  );

  if (!panel || !installed) {
    return null;
  }

  const isEnabled = enabled && panel.enabled;
  const sync = panel.modelSync;

  const daemonPillClass = !isEnabled
    ? 'is-stopped'
    : `is-${panel.daemonStatus}`;

  const daemonPillText = !isEnabled
    ? t.drawerEnablePrompt
    : panel.daemonStatus === 'running'
      ? t.drawerDaemonRunning(panel.port, panel.totalAccounts, panel.totalModels)
      : panel.daemonStatus === 'starting'
        ? t.drawerDaemonStarting
        : panel.daemonStatus === 'error'
          ? t.drawerDaemonError
          : t.drawerDaemonStopped;

  return (
    <>
      <section className="kx-pp-drawer-sec" data-plugin-panel-drawer={pluginId}>
        <div className="kx-pp-drawer-hd">
          <div className="kx-pp-drawer-title-row">
            <span className="kx-pp-drawer-ico" aria-hidden="true">
              <PanelIcon size={13} />
            </span>
            <span className="kx-pp-drawer-title">{t.drawerTitle}</span>
          </div>
          {!isEnabled && onEnable && (
            <button type="button" className="kx-pp-mini-btn is-accent" onClick={onEnable}>
              {t.drawerEnableBtn}
            </button>
          )}
        </div>

        <div className="kx-pp-drawer-pills">
          <div
            className={`kx-pp-drawer-pill ${daemonPillClass}`}
            title={panel.lastError || undefined}
          >
            <span className="kx-pp-dot" aria-hidden="true" />
            <span>{daemonPillText}</span>
          </div>

          {sync.supported && (
            <div
              className={`kx-pp-drawer-sync ${
                sync.endpointDrifted ? 'is-warn' : sync.connected ? 'is-ok' : 'is-idle'
              }`}
            >
              <PlugSyncIcon size={12} />
              <span>
                {sync.endpointDrifted
                  ? t.drawerSyncDrifted
                  : sync.connected
                    ? t.drawerSyncConnected(
                        sync.providerName || panel.title,
                        sync.syncedModelCount,
                      )
                    : t.drawerSyncDisconnected}
              </span>
            </div>
          )}
        </div>

        <div className="kx-pp-drawer-acts">
          <button
            type="button"
            className="kx-btn kx-btn-sm kx-btn-primary kx-pp-drawer-btn"
            disabled={!isEnabled}
            onClick={() => openPluginPanelModal(pluginId, 'panel', { locale, client, toast })}
          >
            <PanelIcon size={13} />
            <span>{t.drawerOpenPanelBtn}</span>
          </button>
          {sync.supported && (
            <button
              type="button"
              className="kx-btn kx-btn-sm kx-btn-secondary kx-pp-drawer-btn"
              disabled={!isEnabled}
              onClick={() => openPluginPanelModal(pluginId, 'models', { locale, client, toast })}
            >
              <PlugSyncIcon size={13} />
              <span>
                {sync.endpointDrifted
                  ? t.drawerUpdateModelsBtn
                  : sync.connected
                    ? t.drawerManageModelsBtn
                    : t.drawerConnectBtn}
              </span>
            </button>
          )}
        </div>
      </section>
      <PluginPackPanelModalHost locale={locale} client={client} toast={toast} />
    </>
  );
}

// ---------------------------------------------------------------------------
// 10. Mount Point 3 — Settings -> Models Banner (`PluginPackModelsSection`)
// ---------------------------------------------------------------------------

export function PluginPackModelsSection({
  locale,
  client,
  toast,
}: PluginPackModelsSectionProps): React.ReactElement | null {
  const loc = normalizeLocale(locale);
  const t = COPY[loc];
  const snap = usePluginPanelsStore();

  useEffect(() => {
    registerAmbientContext(client, toast, locale);
  }, [client, toast, locale]);

  useEffect(() => {
    void pluginPanelStore.load(true).catch(() => {
      // fail-soft
    });
  }, []);

  const eligiblePanels = useMemo(
    () => snap.panels.filter((p) => p.enabled && p.modelSync.supported),
    [snap.panels],
  );

  const handleRefresh = useCallback(() => {
    void pluginPanelStore.load(true).catch(() => {});
  }, []);

  if (eligiblePanels.length === 0) {
    return null;
  }

  return (
    <>
      <section
        className="ms-sec kx-pp-models-sec"
        data-setting="models.pluginPools"
        data-kitsune-plugin-pools-section=""
      >
        <div className="ms-sec-head">
          <div className="ms-sec-head-copy">
            <div className="ms-sec-title-row">
              <span className="kx-pp-sec-ico" aria-hidden="true">
                <PanelIcon size={14} />
              </span>
              <h3 className="ms-sec-title">{t.modelsSecTitle}</h3>
            </div>
            <p className="ms-sec-desc">{t.modelsSecDesc}</p>
          </div>
          <div className="ms-sec-head-acts">
            <button
              type="button"
              className="ms-sec-icon-btn"
              aria-label={t.modelsSecRefreshAria}
              title={t.modelsSecRefreshAria}
              disabled={snap.loading}
              onClick={handleRefresh}
            >
              <RefreshIcon spinning={snap.loading} size={12} />
            </button>
          </div>
        </div>

        <div className="ms-sec-card">
          <div className="ms-sec-rows">
            {eligiblePanels.map((panel) => {
              const sync = panel.modelSync;
              const isConnected = sync.connected;
              const isDrifted = sync.endpointDrifted;

              let statusClass = 'is-idle';
              let statusText = t.modelsSecStatusStopped;
              if (isDrifted) {
                statusClass = 'is-warn';
                statusText = t.modelsSecStatusDrifted;
              } else if (panel.daemonStatus === 'running') {
                statusClass = isConnected ? 'is-ok' : 'is-info';
                statusText = isConnected
                  ? t.modelsSecStatusRunningSynced(panel.totalAccounts, sync.syncedModelCount)
                  : t.modelsSecStatusRunningIdle(panel.totalAccounts);
              } else if (panel.daemonStatus === 'starting') {
                statusClass = 'is-warn';
                statusText = t.modelsSecStatusStarting;
              } else if (panel.daemonStatus === 'error') {
                statusClass = 'is-err';
                statusText = t.modelsSecStatusError;
              }

              return (
                <div
                  key={panel.pluginId}
                  className={`ms-sec-row ${isConnected && !isDrifted ? 'is-active' : ''}`}
                  data-plugin-pool-row={panel.pluginId}
                >
                  <div className="ms-sec-row-main">
                    <div className="ms-sec-row-top">
                      <span className="ms-sec-acct-agent">{panel.title}</span>
                      {panel.port && (
                        <span className="kx-pp-port-pill kx-mono">:{panel.port}</span>
                      )}
                      <span className={`kx-pp-sec-pill ${statusClass}`}>
                        <span className="kx-pp-dot-xs" aria-hidden="true" />
                        <span>{statusText}</span>
                      </span>
                    </div>
                    <div className="ms-sec-row-sub">
                      {panel.subtitle || panel.name}
                      {isConnected && sync.providerName ? ` · ${sync.providerName}` : ''}
                    </div>
                  </div>

                  <div className="ms-sec-row-ctrl kx-pp-sec-acts">
                    <button
                      type="button"
                      className="ms-sec-cfg-btn is-edit"
                      onClick={() =>
                        openPluginPanelModal(panel.pluginId, 'panel', { locale, client, toast })
                      }
                    >
                      {t.modelsSecOpenPanel}
                    </button>
                    <button
                      type="button"
                      className={`ms-sec-cfg-btn ${
                        isDrifted || !isConnected ? 'is-primary' : 'is-edit'
                      }`}
                      onClick={() =>
                        openPluginPanelModal(panel.pluginId, 'models', { locale, client, toast })
                      }
                    >
                      {isDrifted ? t.modelsSecUpdateSync : t.modelsSecSyncModels}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>
      <PluginPackPanelModalHost locale={locale} client={client} toast={toast} />
    </>
  );
}
