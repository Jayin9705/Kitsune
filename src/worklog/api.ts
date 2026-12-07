/**
 * Backend HTTP client & native desktop helpers for Kitsune Work Log.
 *
 * CRITICAL CORS RULE:
 * All POST requests MUST omit custom headers (using default `text/plain;charset=UTF-8`)
 * and pass auth via `?token=...`, so `Origin: null` (`file://`) NEVER triggers an OPTIONS preflight.
 */

import type {
  WorklogActivityItem,
  WorklogAgentOption,
  WorklogConfig,
  WorklogDigestResult,
  WorklogDocument,
  WorklogEntry,
  WorklogMode,
  WorklogModelCatalog,
  WorklogSearchHit,
  WorklogSessionCandidate,
  WorklogSettingsBase,
  WorklogStatePayload,
  WorklogWorkspaceOverride,
  WorklogWorkspaceSummary,
  WorklogWorkspaceTree,
} from '../../shared/worklog-types';

interface ServerInfo {
  phase?: string;
  port?: number;
  url?: string;
  wsUrl?: string;
  token?: string;
}

interface JayBridge {
  getServerInfo?: () => Promise<ServerInfo | null> | ServerInfo | null;
  onServerStatus?: (cb: (info: ServerInfo) => void) => (() => void) | void;
  pickFolder?: (defaultPath?: string) => Promise<string | null>;
  files?: {
    reveal?: (filePath: string) => Promise<boolean>;
  };
}

function getJayBridge(): JayBridge | undefined {
  return (window as unknown as { jay?: JayBridge }).jay;
}

let cachedServer: { url: string; token: string } | null = null;
let statusSubscribed = false;

function acceptServerInfo(info: ServerInfo | null | undefined): { url: string; token: string } | null {
  if (!info || !info.url || !info.token) return null;
  const url = info.url.replace(/\/+$/, '');
  const token = info.token;
  cachedServer = { url, token };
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

export function resetServerCache(): void {
  cachedServer = null;
}

export async function resolveServerInfo(maxWaitMs = 8000): Promise<{ url: string; token: string }> {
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
      // Fallback for direct browser preview against local server
      const params = new URLSearchParams(window.location.search);
      const token = params.get('token') ?? '';
      return { url: window.location.origin, token };
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  throw new Error('Local backend server is not ready');
}

function buildEndpoint(
  server: { url: string; token: string },
  routePath: string,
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
  const cleanPath = routePath.startsWith('/') ? routePath : `/${routePath}`;
  return `${server.url}/api/worklog${cleanPath}?${qs.toString()}`;
}

async function parseResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      if (!res.ok) {
        throw new Error(text.slice(0, 240) || `HTTP ${res.status}`);
      }
      throw new Error('Invalid JSON response from worklog server');
    }
  }
  if (!res.ok) {
    const errObj = data as { error?: string; message?: string } | null;
    throw new Error(errObj?.error || errObj?.message || `HTTP ${res.status}`);
  }
  return data as T;
}

async function apiGet<T>(
  routePath: string,
  params?: Record<string, string | number | boolean | undefined | null>,
): Promise<T> {
  const server = await resolveServerInfo();
  const endpoint = buildEndpoint(server, routePath, params);
  try {
    const res = await fetch(endpoint, { method: 'GET' });
    if (res.status === 401) {
      resetServerCache();
    }
    return await parseResponse<T>(res);
  } catch (err) {
    // One retry after resetting cached server info in case backend restarted on a new port
    resetServerCache();
    const fresh = await resolveServerInfo(2500).catch(() => null);
    if (fresh && (fresh.url !== server.url || fresh.token !== server.token)) {
      const retryRes = await fetch(buildEndpoint(fresh, routePath, params), { method: 'GET' });
      return await parseResponse<T>(retryRes);
    }
    throw err;
  }
}

async function apiPost<T>(routePath: string, payload: unknown): Promise<T> {
  const server = await resolveServerInfo();
  const endpoint = buildEndpoint(server, routePath);
  // IMPORTANT: NO custom headers! Default text/plain avoids CORS OPTIONS preflight on file:// (Origin: null).
  const body = JSON.stringify(payload ?? {});
  try {
    const res = await fetch(endpoint, { method: 'POST', body });
    if (res.status === 401) {
      resetServerCache();
    }
    return await parseResponse<T>(res);
  } catch (err) {
    resetServerCache();
    const fresh = await resolveServerInfo(2500).catch(() => null);
    if (fresh && (fresh.url !== server.url || fresh.token !== server.token)) {
      const retryRes = await fetch(buildEndpoint(fresh, routePath), { method: 'POST', body });
      return await parseResponse<T>(retryRes);
    }
    throw err;
  }
}

