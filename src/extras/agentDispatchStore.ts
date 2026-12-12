/**
 * Shared HTTP client & lightweight pub-sub store for Kitsune Agent Dispatch (智能体协同调度).
 *
 * Mirrors `modelShareStore` in `src/extras/api.ts`:
 * - Uses `resolveServerInfo()` + `?token=` query auth.
 * - CRITICAL CORS RULE: ALL POST requests omit custom headers (default `text/plain;charset=UTF-8`)
 *   so `file://` (`Origin: null`) NEVER triggers a CORS OPTIONS preflight.
 * - Keeps `AgentDispatchStage`, `AgentDispatchPickerBadge`, and `AgentDispatchToolbarControl`
 *   in real-time sync with zero redundant fetches.
 */

import {
  DEFAULT_MAX_CORRECTION_ROUNDS,
  DEFAULT_SUPERVISION_CHECK_INTERVAL_SEC,
  DEFAULT_SUPERVISION_MODE,
  DISPATCH_SUPERVISION_MODES,
  MAX_CORRECTION_ROUNDS_LIMIT,
  MAX_DISPATCH_CUSTOM_PROMPT_CHARS,
  MAX_SUPERVISION_CHECK_INTERVAL_SEC,
  MIN_SUPERVISION_CHECK_INTERVAL_SEC,
  PERMISSION_TIERS,
  createDefaultCliDispatchConfig,
  formatDispatchModelLabel,
  type AgentDispatchConfigFile,
  type CliDispatchConfig,
  type DispatchAgentOption,
  type DispatchCatalogResponse,
  type DispatchConfigSaveRequest,
  type DispatchEffortOption,
  type DispatchLiveToolSummary,
  type DispatchModelOption,
  type DispatchProgressResponse,
  type DispatchResetWorkerRequest,
  type DispatchResetWorkerResponse,
  type DispatchStateResponse,
  type DispatchStopWorkerRequest,
  type DispatchStopWorkerResponse,
  type DispatchSupervisionMode,
  type DispatchTargetConfig,
  type DispatchTriggerMode,
  type DispatchWatchdogAlert,
  type DispatchWorkerBinding,
  type DispatchWorkerLiveProgress,
  type DispatchWorkerStatus,
  type DispatchWorkersResponse,
  type PermissionTier,
} from '../../shared/dispatch-types';
import { resetExtrasServerCache, resolveServerInfo } from './api';

const VALID_TIERS = new Set<string>(PERMISSION_TIERS);
const VALID_WORKER_STATUSES = new Set<DispatchWorkerStatus>(['idle', 'running', 'error']);
const VALID_SUPERVISION_MODES = new Set<string>(DISPATCH_SUPERVISION_MODES);
const VALID_WATCHDOG_ALERTS = new Set<DispatchWatchdogAlert>([
  'stalled',
  'blocked_interaction',
  'error_loop',
  'milestone',
]);
const STATE_TTL_MS = 3000;
const CATALOG_TTL_MS = 60_000;

// ---------------------------------------------------------------------------
// Simple-CORS Local HTTP helpers (mirrors src/extras/api.ts — NO custom POST headers)
// ---------------------------------------------------------------------------

