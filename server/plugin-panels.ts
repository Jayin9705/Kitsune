import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fallbackAgentsCatalog from '../shared/agents.json';
import type {
  PluginModelSyncMode,
  PluginModelSyncProtocol,
  PluginPanelAgentOption,
  PluginPanelDaemonSpec,
  PluginPanelDaemonState,
  PluginPanelDataDirSpec,
  PluginPanelDisconnectResponse,
  PluginPanelListResponse,
  PluginPanelManifest,
  PluginPanelModelCatalog,
  PluginPanelModelItem,
  PluginPanelModelSource,
  PluginPanelModelSyncSpec,
  PluginPanelModelsResponse,
  PluginPanelOpenResponse,
  PluginPanelProfileCapacity,
  PluginPanelSummary,
  PluginPanelSyncRequest,
  PluginPanelSyncResponse,
  PluginPanelSyncState,
  PluginPanelSyncSummary,
  PluginPanelTestRequest,
  PluginPanelTestResponse,
} from '../shared/plugin-panel-types';

// ============================================================================
// Public Types & Error
// ============================================================================

export class PluginPanelHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'PluginPanelHttpError';
    this.status = status;
  }
}

export interface PluginPanelHostLike {
  agentCards?: Array<{ id: string; label?: string; installed?: boolean; hidden?: boolean }>;
  agents?: Array<{ id: string; label?: string; installed?: boolean; hidden?: boolean }>;
  cliRows?: (
    refresh?: boolean,
  ) => Promise<Array<{ id: string; label?: string; installed?: boolean; path?: string; version?: string }>>;
}

export interface PluginPanelAtomRunnerLike {
  call?: (req: {
    atom: string;
    args?: Record<string, unknown>;
    timeoutMs?: number;
  }) => Promise<{ ok?: boolean; frames?: Array<Record<string, unknown>>; error?: string }>;
}

export interface PluginPanelRouteContext {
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

export interface PluginPanelHonoAppLike {
  get: (path: string, handler: (c: PluginPanelRouteContext) => unknown) => unknown;
  post: (path: string, handler: (c: PluginPanelRouteContext) => unknown) => unknown;
  all?: (path: string, handler: (c: PluginPanelRouteContext) => unknown) => unknown;
}

export interface PluginPanelServiceOptions {
  host?: PluginPanelHostLike | null;
  atomRunner?: PluginPanelAtomRunnerLike | null;
  homeDir: string;
  log?: (msg: string) => void;
  /**
   * Delay before initial boot auto-start scan (default 1200ms).
   * Pass `false` or a negative number to disable automatic boot auto-start (useful in tests).
   */
  autoStartDelayMs?: number | false;
  /** Disable `fs.watch` on `<homeDir>/plugins` (useful in tests). */
  disableWatcher?: boolean;
  /** Override `process.env` when resolving daemon dataDir & spawning (useful in tests). */
  env?: NodeJS.ProcessEnv;
  /** Override platform for dataDir resolution (useful in tests). */
  platform?: NodeJS.Platform;
  /** Override OS home directory for `~` expansion (useful in tests). */
  osHomeDir?: string;
  /** Override health probe timeout (ms, default 1500). */
  healthTimeoutMs?: number;
  /** Override daemon startup poll interval (ms, default 150). */
  startupPollIntervalMs?: number;
  /** Override shutdown poll timeout (ms, default 2000). */
  shutdownTimeoutMs?: number;
  /** Override lockfile stale age threshold (ms, default 20000). */
  lockStaleMs?: number;
}

export interface PluginPanelMountContext extends PluginPanelServiceOptions {
  app: PluginPanelHonoAppLike;
}

// ============================================================================
// Internal Types & Constants
// ============================================================================

interface InstalledPluginRow {
  id: string;
  name: string;
  version: string;
  path: string;
  enabled: boolean;
}

interface DiscoveredPluginPanel {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  installPath: string;
  manifestPath: string;
  manifest: PluginPanelManifest;
  dataDir: string;
  runtimeFile: string;
  lockFile: string;
  expandedArgs: string[];
}

interface DaemonRuntimeFile {
  port: number;
  pid?: number;
  baseUrl?: string;
  panelUrl?: string;
  internalToken?: string;
  version?: string;
  [key: string]: unknown;
}

interface RunningDaemonInfo {
  runtime: DaemonRuntimeFile;
  health: Record<string, unknown>;
  port: number;
  startedByUs: boolean;
}

interface InternalModelCatalog {
  publicCatalog: PluginPanelModelCatalog;
  apiKey: string;
  apiKeyHash: string;
}

interface PersistedProviderBinding {
  providerId: string;
  mode: PluginModelSyncMode;
  protocol: PluginModelSyncProtocol;
  sourceId: string | null;
  baseURL: string;
}

interface PersistedProfileBinding {
  profileId: string;
  providerId: string;
  modelKey: string;
  modelId: string;
}

interface PersistedPluginSyncRecord {
  pluginId: string;
  mode: PluginModelSyncMode;
  protocol: PluginModelSyncProtocol;
  providerName: string;
  selectedSources: string[];
  selectedModelKeys: string[];
  agents: string[];
  providers: PersistedProviderBinding[];
  profiles: PersistedProfileBinding[];
  managedProviderIds: string[];
  managedProfileIds: string[];
  lastBaseUrl: string | null;
  lastApiKeyHash: string | null;
  lastSyncedAt: string | null;
}

interface PluginPanelSyncStoreFile {
  version: 1;
  plugins: Record<string, PersistedPluginSyncRecord>;
}

interface LiveProviderRow {
  id: string;
  kind: string;
  name: string;
  baseURL: string;
  live?: unknown;
  credential?: {
    source?: string;
    summary?: string;
    tail?: string | null;
  };
}

interface LiveProfileRow {
  id: string;
  providerId: string;
  modelId: string;
  name?: string;
  live?: boolean;
  agents?: string[] | null;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
}

interface LiveModelLayerSnapshot {
  providers: LiveProviderRow[];
  profiles: LiveProfileRow[];
  providerById: Map<string, LiveProviderRow>;
  profileById: Map<string, LiveProfileRow>;
}

interface RawHttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

const MAX_KITSUNE_PROFILES = 50;
const DEFAULT_AUTO_START_DELAY_MS = 1200;
const DEFAULT_HEALTH_TIMEOUT_MS = 1500;
const DEFAULT_STARTUP_TIMEOUT_MS = 15_000;
const DEFAULT_STARTUP_POLL_MS = 150;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 2000;
const DEFAULT_LOCK_STALE_MS = 20_000;
const WATCHER_DEBOUNCE_MS = 400;
const MAX_PROXY_REQUEST_BYTES = 4 * 1024 * 1024;
const MAX_PROXY_RESPONSE_BYTES = 16 * 1024 * 1024;
const PROXY_UPSTREAM_TIMEOUT_MS = 30_000;
const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const ALLOWED_PROXY_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const SAFE_FORWARDED_REQ_HEADERS = [
  'content-type',
  'accept',
  'accept-language',
  'cache-control',
  'if-none-match',
  'if-modified-since',
] as const;

// ============================================================================
// Pure Utility & Security Helpers (Exported for Unit Testing)
// ============================================================================

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}

function isPathInside(rootDir: string, candidatePath: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  if (process.platform === 'win32') {
    const rootLower = resolvedRoot.toLowerCase();
    const candLower = resolvedCandidate.toLowerCase();
    if (candLower === rootLower) return true;
    const prefix = rootLower.endsWith(path.sep) ? rootLower : rootLower + path.sep;
    return candLower.startsWith(prefix);
  }
  const rel = path.relative(resolvedRoot, resolvedCandidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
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

function atomicWriteFileSync(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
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

function isValidPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535;
}

function isSafeRelativeFilename(name: unknown): name is string {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') return false;
  if (/[/\\:\0\r\n]/.test(trimmed)) return false;
  return true;
}

function isSafePathRoute(p: unknown): p is string {
  if (typeof p !== 'string') return false;
  if (!p.startsWith('/') || p.startsWith('//')) return false;
  if (/[\0\r\n]/.test(p)) return false;
  const segments = p.split('/');
  if (segments.some((s) => s === '..')) return false;
  return true;
}

function normalizeUrlNoTrailingSlash(raw: string | null | undefined): string {
  return String(raw ?? '')
    .trim()
    .replace(/\/+$/, '')
    .toLowerCase();
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function maskApiKey(apiKey: string): string {
  const trimmed = String(apiKey ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.length <= 10) {
    return `${trimmed.slice(0, 2)}…${trimmed.slice(-2)}`;
  }
  return `${trimmed.slice(0, 8)}…${trimmed.slice(-4)}`;
}

export function timingSafeTokenEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Removes ONLY the `frame-ancestors ...` directive from a Content-Security-Policy header
 * while preserving every other directive (including `script-src` nonces, `default-src`, `connect-src`, etc.).
 */
export function stripFrameAncestorsCsp(csp: string): string {
  const directives = csp
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !/^frame-ancestors(?:\s|$)/i.test(part));
  return directives.join('; ');
}

function isLoopbackRemoteAddress(addr: string | undefined): boolean {
  if (!addr) return true; // In-memory/test context without socket info
  const trimmed = addr.trim().toLowerCase();
  if (!trimmed) return true;
  if (trimmed === '::1' || trimmed === '127.0.0.1') return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(trimmed)) return true;
  if (/^::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(trimmed)) return true;
  return false;
}

/**
 * Validates that a client `Origin` header on a state-changing proxy request belongs to
 * Kitsune's own loopback HTTP server (`http://127.0.0.1:<port>` or `http://localhost:<port>`).
 */
export function isAllowedProxyOrigin(originHeader: string | undefined, expectedPort?: string): boolean {
  if (originHeader === undefined || originHeader === '') return true;
  let parsed: URL;
  try {
    parsed = new URL(originHeader.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost') return false;
  if (expectedPort && parsed.port !== expectedPort) return false;
  return true;
}

export function isAllowedProxySecFetchSite(secFetchSite: string | undefined): boolean {
  if (secFetchSite === undefined || secFetchSite === '') return true;
  const normalized = secFetchSite.trim().toLowerCase();
  return normalized === 'same-origin' || normalized === 'none';
}

function getEnvCaseInsensitive(env: NodeJS.ProcessEnv, key: string): string | undefined {
  if (env[key] !== undefined) return env[key];
  const upper = key.toUpperCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toUpperCase() === upper) return v;
  }
  return undefined;
}

/**
 * Resolves a plugin daemon's persistent data directory from `PluginPanelDataDirSpec`.
 * Precedence: `spec.env` -> platform template (`win32` / `darwin` / `linux`).
 */
export function resolvePluginDataDir(
  spec: PluginPanelDataDirSpec,
  opts: {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    osHomeDir?: string;
  } = {},
): string {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const home = opts.osHomeDir ?? os.homedir();
  const pathApi = platform === 'win32' ? path.win32 : path.posix;

  const expandHome = (val: string): string => {
    if (val === '~') return home;
    if (val.startsWith('~/') || val.startsWith('~\\')) {
      return pathApi.join(home, val.slice(2));
    }
    return val;
  };

  if (typeof spec.env === 'string' && spec.env.trim()) {
    const envVal = getEnvCaseInsensitive(env, spec.env.trim())?.trim();
    if (envVal) {
      return pathApi.resolve(expandHome(envVal));
    }
  }

  let template =
    platform === 'win32'
      ? spec.win32
      : platform === 'darwin'
        ? spec.darwin
        : spec.linux;
  if (!template) {
    template = spec.linux || spec.darwin || spec.win32 || '';
  }
  template = template.trim();
  if (!template) {
    throw new PluginPanelHttpError(400, 'Plugin panel manifest dataDir did not resolve to a path');
  }

  let expanded = template;
  if (platform === 'win32') {
    expanded = expanded.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (_match, rawVar: string) => {
      const upper = rawVar.toUpperCase();
      const fromEnv = getEnvCaseInsensitive(env, rawVar);
      if (fromEnv && fromEnv.trim()) return fromEnv.trim();
      if (upper === 'USERPROFILE') return home;
      if (upper === 'LOCALAPPDATA') return pathApi.join(home, 'AppData', 'Local');
      if (upper === 'APPDATA') return pathApi.join(home, 'AppData', 'Roaming');
      return '';
    });
  }

  // POSIX `${VAR:-default}` and `${VAR}` expansion (before leading `~` so `${XDG_DATA_HOME:-~/.local/share}` works).
  expanded = expanded.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_match, name: string, defVal?: string) => {
    const val = env[name];
    if (val && val.trim()) return val.trim();
    return defVal ?? '';
  });

  expanded = expandHome(expanded).trim();
  if (!expanded || /[\0\r\n]/.test(expanded)) {
    throw new PluginPanelHttpError(400, 'Plugin panel manifest dataDir resolved to an invalid path');
  }
  return pathApi.resolve(expanded);
}

/**
 * Security allowlist for plugin daemon commands.
 * Only permits `'node'` and resolves it cleanly for both Electron portable (`ELECTRON_RUN_AS_NODE=1`
 * with `process.execPath`, working on machines without system Node.js) and standard Node.js runtimes.
 */
