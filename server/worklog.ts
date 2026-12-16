import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import fallbackAgentsCatalog from '../shared/agents.json';
import {
  DEFAULT_WORKLOG_MODULES,
  createDefaultWorklogConfig,
  type WorklogActivityItem,
  type WorklogActivityStatus,
  type WorklogAgentOption,
  type WorklogConfig,
  type WorklogDateNode,
  type WorklogDedupeMode,
  type WorklogDetailStyle,
  type WorklogDigestResult,
  type WorklogDocument,
  type WorklogEffectiveSettings,
  type WorklogEntry,
  type WorklogMode,
  type WorklogModelCatalog,
  type WorklogModelOption,
  type WorklogModuleRule,
  type WorklogMonthNode,
  type WorklogSearchHit,
  type WorklogSessionCandidate,
  type WorklogSettingsBase,
  type WorklogStatePayload,
  type WorklogStorageMode,
  type WorklogWorkspaceOverride,
  type WorklogWorkspaceSummary,
  type WorklogWorkspaceTree,
  type WorklogYearNode,
} from '../shared/worklog-types';
import {
  DEFAULT_TITLE_GEN_CONFIG,
  type TitleGenConfig,
  type TitleGenState,
} from '../shared/v122-types';
import {
  WORKLOG_READONLY_SYSTEM_PREFIX,
  analyzeSessionForWorklog,
  buildDigestMarkdown,
  buildDigestPolishPrompt,
  buildSummarizerPrompt,
  canonicalWorkspaceKey,
  computeWorkspaceSlug,
  deleteWorklogEntry,
  directExtractEntry,
  formatLocalDate,
  formatLocalTime,
  generateEntryId,
  isPathInside,
  isValidDateString,
  isWindowsStylePath,
  normalizeSavedMarkdown,
  normalizeWorkspacePath,
  parseDailyMarkdown,
  parseSummarizerResponse,
  splitDateParts,
  stripThinkTags,
  upsertWorklogEntry,
  workspaceDisplayName,
  type SessionTurnLike,
} from './worklog-markdown';
import { mountModelShare, type ModelShareService } from './model-share';
import {
  mountAgentDispatch,
  type AgentDispatchService,
  type BrainPermissionContext,
} from './agent-dispatch';
import {
  mountPluginPanels,
  type PluginPanelHonoAppLike,
  type PluginPanelsService,
} from './plugin-panels';

// ============================================================================
// Public Interfaces & Error Type
// ============================================================================

export class WorklogHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'WorklogHttpError';
    this.status = status;
  }
}

export interface WorklogHostLike {
  workdir?: string;
  workspaceRoot?: string;
  workspaceRows?: () => Array<{
    path: string;
    name?: string;
    exists?: boolean;
    archivedAt?: string | null;
    worktrees?: Array<{ path: string }>;
    linkedFolders?: string[];
  }>;
  workspaceWorkdirs?: (wsPath: string) => string[] | null;
  agentCards?: Array<{ id: string; label?: string; installed?: boolean; hidden?: boolean }>;
  agents?: Array<{ id: string; label?: string; installed?: boolean; hidden?: boolean }>;
  defaultAgent?: string;
  cliRows?: (
    refresh?: boolean,
  ) => Promise<Array<{ id: string; label?: string; installed?: boolean; path?: string; version?: string }>>;
  getCatalog?: (agent: string, arg?: unknown) => Promise<unknown>;
  refreshCatalog?: (agent: string) => Promise<unknown>;
  sessionRows?: (
    scope?: string,
    query?: string,
    workdir?: string,
    limit?: number,
    offset?: number,
  ) => Promise<unknown[]> | unknown[];
  workdirForSession?: (sessionKey: string) => Promise<string>;
  syncWorkdirForSession?: (sessionKey: string) => string;
  getHistoryWithNotes?: (sessionKey: string) => Promise<{ turns?: SessionTurnLike[] }>;
  getHistory?: (sessionKey: string) => Promise<SessionTurnLike[]>;
  snapshotFor?: (sessionKey: string) => { snapshot?: SessionTurnLike & { interactions?: Array<{ promptId: string }> } } | null | undefined;
  lastSettledByKey?: Map<string, SessionTurnLike>;
  oneShotSessions?: Set<string>;
  onTurnSettled?: (cb: (sessionKey: string, taskId: string | null, failure: unknown) => void) => (() => void) | void;
  onSession?: (cb: (sessionKey: string) => void) => (() => void) | void;
  prompt?: (
    req: Record<string, unknown>,
    opts?: { presetSessionId?: string },
  ) => Promise<{ sessionKey: string; taskId?: string; busy?: boolean; queued?: boolean }>;
  noteOrigin?: (sessionKey: string, taskId: string, origin: Record<string, unknown>) => void;
  interact?: (promptId: string, action: string) => void;
  stopSession?: (sessionKey: string) => void;
  deleteSession?: (sessionKey: string) => Promise<void>;
  accountPool?: (agent: string) => unknown[];
}

export interface WorklogAtomRunnerLike {
  call?: (req: {
    atom: string;
    args?: Record<string, unknown>;
    timeoutMs?: number;
  }) => Promise<{ ok?: boolean; frames?: Array<Record<string, unknown>>; error?: string }>;
}

export interface WorklogHonoAppLike {
  get: (path: string, handler: (c: WorklogRouteContext) => unknown) => unknown;
  post: (path: string, handler: (c: WorklogRouteContext) => unknown) => unknown;
  all?: (path: string, handler: (c: WorklogRouteContext) => unknown) => unknown;
}

export interface WorklogRouteContext {
  req: {
    query: (name: string) => string | undefined;
    text: () => Promise<string>;
    method?: string;
    url?: string;
    raw?: Request;
    header?: (name: string) => string | undefined;
    param?: (name?: string) => unknown;
    arrayBuffer?: () => Promise<ArrayBuffer>;
  };
  env?: {
    incoming?: {
      socket?: {
        remoteAddress?: string;
      };
    };
  };
  json: (data: unknown, status?: number) => unknown;
}

export interface WorklogServiceOptions {
  host?: WorklogHostLike | null;
  router?: unknown;
  homeDir: string;
  log?: (msg: string) => void;
  suppressTitle?: (sessionKey: string) => unknown;
  markSideQuestion?: (sessionKey: string) => void;
  unmarkSideQuestion?: (sessionKey: string) => void;
  atomRunner?: WorklogAtomRunnerLike | null;
  getPermissionContext?: (agent: string, sessionId: string | null) => BrainPermissionContext | null;
  debounceMs?: number;
  aiTimeoutMs?: number;
  agentsCacheTtlMs?: number;
}

export interface WorklogMountContext extends WorklogServiceOptions {
  app: WorklogHonoAppLike;
}

interface SessionStateRecord {
  sessionKey: string;
  workspacePath: string;
  status: 'logged' | 'skipped';
  lastTurnStamp: string;
  lastDate?: string;
  lastEntryId?: string;
  lastModule?: string;
  lastTitle?: string;
  lastReason?: string;
  updatedAt: string;
}

interface SessionStateStore {
  version: 1;
  sessions: Record<string, SessionStateRecord>;
}

const MAX_ACTIVITY_LINES = 500;
const DEFAULT_DEBOUNCE_MS = 2000;
const DEFAULT_AI_TIMEOUT_MS = 90_000;
const DEFAULT_AGENTS_CACHE_TTL_MS = 5000;
const ATOM_CATALOG_LAZY_TIMEOUT_MS = 5000;
const ATOM_CATALOG_REFRESH_TIMEOUT_MS = 12_000;
const LAZY_CATALOG_AGENTS = new Set([
  'antigravity',
  'grok',
  'opencode',
  'codebuddy',
  'pi',
  'qwen',
  'codex',
  'vibe',
]);
const VALID_MODES = new Set<WorklogMode>(['auto_ai', 'direct_extract', 'manual']);
const VALID_STYLES = new Set<WorklogDetailStyle>(['concise', 'standard']);
const VALID_DEDUPE = new Set<WorklogDedupeMode>(['update', 'append']);
const VALID_STORAGE = new Set<WorklogStorageMode>(['central', 'workspace']);

// ============================================================================
// Validation & Atomic File Helpers
// ============================================================================

function validateWorkspacePathInput(raw: unknown, fieldName = 'workspacePath'): string {
  if (typeof raw !== 'string') {
    throw new WorklogHttpError(400, `${fieldName} must be a non-empty string`);
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new WorklogHttpError(400, `${fieldName} is required`);
  }
  if (trimmed.includes('\0')) {
    throw new WorklogHttpError(400, `${fieldName} contains invalid null byte`);
  }
  if (trimmed.split(/[\\/]/).some((seg) => seg === '..')) {
    throw new WorklogHttpError(400, `${fieldName} must not contain path traversal segments`);
  }
  if (!isWindowsStylePath(trimmed) && !trimmed.startsWith('/')) {
    throw new WorklogHttpError(400, `${fieldName} must be an absolute path`);
  }
  return normalizeWorkspacePath(trimmed);
}

function validateDateInput(raw: unknown, fieldName = 'date'): string {
  if (typeof raw !== 'string') {
    throw new WorklogHttpError(400, `${fieldName} must be a YYYY-MM-DD string`);
  }
  const trimmed = raw.trim();
  if (!isValidDateString(trimmed)) {
    throw new WorklogHttpError(400, `Invalid ${fieldName}: expected YYYY-MM-DD`);
  }
  return trimmed;
}

function atomicWriteFileSync(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    try {
      fs.renameSync(tmpPath, targetPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') {
        fs.copyFileSync(tmpPath, targetPath);
        fs.rmSync(tmpPath, { force: true });
      } else {
        throw err;
      }
    }
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function safeReadJson<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function sanitizeModules(raw: unknown, fallback: WorklogModuleRule[]): WorklogModuleRule[] {
  if (!Array.isArray(raw)) return fallback.map((m) => ({ ...m, keywords: [...m.keywords] }));
  const out: WorklogModuleRule[] = [];
  const seenNames = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name.replace(/\r?\n/g, ' ').trim().slice(0, 40) : '';
    if (!name || seenNames.has(name)) continue;
    seenNames.add(name);
    const id =
      typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim().slice(0, 40)
        : `mod-${i + 1}-${crypto.createHash('sha1').update(name).digest('hex').slice(0, 6)}`;
    const description =
      typeof rec.description === 'string' ? rec.description.replace(/\r?\n/g, ' ').trim().slice(0, 160) : undefined;
    const keywords = Array.isArray(rec.keywords)
      ? Array.from(new Set(rec.keywords.map((k) => String(k ?? '').trim()).filter(Boolean))).slice(0, 40)
      : [];
    const color = typeof rec.color === 'string' && rec.color.trim() ? rec.color.trim().slice(0, 24) : undefined;
    out.push({ id, name, ...(description ? { description } : {}), keywords, ...(color ? { color } : {}) });
  }
  return out.length > 0 ? out : fallback.map((m) => ({ ...m, keywords: [...m.keywords] }));
}

function sanitizeSettingsPatch(
  raw: Record<string, unknown>,
  base: WorklogSettingsBase,
): WorklogSettingsBase {
  const next: WorklogSettingsBase = {
    ...base,
    ignoreKeywords: [...base.ignoreKeywords],
    modules: base.modules.map((m) => ({ ...m, keywords: [...m.keywords] })),
  };

  if (typeof raw.autoEnabled === 'boolean') next.autoEnabled = raw.autoEnabled;
  if (typeof raw.mode === 'string' && VALID_MODES.has(raw.mode as WorklogMode)) {
    next.mode = raw.mode as WorklogMode;
  }
  if (typeof raw.agentId === 'string') next.agentId = raw.agentId.trim().slice(0, 64);
  if (typeof raw.modelId === 'string') next.modelId = raw.modelId.trim().slice(0, 160);
  if (typeof raw.effort === 'string') next.effort = raw.effort.trim().slice(0, 40);
  if (typeof raw.filterNoise === 'boolean') next.filterNoise = raw.filterNoise;
  if (typeof raw.preferFinalResult === 'boolean') next.preferFinalResult = raw.preferFinalResult;
  if (typeof raw.fallbackToDirectExtract === 'boolean') {
    next.fallbackToDirectExtract = raw.fallbackToDirectExtract;
  }
  if (typeof raw.detailStyle === 'string' && VALID_STYLES.has(raw.detailStyle as WorklogDetailStyle)) {
    next.detailStyle = raw.detailStyle as WorklogDetailStyle;
  }
  if (typeof raw.dedupeMode === 'string' && VALID_DEDUPE.has(raw.dedupeMode as WorklogDedupeMode)) {
    next.dedupeMode = raw.dedupeMode as WorklogDedupeMode;
  }
  if (Array.isArray(raw.ignoreKeywords)) {
    next.ignoreKeywords = Array.from(
      new Set(raw.ignoreKeywords.map((k) => String(k ?? '').trim()).filter(Boolean)),
    ).slice(0, 60);
  }
  if (typeof raw.customPrompt === 'string') {
    next.customPrompt = raw.customPrompt.slice(0, 2000);
  }
  if (typeof raw.storageMode === 'string' && VALID_STORAGE.has(raw.storageMode as WorklogStorageMode)) {
    next.storageMode = raw.storageMode as WorklogStorageMode;
  }
  if (typeof raw.storageRoot === 'string') {
    const trimmed = raw.storageRoot.trim();
    if (!trimmed) {
      next.storageRoot = '';
    } else {
      next.storageRoot = validateWorkspacePathInput(trimmed, 'storageRoot');
    }
  }
  if (raw.modules !== undefined) {
    next.modules = sanitizeModules(raw.modules, base.modules);
  }
  return next;
}

