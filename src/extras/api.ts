/**
 * Typed desktop bridge & local backend HTTP client for Kitsune v1.2.2 extras:
 * 1) Portable GitHub Releases Auto-Updater (`window.jay` IPC bridge)
 * 2) Session Auto-Title Settings (`/api/title-gen/config`, `/api/worklog/agents`, `/api/worklog/models`)
 * 3) Cross-Agent Model Sharing (`/api/model-share/*`)
 *
 * CRITICAL CORS RULE:
 * All POST requests MUST omit custom headers (default `text/plain;charset=UTF-8`)
 * and pass auth via `?token=...`, so `Origin: null` (`file://`) NEVER triggers an OPTIONS preflight.
 */

import {
  DEFAULT_TITLE_GEN_CONFIG,
  DEFAULT_UPDATER_CONFIG,
  type AccountModelShareRule,
  type ModelShareStatePayload,
  type ShareableAccountInfo,
  type SharedModelEntry,
  type SourceModelsPayload,
  type TargetAgentShareOption,
  type TitleGenConfig,
  type TitleGenState,
  type UpdatePackageKind,
  type UpdatePhase,
  type UpdateStatus,
  type UpdaterRpcRequest,
} from '../../shared/v122-types';
import type { WorklogAgentOption, WorklogModelCatalog } from '../../shared/worklog-types';
import type {
  PluginPanelAccountActionRequest,
  PluginPanelAccountActionResponse,
  PluginPanelAccountsResponse,
  PluginPanelDisconnectResponse,
  PluginPanelListResponse,
  PluginPanelModelsResponse,
  PluginPanelOpenResponse,
  PluginPanelSummary,
  PluginPanelSyncRequest,
  PluginPanelSyncResponse,
  PluginPanelTestRequest,
  PluginPanelTestResponse,
} from '../../shared/plugin-panel-types';

export type ExtrasLocale = 'zh-CN' | 'en' | 'ja';

interface ServerInfo {
  phase?: string;
  port?: number;
  url?: string;
  wsUrl?: string;
  token?: string;
}

export interface JayUpdateBridge {
  checkForUpdates?: () => Promise<unknown>;
  applyUpdate?: () => void;
  cancelUpdate?: () => void;
  onUpdateStatus?: (cb: (status: unknown) => void) => (() => void) | void;
  openReleasesPage?: () => void;
  setUpdateMembership?: (req: UpdaterRpcRequest) => Promise<unknown>;
  relaunch?: () => void;
  app?: {
    relaunch?: () => Promise<void>;
  };
  shell?: {
    openExternal?: (url: string) => Promise<boolean>;
  };
  /** The full workbench preload exposes this at the top level and returns nothing. */
  openExternal?: (url: string) => void;
  getServerInfo?: () => Promise<ServerInfo | null> | ServerInfo | null;
  onServerStatus?: (cb: (info: ServerInfo) => void) => (() => void) | void;
}

const VALID_PHASES = new Set<UpdatePhase>([
  'idle',
  'checking',
  'up-to-date',
  'available',
  'downloading',
  'verifying',
  'ready',
  'installing',
  'error',
]);

function getJayBridge(): JayUpdateBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { jay?: JayUpdateBridge }).jay;
}

export function normalizeLocale(locale?: string | null): ExtrasLocale {
  const raw = (locale ?? '').trim().toLowerCase();
  if (raw.startsWith('ja')) return 'ja';
  if (raw.startsWith('en')) return 'en';
  return 'zh-CN';
}

export function parseVersionFromTitle(title?: string | null): string {
  if (!title) return '';
  const match = title.match(/v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/);
  return match ? match[1] : '';
}