function buildDispatchUrl(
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

async function dispatchGet<T>(
  apiPath: string,
  params?: Record<string, string | number | boolean | undefined | null>,
): Promise<T> {
  const server = await resolveServerInfo();
  const endpoint = buildDispatchUrl(server, apiPath, params);
  try {
    const res = await fetch(endpoint, { method: 'GET' });
    if (res.status === 401) resetExtrasServerCache();
    return await parseJsonResponse<T>(res);
  } catch (err) {
    resetExtrasServerCache();
    const fresh = await resolveServerInfo(2000).catch(() => null);
    if (fresh && (fresh.url !== server.url || fresh.token !== server.token)) {
      const retryRes = await fetch(buildDispatchUrl(fresh, apiPath, params), { method: 'GET' });
      return await parseJsonResponse<T>(retryRes);
    }
    throw err;
  }
}

async function dispatchPost<T>(apiPath: string, payload: unknown): Promise<T> {
  const server = await resolveServerInfo();
  const endpoint = buildDispatchUrl(server, apiPath);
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
      const retryRes = await fetch(buildDispatchUrl(fresh, apiPath), { method: 'POST', body });
      return await parseJsonResponse<T>(retryRes);
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Defensive Payload Normalizers
// ---------------------------------------------------------------------------

export function normalizePermissionTier(raw: unknown, fallback: PermissionTier = 'ask'): PermissionTier {
  if (typeof raw === 'string' && VALID_TIERS.has(raw.trim())) {
    return raw.trim() as PermissionTier;
  }
  return fallback;
}

export function normalizeDispatchTarget(raw: unknown, fallbackIdx = 0): DispatchTargetConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const agent = typeof obj.agent === 'string' ? obj.agent.trim() : '';
  if (!agent) return null;
  const id =
    typeof obj.id === 'string' && obj.id.trim()
      ? obj.id.trim()
      : `target-${agent}-${fallbackIdx + 1}`;
  const alias = typeof obj.alias === 'string' ? obj.alias.trim() : '';
  const model = typeof obj.model === 'string' && obj.model.trim() ? obj.model.trim() : null;
  const effort = typeof obj.effort === 'string' && obj.effort.trim() ? obj.effort.trim() : null;
  const roleNote = typeof obj.roleNote === 'string' ? obj.roleNote : '';
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : true;
  const permissionCap =
    obj.permissionCap === null || obj.permissionCap === undefined || obj.permissionCap === ''
      ? undefined
      : VALID_TIERS.has(String(obj.permissionCap).trim())
        ? (String(obj.permissionCap).trim() as PermissionTier)
        : undefined;

  return {
    id,
    alias,
    agent,
    model,
    effort,
    roleNote,
    enabled,
    ...(permissionCap ? { permissionCap } : {}),
  };
}

export function normalizeCustomPrompt(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, MAX_DISPATCH_CUSTOM_PROMPT_CHARS);
}

export function normalizeCliDispatchConfig(raw: unknown): CliDispatchConfig {
  if (!raw || typeof raw !== 'object') return createDefaultCliDispatchConfig();
  const obj = raw as Record<string, unknown>;
  const targets: DispatchTargetConfig[] = [];
  const seenIds = new Set<string>();
  if (Array.isArray(obj.targets)) {
    obj.targets.forEach((item, idx) => {
      const norm = normalizeDispatchTarget(item, idx);
      if (norm && !seenIds.has(norm.id)) {
        seenIds.add(norm.id);
        targets.push(norm);
      }
    });
  }
  const permissionCap =
    obj.permissionCap === null || obj.permissionCap === undefined || obj.permissionCap === ''
      ? undefined
      : VALID_TIERS.has(String(obj.permissionCap).trim())
        ? (String(obj.permissionCap).trim() as PermissionTier)
        : undefined;
  const triggerMode: DispatchTriggerMode = obj.triggerMode === 'on-demand' ? 'on-demand' : 'active';
  const customPrompt = normalizeCustomPrompt(obj.customPrompt);
  const supervisionMode: DispatchSupervisionMode =
    typeof obj.supervisionMode === 'string' && VALID_SUPERVISION_MODES.has(obj.supervisionMode.trim())
      ? (obj.supervisionMode.trim() as DispatchSupervisionMode)
      : DEFAULT_SUPERVISION_MODE;
  const rawInterval = typeof obj.checkIntervalSec === 'number' ? obj.checkIntervalSec : Number(obj.checkIntervalSec);
  const checkIntervalSec = Number.isFinite(rawInterval)
    ? Math.max(MIN_SUPERVISION_CHECK_INTERVAL_SEC, Math.min(MAX_SUPERVISION_CHECK_INTERVAL_SEC, Math.round(rawInterval)))
    : DEFAULT_SUPERVISION_CHECK_INTERVAL_SEC;
  const rawMaxCorr =
    typeof obj.maxCorrectionRounds === 'number' ? obj.maxCorrectionRounds : Number(obj.maxCorrectionRounds);
  const maxCorrectionRounds = Number.isFinite(rawMaxCorr)
    ? Math.max(0, Math.min(MAX_CORRECTION_ROUNDS_LIMIT, Math.round(rawMaxCorr)))
    : DEFAULT_MAX_CORRECTION_ROUNDS;

  return {
    enabled: Boolean(obj.enabled),
    triggerMode,
    reuseSession: typeof obj.reuseSession === 'boolean' ? obj.reuseSession : true,
    targets,
    customPrompt,
    supervisionMode,
    checkIntervalSec,
    maxCorrectionRounds,
    ...(permissionCap ? { permissionCap } : {}),
  };
}