function sanitizeOverridePatch(
  raw: Record<string, unknown>,
  existing: WorklogWorkspaceOverride | undefined,
  normalizedPath: string,
): WorklogWorkspaceOverride {
  const out: WorklogWorkspaceOverride = {
    workspacePath: normalizedPath,
    useCustomSettings:
      typeof raw.useCustomSettings === 'boolean'
        ? raw.useCustomSettings
        : existing?.useCustomSettings ?? false,
    addedAt: existing?.addedAt || new Date().toISOString(),
  };

  const displayName =
    typeof raw.displayName === 'string'
      ? raw.displayName.replace(/\r?\n/g, ' ').trim().slice(0, 80)
      : existing?.displayName;
  if (displayName) out.displayName = displayName;

  // Preserve existing optional fields unless overridden
  const copyBool = (k: 'autoEnabled' | 'filterNoise' | 'preferFinalResult' | 'fallbackToDirectExtract') => {
    if (typeof raw[k] === 'boolean') out[k] = raw[k] as boolean;
    else if (raw[k] !== null && existing?.[k] !== undefined) out[k] = existing[k];
  };
  copyBool('autoEnabled');
  copyBool('filterNoise');
  copyBool('preferFinalResult');
  copyBool('fallbackToDirectExtract');

  if (typeof raw.mode === 'string' && VALID_MODES.has(raw.mode as WorklogMode)) {
    out.mode = raw.mode as WorklogMode;
  } else if (raw.mode !== null && existing?.mode !== undefined) {
    out.mode = existing.mode;
  }

  if (typeof raw.agentId === 'string') out.agentId = raw.agentId.trim().slice(0, 64);
  else if (raw.agentId !== null && existing?.agentId !== undefined) out.agentId = existing.agentId;

  if (typeof raw.modelId === 'string') out.modelId = raw.modelId.trim().slice(0, 160);
  else if (raw.modelId !== null && existing?.modelId !== undefined) out.modelId = existing.modelId;

  if (typeof raw.effort === 'string') out.effort = raw.effort.trim().slice(0, 40);
  else if (raw.effort !== null && existing?.effort !== undefined) out.effort = existing.effort;

  if (typeof raw.detailStyle === 'string' && VALID_STYLES.has(raw.detailStyle as WorklogDetailStyle)) {
    out.detailStyle = raw.detailStyle as WorklogDetailStyle;
  } else if (raw.detailStyle !== null && existing?.detailStyle !== undefined) {
    out.detailStyle = existing.detailStyle;
  }

  if (typeof raw.dedupeMode === 'string' && VALID_DEDUPE.has(raw.dedupeMode as WorklogDedupeMode)) {
    out.dedupeMode = raw.dedupeMode as WorklogDedupeMode;
  } else if (raw.dedupeMode !== null && existing?.dedupeMode !== undefined) {
    out.dedupeMode = existing.dedupeMode;
  }

  if (Array.isArray(raw.ignoreKeywords)) {
    out.ignoreKeywords = Array.from(
      new Set(raw.ignoreKeywords.map((k) => String(k ?? '').trim()).filter(Boolean)),
    ).slice(0, 60);
  } else if (raw.ignoreKeywords !== null && existing?.ignoreKeywords !== undefined) {
    out.ignoreKeywords = [...existing.ignoreKeywords];
  }

  if (typeof raw.customPrompt === 'string') out.customPrompt = raw.customPrompt.slice(0, 2000);
  else if (raw.customPrompt !== null && existing?.customPrompt !== undefined) {
    out.customPrompt = existing.customPrompt;
  }

  if (typeof raw.storageMode === 'string' && VALID_STORAGE.has(raw.storageMode as WorklogStorageMode)) {
    out.storageMode = raw.storageMode as WorklogStorageMode;
  } else if (raw.storageMode !== null && existing?.storageMode !== undefined) {
    out.storageMode = existing.storageMode;
  }

  if (typeof raw.storageRoot === 'string') {
    const trimmed = raw.storageRoot.trim();
    out.storageRoot = trimmed ? validateWorkspacePathInput(trimmed, 'storageRoot') : '';
  } else if (raw.storageRoot !== null && existing?.storageRoot !== undefined) {
    out.storageRoot = existing.storageRoot;
  }

  if (raw.modules !== undefined) {
    out.modules = sanitizeModules(raw.modules, existing?.modules || DEFAULT_WORKLOG_MODULES);
  } else if (existing?.modules !== undefined) {
    out.modules = existing.modules.map((m) => ({ ...m, keywords: [...m.keywords] }));
  }

  return out;
}

function normalizeEffortList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      if (!out.includes(item.trim())) out.push(item.trim());
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      if (rec.unavailable) continue;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      if (id && !out.includes(id)) out.push(id);
    }
  }
  return out;
}

function normalizeCatalogPayload(agentId: string, raw: unknown): WorklogModelCatalog {
  const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawEffortByModel = (
    rec.effortByModel && typeof rec.effortByModel === 'object' ? rec.effortByModel : {}
  ) as Record<string, unknown>;

  const effortByModel: Record<string, string[]> = {};
  for (const [mId, list] of Object.entries(rawEffortByModel)) {
    const levels = normalizeEffortList(list);
    if (levels.length > 0) effortByModel[mId] = levels;
  }

  const rawModels = Array.isArray(rec.models) ? rec.models : [];
  const models: WorklogModelOption[] = [];
  const seen = new Set<string>();
  for (const item of rawModels) {
    let id = '';
    let label = '';
    if (typeof item === 'string') {
      id = item.trim();
      label = id;
    } else if (item && typeof item === 'object') {
      const m = item as Record<string, unknown>;
      id = typeof m.id === 'string' ? m.id.trim() : '';
      label =
        (typeof m.label === 'string' && m.label.trim()) ||
        (typeof m.name === 'string' && m.name.trim()) ||
        id;
    }
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const efforts = effortByModel[id];
    models.push({ id, label, ...(efforts?.length ? { efforts } : {}) });
  }

  const defaultModel =
    (typeof rec.defaultModel === 'string' && rec.defaultModel.trim()) ||
    models[0]?.id ||
    '';

  let effort = '';
  if (typeof rec.defaultEffort === 'string' && rec.defaultEffort.trim()) {
    effort = rec.defaultEffort.trim();
  } else if (typeof rec.effort === 'string' && rec.effort.trim()) {
    effort = rec.effort.trim();
  } else if (Array.isArray(rec.effort)) {
    const defObj = rec.effort.find(
      (e) => e && typeof e === 'object' && (e as Record<string, unknown>).default && !(e as Record<string, unknown>).unavailable,
    ) as Record<string, unknown> | undefined;
    if (defObj && typeof defObj.id === 'string') effort = defObj.id.trim();
  }

  return {
    agentId,
    models,
    defaultModel,
    effort,
    effortByModel,
    refreshedAt: new Date().toISOString(),
  };
}

function parseSessionKeyParts(sessionKey: string): { agent: string; sessionId: string } {
  const idx = sessionKey.indexOf(':');
  if (idx <= 0) return { agent: '', sessionId: sessionKey };
  return { agent: sessionKey.slice(0, idx), sessionId: sessionKey.slice(idx + 1) };
}

// ============================================================================
// Worklog Service Implementation
// ============================================================================