export const worklogApi = {
  getState(workspace?: string): Promise<WorklogStatePayload> {
    return apiGet<WorklogStatePayload>('/state', { workspace });
  },

  getConfig(): Promise<{ defaultStorageRoot: string; config: WorklogConfig }> {
    return apiGet<{ defaultStorageRoot: string; config: WorklogConfig }>('/config');
  },

  saveConfig(payload: {
    defaults?: Partial<WorklogSettingsBase>;
    workspace?: WorklogWorkspaceOverride;
    removeWorkspace?: string;
  }): Promise<{ ok: true; config: WorklogConfig; state: WorklogStatePayload }> {
    return apiPost('/config', payload);
  },

  trackWorkspace(
    workspacePath: string,
    displayName?: string,
  ): Promise<{ ok: true; workspace: WorklogWorkspaceSummary; state: WorklogStatePayload }> {
    return apiPost('/workspace/track', { workspacePath, displayName });
  },

  getTree(workspace?: string): Promise<{ trees: WorklogWorkspaceTree[] }> {
    return apiGet('/tree', { workspace });
  },

  getDoc(workspace: string, date: string): Promise<WorklogDocument> {
    return apiGet('/doc', { workspace, date });
  },

  saveDoc(
    workspacePath: string,
    date: string,
    markdown: string,
  ): Promise<{ ok: true; doc: WorklogDocument }> {
    return apiPost('/doc/save', { workspacePath, date, markdown });
  },

  deleteDoc(workspacePath: string, date: string): Promise<{ ok: true }> {
    return apiPost('/doc/delete', { workspacePath, date });
  },

  addEntry(payload: {
    workspacePath: string;
    date?: string;
    module: string;
    title: string;
    bullets?: string[];
    files?: string[];
  }): Promise<{ ok: true; doc: WorklogDocument; entry: WorklogEntry }> {
    return apiPost('/entry/add', payload);
  },

  deleteEntry(
    workspacePath: string,
    date: string,
    entryId: string,
  ): Promise<{ ok: true; doc: WorklogDocument }> {
    return apiPost('/entry/delete', { workspacePath, date, entryId });
  },

  search(q: string, workspace?: string, module?: string): Promise<{ hits: WorklogSearchHit[] }> {
    return apiGet('/search', { q, workspace, module });
  },

  getAgents(): Promise<{ agents: WorklogAgentOption[] }> {
    return apiGet('/agents');
  },

  getModels(agent: string, refresh?: boolean): Promise<WorklogModelCatalog> {
    return apiGet('/models', { agent, refresh: refresh ? '1' : undefined });
  },

  getSessions(workspace: string, limit = 40): Promise<{ sessions: WorklogSessionCandidate[] }> {
    return apiGet('/sessions', { workspace, limit });
  },

  summarizeSession(payload: {
    workspacePath: string;
    sessionKey: string;
    force?: boolean;
    mode?: WorklogMode;
    date?: string;
  }): Promise<{
    ok: true;
    status: string;
    reason?: string;
    doc?: WorklogDocument;
    entry?: WorklogEntry;
    activity?: WorklogActivityItem;
  }> {
    return apiPost('/summarize', payload);
  },

  backfillSessions(payload: {
    workspacePath: string;
    sessionKeys?: string[];
    days?: number;
    force?: boolean;
  }): Promise<{
    ok: true;
    processed: number;
    logged: number;
    skipped: number;
    failed: number;
    items: WorklogActivityItem[];
  }> {
    return apiPost('/backfill', payload);
  },

  testModel(payload: {
    workspacePath?: string;
    agentId: string;
    modelId?: string;
    effort?: string;
  }): Promise<{
    ok: boolean;
    reply?: string;
    error?: string;
    durationMs?: number;
  }> {
    return apiPost('/test-model', payload);
  },

  generateDigest(payload: {
    workspacePath: string;
    fromDate: string;
    toDate: string;
    polish?: boolean;
    saveAsFile?: boolean;
  }): Promise<{
    ok: true;
    digest: WorklogDigestResult;
    savedPath?: string;
  }> {
    return apiPost('/digest', payload);
  },

  getActivity(
    workspace?: string,
    limit = 60,
  ): Promise<{ activeJobs: number; items: WorklogActivityItem[] }> {
    return apiGet('/activity', { workspace, limit });
  },
};

export async function pickNativeFolder(
  hostPickFolder?: (defaultPath?: string) => Promise<string | null>,
  defaultPath?: string,
): Promise<string | null> {
  if (hostPickFolder) {
    try {
      const picked = await hostPickFolder(defaultPath);
      if (picked) return picked;
    } catch {
      // Fallback to window.jay
    }
  }
  const jay = getJayBridge();
  if (jay?.pickFolder) {
    try {
      return await jay.pickFolder(defaultPath);
    } catch {
      return null;
    }
  }
  return null;
}

export async function revealPathInExplorer(filePath: string): Promise<boolean> {
  if (!filePath) return false;
  const jay = getJayBridge();
  if (jay?.files?.reveal) {
    try {
      return await jay.files.reveal(filePath);
    } catch {
      return false;
    }
  }
  return false;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