export function normalizeDispatchAgentOption(raw: unknown): DispatchAgentOption | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!id) return null;
  const label = typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : id;
  return {
    id,
    label,
    installed: Boolean(obj.installed),
    signedIn: Boolean(obj.signedIn),
    runnable: Boolean(obj.runnable ?? obj.installed),
    currentPermissionTier: normalizePermissionTier(obj.currentPermissionTier, 'ask'),
  };
}

export function normalizeWorkerBinding(raw: unknown): DispatchWorkerBinding | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const workerSessionKey = typeof obj.workerSessionKey === 'string' ? obj.workerSessionKey.trim() : '';
  const parentSessionKey = typeof obj.parentSessionKey === 'string' ? obj.parentSessionKey.trim() : '';
  const parentAgent = typeof obj.parentAgent === 'string' ? obj.parentAgent.trim() : '';
  const workerAgent = typeof obj.workerAgent === 'string' ? obj.workerAgent.trim() : '';
  if (!workerSessionKey || !parentAgent || !workerAgent) return null;

  const rawStatus = typeof obj.status === 'string' ? obj.status.trim() : 'idle';
  const status: DispatchWorkerStatus = VALID_WORKER_STATUSES.has(rawStatus as DispatchWorkerStatus)
    ? (rawStatus as DispatchWorkerStatus)
    : 'idle';

  return {
    parentSessionKey,
    parentAgent,
    slotKey: typeof obj.slotKey === 'string' ? obj.slotKey.trim() : '',
    targetId: typeof obj.targetId === 'string' ? obj.targetId.trim() : '',
    targetAlias: typeof obj.targetAlias === 'string' ? obj.targetAlias.trim() : workerAgent,
    workerSessionKey,
    workerAgent,
    workerModel: typeof obj.workerModel === 'string' && obj.workerModel.trim() ? obj.workerModel.trim() : null,
    inheritedTier: normalizePermissionTier(obj.inheritedTier, 'ask'),
    turns: typeof obj.turns === 'number' && Number.isFinite(obj.turns) && obj.turns >= 0 ? Math.round(obj.turns) : 0,
    createdAt: typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) ? obj.createdAt : 0,
    lastUsedAt: typeof obj.lastUsedAt === 'number' && Number.isFinite(obj.lastUsedAt) ? obj.lastUsedAt : 0,
    status,
  };
}

export function normalizeDispatchState(raw: unknown): DispatchStateResponse {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawConfig = obj.config && typeof obj.config === 'object' ? (obj.config as Record<string, unknown>) : {};
  const byAgent: Record<string, CliDispatchConfig> = {};
  if (rawConfig.byAgent && typeof rawConfig.byAgent === 'object' && !Array.isArray(rawConfig.byAgent)) {
    for (const [k, v] of Object.entries(rawConfig.byAgent as Record<string, unknown>)) {
      const clean = k.trim();
      if (!clean) continue;
      byAgent[clean] = normalizeCliDispatchConfig(v);
    }
  }
  const config: AgentDispatchConfigFile = { version: 1, byAgent };

  const agents: DispatchAgentOption[] = [];
  const seenAgents = new Set<string>();
  if (Array.isArray(obj.agents)) {
    for (const item of obj.agents) {
      const norm = normalizeDispatchAgentOption(item);
      if (norm && !seenAgents.has(norm.id)) {
        seenAgents.add(norm.id);
        agents.push(norm);
      }
    }
  }

  const uninstalledReferenced: string[] = Array.isArray(obj.uninstalledReferenced)
    ? [
        ...new Set(
          obj.uninstalledReferenced
            .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            .map((x) => x.trim()),
        ),
      ]
    : [];

  const workers: DispatchWorkerBinding[] = [];
  if (Array.isArray(obj.workers)) {
    for (const item of obj.workers) {
      const norm = normalizeWorkerBinding(item);
      if (norm) workers.push(norm);
    }
  }

  const computedEnabled = agents.reduce((acc, a) => {
    const c = byAgent[a.id];
    return acc + (c && c.enabled ? 1 : 0);
  }, 0);
  const enabledCount =
    typeof obj.enabledCount === 'number' && Number.isFinite(obj.enabledCount) && obj.enabledCount >= 0
      ? Math.round(obj.enabledCount)
      : computedEnabled;

  return {
    ok: true,
    config,
    agents,
    uninstalledReferenced,
    workers,
    enabledCount,
  };
}

