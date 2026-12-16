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
  PluginPanelAccountActionRequest,
  PluginPanelAccountActionResponse,
  PluginPanelAccountCheckin,
  PluginPanelAccountCreditPackage,
  PluginPanelAccountCredits,
  PluginPanelAccountEntry,
  PluginPanelAccountSourceBucket,
  PluginPanelAccountSourceSummary,
  PluginPanelAccountSummary,
  PluginPanelAccountsResponse,
  PluginPanelAccountsSnapshot,
  PluginPanelAgentOption,
  PluginPanelAutoSyncSkipReason,
  PluginPanelAutoSyncSpec,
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
  /** Override lockfile stale age threshold (ms, default 20000; clamped <= startupTimeoutMs). */
  lockStaleMs?: number;
  /** Override grace period after a daemon exits with code 0 before failing startup (ms, default 500). */
  codeZeroGraceMs?: number;
  /** Test-only override: allow proxy requests when socket `remoteAddress` is absent (default false, fail-closed). */
  allowMissingRemoteAddress?: boolean;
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
  dataDirEnvVar?: string;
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
  startedAt?: string;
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
  userDisconnected?: boolean;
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
const DEFAULT_CODE_ZERO_GRACE_MS = 500;
const DAEMON_BOOT_LOG_TAIL_CHARS = 800;
const WATCHER_DEBOUNCE_MS = 400;
const MAX_PROXY_REQUEST_BYTES = 4 * 1024 * 1024;
const MAX_PROXY_RESPONSE_BYTES = 16 * 1024 * 1024;
const PROXY_UPSTREAM_TIMEOUT_MS = 30_000;
const PROXY_INVOKE_TIMEOUT_MS = 120_000;
const ACCOUNTS_CACHE_TTL_MS = 10_000;
const ACCOUNTS_FETCH_TIMEOUT_MS = 3500;
const ACCOUNT_ACTION_TIMEOUT_MS = 15_000;
const DEFAULT_INTERNAL_TOKEN_HEADER = 'X-Kitsune-Internal-Token';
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
const SAFE_FORWARDED_RES_HEADERS = [
  'content-encoding',
  'content-disposition',
  'last-modified',
  'vary',
  'retry-after',
  'x-content-type-options',
] as const;
const DANGEROUS_NODE_LONG_FLAGS = new Set([
  '--eval',
  '--print',
  '--require',
  '--import',
  '--loader',
  '--experimental-loader',
  '--inspect',
  '--inspect-brk',
  '--inspect-port',
  '--inspect-wait',
  '--input-type',
  '--env-file',
  '--env-file-if-exists',
  '--conditions',
  '--preload',
]);
const DANGEROUS_NODE_SHORT_FLAGS = new Set(['e', 'p', 'r', 'C']);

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

function isPathInsideReal(rootDir: string, candidatePath: string): boolean {
  if (!isPathInside(rootDir, candidatePath)) return false;
  try {
    const resolvedRoot = fs.existsSync(rootDir) ? fs.realpathSync(rootDir) : path.resolve(rootDir);
    if (fs.existsSync(candidatePath)) {
      return isPathInside(resolvedRoot, fs.realpathSync(candidatePath));
    }
    // Walk up to the nearest existing ancestor so symlinked parent directories cannot escape rootDir.
    let probe = path.resolve(candidatePath);
    for (let i = 0; i < 64; i += 1) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
      if (fs.existsSync(probe)) {
        return isPathInside(resolvedRoot, fs.realpathSync(probe));
      }
    }
  } catch {
    return false;
  }
  return true;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

function toOptionalCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : null;
}

function normalizeAutoSyncSpec(
  spec: boolean | PluginPanelAutoSyncSpec | undefined,
): PluginPanelAutoSyncSpec & { enabled: boolean } {
  if (spec === true) return { enabled: true };
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return { enabled: false };
  return {
    ...spec,
    enabled: Boolean(spec.enabled),
  };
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

function decodePathIteratively(p: string, maxRounds = 5): string | null {
  let current = p;
  for (let i = 0; i < maxRounds; i += 1) {
    let next: string;
    try {
      next = decodeURIComponent(current);
    } catch {
      return null;
    }
    if (next === current) break;
    current = next;
  }
  return current;
}

function isSafePathRoute(p: unknown): p is string {
  if (typeof p !== 'string') return false;
  if (!p.startsWith('/') || p.startsWith('//')) return false;
  if (/[\0\r\n\\]/.test(p)) return false;
  let current = p;
  for (let round = 0; round <= 5; round += 1) {
    if (!current.startsWith('/') || current.startsWith('//')) return false;
    if (/[\0\r\n\\]/.test(current)) return false;
    const segments = current.split('/');
    if (segments.some((s) => s === '..')) return false;
    if (round === 5) break;
    let next: string;
    try {
      next = decodeURIComponent(current);
    } catch {
      return false;
    }
    if (next === current) break;
    current = next;
  }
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

function isLoopbackRemoteAddress(addr: string | undefined, allowMissing = false): boolean {
  if (!addr) return allowMissing;
  const trimmed = addr.trim().toLowerCase();
  if (!trimmed) return allowMissing;
  if (trimmed === '::1' || trimmed === '127.0.0.1') return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(trimmed)) return true;
  if (/^::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(trimmed)) return true;
  return false;
}

export function extractPortFromHostHeader(hostHeader: string | undefined): string {
  if (!hostHeader) return '';
  const trimmed = hostHeader.trim();
  if (!trimmed || /[\0\r\n/\\@\s]/.test(trimmed)) return '';
  try {
    const parsed = new URL(`http://${trimmed}`);
    return parsed.port;
  } catch {
    return '';
  }
}

/**
 * Validates that a client `Origin` header on a state-changing proxy request belongs to
 * Kitsune's own loopback HTTP server (`http://127.0.0.1:<port>`, `http://localhost:<port>`,
 * or `http://[::1]:<port>`).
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
  const rawHost = parsed.hostname.toLowerCase();
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') return false;
  if (expectedPort) {
    const originPort = parsed.port || '80';
    if (originPort !== expectedPort) return false;
  }
  return true;
}

export function sanitizeDaemonLoopbackUrl(
  raw: unknown,
  expectedPort: number,
  fallback: string,
  onReject?: (reason: string) => void,
): string {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    onReject?.(`invalid URL "${raw.trim()}"`);
    return fallback;
  }
  if (parsed.protocol !== 'http:' || parsed.username !== '' || parsed.password !== '') {
    onReject?.(`non-http or credentialed daemon URL "${parsed.origin}"`);
    return fallback;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost') {
    onReject?.(`non-loopback daemon URL host "${parsed.hostname}"`);
    return fallback;
  }
  const effectivePort = parsed.port ? Number(parsed.port) : 80;
  if (effectivePort !== expectedPort) {
    onReject?.(`daemon URL port ${effectivePort} does not match runtime port ${expectedPort}`);
    return fallback;
  }
  return parsed.toString().replace(/\/+$/, '') || parsed.origin;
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
 * Strips Kitsune-internal secret & runtime environment variables (`JAY_*`, `AGY_*`,
 * `COMPUTER_USE_*`, and Kitsune-injected `NODE_PATH`) before spawning a plugin daemon,
 * while preserving safe system env vars and any explicitly declared plugin env keys.
 */
export function scrubDaemonEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  opts: { preserveKeys?: string[]; isElectron?: boolean } = {},
): NodeJS.ProcessEnv {
  const preserveUpper = new Set(
    (opts.preserveKeys ?? []).map((k) => k.trim().toUpperCase()).filter(Boolean),
  );
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue;
    const upper = k.toUpperCase();
    if (preserveUpper.has(upper)) {
      out[k] = v;
      continue;
    }
    if (
      upper.startsWith('JAY_') ||
      upper.startsWith('AGY_') ||
      upper.startsWith('COMPUTER_USE_') ||
      upper === 'NODE_PATH' ||
      upper === 'ELECTRON_RUN_AS_NODE'
    ) {
      continue;
    }
    out[k] = v;
  }
  if (opts.isElectron) {
    out.ELECTRON_RUN_AS_NODE = '1';
  }
  return out;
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
  preserveEnvKeys?: string[],
): { command: string; env: NodeJS.ProcessEnv } {
  const normalized = String(command ?? '').trim().toLowerCase();
  if (normalized !== 'node') {
    throw new PluginPanelHttpError(400, `Unsupported daemon command "${command}": only "node" is permitted`);
  }
  const useElectron = Boolean(runtime.isElectron && runtime.execPath);
  const cleanEnv = scrubDaemonEnv(baseEnv, {
    preserveKeys: preserveEnvKeys,
    isElectron: useElectron,
  });
  if (useElectron && runtime.execPath) {
    return {
      command: runtime.execPath,
      env: cleanEnv,
    };
  }
  if (runtime.execPath) {
    const base = path.basename(runtime.execPath).toLowerCase();
    if (base === 'node' || base === 'node.exe') {
      return {
        command: runtime.execPath,
        env: cleanEnv,
      };
    }
  }
  return {
    command: 'node',
    env: cleanEnv,
  };
}

function isDangerousNodeFlag(arg: string): boolean {
  if (!arg.startsWith('-') || arg === '-' || arg === '--') return false;
  if (arg.startsWith('--')) {
    const eqIdx = arg.indexOf('=');
    const name = (eqIdx >= 0 ? arg.slice(0, eqIdx) : arg).toLowerCase();
    return DANGEROUS_NODE_LONG_FLAGS.has(name);
  }
  const body = arg.slice(1);
  const eqIdx = body.indexOf('=');
  const flagsPart = eqIdx >= 0 ? body.slice(0, eqIdx) : body;
  for (const ch of flagsPart) {
    if (DANGEROUS_NODE_SHORT_FLAGS.has(ch)) return true;
  }
  return false;
}