export function resolveDaemonCommand(
  command: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
  runtime: { execPath?: string; isElectron?: boolean } = {
    execPath: process.execPath,
    isElectron: Boolean((process.versions as Record<string, string | undefined>)?.electron),
  },
): { command: string; env: NodeJS.ProcessEnv } {
  const normalized = String(command ?? '').trim().toLowerCase();
  if (normalized !== 'node') {
    throw new PluginPanelHttpError(400, `Unsupported daemon command "${command}": only "node" is permitted`);
  }
  if (runtime.isElectron && runtime.execPath) {
    return {
      command: runtime.execPath,
      env: {
        ...baseEnv,
        ELECTRON_RUN_AS_NODE: '1',
      },
    };
  }
  if (runtime.execPath) {
    const base = path.basename(runtime.execPath).toLowerCase();
    if (base === 'node' || base === 'node.exe') {
      return {
        command: runtime.execPath,
        env: { ...baseEnv },
      };
    }
  }
  return {
    command: 'node',
    env: { ...baseEnv },
  };
}

/**
 * Validates and normalizes a raw `kitsune-panel.json` manifest object.
 * Returns `null` if the manifest is invalid or unsafe.
 */
export function parseAndValidatePanelManifest(
  raw: unknown,
  installPath: string,
): { manifest: PluginPanelManifest; expandedArgs: string[] } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  if (obj.schemaVersion !== 1) return null;
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  if (!title) return null;
  const subtitle = typeof obj.subtitle === 'string' ? obj.subtitle.trim() : '';
  const entry = typeof obj.entry === 'string' ? obj.entry.trim() : '';
  if (!isSafePathRoute(entry)) return null;

  const rawDaemon = obj.daemon;
  if (!rawDaemon || typeof rawDaemon !== 'object' || Array.isArray(rawDaemon)) return null;
  const d = rawDaemon as Record<string, unknown>;

  const command = typeof d.command === 'string' ? d.command.trim() : '';
  if (command.toLowerCase() !== 'node') return null;

  if (!Array.isArray(d.args) || d.args.length === 0) return null;
  const args: string[] = [];
  const expandedArgs: string[] = [];
  for (const rawArg of d.args) {
    if (typeof rawArg !== 'string' || !rawArg.trim() || /[\0\r\n]/.test(rawArg)) return null;
    args.push(rawArg);
    const usesRoot = rawArg.includes('${CLAUDE_PLUGIN_ROOT}');
    const expanded = rawArg.replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, installPath);
    if (usesRoot) {
      const resolvedArg = path.resolve(expanded);
      if (!isPathInside(installPath, resolvedArg)) {
        return null;
      }
      expandedArgs.push(resolvedArg);
    } else {
      expandedArgs.push(expanded);
    }
  }

  const rawDiscovery = d.discovery;
  if (!rawDiscovery || typeof rawDiscovery !== 'object' || Array.isArray(rawDiscovery)) return null;
  const disc = rawDiscovery as Record<string, unknown>;
  if (disc.type !== 'runtime-file') return null;
  if (!disc.dataDir || typeof disc.dataDir !== 'object' || Array.isArray(disc.dataDir)) return null;
  const rawDataDir = disc.dataDir as Record<string, unknown>;
  const dataDirSpec: PluginPanelDataDirSpec = {
    ...(typeof rawDataDir.env === 'string' && rawDataDir.env.trim() ? { env: rawDataDir.env.trim() } : {}),
    ...(typeof rawDataDir.win32 === 'string' && rawDataDir.win32.trim() ? { win32: rawDataDir.win32.trim() } : {}),
    ...(typeof rawDataDir.darwin === 'string' && rawDataDir.darwin.trim() ? { darwin: rawDataDir.darwin.trim() } : {}),
    ...(typeof rawDataDir.linux === 'string' && rawDataDir.linux.trim() ? { linux: rawDataDir.linux.trim() } : {}),
  };
  if (!dataDirSpec.env && !dataDirSpec.win32 && !dataDirSpec.darwin && !dataDirSpec.linux) {
    return null;
  }

  if (!isSafeRelativeFilename(disc.runtimeFile)) return null;
  const runtimeFile = disc.runtimeFile.trim();
  const lockFile =
    disc.lockFile !== undefined
      ? isSafeRelativeFilename(disc.lockFile)
        ? disc.lockFile.trim()
        : null
      : 'daemon-start.lock';
  if (!lockFile) return null;

  const rawHealth = d.health;
  if (!rawHealth || typeof rawHealth !== 'object' || Array.isArray(rawHealth)) return null;
  const h = rawHealth as Record<string, unknown>;
  const healthPath = typeof h.path === 'string' ? h.path.trim() : '';
  if (!isSafePathRoute(healthPath)) return null;
  const expectOk = typeof h.expectOk === 'boolean' ? h.expectOk : false;

  let shutdownSpec: PluginPanelDaemonSpec['shutdown'];
  if (d.shutdown !== undefined) {
    if (!d.shutdown || typeof d.shutdown !== 'object' || Array.isArray(d.shutdown)) return null;
    const s = d.shutdown as Record<string, unknown>;
    const shutdownPath = typeof s.path === 'string' ? s.path.trim() : '';
    if (!isSafePathRoute(shutdownPath)) return null;
    const method = typeof s.method === 'string' && s.method.trim() ? s.method.trim().toUpperCase() : 'POST';
    const tokenHeader =
      typeof s.tokenHeader === 'string' && s.tokenHeader.trim() ? s.tokenHeader.trim() : 'X-WTQ-Internal-Token';
    const tokenField =
      typeof s.tokenField === 'string' && s.tokenField.trim() ? s.tokenField.trim() : 'internalToken';
    shutdownSpec = { method, path: shutdownPath, tokenHeader, tokenField };
  }

  const startupTimeoutMs =
    typeof d.startupTimeoutMs === 'number' && Number.isFinite(d.startupTimeoutMs)
      ? Math.max(1000, Math.min(60_000, Math.floor(d.startupTimeoutMs)))
      : DEFAULT_STARTUP_TIMEOUT_MS;

  let modelSync: PluginPanelModelSyncSpec | undefined;
  if (obj.modelSync !== undefined) {
    if (!obj.modelSync || typeof obj.modelSync !== 'object' || Array.isArray(obj.modelSync)) return null;
    const ms = obj.modelSync as Record<string, unknown>;
    const enabled = Boolean(ms.enabled);
    const defaultProtocol: PluginModelSyncProtocol =
      ms.defaultProtocol === 'anthropic' ? 'anthropic' : 'openai-compatible';
    const catalogEndpoint =
      typeof ms.catalogEndpoint === 'string' && ms.catalogEndpoint.trim()
        ? ms.catalogEndpoint.trim()
        : undefined;
    if (catalogEndpoint && !isSafePathRoute(catalogEndpoint)) return null;
    const gatewayInfoInvokeChannel =
      typeof ms.gatewayInfoInvokeChannel === 'string' && ms.gatewayInfoInvokeChannel.trim()
        ? ms.gatewayInfoInvokeChannel.trim()
        : undefined;
    modelSync = {
      enabled,
      defaultProviderName:
        typeof ms.defaultProviderName === 'string' && ms.defaultProviderName.trim()
          ? ms.defaultProviderName.trim()
          : title,
      defaultProtocol,
      ...(catalogEndpoint ? { catalogEndpoint } : {}),
      ...(gatewayInfoInvokeChannel ? { gatewayInfoInvokeChannel } : {}),
      supportsPerSource: ms.supportsPerSource !== false,
      supportsAnthropic: ms.supportsAnthropic !== false,
    };
  }

  const manifest: PluginPanelManifest = {
    schemaVersion: 1,
    title,
    ...(subtitle ? { subtitle } : {}),
    entry,
    daemon: {
      command: 'node',
      args,
      autoStart: Boolean(d.autoStart),
      stopOnDisable: d.stopOnDisable !== false,
      startupTimeoutMs,
      discovery: {
        type: 'runtime-file',
        dataDir: dataDirSpec,
        runtimeFile,
        lockFile,
      },
      health: {
        path: healthPath,
        expectOk,
      },
      ...(shutdownSpec ? { shutdown: shutdownSpec } : {}),
    },
    ...(modelSync ? { modelSync } : {}),
  };

  return { manifest, expandedArgs };
}

// ============================================================================
// Direct Loopback HTTP Helpers (Bypasses External Proxies Deterministically)
// ============================================================================