export function normalizeDispatchCatalog(raw: unknown, fallbackAgent = ''): DispatchCatalogResponse {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const agent = typeof obj.agent === 'string' && obj.agent.trim() ? obj.agent.trim() : fallbackAgent;

  const models: DispatchModelOption[] = [];
  const seenModels = new Set<string>();
  if (Array.isArray(obj.models)) {
    for (const item of obj.models) {
      if (!item || typeof item !== 'object') continue;
      const m = item as Record<string, unknown>;
      const id = typeof m.id === 'string' ? m.id.trim() : '';
      if (!id || seenModels.has(id)) continue;
      seenModels.add(id);
      const label = typeof m.label === 'string' && m.label.trim() ? m.label.trim() : id;
      const provider = typeof m.provider === 'string' && m.provider.trim() ? m.provider.trim() : undefined;
      models.push({ id, label, ...(provider ? { provider } : {}) });
    }
  }

  const effortByModel: Record<string, DispatchEffortOption[]> = {};
  if (obj.effortByModel && typeof obj.effortByModel === 'object' && !Array.isArray(obj.effortByModel)) {
    for (const [mKey, list] of Object.entries(obj.effortByModel as Record<string, unknown>)) {
      const cleanKey = mKey.trim();
      if (!cleanKey || !Array.isArray(list)) continue;
      const efforts: DispatchEffortOption[] = [];
      const seenEff = new Set<string>();
      for (const item of list) {
        if (typeof item === 'string' && item.trim()) {
          const eid = item.trim();
          if (!seenEff.has(eid)) {
            seenEff.add(eid);
            efforts.push({ id: eid, label: eid });
          }
          continue;
        }
        if (!item || typeof item !== 'object') continue;
        const eObj = item as Record<string, unknown>;
        const eid = typeof eObj.id === 'string' ? eObj.id.trim() : '';
        if (!eid || seenEff.has(eid)) continue;
        seenEff.add(eid);
        efforts.push({
          id: eid,
          label: typeof eObj.label === 'string' && eObj.label.trim() ? eObj.label.trim() : eid,
          ...(typeof eObj.default === 'boolean' ? { default: eObj.default } : {}),
          ...(typeof eObj.unavailable === 'boolean' ? { unavailable: eObj.unavailable } : {}),
        });
      }
      if (efforts.length > 0) {
        effortByModel[cleanKey] = efforts;
      }
    }
  }

  const defaultModel =
    typeof obj.defaultModel === 'string' && obj.defaultModel.trim() ? obj.defaultModel.trim() : null;
  const defaultEffort =
    typeof obj.defaultEffort === 'string' && obj.defaultEffort.trim() ? obj.defaultEffort.trim() : null;

  return {
    ok: true,
    agent,
    models,
    defaultModel,
    effortByModel,
    defaultEffort,
  };
}