export function formatBytes(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024);
    return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
  }
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round(bytes)} B`;
}

export function normalizeUpdateStatus(raw: unknown, fallbackVersion = ''): UpdateStatus | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawPhase = typeof obj.phase === 'string' ? obj.phase : '';
  // Accept upstream alias 'downloaded' gracefully as 'ready'
  const mappedPhase = rawPhase === 'downloaded' ? 'ready' : rawPhase;
  if (!VALID_PHASES.has(mappedPhase as UpdatePhase)) return null;

  const packageKind: UpdatePackageKind | undefined =
    obj.packageKind === 'app' || obj.packageKind === 'portable' ? obj.packageKind : undefined;

  const progress =
    typeof obj.progress === 'number' && Number.isFinite(obj.progress)
      ? Math.max(0, Math.min(100, obj.progress))
      : undefined;

  return {
    phase: mappedPhase as UpdatePhase,
    currentVersion:
      typeof obj.currentVersion === 'string' && obj.currentVersion.trim()
        ? obj.currentVersion.trim()
        : fallbackVersion,
    latestVersion: typeof obj.latestVersion === 'string' && obj.latestVersion.trim() ? obj.latestVersion.trim() : undefined,
    canAutoApply: typeof obj.canAutoApply === 'boolean' ? obj.canAutoApply : false,
    packageKind,
    assetName: typeof obj.assetName === 'string' ? obj.assetName : undefined,
    progress,
    downloadedBytes:
      typeof obj.downloadedBytes === 'number' && Number.isFinite(obj.downloadedBytes)
        ? Math.max(0, obj.downloadedBytes)
        : undefined,
    totalBytes:
      typeof obj.totalBytes === 'number' && Number.isFinite(obj.totalBytes)
        ? Math.max(0, obj.totalBytes)
        : undefined,
    releaseName: typeof obj.releaseName === 'string' ? obj.releaseName : undefined,
    releaseNotes: typeof obj.releaseNotes === 'string' ? obj.releaseNotes : undefined,
    releaseUrl: typeof obj.releaseUrl === 'string' ? obj.releaseUrl : undefined,
    publishedAt: typeof obj.publishedAt === 'string' ? obj.publishedAt : undefined,
    checkedAt: typeof obj.checkedAt === 'string' ? obj.checkedAt : undefined,
    error: typeof obj.error === 'string' ? obj.error : undefined,
    autoCheckOnStart:
      typeof obj.autoCheckOnStart === 'boolean' ? obj.autoCheckOnStart : DEFAULT_UPDATER_CONFIG.autoCheckOnStart,
    mirrorPrefix: typeof obj.mirrorPrefix === 'string' ? obj.mirrorPrefix : DEFAULT_UPDATER_CONFIG.mirrorPrefix,
  };
}

export function createIdleUpdateStatus(currentVersion = ''): UpdateStatus {
  return {
    phase: 'idle',
    currentVersion,
    canAutoApply: false,
    autoCheckOnStart: DEFAULT_UPDATER_CONFIG.autoCheckOnStart,
    mirrorPrefix: DEFAULT_UPDATER_CONFIG.mirrorPrefix,
  };
}

async function callUpdaterRpc(req: UpdaterRpcRequest, fallbackVersion = ''): Promise<UpdateStatus | null> {
  const jay = getJayBridge();
  if (!jay?.setUpdateMembership) return null;
  try {
    const raw = await jay.setUpdateMembership(req);
    return normalizeUpdateStatus(raw, fallbackVersion);
  } catch {
    return null;
  }
}

export const updaterApi = {
  async getStatus(fallbackVersion = ''): Promise<UpdateStatus> {
    const res = await callUpdaterRpc({ action: 'status' }, fallbackVersion);
    return res ?? createIdleUpdateStatus(fallbackVersion);
  },

  async check(fallbackVersion = ''): Promise<UpdateStatus> {
    const viaRpc = await callUpdaterRpc({ action: 'check' }, fallbackVersion);
    if (viaRpc) return viaRpc;
    const jay = getJayBridge();
    if (jay?.checkForUpdates) {
      try {
        const raw = await jay.checkForUpdates();
        const norm = normalizeUpdateStatus(raw, fallbackVersion);
        if (norm) return norm;
      } catch (err) {
        return {
          ...createIdleUpdateStatus(fallbackVersion),
          phase: 'error',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
    return createIdleUpdateStatus(fallbackVersion);
  },

  async download(fallbackVersion = ''): Promise<UpdateStatus | null> {
    const viaRpc = await callUpdaterRpc({ action: 'download' }, fallbackVersion);
    if (viaRpc) return viaRpc;
    const jay = getJayBridge();
    jay?.applyUpdate?.();
    return null;
  },

  async apply(fallbackVersion = ''): Promise<UpdateStatus | null> {
    const viaRpc = await callUpdaterRpc({ action: 'apply' }, fallbackVersion);
    if (viaRpc) return viaRpc;
    const jay = getJayBridge();
    jay?.applyUpdate?.();
    return null;
  },

  async cancel(fallbackVersion = ''): Promise<UpdateStatus | null> {
    const viaRpc = await callUpdaterRpc({ action: 'cancel' }, fallbackVersion);
    if (viaRpc) return viaRpc;
    const jay = getJayBridge();
    jay?.cancelUpdate?.();
    return null;
  },

  async setConfig(
    patch: { autoCheckOnStart?: boolean; mirrorPrefix?: string },
    fallbackVersion = '',
  ): Promise<UpdateStatus | null> {
    return await callUpdaterRpc({ action: 'setConfig', ...patch }, fallbackVersion);
  },

  openReleasesPage(): void {
    const jay = getJayBridge();
    try {
      jay?.openReleasesPage?.();
    } catch {
      // ignore if bridge unavailable
    }
  },

  relaunch(onRelaunch?: () => void): void {
    if (onRelaunch) {
      onRelaunch();
      return;
    }
    const jay = getJayBridge();
    if (jay?.relaunch) {
      jay.relaunch();
      return;
    }
    if (jay?.app?.relaunch) {
      void jay.app.relaunch();
    }
  },

  subscribe(cb: (status: UpdateStatus) => void, fallbackVersion = ''): () => void {
    const jay = getJayBridge();
    if (!jay?.onUpdateStatus) return () => {};
    try {
      const off = jay.onUpdateStatus((raw) => {
        const norm = normalizeUpdateStatus(raw, fallbackVersion);
        if (norm) cb(norm);
      });
      return typeof off === 'function' ? off : () => {};
    } catch {
      return () => {};
    }
  },
};

// ---------------------------------------------------------------------------
// Local Backend HTTP client (simple-CORS GET / POST with ?token=)
// ---------------------------------------------------------------------------

let cachedServer: { url: string; token: string } | null = null;
let statusSubscribed = false;

function acceptServerInfo(info: ServerInfo | null | undefined): { url: string; token: string } | null {
  if (!info || !info.url || !info.token) return null;
  cachedServer = {
    url: info.url.replace(/\/+$/, ''),
    token: info.token,
  };
  return cachedServer;
}

function ensureServerSubscription(): void {
  if (statusSubscribed) return;
  const jay = getJayBridge();
  if (jay?.onServerStatus) {
    statusSubscribed = true;
    try {
      jay.onServerStatus((info) => {
        acceptServerInfo(info);
      });
    } catch {
      statusSubscribed = false;
    }
  }
}

export function resetExtrasServerCache(): void {
  cachedServer = null;
}

export async function resolveServerInfo(maxWaitMs = 6000): Promise<{ url: string; token: string }> {
  ensureServerSubscription();
  if (cachedServer) return cachedServer;

  const jay = getJayBridge();
  const startedAt = Date.now();

  while (Date.now() - startedAt < maxWaitMs) {
    if (cachedServer) return cachedServer;
    if (jay?.getServerInfo) {
      try {
        const info = await jay.getServerInfo();
        const accepted = acceptServerInfo(info);
        if (accepted) return accepted;
      } catch {
        // Retry while backend boots
      }
    } else if (typeof window !== 'undefined' && window.location?.origin?.startsWith('http://127.0.0.1')) {
      const params = new URLSearchParams(window.location.search);
      return { url: window.location.origin, token: params.get('token') ?? '' };
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  throw new Error('Local backend server is not ready');
}

function buildApiUrl(
  server: { url: string; token: string },
  apiPath: string,
  params?: Record<string, string | number | boolean | undefined | null>,
): string {
  const qs = new URLSearchParams();
  if (server.token) {
    qs.set('token', server.token);
  }
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '') continue;
      qs.set(k, String(v));
    }
  }
  const cleanPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  const query = qs.toString();
  return query ? `${server.url}${cleanPath}?${query}` : `${server.url}${cleanPath}`;
}

async function parseJsonResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      if (!res.ok) {
        throw new Error(text.slice(0, 200) || `HTTP ${res.status}`);
      }
      throw new Error('Invalid JSON response from local server');
    }
  }
  if (!res.ok) {
    const errObj = data as { error?: string; message?: string } | null;
    throw new Error(errObj?.error || errObj?.message || `HTTP ${res.status}`);
  }
  return data as T;
}

async function apiGet<T>(
  apiPath: string,
  params?: Record<string, string | number | boolean | undefined | null>,
): Promise<T> {
  const server = await resolveServerInfo();
  const endpoint = buildApiUrl(server, apiPath, params);
  try {
    const res = await fetch(endpoint, { method: 'GET' });
    if (res.status === 401) resetExtrasServerCache();
    return await parseJsonResponse<T>(res);
  } catch (err) {
    resetExtrasServerCache();
    const fresh = await resolveServerInfo(2000).catch(() => null);
    if (fresh && (fresh.url !== server.url || fresh.token !== server.token)) {
      const retryRes = await fetch(buildApiUrl(fresh, apiPath, params), { method: 'GET' });
      return await parseJsonResponse<T>(retryRes);
    }
    throw err;
  }
}

async function apiPost<T>(apiPath: string, payload: unknown): Promise<T> {
  const server = await resolveServerInfo();
  const endpoint = buildApiUrl(server, apiPath);
  // IMPORTANT: NO custom headers! Default text/plain avoids CORS OPTIONS preflight on file:// (Origin: null).
  const body = JSON.stringify(payload ?? {});
  try {
    const res = await fetch(endpoint, { method: 'POST', body });
    if (res.status === 401) resetExtrasServerCache();
    return await parseJsonResponse<T>(res);
  } catch (err) {
    resetExtrasServerCache();
    const fresh = await resolveServerInfo(2000).catch(() => null);
    if (fresh && (fresh.url !== server.url || fresh.token !== server.token)) {
      const retryRes = await fetch(buildApiUrl(fresh, apiPath), { method: 'POST', body });
      return await parseJsonResponse<T>(retryRes);
    }
    throw err;
  }
}

function normalizeTitleGenState(raw: unknown): TitleGenState {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_TITLE_GEN_CONFIG.enabled,
    agentId: typeof obj.agentId === 'string' ? obj.agentId.trim() : DEFAULT_TITLE_GEN_CONFIG.agentId,
    modelId: typeof obj.modelId === 'string' ? obj.modelId.trim() : DEFAULT_TITLE_GEN_CONFIG.modelId,
    resolvedAgent: typeof obj.resolvedAgent === 'string' && obj.resolvedAgent.trim() ? obj.resolvedAgent.trim() : null,
    resolvedModel: typeof obj.resolvedModel === 'string' && obj.resolvedModel.trim() ? obj.resolvedModel.trim() : null,
  };
}

export const titleGenApi = {
  async getConfig(): Promise<TitleGenState> {
    const data = await apiGet<TitleGenState>('/api/title-gen/config');
    return normalizeTitleGenState(data);
  },

  async saveConfig(patch: Partial<TitleGenConfig>): Promise<TitleGenState> {
    const data = await apiPost<{ ok?: boolean; config?: TitleGenState } & Partial<TitleGenState>>(
      '/api/title-gen/config',
      patch,
    );
    return normalizeTitleGenState(data?.config ?? data);
  },

  async getAgents(): Promise<WorklogAgentOption[]> {
    const data = await apiGet<{ agents?: WorklogAgentOption[] }>('/api/worklog/agents');
    return Array.isArray(data?.agents) ? data.agents : [];
  },

  async getModels(agent: string, refresh = false): Promise<WorklogModelCatalog> {
    return await apiGet<WorklogModelCatalog>('/api/worklog/models', {
      agent,
      refresh: refresh ? '1' : undefined,
    });
  },
};

// ---------------------------------------------------------------------------
// 3) Cross-Agent Model Sharing (`/api/model-share/*`) + Shared Store
// ---------------------------------------------------------------------------

const VALID_PROTOCOL_KINDS = new Set<ShareableAccountInfo['protocolKind']>([
  'openai-compatible',
  'openai',
  'anthropic',
  'google',
  'unsupported',
]);

const VALID_BRIDGE_MODES = new Set<TargetAgentShareOption['bridgeMode']>([
  'direct',
  'anthropic-bridge',
  'responses-bridge',
  'chat-bridge',
  'unsupported',
]);

const VALID_MODEL_SOURCES = new Set<SourceModelsPayload['source']>([
  'live-api',
  'cli-catalog',
  'merged',
  'fallback',
]);

export function normalizeSharedModelEntry(raw: unknown): SharedModelEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!id) return null;
  const label = typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : undefined;
  const contextWindow =
    typeof obj.contextWindow === 'number' && Number.isFinite(obj.contextWindow) && obj.contextWindow > 0
      ? Math.round(obj.contextWindow)
      : obj.contextWindow === null
        ? null
        : undefined;
  return {
    id,
    ...(label ? { label } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(typeof obj.reasoning === 'boolean' ? { reasoning: obj.reasoning } : {}),
    ...(typeof obj.vision === 'boolean' ? { vision: obj.vision } : {}),
    ...(typeof obj.tools === 'boolean' ? { tools: obj.tools } : {}),
  };
}

export function normalizeAccountModelShareRule(raw: unknown): AccountModelShareRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const accountId = typeof obj.accountId === 'string' ? obj.accountId.trim() : '';
  const sourceAgent = typeof obj.sourceAgent === 'string' ? obj.sourceAgent.trim() : '';
  if (!accountId || !sourceAgent) return null;

  const targetAgents = Array.isArray(obj.targetAgents)
    ? [...new Set(obj.targetAgents.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()))]
    : [];

  const seenModels = new Set<string>();
  const models: SharedModelEntry[] = [];
  if (Array.isArray(obj.models)) {
    for (const item of obj.models) {
      const norm = normalizeSharedModelEntry(item);
      if (norm && !seenModels.has(norm.id)) {
        seenModels.add(norm.id);
        models.push(norm);
      }
    }
  }

  let perAgentModels: Record<string, string[]> | undefined;
  if (obj.perAgentModels && typeof obj.perAgentModels === 'object' && !Array.isArray(obj.perAgentModels)) {
    const cleaned: Record<string, string[]> = {};
    for (const [agentKey, list] of Object.entries(obj.perAgentModels as Record<string, unknown>)) {
      const cleanKey = agentKey.trim();
      if (!cleanKey || !Array.isArray(list)) continue;
      cleaned[cleanKey] = [
        ...new Set(list.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map((m) => m.trim())),
      ];
    }
    if (Object.keys(cleaned).length > 0) {
      perAgentModels = cleaned;
    }
  }

  const providerLabel =
    typeof obj.providerLabel === 'string' && obj.providerLabel.trim() ? obj.providerLabel.trim() : undefined;

  return {
    accountId,
    sourceAgent,
    enabled: Boolean(obj.enabled),
    ...(providerLabel ? { providerLabel } : {}),
    targetAgents,
    models,
    ...(perAgentModels ? { perAgentModels } : {}),
    ...(typeof obj.updatedAt === 'string' && obj.updatedAt.trim() ? { updatedAt: obj.updatedAt.trim() } : {}),
  };
}

export function normalizeModelShareState(raw: unknown): ModelShareStatePayload {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};

  const accounts: ShareableAccountInfo[] = [];
  if (Array.isArray(obj.accounts)) {
    for (const item of obj.accounts) {
      if (!item || typeof item !== 'object') continue;
      const a = item as Record<string, unknown>;
      const accountId = typeof a.accountId === 'string' ? a.accountId.trim() : '';
      const sourceAgent = typeof a.sourceAgent === 'string' ? a.sourceAgent.trim() : '';
      if (!accountId || !sourceAgent) continue;
      const rawProto = typeof a.protocolKind === 'string' ? a.protocolKind : 'unsupported';
      const protocolKind = VALID_PROTOCOL_KINDS.has(rawProto as ShareableAccountInfo['protocolKind'])
        ? (rawProto as ShareableAccountInfo['protocolKind'])
        : 'unsupported';
      accounts.push({
        accountId,
        sourceAgent,
        sourceAgentLabel:
          typeof a.sourceAgentLabel === 'string' && a.sourceAgentLabel.trim() ? a.sourceAgentLabel.trim() : sourceAgent,
        label: typeof a.label === 'string' && a.label.trim() ? a.label.trim() : accountId,
        ...(typeof a.email === 'string' && a.email.trim() ? { email: a.email.trim() } : {}),
        kind: typeof a.kind === 'string' && a.kind.trim() ? a.kind.trim() : 'home',
        current: Boolean(a.current),
        shareable: Boolean(a.shareable),
        ...(typeof a.unavailableReason === 'string' && a.unavailableReason.trim()
          ? { unavailableReason: a.unavailableReason.trim() }
          : {}),
        protocolKind,
        ...(typeof a.upstreamBaseURL === 'string' && a.upstreamBaseURL.trim()
          ? { upstreamBaseURL: a.upstreamBaseURL.trim() }
          : {}),
      });
    }
  }

  const targetAgents: TargetAgentShareOption[] = [];
  if (Array.isArray(obj.targetAgents)) {
    for (const item of obj.targetAgents) {
      if (!item || typeof item !== 'object') continue;
      const t = item as Record<string, unknown>;
      const id = typeof t.id === 'string' ? t.id.trim() : '';
      if (!id) continue;
      const rawBridge = typeof t.bridgeMode === 'string' ? t.bridgeMode : 'unsupported';
      const bridgeMode = VALID_BRIDGE_MODES.has(rawBridge as TargetAgentShareOption['bridgeMode'])
        ? (rawBridge as TargetAgentShareOption['bridgeMode'])
        : 'unsupported';
      targetAgents.push({
        id,
        label: typeof t.label === 'string' && t.label.trim() ? t.label.trim() : id,
        installed: Boolean(t.installed),
        supported: Boolean(t.supported),
        bridgeMode,
      });
    }
  }

  const shares: Record<string, AccountModelShareRule> = {};
  if (obj.shares && typeof obj.shares === 'object' && !Array.isArray(obj.shares)) {
    for (const [key, value] of Object.entries(obj.shares as Record<string, unknown>)) {
      const rule = normalizeAccountModelShareRule(value);
      if (rule) {
        shares[rule.accountId || key] = rule;
      }
    }
  }

  return { accounts, targetAgents, shares };
}

export function normalizeSourceModelsPayload(raw: unknown, fallbackAccountId = ''): SourceModelsPayload {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const seen = new Set<string>();
  const models: SharedModelEntry[] = [];
  if (Array.isArray(obj.models)) {
    for (const item of obj.models) {
      const norm = normalizeSharedModelEntry(item);
      if (norm && !seen.has(norm.id)) {
        seen.add(norm.id);
        models.push(norm);
      }
    }
  }
  const rawSource = typeof obj.source === 'string' ? obj.source : 'fallback';
  const source = VALID_MODEL_SOURCES.has(rawSource as SourceModelsPayload['source'])
    ? (rawSource as SourceModelsPayload['source'])
    : 'fallback';
  return {
    accountId: typeof obj.accountId === 'string' && obj.accountId.trim() ? obj.accountId.trim() : fallbackAccountId,
    sourceAgent: typeof obj.sourceAgent === 'string' ? obj.sourceAgent.trim() : '',
    models,
    source,
    ...(typeof obj.error === 'string' && obj.error.trim() ? { error: obj.error.trim() } : {}),
    refreshedAt: typeof obj.refreshedAt === 'string' && obj.refreshedAt.trim() ? obj.refreshedAt.trim() : '',
  };
}

export interface SaveModelShareResponse {
  ok: boolean;
  rule: AccountModelShareRule | null;
  state: ModelShareStatePayload;
}

export interface DeleteModelShareResponse {
  ok: boolean;
  state: ModelShareStatePayload;
}

export const modelShareApi = {
  async getState(): Promise<ModelShareStatePayload> {
    const raw = await apiGet<unknown>('/api/model-share/state');
    return normalizeModelShareState(raw);
  },

  async getSourceModels(accountId: string, refresh = false): Promise<SourceModelsPayload> {
    const raw = await apiGet<unknown>('/api/model-share/source-models', {
      accountId,
      refresh: refresh ? '1' : undefined,
    });
    return normalizeSourceModelsPayload(raw, accountId);
  },

  async saveRule(rule: AccountModelShareRule): Promise<SaveModelShareResponse> {
    const raw = await apiPost<Record<string, unknown>>('/api/model-share/save', rule);
    const state = normalizeModelShareState(raw?.state ?? {});
    const savedRule = normalizeAccountModelShareRule(raw?.rule ?? rule);
    return {
      ok: raw?.ok !== false,
      rule: savedRule,
      state,
    };
  },

  async deleteRule(accountId: string): Promise<DeleteModelShareResponse> {
    const raw = await apiPost<Record<string, unknown>>('/api/model-share/delete', { accountId });
    return {
      ok: raw?.ok !== false,
      state: normalizeModelShareState(raw?.state ?? {}),
    };
  },
};

export interface ModelShareStoreSnapshot {
  state: ModelShareStatePayload | null;
  loading: boolean;
  error: string | null;
  loadedAt: number;
}

let shareStoreSnap: ModelShareStoreSnapshot = {
  state: null,
  loading: false,
  error: null,
  loadedAt: 0,
};
let shareStoreInflight: Promise<ModelShareStatePayload> | null = null;
const shareStoreListeners = new Set<() => void>();

function emitShareStore(): void {
  for (const fn of shareStoreListeners) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

export const modelShareStore = {
  getSnapshot(): ModelShareStoreSnapshot {
    return shareStoreSnap;
  },

  subscribe(listener: () => void): () => void {
    shareStoreListeners.add(listener);
    return () => {
      shareStoreListeners.delete(listener);
    };
  },

  setState(next: ModelShareStatePayload): void {
    shareStoreSnap = {
      state: next,
      loading: false,
      error: null,
      loadedAt: Date.now(),
    };
    emitShareStore();
  },

  async load(force = false): Promise<ModelShareStatePayload> {
    if (!force && shareStoreSnap.state && Date.now() - shareStoreSnap.loadedAt < 3000) {
      return shareStoreSnap.state;
    }
    if (shareStoreInflight && !force) {
      return shareStoreInflight;
    }
    shareStoreSnap = { ...shareStoreSnap, loading: true, error: null };
    emitShareStore();

    const promise = modelShareApi
      .getState()
      .then((state) => {
        shareStoreSnap = { state, loading: false, error: null, loadedAt: Date.now() };
        emitShareStore();
        return state;
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        shareStoreSnap = { ...shareStoreSnap, loading: false, error: msg };
        emitShareStore();
        throw err;
      })
      .finally(() => {
        if (shareStoreInflight === promise) {
          shareStoreInflight = null;
        }
      });

    shareStoreInflight = promise;
    return promise;
  },

  reset(): void {
    shareStoreInflight = null;
    shareStoreSnap = { state: null, loading: false, error: null, loadedAt: 0 };
    emitShareStore();
  },
};

// ---------------------------------------------------------------------------
// 4) Plugin Pack Panels & One-Click Model Sync (`/api/plugin-panels/*`)
// ---------------------------------------------------------------------------

export type PluginPanelDaemonAction = 'start' | 'stop' | 'restart';

export interface PluginPanelOpenResult extends PluginPanelOpenResponse {
  /** Resolved Kitsune local HTTP origin (e.g. `http://127.0.0.1:4970`) for iframe src construction. */
  kitsuneBaseUrl: string;
}