export function createWorklogService(options: WorklogServiceOptions) {
  const host = options.host ?? null;
  const homeDir = path.resolve(options.homeDir);
  const worklogDir = path.join(homeDir, 'worklog');
  const configFile = path.join(worklogDir, 'config.json');
  const titleGenConfigFile = path.join(homeDir, 'title-gen.json');
  const sessionStateFile = path.join(worklogDir, 'session-state.json');
  const activityFile = path.join(worklogDir, 'activity.jsonl');
  const defaultStorageRoot = path.join(worklogDir, 'logs');
  const runnerDir = path.join(worklogDir, '_runner');
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const aiTimeoutMs = options.aiTimeoutMs ?? DEFAULT_AI_TIMEOUT_MS;
  const agentsCacheTtlMs = options.agentsCacheTtlMs ?? DEFAULT_AGENTS_CACHE_TTL_MS;
  const log = (msg: string) => {
    try {
      options.log?.(`[worklog] ${msg}`);
    } catch {
      // ignore log errors
    }
  };

  let disposed = false;
  let activeJobs = 0;
  let agentsCache: { value: WorklogAgentOption[]; expiresAt: number } | null = null;
  let agentsInflight: Promise<WorklogAgentOption[]> | null = null;
  const activeWorklogKeys = new Set<string>();
  const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const lockChains = new Map<string, Promise<unknown>>();

  function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = lockChains.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tracked = run.then(
      () => {
        if (lockChains.get(key) === tracked) lockChains.delete(key);
      },
      () => {
        if (lockChains.get(key) === tracked) lockChains.delete(key);
      },
    );
    lockChains.set(key, tracked);
    return run;
  }

  // ---- Config & Session State Persistence ----

  function loadConfig(): WorklogConfig {
    const base = createDefaultWorklogConfig();
    const stored = safeReadJson<Record<string, unknown>>(configFile);
    if (!stored || typeof stored !== 'object') return base;

    const defaults =
      stored.defaults && typeof stored.defaults === 'object'
        ? sanitizeSettingsPatch(stored.defaults as Record<string, unknown>, base.defaults)
        : base.defaults;

    const workspaces: Record<string, WorklogWorkspaceOverride> = {};
    if (stored.workspaces && typeof stored.workspaces === 'object') {
      for (const [rawKey, rawVal] of Object.entries(stored.workspaces as Record<string, unknown>)) {
        if (!rawVal || typeof rawVal !== 'object') continue;
        const rec = rawVal as Record<string, unknown>;
        const rawWsPath = typeof rec.workspacePath === 'string' && rec.workspacePath.trim() ? rec.workspacePath : rawKey;
        try {
          const normPath = validateWorkspacePathInput(rawWsPath);
          workspaces[normPath] = sanitizeOverridePatch(rec, undefined, normPath);
        } catch {
          // ignore malformed stored path
        }
      }
    }

    return { version: 1, defaults, workspaces };
  }

  function saveConfig(cfg: WorklogConfig): void {
    atomicWriteFileSync(configFile, JSON.stringify(cfg, null, 2) + '\n');
  }

  function loadSessionState(): SessionStateStore {
    const stored = safeReadJson<SessionStateStore>(sessionStateFile);
    if (stored && stored.version === 1 && stored.sessions && typeof stored.sessions === 'object') {
      return stored;
    }
    return { version: 1, sessions: {} };
  }

  function saveSessionState(store: SessionStateStore): void {
    atomicWriteFileSync(sessionStateFile, JSON.stringify(store, null, 2) + '\n');
  }

  function appendActivity(item: WorklogActivityItem): void {
    try {
      fs.mkdirSync(worklogDir, { recursive: true });
      const line = JSON.stringify(item) + '\n';
      fs.appendFileSync(activityFile, line, 'utf8');

      // Trim if log grows large
      const stat = fs.statSync(activityFile);
      if (stat.size > 512 * 1024) {
        const lines = fs
          .readFileSync(activityFile, 'utf8')
          .split(/\r?\n/)
          .filter(Boolean);
        if (lines.length > MAX_ACTIVITY_LINES) {
          atomicWriteFileSync(activityFile, lines.slice(-MAX_ACTIVITY_LINES).join('\n') + '\n');
        }
      }
    } catch (err) {
      log(`activity write error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function readActivity(workspaceFilter?: string, limit = 50): WorklogActivityItem[] {
    if (!fs.existsSync(activityFile)) return [];
    const filterKey = workspaceFilter ? canonicalWorkspaceKey(workspaceFilter) : '';
    const capped = Math.max(1, Math.min(200, Number(limit) || 50));
    try {
      const lines = fs.readFileSync(activityFile, 'utf8').split(/\r?\n/).filter(Boolean);
      const out: WorklogActivityItem[] = [];
      for (let i = lines.length - 1; i >= 0 && out.length < capped; i -= 1) {
        try {
          const item = JSON.parse(lines[i]) as WorklogActivityItem;
          if (filterKey && canonicalWorkspaceKey(item.workspacePath || '') !== filterKey) {
            continue;
          }
          out.push(item);
        } catch {
          // skip corrupt line
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  // ---- Workspace Discovery & Effective Settings ----

  function getKitsuneWorkspaceRows(): Array<{
    path: string;
    name?: string;
    exists?: boolean;
    archivedAt?: string | null;
    worktrees?: Array<{ path: string }>;
    linkedFolders?: string[];
  }> {
    try {
      if (typeof host?.workspaceRows === 'function') {
        const rows = host.workspaceRows();
        if (Array.isArray(rows) && rows.length > 0) return rows;
      }
    } catch {
      // fallback below
    }

    // Fallback to <homeDir>/setting.json
    const setting = safeReadJson<{ workspaces?: Array<{ path?: string; name?: string; archivedAt?: string | null; linkedFolders?: string[] }> }>(
      path.join(homeDir, 'setting.json'),
    );
    if (Array.isArray(setting?.workspaces)) {
      return setting.workspaces
        .filter((w): w is { path: string; name?: string; archivedAt?: string | null; linkedFolders?: string[] } =>
          typeof w?.path === 'string' && w.path.trim().length > 0,
        )
        .map((w) => ({
          path: w.path,
          name: w.name,
          archivedAt: w.archivedAt,
          linkedFolders: w.linkedFolders,
        }));
    }
    return [];
  }

  function findOverrideEntry(
    cfg: WorklogConfig,
    workspacePath: string,
  ): { key: string; override: WorklogWorkspaceOverride } | null {
    const targetKey = canonicalWorkspaceKey(workspacePath);
    for (const [k, v] of Object.entries(cfg.workspaces)) {
      if (canonicalWorkspaceKey(v.workspacePath || k) === targetKey) {
        return { key: k, override: v };
      }
    }
    return null;
  }

  function resolveLogsDir(workspacePath: string, settings: WorklogSettingsBase): string {
    if (settings.storageMode === 'workspace') {
      return path.join(workspacePath, '.worklog');
    }
    const root = settings.storageRoot?.trim()
      ? normalizeWorkspacePath(settings.storageRoot.trim())
      : defaultStorageRoot;
    return path.join(root, computeWorkspaceSlug(workspacePath));
  }

  function resolveDailyFilePath(logsDir: string, date: string): string {
    const validDate = validateDateInput(date);
    const { year, month } = splitDateParts(validDate);
    const resolvedRoot = path.resolve(logsDir);
    const target = path.resolve(resolvedRoot, year, month, `${validDate}.md`);
    if (!isPathInside(resolvedRoot, target)) {
      throw new WorklogHttpError(400, 'Resolved daily file path escapes logs directory');
    }
    return target;
  }

  function resolveEffectiveSettings(
    workspacePath: string,
    cfg: WorklogConfig = loadConfig(),
  ): WorklogEffectiveSettings {
    const normPath = normalizeWorkspacePath(workspacePath);
    const targetKey = canonicalWorkspaceKey(normPath);
    const overrideFound = findOverrideEntry(cfg, normPath);
    const override = overrideFound?.override;
    const kitsuneRow = getKitsuneWorkspaceRows().find((r) => canonicalWorkspaceKey(r.path) === targetKey);

    const useCustom = Boolean(override?.useCustomSettings);
    const base = cfg.defaults;
    const merged: WorklogSettingsBase = useCustom && override
      ? {
          autoEnabled: override.autoEnabled ?? base.autoEnabled,
          mode: override.mode ?? base.mode,
          agentId: override.agentId ?? base.agentId,
          modelId: override.modelId ?? base.modelId,
          effort: override.effort ?? base.effort,
          filterNoise: override.filterNoise ?? base.filterNoise,
          preferFinalResult: override.preferFinalResult ?? base.preferFinalResult,
          fallbackToDirectExtract: override.fallbackToDirectExtract ?? base.fallbackToDirectExtract,
          detailStyle: override.detailStyle ?? base.detailStyle,
          dedupeMode: override.dedupeMode ?? base.dedupeMode,
          ignoreKeywords: override.ignoreKeywords ? [...override.ignoreKeywords] : [...base.ignoreKeywords],
          customPrompt: override.customPrompt ?? base.customPrompt,
          storageMode: override.storageMode ?? base.storageMode,
          storageRoot: override.storageRoot ?? base.storageRoot,
          modules: (override.modules ?? base.modules).map((m) => ({ ...m, keywords: [...m.keywords] })),
        }
      : {
          ...base,
          ignoreKeywords: [...base.ignoreKeywords],
          modules: base.modules.map((m) => ({ ...m, keywords: [...m.keywords] })),
        };

    const displayName =
      override?.displayName?.trim() ||
      kitsuneRow?.name?.trim() ||
      workspaceDisplayName(normPath);

    return {
      ...merged,
      workspacePath: normPath,
      displayName,
      useCustomSettings: useCustom,
      resolvedLogsDir: resolveLogsDir(normPath, merged),
    };
  }

  // ---- Tree Scanning & Document Loading ----

  function buildWorkspaceTree(settings: WorklogEffectiveSettings): WorklogWorkspaceTree {
    const logsDir = settings.resolvedLogsDir;
    const years: WorklogYearNode[] = [];
    let totalDays = 0;
    let totalEntries = 0;

    if (fs.existsSync(logsDir)) {
      let yearEntries: fs.Dirent[] = [];
      try {
        yearEntries = fs.readdirSync(logsDir, { withFileTypes: true });
      } catch {
        yearEntries = [];
      }

      const yearDirs = yearEntries
        .filter((d) => d.isDirectory() && /^\d{4}$/.test(d.name))
        .sort((a, b) => b.name.localeCompare(a.name));

      for (const yDir of yearDirs) {
        const yearPath = path.join(logsDir, yDir.name);
        let monthEntries: fs.Dirent[] = [];
        try {
          monthEntries = fs.readdirSync(yearPath, { withFileTypes: true });
        } catch {
          monthEntries = [];
        }

        const monthDirs = monthEntries
          .filter((d) => d.isDirectory() && /^\d{4}-\d{2}$/.test(d.name))
          .sort((a, b) => b.name.localeCompare(a.name));

        const months: WorklogMonthNode[] = [];
        let yearEntryCount = 0;

        for (const mDir of monthDirs) {
          const monthPath = path.join(yearPath, mDir.name);
          let dayEntries: fs.Dirent[] = [];
          try {
            dayEntries = fs.readdirSync(monthPath, { withFileTypes: true });
          } catch {
            dayEntries = [];
          }

          const dayFiles = dayEntries
            .filter((d) => d.isFile() && /^\d{4}-\d{2}-\d{2}\.md$/.test(d.name))
            .sort((a, b) => b.name.localeCompare(a.name));

          const days: WorklogDateNode[] = [];
          let monthEntryCount = 0;

          for (const dFile of dayFiles) {
            const date = dFile.name.slice(0, 10);
            if (!isValidDateString(date)) continue;
            const filePath = path.join(monthPath, dFile.name);
            try {
              const raw = fs.readFileSync(filePath, 'utf8');
              const parsed = parseDailyMarkdown(raw);
              const stat = fs.statSync(filePath);
              const entryCount = parsed.entries.length;
              const preview =
                parsed.entries[0]?.title ||
                parsed.bodyMarkdown
                  .split('\n')
                  .map((l) => l.trim())
                  .find((l) => l && !l.startsWith('#')) ||
                '';

              days.push({
                date,
                filePath,
                modules: parsed.modules,
                entryCount,
                updatedAt: parsed.frontmatter.updatedAt || stat.mtime.toISOString(),
                preview: preview.slice(0, 80),
              });
              monthEntryCount += entryCount;
              totalDays += 1;
              totalEntries += entryCount;
            } catch {
              // skip unreadable file
            }
          }

          if (days.length > 0) {
            months.push({
              month: mDir.name,
              year: yDir.name,
              entryCount: monthEntryCount,
              days,
            });
            yearEntryCount += monthEntryCount;
          }
        }

        if (months.length > 0) {
          years.push({
            year: yDir.name,
            entryCount: yearEntryCount,
            months,
          });
        }
      }
    }

    return {
      workspacePath: settings.workspacePath,
      workspaceKey: canonicalWorkspaceKey(settings.workspacePath),
      displayName: settings.displayName,
      resolvedLogsDir: logsDir,
      totalDays,
      totalEntries,
      years,
    };
  }

  function listWorkspacesAndTrees(
    cfg: WorklogConfig = loadConfig(),
    workspaceFilter?: string,
  ): { workspaces: WorklogWorkspaceSummary[]; trees: WorklogWorkspaceTree[] } {
    const kitsuneRows = getKitsuneWorkspaceRows();
    const byKey = new Map<
      string,
      { workspacePath: string; fromKitsune: boolean; tracked: boolean; kitsuneExists?: boolean }
    >();

    for (const row of kitsuneRows) {
      if (!row?.path) continue;
      if (row.archivedAt) continue;
      const norm = normalizeWorkspacePath(row.path);
      const key = canonicalWorkspaceKey(norm);
      if (!key) continue;
      byKey.set(key, {
        workspacePath: norm,
        fromKitsune: true,
        tracked: false,
        kitsuneExists: row.exists,
      });
    }

    for (const [rawKey, ov] of Object.entries(cfg.workspaces)) {
      const norm = normalizeWorkspacePath(ov.workspacePath || rawKey);
      const key = canonicalWorkspaceKey(norm);
      if (!key) continue;
      const existing = byKey.get(key);
      if (existing) {
        existing.tracked = true;
      } else {
        byKey.set(key, {
          workspacePath: norm,
          fromKitsune: false,
          tracked: true,
        });
      }
    }

    // If caller filtered for an untracked existing workspace path, include it in trees too
    const filterNorm = workspaceFilter?.trim() ? normalizeWorkspacePath(workspaceFilter.trim()) : '';
    const filterKey = filterNorm ? canonicalWorkspaceKey(filterNorm) : '';
    if (filterKey && !byKey.has(filterKey)) {
      byKey.set(filterKey, {
        workspacePath: filterNorm,
        fromKitsune: false,
        tracked: false,
      });
    }

    const workspaces: WorklogWorkspaceSummary[] = [];
    const trees: WorklogWorkspaceTree[] = [];

    for (const [key, item] of byKey.entries()) {
      const eff = resolveEffectiveSettings(item.workspacePath, cfg);
      const tree = buildWorkspaceTree(eff);
      const latestDate = tree.years[0]?.months[0]?.days[0]?.date ?? null;
      const exists =
        item.kitsuneExists !== undefined ? item.kitsuneExists : fs.existsSync(item.workspacePath);

      workspaces.push({
        workspacePath: eff.workspacePath,
        workspaceKey: key,
        displayName: eff.displayName,
        fromKitsune: item.fromKitsune,
        tracked: item.tracked,
        exists,
        autoEnabled: eff.autoEnabled,
        mode: eff.mode,
        agentId: eff.agentId,
        modelId: eff.modelId,
        useCustomSettings: eff.useCustomSettings,
        totalDays: tree.totalDays,
        totalEntries: tree.totalEntries,
        latestDate,
        resolvedLogsDir: eff.resolvedLogsDir,
      });

      if (!filterKey || filterKey === key) {
        trees.push(tree);
      }
    }

    workspaces.sort((a, b) => {
      if (a.latestDate && b.latestDate && a.latestDate !== b.latestDate) {
        return b.latestDate.localeCompare(a.latestDate);
      }
      if (a.latestDate && !b.latestDate) return -1;
      if (!a.latestDate && b.latestDate) return 1;
      return a.displayName.localeCompare(b.displayName);
    });

    return { workspaces, trees };
  }

  function readDailyDoc(workspacePath: string, date: string, cfg: WorklogConfig = loadConfig()): WorklogDocument {
    const normWs = validateWorkspacePathInput(workspacePath);
    const validDate = validateDateInput(date);
    const eff = resolveEffectiveSettings(normWs, cfg);
    const filePath = resolveDailyFilePath(eff.resolvedLogsDir, validDate);

    if (!fs.existsSync(filePath)) {
      return {
        workspacePath: eff.workspacePath,
        workspaceKey: canonicalWorkspaceKey(eff.workspacePath),
        displayName: eff.displayName,
        date: validDate,
        filePath,
        exists: false,
        updatedAt: '',
        modules: [],
        entries: [],
        markdown: '',
        bodyMarkdown: '',
      };
    }

    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = parseDailyMarkdown(raw);
    const stat = fs.statSync(filePath);

    return {
      workspacePath: eff.workspacePath,
      workspaceKey: canonicalWorkspaceKey(eff.workspacePath),
      displayName: eff.displayName,
      date: validDate,
      filePath,
      exists: true,
      updatedAt: parsed.frontmatter.updatedAt || stat.mtime.toISOString(),
      modules: parsed.modules,
      entries: parsed.entries,
      markdown: raw,
      bodyMarkdown: parsed.bodyMarkdown,
    };
  }

  function pruneEmptyParentDirs(filePath: string, stopRoot: string): void {
    const resolvedStop = path.resolve(stopRoot);
    let curr = path.dirname(path.resolve(filePath));
    while (curr !== resolvedStop && isPathInside(resolvedStop, curr)) {
      try {
        const items = fs.readdirSync(curr);
        if (items.length === 0) {
          fs.rmdirSync(curr);
          curr = path.dirname(curr);
        } else {
          break;
        }
      } catch {
        break;
      }
    }
  }

  function resolveWorkspaceForWorkdir(workdir: string, cfg: WorklogConfig = loadConfig()): string | null {
    const trimmed = String(workdir ?? '').trim();
    if (!trimmed) return null;
    const normDir = normalizeWorkspacePath(trimmed);
    if (!normDir) return null;

    // Never match internal runner dir or homeDir itself
    if (isPathInside(runnerDir, normDir) || isPathInside(worklogDir, normDir)) {
      return null;
    }

    const kitsuneRows = getKitsuneWorkspaceRows();

    // 1. Check host.workspaceWorkdirs (covers git worktrees & linked folders)
    for (const row of kitsuneRows) {
      if (!row?.path) continue;
      const wsPath = normalizeWorkspacePath(row.path);
      let candidateDirs: string[] = [wsPath];
      try {
        const extra = host?.workspaceWorkdirs?.(wsPath);
        if (Array.isArray(extra) && extra.length > 0) {
          candidateDirs = extra.map((d) => normalizeWorkspacePath(d)).filter(Boolean);
        }
      } catch {
        // ignore
      }
      if (Array.isArray(row.linkedFolders)) {
        for (const lf of row.linkedFolders) {
          if (lf) candidateDirs.push(normalizeWorkspacePath(lf));
        }
      }
      if (candidateDirs.some((d) => isPathInside(d, normDir))) {
        return wsPath;
      }
    }

    // 2. Longest-prefix match against all Kitsune + tracked workspaces
    const candidates = new Set<string>();
    for (const row of kitsuneRows) {
      if (row?.path) candidates.add(normalizeWorkspacePath(row.path));
    }
    for (const [k, v] of Object.entries(cfg.workspaces)) {
      candidates.add(normalizeWorkspacePath(v.workspacePath || k));
    }

    let bestMatch: string | null = null;
    let bestLen = -1;
    for (const ws of candidates) {
      if (isPathInside(ws, normDir)) {
        const keyLen = canonicalWorkspaceKey(ws).length;
        if (keyLen > bestLen) {
          bestLen = keyLen;
          bestMatch = ws;
        }
      }
    }
    if (bestMatch) return bestMatch;

    // 3. Fallback: use the workdir itself if not inside homeDir
    if (!isPathInside(homeDir, normDir)) {
      return normDir;
    }
    return null;
  }

  // ---- Agents, Models & Sessions ----

  async function fetchAgentsFresh(): Promise<WorklogAgentOption[]> {
    const byId = new Map<string, WorklogAgentOption>();

    const cards = host?.agentCards ?? host?.agents;
    if (Array.isArray(cards)) {
      for (const c of cards) {
        if (!c?.id) continue;
        byId.set(c.id, {
          id: c.id,
          label: c.label || c.id,
          installed: Boolean(c.installed),
          ...(c.hidden || c.id === 'gui' ? { hidden: true } : {}),
        });
      }
    }

    if (typeof host?.cliRows === 'function') {
      try {
        const rows = await host.cliRows(false);
        if (Array.isArray(rows)) {
          for (const r of rows) {
            if (!r?.id) continue;
            const prev = byId.get(r.id);
            byId.set(r.id, {
              id: r.id,
              label: r.label || prev?.label || r.id,
              installed: r.installed !== undefined ? Boolean(r.installed) : Boolean(prev?.installed),
              ...(prev?.hidden || r.id === 'gui' ? { hidden: true } : {}),
              ...(r.path ? { path: r.path } : {}),
              ...(r.version ? { version: r.version } : {}),
            });
          }
        }
      } catch (err) {
        log(`cliRows failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (byId.size === 0) {
      const staticAgents = Array.isArray((fallbackAgentsCatalog as { agents?: unknown[] })?.agents)
        ? ((fallbackAgentsCatalog as { agents: Array<{ id: string; label?: string }> }).agents)
        : [];
      for (const a of staticAgents) {
        if (!a?.id) continue;
        byId.set(a.id, {
          id: a.id,
          label: a.label || a.id,
          installed: false,
          ...(a.id === 'gui' ? { hidden: true } : {}),
        });
      }
    }

    const list = [...byId.values()];
    list.sort((a, b) => {
      if (a.installed !== b.installed) return a.installed ? -1 : 1;
      if (Boolean(a.hidden) !== Boolean(b.hidden)) return a.hidden ? 1 : -1;
      return 0;
    });
    return list;
  }

  async function listAgents(): Promise<WorklogAgentOption[]> {
    const now = Date.now();
    if (agentsCache && now < agentsCache.expiresAt) {
      return agentsCache.value.map((a) => ({ ...a }));
    }
    if (agentsInflight) {
      const shared = await agentsInflight;
      return shared.map((a) => ({ ...a }));
    }

    const pending = fetchAgentsFresh();
    agentsInflight = pending;
    try {
      const list = await pending;
      if (agentsCacheTtlMs > 0) {
        agentsCache = { value: list, expiresAt: Date.now() + agentsCacheTtlMs };
      }
      return list.map((a) => ({ ...a }));
    } finally {
      if (agentsInflight === pending) {
        agentsInflight = null;
      }
    }
  }

  async function getModelCatalog(agentId: string, refresh = false): Promise<WorklogModelCatalog> {
    const cleanAgent = String(agentId ?? '').trim();
    if (!cleanAgent) {
      throw new WorklogHttpError(400, 'agent query parameter is required');
    }

    let atomCatalog: unknown = null;

    // Serialize atomRunner calls so concurrent /models requests never stomp the shared client sink.
    const tryAtomRefresh = async (doRefresh: boolean): Promise<unknown> => {
      if (typeof options.atomRunner?.call !== 'function') return null;
      return withLock('__atom_catalog__', async () => {
        try {
          const res = await options.atomRunner!.call!({
            atom: 'getCatalog',
            args: { agent: cleanAgent, refresh: doRefresh },
            timeoutMs: doRefresh ? ATOM_CATALOG_REFRESH_TIMEOUT_MS : ATOM_CATALOG_LAZY_TIMEOUT_MS,
          });
          if (res?.ok && Array.isArray(res.frames)) {
            const catFrame = res.frames.find((f) => f && f.type === 'catalog');
            if (catFrame) return catFrame;
          }
        } catch (err) {
          log(`atom getCatalog(${cleanAgent}) failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        return null;
      });
    };

    if (refresh) {
      atomCatalog = await tryAtomRefresh(true);
      if (!atomCatalog && typeof host?.refreshCatalog === 'function') {
        try {
          atomCatalog = await host.refreshCatalog(cleanAgent);
        } catch (err) {
          log(`refreshCatalog(${cleanAgent}) failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    let catalog = atomCatalog ? normalizeCatalogPayload(cleanAgent, atomCatalog) : null;

    if ((!catalog || catalog.models.length === 0) && typeof host?.getCatalog === 'function') {
      try {
        const raw = await host.getCatalog(cleanAgent);
        const norm = normalizeCatalogPayload(cleanAgent, raw);
        if (!catalog || norm.models.length >= catalog.models.length) {
          catalog = norm;
        }
      } catch (err) {
        log(`getCatalog(${cleanAgent}) failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (!refresh && (!catalog || catalog.models.length === 0) && LAZY_CATALOG_AGENTS.has(cleanAgent)) {
      const lazyFrame = await tryAtomRefresh(false);
      if (lazyFrame) {
        const norm = normalizeCatalogPayload(cleanAgent, lazyFrame);
        if (norm.models.length > 0) catalog = norm;
      } else if (typeof host?.refreshCatalog === 'function') {
        try {
          const raw = await host.refreshCatalog(cleanAgent);
          const norm = normalizeCatalogPayload(cleanAgent, raw);
          if (norm.models.length > 0) catalog = norm;
        } catch {
          // ignore
        }
      }
    }

    return (
      catalog ?? {
        agentId: cleanAgent,
        models: [],
        defaultModel: '',
        effort: '',
        effortByModel: {},
        refreshedAt: new Date().toISOString(),
      }
    );
  }

  function scanSessionsFromDisk(filterDirs: string[] | null): Array<Record<string, unknown>> {
    const sessionsRoot = path.join(homeDir, 'sessions');
    if (!fs.existsSync(sessionsRoot)) return [];
    const results: Array<Record<string, unknown>> = [];

    try {
      for (const agentEntry of fs.readdirSync(sessionsRoot, { withFileTypes: true })) {
        if (!agentEntry.isDirectory()) continue;
        const agentDir = path.join(sessionsRoot, agentEntry.name);
        let sessEntries: fs.Dirent[] = [];
        try {
          sessEntries = fs.readdirSync(agentDir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const sessEntry of sessEntries) {
          if (!sessEntry.isDirectory()) continue;
          const recPath = path.join(agentDir, sessEntry.name, 'record.json');
          const rec = safeReadJson<Record<string, unknown>>(recPath);
          if (!rec) continue;
          const agent = String(rec.agent || agentEntry.name);
          const sessionId = String(rec.sessionId || sessEntry.name);
          const sessionKey = `${agent}:${sessionId}`;
          const workdir = typeof rec.workdir === 'string' ? normalizeWorkspacePath(rec.workdir) : '';
          if (workdir && isPathInside(runnerDir, workdir)) continue;
          if (filterDirs && workdir && !filterDirs.some((d) => isPathInside(d, workdir))) continue;
          results.push({ ...rec, agent, sessionId, sessionKey, workdir });
        }
      }
    } catch {
      // ignore fs errors
    }
    return results;
  }

  async function listSessions(workspacePath?: string, limit = 50): Promise<WorklogSessionCandidate[]> {
    const capped = Math.max(1, Math.min(200, Number(limit) || 50));
    const normWs = workspacePath?.trim() ? validateWorkspacePathInput(workspacePath) : null;
    const stateStore = loadSessionState();

    let targetWorkdirs: string[] | null = null;
    if (normWs) {
      let extra: string[] | null = null;
      try {
        extra = host?.workspaceWorkdirs?.(normWs) ?? null;
      } catch {
        extra = null;
      }
      targetWorkdirs = extra && extra.length > 0
        ? Array.from(new Set(extra.map((d) => normalizeWorkspacePath(d)).filter(Boolean)))
        : [normWs];
    }

    const rawRows: Array<Record<string, unknown>> = [];

    if (typeof host?.sessionRows === 'function') {
      if (targetWorkdirs) {
        for (const wd of targetWorkdirs) {
          try {
            const rows = await host.sessionRows('workspace', undefined, wd, capped, 0);
            if (Array.isArray(rows)) {
              for (const r of rows) {
                if (r && typeof r === 'object') rawRows.push(r as Record<string, unknown>);
              }
            }
          } catch (err) {
            log(`sessionRows(${wd}) failed: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      } else {
        try {
          const rows = await host.sessionRows('all', undefined, undefined, capped, 0);
          if (Array.isArray(rows)) {
            for (const r of rows) {
              if (r && typeof r === 'object') rawRows.push(r as Record<string, unknown>);
            }
          }
        } catch (err) {
          log(`sessionRows(all) failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    // Merge disk sessions if host returned none or is unavailable
    for (const diskRow of scanSessionsFromDisk(targetWorkdirs)) {
      rawRows.push(diskRow);
    }

    const byKey = new Map<string, WorklogSessionCandidate>();
    for (const row of rawRows) {
      const rawKey =
        typeof row.sessionKey === 'string' && row.sessionKey.trim()
          ? row.sessionKey.trim()
          : row.agent && row.sessionId
            ? `${row.agent}:${row.sessionId}`
            : '';
      if (!rawKey) continue;
      if (host?.oneShotSessions?.has(rawKey) || activeWorklogKeys.has(rawKey)) continue;

      const workdir = typeof row.workdir === 'string' && row.workdir.trim()
        ? normalizeWorkspacePath(row.workdir)
        : normWs || '';
      if (workdir && (isPathInside(runnerDir, workdir) || isPathInside(worklogDir, workdir))) continue;
      if (targetWorkdirs && workdir && !targetWorkdirs.some((d) => isPathInside(d, workdir))) continue;

      const parts = parseSessionKeyParts(rawKey);
      const agent = (typeof row.agent === 'string' && row.agent.trim()) || parts.agent;
      const sessionId = (typeof row.sessionId === 'string' && row.sessionId.trim()) || parts.sessionId;
      const st = stateStore.sessions[rawKey];

      const candidate: WorklogSessionCandidate = {
        sessionKey: rawKey,
        agent,
        sessionId,
        title: String(row.title || row.preview || sessionId).trim().slice(0, 120),
        preview: String(row.preview || '').trim().slice(0, 200),
        workdir,
        updatedAt: String(row.updatedAt || row.createdAt || ''),
        runState: String(row.runState || 'idle'),
        status: st ? st.status : 'pending',
        ...(st?.lastDate ? { lastDate: st.lastDate } : {}),
        ...(st?.lastModule ? { lastModule: st.lastModule } : {}),
        ...(st?.lastReason ? { lastReason: st.lastReason } : {}),
      };

      const prev = byKey.get(rawKey);
      if (!prev || candidate.updatedAt > prev.updatedAt) {
        byKey.set(rawKey, candidate);
      }
    }

    return [...byKey.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, capped);
  }

  async function loadSessionTurns(
    sessionKey: string,
    settledSnapshot?: SessionTurnLike | null,
  ): Promise<{ turns: SessionTurnLike[]; title: string }> {
    let turns: SessionTurnLike[] = [];
    let title = '';

    try {
      if (typeof host?.getHistoryWithNotes === 'function') {
        const res = await host.getHistoryWithNotes(sessionKey);
        if (Array.isArray(res?.turns)) turns = [...res.turns];
      } else if (typeof host?.getHistory === 'function') {
        const res = await host.getHistory(sessionKey);
        if (Array.isArray(res)) turns = [...res];
      }
    } catch (err) {
      log(`getHistoryWithNotes(${sessionKey}) failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    // Fallback to disk turns.jsonl + record.json
    const { agent, sessionId } = parseSessionKeyParts(sessionKey);
    if (agent && sessionId && /^[\w.-]+$/.test(agent) && /^[\w.-]+$/.test(sessionId)) {
      const sessDir = path.join(homeDir, 'sessions', agent, sessionId);
      const rec = safeReadJson<Record<string, unknown>>(path.join(sessDir, 'record.json'));
      if (typeof rec?.title === 'string' && rec.title.trim()) {
        title = rec.title.trim();
      }
      if (turns.length === 0) {
        const turnsFile = path.join(sessDir, 'turns.jsonl');
        if (fs.existsSync(turnsFile)) {
          try {
            const lines = fs.readFileSync(turnsFile, 'utf8').split(/\r?\n/).filter(Boolean);
            for (const line of lines) {
              try {
                turns.push(JSON.parse(line) as SessionTurnLike);
              } catch {
                // ignore malformed jsonl line
              }
            }
          } catch {
            // ignore read error
          }
        }
      }
    }

    // Merge settledSnapshot if history missed the just-finished turn
    if (settledSnapshot && (settledSnapshot.text || settledSnapshot.toolCalls?.length)) {
      const snapTid = settledSnapshot.taskId;
      const alreadyIncluded =
        snapTid && turns.some((t) => t?.taskId && t.taskId === snapTid && (t.text || '').length >= (settledSnapshot.text || '').length);
      if (!alreadyIncluded) {
        if (snapTid) {
          const idx = turns.findIndex((t) => t?.taskId === snapTid);
          if (idx >= 0) {
            turns[idx] = { ...turns[idx], ...settledSnapshot };
          } else {
            turns.push(settledSnapshot);
          }
        } else if (turns.length === 0) {
          turns.push(settledSnapshot);
        }
      }
    }

    return { turns, title };
  }

  // ---- Isolated One-Shot AI Summarization Runner ----

  async function resolveAgentForSettings(settings: WorklogEffectiveSettings): Promise<string> {
    if (settings.agentId?.trim()) return settings.agentId.trim();
    const agents = await listAgents();
    const installed = agents.find((a) => a.installed && !a.hidden && a.id !== 'gui');
    if (installed) return installed.id;
    if (host?.defaultAgent?.trim()) return host.defaultAgent.trim();
    return '';
  }

  async function runIsolatedPrompt(params: {
    agentId: string;
    modelId?: string;
    effort?: string;
    prompt: string;
    timeoutMs?: number;
  }): Promise<string> {
    if (!host || typeof host.prompt !== 'function') {
      throw new Error('Local agent host runtime is unavailable');
    }
    const agentId = params.agentId.trim();
    if (!agentId) {
      throw new Error('No local agent configured or installed');
    }

    fs.mkdirSync(runnerDir, { recursive: true });

    const sessionId = crypto.randomUUID();
    const sessionKey = `${agentId}:${sessionId}`;
    const timeoutLimit = params.timeoutMs ?? aiTimeoutMs;

    activeWorklogKeys.add(sessionKey);
    host.oneShotSessions?.add(sessionKey);
    try {
      options.suppressTitle?.(sessionKey);
    } catch {
      // ignore
    }
    try {
      options.markSideQuestion?.(sessionKey);
    } catch {
      // ignore
    }

    const canceledPrompts = new Set<string>();
    let taskId: string | null = null;
    let timedOut = false;
    let settled = false;
    let resolveDone: () => void = () => {};
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
    });

    const getCurrentSnap = () => {
      const fromLive = host.snapshotFor?.(sessionKey)?.snapshot ?? null;
      if (fromLive && (!taskId || !fromLive.taskId || fromLive.taskId === taskId)) {
        return fromLive;
      }
      const fromSettled = host.lastSettledByKey?.get(sessionKey) ?? null;
      if (fromSettled && (!taskId || !fromSettled.taskId || fromSettled.taskId === taskId)) {
        return fromSettled;
      }
      return fromLive ?? fromSettled;
    };

    const inspectSnapshot = () => {
      const snap = getCurrentSnap();
      if (!snap) return;
      const interactions = (snap as { interactions?: Array<{ promptId: string }> }).interactions;
      if (Array.isArray(interactions)) {
        for (const inter of interactions) {
          if (inter?.promptId && !canceledPrompts.has(inter.promptId)) {
            canceledPrompts.add(inter.promptId);
            try {
              host.interact?.(inter.promptId, 'cancel');
            } catch {
              // ignore
            }
          }
        }
      }
      if (snap.phase === 'done' || snap.phase === 'idle') {
        resolveDone();
      }
    };

    const unsubSession = host.onSession?.((key) => {
      if (key === sessionKey) inspectSnapshot();
    });
    const unsubSettled = host.onTurnSettled?.((key, tid) => {
      if (key === sessionKey && (!taskId || !tid || tid === taskId)) {
        resolveDone();
      }
    });

    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      try {
        host.stopSession?.(sessionKey);
      } catch {
        // ignore
      }
      resolveDone();
    }, timeoutLimit);
    timeoutHandle.unref?.();

    const pollHandle = setInterval(inspectSnapshot, 500);
    pollHandle.unref?.();

    try {
      const promptReq: Record<string, unknown> = {
        origin: 'cli',
        clientRef: `worklog:${sessionId}`,
        prompt: params.prompt,
        agent: agentId,
        workdir: runnerDir,
        noQueue: true,
      };
      if (params.modelId?.trim()) promptReq.model = params.modelId.trim();
      if (params.effort?.trim()) promptReq.effort = params.effort.trim();

      const receipt = await host.prompt(promptReq, { presetSessionId: sessionId });
      if (!receipt || receipt.busy || receipt.sessionKey !== sessionKey) {
        if (receipt?.sessionKey && receipt.sessionKey !== sessionKey) {
          try {
            host.stopSession?.(receipt.sessionKey);
          } catch {
            // ignore
          }
        }
        throw new Error(receipt?.busy ? `Agent "${agentId}" is busy` : 'Unexpected session key from host.prompt');
      }

      taskId = receipt.taskId || null;
      if (!taskId) {
        throw new Error('Agent prompt did not return a taskId');
      }

      try {
        host.noteOrigin?.(sessionKey, taskId, { kind: 'worklog', authorRole: 'system' });
      } catch {
        // ignore
      }

      inspectSnapshot();
      await donePromise;

      if (timedOut) {
        throw new Error(`Model summarization timed out after ${Math.round(timeoutLimit / 1000)}s`);
      }

      const finalSnap = getCurrentSnap();
      if (finalSnap?.error) {
        throw new Error(String(finalSnap.error).slice(0, 300));
      }

      const text = String(finalSnap?.text ?? '').trim();
      if (!text) {
        throw new Error(`Agent "${agentId}" returned empty response`);
      }
      return text;
    } finally {
      try {
        if (typeof unsubSession === 'function') unsubSession();
      } catch {
        // ignore
      }
      try {
        if (typeof unsubSettled === 'function') unsubSettled();
      } catch {
        // ignore
      }
      clearTimeout(timeoutHandle);
      clearInterval(pollHandle);
      try {
        options.unmarkSideQuestion?.(sessionKey);
      } catch {
        // ignore
      }
      try {
        await host.deleteSession?.(sessionKey);
      } catch {
        // ignore
      }
      host.oneShotSessions?.delete(sessionKey);
      activeWorklogKeys.delete(sessionKey);
    }
  }

  // ---- Core Summarization Pipeline ----

  async function summarizeSession(params: {
    workspacePath?: string;
    sessionKey: string;
    trigger: 'auto' | 'manual' | 'backfill';
    force?: boolean;
    mode?: WorklogMode;
    date?: string;
    settledSnapshot?: SessionTurnLike | null;
  }): Promise<{
    ok: true;
    status: WorklogActivityStatus;
    reason?: string;
    doc?: WorklogDocument;
    entry?: WorklogEntry;
    activity: WorklogActivityItem;
  }> {
    const startedAt = Date.now();
    const sessionKey = String(params.sessionKey ?? '').trim();
    if (!sessionKey) {
      throw new WorklogHttpError(400, 'sessionKey is required');
    }

    const cfg = loadConfig();
    let workspacePath = params.workspacePath?.trim()
      ? validateWorkspacePathInput(params.workspacePath)
      : null;

    if (!workspacePath) {
      let rawWorkdir = '';
      try {
        if (typeof host?.workdirForSession === 'function') {
          rawWorkdir = await host.workdirForSession(sessionKey);
        } else if (typeof host?.syncWorkdirForSession === 'function') {
          rawWorkdir = host.syncWorkdirForSession(sessionKey);
        }
      } catch {
        rawWorkdir = '';
      }
      if (!rawWorkdir) {
        const { agent, sessionId } = parseSessionKeyParts(sessionKey);
        const rec = safeReadJson<Record<string, unknown>>(
          path.join(homeDir, 'sessions', agent, sessionId, 'record.json'),
        );
        if (typeof rec?.workdir === 'string') rawWorkdir = rec.workdir;
      }
      workspacePath = rawWorkdir ? resolveWorkspaceForWorkdir(rawWorkdir, cfg) : null;
    }

    if (!workspacePath) {
      const activity: WorklogActivityItem = {
        id: generateEntryId(),
        timestamp: new Date().toISOString(),
        status: 'skipped',
        trigger: params.trigger,
        workspacePath: '',
        displayName: '',
        sessionKey,
        reason: '无法解析会话所属工作区',
        durationMs: Date.now() - startedAt,
      };
      return { ok: true, status: 'skipped', reason: activity.reason, activity };
    }

    const settings = resolveEffectiveSettings(workspacePath, cfg);
    const effectiveMode: WorklogMode =
      params.mode && VALID_MODES.has(params.mode) ? params.mode : settings.mode;

    if (params.trigger === 'auto' && (!settings.autoEnabled || effectiveMode === 'manual')) {
      const activity: WorklogActivityItem = {
        id: generateEntryId(),
        timestamp: new Date().toISOString(),
        status: 'skipped',
        trigger: 'auto',
        workspacePath: settings.workspacePath,
        displayName: settings.displayName,
        sessionKey,
        reason: !settings.autoEnabled ? '该工作区已关闭自动记录' : '该工作区处于仅手动模式',
        durationMs: Date.now() - startedAt,
      };
      return { ok: true, status: 'skipped', reason: activity.reason, activity };
    }

    if (host?.oneShotSessions?.has(sessionKey) || activeWorklogKeys.has(sessionKey)) {
      const activity: WorklogActivityItem = {
        id: generateEntryId(),
        timestamp: new Date().toISOString(),
        status: 'skipped',
        trigger: params.trigger,
        workspacePath: settings.workspacePath,
        displayName: settings.displayName,
        sessionKey,
        reason: '内部一次性任务会话已跳过',
        durationMs: Date.now() - startedAt,
      };
      return { ok: true, status: 'skipped', reason: activity.reason, activity };
    }

    activeJobs += 1;
    try {
      const { turns, title } = await loadSessionTurns(sessionKey, params.settledSnapshot);
      const latestTurn = turns[turns.length - 1];
      const turnStamp = `${turns.length}:${latestTurn?.taskId || latestTurn?.updatedAt || ''}:${(latestTurn?.text || '').length}`;

      // Dedupe identical turn state when not forced
      if (!params.force) {
        const stStore = loadSessionState();
        const prev = stStore.sessions[sessionKey];
        if (prev && prev.lastTurnStamp === turnStamp) {
          const activity: WorklogActivityItem = {
            id: generateEntryId(),
            timestamp: new Date().toISOString(),
            status: 'skipped',
            trigger: params.trigger,
            workspacePath: settings.workspacePath,
            displayName: settings.displayName,
            sessionKey,
            sessionTitle: title || undefined,
            reason: '该会话当前轮次已整理过',
            durationMs: Date.now() - startedAt,
          };
          return { ok: true, status: 'skipped', reason: activity.reason, activity };
        }
      }

      const analysis = analyzeSessionForWorklog({
        sessionKey,
        sessionTitle: title,
        workspacePath: settings.workspacePath,
        turns,
        filterNoise: params.force ? false : settings.filterNoise,
        preferFinalResult: settings.preferFinalResult,
        ignoreKeywords: params.force ? [] : settings.ignoreKeywords,
      });

      const recordSessionState = async (rec: Omit<SessionStateRecord, 'updatedAt'>) => {
        await withLock('__session_state__', async () => {
          const store = loadSessionState();
          store.sessions[sessionKey] = { ...rec, updatedAt: new Date().toISOString() };
          saveSessionState(store);
        });
      };

      if (!analysis.shouldConsider) {
        const reason = analysis.skipReason || '非实质项目变更，已自动过滤';
        await recordSessionState({
          sessionKey,
          workspacePath: settings.workspacePath,
          status: 'skipped',
          lastTurnStamp: turnStamp,
          lastReason: reason,
        });
        const activity: WorklogActivityItem = {
          id: generateEntryId(),
          timestamp: new Date().toISOString(),
          status: 'skipped',
          trigger: params.trigger,
          workspacePath: settings.workspacePath,
          displayName: settings.displayName,
          sessionKey,
          sessionTitle: title || analysis.userPrompt.slice(0, 60) || undefined,
          reason,
          durationMs: Date.now() - startedAt,
        };
        appendActivity(activity);
        return { ok: true, status: 'skipped', reason, activity };
      }

      let extractedModule = '';
      let extractedTitle = '';
      let extractedBullets: string[] = [];
      let extractedFiles: string[] = [];
      let entrySource: WorklogEntry['source'] = 'direct';
      let usedAgentId: string | undefined;
      let usedModelId: string | undefined;

      if (effectiveMode === 'direct_extract') {
        const direct = directExtractEntry(analysis, settings.modules, settings.detailStyle);
        if (!direct.shouldLog || !direct.title) {
          const reason = direct.reason || '未提取到有效变更要点';
          await recordSessionState({
            sessionKey,
            workspacePath: settings.workspacePath,
            status: 'skipped',
            lastTurnStamp: turnStamp,
            lastReason: reason,
          });
          const activity: WorklogActivityItem = {
            id: generateEntryId(),
            timestamp: new Date().toISOString(),
            status: 'skipped',
            trigger: params.trigger,
            workspacePath: settings.workspacePath,
            displayName: settings.displayName,
            sessionKey,
            sessionTitle: title || undefined,
            source: 'direct',
            reason,
            durationMs: Date.now() - startedAt,
          };
          appendActivity(activity);
          return { ok: true, status: 'skipped', reason, activity };
        }
        extractedModule = direct.module || '其他变更';
        extractedTitle = direct.title;
        extractedBullets = direct.bullets || [];
        extractedFiles = direct.files || [];
        entrySource = 'direct';
      } else {
        // auto_ai or manual triggered AI summarization
        const resolvedAgent = await resolveAgentForSettings(settings);
        let aiError: string | null = null;
        let aiSucceeded = false;

        if (resolvedAgent && typeof host?.prompt === 'function') {
          usedAgentId = resolvedAgent;
          usedModelId = settings.modelId || undefined;
          const prompt = buildSummarizerPrompt(
            analysis,
            { ...settings, filterNoise: params.force ? false : settings.filterNoise },
            settings.displayName,
          );
          try {
            const rawReply = await runIsolatedPrompt({
              agentId: resolvedAgent,
              modelId: settings.modelId || undefined,
              effort: settings.effort || undefined,
              prompt,
            });
            const parsed = parseSummarizerResponse(rawReply, settings.modules);
            if (!parsed.ok) {
              aiError = parsed.error;
            } else if (!parsed.shouldLog) {
              await recordSessionState({
                sessionKey,
                workspacePath: settings.workspacePath,
                status: 'skipped',
                lastTurnStamp: turnStamp,
                lastReason: parsed.reason,
              });
              const activity: WorklogActivityItem = {
                id: generateEntryId(),
                timestamp: new Date().toISOString(),
                status: 'skipped',
                trigger: params.trigger,
                workspacePath: settings.workspacePath,
                displayName: settings.displayName,
                sessionKey,
                sessionTitle: title || undefined,
                agentId: usedAgentId,
                modelId: usedModelId,
                source: 'ai',
                reason: parsed.reason,
                durationMs: Date.now() - startedAt,
              };
              appendActivity(activity);
              return { ok: true, status: 'skipped', reason: parsed.reason, activity };
            } else {
              extractedModule = parsed.module;
              extractedTitle = parsed.title;
              extractedBullets = parsed.bullets;
              extractedFiles =
                parsed.files.length > 0 ? parsed.files : analysis.touchedFiles.slice(0, 5);
              entrySource = 'ai';
              aiSucceeded = true;
            }
          } catch (err) {
            aiError = err instanceof Error ? err.message : String(err);
            log(`AI summarize(${sessionKey}) failed: ${aiError}`);
          }
        } else {
          aiError = '未检测到可用的本地智能体';
        }

        if (!aiSucceeded) {
          if (settings.fallbackToDirectExtract) {
            const direct = directExtractEntry(analysis, settings.modules, settings.detailStyle);
            if (!direct.shouldLog || !direct.title) {
              const reason = direct.reason || aiError || '降级直提未发现实质变更';
              const activity: WorklogActivityItem = {
                id: generateEntryId(),
                timestamp: new Date().toISOString(),
                status: 'skipped',
                trigger: params.trigger,
                workspacePath: settings.workspacePath,
                displayName: settings.displayName,
                sessionKey,
                sessionTitle: title || undefined,
                agentId: usedAgentId,
                modelId: usedModelId,
                source: 'rule-fallback',
                reason,
                durationMs: Date.now() - startedAt,
              };
              appendActivity(activity);
              return { ok: true, status: 'skipped', reason, activity };
            }
            extractedModule = direct.module || '其他变更';
            extractedTitle = direct.title;
            extractedBullets = direct.bullets || [];
            extractedFiles = direct.files || [];
            entrySource = 'rule-fallback';
          } else {
            const reason = aiError || '智能体整理失败';
            const activity: WorklogActivityItem = {
              id: generateEntryId(),
              timestamp: new Date().toISOString(),
              status: 'failed',
              trigger: params.trigger,
              workspacePath: settings.workspacePath,
              displayName: settings.displayName,
              sessionKey,
              sessionTitle: title || undefined,
              agentId: usedAgentId,
              modelId: usedModelId,
              reason,
              durationMs: Date.now() - startedAt,
            };
            appendActivity(activity);
            return { ok: true, status: 'failed', reason, activity };
          }
        }
      }

      const targetDate = params.date
        ? validateDateInput(params.date)
        : formatLocalDate(analysis.latestUpdatedAt || new Date());
      const entryTime = formatLocalTime(analysis.latestUpdatedAt || new Date());

      const filePath = resolveDailyFilePath(settings.resolvedLogsDir, targetDate);
      const lockKey = `${canonicalWorkspaceKey(settings.workspacePath)}::${targetDate}`;

      const writeResult = await withLock(lockKey, async () => {
        const existingMd = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
        const upserted = upsertWorklogEntry(
          existingMd,
          {
            module: extractedModule,
            title: extractedTitle,
            time: entryTime,
            bullets: extractedBullets,
            files: extractedFiles,
            source: entrySource,
            ...(usedAgentId ? { agentId: usedAgentId } : {}),
            ...(usedModelId ? { modelId: usedModelId } : {}),
            sessionKey,
            ...(title ? { sessionTitle: title } : {}),
          },
          {
            workspaceName: settings.displayName,
            workspacePath: settings.workspacePath,
            date: targetDate,
          },
          settings.modules,
          settings.dedupeMode,
        );
        atomicWriteFileSync(filePath, upserted.markdown);
        return upserted;
      });

      const doc: WorklogDocument = {
        workspacePath: settings.workspacePath,
        workspaceKey: canonicalWorkspaceKey(settings.workspacePath),
        displayName: settings.displayName,
        date: targetDate,
        filePath,
        exists: true,
        updatedAt: writeResult.updatedAt,
        modules: writeResult.modules,
        entries: writeResult.entries,
        markdown: writeResult.markdown,
        bodyMarkdown: writeResult.bodyMarkdown,
      };

      await recordSessionState({
        sessionKey,
        workspacePath: settings.workspacePath,
        status: 'logged',
        lastTurnStamp: turnStamp,
        lastDate: targetDate,
        lastEntryId: writeResult.entry.id,
        lastModule: writeResult.entry.module,
        lastTitle: writeResult.entry.title,
      });

      const activity: WorklogActivityItem = {
        id: generateEntryId(),
        timestamp: new Date().toISOString(),
        status: 'logged',
        trigger: params.trigger,
        workspacePath: settings.workspacePath,
        displayName: settings.displayName,
        sessionKey,
        sessionTitle: title || undefined,
        date: targetDate,
        module: writeResult.entry.module,
        title: writeResult.entry.title,
        agentId: usedAgentId,
        modelId: usedModelId,
        source: entrySource,
        durationMs: Date.now() - startedAt,
      };
      appendActivity(activity);

      return {
        ok: true,
        status: 'logged',
        doc,
        entry: writeResult.entry,
        activity,
      };
    } finally {
      activeJobs = Math.max(0, activeJobs - 1);
    }
  }

  // ---- Public Operations (Mapped 1:1 to 19 REST Endpoints) ----

  function getState(workspaceFilter?: string): WorklogStatePayload {
    const cfg = loadConfig();
    const { workspaces, trees } = listWorkspacesAndTrees(cfg, workspaceFilter);
    return {
      defaultStorageRoot,
      config: cfg,
      workspaces,
      trees,
      activeJobs,
      recentActivity: readActivity(workspaceFilter, 30),
    };
  }

  function getConfigPayload(): { defaultStorageRoot: string; config: WorklogConfig } {
    return {
      defaultStorageRoot,
      config: loadConfig(),
    };
  }

  async function updateConfig(body: {
    defaults?: Record<string, unknown>;
    workspace?: Record<string, unknown>;
    removeWorkspace?: string;
  }): Promise<{ ok: true; config: WorklogConfig; state: WorklogStatePayload }> {
    const updatedCfg = await withLock('__config__', async () => {
      const cfg = loadConfig();

      if (body.defaults && typeof body.defaults === 'object') {
        cfg.defaults = sanitizeSettingsPatch(body.defaults, cfg.defaults);
      }

      if (body.workspace && typeof body.workspace === 'object') {
        const normPath = validateWorkspacePathInput(body.workspace.workspacePath);
        const existing = findOverrideEntry(cfg, normPath);
        if (existing && existing.key !== normPath) {
          delete cfg.workspaces[existing.key];
        }
        cfg.workspaces[normPath] = sanitizeOverridePatch(body.workspace, existing?.override, normPath);
      }

      if (typeof body.removeWorkspace === 'string' && body.removeWorkspace.trim()) {
        const normRemove = validateWorkspacePathInput(body.removeWorkspace, 'removeWorkspace');
        const existing = findOverrideEntry(cfg, normRemove);
        if (existing) {
          delete cfg.workspaces[existing.key];
        }
      }

      saveConfig(cfg);
      return cfg;
    });

    return {
      ok: true,
      config: updatedCfg,
      state: getState(),
    };
  }

  async function trackWorkspace(body: {
    workspacePath?: unknown;
    displayName?: unknown;
  }): Promise<{ ok: true; workspace: WorklogWorkspaceSummary; state: WorklogStatePayload }> {
    const normPath = validateWorkspacePathInput(body.workspacePath);
    const cleanName =
      typeof body.displayName === 'string' && body.displayName.trim()
        ? body.displayName.replace(/\r?\n/g, ' ').trim().slice(0, 80)
        : undefined;

    await withLock('__config__', async () => {
      const cfg = loadConfig();
      const existing = findOverrideEntry(cfg, normPath);
      if (existing && existing.key !== normPath) {
        delete cfg.workspaces[existing.key];
      }
      cfg.workspaces[normPath] = {
        ...(existing?.override ?? {
          workspacePath: normPath,
          useCustomSettings: false,
          addedAt: new Date().toISOString(),
        }),
        workspacePath: normPath,
        ...(cleanName ? { displayName: cleanName } : {}),
      };
      saveConfig(cfg);
    });

    const state = getState();
    const targetKey = canonicalWorkspaceKey(normPath);
    const workspace = state.workspaces.find((w) => w.workspaceKey === targetKey);
    if (!workspace) {
      throw new WorklogHttpError(500, 'Failed to resolve tracked workspace summary');
    }
    return { ok: true, workspace, state };
  }

  function getTree(workspaceFilter?: string): { trees: WorklogWorkspaceTree[] } {
    const cfg = loadConfig();
    const { trees } = listWorkspacesAndTrees(cfg, workspaceFilter);
    return { trees };
  }

  function getDoc(workspacePath: string, date: string): WorklogDocument {
    return readDailyDoc(workspacePath, date);
  }

  async function saveDoc(body: {
    workspacePath?: unknown;
    date?: unknown;
    markdown?: unknown;
  }): Promise<{ ok: true; doc: WorklogDocument }> {
    const normWs = validateWorkspacePathInput(body.workspacePath);
    const validDate = validateDateInput(body.date);
    if (typeof body.markdown !== 'string') {
      throw new WorklogHttpError(400, 'markdown must be a string');
    }

    const eff = resolveEffectiveSettings(normWs);
    const filePath = resolveDailyFilePath(eff.resolvedLogsDir, validDate);
    const lockKey = `${canonicalWorkspaceKey(eff.workspacePath)}::${validDate}`;

    const normalized = await withLock(lockKey, async () => {
      const res = normalizeSavedMarkdown(body.markdown as string, {
        workspaceName: eff.displayName,
        workspacePath: eff.workspacePath,
        date: validDate,
      });
      atomicWriteFileSync(filePath, res.markdown);
      return res;
    });

    return {
      ok: true,
      doc: {
        workspacePath: eff.workspacePath,
        workspaceKey: canonicalWorkspaceKey(eff.workspacePath),
        displayName: eff.displayName,
        date: validDate,
        filePath,
        exists: true,
        updatedAt: normalized.updatedAt,
        modules: normalized.modules,
        entries: normalized.entries,
        markdown: normalized.markdown,
        bodyMarkdown: normalized.bodyMarkdown,
      },
    };
  }

  async function deleteDoc(body: {
    workspacePath?: unknown;
    date?: unknown;
  }): Promise<{ ok: true }> {
    const normWs = validateWorkspacePathInput(body.workspacePath);
    const validDate = validateDateInput(body.date);
    const eff = resolveEffectiveSettings(normWs);
    const filePath = resolveDailyFilePath(eff.resolvedLogsDir, validDate);
    const lockKey = `${canonicalWorkspaceKey(eff.workspacePath)}::${validDate}`;

    await withLock(lockKey, async () => {
      if (fs.existsSync(filePath)) {
        fs.rmSync(filePath, { force: true });
        pruneEmptyParentDirs(filePath, eff.resolvedLogsDir);
      }
    });

    return { ok: true };
  }

  async function addEntry(body: {
    workspacePath?: unknown;
    date?: unknown;
    module?: unknown;
    title?: unknown;
    bullets?: unknown;
    files?: unknown;
  }): Promise<{ ok: true; doc: WorklogDocument; entry: WorklogEntry }> {
    const normWs = validateWorkspacePathInput(body.workspacePath);
    const validDate =
      typeof body.date === 'string' && body.date.trim()
        ? validateDateInput(body.date)
        : formatLocalDate();
    const title = typeof body.title === 'string' ? body.title.replace(/\r?\n/g, ' ').trim() : '';
    if (!title) {
      throw new WorklogHttpError(400, 'title is required');
    }

    const eff = resolveEffectiveSettings(normWs);
    const moduleName =
      typeof body.module === 'string' && body.module.trim()
        ? body.module.replace(/\r?\n/g, ' ').trim()
        : eff.modules[eff.modules.length - 1]?.name || '其他变更';
    const bullets = Array.isArray(body.bullets)
      ? body.bullets.map((b) => String(b ?? '').trim()).filter(Boolean)
      : [];
    const files = Array.isArray(body.files)
      ? body.files.map((f) => String(f ?? '').trim()).filter(Boolean)
      : [];

    const filePath = resolveDailyFilePath(eff.resolvedLogsDir, validDate);
    const lockKey = `${canonicalWorkspaceKey(eff.workspacePath)}::${validDate}`;

    const result = await withLock(lockKey, async () => {
      const existingMd = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
      const upserted = upsertWorklogEntry(
        existingMd,
        {
          module: moduleName,
          title,
          time: formatLocalTime(),
          bullets,
          files,
          source: 'manual',
        },
        {
          workspaceName: eff.displayName,
          workspacePath: eff.workspacePath,
          date: validDate,
        },
        eff.modules,
        'append',
      );
      atomicWriteFileSync(filePath, upserted.markdown);
      return upserted;
    });

    const doc: WorklogDocument = {
      workspacePath: eff.workspacePath,
      workspaceKey: canonicalWorkspaceKey(eff.workspacePath),
      displayName: eff.displayName,
      date: validDate,
      filePath,
      exists: true,
      updatedAt: result.updatedAt,
      modules: result.modules,
      entries: result.entries,
      markdown: result.markdown,
      bodyMarkdown: result.bodyMarkdown,
    };

    return { ok: true, doc, entry: result.entry };
  }

  async function removeEntry(body: {
    workspacePath?: unknown;
    date?: unknown;
    entryId?: unknown;
  }): Promise<{ ok: true; doc: WorklogDocument }> {
    const normWs = validateWorkspacePathInput(body.workspacePath);
    const validDate = validateDateInput(body.date);
    const entryId = typeof body.entryId === 'string' ? body.entryId.trim() : '';
    if (!entryId) {
      throw new WorklogHttpError(400, 'entryId is required');
    }

    const eff = resolveEffectiveSettings(normWs);
    const filePath = resolveDailyFilePath(eff.resolvedLogsDir, validDate);
    const lockKey = `${canonicalWorkspaceKey(eff.workspacePath)}::${validDate}`;

    const doc = await withLock(lockKey, async (): Promise<WorklogDocument> => {
      if (!fs.existsSync(filePath)) {
        return readDailyDoc(eff.workspacePath, validDate);
      }
      const existingMd = fs.readFileSync(filePath, 'utf8');
      const res = deleteWorklogEntry(
        existingMd,
        entryId,
        {
          workspaceName: eff.displayName,
          workspacePath: eff.workspacePath,
          date: validDate,
        },
        eff.modules,
      );

      if (res.isEmptyBody) {
        fs.rmSync(filePath, { force: true });
        pruneEmptyParentDirs(filePath, eff.resolvedLogsDir);
        return {
          workspacePath: eff.workspacePath,
          workspaceKey: canonicalWorkspaceKey(eff.workspacePath),
          displayName: eff.displayName,
          date: validDate,
          filePath,
          exists: false,
          updatedAt: '',
          modules: [],
          entries: [],
          markdown: '',
          bodyMarkdown: '',
        };
      }

      atomicWriteFileSync(filePath, res.markdown);
      return {
        workspacePath: eff.workspacePath,
        workspaceKey: canonicalWorkspaceKey(eff.workspacePath),
        displayName: eff.displayName,
        date: validDate,
        filePath,
        exists: true,
        updatedAt: res.updatedAt,
        modules: res.modules,
        entries: res.entries,
        markdown: res.markdown,
        bodyMarkdown: res.bodyMarkdown,
      };
    });

    return { ok: true, doc };
  }

  function searchLogs(params: {
    q?: string;
    workspace?: string;
    module?: string;
  }): { hits: WorklogSearchHit[] } {
    const query = String(params.q ?? '').trim().toLowerCase();
    const moduleFilter = String(params.module ?? '').trim();
    const cfg = loadConfig();
    const { trees } = listWorkspacesAndTrees(cfg, params.workspace);

    const hits: WorklogSearchHit[] = [];
    for (const tree of trees) {
      for (const year of tree.years) {
        for (const month of year.months) {
          for (const day of month.days) {
            let raw = '';
            try {
              raw = fs.readFileSync(day.filePath, 'utf8');
            } catch {
              continue;
            }
            const parsed = parseDailyMarkdown(raw);
            let matchedEntry = false;

            for (const entry of parsed.entries) {
              if (moduleFilter && entry.module !== moduleFilter) continue;
              const haystack = [
                day.date,
                entry.module,
                entry.title,
                ...entry.bullets,
                ...entry.files,
              ]
                .join('\n')
                .toLowerCase();

              if (!query || haystack.includes(query)) {
                matchedEntry = true;
                hits.push({
                  workspacePath: tree.workspacePath,
                  displayName: tree.displayName,
                  date: day.date,
                  filePath: day.filePath,
                  module: entry.module,
                  title: entry.title,
                  snippet: (entry.bullets[0] || entry.files.join(', ') || entry.title).slice(0, 140),
                  entryCount: parsed.entries.length,
                });
              }
            }

            // Also match custom/unmanaged Markdown body text if no entry matched yet
            if (!matchedEntry && !moduleFilter && query) {
              const lowerBody = parsed.bodyMarkdown.toLowerCase();
              const idx = lowerBody.indexOf(query);
              if (idx >= 0) {
                const start = Math.max(0, idx - 30);
                const snippet = parsed.bodyMarkdown
                  .slice(start, start + 140)
                  .replace(/\s+/g, ' ')
                  .trim();
                hits.push({
                  workspacePath: tree.workspacePath,
                  displayName: tree.displayName,
                  date: day.date,
                  filePath: day.filePath,
                  module: parsed.modules[0] || '日志',
                  title: `${day.date} 日志内容`,
                  snippet,
                  entryCount: parsed.entries.length,
                });
              }
            }

            if (hits.length >= 100) {
              return { hits };
            }
          }
        }
      }
    }

    hits.sort((a, b) => b.date.localeCompare(a.date));
    return { hits: hits.slice(0, 100) };
  }

  async function backfillSessions(body: {
    workspacePath?: unknown;
    sessionKeys?: unknown;
    days?: unknown;
    force?: unknown;
  }): Promise<{
    ok: true;
    processed: number;
    logged: number;
    skipped: number;
    failed: number;
    items: WorklogActivityItem[];
  }> {
    const normWs = validateWorkspacePathInput(body.workspacePath);
    const force = Boolean(body.force);
    const days = Math.max(1, Math.min(90, Number(body.days) || 1));

    let keys: string[] = [];
    if (Array.isArray(body.sessionKeys) && body.sessionKeys.length > 0) {
      keys = Array.from(new Set(body.sessionKeys.map((k) => String(k ?? '').trim()).filter(Boolean)));
    } else {
      const candidates = await listSessions(normWs, 200);
      const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
      const todayPrefix = formatLocalDate();
      keys = candidates
        .filter((s) => {
          if (!force && s.status !== 'pending') return false;
          if (!s.updatedAt) return true;
          if (days === 1) {
            return formatLocalDate(s.updatedAt) === todayPrefix || Date.parse(s.updatedAt) >= cutoffMs;
          }
          const ts = Date.parse(s.updatedAt);
          return Number.isNaN(ts) || ts >= cutoffMs;
        })
        .map((s) => s.sessionKey);
    }

    let logged = 0;
    let skipped = 0;
    let failed = 0;
    const items: WorklogActivityItem[] = [];

    for (const sk of keys) {
      try {
        const res = await summarizeSession({
          workspacePath: normWs,
          sessionKey: sk,
          trigger: 'backfill',
          force,
        });
        items.push(res.activity);
        if (res.status === 'logged') logged += 1;
        else if (res.status === 'failed') failed += 1;
        else skipped += 1;
      } catch (err) {
        failed += 1;
        const failItem: WorklogActivityItem = {
          id: generateEntryId(),
          timestamp: new Date().toISOString(),
          status: 'failed',
          trigger: 'backfill',
          workspacePath: normWs,
          displayName: workspaceDisplayName(normWs),
          sessionKey: sk,
          reason: err instanceof Error ? err.message : String(err),
        };
        appendActivity(failItem);
        items.push(failItem);
      }
    }

    return {
      ok: true,
      processed: keys.length,
      logged,
      skipped,
      failed,
      items,
    };
  }

  async function testModel(body: {
    workspacePath?: unknown;
    agentId?: unknown;
    modelId?: unknown;
    effort?: unknown;
  }): Promise<{ ok: boolean; reply?: string; error?: string; durationMs: number }> {
    const startedAt = Date.now();
    const normWs =
      typeof body.workspacePath === 'string' && body.workspacePath.trim()
        ? validateWorkspacePathInput(body.workspacePath)
        : '';
    let agentId = typeof body.agentId === 'string' ? body.agentId.trim() : '';
    const modelId = typeof body.modelId === 'string' ? body.modelId.trim() : '';
    const effort = typeof body.effort === 'string' ? body.effort.trim() : '';

    if (!agentId) {
      const agents = await listAgents();
      agentId = agents.find((a) => a.installed && !a.hidden && a.id !== 'gui')?.id || host?.defaultAgent || '';
    }

    if (!agentId) {
      const durationMs = Date.now() - startedAt;
      return { ok: false, error: '未选择或未检测到已安装的本地智能体', durationMs };
    }

    const prompt = [
      WORKLOG_READONLY_SYSTEM_PREFIX,
      '',
      'Connectivity check. Reply with exactly: OK',
    ].join('\n');

    try {
      const reply = stripThinkTags(
        await runIsolatedPrompt({
          agentId,
          modelId: modelId || undefined,
          effort: effort || undefined,
          prompt,
          timeoutMs: Math.min(aiTimeoutMs, 35_000),
        }),
      );
      const durationMs = Date.now() - startedAt;
      appendActivity({
        id: generateEntryId(),
        timestamp: new Date().toISOString(),
        status: 'logged',
        trigger: 'test',
        workspacePath: normWs,
        displayName: normWs ? workspaceDisplayName(normWs) : '全局设置',
        agentId,
        modelId: modelId || undefined,
        title: `连通性测试通过 (${reply.slice(0, 32)})`,
        durationMs,
      });
      return { ok: true, reply: reply.slice(0, 120), durationMs };
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      const error = err instanceof Error ? err.message : String(err);
      appendActivity({
        id: generateEntryId(),
        timestamp: new Date().toISOString(),
        status: 'failed',
        trigger: 'test',
        workspacePath: normWs,
        displayName: normWs ? workspaceDisplayName(normWs) : '全局设置',
        agentId,
        modelId: modelId || undefined,
        reason: error,
        durationMs,
      });
      return { ok: false, error, durationMs };
    }
  }

  async function generateDigest(body: {
    workspacePath?: unknown;
    fromDate?: unknown;
    toDate?: unknown;
    polish?: unknown;
    saveAsFile?: unknown;
  }): Promise<{ ok: true; digest: WorklogDigestResult; savedPath?: string }> {
    const normWs = validateWorkspacePathInput(body.workspacePath);
    const fromDate = validateDateInput(body.fromDate, 'fromDate');
    const toDate = validateDateInput(body.toDate, 'toDate');
    if (fromDate > toDate) {
      throw new WorklogHttpError(400, 'fromDate must be less than or equal to toDate');
    }

    const cfg = loadConfig();
    const eff = resolveEffectiveSettings(normWs, cfg);
    const tree = buildWorkspaceTree(eff);
    const docs: WorklogDocument[] = [];

    for (const year of tree.years) {
      for (const month of year.months) {
        for (const day of month.days) {
          if (day.date >= fromDate && day.date <= toDate) {
            docs.push(readDailyDoc(eff.workspacePath, day.date, cfg));
          }
        }
      }
    }

    const digest = buildDigestMarkdown({
      workspacePath: eff.workspacePath,
      displayName: eff.displayName,
      fromDate,
      toDate,
      docs,
      modules: eff.modules,
    });

    if (Boolean(body.polish) && digest.entriesCount > 0) {
      const agentId = await resolveAgentForSettings(eff);
      if (agentId && typeof host?.prompt === 'function') {
        try {
          const polished = stripThinkTags(
            await runIsolatedPrompt({
              agentId,
              modelId: eff.modelId || undefined,
              effort: eff.effort || undefined,
              prompt: buildDigestPolishPrompt(digest, eff.customPrompt),
            }),
          );
          if (polished) {
            digest.markdown = polished.trimEnd() + '\n';
            digest.polishedBy = eff.modelId ? `${agentId} / ${eff.modelId}` : agentId;
          }
        } catch (err) {
          log(`digest polish failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    let savedPath: string | undefined;
    if (Boolean(body.saveAsFile)) {
      const digestDir = path.resolve(eff.resolvedLogsDir, 'digests');
      const target = path.resolve(digestDir, `digest-${fromDate}_${toDate}.md`);
      if (!isPathInside(eff.resolvedLogsDir, target)) {
        throw new WorklogHttpError(400, 'Invalid digest output path');
      }
      atomicWriteFileSync(target, digest.markdown);
      savedPath = target;
    }

    return { ok: true, digest, ...(savedPath ? { savedPath } : {}) };
  }

  function getActivity(workspaceFilter?: string, limit = 50): {
    activeJobs: number;
    items: WorklogActivityItem[];
  } {
    return {
      activeJobs,
      items: readActivity(workspaceFilter, limit),
    };
  }

  // ---- Session Auto-Title Config (`<homeDir>/title-gen.json` -> `globalThis.__kitsuneTitleConfig`) ----

  function publishTitleGenConfig(cfg: TitleGenConfig): void {
    (globalThis as Record<string, unknown>).__kitsuneTitleConfig = {
      enabled: cfg.enabled,
      agentId: cfg.agentId,
      modelId: cfg.modelId,
    };
  }

  function loadTitleGenConfig(): TitleGenConfig {
    const raw = safeReadJson<Record<string, unknown>>(titleGenConfigFile);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ...DEFAULT_TITLE_GEN_CONFIG };
    }
    const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_TITLE_GEN_CONFIG.enabled;
    const agentId = typeof raw.agentId === 'string' ? raw.agentId.replace(/[\r\n\0]/g, '').trim().slice(0, 64) : '';
    const modelId = typeof raw.modelId === 'string' ? raw.modelId.replace(/[\r\n\0]/g, '').trim().slice(0, 160) : '';
    return { enabled, agentId, modelId };
  }

  function saveTitleGenConfig(cfg: TitleGenConfig): void {
    atomicWriteFileSync(titleGenConfigFile, JSON.stringify(cfg, null, 2) + '\n');
    publishTitleGenConfig(cfg);
  }

  // Sync persisted title-gen config into globalThis immediately at mount time.
  publishTitleGenConfig(loadTitleGenConfig());

  function readSignedInAgentSet(installedIds: string[]): Set<string> | null {
    const signedIn = new Set<string>();
    let observedAccountSource = false;

    if (typeof host?.accountPool === 'function') {
      observedAccountSource = true;
      for (const id of installedIds) {
        try {
          const pool = host.accountPool(id);
          if (Array.isArray(pool) && pool.length > 0) signedIn.add(id);
        } catch {
          // ignore per-agent pool errors
        }
      }
    }

    const accountFiles = [path.join(homeDir, 'setting.json')];
    const accountsDir = process.env.JAY_LITE_ACCOUNTS_DIR?.trim() || path.join(homeDir, 'accounts');
    accountFiles.push(path.join(accountsDir, 'accounts.json'));

    for (const file of accountFiles) {
      const parsed = safeReadJson<{ agent_accounts?: Array<{ agent?: string }> }>(file);
      if (Array.isArray(parsed?.agent_accounts)) {
        observedAccountSource = true;
        for (const item of parsed.agent_accounts) {
          if (typeof item?.agent === 'string' && item.agent.trim()) {
            signedIn.add(item.agent.trim());
          }
        }
      }
    }

    return observedAccountSource && signedIn.size > 0 ? signedIn : null;
  }

  function pickTitleLightModel(agentId: string, catalog: WorklogModelCatalog): string | null {
    const ids = catalog.models.map((m) => m.id).filter(Boolean);
    if (agentId === 'claude') {
      const haiku = ids.find((id) => id.toLowerCase().includes('haiku'));
      if (haiku) return haiku;
    } else if (agentId === 'antigravity') {
      const geminiFlash = ids.find((id) => /^gemini-\d/i.test(id) && /flash/i.test(id));
      if (geminiFlash) return geminiFlash;
      const geminiAny = ids.find((id) => /^gemini-\d/i.test(id));
      if (geminiAny) return geminiAny;
    }
    return catalog.defaultModel || ids[0] || null;
  }

  async function resolveTitleGenState(cfg: TitleGenConfig): Promise<TitleGenState> {
    const agents = await listAgents();
    const installedAgents = agents.filter((a) => a.installed && !a.hidden && a.id !== 'gui');
    const installedSet = new Set(installedAgents.map((a) => a.id));

    const settingObj = safeReadJson<{ defaultAgent?: string }>(path.join(homeDir, 'setting.json'));
    const settingDefault =
      typeof settingObj?.defaultAgent === 'string' ? settingObj.defaultAgent.trim() : '';
    const hostDefault = typeof host?.defaultAgent === 'string' ? host.defaultAgent.trim() : '';

    let resolvedAgent: string | null = null;
    if (cfg.agentId && (installedSet.size === 0 || installedSet.has(cfg.agentId))) {
      resolvedAgent = cfg.agentId;
    } else {
      const candidates = Array.from(
        new Set(
          [settingDefault, hostDefault, ...installedAgents.map((a) => a.id)].filter(
            (id) => Boolean(id) && id !== 'gui',
          ),
        ),
      );
      const signedIn = readSignedInAgentSet([...installedSet]);
      if (signedIn) {
        resolvedAgent =
          candidates.find((id) => signedIn.has(id) && (installedSet.size === 0 || installedSet.has(id))) ??
          null;
      }
      if (!resolvedAgent) {
        resolvedAgent =
          candidates.find((id) => installedSet.has(id)) ||
          settingDefault ||
          hostDefault ||
          null;
      }
    }

    let resolvedModel: string | null = null;
    if (resolvedAgent) {
      if (cfg.modelId && (!cfg.agentId || cfg.agentId === resolvedAgent)) {
        resolvedModel = cfg.modelId;
      } else if (typeof host?.getCatalog === 'function') {
        try {
          const rawCat = await host.getCatalog(resolvedAgent);
          const normCat = normalizeCatalogPayload(resolvedAgent, rawCat);
          resolvedModel = pickTitleLightModel(resolvedAgent, normCat);
        } catch {
          resolvedModel = null;
        }
      }
    }

    return {
      enabled: cfg.enabled,
      agentId: cfg.agentId,
      modelId: cfg.modelId,
      resolvedAgent,
      resolvedModel,
    };
  }

  async function getTitleGenConfig(): Promise<TitleGenState> {
    const cfg = loadTitleGenConfig();
    publishTitleGenConfig(cfg);
    return resolveTitleGenState(cfg);
  }

  async function updateTitleGenConfig(body: unknown): Promise<{ ok: true; config: TitleGenState }> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new WorklogHttpError(400, 'Request body must be a JSON object');
    }
    const raw = body as Record<string, unknown>;
    if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
      throw new WorklogHttpError(400, 'enabled must be a boolean');
    }
    if (raw.agentId !== undefined) {
      if (typeof raw.agentId !== 'string') {
        throw new WorklogHttpError(400, 'agentId must be a string');
      }
      if (/[\r\n\0]/.test(raw.agentId)) {
        throw new WorklogHttpError(400, 'agentId contains invalid characters');
      }
    }
    if (raw.modelId !== undefined) {
      if (typeof raw.modelId !== 'string') {
        throw new WorklogHttpError(400, 'modelId must be a string');
      }
      if (/[\r\n\0]/.test(raw.modelId)) {
        throw new WorklogHttpError(400, 'modelId contains invalid characters');
      }
    }

    const saved = await withLock('__title_gen_config__', async () => {
      const prev = loadTitleGenConfig();
      const nextEnabled = raw.enabled !== undefined ? (raw.enabled as boolean) : prev.enabled;
      const nextAgentId =
        raw.agentId !== undefined ? (raw.agentId as string).trim().slice(0, 64) : prev.agentId;
      let nextModelId = prev.modelId;
      if (raw.modelId !== undefined) {
        nextModelId = (raw.modelId as string).trim().slice(0, 160);
      } else if (raw.agentId !== undefined && nextAgentId !== prev.agentId) {
        nextModelId = '';
      }
      const next: TitleGenConfig = {
        enabled: nextEnabled,
        agentId: nextAgentId,
        modelId: nextModelId,
      };
      saveTitleGenConfig(next);
      return next;
    });

    return {
      ok: true,
      config: await resolveTitleGenState(saved),
    };
  }

  // ---- Session-End Automatic Hook (`host.onTurnSettled`) ----

  const handleTurnSettled = (sessionKey: string, _taskId: string | null, failure: unknown) => {
    if (disposed || !sessionKey || failure) return;
    if (host?.oneShotSessions?.has(sessionKey) || activeWorklogKeys.has(sessionKey)) return;

    const settledSnapshot =
      host?.lastSettledByKey?.get(sessionKey) ??
      host?.snapshotFor?.(sessionKey)?.snapshot ??
      null;
    if (settledSnapshot?.error) return;

    const existingTimer = debounceTimers.get(sessionKey);
    if (existingTimer) clearTimeout(existingTimer);

    const timer = setTimeout(() => {
      debounceTimers.delete(sessionKey);
      if (disposed) return;
      summarizeSession({
        sessionKey,
        trigger: 'auto',
        settledSnapshot,
      }).catch((err) => {
        log(`auto summarize(${sessionKey}) error: ${err instanceof Error ? err.message : String(err)}`);
      });
    }, debounceMs);
    timer.unref?.();
    debounceTimers.set(sessionKey, timer);
  };

  const unsubTurnSettled = host?.onTurnSettled?.(handleTurnSettled);

  function dispose(): void {
    disposed = true;
    try {
      if (typeof unsubTurnSettled === 'function') unsubTurnSettled();
    } catch {
      // ignore
    }
    for (const timer of debounceTimers.values()) {
      clearTimeout(timer);
    }
    debounceTimers.clear();
  }

  return {
    defaultStorageRoot,
    worklogDir,
    runnerDir,
    getState,
    getConfigPayload,
    updateConfig,
    trackWorkspace,
    getTree,
    getDoc,
    saveDoc,
    deleteDoc,
    addEntry,
    removeEntry,
    searchLogs,
    listAgents,
    getModelCatalog,
    listSessions,
    summarizeSession,
    backfillSessions,
    testModel,
    generateDigest,
    getActivity,
    getTitleGenConfig,
    updateTitleGenConfig,
    resolveEffectiveSettings,
    dispose,
  };
}

export type WorklogService = ReturnType<typeof createWorklogService>;

// ============================================================================
// HTTP Route Mounting (19 Routes under /api/worklog/*)
// ============================================================================

async function readJsonBody<T = Record<string, unknown>>(c: WorklogRouteContext): Promise<T> {
  const raw = await c.req.text();
  if (!raw || !raw.trim()) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new WorklogHttpError(400, 'Request body must be valid JSON');
  }
}

export function mountWorklog(ctx: WorklogMountContext): {
  service: WorklogService;
  modelShare: ModelShareService;
  agentDispatch: AgentDispatchService;
  pluginPanels: PluginPanelsService;
  dispose: () => void;
} {
  const service = createWorklogService(ctx);
  const { app } = ctx;

  const wrap =
    (handler: (c: WorklogRouteContext) => Promise<unknown> | unknown) =>
    async (c: WorklogRouteContext) => {
      try {
        const payload = await handler(c);
        return c.json(payload, 200);
      } catch (err) {
        if (err instanceof WorklogHttpError) {
          return c.json({ ok: false, error: err.message }, err.status);
        }
        const msg = err instanceof Error ? err.message : String(err);
        ctx.log?.(`[worklog] route error: ${msg}`);
        return c.json({ ok: false, error: msg }, 500);
      }
    };

  // 1. GET /api/worklog/state
  app.get('/api/worklog/state', wrap((c) => service.getState(c.req.query('workspace'))));

  // 2. GET /api/worklog/config
  app.get('/api/worklog/config', wrap(() => service.getConfigPayload()));

  // 3. POST /api/worklog/config
  app.post(
    '/api/worklog/config',
    wrap(async (c) => service.updateConfig(await readJsonBody(c))),
  );

  // 4. POST /api/worklog/workspace/track
  app.post(
    '/api/worklog/workspace/track',
    wrap(async (c) => service.trackWorkspace(await readJsonBody(c))),
  );

  // 5. GET /api/worklog/tree
  app.get('/api/worklog/tree', wrap((c) => service.getTree(c.req.query('workspace'))));

  // 6. GET /api/worklog/doc
  app.get(
    '/api/worklog/doc',
    wrap((c) => service.getDoc(c.req.query('workspace') ?? '', c.req.query('date') ?? '')),
  );

  // 7. POST /api/worklog/doc/save
  app.post(
    '/api/worklog/doc/save',
    wrap(async (c) => service.saveDoc(await readJsonBody(c))),
  );

  // 8. POST /api/worklog/doc/delete
  app.post(
    '/api/worklog/doc/delete',
    wrap(async (c) => service.deleteDoc(await readJsonBody(c))),
  );

  // 9. POST /api/worklog/entry/add
  app.post(
    '/api/worklog/entry/add',
    wrap(async (c) => service.addEntry(await readJsonBody(c))),
  );

  // 10. POST /api/worklog/entry/delete
  app.post(
    '/api/worklog/entry/delete',
    wrap(async (c) => service.removeEntry(await readJsonBody(c))),
  );

  // 11. GET /api/worklog/search
  app.get(
    '/api/worklog/search',
    wrap((c) =>
      service.searchLogs({
        q: c.req.query('q'),
        workspace: c.req.query('workspace'),
        module: c.req.query('module'),
      }),
    ),
  );

  // 12. GET /api/worklog/agents
  app.get('/api/worklog/agents', wrap(async () => ({ agents: await service.listAgents() })));

  // 13. GET /api/worklog/models
  app.get(
    '/api/worklog/models',
    wrap(async (c) => {
      const agent = c.req.query('agent') ?? '';
      const refreshRaw = c.req.query('refresh') ?? '';
      const refresh = refreshRaw === '1' || refreshRaw.toLowerCase() === 'true';
      return service.getModelCatalog(agent, refresh);
    }),
  );

  // 14. GET /api/worklog/sessions
  app.get(
    '/api/worklog/sessions',
    wrap(async (c) => ({
      sessions: await service.listSessions(
        c.req.query('workspace'),
        Number(c.req.query('limit') || 50),
      ),
    })),
  );

  // 15. POST /api/worklog/summarize
  app.post(
    '/api/worklog/summarize',
    wrap(async (c) => {
      const body = await readJsonBody<{
        workspacePath?: string;
        sessionKey?: string;
        force?: boolean;
        mode?: WorklogMode;
        date?: string;
      }>(c);
      return service.summarizeSession({
        workspacePath: body.workspacePath,
        sessionKey: body.sessionKey ?? '',
        trigger: 'manual',
        force: Boolean(body.force),
        mode: body.mode,
        date: body.date,
      });
    }),
  );

  // 16. POST /api/worklog/backfill
  app.post(
    '/api/worklog/backfill',
    wrap(async (c) => service.backfillSessions(await readJsonBody(c))),
  );

  // 17. POST /api/worklog/test-model
  app.post(
    '/api/worklog/test-model',
    wrap(async (c) => service.testModel(await readJsonBody(c))),
  );

  // 18. POST /api/worklog/digest
  app.post(
    '/api/worklog/digest',
    wrap(async (c) => service.generateDigest(await readJsonBody(c))),
  );

  // 19. GET /api/worklog/activity
  app.get(
    '/api/worklog/activity',
    wrap((c) => service.getActivity(c.req.query('workspace'), Number(c.req.query('limit') || 50))),
  );

  // 20. GET /api/title-gen/config
  app.get('/api/title-gen/config', wrap(() => service.getTitleGenConfig()));

  // 21. POST /api/title-gen/config
  app.post(
    '/api/title-gen/config',
    wrap(async (c) => service.updateTitleGenConfig(await readJsonBody(c))),
  );

  // 22-25. Cross-Agent Model Sharing routes (/api/model-share/*)
  const modelShare = mountModelShare({
    app,
    host: ctx.host,
    router: ctx.router,
    homeDir: ctx.homeDir,
    log: ctx.log,
  });

  // 26-30. Agent Dispatch routes (/api/agent-dispatch/*) & runtime bridge
  const agentDispatch = mountAgentDispatch({
    app,
    host: ctx.host as Parameters<typeof mountAgentDispatch>[0]['host'],
    homeDir: ctx.homeDir,
    log: ctx.log,
    suppressTitle: ctx.suppressTitle,
    atomRunner: ctx.atomRunner,
    getPermissionContext: ctx.getPermissionContext,
  });

  // 31-37. Plugin Pack Panels & One-Click Model Sync (/api/plugin-panels/* + /plugin-panel/*)
  const pluginPanels = mountPluginPanels({
    app: app as PluginPanelHonoAppLike,
    host: ctx.host,
    atomRunner: ctx.atomRunner,
    homeDir: ctx.homeDir,
    log: ctx.log,
  });

  return {
    service,
    modelShare: modelShare.service,
    agentDispatch: agentDispatch.service,
    pluginPanels: pluginPanels.service,
    dispose: () => {
      pluginPanels.dispose();
      agentDispatch.dispose();
      modelShare.dispose();
      service.dispose();
    },
  };
}