export function normalizeWorkerLiveProgress(raw: unknown): DispatchWorkerLiveProgress | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const workerSessionKey = typeof obj.workerSessionKey === 'string' ? obj.workerSessionKey.trim() : '';
  const parentSessionKey = typeof obj.parentSessionKey === 'string' ? obj.parentSessionKey.trim() : '';
  const workerAgent = typeof obj.workerAgent === 'string' ? obj.workerAgent.trim() : '';
  if (!workerSessionKey || !workerAgent) return null;

  const rawStatus = typeof obj.status === 'string' ? obj.status.trim() : 'idle';
  const status: DispatchWorkerStatus = VALID_WORKER_STATUSES.has(rawStatus as DispatchWorkerStatus)
    ? (rawStatus as DispatchWorkerStatus)
    : 'idle';

  const normTool = (t: unknown): DispatchLiveToolSummary | null => {
    if (!t || typeof t !== 'object') return null;
    const tr = t as Record<string, unknown>;
    const name = typeof tr.name === 'string' && tr.name.trim() ? tr.name.trim() : '';
    if (!name) return null;
    const st = typeof tr.status === 'string' && tr.status.trim() ? tr.status.trim() : 'done';
    const summary = typeof tr.summary === 'string' && tr.summary.trim() ? tr.summary.trim() : undefined;
    return { name, status: st, ...(summary ? { summary } : {}) };
  };

  const activeTool = normTool(obj.activeTool);
  const recentTools: DispatchLiveToolSummary[] = Array.isArray(obj.recentTools)
    ? obj.recentTools.map(normTool).filter((x): x is DispatchLiveToolSummary => x !== null)
    : [];

  const changedFiles: Array<{ path: string; added?: number; removed?: number; binary?: boolean }> = [];
  if (Array.isArray(obj.changedFiles)) {
    for (const f of obj.changedFiles) {
      if (!f || typeof f !== 'object') continue;
      const fr = f as Record<string, unknown>;
      const p = typeof fr.path === 'string' ? fr.path.trim() : '';
      if (!p) continue;
      changedFiles.push({
        path: p,
        ...(typeof fr.added === 'number' && Number.isFinite(fr.added) ? { added: fr.added } : {}),
        ...(typeof fr.removed === 'number' && Number.isFinite(fr.removed) ? { removed: fr.removed } : {}),
        ...(fr.binary === true ? { binary: true } : {}),
      });
    }
  }

  const rawAlert = typeof obj.alert === 'string' ? obj.alert.trim() : '';
  const alert: DispatchWatchdogAlert | null = VALID_WATCHDOG_ALERTS.has(rawAlert as DispatchWatchdogAlert)
    ? (rawAlert as DispatchWatchdogAlert)
    : null;

  return {
    workerSessionKey,
    parentSessionKey,
    targetId: typeof obj.targetId === 'string' ? obj.targetId.trim() : '',
    targetAlias: typeof obj.targetAlias === 'string' && obj.targetAlias.trim() ? obj.targetAlias.trim() : workerAgent,
    workerAgent,
    workerModel: typeof obj.workerModel === 'string' && obj.workerModel.trim() ? obj.workerModel.trim() : null,
    inheritedTier: normalizePermissionTier(obj.inheritedTier, 'ask'),
    status,
    phase: typeof obj.phase === 'string' && obj.phase.trim() ? obj.phase.trim() : status,
    turns: typeof obj.turns === 'number' && Number.isFinite(obj.turns) && obj.turns >= 0 ? Math.round(obj.turns) : 0,
    correctionRounds:
      typeof obj.correctionRounds === 'number' && Number.isFinite(obj.correctionRounds) && obj.correctionRounds >= 0
        ? Math.round(obj.correctionRounds)
        : 0,
    startedAt: typeof obj.startedAt === 'number' && Number.isFinite(obj.startedAt) ? obj.startedAt : 0,
    elapsedMs: typeof obj.elapsedMs === 'number' && Number.isFinite(obj.elapsedMs) && obj.elapsedMs >= 0 ? obj.elapsedMs : 0,
    lastActivityAt: typeof obj.lastActivityAt === 'number' && Number.isFinite(obj.lastActivityAt) ? obj.lastActivityAt : 0,
    activeTool,
    recentTools,
    toolCallCount:
      typeof obj.toolCallCount === 'number' && Number.isFinite(obj.toolCallCount) && obj.toolCallCount >= 0
        ? Math.round(obj.toolCallCount)
        : recentTools.length,
    changedFilesCount:
      typeof obj.changedFilesCount === 'number' && Number.isFinite(obj.changedFilesCount) && obj.changedFilesCount >= 0
        ? Math.round(obj.changedFilesCount)
        : changedFiles.length,
    changedFiles,
    textPreview: typeof obj.textPreview === 'string' ? obj.textPreview : '',
    pendingInteraction:
      typeof obj.pendingInteraction === 'string' && obj.pendingInteraction.trim()
        ? obj.pendingInteraction.trim()
        : null,
    alert,
    alertDetail: typeof obj.alertDetail === 'string' && obj.alertDetail.trim() ? obj.alertDetail.trim() : null,
    error: typeof obj.error === 'string' && obj.error.trim() ? obj.error.trim() : null,
  };
}

export function normalizeDispatchProgress(raw: unknown, fallbackParentKey: string | null = null): DispatchProgressResponse {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const workers: DispatchWorkerLiveProgress[] = [];
  if (Array.isArray(obj.workers)) {
    for (const item of obj.workers) {
      const norm = normalizeWorkerLiveProgress(item);
      if (norm) workers.push(norm);
    }
  }
  const runningCount =
    typeof obj.runningCount === 'number' && Number.isFinite(obj.runningCount) && obj.runningCount >= 0
      ? Math.round(obj.runningCount)
      : workers.filter((w) => w.status === 'running').length;
  return {
    ok: true,
    parentSessionKey:
      typeof obj.parentSessionKey === 'string' && obj.parentSessionKey.trim()
        ? obj.parentSessionKey.trim()
        : fallbackParentKey,
    runningCount,
    workers,
    updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : Date.now(),
  };
}

// ---------------------------------------------------------------------------
// REST API Wrapper
// ---------------------------------------------------------------------------