export interface PluginPanelDaemonResponse {
  ok: true;
  summary: PluginPanelSummary;
}

export function canOpenExternal(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  if (/[\r\n\0]/.test(raw)) return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function openExternalUrl(url: string): void {
  const clean = (url ?? '').trim();
  if (!canOpenExternal(clean)) return;
  const jay = getJayBridge();
  if (jay?.shell?.openExternal) {
    void jay.shell.openExternal(clean).catch(() => {
      if (typeof window !== 'undefined' && canOpenExternal(clean)) {
        window.open(clean, '_blank', 'noopener,noreferrer');
      }
    });
    return;
  }
  if (jay?.openExternal) {
    jay.openExternal(clean);
    return;
  }
  if (typeof window !== 'undefined' && canOpenExternal(clean)) {
    window.open(clean, '_blank', 'noopener,noreferrer');
  }
}

export async function listPluginPanels(): Promise<PluginPanelListResponse> {
  const data = await apiGet<PluginPanelListResponse>('/api/plugin-panels');
  return {
    ok: true,
    panels: Array.isArray(data?.panels) ? data.panels : [],
  };
}

export async function openPluginPanel(
  pluginId: string,
  startIfStopped = true,
): Promise<PluginPanelOpenResult> {
  const data = await apiPost<PluginPanelOpenResponse>('/api/plugin-panels/open', {
    pluginId,
    startIfStopped,
  });
  const server = await resolveServerInfo();
  return {
    ...data,
    kitsuneBaseUrl: server.url,
  };
}

export async function controlPluginPanelDaemon(
  pluginId: string,
  action: PluginPanelDaemonAction,
): Promise<PluginPanelDaemonResponse> {
  return await apiPost<PluginPanelDaemonResponse>('/api/plugin-panels/daemon', {
    pluginId,
    action,
  });
}

export async function getPluginPanelModels(pluginId: string): Promise<PluginPanelModelsResponse> {
  return await apiGet<PluginPanelModelsResponse>('/api/plugin-panels/models', { pluginId });
}

export async function syncPluginPanelModels(
  req: PluginPanelSyncRequest,
): Promise<PluginPanelSyncResponse> {
  return await apiPost<PluginPanelSyncResponse>('/api/plugin-panels/sync-models', req);
}

export async function disconnectPluginPanelModels(
  pluginId: string,
): Promise<PluginPanelDisconnectResponse> {
  return await apiPost<PluginPanelDisconnectResponse>('/api/plugin-panels/disconnect-models', {
    pluginId,
  });
}

export async function testPluginPanelModel(
  req: PluginPanelTestRequest,
): Promise<PluginPanelTestResponse> {
  return await apiPost<PluginPanelTestResponse>('/api/plugin-panels/test-model', req);
}

export async function getPluginPanelAccounts(
  pluginId?: string,
  fresh?: boolean,
): Promise<PluginPanelAccountsResponse> {
  const data = await apiGet<PluginPanelAccountsResponse>('/api/plugin-panels/accounts', {
    pluginId: pluginId?.trim() || undefined,
    fresh: fresh ? '1' : undefined,
  });
  return {
    ok: true,
    snapshots: Array.isArray(data?.snapshots) ? data.snapshots : [],
  };
}

export async function runPluginPanelAccountAction(
  req: PluginPanelAccountActionRequest,
): Promise<PluginPanelAccountActionResponse> {
  return await apiPost<PluginPanelAccountActionResponse>('/api/plugin-panels/account-action', req);
}

export const pluginPanelApi = {
  list: listPluginPanels,
  open: openPluginPanel,
  daemon: controlPluginPanelDaemon,
  models: getPluginPanelModels,
  syncModels: syncPluginPanelModels,
  disconnectModels: disconnectPluginPanelModels,
  testModel: testPluginPanelModel,
  accounts: getPluginPanelAccounts,
  accountAction: runPluginPanelAccountAction,
};