function loopbackHttpRequest(opts: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: Buffer | string | null;
  timeoutMs?: number;
  maxResponseBytes?: number;
}): Promise<RawHttpResult> {
  return new Promise((resolve, reject) => {
    const bodyBuf =
      opts.body === undefined || opts.body === null
        ? null
        : Buffer.isBuffer(opts.body)
          ? opts.body
          : Buffer.from(opts.body, 'utf8');
    const reqHeaders: Record<string, string> = {
      host: `127.0.0.1:${opts.port}`,
      ...(opts.headers ?? {}),
    };
    if (bodyBuf !== null && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-length')) {
      reqHeaders['content-length'] = String(bodyBuf.byteLength);
    }

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: opts.port,
        method: opts.method,
        path: opts.path,
        headers: reqHeaders,
        timeout: opts.timeoutMs ?? 5000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        const cap = opts.maxResponseBytes ?? MAX_PROXY_RESPONSE_BYTES;
        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.byteLength;
          if (totalBytes > cap) {
            req.destroy(new Error(`Upstream response exceeded ${cap} bytes`));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 502,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
        res.on('error', reject);
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Loopback request timed out after ${opts.timeoutMs ?? 5000}ms`));
    });
    req.on('error', reject);

    if (bodyBuf !== null) {
      req.write(bodyBuf);
    }
    req.end();
  });
}

// ============================================================================
// Plugin Panel Service
// ============================================================================

export function createPluginPanelsService(options: PluginPanelServiceOptions) {
  const host = options.host ?? null;
  const atomRunner = options.atomRunner ?? null;
  const homeDir = path.resolve(options.homeDir);
  const pluginsDir = path.join(homeDir, 'plugins');
  const installedFile = path.join(pluginsDir, 'installed.json');
  const syncStoreFile = path.join(homeDir, 'plugin-panel-sync.json');
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const osHomeDir = options.osHomeDir ?? os.homedir();
  const healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
  const startupPollIntervalMs = options.startupPollIntervalMs ?? DEFAULT_STARTUP_POLL_MS;
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const lockStaleMs = options.lockStaleMs ?? DEFAULT_LOCK_STALE_MS;

  const panelSessionToken = crypto.randomBytes(32).toString('hex');

  const log = (msg: string) => {
    try {
      options.log?.(`[plugin-panels] ${msg}`);
    } catch {
      // ignore logging error
    }
  };

  let disposed = false;
  let watcher: fs.FSWatcher | null = null;
  let watchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let bootAutoStartTimer: ReturnType<typeof setTimeout> | null = null;

  const knownPlugins = new Map<string, DiscoveredPluginPanel>();
  const lastKnownEnabled = new Map<string, boolean>();
  const startingPromises = new Map<string, Promise<RunningDaemonInfo>>();
  const reconcilePromises = new Map<string, Promise<void>>();
  const startedByKitsune = new Set<string>();
  const lastErrors = new Map<string, string | null>();
  let atomQueue: Promise<unknown> = Promise.resolve();
  const pluginLocks = new Map<string, Promise<unknown>>();

  function withAtomLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = atomQueue.then(fn, fn);
    atomQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  function withPluginLock<T>(pluginId: string, fn: () => Promise<T>): Promise<T> {
    const prev = pluginLocks.get(pluginId) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tracked = run.then(
      () => {
        if (pluginLocks.get(pluginId) === tracked) pluginLocks.delete(pluginId);
      },
      () => {
        if (pluginLocks.get(pluginId) === tracked) pluginLocks.delete(pluginId);
      },
    );
    pluginLocks.set(pluginId, tracked);
    return run;
  }

  // ---- Discovery ----

  function readInstalledPlugins(): InstalledPluginRow[] {
    const parsed = safeReadJson<unknown>(installedFile);
    if (!parsed) return [];
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { plugins?: unknown[] }).plugins)
        ? (parsed as { plugins: unknown[] }).plugins
        : [];

    const rows: InstalledPluginRow[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      const installPath = typeof rec.path === 'string' ? rec.path.trim() : '';
      if (!id || !installPath) continue;
      rows.push({
        id,
        name: (typeof rec.name === 'string' && rec.name.trim()) || id,
        version: typeof rec.version === 'string' ? rec.version.trim() : '',
        path: path.resolve(installPath),
        enabled: Boolean(rec.enabled),
      });
    }
    return rows;
  }

  function discoverPlugins(): DiscoveredPluginPanel[] {
    const rows = readInstalledPlugins();
    const out: DiscoveredPluginPanel[] = [];
    for (const row of rows) {
      const primaryManifest = path.join(row.path, '.claude-plugin', 'kitsune-panel.json');
      const fallbackManifest = path.join(row.path, 'kitsune-panel.json');
      const manifestPath = fs.existsSync(primaryManifest)
        ? primaryManifest
        : fs.existsSync(fallbackManifest)
          ? fallbackManifest
          : null;
      if (!manifestPath) continue;

      const raw = safeReadJson<unknown>(manifestPath);
      if (!raw) continue;
      const validated = parseAndValidatePanelManifest(raw, row.path);
      if (!validated) {
        log(`ignoring invalid panel manifest for ${row.id} at ${manifestPath}`);
        continue;
      }

      let dataDir: string;
      try {
        dataDir = resolvePluginDataDir(validated.manifest.daemon.discovery.dataDir, {
          env,
          platform,
          osHomeDir,
        });
      } catch (err) {
        log(`failed to resolve dataDir for ${row.id}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }

      const discovered: DiscoveredPluginPanel = {
        id: row.id,
        name: row.name,
        version: row.version,
        enabled: row.enabled,
        installPath: row.path,
        manifestPath,
        manifest: validated.manifest,
        dataDir,
        runtimeFile: path.join(dataDir, validated.manifest.daemon.discovery.runtimeFile),
        lockFile: path.join(dataDir, validated.manifest.daemon.discovery.lockFile || 'daemon-start.lock'),
        expandedArgs: validated.expandedArgs,
      };
      out.push(discovered);
      knownPlugins.set(discovered.id, discovered);
    }
    return out;
  }

  function getDiscoveredPlugin(pluginId: string): DiscoveredPluginPanel | null {
    const clean = String(pluginId ?? '').trim();
    if (!clean) return null;
    const list = discoverPlugins();
    return list.find((p) => p.id === clean) ?? null;
  }

  // ---- Runtime File, Health Probe & Lockfile ----

  function readRuntimeFile(plugin: DiscoveredPluginPanel): DaemonRuntimeFile | null {
    const parsed = safeReadJson<Record<string, unknown>>(plugin.runtimeFile);
    if (!parsed || typeof parsed !== 'object') return null;
    if (!isValidPort(parsed.port)) return null;
    return parsed as DaemonRuntimeFile;
  }

  async function probeHealth(
    port: number,
    healthSpec: PluginPanelDaemonSpec['health'],
  ): Promise<Record<string, unknown> | null> {
    try {
      const res = await loopbackHttpRequest({
        port,
        method: 'GET',
        path: healthSpec.path,
        headers: { accept: 'application/json' },
        timeoutMs: healthTimeoutMs,
        maxResponseBytes: 512 * 1024,
      });
      if (res.status !== 200) return null;
      const text = res.body.toString('utf8').trim();
      let json: Record<string, unknown> = {};
      if (text) {
        try {
          const parsed = JSON.parse(text) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            json = parsed as Record<string, unknown>;
          } else if (healthSpec.expectOk) {
            return null;
          }
        } catch {
          if (healthSpec.expectOk) return null;
        }
      } else if (healthSpec.expectOk) {
        return null;
      }
      if (healthSpec.expectOk && json.ok !== true) {
        return null;
      }
      return json;
    } catch {
      return null;
    }
  }

  async function getAliveDaemon(
    plugin: DiscoveredPluginPanel,
  ): Promise<{ runtime: DaemonRuntimeFile; health: Record<string, unknown>; port: number } | null> {
    const runtime = readRuntimeFile(plugin);
    if (!runtime) return null;
    const health = await probeHealth(runtime.port, plugin.manifest.daemon.health);
    if (!health) return null;
    return { runtime, health, port: runtime.port };
  }

  async function acquireFileLock(lockFilePath: string, deadlineMs: number): Promise<() => void> {
    fs.mkdirSync(path.dirname(lockFilePath), { recursive: true });
    for (;;) {
      try {
        const fd = fs.openSync(lockFilePath, 'wx', 0o600);
        try {
          fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now(), owner: 'kitsune' }));
        } finally {
          fs.closeSync(fd);
        }
        return () => {
          try {
            fs.unlinkSync(lockFilePath);
          } catch {
            // already removed
          }
        };
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'EEXIST') throw err;
        try {
          const stat = fs.statSync(lockFilePath);
          if (Date.now() - stat.mtimeMs > lockStaleMs) {
            try {
              fs.unlinkSync(lockFilePath);
            } catch {
              // race with another process
            }
            continue;
          }
        } catch {
          continue;
        }
        if (Date.now() >= deadlineMs) {
          throw new PluginPanelHttpError(504, `Timed out waiting for daemon startup lock (${path.basename(lockFilePath)})`);
        }
        await sleep(startupPollIntervalMs);
      }
    }
  }

  // ---- Sync Store & Atom Runner Helpers ----

  function loadSyncStore(): PluginPanelSyncStoreFile {
    const parsed = safeReadJson<PluginPanelSyncStoreFile>(syncStoreFile);
    if (parsed && parsed.version === 1 && parsed.plugins && typeof parsed.plugins === 'object') {
      return parsed;
    }
    return { version: 1, plugins: {} };
  }

  function saveSyncStore(store: PluginPanelSyncStoreFile): void {
    atomicWriteFileSync(syncStoreFile, JSON.stringify(store, null, 2) + '\n');
  }

  function broadcastCatalogs(): void {
    try {
      const fn = (globalThis as { __kitsuneBroadcastCatalogs?: (agents?: string[]) => void })
        .__kitsuneBroadcastCatalogs;
      if (typeof fn === 'function') fn();
    } catch (err) {
      log(`__kitsuneBroadcastCatalogs failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function callAtom(
    atom: string,
    args: Record<string, unknown> = {},
    timeoutMs = 15_000,
  ): Promise<Array<Record<string, unknown>>> {
    if (typeof atomRunner?.call !== 'function') {
      throw new PluginPanelHttpError(503, 'Kitsune atomRunner is unavailable');
    }
    return withAtomLock(async () => {
      const res = await atomRunner.call!({ atom, args, timeoutMs });
      if (!res || res.ok === false) {
        throw new PluginPanelHttpError(500, res?.error || `Atom ${atom} failed`);
      }
      const frames = Array.isArray(res.frames) ? res.frames : [];
      const errFrame = frames.find((f) => f && f.type === 'error');
      if (errFrame) {
        const msg =
          (typeof errFrame.message === 'string' && errFrame.message.trim()) ||
          (typeof errFrame.error === 'string' && errFrame.error.trim()) ||
          `Atom ${atom} returned an error`;
        throw new PluginPanelHttpError(400, msg);
      }
      return frames;
    });
  }

  function parseModelLayerFromFrames(frames: Array<Record<string, unknown>>): LiveModelLayerSnapshot | null {
    let frame: Record<string, unknown> | null = null;
    for (let i = frames.length - 1; i >= 0; i -= 1) {
      if (frames[i] && frames[i].type === 'modelLayer') {
        frame = frames[i];
        break;
      }
    }
    if (!frame) return null;

    const rawProviders = Array.isArray(frame.providers) ? frame.providers : [];
    const providers: LiveProviderRow[] = [];
    const providerById = new Map<string, LiveProviderRow>();
    for (const p of rawProviders) {
      if (!p || typeof p !== 'object') continue;
      const rec = p as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      if (!id) continue;
      const row: LiveProviderRow = {
        id,
        kind: typeof rec.kind === 'string' ? rec.kind : '',
        name: typeof rec.name === 'string' ? rec.name : '',
        baseURL: typeof rec.baseURL === 'string' ? rec.baseURL : '',
        ...(rec.live !== undefined ? { live: rec.live } : {}),
        ...(rec.credential && typeof rec.credential === 'object'
          ? { credential: rec.credential as LiveProviderRow['credential'] }
          : {}),
      };
      providers.push(row);
      providerById.set(id, row);
    }

    const rawProfiles = Array.isArray(frame.profiles) ? frame.profiles : [];
    const profiles: LiveProfileRow[] = [];
    const profileById = new Map<string, LiveProfileRow>();
    for (const p of rawProfiles) {
      if (!p || typeof p !== 'object') continue;
      const rec = p as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      const providerId = typeof rec.providerId === 'string' ? rec.providerId.trim() : '';
      const modelId = typeof rec.modelId === 'string' ? rec.modelId.trim() : '';
      if (!id || !providerId || !modelId) continue;
      const row: LiveProfileRow = {
        id,
        providerId,
        modelId,
        ...(typeof rec.name === 'string' ? { name: rec.name } : {}),
        ...(rec.live === true ? { live: true } : {}),
        ...(Array.isArray(rec.agents) ? { agents: rec.agents.map(String) } : { agents: null }),
        ...(typeof rec.contextWindow === 'number' ? { contextWindow: rec.contextWindow } : { contextWindow: null }),
        ...(typeof rec.maxOutputTokens === 'number'
          ? { maxOutputTokens: rec.maxOutputTokens }
          : { maxOutputTokens: null }),
      };
      profiles.push(row);
      profileById.set(id, row);
    }

    return { providers, profiles, providerById, profileById };
  }

  async function fetchModelLayerSafe(): Promise<LiveModelLayerSnapshot> {
    if (typeof atomRunner?.call !== 'function') {
      return {
        providers: [],
        profiles: [],
        providerById: new Map(),
        profileById: new Map(),
      };
    }
    try {
      const frames = await callAtom('getModelLayer', {}, 10_000);
      return (
        parseModelLayerFromFrames(frames) ?? {
          providers: [],
          profiles: [],
          providerById: new Map(),
          profileById: new Map(),
        }
      );
    } catch (err) {
      log(`getModelLayer failed: ${err instanceof Error ? err.message : String(err)}`);
      return {
        providers: [],
        profiles: [],
        providerById: new Map(),
        profileById: new Map(),
      };
    }
  }

  // ---- Catalog Fetch (with `/internal/model-catalog` + `/invoke` Fallback) ----

  function normalizeModelItem(
    raw: Record<string, unknown>,
    sourceId: string,
    sourceLabel: string,
  ): PluginPanelModelItem | null {
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!id) return null;
    const prefixedId =
      typeof raw.prefixedId === 'string' && raw.prefixedId.trim()
        ? raw.prefixedId.trim()
        : id.includes('/')
          ? id
          : `${sourceId}/${id}`;
    const nativeId = id.startsWith(`${sourceId}/`) ? id.slice(sourceId.length + 1) : id;
    const name =
      (typeof raw.name === 'string' && raw.name.trim()) ||
      (typeof raw.displayName === 'string' && raw.displayName.trim()) ||
      nativeId;
    const ctxRaw = raw.contextWindow ?? raw.context_window;
    const maxRaw = raw.maxTokens ?? raw.max_tokens ?? raw.maxOutputTokens;
    const imgRaw = raw.supportsImages ?? raw.supports_images;
    const thinkRaw = raw.thinkingLevels ?? raw.thinking_levels;
    return {
      id: nativeId,
      prefixedId,
      name,
      sourceId,
      sourceLabel,
      contextWindow: typeof ctxRaw === 'number' && Number.isFinite(ctxRaw) && ctxRaw > 0 ? Math.floor(ctxRaw) : null,
      maxTokens: typeof maxRaw === 'number' && Number.isFinite(maxRaw) && maxRaw > 0 ? Math.floor(maxRaw) : null,
      supportsImages: Boolean(imgRaw),
      thinkingLevels: Array.isArray(thinkRaw)
        ? thinkRaw.map((t) => String(t ?? '').trim()).filter(Boolean)
        : [],
    };
  }

  function normalizeInternalCatalog(
    raw: Record<string, unknown>,
    port: number,
  ): InternalModelCatalog {
    const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '';
    const baseUrl =
      (typeof raw.baseUrl === 'string' && raw.baseUrl.trim()) || `http://127.0.0.1:${port}/v1`;
    const anthropicBaseUrl =
      (typeof raw.anthropicBaseUrl === 'string' && raw.anthropicBaseUrl.trim()) ||
      `http://127.0.0.1:${port}`;
    const panelUrl =
      (typeof raw.panelUrl === 'string' && raw.panelUrl.trim()) || `http://127.0.0.1:${port}/panel`;

    const rawSources = Array.isArray(raw.sources) ? raw.sources : [];
    const sources: PluginPanelModelSource[] = [];
    for (const s of rawSources) {
      if (!s || typeof s !== 'object') continue;
      const rec = s as Record<string, unknown>;
      const id =
        (typeof rec.id === 'string' && rec.id.trim()) ||
        (typeof rec.source === 'string' && rec.source.trim()) ||
        (typeof rec.sourceId === 'string' && rec.sourceId.trim()) ||
        '';
      if (!id) continue;
      const label = (typeof rec.label === 'string' && rec.label.trim()) || id;
      const srcBaseUrl =
        (typeof rec.baseUrl === 'string' && rec.baseUrl.trim()) || `http://127.0.0.1:${port}/${id}/v1`;
      const srcAnthropicUrl =
        (typeof rec.anthropicBaseUrl === 'string' && rec.anthropicBaseUrl.trim()) ||
        `http://127.0.0.1:${port}/${id}`;
      const rawModels = Array.isArray(rec.models) ? rec.models : [];
      const models: PluginPanelModelItem[] = [];
      for (const m of rawModels) {
        if (!m || typeof m !== 'object') continue;
        const item = normalizeModelItem(m as Record<string, unknown>, id, label);
        if (item) models.push(item);
      }
      const accountCount =
        typeof rec.accountCount === 'number' && Number.isFinite(rec.accountCount)
          ? Math.max(0, Math.floor(rec.accountCount))
          : 0;
      const activeAccountCount =
        typeof rec.activeAccountCount === 'number' && Number.isFinite(rec.activeAccountCount)
          ? Math.max(0, Math.floor(rec.activeAccountCount))
          : accountCount;

      sources.push({
        id,
        label,
        bound: Boolean(rec.bound),
        baseUrl: srcBaseUrl,
        anthropicBaseUrl: srcAnthropicUrl,
        accountCount,
        activeAccountCount,
        models,
      });
    }

    return {
      publicCatalog: {
        ready: raw.ready !== false,
        version: typeof raw.version === 'string' ? raw.version : '',
        port: isValidPort(raw.port) ? raw.port : port,
        baseUrl,
        anthropicBaseUrl,
        panelUrl,
        apiKeyPreview: maskApiKey(apiKey),
        sources,
      },
      apiKey,
      apiKeyHash: apiKey ? sha256Hex(apiKey) : '',
    };
  }

  async function fetchInternalCatalog(
    plugin: DiscoveredPluginPanel,
    runtime: DaemonRuntimeFile,
  ): Promise<InternalModelCatalog | null> {
    if (!plugin.manifest.modelSync?.enabled) return null;
    const catalogEndpoint = plugin.manifest.modelSync.catalogEndpoint || '/internal/model-catalog';
    const tokenHeader = plugin.manifest.daemon.shutdown?.tokenHeader || 'X-WTQ-Internal-Token';
    const tokenField = plugin.manifest.daemon.shutdown?.tokenField || 'internalToken';
    const internalToken =
      typeof runtime[tokenField] === 'string'
        ? (runtime[tokenField] as string)
        : typeof runtime.internalToken === 'string'
          ? runtime.internalToken
          : '';

    // 1. Primary: GET /internal/model-catalog with internal token
    try {
      const headers: Record<string, string> = { accept: 'application/json' };
      if (internalToken) {
        headers[tokenHeader] = internalToken;
      }
      const res = await loopbackHttpRequest({
        port: runtime.port,
        method: 'GET',
        path: catalogEndpoint,
        headers,
        timeoutMs: 4000,
        maxResponseBytes: 4 * 1024 * 1024,
      });
      if (res.status === 200) {
        const parsed = JSON.parse(res.body.toString('utf8')) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object') {
          return normalizeInternalCatalog(parsed, runtime.port);
        }
      }
    } catch {
      // fall through to /invoke fallback
    }

    // 2. Fallback: POST /invoke { channel: gatewayInfoInvokeChannel || 'kitsune.gatewayInfo' }
    const invokeChannel = plugin.manifest.modelSync.gatewayInfoInvokeChannel || 'kitsune.gatewayInfo';
    try {
      const res = await loopbackHttpRequest({
        port: runtime.port,
        method: 'POST',
        path: '/invoke',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          origin: `http://127.0.0.1:${runtime.port}`,
          'sec-fetch-site': 'same-origin',
        },
        body: JSON.stringify({ channel: invokeChannel, payload: {} }),
        timeoutMs: 4000,
        maxResponseBytes: 4 * 1024 * 1024,
      });
      if (res.status !== 200) return null;
      const parsed = JSON.parse(res.body.toString('utf8')) as Record<string, unknown>;
      const info =
        parsed.result && typeof parsed.result === 'object'
          ? (parsed.result as Record<string, unknown>)
          : parsed;
      const normalized = normalizeInternalCatalog(info, runtime.port);

      // If fallback payload omitted per-source model lists, hydrate from GET /v1/models
      const hasAnyModels = normalized.publicCatalog.sources.some((s) => s.models.length > 0);
      if (!hasAnyModels && normalized.apiKey) {
        try {
          const modelsRes = await loopbackHttpRequest({
            port: runtime.port,
            method: 'GET',
            path: '/v1/models',
            headers: {
              accept: 'application/json',
              authorization: `Bearer ${normalized.apiKey}`,
            },
            timeoutMs: 4000,
            maxResponseBytes: 4 * 1024 * 1024,
          });
          if (modelsRes.status === 200) {
            const payload = JSON.parse(modelsRes.body.toString('utf8')) as { data?: unknown[] };
            const bySource = new Map<string, PluginPanelModelSource>();
            for (const src of normalized.publicCatalog.sources) {
              bySource.set(src.id, src);
            }
            for (const item of Array.isArray(payload.data) ? payload.data : []) {
              if (!item || typeof item !== 'object') continue;
              const rec = item as Record<string, unknown>;
              const fullId = typeof rec.id === 'string' ? rec.id.trim() : '';
              const slash = fullId.indexOf('/');
              if (slash <= 0) continue;
              const srcId = fullId.slice(0, slash);
              const nativeId = fullId.slice(slash + 1);
              let src = bySource.get(srcId);
              if (!src) {
                src = {
                  id: srcId,
                  label: srcId,
                  bound: true,
                  baseUrl: `http://127.0.0.1:${runtime.port}/${srcId}/v1`,
                  anthropicBaseUrl: `http://127.0.0.1:${runtime.port}/${srcId}`,
                  accountCount: 0,
                  activeAccountCount: 0,
                  models: [],
                };
                bySource.set(srcId, src);
                normalized.publicCatalog.sources.push(src);
              }
              const modelItem = normalizeModelItem(
                { ...rec, id: nativeId, prefixedId: fullId },
                src.id,
                src.label,
              );
              if (modelItem) src.models.push(modelItem);
            }
          }
        } catch {
          // keep sources without models
        }
      }
      return normalized;
    } catch {
      return null;
    }
  }

  // ---- Endpoint Drift Detection & Auto-Reconciliation ----

  function expectedProviderBaseUrl(
    binding: PersistedProviderBinding,
    catalog: PluginPanelModelCatalog,
  ): string | null {
    if (binding.mode === 'unified') {
      return binding.protocol === 'anthropic' ? catalog.anthropicBaseUrl : catalog.baseUrl;
    }
    const source = catalog.sources.find((s) => s.id === binding.sourceId);
    if (source) {
      return binding.protocol === 'anthropic' ? source.anthropicBaseUrl : source.baseUrl;
    }
    if (binding.sourceId && catalog.port) {
      return binding.protocol === 'anthropic'
        ? `http://127.0.0.1:${catalog.port}/${binding.sourceId}`
        : `http://127.0.0.1:${catalog.port}/${binding.sourceId}/v1`;
    }
    return null;
  }

  function detectEndpointDrifted(
    record: PersistedPluginSyncRecord | undefined,
    layer: LiveModelLayerSnapshot,
    catalog: InternalModelCatalog | null,
  ): boolean {
    if (!record || !catalog) return false;
    const liveProviders = record.managedProviderIds
      .map((id) => layer.providerById.get(id))
      .filter((p): p is LiveProviderRow => Boolean(p));
    if (liveProviders.length === 0) return false;

    if (record.lastApiKeyHash && catalog.apiKeyHash && record.lastApiKeyHash !== catalog.apiKeyHash) {
      return true;
    }

    const expectedTail = catalog.apiKey ? catalog.apiKey.slice(-4) : null;
    for (const lp of liveProviders) {
      if (expectedTail && lp.credential?.tail && lp.credential.tail !== expectedTail) {
        return true;
      }
      const binding = record.providers.find((b) => b.providerId === lp.id);
      if (binding) {
        const expectedUrl = expectedProviderBaseUrl(binding, catalog.publicCatalog);
        if (expectedUrl && normalizeUrlNoTrailingSlash(lp.baseURL) !== normalizeUrlNoTrailingSlash(expectedUrl)) {
          return true;
        }
      } else if (record.lastBaseUrl) {
        const expectedRoot =
          record.protocol === 'anthropic'
            ? catalog.publicCatalog.anthropicBaseUrl
            : catalog.publicCatalog.baseUrl;
        if (normalizeUrlNoTrailingSlash(lp.baseURL) !== normalizeUrlNoTrailingSlash(expectedRoot)) {
          return true;
        }
      }
    }
    return false;
  }

  async function reconcileDriftedProviders(
    plugin: DiscoveredPluginPanel,
    runtime: DaemonRuntimeFile,
  ): Promise<void> {
    if (!plugin.manifest.modelSync?.enabled || typeof atomRunner?.call !== 'function') return;
    const existingPromise = reconcilePromises.get(plugin.id);
    if (existingPromise) return existingPromise;

    const run = withPluginLock(plugin.id, async () => {
      const store = loadSyncStore();
      const record = store.plugins[plugin.id];
      if (!record || record.managedProviderIds.length === 0) return;

      const catalog = await fetchInternalCatalog(plugin, runtime);
      if (!catalog || !catalog.apiKey) return;

      const layer = await fetchModelLayerSafe();
      if (!detectEndpointDrifted(record, layer, catalog)) return;

      let updatedAny = false;
      const expectedTail = catalog.apiKey.slice(-4);

      for (const providerId of record.managedProviderIds) {
        const liveProvider = layer.providerById.get(providerId);
        if (!liveProvider) continue;
        const binding = record.providers.find((b) => b.providerId === providerId);
        const expectedUrl = binding
          ? expectedProviderBaseUrl(binding, catalog.publicCatalog)
          : record.protocol === 'anthropic'
            ? catalog.publicCatalog.anthropicBaseUrl
            : catalog.publicCatalog.baseUrl;
        if (!expectedUrl) continue;

        const urlDrifted = normalizeUrlNoTrailingSlash(liveProvider.baseURL) !== normalizeUrlNoTrailingSlash(expectedUrl);
        const keyDrifted =
          (Boolean(record.lastApiKeyHash) && record.lastApiKeyHash !== catalog.apiKeyHash) ||
          (Boolean(liveProvider.credential?.tail) && liveProvider.credential?.tail !== expectedTail);

        if (urlDrifted || keyDrifted) {
          await callAtom(
            'saveProvider',
            {
              id: providerId,
              baseURL: expectedUrl,
              apiKey: catalog.apiKey,
            },
            10_000,
          );
          if (binding) binding.baseURL = expectedUrl;
          updatedAny = true;
        }
      }

      if (updatedAny) {
        record.lastBaseUrl =
          record.protocol === 'anthropic'
            ? catalog.publicCatalog.anthropicBaseUrl
            : catalog.publicCatalog.baseUrl;
        record.lastApiKeyHash = catalog.apiKeyHash;
        store.plugins[plugin.id] = record;
        saveSyncStore(store);
        broadcastCatalogs();
        log(`auto-reconciled drifted synced provider endpoint(s) for ${plugin.id} -> port ${runtime.port}`);
      }
    }).catch((err) => {
      log(`auto-reconcile for ${plugin.id} failed: ${err instanceof Error ? err.message : String(err)}`);
    });

    reconcilePromises.set(plugin.id, run);
    try {
      await run;
    } finally {
      if (reconcilePromises.get(plugin.id) === run) {
        reconcilePromises.delete(plugin.id);
      }
    }
  }

  // ---- Daemon Lifecycle ----

  async function ensureRunning(
    pluginId: string,
    opts: { skipReconcile?: boolean } = {},
  ): Promise<RunningDaemonInfo> {
    const plugin = getDiscoveredPlugin(pluginId);
    if (!plugin) {
      throw new PluginPanelHttpError(404, `Plugin panel not found: ${pluginId}`);
    }
    if (!plugin.enabled) {
      throw new PluginPanelHttpError(403, `Plugin pack "${plugin.name}" is disabled`);
    }

    // 1. Fast reuse path: check runtime.json + /health
    const existing = await getAliveDaemon(plugin);
    if (existing) {
      lastErrors.delete(plugin.id);
      if (!opts.skipReconcile) {
        await reconcileDriftedProviders(plugin, existing.runtime);
      }
      return { ...existing, startedByUs: false };
    }

    // 2. Coalesce concurrent starts in-memory
    const inflight = startingPromises.get(plugin.id);
    if (inflight) return inflight;

    const startTask = (async (): Promise<RunningDaemonInfo> => {
      const timeoutMs = plugin.manifest.daemon.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
      const deadline = Date.now() + timeoutMs;
      const releaseLock = await acquireFileLock(plugin.lockFile, deadline);
      try {
        // Re-check inside lock (sibling MCP server may have just started it)
        const afterLock = await getAliveDaemon(plugin);
        if (afterLock) {
          lastErrors.delete(plugin.id);
          if (!opts.skipReconcile) {
            await reconcileDriftedProviders(plugin, afterLock.runtime);
          }
          return { ...afterLock, startedByUs: false };
        }

        const resolvedCmd = resolveDaemonCommand(plugin.manifest.daemon.command, env);
        const childState: {
          spawnErr: Error | null;
          exitedEarly: { code: number | null; signal: NodeJS.Signals | null } | null;
        } = {
          spawnErr: null,
          exitedEarly: null,
        };

        const child = spawn(resolvedCmd.command, plugin.expandedArgs, {
          cwd: plugin.installPath,
          env: resolvedCmd.env,
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        child.once('error', (err) => {
          childState.spawnErr = err;
        });
        child.once('exit', (code, signal) => {
          childState.exitedEarly = { code, signal };
        });
        child.unref();

        while (Date.now() < deadline) {
          if (childState.spawnErr) {
            throw new PluginPanelHttpError(
              500,
              `Failed to spawn daemon for ${plugin.id}: ${childState.spawnErr.message}`,
            );
          }
          const alive = await getAliveDaemon(plugin);
          if (alive) {
            startedByKitsune.add(plugin.id);
            lastErrors.delete(plugin.id);
            if (!opts.skipReconcile) {
              await reconcileDriftedProviders(plugin, alive.runtime);
            }
            return { ...alive, startedByUs: true };
          }
          if (childState.exitedEarly && childState.exitedEarly.code !== 0) {
            throw new PluginPanelHttpError(
              500,
              `Daemon for ${plugin.id} exited prematurely (code=${childState.exitedEarly.code}, signal=${childState.exitedEarly.signal})`,
            );
          }
          await sleep(startupPollIntervalMs);
        }

        throw new PluginPanelHttpError(
          504,
          `Daemon for ${plugin.id} did not become healthy within ${timeoutMs}ms`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        lastErrors.set(plugin.id, msg);
        throw err;
      } finally {
        releaseLock();
      }
    })();

    startingPromises.set(plugin.id, startTask);
    try {
      return await startTask;
    } finally {
      if (startingPromises.get(plugin.id) === startTask) {
        startingPromises.delete(plugin.id);
      }
    }
  }

  async function stopDaemon(pluginId: string): Promise<{ stopped: boolean; wasRunning: boolean }> {
    const plugin = getDiscoveredPlugin(pluginId) ?? knownPlugins.get(pluginId);
    if (!plugin) {
      return { stopped: true, wasRunning: false };
    }

    const alive = await getAliveDaemon(plugin);
    if (!alive) {
      startedByKitsune.delete(plugin.id);
      return { stopped: true, wasRunning: false };
    }

    const shutdown = plugin.manifest.daemon.shutdown;
    if (shutdown) {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json',
      };
      if (shutdown.tokenHeader && shutdown.tokenField) {
        const tokenVal = alive.runtime[shutdown.tokenField];
        if (typeof tokenVal === 'string' && tokenVal) {
          headers[shutdown.tokenHeader] = tokenVal;
        }
      }
      try {
        await loopbackHttpRequest({
          port: alive.port,
          method: (shutdown.method || 'POST').toUpperCase(),
          path: shutdown.path,
          headers,
          body: '{}',
          timeoutMs: shutdownTimeoutMs,
          maxResponseBytes: 64 * 1024,
        });
      } catch {
        // Daemon may close connection immediately while shutting down
      }

      const deadline = Date.now() + shutdownTimeoutMs;
      while (Date.now() < deadline) {
        await sleep(100);
        const still = await probeHealth(alive.port, plugin.manifest.daemon.health);
        if (!still) {
          startedByKitsune.delete(plugin.id);
          return { stopped: true, wasRunning: true };
        }
      }
    }

    startedByKitsune.delete(plugin.id);
    const stillAlive = await probeHealth(alive.port, plugin.manifest.daemon.health);
    return { stopped: !stillAlive, wasRunning: true };
  }

  // ---- Auto-Start, Reconciliation & Watcher ----

  async function reconcilePlugins(opts: { triggerAutoStart: boolean; initialBoot?: boolean }): Promise<void> {
    if (disposed) return;
    ensureWatcherAttached();

    const currentList = discoverPlugins();
    const currentById = new Map(currentList.map((p) => [p.id, p]));

    // 1. Stop daemons for plugins that were enabled and are now disabled or uninstalled
    for (const [prevId, wasEnabled] of lastKnownEnabled.entries()) {
      const cur = currentById.get(prevId);
      const nowEnabled = Boolean(cur?.enabled);
      if (wasEnabled && !nowEnabled) {
        const prevPlugin = cur ?? knownPlugins.get(prevId);
        if (prevPlugin && prevPlugin.manifest.daemon.stopOnDisable !== false) {
          stopDaemon(prevId).catch((err) => {
            log(`stopOnDisable(${prevId}) failed: ${err instanceof Error ? err.message : String(err)}`);
          });
        }
      }
    }

    // 2. Start daemons for newly enabled (or boot-time) plugins with autoStart === true
    if (opts.triggerAutoStart) {
      for (const plugin of currentList) {
        if (!plugin.enabled || !plugin.manifest.daemon.autoStart) continue;
        const wasEnabled = lastKnownEnabled.get(plugin.id) === true;
        if (opts.initialBoot || !wasEnabled) {
          ensureRunning(plugin.id).catch((err) => {
            log(`autoStart(${plugin.id}) failed: ${err instanceof Error ? err.message : String(err)}`);
          });
        }
      }
    }

    // 3. Snapshot current enabled states
    lastKnownEnabled.clear();
    for (const plugin of currentList) {
      lastKnownEnabled.set(plugin.id, plugin.enabled);
    }
  }

  function ensureWatcherAttached(): void {
    if (disposed || options.disableWatcher || watcher) return;
    if (!fs.existsSync(pluginsDir)) return;
    try {
      watcher = fs.watch(pluginsDir, { persistent: false }, () => {
        if (disposed) return;
        if (watchDebounceTimer) clearTimeout(watchDebounceTimer);
        watchDebounceTimer = setTimeout(() => {
          watchDebounceTimer = null;
          void reconcilePlugins({ triggerAutoStart: true });
        }, WATCHER_DEBOUNCE_MS);
        watchDebounceTimer.unref?.();
      });
      watcher.on('error', () => {
        try {
          watcher?.close();
        } catch {
          // ignore
        }
        watcher = null;
      });
    } catch {
      watcher = null;
    }
  }

  // Schedule deferred boot auto-start scan so Kitsune boot is never slowed down
  const autoStartDelay =
    options.autoStartDelayMs === undefined ? DEFAULT_AUTO_START_DELAY_MS : options.autoStartDelayMs;
  if (autoStartDelay !== false && autoStartDelay >= 0) {
    bootAutoStartTimer = setTimeout(() => {
      bootAutoStartTimer = null;
      void reconcilePlugins({ triggerAutoStart: true, initialBoot: true });
    }, autoStartDelay);
    bootAutoStartTimer.unref?.();
  } else {
    // Seed initial enabled snapshot without spawning daemons
    for (const plugin of discoverPlugins()) {
      lastKnownEnabled.set(plugin.id, plugin.enabled);
    }
    ensureWatcherAttached();
  }

  // ---- View Builders (Agents, Capacity, SyncState, Summary) ----

  async function listAgents(): Promise<PluginPanelAgentOption[]> {
    const byId = new Map<string, PluginPanelAgentOption>();
    const cards = host?.agentCards ?? host?.agents;
    if (Array.isArray(cards)) {
      for (const c of cards) {
        if (!c?.id || c.hidden || c.id === 'gui') continue;
        byId.set(c.id, {
          id: c.id,
          label: (c.label && c.label.trim()) || c.id,
          installed: Boolean(c.installed),
        });
      }
    }

    if (typeof host?.cliRows === 'function') {
      try {
        const rows = await host.cliRows(false);
        if (Array.isArray(rows)) {
          for (const r of rows) {
            if (!r?.id || r.id === 'gui') continue;
            const prev = byId.get(r.id);
            byId.set(r.id, {
              id: r.id,
              label: (r.label && r.label.trim()) || prev?.label || r.id,
              installed: r.installed !== undefined ? Boolean(r.installed) : Boolean(prev?.installed),
            });
          }
        }
      } catch {
        // ignore cliRows failures
      }
    }

    if (byId.size === 0) {
      const staticAgents = Array.isArray((fallbackAgentsCatalog as { agents?: unknown[] })?.agents)
        ? (fallbackAgentsCatalog as { agents: Array<{ id: string; label?: string }> }).agents
        : [];
      for (const a of staticAgents) {
        if (!a?.id || a.id === 'gui') continue;
        byId.set(a.id, {
          id: a.id,
          label: (a.label && a.label.trim()) || a.id,
          installed: false,
        });
      }
    }

    const list = [...byId.values()];
    list.sort((a, b) => {
      if (a.installed !== b.installed) return a.installed ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
    return list;
  }

  function computeSyncStateAndCapacity(
    plugin: DiscoveredPluginPanel,
    layer: LiveModelLayerSnapshot,
    catalog: InternalModelCatalog | null,
    store: PluginPanelSyncStoreFile = loadSyncStore(),
  ): { syncState: PluginPanelSyncState; capacity: PluginPanelProfileCapacity; syncSummary: PluginPanelSyncSummary } {
    const record = store.plugins[plugin.id];
    const supported = Boolean(plugin.manifest.modelSync?.enabled);
    const defaultProviderName =
      plugin.manifest.modelSync?.defaultProviderName || plugin.manifest.title;
    const defaultProtocol: PluginModelSyncProtocol =
      plugin.manifest.modelSync?.defaultProtocol || 'openai-compatible';

    const liveManagedProviderIds = (record?.managedProviderIds ?? []).filter((id) =>
      layer.providerById.has(id),
    );
    const liveManagedProfileIds = (record?.managedProfileIds ?? []).filter((id) =>
      layer.profileById.has(id),
    );
    const liveManagedProfileSet = new Set(liveManagedProfileIds);
    const connected = liveManagedProviderIds.length > 0;
    const endpointDrifted = detectEndpointDrifted(record, layer, catalog);

    const nonLiveProfiles = layer.profiles.filter((p) => !p.live);
    const totalProfilesNow = nonLiveProfiles.length;
    const managedProfilesNow = nonLiveProfiles.filter((p) => liveManagedProfileSet.has(p.id)).length;
    const remainingForPlugin = Math.max(0, MAX_KITSUNE_PROFILES - (totalProfilesNow - managedProfilesNow));

    const mode: PluginModelSyncMode = record?.mode ?? 'unified';
    const protocol: PluginModelSyncProtocol = record?.protocol ?? defaultProtocol;
    const providerName = record?.providerName || defaultProviderName;

    const syncState: PluginPanelSyncState = {
      connected,
      mode,
      protocol,
      providerName,
      selectedSources: record?.selectedSources ? [...record.selectedSources] : [],
      selectedModelKeys: record?.selectedModelKeys ? [...record.selectedModelKeys] : [],
      agents: record?.agents ? [...record.agents] : [],
      managedProviderIds: liveManagedProviderIds,
      managedProfileIds: liveManagedProfileIds,
      endpointDrifted,
      lastBaseUrl: record?.lastBaseUrl ?? null,
      lastSyncedAt: connected ? (record?.lastSyncedAt ?? null) : null,
    };

    const capacity: PluginPanelProfileCapacity = {
      maxProfiles: MAX_KITSUNE_PROFILES,
      totalProfilesNow,
      managedProfilesNow,
      remainingForPlugin,
    };

    const syncSummary: PluginPanelSyncSummary = {
      supported,
      connected,
      mode,
      protocol,
      providerName,
      syncedProviderCount: liveManagedProviderIds.length,
      syncedModelCount: liveManagedProfileIds.length,
      endpointDrifted,
      lastSyncedAt: syncState.lastSyncedAt,
    };

    return { syncState, capacity, syncSummary };
  }

  async function buildSummary(
    plugin: DiscoveredPluginPanel,
    layer: LiveModelLayerSnapshot,
    opts: {
      alive?: { runtime: DaemonRuntimeFile; health: Record<string, unknown>; port: number } | null;
      catalog?: InternalModelCatalog | null;
      store?: PluginPanelSyncStoreFile;
    } = {},
  ): Promise<{
    summary: PluginPanelSummary;
    catalog: InternalModelCatalog | null;
    syncState: PluginPanelSyncState;
    capacity: PluginPanelProfileCapacity;
  }> {
    const alive = opts.alive !== undefined ? opts.alive : await getAliveDaemon(plugin);
    const store = opts.store ?? loadSyncStore();
    let catalog = opts.catalog !== undefined ? opts.catalog : null;

    if (alive && opts.catalog === undefined && plugin.manifest.modelSync?.enabled) {
      // Only fetch full catalog on summary when connected (to accurately report endpointDrifted) or explicitly requested
      const rec = store.plugins[plugin.id];
      if (rec && rec.managedProviderIds.length > 0) {
        catalog = await fetchInternalCatalog(plugin, alive.runtime);
      }
    }

    const { syncState, capacity, syncSummary } = computeSyncStateAndCapacity(
      plugin,
      layer,
      catalog,
      store,
    );

    const lastError = lastErrors.get(plugin.id) ?? null;
    let daemonStatus: PluginPanelDaemonState;
    if (alive) {
      daemonStatus = 'running';
    } else if (startingPromises.has(plugin.id)) {
      daemonStatus = 'starting';
    } else if (lastError) {
      daemonStatus = 'error';
    } else {
      daemonStatus = 'stopped';
    }

    const health = alive?.health ?? {};
    const port = alive?.port ?? null;
    const ready = alive ? health.ready !== false : false;
    const totalAccounts =
      typeof health.totalAccounts === 'number' && Number.isFinite(health.totalAccounts)
        ? Math.max(0, Math.floor(health.totalAccounts))
        : catalog
          ? catalog.publicCatalog.sources.reduce((sum, s) => sum + s.accountCount, 0)
          : 0;
    const totalModels =
      typeof health.totalModels === 'number' && Number.isFinite(health.totalModels)
        ? Math.max(0, Math.floor(health.totalModels))
        : catalog
          ? catalog.publicCatalog.sources.reduce((sum, s) => sum + s.models.length, 0)
          : 0;

    const directPanelUrl = alive
      ? (typeof health.panelUrl === 'string' && health.panelUrl.trim()) ||
        (typeof alive.runtime.panelUrl === 'string' && alive.runtime.panelUrl.trim()) ||
        `http://127.0.0.1:${alive.port}${plugin.manifest.entry}`
      : null;

    const summary: PluginPanelSummary = {
      pluginId: plugin.id,
      name: plugin.name,
      version: plugin.version,
      enabled: plugin.enabled,
      installPath: plugin.installPath,
      title: plugin.manifest.title,
      subtitle: plugin.manifest.subtitle ?? '',
      daemonStatus,
      port,
      ready,
      totalAccounts,
      totalModels,
      directPanelUrl,
      lastError,
      modelSync: syncSummary,
    };

    return { summary, catalog, syncState, capacity };
  }

  function buildPanelPath(plugin: DiscoveredPluginPanel): string {
    return `/plugin-panel/${panelSessionToken}/${encodeURIComponent(plugin.id)}${plugin.manifest.entry}`;
  }

  // ---- API Endpoints Business Logic ----

  async function listPanels(): Promise<PluginPanelListResponse> {
    await reconcilePlugins({ triggerAutoStart: true });
    const plugins = discoverPlugins();
    const layer = await fetchModelLayerSafe();
    const store = loadSyncStore();
    const panels: PluginPanelSummary[] = [];
    for (const plugin of plugins) {
      const built = await buildSummary(plugin, layer, { store });
      panels.push(built.summary);
    }
    return { ok: true, panels };
  }

  async function openPanel(body: unknown): Promise<PluginPanelOpenResponse> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new PluginPanelHttpError(400, 'Request body must be a JSON object');
    }
    const raw = body as Record<string, unknown>;
    const pluginId = typeof raw.pluginId === 'string' ? raw.pluginId.trim() : '';
    if (!pluginId) {
      throw new PluginPanelHttpError(400, 'pluginId is required');
    }
    const startIfStopped = raw.startIfStopped !== false;

    const plugin = getDiscoveredPlugin(pluginId);
    if (!plugin) {
      throw new PluginPanelHttpError(404, `Plugin panel not found: ${pluginId}`);
    }

    let alive: { runtime: DaemonRuntimeFile; health: Record<string, unknown>; port: number } | null = null;
    if (plugin.enabled && startIfStopped) {
      const started = await ensureRunning(plugin.id);
      alive = { runtime: started.runtime, health: started.health, port: started.port };
    } else {
      alive = await getAliveDaemon(plugin);
    }

    const internalCatalog =
      alive && plugin.manifest.modelSync?.enabled
        ? await fetchInternalCatalog(plugin, alive.runtime)
        : null;
    const [layer, agents] = await Promise.all([fetchModelLayerSafe(), listAgents()]);
    const built = await buildSummary(plugin, layer, { alive, catalog: internalCatalog });

    return {
      ok: true,
      pluginId: plugin.id,
      panelPath: buildPanelPath(plugin),
      directPanelUrl: built.summary.directPanelUrl,
      summary: built.summary,
      catalog: internalCatalog?.publicCatalog ?? null,
      syncState: built.syncState,
      capacity: built.capacity,
      agents,
    };
  }

  async function controlDaemon(body: unknown): Promise<{ ok: true; summary: PluginPanelSummary }> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new PluginPanelHttpError(400, 'Request body must be a JSON object');
    }
    const raw = body as Record<string, unknown>;
    const pluginId = typeof raw.pluginId === 'string' ? raw.pluginId.trim() : '';
    const action = typeof raw.action === 'string' ? raw.action.trim() : '';
    if (!pluginId) {
      throw new PluginPanelHttpError(400, 'pluginId is required');
    }
    if (action !== 'start' && action !== 'stop' && action !== 'restart') {
      throw new PluginPanelHttpError(400, 'action must be one of: start, stop, restart');
    }

    const plugin = getDiscoveredPlugin(pluginId);
    if (!plugin) {
      throw new PluginPanelHttpError(404, `Plugin panel not found: ${pluginId}`);
    }

    let alive: { runtime: DaemonRuntimeFile; health: Record<string, unknown>; port: number } | null = null;
    if (action === 'start') {
      const res = await ensureRunning(plugin.id);
      alive = { runtime: res.runtime, health: res.health, port: res.port };
    } else if (action === 'stop') {
      await stopDaemon(plugin.id);
      alive = await getAliveDaemon(plugin);
    } else {
      await stopDaemon(plugin.id);
      const res = await ensureRunning(plugin.id);
      alive = { runtime: res.runtime, health: res.health, port: res.port };
    }

    const layer = await fetchModelLayerSafe();
    const built = await buildSummary(plugin, layer, { alive });
    return { ok: true, summary: built.summary };
  }

  async function getPluginModels(pluginIdRaw: string): Promise<PluginPanelModelsResponse> {
    const pluginId = String(pluginIdRaw ?? '').trim();
    if (!pluginId) {
      throw new PluginPanelHttpError(400, 'pluginId query parameter is required');
    }
    const plugin = getDiscoveredPlugin(pluginId);
    if (!plugin) {
      throw new PluginPanelHttpError(404, `Plugin panel not found: ${pluginId}`);
    }

    const alive = await getAliveDaemon(plugin);
    const internalCatalog =
      alive && plugin.manifest.modelSync?.enabled
        ? await fetchInternalCatalog(plugin, alive.runtime)
        : null;
    const [layer, agents] = await Promise.all([fetchModelLayerSafe(), listAgents()]);
    const built = await buildSummary(plugin, layer, { alive, catalog: internalCatalog });

    return {
      ok: true,
      pluginId: plugin.id,
      summary: built.summary,
      catalog: internalCatalog?.publicCatalog ?? null,
      syncState: built.syncState,
      capacity: built.capacity,
      agents,
    };
  }

  async function syncModels(body: unknown): Promise<PluginPanelSyncResponse> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new PluginPanelHttpError(400, 'Request body must be a JSON object');
    }
    const req = body as Partial<PluginPanelSyncRequest>;
    const pluginId = typeof req.pluginId === 'string' ? req.pluginId.trim() : '';
    if (!pluginId) {
      throw new PluginPanelHttpError(400, 'pluginId is required');
    }
    const mode: PluginModelSyncMode =
      req.mode === 'per-source' ? 'per-source' : req.mode === 'unified' ? 'unified' : ('' as PluginModelSyncMode);
    if (!mode) {
      throw new PluginPanelHttpError(400, 'mode must be "unified" or "per-source"');
    }
    const protocol: PluginModelSyncProtocol =
      req.protocol === 'anthropic'
        ? 'anthropic'
        : req.protocol === 'openai-compatible'
          ? 'openai-compatible'
          : ('' as PluginModelSyncProtocol);
    if (!protocol) {
      throw new PluginPanelHttpError(400, 'protocol must be "openai-compatible" or "anthropic"');
    }
    if (!Array.isArray(req.selectedModelKeys)) {
      throw new PluginPanelHttpError(400, 'selectedModelKeys must be an array');
    }
    const rawSelectedModelKeys = req.selectedModelKeys;

    return withPluginLock(pluginId, async () => {
      const plugin = getDiscoveredPlugin(pluginId);
      if (!plugin) {
        throw new PluginPanelHttpError(404, `Plugin panel not found: ${pluginId}`);
      }
      if (!plugin.enabled) {
        throw new PluginPanelHttpError(403, `Plugin pack "${plugin.name}" is disabled`);
      }
      const syncSpec = plugin.manifest.modelSync;
      if (!syncSpec?.enabled) {
        throw new PluginPanelHttpError(400, `Plugin pack "${plugin.name}" does not support model sync`);
      }
      if (mode === 'per-source' && syncSpec.supportsPerSource === false) {
        throw new PluginPanelHttpError(400, 'Per-source provider mode is not supported by this plugin');
      }
      if (protocol === 'anthropic' && syncSpec.supportsAnthropic === false) {
        throw new PluginPanelHttpError(400, 'Anthropic protocol mode is not supported by this plugin');
      }

      const running = await ensureRunning(plugin.id, { skipReconcile: true });
      const internalCatalog = await fetchInternalCatalog(plugin, running.runtime);
      if (!internalCatalog) {
        throw new PluginPanelHttpError(502, `Failed to load model catalog from ${plugin.name} daemon`);
      }
      if (!internalCatalog.apiKey) {
        throw new PluginPanelHttpError(502, `Gateway for ${plugin.name} did not expose an API key`);
      }

      const catalog = internalCatalog.publicCatalog;
      const sourceById = new Map(catalog.sources.map((s) => [s.id, s]));
      const modelByKey = new Map<string, PluginPanelModelItem>();
      for (const src of catalog.sources) {
        for (const m of src.models) {
          modelByKey.set(m.prefixedId, m);
        }
      }

      const selectedSourceList = Array.isArray(req.selectedSources)
        ? Array.from(new Set(req.selectedSources.map((s) => String(s ?? '').trim()).filter(Boolean)))
        : [];
      const selectedSourceSet = new Set(selectedSourceList);

      const dedupedKeys = Array.from(
        new Set(rawSelectedModelKeys.map((k) => String(k ?? '').trim()).filter(Boolean)),
      );
      const resolvedModels: PluginPanelModelItem[] = [];
      for (const key of dedupedKeys) {
        const item = modelByKey.get(key);
        if (!item) continue;
        if (selectedSourceSet.size > 0 && !selectedSourceSet.has(item.sourceId)) continue;
        resolvedModels.push(item);
      }

      if (resolvedModels.length === 0) {
        throw new PluginPanelHttpError(400, 'Please select at least one valid model to sync');
      }

      const targetAgents = Array.isArray(req.agents)
        ? Array.from(new Set(req.agents.map((a) => String(a ?? '').trim()).filter(Boolean)))
        : [];

      const store = loadSyncStore();
      const prevRecord = store.plugins[plugin.id];
      let layer = await fetchModelLayerSafe();
      const initialCap = computeSyncStateAndCapacity(plugin, layer, internalCatalog, store).capacity;

      if (resolvedModels.length > initialCap.remainingForPlugin) {
        throw new PluginPanelHttpError(
          400,
          `Selected ${resolvedModels.length} models exceeds remaining Kitsune profile limit (${initialCap.remainingForPlugin} available out of ${MAX_KITSUNE_PROFILES}). Deselect some models or remove unused profiles first.`,
        );
      }

      const baseProviderName = (
        (typeof req.providerName === 'string' && req.providerName.trim()) ||
        syncSpec.defaultProviderName ||
        plugin.manifest.title
      ).slice(0, 80);

      interface TargetProviderSpec {
        key: string;
        sourceId: string | null;
        name: string;
        kind: PluginModelSyncProtocol;
        baseURL: string;
        wireApi?: 'chat-completions';
      }

      const targetProviders: TargetProviderSpec[] = [];
      if (mode === 'unified') {
        targetProviders.push({
          key: 'unified',
          sourceId: null,
          name: baseProviderName,
          kind: protocol,
          baseURL: protocol === 'anthropic' ? catalog.anthropicBaseUrl : catalog.baseUrl,
          ...(protocol === 'openai-compatible' ? { wireApi: 'chat-completions' as const } : {}),
        });
      } else {
        const seenSources = new Set<string>();
        for (const m of resolvedModels) {
          if (seenSources.has(m.sourceId)) continue;
          seenSources.add(m.sourceId);
          const src = sourceById.get(m.sourceId);
          if (!src) continue;
          targetProviders.push({
            key: `source:${src.id}`,
            sourceId: src.id,
            name: `${baseProviderName} · ${src.label}`.slice(0, 80),
            kind: protocol,
            baseURL: protocol === 'anthropic' ? src.anthropicBaseUrl : src.baseUrl,
            ...(protocol === 'openai-compatible' ? { wireApi: 'chat-completions' as const } : {}),
          });
        }
      }

      // Match reusable managed providers (ONLY when `kind` also matches, because saveProvider update keeps `kind` fixed)
      const reusedProviderIdByKey = new Map<string, string>();
      const keptProviderIds = new Set<string>();
      for (const target of targetProviders) {
        const prevBinding = prevRecord?.providers.find((b) => {
          if (b.mode !== mode || b.sourceId !== target.sourceId) return false;
          const live = layer.providerById.get(b.providerId);
          return Boolean(live && live.kind === target.kind);
        });
        if (prevBinding) {
          reusedProviderIdByKey.set(target.key, prevBinding.providerId);
          keptProviderIds.add(prevBinding.providerId);
        }
      }

      // Build desired profile keys on kept providers to figure out which existing managed profiles are obsolete
      const desiredProfileLookupOnKept = new Set<string>();
      for (const m of resolvedModels) {
        const tKey = mode === 'unified' ? 'unified' : `source:${m.sourceId}`;
        const reusedId = reusedProviderIdByKey.get(tKey);
        if (reusedId) {
          const modelId = mode === 'unified' ? m.prefixedId : m.id;
          desiredProfileLookupOnKept.add(`${reusedId}::${modelId}`);
        }
      }

      const prevManagedProviderIds = (prevRecord?.managedProviderIds ?? []).filter((id) =>
        layer.providerById.has(id),
      );
      const obsoleteProviderIds = prevManagedProviderIds.filter((id) => !keptProviderIds.has(id));
      const obsoleteProviderSet = new Set(obsoleteProviderIds);

      // Collect obsolete managed profiles (including any profiles on obsolete providers) and remove FIRST to free cap space
      const obsoleteProfileIds: string[] = [];
      const seenObsoleteProfile = new Set<string>();
      for (const pid of prevRecord?.managedProfileIds ?? []) {
        const liveProf = layer.profileById.get(pid);
        if (!liveProf) continue;
        const onObsoleteProvider = obsoleteProviderSet.has(liveProf.providerId);
        const keptKey = `${liveProf.providerId}::${liveProf.modelId}`;
        if (onObsoleteProvider || !desiredProfileLookupOnKept.has(keptKey)) {
          if (!seenObsoleteProfile.has(pid)) {
            seenObsoleteProfile.add(pid);
            obsoleteProfileIds.push(pid);
          }
        }
      }
      // Also catch any remaining profiles attached to obsolete managed providers
      for (const p of layer.profiles) {
        if (!p.live && obsoleteProviderSet.has(p.providerId) && !seenObsoleteProfile.has(p.id)) {
          seenObsoleteProfile.add(p.id);
          obsoleteProfileIds.push(p.id);
        }
      }

      if (obsoleteProfileIds.length > 0) {
        const frames = await callAtom('removeProfiles', { ids: obsoleteProfileIds }, 15_000);
        const nextLayer = parseModelLayerFromFrames(frames);
        if (nextLayer) layer = nextLayer;
      }

      for (const obsoletePid of obsoleteProviderIds) {
        const frames = await callAtom('removeProvider', { id: obsoletePid }, 15_000);
        const nextLayer = parseModelLayerFromFrames(frames);
        if (nextLayer) layer = nextLayer;
      }

      // Upsert providers
      const providerIdByKey = new Map<string, string>();
      const nextProviderBindings: PersistedProviderBinding[] = [];

      for (const target of targetProviders) {
        const existingId = reusedProviderIdByKey.get(target.key);
        if (existingId && layer.providerById.has(existingId)) {
          const frames = await callAtom(
            'saveProvider',
            {
              id: existingId,
              kind: target.kind,
              name: target.name,
              baseURL: target.baseURL,
              apiKey: internalCatalog.apiKey,
              ...(target.wireApi ? { wireApi: target.wireApi } : {}),
            },
            15_000,
          );
          const nextLayer = parseModelLayerFromFrames(frames);
          if (nextLayer) layer = nextLayer;
          providerIdByKey.set(target.key, existingId);
          nextProviderBindings.push({
            providerId: existingId,
            mode,
            protocol: target.kind,
            sourceId: target.sourceId,
            baseURL: target.baseURL,
          });
        } else {
          const beforeIds = new Set(layer.providers.map((p) => p.id));
          const frames = await callAtom(
            'saveProvider',
            {
              kind: target.kind,
              name: target.name,
              baseURL: target.baseURL,
              apiKey: internalCatalog.apiKey,
              ...(target.wireApi ? { wireApi: target.wireApi } : {}),
            },
            15_000,
          );
          const nextLayer = parseModelLayerFromFrames(frames) ?? (await fetchModelLayerSafe());
          layer = nextLayer;

          const created =
            layer.providers.find((p) => !beforeIds.has(p.id)) ??
            layer.providers.find(
              (p) =>
                p.name === target.name &&
                p.kind === target.kind &&
                normalizeUrlNoTrailingSlash(p.baseURL) === normalizeUrlNoTrailingSlash(target.baseURL),
            );
          if (!created) {
            throw new PluginPanelHttpError(500, `Failed to determine created provider ID for ${target.name}`);
          }
          providerIdByKey.set(target.key, created.id);
          nextProviderBindings.push({
            providerId: created.id,
            mode,
            protocol: target.kind,
            sourceId: target.sourceId,
            baseURL: target.baseURL,
          });
        }
      }

      // Index existing live profiles on our target providers for in-place reuse
      const existingProfileByComposite = new Map<string, LiveProfileRow>();
      for (const p of layer.profiles) {
        if (p.live) continue;
        existingProfileByComposite.set(`${p.providerId}::${p.modelId}`, p);
      }

      // Upsert profiles
      const nextProfileBindings: PersistedProfileBinding[] = [];
      for (const model of resolvedModels) {
        const tKey = mode === 'unified' ? 'unified' : `source:${model.sourceId}`;
        const providerId = providerIdByKey.get(tKey);
        if (!providerId) continue;
        const modelId = mode === 'unified' ? model.prefixedId : model.id;
        const compositeKey = `${providerId}::${modelId}`;
        const existingProf = existingProfileByComposite.get(compositeKey);
        const profileArgs: Record<string, unknown> = {
          providerId,
          modelId,
          name: model.name || modelId,
          contextWindow: model.contextWindow ?? null,
          maxOutputTokens: model.maxTokens ?? null,
          agents: targetAgents.length > 0 ? targetAgents : null,
        };

        if (existingProf) {
          const frames = await callAtom(
            'saveProfile',
            { id: existingProf.id, ...profileArgs },
            15_000,
          );
          const nextLayer = parseModelLayerFromFrames(frames);
          if (nextLayer) layer = nextLayer;
          nextProfileBindings.push({
            profileId: existingProf.id,
            providerId,
            modelKey: model.prefixedId,
            modelId,
          });
        } else {
          const beforeProfIds = new Set(layer.profiles.map((p) => p.id));
          const frames = await callAtom('saveProfile', profileArgs, 15_000);
          const nextLayer = parseModelLayerFromFrames(frames) ?? (await fetchModelLayerSafe());
          layer = nextLayer;
          const createdProf =
            layer.profiles.find((p) => !beforeProfIds.has(p.id)) ??
            layer.profiles.find((p) => !p.live && p.providerId === providerId && p.modelId === modelId);
          if (!createdProf) {
            throw new PluginPanelHttpError(500, `Failed to determine created profile ID for ${modelId}`);
          }
          existingProfileByComposite.set(compositeKey, createdProf);
          nextProfileBindings.push({
            profileId: createdProf.id,
            providerId,
            modelKey: model.prefixedId,
            modelId,
          });
        }
      }

      const effectiveSelectedSources =
        selectedSourceList.length > 0
          ? selectedSourceList
          : Array.from(new Set(resolvedModels.map((m) => m.sourceId)));

      const nowIso = new Date().toISOString();
      const nextRecord: PersistedPluginSyncRecord = {
        pluginId: plugin.id,
        mode,
        protocol,
        providerName: baseProviderName,
        selectedSources: effectiveSelectedSources,
        selectedModelKeys: resolvedModels.map((m) => m.prefixedId),
        agents: targetAgents,
        providers: nextProviderBindings,
        profiles: nextProfileBindings,
        managedProviderIds: nextProviderBindings.map((b) => b.providerId),
        managedProfileIds: nextProfileBindings.map((b) => b.profileId),
        lastBaseUrl: protocol === 'anthropic' ? catalog.anthropicBaseUrl : catalog.baseUrl,
        lastApiKeyHash: internalCatalog.apiKeyHash,
        lastSyncedAt: nowIso,
      };
      store.plugins[plugin.id] = nextRecord;
      saveSyncStore(store);

      // Non-fatal provider validation so Kitsune caches wire capabilities immediately
      for (const b of nextProviderBindings) {
        try {
          await callAtom('validateProvider', { id: b.providerId }, 6000);
        } catch (err) {
          log(`validateProvider(${b.providerId}) non-fatal warning: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // Immediately refresh Settings -> Models and all open chat composers
      broadcastCatalogs();

      const built = await buildSummary(plugin, layer, {
        alive: { runtime: running.runtime, health: running.health, port: running.port },
        catalog: internalCatalog,
        store,
      });

      return {
        ok: true,
        pluginId: plugin.id,
        providerCount: nextProviderBindings.length,
        profileCount: nextProfileBindings.length,
        summary: built.summary,
        syncState: built.syncState,
        capacity: built.capacity,
      };
    });
  }

  async function disconnectModels(body: unknown): Promise<PluginPanelDisconnectResponse> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new PluginPanelHttpError(400, 'Request body must be a JSON object');
    }
    const raw = body as Record<string, unknown>;
    const pluginId = typeof raw.pluginId === 'string' ? raw.pluginId.trim() : '';
    if (!pluginId) {
      throw new PluginPanelHttpError(400, 'pluginId is required');
    }

    return withPluginLock(pluginId, async () => {
      const plugin = getDiscoveredPlugin(pluginId);
      if (!plugin) {
        throw new PluginPanelHttpError(404, `Plugin panel not found: ${pluginId}`);
      }

      const store = loadSyncStore();
      const record = store.plugins[plugin.id];
      let layer = await fetchModelLayerSafe();

      const providerIdsToRemove = (record?.managedProviderIds ?? []).filter((id) =>
        layer.providerById.has(id),
      );
      const providerIdSet = new Set(providerIdsToRemove);

      const profileIdSet = new Set<string>();
      for (const pid of record?.managedProfileIds ?? []) {
        if (layer.profileById.has(pid)) profileIdSet.add(pid);
      }
      for (const p of layer.profiles) {
        if (!p.live && providerIdSet.has(p.providerId)) {
          profileIdSet.add(p.id);
        }
      }
      const profileIdsToRemove = [...profileIdSet];

      if (profileIdsToRemove.length > 0) {
        const frames = await callAtom('removeProfiles', { ids: profileIdsToRemove }, 15_000);
        const nextLayer = parseModelLayerFromFrames(frames);
        if (nextLayer) layer = nextLayer;
      }

      for (const providerId of providerIdsToRemove) {
        const frames = await callAtom('removeProvider', { id: providerId }, 15_000);
        const nextLayer = parseModelLayerFromFrames(frames);
        if (nextLayer) layer = nextLayer;
      }

      delete store.plugins[plugin.id];
      saveSyncStore(store);

      broadcastCatalogs();

      const alive = await getAliveDaemon(plugin);
      const internalCatalog =
        alive && plugin.manifest.modelSync?.enabled
          ? await fetchInternalCatalog(plugin, alive.runtime)
          : null;
      const built = await buildSummary(plugin, layer, {
        alive,
        catalog: internalCatalog,
        store,
      });

      return {
        ok: true,
        pluginId: plugin.id,
        removedProviders: providerIdsToRemove.length,
        removedProfiles: profileIdsToRemove.length,
        summary: built.summary,
        syncState: built.syncState,
        capacity: built.capacity,
      };
    });
  }

  async function testPluginModel(body: unknown): Promise<PluginPanelTestResponse> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new PluginPanelHttpError(400, 'Request body must be a JSON object');
    }
    const req = body as Partial<PluginPanelTestRequest>;
    const pluginId = typeof req.pluginId === 'string' ? req.pluginId.trim() : '';
    if (!pluginId) {
      throw new PluginPanelHttpError(400, 'pluginId is required');
    }

    const plugin = getDiscoveredPlugin(pluginId);
    if (!plugin) {
      throw new PluginPanelHttpError(404, `Plugin panel not found: ${pluginId}`);
    }
    if (!plugin.enabled) {
      throw new PluginPanelHttpError(403, `Plugin pack "${plugin.name}" is disabled`);
    }

    const running = await ensureRunning(plugin.id);

    const store = loadSyncStore();
    const record = store.plugins[plugin.id];
    const layer = await fetchModelLayerSafe();

    let resolvedProviderId = typeof req.providerId === 'string' ? req.providerId.trim() : '';
    let resolvedModelId = typeof req.modelId === 'string' ? req.modelId.trim() : '';
    const requestedPrefixed = typeof req.prefixedModelId === 'string' ? req.prefixedModelId.trim() : '';

    if (!resolvedProviderId && record) {
      const liveBindings = record.profiles.filter(
        (b) => layer.providerById.has(b.providerId) && layer.profileById.has(b.profileId),
      );
      const matched =
        (requestedPrefixed &&
          liveBindings.find((b) => b.modelKey === requestedPrefixed || b.modelId === requestedPrefixed)) ||
        (resolvedModelId &&
          liveBindings.find((b) => b.modelId === resolvedModelId || b.modelKey === resolvedModelId)) ||
        liveBindings[0];
      if (matched) {
        resolvedProviderId = matched.providerId;
        resolvedModelId = matched.modelId;
      } else if (record.managedProviderIds.length > 0) {
        const firstLiveProv = record.managedProviderIds.find((id) => layer.providerById.has(id));
        if (firstLiveProv) {
          resolvedProviderId = firstLiveProv;
          if (!resolvedModelId) resolvedModelId = requestedPrefixed;
        }
      }
    }

    // 1. Primary path: test via Kitsune's native `testModel` atom (verifies sealed provider credentials + wire)
    if (resolvedProviderId && resolvedModelId && typeof atomRunner?.call === 'function') {
      const startedAt = Date.now();
      try {
        const frames = await callAtom(
          'testModel',
          { providerId: resolvedProviderId, modelId: resolvedModelId },
          30_000,
        );
        const testFrame = frames.find((f) => f && f.type === 'modelTest');
        if (testFrame) {
          return {
            ok: Boolean(testFrame.ok),
            latencyMs:
              typeof testFrame.latencyMs === 'number' && Number.isFinite(testFrame.latencyMs)
                ? Math.max(0, Math.round(testFrame.latencyMs))
                : Math.max(0, Date.now() - startedAt),
            modelId: (typeof testFrame.modelId === 'string' && testFrame.modelId) || resolvedModelId,
            ...(typeof testFrame.reply === 'string' ? { reply: testFrame.reply } : {}),
            ...(typeof testFrame.error === 'string' ? { error: testFrame.error } : {}),
            ...(typeof testFrame.diagnostic === 'string' ? { diagnostic: testFrame.diagnostic } : {}),
          };
        }
        return {
          ok: false,
          latencyMs: Math.max(0, Date.now() - startedAt),
          modelId: resolvedModelId,
          error: 'No modelTest result frame received from Kitsune runtime',
        };
      } catch (err) {
        return {
          ok: false,
          latencyMs: Math.max(0, Date.now() - startedAt),
          modelId: resolvedModelId,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    // 2. Fallback path (before user has synced): test directly against local gateway using internal apiKey
    const internalCatalog = await fetchInternalCatalog(plugin, running.runtime);
    const targetModel =
      requestedPrefixed ||
      resolvedModelId ||
      internalCatalog?.publicCatalog.sources.flatMap((s) => s.models)[0]?.prefixedId ||
      '';
    if (!internalCatalog?.apiKey || !targetModel) {
      throw new PluginPanelHttpError(
        400,
        'No synced or selectable model available to test. Sync models or add an account first.',
      );
    }

    const startedAt = Date.now();
    try {
      const res = await loopbackHttpRequest({
        port: running.port,
        method: 'POST',
        path: '/v1/chat/completions',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: `Bearer ${internalCatalog.apiKey}`,
        },
        body: JSON.stringify({
          model: targetModel,
          messages: [{ role: 'user', content: 'Reply with OK' }],
          max_tokens: 16,
          stream: false,
        }),
        timeoutMs: 25_000,
        maxResponseBytes: 512 * 1024,
      });
      const latencyMs = Math.max(0, Date.now() - startedAt);
      const rawText = res.body.toString('utf8');
      if (res.status >= 200 && res.status < 300) {
        let reply = '';
        try {
          const parsed = JSON.parse(rawText) as {
            choices?: Array<{ message?: { content?: string }; text?: string }>;
          };
          reply =
            parsed?.choices?.[0]?.message?.content?.trim() ||
            parsed?.choices?.[0]?.text?.trim() ||
            'OK';
        } catch {
          reply = rawText.slice(0, 120).trim() || 'OK';
        }
        return {
          ok: true,
          latencyMs,
          modelId: targetModel,
          reply: reply.slice(0, 240),
        };
      }
      let errMsg = `HTTP ${res.status}`;
      try {
        const parsed = JSON.parse(rawText) as { error?: { message?: string } | string };
        if (typeof parsed?.error === 'string') errMsg = parsed.error;
        else if (parsed?.error && typeof parsed.error.message === 'string') errMsg = parsed.error.message;
      } catch {
        if (rawText.trim()) errMsg = rawText.slice(0, 200).trim();
      }
      return {
        ok: false,
        latencyMs,
        modelId: targetModel,
        error: errMsg,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Math.max(0, Date.now() - startedAt),
        modelId: targetModel,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // ---- Reverse Proxy Handler (NON-`/api/*`) ----

  async function handleProxyRequest(c: PluginPanelRouteContext): Promise<Response> {
    const remoteAddr = c.env?.incoming?.socket?.remoteAddress;
    if (!isLoopbackRemoteAddress(remoteAddr)) {
      return new Response('Forbidden: loopback only', {
        status: 403,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    const rawReq = c.req.raw;
    const reqUrlStr = rawReq?.url ?? c.req.url ?? '';
    const method = (rawReq?.method ?? c.req.method ?? 'GET').toUpperCase();

    if (!ALLOWED_PROXY_METHODS.has(method)) {
      return new Response('Method Not Allowed', {
        status: 405,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(reqUrlStr, 'http://127.0.0.1');
    } catch {
      return new Response('Bad Request', {
        status: 400,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    const pathMatch = /^\/plugin-panel\/([^/]+)\/([^/]+)(\/.*)?$/.exec(parsedUrl.pathname);
    if (!pathMatch) {
      return new Response('Not Found', {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    const [, tokenParam, encodedIdParam, restSubpath = ''] = pathMatch;
    if (!timingSafeTokenEqual(tokenParam, panelSessionToken)) {
      return new Response('Forbidden: invalid session token', {
        status: 403,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    let pluginId: string;
    try {
      pluginId = decodeURIComponent(encodedIdParam);
    } catch {
      return new Response('Bad Request: invalid plugin ID encoding', {
        status: 400,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    const plugin = getDiscoveredPlugin(pluginId);
    if (!plugin) {
      return new Response('Not Found: plugin panel not installed', {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      });
    }
    if (!plugin.enabled) {
      return new Response('Forbidden: plugin pack is disabled', {
        status: 403,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    const readHeader = (name: string): string | undefined => {
      if (rawReq?.headers) return rawReq.headers.get(name) ?? undefined;
      return c.req.header?.(name);
    };

    // State-changing requests must come from Kitsune's own loopback origin (same-origin inside iframe)
    if (STATE_CHANGING_METHODS.has(method)) {
      const hostHeader = readHeader('host') ?? parsedUrl.host;
      let expectedPort = parsedUrl.port;
      if (!expectedPort && hostHeader) {
        const colonIdx = hostHeader.lastIndexOf(':');
        if (colonIdx > 0) expectedPort = hostHeader.slice(colonIdx + 1);
      }
      const originHeader = readHeader('origin');
      const secFetchSite = readHeader('sec-fetch-site');

      if (!isAllowedProxyOrigin(originHeader, expectedPort || undefined)) {
        return new Response('Forbidden: untrusted Origin', {
          status: 403,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
      if (!isAllowedProxySecFetchSite(secFetchSite)) {
        return new Response('Forbidden: cross-site request blocked', {
          status: 403,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
    }

    // Compute upstream path cleanly (empty subpath maps to manifest.entry)
    const upstreamPath = !restSubpath || restSubpath === '/' ? plugin.manifest.entry : restSubpath;
    let decodedSubpath: string;
    try {
      decodedSubpath = decodeURIComponent(upstreamPath);
    } catch {
      return new Response('Bad Request: invalid path encoding', {
        status: 400,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      });
    }
    if (!isSafePathRoute(decodedSubpath)) {
      return new Response('Bad Request: invalid path', {
        status: 400,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      });
    }
    const upstreamTarget = `${upstreamPath}${parsedUrl.search}`;

    // Ensure plugin daemon is running
    let running: RunningDaemonInfo;
    try {
      running = await ensureRunning(plugin.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return new Response(`Bad Gateway: ${msg}`, {
        status: 502,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    // Build sanitized upstream request headers (never forward cookies/host/origin/sec-fetch/auth)
    const upstreamHeaders: Record<string, string> = {
      host: `127.0.0.1:${running.port}`,
      origin: `http://127.0.0.1:${running.port}`,
      'sec-fetch-site': 'same-origin',
    };
    for (const hName of SAFE_FORWARDED_REQ_HEADERS) {
      const val = readHeader(hName);
      if (val !== undefined && val !== '') {
        upstreamHeaders[hName] = val;
      }
    }

    let reqBody: Buffer | null = null;
    if (STATE_CHANGING_METHODS.has(method)) {
      let arrBuf: ArrayBuffer;
      if (rawReq) {
        arrBuf = await rawReq.arrayBuffer();
      } else if (typeof c.req.arrayBuffer === 'function') {
        arrBuf = await c.req.arrayBuffer();
      } else {
        const txt = await c.req.text();
        reqBody = Buffer.from(txt, 'utf8');
        arrBuf = new ArrayBuffer(0);
      }
      if (reqBody === null) {
        reqBody = Buffer.from(arrBuf);
      }
      if (reqBody.byteLength > MAX_PROXY_REQUEST_BYTES) {
        return new Response('Payload Too Large', {
          status: 413,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
    }

    let upstreamRes: RawHttpResult;
    try {
      upstreamRes = await loopbackHttpRequest({
        port: running.port,
        method,
        path: upstreamTarget,
        headers: upstreamHeaders,
        body: reqBody,
        timeoutMs: PROXY_UPSTREAM_TIMEOUT_MS,
        maxResponseBytes: MAX_PROXY_RESPONSE_BYTES,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return new Response(`Bad Gateway: ${msg}`, {
        status: 502,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    const outHeaders = new Headers();
    const ct = upstreamRes.headers['content-type'];
    if (typeof ct === 'string' && ct) {
      outHeaders.set('content-type', ct);
    }
    const cc = upstreamRes.headers['cache-control'];
    outHeaders.set('cache-control', typeof cc === 'string' && cc ? cc : 'no-store');

    const etag = upstreamRes.headers.etag;
    if (typeof etag === 'string' && etag) {
      outHeaders.set('etag', etag);
    }

    // Rewrite upstream root-relative redirect Location so it stays inside the proxy prefix
    const loc = upstreamRes.headers.location;
    if (typeof loc === 'string' && loc.startsWith('/') && !loc.startsWith('//')) {
      outHeaders.set('location', `/plugin-panel/${panelSessionToken}/${encodeURIComponent(plugin.id)}${loc}`);
    }

    // Strip X-Frame-Options completely; strip ONLY `frame-ancestors` from CSP while preserving nonces & all other directives
    const rawCsp = upstreamRes.headers['content-security-policy'];
    const cspStr = Array.isArray(rawCsp) ? rawCsp.join('; ') : rawCsp;
    if (typeof cspStr === 'string' && cspStr.trim()) {
      const rewrittenCsp = stripFrameAncestorsCsp(cspStr);
      if (rewrittenCsp) {
        outHeaders.set('content-security-policy', rewrittenCsp);
      }
    }

    const isNullBodyStatus =
      upstreamRes.status === 204 || upstreamRes.status === 205 || upstreamRes.status === 304;
    return new Response(
      method === 'HEAD' || isNullBodyStatus ? null : new Uint8Array(upstreamRes.body),
      {
        status: upstreamRes.status,
        headers: outHeaders,
      },
    );
  }

  // ---- Lifecycle Disposal ----

  async function disposeAsync(): Promise<void> {
    disposed = true;
    if (bootAutoStartTimer) {
      clearTimeout(bootAutoStartTimer);
      bootAutoStartTimer = null;
    }
    if (watchDebounceTimer) {
      clearTimeout(watchDebounceTimer);
      watchDebounceTimer = null;
    }
    if (watcher) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
      watcher = null;
    }

    const toStop = [...startedByKitsune].filter((id) => {
      const p = knownPlugins.get(id);
      return !p || p.manifest.daemon.stopOnDisable !== false;
    });
    await Promise.allSettled(toStop.map((id) => stopDaemon(id)));
  }

  function dispose(): void {
    void disposeAsync().catch(() => {
      // ignore disposal errors
    });
  }

  return {
    panelSessionToken,
    syncStoreFile,
    discoverPlugins,
    ensureRunning,
    stopDaemon,
    listPanels,
    openPanel,
    controlDaemon,
    getPluginModels,
    syncModels,
    disconnectModels,
    testPluginModel,
    handleProxyRequest,
    reconcilePlugins,
    dispose,
    disposeAsync,
  };
}

export type PluginPanelsService = ReturnType<typeof createPluginPanelsService>;

// ============================================================================
// HTTP Route Mounting (7 `/api/plugin-panels/*` Routes + Non-`/api/*` Reverse Proxy)
// ============================================================================

async function readJsonBody<T = Record<string, unknown>>(c: PluginPanelRouteContext): Promise<T> {
  const raw = await c.req.text();
  if (!raw || !raw.trim()) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new PluginPanelHttpError(400, 'Request body must be valid JSON');
  }
}

export function mountPluginPanels(ctx: PluginPanelMountContext): {
  service: PluginPanelsService;
  dispose: () => void;
  disposeAsync: () => Promise<void>;
} {
  const service = createPluginPanelsService(ctx);
  const { app } = ctx;

  const wrap =
    (handler: (c: PluginPanelRouteContext) => Promise<unknown> | unknown) =>
    async (c: PluginPanelRouteContext) => {
      try {
        const payload = await handler(c);
        return c.json(payload, 200);
      } catch (err) {
        if (err instanceof PluginPanelHttpError) {
          return c.json({ ok: false, error: err.message }, err.status);
        }
        const msg = err instanceof Error ? err.message : String(err);
        ctx.log?.(`[plugin-panels] route error: ${msg}`);
        return c.json({ ok: false, error: msg }, 500);
      }
    };

  // 1. GET /api/plugin-panels
  app.get('/api/plugin-panels', wrap(() => service.listPanels()));

  // 2. POST /api/plugin-panels/open
  app.post(
    '/api/plugin-panels/open',
    wrap(async (c) => service.openPanel(await readJsonBody(c))),
  );

  // 3. POST /api/plugin-panels/daemon
  app.post(
    '/api/plugin-panels/daemon',
    wrap(async (c) => service.controlDaemon(await readJsonBody(c))),
  );

  // 4. GET /api/plugin-panels/models?pluginId=...
  app.get(
    '/api/plugin-panels/models',
    wrap((c) => service.getPluginModels(c.req.query('pluginId') ?? '')),
  );

  // 5. POST /api/plugin-panels/sync-models
  app.post(
    '/api/plugin-panels/sync-models',
    wrap(async (c) => service.syncModels(await readJsonBody(c))),
  );

  // 6. POST /api/plugin-panels/disconnect-models
  app.post(
    '/api/plugin-panels/disconnect-models',
    wrap(async (c) => service.disconnectModels(await readJsonBody(c))),
  );

  // 7. POST /api/plugin-panels/test-model
  app.post(
    '/api/plugin-panels/test-model',
    wrap(async (c) => service.testPluginModel(await readJsonBody(c))),
  );

  // Non-`/api/*` reverse proxy routes (authenticated by 256-bit per-session token in path)
  if (typeof app.all === 'function') {
    app.all('/plugin-panel/:sessionToken/:encodedId', (c) => service.handleProxyRequest(c));
    app.all('/plugin-panel/:sessionToken/:encodedId/*', (c) => service.handleProxyRequest(c));
  }

  return {
    service,
    dispose: () => service.dispose(),
    disposeAsync: () => service.disposeAsync(),
  };
}