export const agentDispatchApi = {
  async getState(): Promise<DispatchStateResponse> {
    const raw = await dispatchGet<unknown>('/api/agent-dispatch/state');
    return normalizeDispatchState(raw);
  },

  async saveConfig(req: DispatchConfigSaveRequest): Promise<DispatchStateResponse> {
    const raw = await dispatchPost<unknown>('/api/agent-dispatch/config', req);
    return normalizeDispatchState(raw);
  },

  async saveAgentConfig(agent: string, config: CliDispatchConfig): Promise<DispatchStateResponse> {
    return await agentDispatchApi.saveConfig({ agent, config });
  },

  async getModels(agent: string, refresh = false): Promise<DispatchCatalogResponse> {
    const raw = await dispatchGet<unknown>('/api/agent-dispatch/models', {
      agent,
      refresh: refresh ? '1' : '0',
    });
    return normalizeDispatchCatalog(raw, agent);
  },

  async getWorkers(parentSessionKey?: string): Promise<DispatchWorkersResponse> {
    const raw = await dispatchGet<Record<string, unknown>>('/api/agent-dispatch/workers', {
      parentSessionKey: parentSessionKey || undefined,
    });
    const workers: DispatchWorkerBinding[] = [];
    if (Array.isArray(raw?.workers)) {
      for (const item of raw.workers) {
        const norm = normalizeWorkerBinding(item);
        if (norm) workers.push(norm);
      }
    }
    return { ok: true, workers };
  },

  async resetWorker(req: DispatchResetWorkerRequest): Promise<DispatchResetWorkerResponse> {
    const raw = await dispatchPost<Record<string, unknown>>('/api/agent-dispatch/reset-worker', req);
    const workers: DispatchWorkerBinding[] = [];
    if (Array.isArray(raw?.workers)) {
      for (const item of raw.workers) {
        const norm = normalizeWorkerBinding(item);
        if (norm) workers.push(norm);
      }
    }
    const removed =
      typeof raw?.removed === 'number' && Number.isFinite(raw.removed) ? Math.max(0, Math.round(raw.removed)) : 0;
    return { ok: true, removed, workers };
  },

  async getProgress(parentSessionKey?: string): Promise<DispatchProgressResponse> {
    const raw = await dispatchGet<unknown>('/api/agent-dispatch/progress', {
      parentSessionKey: parentSessionKey || undefined,
    });
    return normalizeDispatchProgress(raw, parentSessionKey || null);
  },

  async stopWorker(req: DispatchStopWorkerRequest): Promise<DispatchStopWorkerResponse> {
    const raw = await dispatchPost<Record<string, unknown>>('/api/agent-dispatch/stop-worker', req);
    const workers: DispatchWorkerLiveProgress[] = [];
    if (Array.isArray(raw?.workers)) {
      for (const item of raw.workers) {
        const norm = normalizeWorkerLiveProgress(item);
        if (norm) workers.push(norm);
      }
    }
    const stopped =
      typeof raw?.stopped === 'number' && Number.isFinite(raw.stopped) ? Math.max(0, Math.round(raw.stopped)) : 0;
    return { ok: true, stopped, workers };
  },
};

// ---------------------------------------------------------------------------
// Shared Pub-Sub Store (keeps Stage, Picker badge & Composer toolbar 100% synced)
// ---------------------------------------------------------------------------

export interface AgentDispatchStoreSnapshot {
  state: DispatchStateResponse | null;
  loading: boolean;
  error: string | null;
  loadedAt: number;
}

interface CatalogCacheEntry {
  catalog: DispatchCatalogResponse;
  fetchedAt: number;
}

let storeSnap: AgentDispatchStoreSnapshot = {
  state: null,
  loading: false,
  error: null,
  loadedAt: 0,
};
let storeInflight: Promise<DispatchStateResponse> | null = null;
let storeMutationSeq = 0;
const storeListeners = new Set<() => void>();
const catalogCache = new Map<string, CatalogCacheEntry>();
const catalogInflight = new Map<string, Promise<DispatchCatalogResponse>>();