export function rewriteProxyLocation(
  rawLocation: string,
  proxyPrefix: string,
  upstreamPort: number,
  currentUpstreamPath: string,
): string | null {
  const loc = rawLocation.trim();
  if (!loc || /[\0\r\n]/.test(loc)) return null;
  if (loc.startsWith('//') || loc.startsWith('/\\') || loc.startsWith('\\')) return null;
  if (loc.startsWith('/')) {
    return `${proxyPrefix}${loc}`;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(loc)) {
    let parsed: URL;
    try {
      parsed = new URL(loc);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'http:' || parsed.username !== '' || parsed.password !== '') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost') return null;
    const effectivePort = parsed.port ? Number(parsed.port) : 80;
    if (effectivePort !== upstreamPort) return null;
    return `${proxyPrefix}${parsed.pathname}${parsed.search}${parsed.hash}`;
  }
  // Relative redirect (e.g. `./panel` or `../status`): resolve against upstream path
  try {
    const base = new URL(`http://127.0.0.1:${upstreamPort}${currentUpstreamPath.startsWith('/') ? currentUpstreamPath : '/'}`);
    const resolved = new URL(loc, base);
    if (resolved.origin !== base.origin) return null;
    return `${proxyPrefix}${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return null;
  }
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
  let foundScript = false;
  let endOfNodeFlags = false;
  for (const rawArg of d.args) {
    if (typeof rawArg !== 'string' || !rawArg.trim() || /[\0\r\n]/.test(rawArg)) return null;
    args.push(rawArg);
    const usesRoot = rawArg.includes('${CLAUDE_PLUGIN_ROOT}');
    const expanded = rawArg.replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, installPath);

    if (!foundScript) {
      if (!endOfNodeFlags && expanded === '--') {
        endOfNodeFlags = true;
        expandedArgs.push(expanded);
        continue;
      }
      if (!endOfNodeFlags && expanded.startsWith('-')) {
        if (isDangerousNodeFlag(expanded)) {
          return null;
        }
        if (usesRoot) {
          const eqIdx = expanded.indexOf('=');
          if (eqIdx > 0) {
            const valPart = expanded.slice(eqIdx + 1);
            if (!isPathInsideReal(installPath, path.resolve(installPath, valPart))) {
              return null;
            }
          }
        }
        expandedArgs.push(expanded);
        continue;
      }
      // First positional argument is the script entrypoint executed by Node: MUST resolve inside installPath.
      const resolvedScript = path.resolve(installPath, expanded);
      if (!isPathInsideReal(installPath, resolvedScript)) {
        return null;
      }
      foundScript = true;
      expandedArgs.push(resolvedScript);
      continue;
    }

    if (usesRoot) {
      const resolvedArg = path.resolve(installPath, expanded);
      if (!isPathInsideReal(installPath, resolvedArg)) {
        return null;
      }
      expandedArgs.push(resolvedArg);
    } else {
      expandedArgs.push(expanded);
    }
  }
  if (!foundScript) return null;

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
      typeof s.tokenHeader === 'string' && s.tokenHeader.trim()
        ? s.tokenHeader.trim()
        : DEFAULT_INTERNAL_TOKEN_HEADER;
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
    const accountsEndpoint =
      typeof ms.accountsEndpoint === 'string' && ms.accountsEndpoint.trim()
        ? ms.accountsEndpoint.trim()
        : undefined;
    if (accountsEndpoint && !isSafePathRoute(accountsEndpoint)) return null;
    const accountActionEndpoint =
      typeof ms.accountActionEndpoint === 'string' && ms.accountActionEndpoint.trim()
        ? ms.accountActionEndpoint.trim()
        : undefined;
    if (accountActionEndpoint && !isSafePathRoute(accountActionEndpoint)) return null;
    const gatewayInfoInvokeChannel =
      typeof ms.gatewayInfoInvokeChannel === 'string' && ms.gatewayInfoInvokeChannel.trim()
        ? ms.gatewayInfoInvokeChannel.trim()
        : undefined;
    let wireApi: string | undefined;
    if (ms.wireApi !== undefined) {
      if (typeof ms.wireApi !== 'string' || !ms.wireApi.trim() || /[\0\r\n]/.test(ms.wireApi)) {
        return null;
      }
      wireApi = ms.wireApi.trim();
    }
    let autoSync: PluginPanelAutoSyncSpec | undefined;
    if (ms.autoSync !== undefined) {
      if (typeof ms.autoSync === 'boolean') {
        autoSync = { enabled: ms.autoSync };
      } else if (ms.autoSync && typeof ms.autoSync === 'object' && !Array.isArray(ms.autoSync)) {
        const asObj = ms.autoSync as Record<string, unknown>;
        const asEnabled = asObj.enabled === undefined ? true : Boolean(asObj.enabled);
        let asMode: PluginModelSyncMode | undefined;
        if (asObj.mode !== undefined) {
          if (asObj.mode !== 'unified' && asObj.mode !== 'per-source') return null;
          asMode = asObj.mode;
        }
        let asProtocol: PluginModelSyncProtocol | undefined;
        if (asObj.protocol !== undefined) {
          if (asObj.protocol !== 'openai-compatible' && asObj.protocol !== 'anthropic') return null;
          asProtocol = asObj.protocol;
        }
        let asMax: number | undefined;
        if (asObj.maxInitialModels !== undefined) {
          if (typeof asObj.maxInitialModels !== 'number' || !Number.isFinite(asObj.maxInitialModels)) {
            return null;
          }
          asMax = Math.max(1, Math.min(MAX_KITSUNE_PROFILES, Math.floor(asObj.maxInitialModels)));
        }
        let asAgents: string[] | undefined;
        if (asObj.agents !== undefined) {
          if (!Array.isArray(asObj.agents)) return null;
          asAgents = Array.from(
            new Set(asObj.agents.filter((a): a is string => typeof a === 'string').map((a) => a.trim()).filter(Boolean)),
          );
        }
        autoSync = {
          enabled: asEnabled,
          ...(asMode ? { mode: asMode } : {}),
          ...(asProtocol ? { protocol: asProtocol } : {}),
          ...(asMax !== undefined ? { maxInitialModels: asMax } : {}),
          ...(asAgents ? { agents: asAgents } : {}),
        };
      } else {
        return null;
      }
    }
    modelSync = {
      enabled,
      defaultProviderName:
        typeof ms.defaultProviderName === 'string' && ms.defaultProviderName.trim()
          ? ms.defaultProviderName.trim()
          : title,
      defaultProtocol,
      ...(catalogEndpoint ? { catalogEndpoint } : {}),
      ...(accountsEndpoint ? { accountsEndpoint } : {}),
      ...(accountActionEndpoint ? { accountActionEndpoint } : {}),
      ...(gatewayInfoInvokeChannel ? { gatewayInfoInvokeChannel } : {}),
      supportsPerSource: ms.supportsPerSource !== false,
      supportsAnthropic: ms.supportsAnthropic !== false,
      ...(autoSync !== undefined ? { autoSync } : {}),
      ...(wireApi ? { wireApi } : {}),
    };
  }

  const stopOnDisable = d.stopOnDisable !== false;
  const stopOnExit = d.stopOnExit !== undefined ? Boolean(d.stopOnExit) : stopOnDisable;

  const manifest: PluginPanelManifest = {
    schemaVersion: 1,
    title,
    ...(subtitle ? { subtitle } : {}),
    entry,
    daemon: {
      command: 'node',
      args,
      autoStart: Boolean(d.autoStart),
      stopOnDisable,
      stopOnExit,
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

interface LoopbackStreamResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  isSse: boolean;
  stream: ReadableStream<Uint8Array>;
}

function openLoopbackProxyRequest(opts: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: Buffer | null;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<LoopbackStreamResult | RawHttpResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(new Error('Client aborted request'));
      return;
    }
    const bodyBuf = opts.body ?? null;
    const reqHeaders: Record<string, string> = {
      host: `127.0.0.1:${opts.port}`,
      ...(opts.headers ?? {}),
    };
    if (bodyBuf !== null && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-length')) {
      reqHeaders['content-length'] = String(bodyBuf.byteLength);
    }

    let settled = false;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: opts.port,
        method: opts.method,
        path: opts.path,
        headers: reqHeaders,
        timeout: opts.timeoutMs,
      },
      (res) => {
        const ct = typeof res.headers['content-type'] === 'string' ? res.headers['content-type'].toLowerCase() : '';
        if (ct.includes('text/event-stream')) {
          // Exempt SSE streaming responses from the fixed request timeout.
          req.setTimeout(0);
          res.setTimeout?.(0);
          let streamClosed = false;
          const cleanupAbort = () => {
            if (opts.signal) opts.signal.removeEventListener('abort', onClientAbort);
          };
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              res.on('data', (chunk: Buffer) => {
                if (streamClosed) return;
                try {
                  controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
                } catch {
                  streamClosed = true;
                  cleanupAbort();
                  req.destroy();
                }
              });
              res.on('end', () => {
                if (streamClosed) return;
                streamClosed = true;
                cleanupAbort();
                try {
                  controller.close();
                } catch {
                  // already closed
                }
              });
              res.on('error', (err) => {
                if (streamClosed) return;
                streamClosed = true;
                cleanupAbort();
                try {
                  controller.error(err);
                } catch {
                  // already closed
                }
              });
              res.on('close', () => {
                if (streamClosed) return;
                streamClosed = true;
                cleanupAbort();
                try {
                  controller.close();
                } catch {
                  // already closed
                }
              });
            },
            cancel() {
              streamClosed = true;
              cleanupAbort();
              req.destroy();
            },
          });
          settled = true;
          resolve({
            status: res.statusCode ?? 200,
            headers: res.headers,
            isSse: true,
            stream,
          });
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.byteLength;
          if (totalBytes > MAX_PROXY_RESPONSE_BYTES) {
            req.destroy(new Error(`Upstream response exceeded ${MAX_PROXY_RESPONSE_BYTES} bytes`));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (opts.signal) opts.signal.removeEventListener('abort', onClientAbort);
          if (settled) return;
          settled = true;
          resolve({
            status: res.statusCode ?? 502,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
        res.on('error', (err) => {
          if (opts.signal) opts.signal.removeEventListener('abort', onClientAbort);
          if (settled) return;
          settled = true;
          reject(err);
        });
      },
    );

    const onClientAbort = () => {
      req.destroy(new Error('Client aborted request'));
    };
    opts.signal?.addEventListener('abort', onClientAbort, { once: true });

    req.on('timeout', () => {
      req.destroy(new Error(`Loopback request timed out after ${opts.timeoutMs}ms`));
    });
    req.on('error', (err) => {
      if (opts.signal) opts.signal.removeEventListener('abort', onClientAbort);
      if (settled) return;
      settled = true;
      reject(err);
    });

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
  const codeZeroGraceMs = options.codeZeroGraceMs ?? DEFAULT_CODE_ZERO_GRACE_MS;
  const allowMissingRemoteAddress = Boolean(options.allowMissingRemoteAddress);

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
  const stopRequested = new Set<string>();
  const lastErrors = new Map<string, string | null>();
  const accountsCache = new Map<string, { snapshot: PluginPanelAccountsSnapshot; fetchedAt: number }>();
  const accountsInflight = new Map<string, Promise<PluginPanelAccountsSnapshot | null>>();
  let atomQueue: Promise<unknown> = Promise.resolve();
  const pluginLocks = new Map<string, Promise<unknown>>();

  function invalidateAccountsCache(pluginId?: string): void {
    if (pluginId) {
      accountsCache.delete(pluginId);
      accountsInflight.delete(pluginId);
    } else {
      accountsCache.clear();
      accountsInflight.clear();
    }
  }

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

  function readInstalledPlugins(): { rows: InstalledPluginRow[]; readable: boolean } {
    let raw: string;
    try {
      raw = fs.readFileSync(installedFile, 'utf8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') return { rows: [], readable: true };
      log(`installed.json temporarily unreadable (${code ?? 'IO'}): ${err instanceof Error ? err.message : String(err)}`);
      return { rows: [], readable: false };
    }
    if (!raw.trim()) {
      log('installed.json is temporarily empty; skipping discovery snapshot');
      return { rows: [], readable: false };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      log(`installed.json JSON parse error (transient write?): ${err instanceof Error ? err.message : String(err)}`);
      return { rows: [], readable: false };
    }
    if (!parsed || typeof parsed !== 'object') {
      return { rows: [], readable: false };
    }
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { plugins?: unknown[] }).plugins)
        ? (parsed as { plugins: unknown[] }).plugins
        : null;
    if (!list) return { rows: [], readable: false };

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
    return { rows, readable: true };
  }

  function discoverPluginsInternal(): { plugins: DiscoveredPluginPanel[]; readable: boolean } {
    const { rows, readable } = readInstalledPlugins();
    if (!readable) return { plugins: [], readable: false };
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
        ...(validated.manifest.daemon.discovery.dataDir.env
          ? { dataDirEnvVar: validated.manifest.daemon.discovery.dataDir.env }
          : {}),
        runtimeFile: path.join(dataDir, validated.manifest.daemon.discovery.runtimeFile),
        lockFile: path.join(dataDir, validated.manifest.daemon.discovery.lockFile || 'daemon-start.lock'),
        expandedArgs: validated.expandedArgs,
      };
      out.push(discovered);
      knownPlugins.set(discovered.id, discovered);
    }
    return { plugins: out, readable: true };
  }

  function discoverPlugins(): DiscoveredPluginPanel[] {
    return discoverPluginsInternal().plugins;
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
    if (typeof runtime.pid === 'number' && !isPidAlive(runtime.pid)) {
      return null;
    }
    const health = await probeHealth(runtime.port, plugin.manifest.daemon.health);
    if (!health) return null;
    if (
      typeof health.pid === 'number' &&
      Number.isInteger(health.pid) &&
      typeof runtime.pid === 'number' &&
      health.pid !== runtime.pid
    ) {
      return null;
    }
    return { runtime, health, port: runtime.port };
  }

  async function acquireFileLock(
    lockFilePath: string,
    deadlineMs: number,
    effectiveStaleMs = lockStaleMs,
  ): Promise<() => void> {
    fs.mkdirSync(path.dirname(lockFilePath), { recursive: true });
    const lockId = crypto.randomBytes(12).toString('hex');
    for (;;) {
      try {
        const fd = fs.openSync(lockFilePath, 'wx', 0o600);
        try {
          fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now(), owner: 'kitsune', lockId }));
        } finally {
          fs.closeSync(fd);
        }
        return () => {
          try {
            const current = safeReadJson<{ lockId?: unknown }>(lockFilePath);
            if (current && current.lockId === lockId) {
              fs.unlinkSync(lockFilePath);
            }
          } catch {
            // already removed or owned by another holder
          }
        };
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'EEXIST') throw err;
        let isStale = false;
        let disappeared = false;
        try {
          const stat = fs.statSync(lockFilePath);
          const existing = safeReadJson<{ pid?: unknown }>(lockFilePath);
          const ownerPid =
            typeof existing?.pid === 'number' && Number.isInteger(existing.pid) && existing.pid > 0
              ? existing.pid
              : null;
          if (ownerPid !== null && ownerPid !== process.pid && !isPidAlive(ownerPid)) {
            isStale = true;
          } else if (Date.now() - stat.mtimeMs > effectiveStaleMs) {
            isStale = true;
          }
        } catch (statErr) {
          if ((statErr as NodeJS.ErrnoException)?.code === 'ENOENT') {
            disappeared = true;
          }
        }
        if (disappeared) {
          continue;
        }
        if (isStale) {
          try {
            fs.unlinkSync(lockFilePath);
            continue;
          } catch {
            // Windows EPERM/EBUSY or concurrent removal — sleep before retrying (no busy spin).
          }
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

  async function fetchModelLayerStrict(): Promise<LiveModelLayerSnapshot> {
    if (typeof atomRunner?.call !== 'function') {
      throw new PluginPanelHttpError(503, 'Kitsune atomRunner is unavailable');
    }
    const frames = await callAtom('getModelLayer', {}, 10_000);
    const parsed = parseModelLayerFromFrames(frames);
    if (!parsed) {
      throw new PluginPanelHttpError(502, 'Kitsune runtime returned no modelLayer frame');
    }
    return parsed;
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
      return await fetchModelLayerStrict();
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
    const prefix = `${sourceId}/`;
    const nativeId = id.startsWith(prefix) ? id.slice(prefix.length) : id;
    const prefixedId =
      typeof raw.prefixedId === 'string' && raw.prefixedId.trim()
        ? raw.prefixedId.trim()
        : id.startsWith(prefix)
          ? id
          : `${prefix}${id}`;
    const name =
      (typeof raw.name === 'string' && raw.name.trim()) ||
      (typeof raw.displayName === 'string' && raw.displayName.trim()) ||
      nativeId;
    const ctxRaw = raw.contextWindow ?? raw.context_window;
    const maxRaw = raw.maxTokens ?? raw.max_tokens ?? raw.maxOutputTokens;
    const imgRaw = raw.supportsImages ?? raw.supports_images;
    const thinkRaw = raw.thinkingLevels ?? raw.thinking_levels;
    const defaultThinkRaw = raw.defaultThinkingLevel ?? raw.default_thinking_level;
    const defaultThinkingLevel =
      typeof defaultThinkRaw === 'string' && defaultThinkRaw.trim() ? defaultThinkRaw.trim() : null;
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
      ...(defaultThinkingLevel !== null ? { defaultThinkingLevel } : {}),
    };
  }

  function normalizeAccountSummary(raw: unknown): PluginPanelAccountSummary | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    const total = toOptionalCount(obj.total);
    const active = toOptionalCount(obj.active);
    const expired = toOptionalCount(obj.expired);
    const cooling = toOptionalCount(obj.cooling);
    if (total === null && active === null && expired === null && cooling === null) return null;
    const bySource: PluginPanelAccountSourceSummary[] = [];
    if (Array.isArray(obj.bySource)) {
      for (const entry of obj.bySource) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const rec = entry as Record<string, unknown>;
        const id = typeof rec.id === 'string' ? rec.id.trim() : '';
        if (!id) continue;
        const label = (typeof rec.label === 'string' && rec.label.trim()) || id;
        const lastError =
          typeof rec.lastError === 'string' && rec.lastError.trim() ? rec.lastError.trim() : null;
        bySource.push({
          id,
          label,
          enabled: rec.enabled !== false,
          total: toOptionalCount(rec.total) ?? 0,
          active: toOptionalCount(rec.active) ?? 0,
          expired: toOptionalCount(rec.expired) ?? 0,
          cooling: toOptionalCount(rec.cooling) ?? 0,
          ...(lastError !== null ? { lastError } : {}),
        });
      }
    }
    return {
      total: total ?? bySource.reduce((sum, s) => sum + s.total, 0),
      active: active ?? bySource.reduce((sum, s) => sum + s.active, 0),
      expired: expired ?? bySource.reduce((sum, s) => sum + s.expired, 0),
      cooling: cooling ?? bySource.reduce((sum, s) => sum + s.cooling, 0),
      bySource,
    };
  }

  function normalizeInternalCatalog(
    raw: Record<string, unknown>,
    port: number,
    fallbackEntry = '/panel',
  ): InternalModelCatalog {
    const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '';
    const onRejectUrl = (reason: string) => log(`rejected unsafe daemon catalog URL: ${reason}`);
    const baseUrl = sanitizeDaemonLoopbackUrl(raw.baseUrl, port, `http://127.0.0.1:${port}/v1`, onRejectUrl);
    const anthropicBaseUrl = sanitizeDaemonLoopbackUrl(
      raw.anthropicBaseUrl,
      port,
      `http://127.0.0.1:${port}`,
      onRejectUrl,
    );
    const panelUrl = sanitizeDaemonLoopbackUrl(
      raw.panelUrl,
      port,
      `http://127.0.0.1:${port}${fallbackEntry}`,
      onRejectUrl,
    );
    const accountSummary = normalizeAccountSummary(raw.accountSummary);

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
      const srcBaseUrl = sanitizeDaemonLoopbackUrl(
        rec.baseUrl,
        port,
        `http://127.0.0.1:${port}/${id}/v1`,
        onRejectUrl,
      );
      const srcAnthropicUrl = sanitizeDaemonLoopbackUrl(
        rec.anthropicBaseUrl,
        port,
        `http://127.0.0.1:${port}/${id}`,
        onRejectUrl,
      );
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
        ...(accountSummary ? { accountSummary } : {}),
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
    const tokenHeader = plugin.manifest.daemon.shutdown?.tokenHeader || DEFAULT_INTERNAL_TOKEN_HEADER;
    const tokenField = plugin.manifest.daemon.shutdown?.tokenField || 'internalToken';
    const internalToken =
      typeof runtime[tokenField] === 'string'
        ? (runtime[tokenField] as string)
        : typeof runtime.internalToken === 'string'
          ? runtime.internalToken
          : '';

    // 1. Primary: GET /internal/model-catalog with internal token
    let allowInvokeFallback = false;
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
          return normalizeInternalCatalog(parsed, runtime.port, plugin.manifest.entry);
        }
        return null;
      }
      if (res.status === 404 || res.status === 405 || res.status === 501) {
        allowInvokeFallback = true;
      } else {
        log(`catalog endpoint ${catalogEndpoint} for ${plugin.id} returned HTTP ${res.status}`);
        return null;
      }
    } catch (err) {
      log(`catalog endpoint ${catalogEndpoint} for ${plugin.id} failed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }

    if (!allowInvokeFallback) return null;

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
      const normalized = normalizeInternalCatalog(info, runtime.port, plugin.manifest.entry);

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

      const layer = await fetchModelLayerStrict();
      if (!detectEndpointDrifted(record, layer, catalog)) return;

      const updatedProviderIds: string[] = [];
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
          updatedProviderIds.push(providerId);
        }
      }

      if (updatedProviderIds.length > 0) {
        record.lastBaseUrl =
          record.protocol === 'anthropic'
            ? catalog.publicCatalog.anthropicBaseUrl
            : catalog.publicCatalog.baseUrl;
        record.lastApiKeyHash = catalog.apiKeyHash;
        store.plugins[plugin.id] = record;
        saveSyncStore(store);
        for (const pid of updatedProviderIds) {
          try {
            await callAtom('validateProvider', { id: pid }, 6000);
          } catch (err) {
            log(`validateProvider(${pid}) post-reconcile warning: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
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

  function readBootLogTail(bootLogPath: string): string {
    try {
      if (!fs.existsSync(bootLogPath)) return '';
      const raw = fs.readFileSync(bootLogPath, 'utf8').trim();
      if (!raw) return '';
      if (raw.length <= DAEMON_BOOT_LOG_TAIL_CHARS) return raw;
      return `…${raw.slice(-DAEMON_BOOT_LOG_TAIL_CHARS)}`;
    } catch {
      return '';
    }
  }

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
      if (!opts.skipReconcile && !stopRequested.has(plugin.id)) {
        await reconcileDriftedProviders(plugin, existing.runtime);
      }
      return { ...existing, startedByUs: false };
    }

    // 2. Coalesce concurrent starts in-memory (keep startTask free of withPluginLock to avoid stopDaemon deadlock)
    let startTask = startingPromises.get(plugin.id);
    if (!startTask) {
      const createdTask = (async (): Promise<RunningDaemonInfo> => {
        const timeoutMs = plugin.manifest.daemon.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
        const effectiveLockStaleMs = Math.min(lockStaleMs, timeoutMs);
        const deadline = Date.now() + timeoutMs;
        const releaseLock = await acquireFileLock(plugin.lockFile, deadline, effectiveLockStaleMs);
        const bootLogFile = path.join(plugin.dataDir, 'daemon-boot.log');
        try {
          // Re-check inside lock (sibling MCP server may have just started it)
          const afterLock = await getAliveDaemon(plugin);
          if (afterLock) {
            lastErrors.delete(plugin.id);
            return { ...afterLock, startedByUs: false };
          }

          // Clean up stale/dead runtime.json under lock before spawning so we never adopt an old file
          const prevRuntime = readRuntimeFile(plugin);
          const prevStartedAt = prevRuntime?.startedAt;
          const prevDeadPid = prevRuntime?.pid;
          const prevPort = prevRuntime?.port;
          let staleFileRemained = false;
          if (fs.existsSync(plugin.runtimeFile)) {
            try {
              fs.rmSync(plugin.runtimeFile, { force: true });
            } catch {
              staleFileRemained = true;
            }
          }

          const resolvedCmd = resolveDaemonCommand(
            plugin.manifest.daemon.command,
            env,
            undefined,
            plugin.dataDirEnvVar ? [plugin.dataDirEnvVar] : undefined,
          );
          const childState: {
            spawnErr: Error | null;
            exitedEarly: { code: number | null; signal: NodeJS.Signals | null } | null;
          } = {
            spawnErr: null,
            exitedEarly: null,
          };

          let bootLogFd: number | null = null;
          try {
            fs.mkdirSync(plugin.dataDir, { recursive: true });
            bootLogFd = fs.openSync(bootLogFile, 'w', 0o600);
          } catch {
            bootLogFd = null;
          }

          let child: ReturnType<typeof spawn>;
          try {
            child = spawn(resolvedCmd.command, plugin.expandedArgs, {
              cwd: plugin.installPath,
              env: resolvedCmd.env,
              detached: true,
              stdio: bootLogFd !== null ? ['ignore', bootLogFd, bootLogFd] : 'ignore',
              windowsHide: true,
            });
          } finally {
            if (bootLogFd !== null) {
              try {
                fs.closeSync(bootLogFd);
              } catch {
                // ignore
              }
            }
          }

          child.once('error', (err) => {
            childState.spawnErr = err;
          });
          child.once('exit', (code, signal) => {
            childState.exitedEarly = { code, signal };
          });
          child.unref();

          let codeZeroSeenAt: number | null = null;
          const formatFailure = (baseMsg: string): string => {
            const tail = readBootLogTail(bootLogFile);
            return tail ? `${baseMsg} — stderr: ${tail}` : baseMsg;
          };

          while (Date.now() < deadline) {
            if (childState.spawnErr) {
              throw new PluginPanelHttpError(
                500,
                formatFailure(`Failed to spawn daemon for ${plugin.id}: ${childState.spawnErr.message}`),
              );
            }
            const alive = await getAliveDaemon(plugin);
            if (alive) {
              const identityMatches =
                (child.pid !== undefined && alive.runtime.pid === child.pid) ||
                (!staleFileRemained &&
                  (alive.runtime.pid === undefined ||
                    prevDeadPid === undefined ||
                    alive.runtime.pid !== prevDeadPid ||
                    (alive.runtime.startedAt !== undefined && alive.runtime.startedAt !== prevStartedAt))) ||
                (staleFileRemained &&
                  ((alive.runtime.startedAt !== undefined && alive.runtime.startedAt !== prevStartedAt) ||
                    (prevPort !== undefined && alive.port !== prevPort)));
              if (identityMatches) {
                startedByKitsune.add(plugin.id);
                lastErrors.delete(plugin.id);
                return { ...alive, startedByUs: true };
              }
            }
            if (childState.exitedEarly) {
              if (childState.exitedEarly.code !== 0) {
                throw new PluginPanelHttpError(
                  500,
                  formatFailure(
                    `Daemon for ${plugin.id} exited prematurely (code=${childState.exitedEarly.code}, signal=${childState.exitedEarly.signal})`,
                  ),
                );
              }
              if (codeZeroSeenAt === null) {
                codeZeroSeenAt = Date.now();
              } else if (Date.now() - codeZeroSeenAt >= codeZeroGraceMs) {
                throw new PluginPanelHttpError(
                  500,
                  formatFailure(
                    `Daemon for ${plugin.id} exited prematurely (code=0, signal=${childState.exitedEarly.signal}) without becoming healthy`,
                  ),
                );
              }
            }
            await sleep(startupPollIntervalMs);
          }

          throw new PluginPanelHttpError(
            504,
            formatFailure(`Daemon for ${plugin.id} did not become healthy within ${timeoutMs}ms`),
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          lastErrors.set(plugin.id, msg);
          throw err;
        } finally {
          releaseLock();
        }
      })();

      startingPromises.set(plugin.id, createdTask);
      const cleanupStart = () => {
        if (startingPromises.get(plugin.id) === createdTask) {
          startingPromises.delete(plugin.id);
        }
      };
      void createdTask.then(cleanupStart, cleanupStart);
      startTask = createdTask;
    }

    const result = await startTask;
    if (!opts.skipReconcile && !stopRequested.has(plugin.id)) {
      await reconcileDriftedProviders(plugin, result.runtime);
    }
    return result;
  }

  async function stopDaemon(
    pluginId: string,
    fallbackPlugin?: DiscoveredPluginPanel,
  ): Promise<{ stopped: boolean; wasRunning: boolean }> {
    stopRequested.add(pluginId);
    invalidateAccountsCache(pluginId);
    try {
      return await withPluginLock(pluginId, async () => {
        const inflight = startingPromises.get(pluginId);
        if (inflight) {
          await inflight.catch(() => undefined);
        }

        const plugin = getDiscoveredPlugin(pluginId) ?? knownPlugins.get(pluginId) ?? fallbackPlugin;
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

        // Escalate to SIGTERM on timeout when we have a verified external daemon PID (never kill ourselves)
        const targetPid = alive.runtime.pid;
        if (
          typeof targetPid === 'number' &&
          Number.isInteger(targetPid) &&
          targetPid > 0 &&
          targetPid !== process.pid &&
          isPidAlive(targetPid)
        ) {
          try {
            process.kill(targetPid, 'SIGTERM');
          } catch {
            // ignore
          }
          const killDeadline = Date.now() + Math.min(1000, shutdownTimeoutMs);
          while (Date.now() < killDeadline) {
            await sleep(100);
            if (!isPidAlive(targetPid)) {
              try {
                fs.rmSync(plugin.runtimeFile, { force: true });
              } catch {
                // ignore
              }
              startedByKitsune.delete(plugin.id);
              return { stopped: true, wasRunning: true };
            }
          }
        }

        startedByKitsune.delete(plugin.id);
        const stillAlive = await probeHealth(alive.port, plugin.manifest.daemon.health);
        return { stopped: !stillAlive, wasRunning: true };
      });
    } finally {
      stopRequested.delete(pluginId);
    }
  }

  // ---- Auto-Start, Reconciliation & Watcher ----

  async function reconcilePlugins(opts: { triggerAutoStart: boolean; initialBoot?: boolean }): Promise<void> {
    if (disposed) return;
    ensureWatcherAttached();

    const { plugins: currentList, readable } = discoverPluginsInternal();
    if (!readable) {
      // Never stop running daemons when installed.json is transiently unreadable/empty mid-write.
      return;
    }
    const currentById = new Map(currentList.map((p) => [p.id, p]));

    // 1. Stop daemons for plugins that were enabled and are now disabled or uninstalled
    for (const [prevId, wasEnabled] of lastKnownEnabled.entries()) {
      const cur = currentById.get(prevId);
      const nowEnabled = Boolean(cur?.enabled);
      if (wasEnabled && !nowEnabled) {
        const prevPlugin = cur ?? knownPlugins.get(prevId);
        if (prevPlugin && prevPlugin.manifest.daemon.stopOnDisable !== false) {
          stopDaemon(prevId, prevPlugin).catch((err) => {
            log(`stopOnDisable(${prevId}) failed: ${err instanceof Error ? err.message : String(err)}`);
          });
        }
      }
    }

    // 1b. Prune uninstalled plugins from knownPlugins & lastErrors
    for (const cachedId of [...knownPlugins.keys()]) {
      if (!currentById.has(cachedId)) {
        knownPlugins.delete(cachedId);
        invalidateAccountsCache(cachedId);
      }
    }
    for (const errId of [...lastErrors.keys()]) {
      if (!currentById.has(errId)) {
        lastErrors.delete(errId);
      }
    }

    // 2. Start daemons for newly enabled (or boot-time) plugins with autoStart === true
    if (opts.triggerAutoStart) {
      for (const plugin of currentList) {
        if (!plugin.enabled || !plugin.manifest.daemon.autoStart) continue;
        const wasEnabled = lastKnownEnabled.get(plugin.id) === true;
        if (opts.initialBoot || !wasEnabled) {
          ensureRunning(plugin.id)
            .then(async (running) => {
              if (disposed) return;
              const autoSpec = normalizeAutoSyncSpec(plugin.manifest.modelSync?.autoSync);
              if (plugin.manifest.modelSync?.enabled && autoSpec.enabled) {
                const catalog = await fetchInternalCatalog(plugin, running.runtime);
                if (catalog) {
                  await maybeAutoSync(plugin, running, catalog);
                }
              }
            })
            .catch((err) => {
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

  interface AutoSyncOutcome {
    autoSynced: boolean;
    autoSyncSkippedReason: PluginPanelAutoSyncSkipReason | null;
  }

  function computeSyncStateAndCapacity(
    plugin: DiscoveredPluginPanel,
    layer: LiveModelLayerSnapshot,
    catalog: InternalModelCatalog | null,
    store: PluginPanelSyncStoreFile = loadSyncStore(),
    autoSyncOutcome?: AutoSyncOutcome,
  ): { syncState: PluginPanelSyncState; capacity: PluginPanelProfileCapacity; syncSummary: PluginPanelSyncSummary } {
    const record = store.plugins[plugin.id];
    const supported = Boolean(plugin.manifest.modelSync?.enabled);
    const supportsPerSource = plugin.manifest.modelSync?.supportsPerSource !== false;
    const supportsAnthropic = plugin.manifest.modelSync?.supportsAnthropic !== false;
    const autoSyncEnabled = supported && normalizeAutoSyncSpec(plugin.manifest.modelSync?.autoSync).enabled;
    const userDisconnected = Boolean(record?.userDisconnected);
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
      userDisconnected,
    };

    const capacity: PluginPanelProfileCapacity = {
      maxProfiles: MAX_KITSUNE_PROFILES,
      totalProfilesNow,
      managedProfilesNow,
      remainingForPlugin,
    };

    const skippedReason: PluginPanelAutoSyncSkipReason | null =
      autoSyncOutcome !== undefined
        ? autoSyncOutcome.autoSyncSkippedReason
        : autoSyncEnabled && !connected && userDisconnected
          ? 'user_disconnected'
          : null;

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
      supportsPerSource,
      supportsAnthropic,
      autoSyncEnabled,
      userDisconnected,
      autoSynced: autoSyncOutcome?.autoSynced ?? false,
      autoSyncSkippedReason: skippedReason,
      managedProviderIds: [...liveManagedProviderIds],
      managedProfileIds: [...liveManagedProfileIds],
      selectedModelKeys: [...syncState.selectedModelKeys],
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
      autoSyncOutcome?: AutoSyncOutcome;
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
      opts.autoSyncOutcome,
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

    const acctSummary = catalog?.publicCatalog.accountSummary ?? null;
    const healthTotalAccounts = toOptionalCount(health.totalAccounts);
    const healthActiveAccounts = toOptionalCount(health.activeAccounts);
    const healthExpiredAccounts = toOptionalCount(health.expiredAccounts);
    const healthCoolingAccounts = toOptionalCount(health.coolingAccounts);

    const totalAccounts = acctSummary
      ? acctSummary.total
      : healthTotalAccounts !== null
        ? healthTotalAccounts
        : catalog
          ? catalog.publicCatalog.sources.reduce((sum, s) => sum + s.accountCount, 0)
          : 0;
    const activeAccounts = acctSummary ? acctSummary.active : healthActiveAccounts;
    const expiredAccounts = acctSummary ? acctSummary.expired : healthExpiredAccounts;
    const coolingAccounts = acctSummary ? acctSummary.cooling : healthCoolingAccounts;

    const catalogModelCount = catalog
      ? catalog.publicCatalog.sources.reduce((sum, s) => sum + s.models.length, 0)
      : null;
    const healthTotalModels = toOptionalCount(health.totalModels);
    const totalModels =
      catalogModelCount !== null && catalog?.publicCatalog.ready !== false
        ? catalogModelCount
        : healthTotalModels !== null
          ? healthTotalModels
          : (catalogModelCount ?? 0);

    const fallbackPanelUrl = alive ? `http://127.0.0.1:${alive.port}${plugin.manifest.entry}` : null;
    const directPanelUrl =
      alive && fallbackPanelUrl
        ? sanitizeDaemonLoopbackUrl(
            health.panelUrl ?? alive.runtime.panelUrl,
            alive.port,
            fallbackPanelUrl,
            (reason) => log(`rejected unsafe panelUrl for ${plugin.id}: ${reason}`),
          )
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
      activeAccounts,
      expiredAccounts,
      coolingAccounts,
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
    const builtList = await Promise.all(plugins.map((plugin) => buildSummary(plugin, layer, { store })));
    return { ok: true, panels: builtList.map((b) => b.summary) };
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

    let autoSyncOutcome: AutoSyncOutcome = { autoSynced: false, autoSyncSkippedReason: null };
    if (alive && internalCatalog && plugin.enabled) {
      autoSyncOutcome = await maybeAutoSync(plugin, { ...alive, startedByUs: false }, internalCatalog);
    }

    const [layer, agents] = await Promise.all([fetchModelLayerSafe(), listAgents()]);
    const built = await buildSummary(plugin, layer, {
      alive,
      catalog: internalCatalog,
      autoSyncOutcome,
    });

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
      autoSynced: autoSyncOutcome.autoSynced,
      autoSyncSkippedReason: autoSyncOutcome.autoSyncSkippedReason,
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
      const stopRes = await stopDaemon(plugin.id);
      if (!stopRes.stopped) {
        throw new PluginPanelHttpError(504, `Daemon for ${plugin.id} did not stop within ${shutdownTimeoutMs}ms`);
      }
      alive = await getAliveDaemon(plugin);
    } else {
      const stopRes = await stopDaemon(plugin.id);
      if (!stopRes.stopped) {
        throw new PluginPanelHttpError(
          504,
          `Cannot restart: daemon for ${plugin.id} did not stop within ${shutdownTimeoutMs}ms`,
        );
      }
      const res = await ensureRunning(plugin.id);
      alive = { runtime: res.runtime, health: res.health, port: res.port };
    }

    const layer = await fetchModelLayerSafe();
    invalidateAccountsCache(plugin.id);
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

    let autoSyncOutcome: AutoSyncOutcome = { autoSynced: false, autoSyncSkippedReason: null };
    if (alive && internalCatalog && plugin.enabled) {
      // Auto-reconcile drifted synced providers on GET /models as well as ensureRunning
      const preStore = loadSyncStore();
      const preRecord = preStore.plugins[plugin.id];
      if (preRecord && preRecord.managedProviderIds.length > 0) {
        const preLayer = await fetchModelLayerSafe();
        if (detectEndpointDrifted(preRecord, preLayer, internalCatalog)) {
          await reconcileDriftedProviders(plugin, alive.runtime);
        }
      }
      autoSyncOutcome = await maybeAutoSync(plugin, { ...alive, startedByUs: false }, internalCatalog);
    }

    const [layer, agents] = await Promise.all([fetchModelLayerSafe(), listAgents()]);
    const built = await buildSummary(plugin, layer, {
      alive,
      catalog: internalCatalog,
      autoSyncOutcome,
    });

    return {
      ok: true,
      pluginId: plugin.id,
      summary: built.summary,
      catalog: internalCatalog?.publicCatalog ?? null,
      syncState: built.syncState,
      capacity: built.capacity,
      agents,
      autoSynced: autoSyncOutcome.autoSynced,
      autoSyncSkippedReason: autoSyncOutcome.autoSyncSkippedReason,
    };
  }

  async function syncModelsLocked(
    plugin: DiscoveredPluginPanel,
    running: RunningDaemonInfo,
    internalCatalog: InternalModelCatalog,
    params: {
      mode: PluginModelSyncMode;
      protocol: PluginModelSyncProtocol;
      providerName?: string;
      selectedSources: string[];
      selectedModelKeys: string[];
      agents: string[];
    },
  ): Promise<PluginPanelSyncResponse> {
    const syncSpec = plugin.manifest.modelSync;
    if (!syncSpec?.enabled) {
      throw new PluginPanelHttpError(400, `Plugin pack "${plugin.name}" does not support model sync`);
    }
    const { mode, protocol } = params;
    if (mode === 'per-source' && syncSpec.supportsPerSource === false) {
      throw new PluginPanelHttpError(400, 'Per-source provider mode is not supported by this plugin');
    }
    if (protocol === 'anthropic' && syncSpec.supportsAnthropic === false) {
      throw new PluginPanelHttpError(400, 'Anthropic protocol mode is not supported by this plugin');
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

    const selectedSourceList = Array.from(
      new Set(params.selectedSources.map((s) => String(s ?? '').trim()).filter(Boolean)),
    );
    const selectedSourceSet = new Set(selectedSourceList);

    const dedupedKeys = Array.from(
      new Set(params.selectedModelKeys.map((k) => String(k ?? '').trim()).filter(Boolean)),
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

    const targetAgents = Array.from(new Set(params.agents.map((a) => String(a ?? '').trim()).filter(Boolean)));

    const store = loadSyncStore();
    const prevRecord = store.plugins[plugin.id];
    let layer = await fetchModelLayerStrict();
    const initialCap = computeSyncStateAndCapacity(plugin, layer, internalCatalog, store).capacity;

    if (resolvedModels.length > initialCap.remainingForPlugin) {
      throw new PluginPanelHttpError(
        400,
        `Selected ${resolvedModels.length} models exceeds remaining Kitsune profile limit (${initialCap.remainingForPlugin} available out of ${MAX_KITSUNE_PROFILES}). Deselect some models or remove unused profiles first.`,
      );
    }

    const baseProviderName = (
      (typeof params.providerName === 'string' && params.providerName.trim()) ||
      syncSpec.defaultProviderName ||
      plugin.manifest.title
    ).slice(0, 80);
    const configuredWireApi = syncSpec.wireApi?.trim() || 'chat-completions';

    interface TargetProviderSpec {
      key: string;
      sourceId: string | null;
      name: string;
      kind: PluginModelSyncProtocol;
      baseURL: string;
      wireApi?: string;
    }

    const targetProviders: TargetProviderSpec[] = [];
    if (mode === 'unified') {
      targetProviders.push({
        key: 'unified',
        sourceId: null,
        name: baseProviderName,
        kind: protocol,
        baseURL: protocol === 'anthropic' ? catalog.anthropicBaseUrl : catalog.baseUrl,
        ...(protocol === 'openai-compatible' ? { wireApi: configuredWireApi } : {}),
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
          ...(protocol === 'openai-compatible' ? { wireApi: configuredWireApi } : {}),
        });
      }
    }

    // Track live managed bindings incrementally so mid-flight errors never orphan created resources
    const trackedProviders = new Map<string, PersistedProviderBinding>();
    for (const b of prevRecord?.providers ?? []) {
      if (layer.providerById.has(b.providerId)) {
        trackedProviders.set(b.providerId, { ...b });
      }
    }
    const trackedProfiles = new Map<string, PersistedProfileBinding>();
    for (const b of prevRecord?.profiles ?? []) {
      if (layer.profileById.has(b.profileId)) {
        trackedProfiles.set(b.profileId, { ...b });
      }
    }
    const trackedProviderIds = new Set<string>(
      (prevRecord?.managedProviderIds ?? []).filter((id) => layer.providerById.has(id)),
    );
    const trackedProfileIds = new Set<string>(
      (prevRecord?.managedProfileIds ?? []).filter((id) => layer.profileById.has(id)),
    );
    let mutated = false;
    let completed = false;

    try {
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
        for (const pid of obsoleteProfileIds) {
          trackedProfiles.delete(pid);
          trackedProfileIds.delete(pid);
        }
        mutated = true;
      }

      for (const obsoletePid of obsoleteProviderIds) {
        const frames = await callAtom('removeProvider', { id: obsoletePid }, 15_000);
        const nextLayer = parseModelLayerFromFrames(frames);
        if (nextLayer) layer = nextLayer;
        trackedProviders.delete(obsoletePid);
        trackedProviderIds.delete(obsoletePid);
        mutated = true;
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
          const binding: PersistedProviderBinding = {
            providerId: existingId,
            mode,
            protocol: target.kind,
            sourceId: target.sourceId,
            baseURL: target.baseURL,
          };
          nextProviderBindings.push(binding);
          trackedProviders.set(existingId, binding);
          trackedProviderIds.add(existingId);
          mutated = true;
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
          const nextLayer = parseModelLayerFromFrames(frames) ?? (await fetchModelLayerStrict());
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
          const binding: PersistedProviderBinding = {
            providerId: created.id,
            mode,
            protocol: target.kind,
            sourceId: target.sourceId,
            baseURL: target.baseURL,
          };
          nextProviderBindings.push(binding);
          trackedProviders.set(created.id, binding);
          trackedProviderIds.add(created.id);
          mutated = true;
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
          const binding: PersistedProfileBinding = {
            profileId: existingProf.id,
            providerId,
            modelKey: model.prefixedId,
            modelId,
          };
          nextProfileBindings.push(binding);
          trackedProfiles.set(existingProf.id, binding);
          trackedProfileIds.add(existingProf.id);
          mutated = true;
        } else {
          const beforeProfIds = new Set(layer.profiles.map((p) => p.id));
          const frames = await callAtom('saveProfile', profileArgs, 15_000);
          const nextLayer = parseModelLayerFromFrames(frames) ?? (await fetchModelLayerStrict());
          layer = nextLayer;
          const createdProf =
            layer.profiles.find((p) => !beforeProfIds.has(p.id)) ??
            layer.profiles.find((p) => !p.live && p.providerId === providerId && p.modelId === modelId);
          if (!createdProf) {
            throw new PluginPanelHttpError(500, `Failed to determine created profile ID for ${modelId}`);
          }
          existingProfileByComposite.set(compositeKey, createdProf);
          const binding: PersistedProfileBinding = {
            profileId: createdProf.id,
            providerId,
            modelKey: model.prefixedId,
            modelId,
          };
          nextProfileBindings.push(binding);
          trackedProfiles.set(createdProf.id, binding);
          trackedProfileIds.add(createdProf.id);
          mutated = true;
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
        userDisconnected: false,
      };
      store.plugins[plugin.id] = nextRecord;
      saveSyncStore(store);
      completed = true;
      invalidateAccountsCache(plugin.id);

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
    } finally {
      if (mutated && !completed) {
        try {
          const partialRecord: PersistedPluginSyncRecord = {
            pluginId: plugin.id,
            mode: prevRecord?.mode ?? mode,
            protocol: prevRecord?.protocol ?? protocol,
            providerName: prevRecord?.providerName || baseProviderName,
            selectedSources: prevRecord?.selectedSources ?? selectedSourceList,
            selectedModelKeys: [...trackedProfiles.values()].map((b) => b.modelKey),
            agents: prevRecord?.agents ?? targetAgents,
            providers: [...trackedProviders.values()],
            profiles: [...trackedProfiles.values()],
            managedProviderIds: [...trackedProviderIds],
            managedProfileIds: [...trackedProfileIds],
            lastBaseUrl: prevRecord?.lastBaseUrl ?? (protocol === 'anthropic' ? catalog.anthropicBaseUrl : catalog.baseUrl),
            lastApiKeyHash: prevRecord?.lastApiKeyHash ?? internalCatalog.apiKeyHash,
            lastSyncedAt: prevRecord?.lastSyncedAt ?? null,
            userDisconnected: false,
          };
          store.plugins[plugin.id] = partialRecord;
          saveSyncStore(store);
          invalidateAccountsCache(plugin.id);
          broadcastCatalogs();
        } catch (persistErr) {
          log(
            `failed to persist partial sync state for ${plugin.id}: ${persistErr instanceof Error ? persistErr.message : String(persistErr)}`,
          );
        }
      }
    }
  }

  async function maybeAutoSync(
    plugin: DiscoveredPluginPanel,
    running: RunningDaemonInfo,
    internalCatalog: InternalModelCatalog | null,
  ): Promise<AutoSyncOutcome> {
    if (!plugin.enabled || !plugin.manifest.modelSync?.enabled) {
      return { autoSynced: false, autoSyncSkippedReason: null };
    }
    const autoSpec = normalizeAutoSyncSpec(plugin.manifest.modelSync.autoSync);
    if (!autoSpec.enabled) {
      return { autoSynced: false, autoSyncSkippedReason: null };
    }
    try {
      return await withPluginLock(plugin.id, async (): Promise<AutoSyncOutcome> => {
        const store = loadSyncStore();
        const record = store.plugins[plugin.id];
        if (record?.userDisconnected) {
          return { autoSynced: false, autoSyncSkippedReason: 'user_disconnected' };
        }
        if (!internalCatalog || !internalCatalog.apiKey) {
          return { autoSynced: false, autoSyncSkippedReason: null };
        }
        if (typeof atomRunner?.call !== 'function') {
          return { autoSynced: false, autoSyncSkippedReason: null };
        }

        const layer = await fetchModelLayerStrict();
        const alreadyConnected = (record?.managedProviderIds ?? []).some((id) => layer.providerById.has(id));
        if (alreadyConnected) {
          return { autoSynced: false, autoSyncSkippedReason: null };
        }

        // Prioritize bound sources with active accounts first, then bound, then others; deduplicate by prefixedId
        const sortedSources = [...internalCatalog.publicCatalog.sources].sort((a, b) => {
          const score = (s: PluginPanelModelSource) =>
            (s.bound ? 2 : 0) + (s.activeAccountCount > 0 ? 1 : 0);
          return score(b) - score(a);
        });
        const seenKeys = new Set<string>();
        const candidates: PluginPanelModelItem[] = [];
        for (const src of sortedSources) {
          for (const m of src.models) {
            if (seenKeys.has(m.prefixedId)) continue;
            seenKeys.add(m.prefixedId);
            candidates.push(m);
          }
        }
        if (candidates.length === 0) {
          return { autoSynced: false, autoSyncSkippedReason: 'no_models' };
        }

        const cap = computeSyncStateAndCapacity(plugin, layer, internalCatalog, store).capacity;
        if (cap.remainingForPlugin <= 0) {
          return { autoSynced: false, autoSyncSkippedReason: 'capacity_full' };
        }

        const syncSpec = plugin.manifest.modelSync!;
        const mode: PluginModelSyncMode =
          autoSpec.mode === 'per-source' && syncSpec.supportsPerSource !== false ? 'per-source' : 'unified';
        const requestedProtocol = autoSpec.protocol ?? syncSpec.defaultProtocol ?? 'openai-compatible';
        const protocol: PluginModelSyncProtocol =
          requestedProtocol === 'anthropic' && syncSpec.supportsAnthropic !== false
            ? 'anthropic'
            : 'openai-compatible';

        const maxModels = Math.min(autoSpec.maxInitialModels ?? 12, cap.remainingForPlugin);
        const picked = candidates.slice(0, maxModels);
        const pickedSourceIds = Array.from(new Set(picked.map((m) => m.sourceId)));

        const targetUrls = new Set<string>();
        if (mode === 'unified') {
          targetUrls.add(
            normalizeUrlNoTrailingSlash(
              protocol === 'anthropic'
                ? internalCatalog.publicCatalog.anthropicBaseUrl
                : internalCatalog.publicCatalog.baseUrl,
            ),
          );
        } else {
          for (const srcId of pickedSourceIds) {
            const src = internalCatalog.publicCatalog.sources.find((s) => s.id === srcId);
            if (!src) continue;
            targetUrls.add(
              normalizeUrlNoTrailingSlash(protocol === 'anthropic' ? src.anthropicBaseUrl : src.baseUrl),
            );
          }
        }

        const managedSet = new Set(record?.managedProviderIds ?? []);
        const hasDuplicate = layer.providers.some(
          (p) => !managedSet.has(p.id) && targetUrls.has(normalizeUrlNoTrailingSlash(p.baseURL)),
        );
        if (hasDuplicate) {
          return { autoSynced: false, autoSyncSkippedReason: 'duplicate_provider' };
        }

        await syncModelsLocked(plugin, running, internalCatalog, {
          mode,
          protocol,
          providerName: syncSpec.defaultProviderName || plugin.manifest.title || plugin.name,
          selectedSources: pickedSourceIds,
          selectedModelKeys: picked.map((m) => m.prefixedId),
          agents: autoSpec.agents ?? [],
        });
        log(`auto-synced ${picked.length} model(s) for ${plugin.id} (${mode}/${protocol})`);
        return { autoSynced: true, autoSyncSkippedReason: null };
      });
    } catch (err) {
      log(`auto-sync for ${plugin.id} failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`);
      return { autoSynced: false, autoSyncSkippedReason: null };
    }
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
    const rawSelectedSources = Array.isArray(req.selectedSources) ? req.selectedSources : [];
    const rawAgents = Array.isArray(req.agents) ? req.agents : [];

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

      return syncModelsLocked(plugin, running, internalCatalog, {
        mode,
        protocol,
        providerName: req.providerName,
        selectedSources: rawSelectedSources,
        selectedModelKeys: rawSelectedModelKeys,
        agents: rawAgents,
      });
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
      const discovered = getDiscoveredPlugin(pluginId);
      const store = loadSyncStore();
      const record = store.plugins[pluginId];
      if (!discovered && !record) {
        throw new PluginPanelHttpError(404, `Plugin panel not found: ${pluginId}`);
      }

      let layer = await fetchModelLayerStrict();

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

      if (discovered) {
        // Keep minimal record with userDisconnected=true so auto-sync respects explicit disconnect
        const defaultProtocol: PluginModelSyncProtocol =
          discovered.manifest.modelSync?.defaultProtocol || 'openai-compatible';
        store.plugins[discovered.id] = {
          pluginId: discovered.id,
          mode: record?.mode ?? 'unified',
          protocol: record?.protocol ?? defaultProtocol,
          providerName:
            record?.providerName ||
            discovered.manifest.modelSync?.defaultProviderName ||
            discovered.manifest.title,
          selectedSources: [],
          selectedModelKeys: [],
          agents: record?.agents ?? [],
          providers: [],
          profiles: [],
          managedProviderIds: [],
          managedProfileIds: [],
          lastBaseUrl: null,
          lastApiKeyHash: null,
          lastSyncedAt: null,
          userDisconnected: true,
        };
      } else {
        // Plugin was already uninstalled: remove persisted entry cleanly
        delete store.plugins[pluginId];
      }
      saveSyncStore(store);
      invalidateAccountsCache(pluginId);

      broadcastCatalogs();

      if (!discovered) {
        const nonLiveProfiles = layer.profiles.filter((p) => !p.live).length;
        const capacity: PluginPanelProfileCapacity = {
          maxProfiles: MAX_KITSUNE_PROFILES,
          totalProfilesNow: nonLiveProfiles,
          managedProfilesNow: 0,
          remainingForPlugin: Math.max(0, MAX_KITSUNE_PROFILES - nonLiveProfiles),
        };
        const syncState: PluginPanelSyncState = {
          connected: false,
          mode: record?.mode ?? 'unified',
          protocol: record?.protocol ?? 'openai-compatible',
          providerName: record?.providerName || pluginId,
          selectedSources: [],
          selectedModelKeys: [],
          agents: [],
          managedProviderIds: [],
          managedProfileIds: [],
          endpointDrifted: false,
          lastBaseUrl: null,
          lastSyncedAt: null,
          userDisconnected: true,
        };
        const summary: PluginPanelSummary = {
          pluginId,
          name: pluginId,
          version: '',
          enabled: false,
          installPath: '',
          title: record?.providerName || pluginId,
          subtitle: '',
          daemonStatus: 'stopped',
          port: null,
          ready: false,
          totalAccounts: 0,
          activeAccounts: null,
          expiredAccounts: null,
          coolingAccounts: null,
          totalModels: 0,
          directPanelUrl: null,
          lastError: null,
          modelSync: {
            supported: false,
            connected: false,
            mode: syncState.mode,
            protocol: syncState.protocol,
            providerName: syncState.providerName,
            syncedProviderCount: 0,
            syncedModelCount: 0,
            endpointDrifted: false,
            lastSyncedAt: null,
            autoSyncEnabled: false,
            userDisconnected: true,
            autoSynced: false,
            autoSyncSkippedReason: null,
            managedProviderIds: [],
            managedProfileIds: [],
            selectedModelKeys: [],
          },
        };
        return {
          ok: true,
          pluginId,
          removedProviders: providerIdsToRemove.length,
          removedProfiles: profileIdsToRemove.length,
          summary,
          syncState,
          capacity,
        };
      }

      const alive = await getAliveDaemon(discovered);
      const internalCatalog =
        alive && discovered.manifest.modelSync?.enabled
          ? await fetchInternalCatalog(discovered, alive.runtime)
          : null;
      const autoEnabled =
        Boolean(discovered.manifest.modelSync?.enabled) &&
        normalizeAutoSyncSpec(discovered.manifest.modelSync?.autoSync).enabled;
      const built = await buildSummary(discovered, layer, {
        alive,
        catalog: internalCatalog,
        store,
        autoSyncOutcome: {
          autoSynced: false,
          autoSyncSkippedReason: autoEnabled ? 'user_disconnected' : null,
        },
      });

      return {
        ok: true,
        pluginId: discovered.id,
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
    if (resolvedProviderId && !(record?.managedProviderIds ?? []).includes(resolvedProviderId)) {
      throw new PluginPanelHttpError(403, `Provider ${resolvedProviderId} is not managed by plugin ${plugin.id}`);
    }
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

    const fallbackProtocol: PluginModelSyncProtocol =
      record?.protocol ?? plugin.manifest.modelSync?.defaultProtocol ?? 'openai-compatible';
    const isAnthropicFallback =
      fallbackProtocol === 'anthropic' && plugin.manifest.modelSync?.supportsAnthropic !== false;
    let fallbackPath: string;
    try {
      const baseParsed = new URL(
        isAnthropicFallback
          ? internalCatalog.publicCatalog.anthropicBaseUrl
          : internalCatalog.publicCatalog.baseUrl,
      );
      const trimmedBasePath = baseParsed.pathname.replace(/\/+$/, '');
      fallbackPath = isAnthropicFallback
        ? `${trimmedBasePath}/v1/messages`
        : `${trimmedBasePath || '/v1'}/chat/completions`;
    } catch {
      fallbackPath = isAnthropicFallback ? '/v1/messages' : '/v1/chat/completions';
    }

    const startedAt = Date.now();
    try {
      const res = await loopbackHttpRequest({
        port: running.port,
        method: 'POST',
        path: fallbackPath,
        headers: isAnthropicFallback
          ? {
              'content-type': 'application/json',
              accept: 'application/json',
              'x-api-key': internalCatalog.apiKey,
              'anthropic-version': '2023-06-01',
            }
          : {
              'content-type': 'application/json',
              accept: 'application/json',
              authorization: `Bearer ${internalCatalog.apiKey}`,
            },
        body: JSON.stringify(
          isAnthropicFallback
            ? {
                model: targetModel,
                messages: [{ role: 'user', content: 'Reply with OK' }],
                max_tokens: 16,
              }
            : {
                model: targetModel,
                messages: [{ role: 'user', content: 'Reply with OK' }],
                max_tokens: 16,
                stream: false,
              },
        ),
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
            content?: Array<{ type?: string; text?: string }>;
          };
          reply = isAnthropicFallback
            ? parsed?.content?.find((b) => typeof b?.text === 'string')?.text?.trim() || 'OK'
            : parsed?.choices?.[0]?.message?.content?.trim() ||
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

  // ---- Live Accounts Snapshot & Quick Actions (Cached, Strictly Sanitized) ----

  function getDaemonInternalToken(
    plugin: DiscoveredPluginPanel,
    runtime: DaemonRuntimeFile,
  ): { tokenHeader: string; internalToken: string } {
    const tokenHeader = plugin.manifest.daemon.shutdown?.tokenHeader || DEFAULT_INTERNAL_TOKEN_HEADER;
    const tokenField = plugin.manifest.daemon.shutdown?.tokenField || 'internalToken';
    const internalToken =
      typeof runtime[tokenField] === 'string'
        ? (runtime[tokenField] as string)
        : typeof runtime.internalToken === 'string'
          ? runtime.internalToken
          : '';
    return { tokenHeader, internalToken };
  }

  function sanitizeCleanString(value: unknown, maxLen: number): string | null {
    if (typeof value !== 'string') return null;
    const cleaned = value.replace(/[\0\r\n]+/g, ' ').trim();
    if (!cleaned) return null;
    return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
  }

  function toFiniteNumberOrNull(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  function toDateFieldOrNull(value: unknown): string | number | null {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    return sanitizeCleanString(value, 64);
  }

  function sanitizeCreditPackage(raw: unknown): PluginPanelAccountCreditPackage | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    const name = sanitizeCleanString(obj.name, 120);
    const remain = toFiniteNumberOrNull(obj.remain);
    const size = toFiniteNumberOrNull(obj.size);
    if (!name || remain === null || size === null) return null;
    const out: PluginPanelAccountCreditPackage = {
      name,
      remain: Math.max(0, remain),
      size: Math.max(0, size),
    };
    if (typeof obj.monthly === 'boolean') out.monthly = obj.monthly;
    const resetAtMs = toFiniteNumberOrNull(obj.resetAtMs);
    if (resetAtMs !== null || obj.resetAtMs === null) out.resetAtMs = resetAtMs;
    const expiresAtMs = toFiniteNumberOrNull(obj.expiresAtMs);
    if (expiresAtMs !== null || obj.expiresAtMs === null) out.expiresAtMs = expiresAtMs;
    return out;
  }

  function sanitizeAccountCredits(raw: unknown): PluginPanelAccountCredits | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    const packages: PluginPanelAccountCreditPackage[] = [];
    if (Array.isArray(obj.packages)) {
      for (const item of obj.packages.slice(0, 32)) {
        const pkg = sanitizeCreditPackage(item);
        if (pkg) packages.push(pkg);
      }
    }
    const out: PluginPanelAccountCredits = {
      total: toFiniteNumberOrNull(obj.total),
      unit: sanitizeCleanString(obj.unit, 24) ?? 'credits',
      packages,
    };
    const used = toFiniteNumberOrNull(obj.used);
    if (used !== null || obj.used === null) out.used = used;
    const limit = toFiniteNumberOrNull(obj.limit);
    if (limit !== null || obj.limit === null) out.limit = limit;
    const expiringSoon = toFiniteNumberOrNull(obj.expiringSoon);
    if (expiringSoon !== null || obj.expiringSoon === null) out.expiringSoon = expiringSoon;
    const nearestExpiryMs = toFiniteNumberOrNull(obj.nearestExpiryMs);
    if (nearestExpiryMs !== null || obj.nearestExpiryMs === null) out.nearestExpiryMs = nearestExpiryMs;
    return out;
  }

  function sanitizeAccountCheckin(raw: unknown): PluginPanelAccountCheckin | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    return {
      supported: Boolean(obj.supported),
      todayCheckedIn: Boolean(obj.todayCheckedIn),
      streakDays: toOptionalCount(obj.streakDays) ?? 0,
      dailyCredit: Math.max(0, toFiniteNumberOrNull(obj.dailyCredit) ?? 0),
      todayCredit: Math.max(0, toFiniteNumberOrNull(obj.todayCredit) ?? 0),
    };
  }

  function sanitizeAccountsSnapshot(
    raw: unknown,
    plugin: DiscoveredPluginPanel,
  ): PluginPanelAccountsSnapshot | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;

    const sources: PluginPanelAccountSourceBucket[] = [];
    if (Array.isArray(obj.sources)) {
      for (const item of obj.sources.slice(0, 64)) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const id = sanitizeCleanString(rec.id, 80);
        if (!id) continue;
        const vendor = sanitizeCleanString(rec.vendor, 60) ?? (id.split('-')[0] || 'unknown');
        const region = sanitizeCleanString(rec.region, 40) ?? '';
        const label = sanitizeCleanString(rec.label, 120) ?? id;
        const bucket: PluginPanelAccountSourceBucket = {
          id,
          vendor,
          region,
          label,
          enabled: rec.enabled !== false,
          totalAccounts: toOptionalCount(rec.totalAccounts) ?? 0,
          activeAccounts: toOptionalCount(rec.activeAccounts) ?? 0,
          creditsTotal: toFiniteNumberOrNull(rec.creditsTotal),
          creditsUnit: sanitizeCleanString(rec.creditsUnit, 24),
        };
        const strategy = sanitizeCleanString(rec.strategy, 60);
        if (strategy !== null || rec.strategy === null) bucket.strategy = strategy;
        const preferredId = sanitizeCleanString(rec.preferredId, 120);
        if (preferredId !== null || rec.preferredId === null) bucket.preferredId = preferredId;
        const activeAccountId = sanitizeCleanString(rec.activeAccountId, 120);
        if (activeAccountId !== null || rec.activeAccountId === null) bucket.activeAccountId = activeAccountId;
        sources.push(bucket);
      }
    }

    const accounts: PluginPanelAccountEntry[] = [];
    if (Array.isArray(obj.accounts)) {
      for (const item of obj.accounts.slice(0, 500)) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const id = sanitizeCleanString(rec.id, 120);
        const sourceId = sanitizeCleanString(rec.sourceId, 80);
        if (!id || !sourceId) continue;
        const vendor = sanitizeCleanString(rec.vendor, 60) ?? (sourceId.split('-')[0] || 'unknown');
        const region = sanitizeCleanString(rec.region, 40) ?? '';
        const label = sanitizeCleanString(rec.label, 160) ?? id;
        const entry: PluginPanelAccountEntry = {
          id,
          sourceId,
          vendor,
          region,
          label,
          active: Boolean(rec.active),
          preferred: Boolean(rec.preferred),
          enabled: rec.enabled !== false,
          expired: Boolean(rec.expired),
          cooling: Boolean(rec.cooling),
          credits: sanitizeAccountCredits(rec.credits),
        };
        const plan = sanitizeCleanString(rec.plan, 80);
        if (plan !== null || rec.plan === null) entry.plan = plan;
        const cooldownUntil = toDateFieldOrNull(rec.cooldownUntil);
        if (cooldownUntil !== null || rec.cooldownUntil === null) entry.cooldownUntil = cooldownUntil;
        const expiresAt = toDateFieldOrNull(rec.expiresAt);
        if (expiresAt !== null || rec.expiresAt === null) entry.expiresAt = expiresAt;
        if (rec.checkin !== undefined) {
          entry.checkin = sanitizeAccountCheckin(rec.checkin);
        }
        accounts.push(entry);
      }
    }

    return {
      pluginId: plugin.id,
      title: plugin.manifest.title,
      updatedAt: sanitizeCleanString(obj.updatedAt, 64) ?? new Date().toISOString(),
      totalAccounts: toOptionalCount(obj.totalAccounts) ?? accounts.length,
      activeAccounts: toOptionalCount(obj.activeAccounts) ?? accounts.filter((a) => a.active).length,
      expiredAccounts: toOptionalCount(obj.expiredAccounts) ?? accounts.filter((a) => a.expired).length,
      coolingAccounts: toOptionalCount(obj.coolingAccounts) ?? accounts.filter((a) => a.cooling).length,
      sources,
      accounts,
    };
  }

  async function fetchPluginAccounts(
    plugin: DiscoveredPluginPanel,
    opts: { fresh?: boolean } = {},
  ): Promise<PluginPanelAccountsSnapshot | null> {
    const endpoint = plugin.manifest.modelSync?.accountsEndpoint;
    if (!plugin.enabled || !endpoint) return null;

    const cached = accountsCache.get(plugin.id);
    if (!opts.fresh && cached && Date.now() - cached.fetchedAt < ACCOUNTS_CACHE_TTL_MS) {
      return cached.snapshot;
    }

    if (!opts.fresh) {
      const existing = accountsInflight.get(plugin.id);
      if (existing) return existing;
    }

    const task = (async (): Promise<PluginPanelAccountsSnapshot | null> => {
      // Never force-start a stopped daemon just to render a toolbar pill or picker badge.
      const alive = await getAliveDaemon(plugin);
      if (!alive) {
        accountsCache.delete(plugin.id);
        return null;
      }

      const { tokenHeader, internalToken } = getDaemonInternalToken(plugin, alive.runtime);
      const headers: Record<string, string> = { accept: 'application/json' };
      if (internalToken) {
        headers[tokenHeader] = internalToken;
      }

      try {
        const res = await loopbackHttpRequest({
          port: alive.port,
          method: 'GET',
          path: endpoint,
          headers,
          timeoutMs: ACCOUNTS_FETCH_TIMEOUT_MS,
          maxResponseBytes: 2 * 1024 * 1024,
        });
        if (res.status === 200) {
          const parsed = JSON.parse(res.body.toString('utf8')) as unknown;
          const sanitized = sanitizeAccountsSnapshot(parsed, plugin);
          if (sanitized) {
            accountsCache.set(plugin.id, { snapshot: sanitized, fetchedAt: Date.now() });
            return sanitized;
          }
        } else {
          log(`accounts endpoint ${endpoint} for ${plugin.id} returned HTTP ${res.status}`);
        }
      } catch (err) {
        log(
          `accounts endpoint ${endpoint} for ${plugin.id} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return cached?.snapshot ?? null;
    })();

    accountsInflight.set(plugin.id, task);
    try {
      return await task;
    } finally {
      if (accountsInflight.get(plugin.id) === task) {
        accountsInflight.delete(plugin.id);
      }
    }
  }

  async function getPluginAccounts(
    opts: { pluginId?: string; fresh?: boolean } = {},
  ): Promise<PluginPanelAccountsResponse> {
    const filterId = typeof opts.pluginId === 'string' ? opts.pluginId.trim() : '';
    const plugins = discoverPlugins().filter(
      (p) => p.enabled && Boolean(p.manifest.modelSync?.accountsEndpoint) && (!filterId || p.id === filterId),
    );
    if (plugins.length === 0) {
      return { ok: true, snapshots: [] };
    }
    const results = await Promise.all(
      plugins.map((plugin) => fetchPluginAccounts(plugin, { fresh: Boolean(opts.fresh) })),
    );
    return {
      ok: true,
      snapshots: results.filter((s): s is PluginPanelAccountsSnapshot => s !== null),
    };
  }

  async function runPluginAccountAction(body: unknown): Promise<PluginPanelAccountActionResponse> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new PluginPanelHttpError(400, 'Request body must be a JSON object');
    }
    const raw = body as Partial<PluginPanelAccountActionRequest> & Record<string, unknown>;
    const pluginId = typeof raw.pluginId === 'string' ? raw.pluginId.trim() : '';
    if (!pluginId) {
      throw new PluginPanelHttpError(400, 'pluginId is required');
    }
    const action = raw.action;
    if (action !== 'prefer' && action !== 'checkin' && action !== 'refresh') {
      throw new PluginPanelHttpError(400, 'action must be one of: prefer, checkin, refresh');
    }

    const plugin = getDiscoveredPlugin(pluginId);
    if (!plugin) {
      throw new PluginPanelHttpError(404, `Plugin panel not found: ${pluginId}`);
    }
    if (!plugin.enabled) {
      throw new PluginPanelHttpError(403, `Plugin pack "${plugin.name}" is disabled`);
    }
    const endpoint = plugin.manifest.modelSync?.accountActionEndpoint;
    if (!endpoint) {
      throw new PluginPanelHttpError(400, `Plugin pack "${plugin.name}" does not support account actions`);
    }

    const alive = await getAliveDaemon(plugin);
    if (!alive) {
      throw new PluginPanelHttpError(503, `Plugin daemon for "${plugin.name}" is not running`);
    }

    const forwardPayload: Record<string, string> = { action };
    for (const key of ['sourceId', 'vendor', 'region', 'accountId'] as const) {
      const cleaned = sanitizeCleanString(raw[key], 120);
      if (cleaned !== null) {
        forwardPayload[key] = cleaned;
      }
    }

    const { tokenHeader, internalToken } = getDaemonInternalToken(plugin, alive.runtime);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
    };
    if (internalToken) {
      headers[tokenHeader] = internalToken;
    }

    let res: RawHttpResult;
    try {
      res = await loopbackHttpRequest({
        port: alive.port,
        method: 'POST',
        path: endpoint,
        headers,
        body: JSON.stringify(forwardPayload),
        timeoutMs: ACCOUNT_ACTION_TIMEOUT_MS,
        maxResponseBytes: 2 * 1024 * 1024,
      });
    } catch (err) {
      invalidateAccountsCache(plugin.id);
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        snapshot: null,
      };
    }

    invalidateAccountsCache(plugin.id);

    let parsed: Record<string, unknown> | null = null;
    const rawText = res.body.toString('utf8').trim();
    if (rawText) {
      try {
        const candidate = JSON.parse(rawText) as unknown;
        if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
          parsed = candidate as Record<string, unknown>;
        }
      } catch {
        parsed = null;
      }
    }

    const ok = res.status >= 200 && res.status < 300 && parsed?.ok !== false;
    const message = sanitizeCleanString(parsed?.message, 300) ?? undefined;
    const error = !ok
      ? (sanitizeCleanString(parsed?.error, 300) ?? `HTTP ${res.status}`)
      : sanitizeCleanString(parsed?.error, 300) ?? undefined;

    let snapshot: PluginPanelAccountsSnapshot | null = null;
    if (parsed?.accounts !== undefined) {
      snapshot = sanitizeAccountsSnapshot(parsed.accounts, plugin);
    } else if (parsed?.snapshot !== undefined) {
      snapshot = sanitizeAccountsSnapshot(parsed.snapshot, plugin);
    }

    if (snapshot) {
      accountsCache.set(plugin.id, { snapshot, fetchedAt: Date.now() });
    } else if (ok && plugin.manifest.modelSync?.accountsEndpoint) {
      snapshot = await fetchPluginAccounts(plugin, { fresh: true });
    }

    return {
      ok,
      ...(message ? { message } : {}),
      ...(error ? { error } : {}),
      snapshot,
    };
  }

  // ---- Reverse Proxy Handler (NON-`/api/*`) ----

  async function handleProxyRequest(c: PluginPanelRouteContext): Promise<Response> {
    const remoteAddr = c.env?.incoming?.socket?.remoteAddress;
    if (!isLoopbackRemoteAddress(remoteAddr, allowMissingRemoteAddress)) {
      return new Response('Forbidden: loopback only', {
        status: 403,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    const rawReq = c.req.raw;
    const reqUrlStr = rawReq?.url ?? c.req.url ?? '';
    const method = (rawReq?.method ?? c.req.method ?? 'GET').toUpperCase();

    if (!ALLOWED_PROXY_METHODS.has(method)) {
      return new Response('Method Not Allowed', {
        status: 405,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    // Validate raw request path before WHATWG URL normalization converts `\` to `/` or collapses `..`/`%2e%2e`
    const rawNoQuery = reqUrlStr.split(/[?#]/, 1)[0] ?? '';
    const schemeIdx = rawNoQuery.indexOf('://');
    const rawPathOnly =
      schemeIdx >= 0
        ? (() => {
            const slashAfterHost = rawNoQuery.indexOf('/', schemeIdx + 3);
            return slashAfterHost >= 0 ? rawNoQuery.slice(slashAfterHost) : '/';
          })()
        : rawNoQuery || '/';
    if (!isSafePathRoute(rawPathOnly)) {
      return new Response('Bad Request: invalid path', {
        status: 400,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(reqUrlStr, 'http://127.0.0.1');
    } catch {
      return new Response('Bad Request', {
        status: 400,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    const pathMatch = /^\/plugin-panel\/([^/]+)\/([^/]+)(\/.*)?$/.exec(parsedUrl.pathname);
    if (!pathMatch) {
      return new Response('Not Found', {
        status: 404,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    const [, tokenParam, encodedIdParam, restSubpath = ''] = pathMatch;
    if (!timingSafeTokenEqual(tokenParam, panelSessionToken)) {
      return new Response('Forbidden: invalid session token', {
        status: 403,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    let pluginId: string;
    try {
      pluginId = decodeURIComponent(encodedIdParam);
    } catch {
      return new Response('Bad Request: invalid plugin ID encoding', {
        status: 400,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    const plugin = getDiscoveredPlugin(pluginId);
    if (!plugin) {
      return new Response('Not Found: plugin panel not installed', {
        status: 404,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        },
      });
    }
    if (!plugin.enabled) {
      return new Response('Forbidden: plugin pack is disabled', {
        status: 403,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    const readHeader = (name: string): string | undefined => {
      if (rawReq?.headers) return rawReq.headers.get(name) ?? undefined;
      return c.req.header?.(name);
    };

    // State-changing requests must come from Kitsune's own loopback origin (same-origin inside iframe)
    if (STATE_CHANGING_METHODS.has(method)) {
      const hostHeader = readHeader('host') ?? parsedUrl.host;
      const expectedPort = parsedUrl.port || extractPortFromHostHeader(hostHeader);
      const originHeader = readHeader('origin');
      const secFetchSite = readHeader('sec-fetch-site');

      if (!isAllowedProxyOrigin(originHeader, expectedPort || undefined)) {
        return new Response('Forbidden: untrusted Origin', {
          status: 403,
          headers: {
            'content-type': 'text/plain; charset=utf-8',
            'cache-control': 'no-store',
            'referrer-policy': 'no-referrer',
            'x-content-type-options': 'nosniff',
          },
        });
      }
      if (!isAllowedProxySecFetchSite(secFetchSite)) {
        return new Response('Forbidden: cross-site request blocked', {
          status: 403,
          headers: {
            'content-type': 'text/plain; charset=utf-8',
            'cache-control': 'no-store',
            'referrer-policy': 'no-referrer',
            'x-content-type-options': 'nosniff',
          },
        });
      }
    }

    const proxyPrefix = `/plugin-panel/${panelSessionToken}/${encodeURIComponent(plugin.id)}`;

    // Redirect empty subpath or bare `/` so browser relative URLs (`./panel.css`, `./invoke`) resolve inside proxyPrefix
    if (!restSubpath || restSubpath === '/') {
      const entry = plugin.manifest.entry;
      const sep = entry.includes('?') && parsedUrl.search ? '&' : '';
      const queryPart = sep ? parsedUrl.search.slice(1) : parsedUrl.search;
      return new Response(null, {
        status: 302,
        headers: {
          location: `${proxyPrefix}${entry}${sep}${queryPart}`,
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    const upstreamPath = restSubpath;
    if (!isSafePathRoute(upstreamPath)) {
      return new Response('Bad Request: invalid path', {
        status: 400,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        },
      });
    }
    const decodedSubpath = decodePathIteratively(upstreamPath);
    if (!decodedSubpath) {
      return new Response('Bad Request: invalid path encoding', {
        status: 400,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    // Defense-in-depth: block proxying shutdown, catalog, and `/internal/*` endpoints
    const normalizedSubpath = decodedSubpath.replace(/\/+$/, '') || '/';
    const normalizedEntry = plugin.manifest.entry.split('?')[0].replace(/\/+$/, '') || '/';
    const deniedPaths = new Set<string>();
    if (plugin.manifest.daemon.shutdown?.path) {
      deniedPaths.add(plugin.manifest.daemon.shutdown.path.replace(/\/+$/, '') || '/');
    }
    if (plugin.manifest.modelSync?.catalogEndpoint) {
      deniedPaths.add(plugin.manifest.modelSync.catalogEndpoint.replace(/\/+$/, '') || '/');
    }
    if (plugin.manifest.modelSync?.accountsEndpoint) {
      deniedPaths.add(plugin.manifest.modelSync.accountsEndpoint.replace(/\/+$/, '') || '/');
    }
    if (plugin.manifest.modelSync?.accountActionEndpoint) {
      deniedPaths.add(plugin.manifest.modelSync.accountActionEndpoint.replace(/\/+$/, '') || '/');
    }
    const isInternalPath =
      (normalizedSubpath === '/internal' || normalizedSubpath.startsWith('/internal/')) &&
      !(normalizedEntry === '/internal' || normalizedEntry.startsWith('/internal/'));
    if (deniedPaths.has(normalizedSubpath) || isInternalPath) {
      return new Response('Forbidden: internal control endpoint cannot be proxied', {
        status: 403,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        },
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
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        },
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
      const contentLengthHeader = readHeader('content-length');
      if (contentLengthHeader !== undefined && contentLengthHeader.trim() !== '') {
        const declaredLen = Number(contentLengthHeader);
        if (Number.isFinite(declaredLen) && declaredLen > MAX_PROXY_REQUEST_BYTES) {
          return new Response('Payload Too Large', {
            status: 413,
            headers: {
              'content-type': 'text/plain; charset=utf-8',
              'cache-control': 'no-store',
              'referrer-policy': 'no-referrer',
              'x-content-type-options': 'nosniff',
            },
          });
        }
      }
      if (rawReq?.body) {
        const reader = rawReq.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            total += value.byteLength;
            if (total > MAX_PROXY_REQUEST_BYTES) {
              void reader.cancel().catch(() => undefined);
              return new Response('Payload Too Large', {
                status: 413,
                headers: {
                  'content-type': 'text/plain; charset=utf-8',
                  'cache-control': 'no-store',
                  'referrer-policy': 'no-referrer',
                  'x-content-type-options': 'nosniff',
                },
              });
            }
            chunks.push(value);
          }
        }
        reqBody = Buffer.concat(chunks);
      } else if (rawReq) {
        reqBody = Buffer.from(await rawReq.arrayBuffer());
      } else if (typeof c.req.arrayBuffer === 'function') {
        reqBody = Buffer.from(await c.req.arrayBuffer());
      } else {
        reqBody = Buffer.from(await c.req.text(), 'utf8');
      }
      if (reqBody.byteLength > MAX_PROXY_REQUEST_BYTES) {
        return new Response('Payload Too Large', {
          status: 413,
          headers: {
            'content-type': 'text/plain; charset=utf-8',
            'cache-control': 'no-store',
            'referrer-policy': 'no-referrer',
            'x-content-type-options': 'nosniff',
          },
        });
      }
    }

    const isInvokePost = method === 'POST' && (normalizedSubpath === '/invoke' || normalizedSubpath.endsWith('/invoke'));
    const timeoutMs = isInvokePost ? PROXY_INVOKE_TIMEOUT_MS : PROXY_UPSTREAM_TIMEOUT_MS;

    let upstreamRes: LoopbackStreamResult | RawHttpResult;
    try {
      upstreamRes = await openLoopbackProxyRequest({
        port: running.port,
        method,
        path: upstreamTarget,
        headers: upstreamHeaders,
        body: reqBody,
        timeoutMs,
        signal: rawReq?.signal,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return new Response(`Bad Gateway: ${msg}`, {
        status: 502,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        },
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

    for (const hName of SAFE_FORWARDED_RES_HEADERS) {
      const val = upstreamRes.headers[hName];
      if (typeof val === 'string' && val) {
        outHeaders.set(hName, val);
      } else if (Array.isArray(val) && val.length > 0) {
        outHeaders.set(hName, val.join(', '));
      }
    }
    outHeaders.set('referrer-policy', 'no-referrer');
    outHeaders.set('x-content-type-options', 'nosniff');

    // Rewrite root-relative, absolute self-origin, and relative redirects; drop protocol-relative `//` & cross-origin
    const loc = upstreamRes.headers.location;
    if (typeof loc === 'string') {
      const rewrittenLoc = rewriteProxyLocation(loc, proxyPrefix, running.port, upstreamPath);
      if (rewrittenLoc) {
        outHeaders.set('location', rewrittenLoc);
      }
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

    if ('isSse' in upstreamRes && upstreamRes.isSse) {
      outHeaders.set('cache-control', 'no-cache, no-store');
      outHeaders.set('x-accel-buffering', 'no');
      return new Response(method === 'HEAD' ? null : upstreamRes.stream, {
        status: upstreamRes.status,
        headers: outHeaders,
      });
    }

    const isNullBodyStatus =
      upstreamRes.status === 204 || upstreamRes.status === 205 || upstreamRes.status === 304;
    return new Response(
      method === 'HEAD' || isNullBodyStatus ? null : new Uint8Array((upstreamRes as RawHttpResult).body),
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
      if (!p) return true;
      return p.manifest.daemon.stopOnExit !== undefined
        ? p.manifest.daemon.stopOnExit
        : p.manifest.daemon.stopOnDisable !== false;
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
    getPluginAccounts,
    runPluginAccountAction,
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

  const allowMissingLoopback = Boolean(ctx.allowMissingRemoteAddress);
  const assertLoopbackApi = (c: PluginPanelRouteContext): void => {
    const remoteAddr = c.env?.incoming?.socket?.remoteAddress;
    if (!isLoopbackRemoteAddress(remoteAddr, allowMissingLoopback)) {
      throw new PluginPanelHttpError(403, 'Forbidden: loopback only');
    }
  };

  // 8. GET /api/plugin-panels/accounts?pluginId=...&fresh=1
  app.get(
    '/api/plugin-panels/accounts',
    wrap((c) => {
      assertLoopbackApi(c);
      const pluginId = c.req.query('pluginId') ?? undefined;
      const freshRaw = (c.req.query('fresh') ?? '').trim().toLowerCase();
      const fresh = freshRaw === '1' || freshRaw === 'true';
      return service.getPluginAccounts({ pluginId, fresh });
    }),
  );

  // 9. POST /api/plugin-panels/account-action
  app.post(
    '/api/plugin-panels/account-action',
    wrap(async (c) => {
      assertLoopbackApi(c);
      return service.runPluginAccountAction(await readJsonBody(c));
    }),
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