function emitStore(): void {
  for (const fn of storeListeners) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

export const agentDispatchStore = {
  getSnapshot(): AgentDispatchStoreSnapshot {
    return storeSnap;
  },

  subscribe(listener: () => void): () => void {
    storeListeners.add(listener);
    return () => {
      storeListeners.delete(listener);
    };
  },

  setState(next: DispatchStateResponse): void {
    storeSnap = {
      state: next,
      loading: false,
      error: null,
      loadedAt: Date.now(),
    };
    emitStore();
  },

  async load(force = false): Promise<DispatchStateResponse> {
    if (!force && storeSnap.state && Date.now() - storeSnap.loadedAt < STATE_TTL_MS) {
      return storeSnap.state;
    }
    if (storeInflight && !force) {
      return storeInflight;
    }
    storeSnap = { ...storeSnap, loading: true, error: null };
    emitStore();

    const promise = agentDispatchApi
      .getState()
      .then((state) => {
        storeSnap = { state, loading: false, error: null, loadedAt: Date.now() };
        emitStore();
        return state;
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        storeSnap = { ...storeSnap, loading: false, error: msg };
        emitStore();
        throw err;
      })
      .finally(() => {
        if (storeInflight === promise) {
          storeInflight = null;
        }
      });

    storeInflight = promise;
    return promise;
  },

  async saveAgentConfig(agent: string, config: CliDispatchConfig): Promise<DispatchStateResponse> {
    const seq = ++storeMutationSeq;
    const normalized = normalizeCliDispatchConfig({
      ...config,
      triggerMode: 'active',
    });
    const next = await agentDispatchApi.saveAgentConfig(agent, normalized);
    if (seq === storeMutationSeq) {
      agentDispatchStore.setState(next);
    }
    return next;
  },

  async toggleAgentEnabled(agentId: string, nextEnabled?: boolean): Promise<DispatchStateResponse> {
    const cleanAgent = agentId.trim();
    if (!cleanAgent) {
      throw new Error('Agent ID is required');
    }
    const baseState = storeSnap.state ?? (await agentDispatchStore.load());
    const currentCfg = getCliDispatchConfig(baseState, cleanAgent);
    const enabled = typeof nextEnabled === 'boolean' ? nextEnabled : !currentCfg.enabled;
    const nextCfg: CliDispatchConfig = {
      ...currentCfg,
      enabled,
      triggerMode: 'active',
    };

    const seq = ++storeMutationSeq;
    const prevSnap = storeSnap;
    const nextByAgent: Record<string, CliDispatchConfig> = {
      ...baseState.config.byAgent,
      [cleanAgent]: nextCfg,
    };
    const nextEnabledCount =
      baseState.agents.length > 0
        ? baseState.agents.reduce((acc, a) => acc + (nextByAgent[a.id]?.enabled ? 1 : 0), 0)
        : Object.values(nextByAgent).filter((c) => c.enabled).length;

    storeSnap = {
      ...storeSnap,
      state: {
        ...baseState,
        config: {
          ...baseState.config,
          byAgent: nextByAgent,
        },
        enabledCount: nextEnabledCount,
      },
      loading: false,
      error: null,
      loadedAt: Date.now(),
    };
    emitStore();

    try {
      const saved = await agentDispatchApi.saveAgentConfig(cleanAgent, nextCfg);
      if (seq === storeMutationSeq) {
        agentDispatchStore.setState(saved);
      }
      return saved;
    } catch (err) {
      if (seq === storeMutationSeq) {
        const msg = err instanceof Error ? err.message : String(err);
        storeSnap = {
          ...prevSnap,
          loading: false,
          error: msg,
        };
        emitStore();
      }
      throw err;
    }
  },

  async resetWorker(req: DispatchResetWorkerRequest): Promise<DispatchResetWorkerResponse> {
    const res = await agentDispatchApi.resetWorker(req);
    if (storeSnap.state) {
      storeSnap = {
        ...storeSnap,
        state: {
          ...storeSnap.state,
          // Replace cleanly with the full global worker list returned by backend.
          workers: [...res.workers],
        },
        error: null,
        loadedAt: Date.now(),
      };
      emitStore();
    }
    return res;
  },

  getCachedModels(agent: string): DispatchCatalogResponse | null {
    const entry = catalogCache.get(agent);
    return entry ? entry.catalog : null;
  },

  async loadModels(agent: string, refresh = false): Promise<DispatchCatalogResponse> {
    const key = agent.trim();
    if (!key) {
      return { ok: true, agent: '', models: [], defaultModel: null, effortByModel: {}, defaultEffort: null };
    }
    const cached = catalogCache.get(key);
    if (!refresh && cached && Date.now() - cached.fetchedAt < CATALOG_TTL_MS) {
      return cached.catalog;
    }
    const existing = catalogInflight.get(key);
    if (existing && !refresh) {
      return existing;
    }
    const promise = agentDispatchApi
      .getModels(key, refresh)
      .then((catalog) => {
        catalogCache.set(key, { catalog, fetchedAt: Date.now() });
        return catalog;
      })
      .finally(() => {
        if (catalogInflight.get(key) === promise) {
          catalogInflight.delete(key);
        }
      });
    catalogInflight.set(key, promise);
    return promise;
  },

  reset(): void {
    storeInflight = null;
    storeMutationSeq += 1;
    catalogCache.clear();
    catalogInflight.clear();
    storeSnap = { state: null, loading: false, error: null, loadedAt: 0 };
    emitStore();
  },
};

// ---------------------------------------------------------------------------
// Pure UI Selectors & Builders (tested directly in vitest)
// ---------------------------------------------------------------------------

export interface AgentDispatchSummary {
  enabled: boolean;
  isActive: boolean;
  config: CliDispatchConfig;
  allTargets: DispatchTargetConfig[];
  activeTargets: DispatchTargetConfig[];
  primaryTarget: DispatchTargetConfig | null;
  agentLabels: Record<string, string>;
}

export function getCliDispatchConfig(state: DispatchStateResponse | null, agentId: string): CliDispatchConfig {
  const existing = state?.config?.byAgent?.[agentId];
  return existing ? normalizeCliDispatchConfig(existing) : createDefaultCliDispatchConfig();
}

export function getAgentDispatchSummary(state: DispatchStateResponse | null, agentId: string): AgentDispatchSummary {
  const config = getCliDispatchConfig(state, agentId);
  const agentLabels: Record<string, string> = {};
  const installedIds = new Set<string>();
  for (const a of state?.agents ?? []) {
    agentLabels[a.id] = a.label;
    if (a.installed && a.runnable) installedIds.add(a.id);
  }
  const allTargets = config.targets;
  // Targets that are enabled (and installed when agent list is loaded)
  const activeTargets = allTargets.filter(
    (t) => t.enabled && (installedIds.size === 0 || installedIds.has(t.agent)),
  );
  const enabled = config.enabled;
  const isActive = enabled && activeTargets.length > 0;
  return {
    enabled,
    isActive,
    config,
    allTargets,
    activeTargets,
    primaryTarget: activeTargets[0] ?? null,
    agentLabels,
  };
}

export function resolveTargetEfforts(
  catalog: DispatchCatalogResponse | null | undefined,
  modelId: string | null,
): DispatchEffortOption[] {
  if (!catalog) return [];
  const effectiveModel = modelId || catalog.defaultModel || '';
  if (!effectiveModel) return [];
  const list = catalog.effortByModel?.[effectiveModel];
  if (!Array.isArray(list)) return [];
  return list.filter((e) => !e.unavailable);
}

export function createNewDispatchTarget(
  installedAgents: DispatchAgentOption[],
  existingTargets: DispatchTargetConfig[],
  brainAgentId?: string,
): DispatchTargetConfig {
  const usedAgents = new Set(existingTargets.map((t) => t.agent));
  const candidate =
    installedAgents.find((a) => a.id !== brainAgentId && !usedAgents.has(a.id)) ??
    installedAgents.find((a) => a.id !== brainAgentId) ??
    installedAgents[0];

  const agentId = candidate?.id ?? brainAgentId ?? 'vibe';
  const baseLabel = candidate?.label ?? agentId;

  const existingIds = new Set(existingTargets.map((t) => t.id));
  const existingAliases = new Set(existingTargets.map((t) => t.alias.trim().toLowerCase()));

  let suffix = existingTargets.length + 1;
  let id = `target-${agentId}-${Date.now().toString(36)}-${suffix}`;
  while (existingIds.has(id)) {
    suffix += 1;
    id = `target-${agentId}-${Date.now().toString(36)}-${suffix}`;
  }

  let alias = baseLabel;
  if (existingAliases.has(alias.toLowerCase())) {
    let n = 2;
    while (existingAliases.has(`${baseLabel} #${n}`.toLowerCase())) n += 1;
    alias = `${baseLabel} #${n}`;
  }

  return {
    id,
    alias,
    agent: agentId,
    model: null,
    effort: null,
    roleNote: '',
    enabled: true,
  };
}

export function formatDispatchTargetTag(
  target: DispatchTargetConfig,
  agentLabels: Record<string, string>,
  defaultModelWord: string,
): string {
  const cliName = agentLabels[target.agent] || target.agent;
  const head = target.alias.trim() && target.alias.trim() !== cliName ? target.alias.trim() : cliName;
  const modelPart = target.model ? formatDispatchModelLabel(target.model) || target.model : defaultModelWord;
  return `${head} · ${modelPart}`;
}
