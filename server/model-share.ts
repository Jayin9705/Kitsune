import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import fallbackAgentsCatalog from '../shared/agents.json';
import type {
  AccountModelShareRule,
  ModelShareConfigFile,
  ModelShareStatePayload,
  ShareableAccountInfo,
  SharedModelEntry,
  SourceModelsPayload,
  TargetAgentShareOption,
} from '../shared/v122-types';

// ============================================================================
// Public Types & Error
// ============================================================================

export class ModelShareHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ModelShareHttpError';
    this.status = status;
  }
}

export interface ModelShareHostLike {
  agentCards?: Array<{ id: string; label?: string; installed?: boolean; hidden?: boolean }>;
  agents?: Array<{ id: string; label?: string; installed?: boolean; hidden?: boolean }>;
  cliRows?: (
    refresh?: boolean,
  ) => Promise<Array<{ id: string; label?: string; installed?: boolean; path?: string; version?: string }>>;
  getCatalog?: (agent: string, arg?: unknown) => Promise<unknown>;
  refreshCatalog?: (agent: string) => Promise<unknown>;
  accountPool?: (agent: string) => unknown[];
  accountsEmitter?: { emit?: () => void };
}

export interface ModelShareHonoAppLike {
  get: (path: string, handler: (c: ModelShareRouteContext) => unknown) => unknown;
  post: (path: string, handler: (c: ModelShareRouteContext) => unknown) => unknown;
}

export interface ModelShareRouteContext {
  req: {
    query: (name: string) => string | undefined;
    text: () => Promise<string>;
  };
  json: (data: unknown, status?: number) => unknown;
}

export interface ModelShareServiceOptions {
  host?: ModelShareHostLike | null;
  router?: unknown;
  homeDir: string;
  /** Optional explicit portable accounts root (defaults to JAY_ACCOUNTS_ROOT or portable sibling). */
  accountsRoot?: string;
  /** Optional custom fetch implementation (used in tests). */
  fetchImpl?: typeof fetch;
  /** Model discovery cache TTL in ms (default 120_000). */
  modelsCacheTtlMs?: number;
  log?: (msg: string) => void;
}

export interface ModelShareMountContext extends ModelShareServiceOptions {
  app: ModelShareHonoAppLike;
}

export interface RuntimeWireSpec {
  probedAt: string;
  vendorOpenAIChecked: true;
  chatCompletions: 'present' | 'absent';
  responses: 'present' | 'absent';
  anthropicMessages: 'present' | 'absent';
  anthropicBaseURL?: string;
  openaiBaseURL?: string;
}

export interface RuntimeVirtualShareProvider {
  id: string;
  kind: 'openai-compatible' | 'openai' | 'anthropic' | 'google';
  name: string;
  baseURL: string;
  origin: 'account-share';
  credential: {
    source: 'account-share';
    accountId: string;
    agent: string;
  };
  wire: RuntimeWireSpec;
  createdAt: string;
  updatedAt: string;
}

export interface RuntimeVirtualShareProfile {
  id: string;
  name: string;
  providerId: string;
  modelId: string;
  agents: string[];
  contextWindow: number | null;
  maxOutputTokens: number | null;
  efforts: null;
  effort: null;
  headerRules: null;
  requestBodyRules: null;
  createdAt: string;
  updatedAt: string;
}

export interface RuntimeModelShareRegistry {
  providers: RuntimeVirtualShareProvider[];
  profiles: RuntimeVirtualShareProfile[];
  rules: Record<string, AccountModelShareRule>;
  updatedAt: string;
}

interface RawAccountRecord {
  id: string;
  agent: string;
  token?: string;
  kind?: string;
  label?: string;
  email?: string;
  orgName?: string;
  subscriptionType?: string;
  addedAt?: string;
}

interface AccountsStoreData {
  agent_accounts: RawAccountRecord[];
  current_agent_account: Record<string, string>;
}

export interface ExtractedAccountShareMeta {
  info: ShareableAccountInfo;
  wire: RuntimeWireSpec | null;
  resolveSecret: () => string | null;
  accountDir: string;
}

// ============================================================================
// Constants & Labels
// ============================================================================

const DEFAULT_MODELS_CACHE_TTL_MS = 120_000;
const MODEL_FETCH_TIMEOUT_MS = 10_000;
const HOST_CATALOG_TIMEOUT_MS = 3_000;

export const SUPPORTED_TARGET_AGENT_IDS = [
  'kitsune',
  'claude',
  'codex',
  'antigravity',
  'opencode',
  'pi',
  'qwen',
  'kimi',
  'zcode',
  'dsh',
  'gemini',
] as const;

const SUPPORTED_TARGET_SET = new Set<string>(SUPPORTED_TARGET_AGENT_IDS);

const AGENT_LABEL_FALLBACK: Record<string, string> = Object.fromEntries(
  (Array.isArray((fallbackAgentsCatalog as { agents?: Array<{ id: string; label?: string }> }).agents)
    ? (fallbackAgentsCatalog as { agents: Array<{ id: string; label?: string }> }).agents
    : []
  ).map((a) => [a.id, a.label || a.id]),
);

const MISTRAL_FRIENDLY_LABELS: Record<string, string> = {
  'mistral-large-4': 'Mistral Large 4',
  'mistral-large-4-0': 'Mistral Large 4',
  'mistral-large-2512': 'Mistral Large 2512',
  'mistral-large-latest': 'Mistral Large',
  'mistral-medium-3.5': 'Mistral Medium 3.5',
  'mistral-medium-3-5': 'Mistral Medium 3.5',
  'mistral-medium-2604': 'Mistral Medium 3.5',
  'mistral-medium-latest': 'Mistral Medium 3.5',
  'mistral-vibe-cli-latest': 'Mistral Vibe CLI',
  'mistral-vibe-cli-with-tools': 'Mistral Vibe CLI (Tools)',
  'mistral-small-2603': 'Mistral Small 2603',
  'mistral-small-latest': 'Mistral Small',
  'codestral-2508': 'Codestral 2508',
  'codestral-latest': 'Codestral',
  'deepseek-v4-1-flash-1017': 'DeepSeek V4.1 Flash',
  'zai-glm-5-4': 'GLM-5.4',
  'zai-glm-5-3': 'GLM-5.3',
  'zai-glm-5-3-flash': 'GLM-5.3 Flash',
  'zai-glm-5-3-flash-vibe-free': 'GLM-5.3 Flash (Free)',
};

const MISTRAL_NON_CHAT_RE =
  /^(?:voxtral|mistral-embed|codestral-embed|mistral-moderation|mistral-ocr|mistral-tts|mistral-transcribe)/i;
const OPENAI_NON_CHAT_RE =
  /^(?:whisper|tts-|dall-e|text-embedding|omni-moderation|text-moderation|sora-|gpt-image-|babbage-|davinci-)/i;

// ============================================================================
// Pure Helpers (Paths, Atomic I/O, Model Normalization, Bridge Matrix)
// ============================================================================

export function safeAccountId(id: string): string {
  const safe = String(id || '').replace(/[^A-Za-z0-9_-]/g, '_');
  if (!safe) throw new Error('accountId is required');
  return safe;
}

export function resolveAccountsRoot(homeDir: string, explicitRoot?: string): string {
  if (explicitRoot && explicitRoot.trim()) {
    return path.resolve(explicitRoot.trim());
  }
  const envRoot = (process.env.JAY_ACCOUNTS_ROOT || '').trim();
  if (envRoot) {
    return path.resolve(envRoot);
  }
  const resolvedHome = path.resolve(homeDir);
  const parent = path.dirname(resolvedHome);
  const homeBase = path.basename(resolvedHome).toLowerCase();
  const parentBase = path.basename(parent).toLowerCase();
  if (homeBase === 'home' && (parentBase === '.kitsune-data' || parentBase === '.jay-data')) {
    return path.join(path.dirname(parent), 'accounts');
  }
  return path.join(resolvedHome, 'accounts');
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

function normalizeHttpBaseUrl(raw: unknown, appendV1 = false): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/\s]+/i.test(trimmed)) return null;
  if (appendV1 && !/\/v1$/i.test(trimmed)) {
    return `${trimmed}/v1`;
  }
  return trimmed;
}

function readDotEnvKey(envPath: string, keyName: string): string | null {
  try {
    if (!fs.existsSync(envPath)) return null;
    const txt = fs.readFileSync(envPath, 'utf8');
    const re = new RegExp(`^\\s*(?:export\\s+)?${keyName}\\s*=\\s*(.+?)\\s*$`, 'm');
    const m = re.exec(txt);
    if (!m) return null;
    const val = m[1].replace(/^["']|["']$/g, '').trim();
    return val || null;
  } catch {
    return null;
  }
}

function readVibeWhoamiApiBase(vibeDir: string): string {
  const raw = safeReadJson<Record<string, { stored_at_timestamp?: number; payload?: { api_base?: string } }>>(
    path.join(vibeDir, 'whoami_cache.json'),
  );
  if (raw && typeof raw === 'object') {
    let bestStamp = -1;
    let bestUrl: string | null = null;
    for (const entry of Object.values(raw)) {
      const candidate = normalizeHttpBaseUrl(entry?.payload?.api_base, true);
      if (!candidate) continue;
      const stamp = Number(entry?.stored_at_timestamp) || 0;
      if (bestUrl === null || stamp >= bestStamp) {
        bestStamp = stamp;
        bestUrl = candidate;
      }
    }
    if (bestUrl) return bestUrl;
  }
  return 'https://api.mistral.ai/v1';
}

function readYamlKey(filePath: string, keys: string[]): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const txt = fs.readFileSync(filePath, 'utf8');
    for (const k of keys) {
      const re = new RegExp(`^\\s*${k}\\s*:\\s*(.+?)\\s*$`, 'mi');
      const m = re.exec(txt);
      if (m) {
        const val = m[1].replace(/^["']|["']$/g, '').trim();
        if (val && !val.startsWith('enc:')) return val;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function getAgentDisplayLabel(agentId: string, host?: ModelShareHostLike | null): string {
  const fromCards =
    host?.agentCards?.find((c) => c.id === agentId)?.label ||
    host?.agents?.find((c) => c.id === agentId)?.label;
  if (fromCards && fromCards.trim()) return fromCards.trim();
  return AGENT_LABEL_FALLBACK[agentId] || agentId;
}

export function formatFriendlyMistralLabel(modelId: string): string {
  const lower = modelId.toLowerCase();
  if (MISTRAL_FRIENDLY_LABELS[lower]) {
    return MISTRAL_FRIENDLY_LABELS[lower];
  }
  if (/^zai-glm-/i.test(modelId)) {
    const rest = modelId.slice(8);
    const parts = rest.split('-');
    if (parts.length >= 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
      const suffix = parts
        .slice(2)
        .map((p) => (p ? p[0].toUpperCase() + p.slice(1) : ''))
        .join(' ');
      return `GLM-${parts[0]}.${parts[1]}${suffix ? ` ${suffix}` : ''}`;
    }
    return `GLM-${rest}`;
  }
  if (/^deepseek-v(\d+)-(\d+)(?:-([a-z]+))?/i.test(modelId)) {
    const m = /^deepseek-v(\d+)-(\d+)(?:-([a-z]+))?/i.exec(modelId);
    if (m) {
      const tag = m[3] ? ` ${m[3][0].toUpperCase()}${m[3].slice(1)}` : '';
      return `DeepSeek V${m[1]}.${m[2]}${tag}`;
    }
  }
  if (/^(?:mistral|codestral|devstral|magistral|ministral|pixtral|open-mistral)/i.test(modelId)) {
    return modelId
      .split('-')
      .map((part) => (/^\d/.test(part) ? part : part ? part[0].toUpperCase() + part.slice(1) : ''))
      .join(' ');
  }
  return modelId;
}

export function parseMistralModelsResponse(payload: unknown): SharedModelEntry[] {
  const rawList = Array.isArray((payload as { data?: unknown[] })?.data)
    ? ((payload as { data: unknown[] }).data as Array<Record<string, unknown>>)
    : Array.isArray(payload)
      ? (payload as Array<Record<string, unknown>>)
      : [];

  // Group by canonical name (`name || id`), preferring exact canonical entry `id === canon`.
  const byCanonical = new Map<
    string,
    { item: Record<string, unknown>; isCanonical: boolean; order: number }
  >();

  let order = 0;
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || /[\x00-\x1f]/.test(id)) continue;
    if (MISTRAL_NON_CHAT_RE.test(id)) continue;

    const caps =
      item.capabilities && typeof item.capabilities === 'object'
        ? (item.capabilities as Record<string, unknown>)
        : null;
    if (caps) {
      if (caps.completion_chat !== true) continue;
    } else if (/embed|moderation|ocr|transcribe|tts|whisper|audio/i.test(id)) {
      continue;
    }

    const rawName = typeof item.name === 'string' ? item.name.trim() : '';
    const canon = rawName && !MISTRAL_NON_CHAT_RE.test(rawName) ? rawName : id;
    const isCanonical = id === canon;
    const existing = byCanonical.get(canon);
    if (!existing) {
      byCanonical.set(canon, { item, isCanonical, order: order++ });
    } else if (isCanonical && !existing.isCanonical) {
      byCanonical.set(canon, { item, isCanonical: true, order: existing.order });
    }
  }

  const out: SharedModelEntry[] = [];
  const entries = [...byCanonical.entries()].sort((a, b) => a[1].order - b[1].order);
  for (const [canon, { item }] of entries) {
    const id = (typeof item.id === 'string' && item.id.trim()) || canon;
    const caps =
      item.capabilities && typeof item.capabilities === 'object'
        ? (item.capabilities as Record<string, unknown>)
        : {};
    const maxCtx =
      typeof item.max_context_length === 'number' && Number.isFinite(item.max_context_length) && item.max_context_length > 0
        ? Math.floor(item.max_context_length)
        : typeof item.context_window === 'number' && Number.isFinite(item.context_window) && item.context_window > 0
          ? Math.floor(item.context_window)
          : null;
    const reasoning =
      caps.reasoning === true ||
      (caps.reasoning !== false &&
        /magistral|reasoning|zai-glm-5|mistral-large-4|mistral-medium-3\.5|deepseek-v4/i.test(id));
    const vision = caps.vision === true;
    const tools = caps.function_calling !== false;

    out.push({
      id,
      label: formatFriendlyMistralLabel(id),
      contextWindow: maxCtx,
      reasoning,
      vision,
      tools,
    });
  }

  return out;
}

export function resolveTargetBridgeMode(
  targetAgentId: string,
  protocolKind: ShareableAccountInfo['protocolKind'],
  wire?: RuntimeWireSpec | null,
  upstreamBaseURL?: string,
): { supported: boolean; bridgeMode: TargetAgentShareOption['bridgeMode'] } {
  if (protocolKind === 'unsupported') {
    return { supported: false, bridgeMode: 'unsupported' };
  }

  const hasChat = wire
    ? wire.chatCompletions === 'present'
    : protocolKind === 'openai-compatible' || protocolKind === 'openai';
  const hasResponses = wire ? wire.responses === 'present' : protocolKind === 'openai';
  const hasAnthropic = wire ? wire.anthropicMessages === 'present' : protocolKind === 'anthropic';
  const isGoogle = protocolKind === 'google';

  switch (targetAgentId) {
    case 'kitsune':
      // kitsune-agent only speaks /chat/completions (openai) and /v1/messages (anthropic);
      // responses-only providers cannot be reached directly.
      if (isGoogle) return { supported: false, bridgeMode: 'unsupported' };
      if (hasAnthropic || hasChat) return { supported: true, bridgeMode: 'direct' };
      return { supported: false, bridgeMode: 'unsupported' };

    case 'claude':
      if (isGoogle) return { supported: false, bridgeMode: 'unsupported' };
      if (hasAnthropic) return { supported: true, bridgeMode: 'direct' };
      if (hasChat || hasResponses) return { supported: true, bridgeMode: 'anthropic-bridge' };
      return { supported: false, bridgeMode: 'unsupported' };

    case 'codex':
      if (isGoogle) return { supported: false, bridgeMode: 'unsupported' };
      if (hasResponses) return { supported: true, bridgeMode: 'direct' };
      if (hasChat) return { supported: true, bridgeMode: 'responses-bridge' };
      return { supported: false, bridgeMode: 'unsupported' };

    case 'antigravity': {
      if (isGoogle) return { supported: true, bridgeMode: 'direct' };
      if (hasChat && (protocolKind === 'openai' || protocolKind === 'openai-compatible')) {
        const base = (wire?.openaiBaseURL || upstreamBaseURL || '').replace(/\/+$/, '');
        if (!base || /\/v1$/i.test(base)) {
          return { supported: true, bridgeMode: 'direct' };
        }
      }
      return { supported: false, bridgeMode: 'unsupported' };
    }

    case 'opencode':
      if (isGoogle) return { supported: false, bridgeMode: 'unsupported' };
      if (hasAnthropic || hasResponses || hasChat) return { supported: true, bridgeMode: 'direct' };
      return { supported: false, bridgeMode: 'unsupported' };

    case 'pi':
      if (isGoogle) return { supported: false, bridgeMode: 'unsupported' };
      if (hasAnthropic) return { supported: true, bridgeMode: 'direct' };
      if (hasChat || hasResponses) return { supported: true, bridgeMode: 'anthropic-bridge' };
      return { supported: false, bridgeMode: 'unsupported' };

    case 'qwen':
      if (isGoogle) return { supported: false, bridgeMode: 'unsupported' };
      if (hasChat) return { supported: true, bridgeMode: 'direct' };
      return { supported: false, bridgeMode: 'unsupported' };

    case 'kimi':
      if (isGoogle) return { supported: false, bridgeMode: 'unsupported' };
      if (hasChat) return { supported: true, bridgeMode: 'direct' };
      return { supported: false, bridgeMode: 'unsupported' };

    case 'zcode':
      if (isGoogle) return { supported: false, bridgeMode: 'unsupported' };
      if (hasAnthropic || hasResponses || hasChat) return { supported: true, bridgeMode: 'direct' };
      return { supported: false, bridgeMode: 'unsupported' };

    case 'dsh':
      if (isGoogle) return { supported: false, bridgeMode: 'unsupported' };
      if (hasAnthropic) return { supported: true, bridgeMode: 'direct' };
      if (hasChat || hasResponses) return { supported: true, bridgeMode: 'anthropic-bridge' };
      return { supported: false, bridgeMode: 'unsupported' };

    case 'gemini':
      if (isGoogle) return { supported: true, bridgeMode: 'direct' };
      return { supported: false, bridgeMode: 'unsupported' };

    default:
      return { supported: false, bridgeMode: 'unsupported' };
  }
}

// ============================================================================
// Account Credential Extraction (NEVER leaks raw keys into HTTP payloads)
// ============================================================================

export function extractAccountShareMeta(
  acct: RawAccountRecord,
  accountsRoot: string,
  currentByAgent: Record<string, string>,
  host?: ModelShareHostLike | null,
): ExtractedAccountShareMeta {
  const accountId = String(acct.id || '').trim();
  const sourceAgent = String(acct.agent || '').trim();
  const kind = String(acct.kind || (acct.token ? 'token' : 'home')).trim();
  const sourceAgentLabel = getAgentDisplayLabel(sourceAgent, host);
  const label =
    (typeof acct.label === 'string' && acct.label.trim()) ||
    (typeof acct.email === 'string' && acct.email.trim()) ||
    accountId;
  const email = typeof acct.email === 'string' && acct.email.trim() ? acct.email.trim() : undefined;
  const current = currentByAgent[sourceAgent] === accountId;
  const dir = accountId ? path.join(accountsRoot, sourceAgent, safeAccountId(accountId)) : '';
  const tokenSecret = typeof acct.token === 'string' && acct.token.trim() ? acct.token.trim() : null;
  const nowIso = new Date().toISOString();

  const makeWire = (spec: Omit<RuntimeWireSpec, 'probedAt' | 'vendorOpenAIChecked'>): RuntimeWireSpec => ({
    probedAt: nowIso,
    vendorOpenAIChecked: true,
    ...spec,
  });

  const makeResult = (
    patch: {
      shareable: boolean;
      unavailableReason?: string;
      protocolKind: ShareableAccountInfo['protocolKind'];
      upstreamBaseURL?: string;
    },
    wire: RuntimeWireSpec | null,
    resolveSecret: () => string | null,
  ): ExtractedAccountShareMeta => ({
    info: {
      accountId,
      sourceAgent,
      sourceAgentLabel,
      label,
      ...(email ? { email } : {}),
      kind,
      current,
      shareable: patch.shareable,
      ...(patch.unavailableReason ? { unavailableReason: patch.unavailableReason } : {}),
      protocolKind: patch.protocolKind,
      ...(patch.upstreamBaseURL ? { upstreamBaseURL: patch.upstreamBaseURL } : {}),
    },
    wire,
    resolveSecret,
    accountDir: dir,
  });

  if (kind === 'rental') {
    return makeResult(
      {
        shareable: false,
        unavailableReason: '租用账号不支持跨智能体共享',
        protocolKind: 'unsupported',
      },
      null,
      () => null,
    );
  }

  switch (sourceAgent) {
    case 'vibe': {
      const vibeDir = path.join(dir, '.vibe');
      const baseURL = readVibeWhoamiApiBase(vibeDir);
      const readKey = () => {
        if (kind === 'token' && tokenSecret) return tokenSecret;
        return readDotEnvKey(path.join(vibeDir, '.env'), 'MISTRAL_API_KEY') || tokenSecret;
      };
      if (readKey()) {
        return makeResult(
          {
            shareable: true,
            protocolKind: 'openai-compatible',
            upstreamBaseURL: baseURL,
          },
          makeWire({
            chatCompletions: 'present',
            responses: 'absent',
            anthropicMessages: 'absent',
          }),
          readKey,
        );
      }
      return makeResult(
        {
          shareable: false,
          unavailableReason: '未找到 MISTRAL_API_KEY（请先登录 Vibe 账号）',
          protocolKind: 'openai-compatible',
          upstreamBaseURL: baseURL,
        },
        null,
        () => null,
      );
    }

    case 'claude': {
      if (kind === 'token' && tokenSecret) {
        return makeResult(
          {
            shareable: true,
            protocolKind: 'anthropic',
            upstreamBaseURL: 'https://api.anthropic.com',
          },
          makeWire({
            anthropicMessages: 'present',
            chatCompletions: 'absent',
            responses: 'absent',
          }),
          () => tokenSecret,
        );
      }
      return makeResult(
        {
          shareable: false,
          unavailableReason: 'Claude OAuth 登录凭证不支持跨智能体共享，请使用 API Key 账号',
          protocolKind: 'unsupported',
        },
        null,
        () => null,
      );
    }

    case 'codex': {
      if (kind === 'token' && tokenSecret) {
        return makeResult(
          {
            shareable: true,
            protocolKind: 'openai',
            upstreamBaseURL: 'https://api.openai.com/v1',
          },
          makeWire({
            responses: 'present',
            chatCompletions: 'present',
            anthropicMessages: 'absent',
          }),
          () => tokenSecret,
        );
      }
      const readCodexKey = () => {
        const auth = safeReadJson<{ auth_mode?: string; OPENAI_API_KEY?: string }>(path.join(dir, 'auth.json'));
        if (auth && auth.auth_mode === 'apikey' && typeof auth.OPENAI_API_KEY === 'string' && auth.OPENAI_API_KEY.trim()) {
          return auth.OPENAI_API_KEY.trim();
        }
        return null;
      };
      if (readCodexKey()) {
        return makeResult(
          {
            shareable: true,
            protocolKind: 'openai',
            upstreamBaseURL: 'https://api.openai.com/v1',
          },
          makeWire({
            responses: 'present',
            chatCompletions: 'present',
            anthropicMessages: 'absent',
          }),
          readCodexKey,
        );
      }
      return makeResult(
        {
          shareable: false,
          unavailableReason: 'Codex ChatGPT OAuth 账号不支持跨智能体共享，仅 API Key 账号支持共享',
          protocolKind: 'unsupported',
        },
        null,
        () => null,
      );
    }

    case 'dsh': {
      const readDshKey = () => {
        if (tokenSecret) return tokenSecret;
        return readYamlKey(path.join(dir, '.credentials.yaml'), ['DEEPSEEK_API_KEY', 'api_key', 'apiKey']);
      };
      if (readDshKey()) {
        return makeResult(
          {
            shareable: true,
            protocolKind: 'openai-compatible',
            upstreamBaseURL: 'https://api.deepseek.com/v1',
          },
          makeWire({
            chatCompletions: 'present',
            responses: 'absent',
            anthropicMessages: 'present',
            anthropicBaseURL: 'https://api.deepseek.com/anthropic',
          }),
          readDshKey,
        );
      }
      return makeResult(
        {
          shareable: false,
          unavailableReason: '未找到可用的 DeepSeek API Key',
          protocolKind: 'unsupported',
        },
        null,
        () => null,
      );
    }

    case 'zcode': {
      const readZcodeKey = () => {
        if (tokenSecret) return tokenSecret;
        const creds = safeReadJson<Record<string, unknown>>(path.join(dir, 'credentials.json'));
        for (const k of ['api_key', 'apiKey', 'ZCODE_API_KEY', 'ZAI_API_KEY']) {
          const val = creds?.[k];
          if (typeof val === 'string' && val.trim() && !val.trim().startsWith('enc:')) {
            return val.trim();
          }
        }
        return null;
      };
      if (readZcodeKey()) {
        return makeResult(
          {
            shareable: true,
            protocolKind: 'anthropic',
            upstreamBaseURL: 'https://api.z.ai/api/anthropic',
          },
          makeWire({
            anthropicMessages: 'present',
            chatCompletions: 'absent',
            responses: 'absent',
          }),
          readZcodeKey,
        );
      }
      return makeResult(
        {
          shareable: false,
          unavailableReason: 'ZCode 系统加密凭证不支持跨智能体共享，请使用 API Key 账号',
          protocolKind: 'unsupported',
        },
        null,
        () => null,
      );
    }

    case 'qwen': {
      const readQwenSettings = () =>
        safeReadJson<{
          security?: { auth?: { apiKey?: string; baseUrl?: string } };
          apiKey?: string;
          baseUrl?: string;
        }>(path.join(dir, 'settings.json'));
      const readQwenKey = () => {
        if (tokenSecret) return tokenSecret;
        const cfg = readQwenSettings();
        const k = cfg?.security?.auth?.apiKey || cfg?.apiKey;
        return typeof k === 'string' && k.trim() ? k.trim() : null;
      };
      if (readQwenKey()) {
        const cfg = readQwenSettings();
        const baseURL =
          normalizeHttpBaseUrl(cfg?.security?.auth?.baseUrl || cfg?.baseUrl) ||
          'https://dashscope.aliyuncs.com/compatible-mode/v1';
        return makeResult(
          {
            shareable: true,
            protocolKind: 'openai-compatible',
            upstreamBaseURL: baseURL,
          },
          makeWire({
            chatCompletions: 'present',
            responses: 'absent',
            anthropicMessages: 'absent',
          }),
          readQwenKey,
        );
      }
      return makeResult(
        {
          shareable: false,
          unavailableReason: 'Qwen OAuth 账号不支持跨智能体共享，仅 API Key 账号支持共享',
          protocolKind: 'unsupported',
        },
        null,
        () => null,
      );
    }

    case 'kimi': {
      if (tokenSecret) {
        return makeResult(
          {
            shareable: true,
            protocolKind: 'openai-compatible',
            upstreamBaseURL: 'https://api.moonshot.ai/v1',
          },
          makeWire({
            chatCompletions: 'present',
            responses: 'absent',
            anthropicMessages: 'present',
            anthropicBaseURL: 'https://api.moonshot.ai/anthropic',
          }),
          () => tokenSecret,
        );
      }
      return makeResult(
        {
          shareable: false,
          unavailableReason: 'Kimi 本地 OAuth 凭证不支持跨智能体共享，请使用 API Key 账号',
          protocolKind: 'unsupported',
        },
        null,
        () => null,
      );
    }

    case 'grok': {
      const readGrokKey = () => {
        if (tokenSecret) return tokenSecret;
        const auth = safeReadJson<Record<string, unknown>>(path.join(dir, 'auth.json'));
        for (const k of ['XAI_API_KEY', 'api_key', 'apiKey', 'token']) {
          const val = auth?.[k];
          if (typeof val === 'string' && val.trim()) return val.trim();
        }
        return null;
      };
      if (readGrokKey()) {
        return makeResult(
          {
            shareable: true,
            protocolKind: 'openai-compatible',
            upstreamBaseURL: 'https://api.x.ai/v1',
          },
          makeWire({
            chatCompletions: 'present',
            responses: 'present',
            anthropicMessages: 'absent',
          }),
          readGrokKey,
        );
      }
      return makeResult(
        {
          shareable: false,
          unavailableReason: '未找到可用的 Grok API Key',
          protocolKind: 'unsupported',
        },
        null,
        () => null,
      );
    }

    case 'gemini': {
      if (kind === 'token' && tokenSecret) {
        return makeResult(
          {
            shareable: true,
            protocolKind: 'google',
            upstreamBaseURL: 'https://generativelanguage.googleapis.com/v1beta',
          },
          makeWire({
            chatCompletions: 'absent',
            responses: 'absent',
            anthropicMessages: 'absent',
          }),
          () => tokenSecret,
        );
      }
      return makeResult(
        {
          shareable: false,
          unavailableReason: 'Gemini OAuth 账号不支持跨智能体共享，请使用 API Key 账号',
          protocolKind: 'unsupported',
        },
        null,
        () => null,
      );
    }

    case 'opencode':
    case 'pi': {
      if (kind === 'token' && tokenSecret) {
        return makeResult(
          {
            shareable: true,
            protocolKind: 'openai',
            upstreamBaseURL: 'https://api.openai.com/v1',
          },
          makeWire({
            responses: 'present',
            chatCompletions: 'present',
            anthropicMessages: 'absent',
          }),
          () => tokenSecret,
        );
      }
      const authPath =
        sourceAgent === 'opencode'
          ? path.join(dir, 'data', 'opencode', 'auth.json')
          : path.join(dir, 'auth.json');
      const readProviderAuth = () => {
        const auth = safeReadJson<Record<string, unknown>>(authPath);
        if (!auth || typeof auth !== 'object') return null;
        const openaiObj = auth.openai as Record<string, unknown> | undefined;
        if (openaiObj && typeof openaiObj.key === 'string' && openaiObj.key.trim()) {
          return { kind: 'openai' as const, key: openaiObj.key.trim(), baseURL: 'https://api.openai.com/v1' };
        }
        const anthropicObj = auth.anthropic as Record<string, unknown> | undefined;
        if (anthropicObj && typeof anthropicObj.key === 'string' && anthropicObj.key.trim()) {
          return { kind: 'anthropic' as const, key: anthropicObj.key.trim(), baseURL: 'https://api.anthropic.com' };
        }
        if (typeof auth.OPENAI_API_KEY === 'string' && auth.OPENAI_API_KEY.trim()) {
          return { kind: 'openai' as const, key: auth.OPENAI_API_KEY.trim(), baseURL: 'https://api.openai.com/v1' };
        }
        return null;
      };
      const found = readProviderAuth();
      if (found) {
        return makeResult(
          {
            shareable: true,
            protocolKind: found.kind,
            upstreamBaseURL: found.baseURL,
          },
          found.kind === 'anthropic'
            ? makeWire({ anthropicMessages: 'present', chatCompletions: 'absent', responses: 'absent' })
            : makeWire({ responses: 'present', chatCompletions: 'present', anthropicMessages: 'absent' }),
          () => readProviderAuth()?.key ?? null,
        );
      }
      return makeResult(
        {
          shareable: false,
          unavailableReason: '未找到可共享的 API Key 凭证',
          protocolKind: 'unsupported',
        },
        null,
        () => null,
      );
    }

    case 'antigravity': {
      if (kind === 'token' && tokenSecret) {
        return makeResult(
          {
            shareable: true,
            protocolKind: 'google',
            upstreamBaseURL: 'https://generativelanguage.googleapis.com/v1beta',
          },
          makeWire({
            chatCompletions: 'absent',
            responses: 'absent',
            anthropicMessages: 'absent',
          }),
          () => tokenSecret,
        );
      }
      return makeResult(
        {
          shareable: false,
          unavailableReason: 'Antigravity OAuth 登录凭证使用专有协议，不支持跨智能体共享',
          protocolKind: 'unsupported',
        },
        null,
        () => null,
      );
    }

    case 'codebuddy':
    default: {
      return makeResult(
        {
          shareable: false,
          unavailableReason: '该账号使用专有协议，不支持跨智能体共享',
          protocolKind: 'unsupported',
        },
        null,
        () => null,
      );
    }
  }
}

// ============================================================================
// Virtual Provider / Profile Synthesizer (Per-Agent Subsets Supported)
// ============================================================================

export function buildRuntimeRegistry(
  config: ModelShareConfigFile,
  extractedById: Map<string, ExtractedAccountShareMeta>,
): RuntimeModelShareRegistry {
  const providers: RuntimeVirtualShareProvider[] = [];
  const profiles: RuntimeVirtualShareProfile[] = [];
  const activeRules: Record<string, AccountModelShareRule> = {};
  const nowIso = new Date().toISOString();

  for (const [accountId, rule] of Object.entries(config.shares)) {
    activeRules[accountId] = rule;
    if (!rule || !rule.enabled) continue;
    const meta = extractedById.get(accountId);
    if (!meta || !meta.info.shareable || !meta.wire || !meta.info.upstreamBaseURL) continue;
    if (meta.info.protocolKind === 'unsupported') continue;

    // Filter target agents to supported, non-source agents.
    const validTargets = Array.from(
      new Set(
        (rule.targetAgents || []).filter((t) => {
          if (!t || t === meta.info.sourceAgent || !SUPPORTED_TARGET_SET.has(t)) return false;
          const compat = resolveTargetBridgeMode(
            t,
            meta.info.protocolKind,
            meta.wire,
            meta.info.upstreamBaseURL,
          );
          return compat.supported;
        }),
      ),
    );
    if (validTargets.length === 0) continue;

    const providerId = `share:${accountId}`;
    const providerLabel =
      (rule.providerLabel && rule.providerLabel.trim()) || `来自 ${meta.info.sourceAgentLabel}`;
    const stamp = rule.updatedAt || nowIso;

    // Build lookup of model metadata (combining rule.models and any extra IDs referenced in perAgentModels).
    const modelMap = new Map<string, SharedModelEntry>();
    for (const m of rule.models || []) {
      const id = typeof m?.id === 'string' ? m.id.trim() : '';
      if (!id || modelMap.has(id)) continue;
      modelMap.set(id, {
        id,
        ...(m.label ? { label: m.label } : {}),
        ...(m.contextWindow !== undefined ? { contextWindow: m.contextWindow } : {}),
        ...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {}),
        ...(m.vision !== undefined ? { vision: m.vision } : {}),
        ...(m.tools !== undefined ? { tools: m.tools } : {}),
      });
    }
    const perAgent = rule.perAgentModels && typeof rule.perAgentModels === 'object' ? rule.perAgentModels : null;
    if (perAgent) {
      for (const target of validTargets) {
        const list = perAgent[target];
        if (!Array.isArray(list)) continue;
        for (const rawId of list) {
          const id = typeof rawId === 'string' ? rawId.trim() : '';
          if (id && !modelMap.has(id)) {
            modelMap.set(id, {
              id,
              label: meta.info.sourceAgent === 'vibe' ? formatFriendlyMistralLabel(id) : id,
            });
          }
        }
      }
    }

    // Group each model -> exact subset of target agents permitted to see it!
    const defaultModelIds = new Set((rule.models || []).map((m) => String(m?.id || '').trim()).filter(Boolean));
    const emittedForProvider: RuntimeVirtualShareProfile[] = [];

    for (const model of modelMap.values()) {
      const allowedAgents: string[] = [];
      for (const target of validTargets) {
        if (perAgent && Object.prototype.hasOwnProperty.call(perAgent, target) && Array.isArray(perAgent[target])) {
          if (perAgent[target].includes(model.id)) {
            allowedAgents.push(target);
          }
        } else if (defaultModelIds.has(model.id)) {
          allowedAgents.push(target);
        }
      }
      if (allowedAgents.length === 0) continue;

      emittedForProvider.push({
        id: `share:${accountId}:${model.id}`,
        name: (model.label && model.label.trim()) || model.id,
        providerId,
        modelId: model.id,
        agents: allowedAgents,
        contextWindow: typeof model.contextWindow === 'number' && model.contextWindow > 0 ? model.contextWindow : null,
        maxOutputTokens: null,
        efforts: null,
        effort: null,
        headerRules: null,
        requestBodyRules: null,
        createdAt: stamp,
        updatedAt: stamp,
      });
    }

    if (emittedForProvider.length === 0) continue;

    providers.push({
      id: providerId,
      kind: meta.info.protocolKind,
      name: providerLabel,
      baseURL: meta.info.upstreamBaseURL,
      origin: 'account-share',
      credential: {
        source: 'account-share',
        accountId,
        agent: meta.info.sourceAgent,
      },
      wire: meta.wire,
      createdAt: stamp,
      updatedAt: stamp,
    });
    profiles.push(...emittedForProvider);
  }

  return {
    providers,
    profiles,
    rules: activeRules,
    updatedAt: nowIso,
  };
}

// ============================================================================
// Service Factory
// ============================================================================

export function createModelShareService(options: ModelShareServiceOptions) {
  const host = options.host ?? null;
  const homeDir = path.resolve(options.homeDir);
  const configFile = path.join(homeDir, 'model-shares.json');
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const modelsCacheTtlMs = options.modelsCacheTtlMs ?? DEFAULT_MODELS_CACHE_TTL_MS;
  const log = (msg: string) => {
    try {
      options.log?.(`[model-share] ${msg}`);
    } catch {
      // ignore log errors
    }
  };

  let disposed = false;
  const sourceModelsCache = new Map<string, { payload: SourceModelsPayload; expiresAt: number }>();
  let cachedCliRows: { rows: Array<{ id: string; label?: string; installed?: boolean }>; expiresAt: number } | null = null;
  let cliRowsInflight: Promise<Array<{ id: string; label?: string; installed?: boolean }>> | null = null;

  function getAccountsRoot(): string {
    return resolveAccountsRoot(homeDir, options.accountsRoot);
  }

  function readAccountsStore(): AccountsStoreData {
    const accountsRoot = getAccountsRoot();
    const accountsFile = path.join(accountsRoot, 'accounts.json');
    const primary = safeReadJson<Record<string, unknown>>(accountsFile);
    const fallbackSetting = primary ? null : safeReadJson<Record<string, unknown>>(path.join(homeDir, 'setting.json'));
    const raw = primary || fallbackSetting || {};

    const agentAccounts: RawAccountRecord[] = [];
    const seenIds = new Set<string>();

    const rawList = Array.isArray(raw.agent_accounts) ? raw.agent_accounts : [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      const agent = typeof rec.agent === 'string' ? rec.agent.trim() : '';
      if (!id || !agent || seenIds.has(id)) continue;
      seenIds.add(id);
      agentAccounts.push({
        id,
        agent,
        token: typeof rec.token === 'string' ? rec.token : undefined,
        kind: typeof rec.kind === 'string' ? rec.kind : undefined,
        label: typeof rec.label === 'string' ? rec.label : undefined,
        email: typeof rec.email === 'string' ? rec.email : undefined,
        orgName: typeof rec.orgName === 'string' ? rec.orgName : undefined,
        subscriptionType: typeof rec.subscriptionType === 'string' ? rec.subscriptionType : undefined,
        addedAt: typeof rec.addedAt === 'string' ? rec.addedAt : undefined,
      });
    }

    const currentMap: Record<string, string> = {};
    if (raw.current_agent_account && typeof raw.current_agent_account === 'object') {
      for (const [k, v] of Object.entries(raw.current_agent_account as Record<string, unknown>)) {
        if (typeof v === 'string' && v.trim()) {
          currentMap[k] = v.trim();
        }
      }
    }

    // Supplement from host.accountPool if no disk accounts exist (e.g., mock hosts in tests).
    if (agentAccounts.length === 0 && typeof host?.accountPool === 'function') {
      const candidateAgents = new Set<string>([
        'vibe',
        ...SUPPORTED_TARGET_AGENT_IDS,
        ...(host.agentCards || []).map((a) => a.id),
      ]);
      for (const agent of candidateAgents) {
        let pool: unknown[] = [];
        try {
          pool = host.accountPool(agent) || [];
        } catch {
          pool = [];
        }
        for (const item of pool) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          const id = typeof rec.id === 'string' ? rec.id.trim() : '';
          if (!id || seenIds.has(id)) continue;
          seenIds.add(id);
          agentAccounts.push({
            id,
            agent: typeof rec.agent === 'string' && rec.agent.trim() ? rec.agent.trim() : agent,
            token: typeof rec.token === 'string' ? rec.token : undefined,
            kind: typeof rec.kind === 'string' ? rec.kind : undefined,
            label: typeof rec.label === 'string' ? rec.label : undefined,
            email: typeof rec.email === 'string' ? rec.email : undefined,
          });
        }
      }
    }

    return {
      agent_accounts: agentAccounts,
      current_agent_account: currentMap,
    };
  }

  function extractAllAccounts(): {
    list: ExtractedAccountShareMeta[];
    byId: Map<string, ExtractedAccountShareMeta>;
  } {
    const store = readAccountsStore();
    const accountsRoot = getAccountsRoot();
    const list: ExtractedAccountShareMeta[] = [];
    const byId = new Map<string, ExtractedAccountShareMeta>();
    for (const acct of store.agent_accounts) {
      const extracted = extractAccountShareMeta(acct, accountsRoot, store.current_agent_account, host);
      list.push(extracted);
      byId.set(extracted.info.accountId, extracted);
    }
    return { list, byId };
  }

  function sanitizeSharedModels(raw: unknown): SharedModelEntry[] {
    if (!Array.isArray(raw)) return [];
    const out: SharedModelEntry[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      if (!item) continue;
      if (typeof item === 'string') {
        const id = item.trim();
        if (!id || /[\x00-\x1f]/.test(id) || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, label: id });
        continue;
      }
      if (typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      if (!id || id.length > 200 || /[\x00-\x1f]/.test(id) || seen.has(id)) continue;
      seen.add(id);
      const entry: SharedModelEntry = { id };
      if (typeof rec.label === 'string' && rec.label.trim()) {
        entry.label = rec.label.replace(/[\r\n\0]/g, ' ').trim().slice(0, 120);
      }
      if (typeof rec.contextWindow === 'number' && Number.isFinite(rec.contextWindow) && rec.contextWindow > 0) {
        entry.contextWindow = Math.floor(rec.contextWindow);
      } else if (rec.contextWindow === null) {
        entry.contextWindow = null;
      }
      if (typeof rec.reasoning === 'boolean') entry.reasoning = rec.reasoning;
      if (typeof rec.vision === 'boolean') entry.vision = rec.vision;
      if (typeof rec.tools === 'boolean') entry.tools = rec.tools;
      out.push(entry);
    }
    return out.slice(0, 256);
  }

  function sanitizeRule(raw: unknown): AccountModelShareRule | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    const accountId = typeof rec.accountId === 'string' ? rec.accountId.trim() : '';
    const sourceAgent = typeof rec.sourceAgent === 'string' ? rec.sourceAgent.trim() : '';
    if (!accountId || /[\r\n\0/\\]/.test(accountId) || accountId.includes('..')) return null;
    if (!sourceAgent || /[\r\n\0]/.test(sourceAgent)) return null;

    const targetAgents = Array.isArray(rec.targetAgents)
      ? Array.from(
          new Set(
            rec.targetAgents
              .map((t) => (typeof t === 'string' ? t.trim() : ''))
              .filter((t) => t && t !== sourceAgent && SUPPORTED_TARGET_SET.has(t)),
          ),
        )
      : [];

    const models = sanitizeSharedModels(rec.models);

    let perAgentModels: Record<string, string[]> | undefined;
    if (rec.perAgentModels && typeof rec.perAgentModels === 'object' && !Array.isArray(rec.perAgentModels)) {
      const cleaned: Record<string, string[]> = {};
      for (const [agentKey, rawIds] of Object.entries(rec.perAgentModels as Record<string, unknown>)) {
        const cleanAgent = agentKey.trim();
        if (!cleanAgent || !SUPPORTED_TARGET_SET.has(cleanAgent) || !Array.isArray(rawIds)) continue;
        cleaned[cleanAgent] = Array.from(
          new Set(
            rawIds
              .map((x) => (typeof x === 'string' ? x.trim() : ''))
              .filter((x) => x && x.length <= 200 && !/[\x00-\x1f]/.test(x)),
          ),
        ).slice(0, 256);
      }
      if (Object.keys(cleaned).length > 0) {
        perAgentModels = cleaned;
      }
    }

    const providerLabel =
      typeof rec.providerLabel === 'string' && rec.providerLabel.trim()
        ? rec.providerLabel.replace(/[\r\n\0]/g, ' ').trim().slice(0, 60)
        : undefined;

    return {
      accountId,
      sourceAgent,
      enabled: Boolean(rec.enabled),
      ...(providerLabel ? { providerLabel } : {}),
      targetAgents,
      models,
      ...(perAgentModels ? { perAgentModels } : {}),
      updatedAt:
        typeof rec.updatedAt === 'string' && rec.updatedAt.trim()
          ? rec.updatedAt.trim()
          : new Date().toISOString(),
    };
  }

  function loadConfig(): ModelShareConfigFile {
    const stored = safeReadJson<Record<string, unknown>>(configFile);
    if (!stored || typeof stored !== 'object' || !stored.shares || typeof stored.shares !== 'object') {
      return { version: 1, shares: {} };
    }
    const shares: Record<string, AccountModelShareRule> = {};
    for (const [key, val] of Object.entries(stored.shares as Record<string, unknown>)) {
      const rule = sanitizeRule(val);
      if (rule && rule.accountId === key) {
        shares[key] = rule;
      }
    }
    return { version: 1, shares };
  }

  function saveConfig(cfg: ModelShareConfigFile): void {
    atomicWriteFileSync(configFile, JSON.stringify(cfg, null, 2) + '\n');
  }

  function resolveShareCredential(accountId: string): string | null {
    if (!accountId || typeof accountId !== 'string') return null;
    const { byId } = extractAllAccounts();
    const meta = byId.get(accountId.trim());
    if (!meta || !meta.info.shareable) return null;
    try {
      return meta.resolveSecret();
    } catch {
      return null;
    }
  }

  function syncRuntimeGlobals(cfg: ModelShareConfigFile = loadConfig()): RuntimeModelShareRegistry {
    const { byId } = extractAllAccounts();
    const registry = buildRuntimeRegistry(cfg, byId);
    const g = globalThis as Record<string, unknown>;
    g.__kitsuneModelShares = registry;
    g.__kitsuneResolveShareCredential = resolveShareCredential;
    g.__kitsuneOnAccountsChanged = () => {
      if (disposed) return;
      try {
        sourceModelsCache.clear();
        syncRuntimeGlobals(loadConfig());
      } catch (err) {
        log(`account-change resync failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    };
    return registry;
  }

  function triggerCatalogBroadcast(affectedAgents: string[]): void {
    const targets = Array.from(new Set(affectedAgents.filter(Boolean)));
    try {
      const g = globalThis as Record<string, unknown>;
      const broadcastFn = g.__kitsuneBroadcastCatalogs;
      if (typeof broadcastFn === 'function') {
        broadcastFn(targets.length > 0 ? targets : [...SUPPORTED_TARGET_AGENT_IDS]);
      } else if (typeof host?.refreshCatalog === 'function') {
        for (const ag of targets) {
          Promise.resolve(host.refreshCatalog(ag)).catch(() => {});
        }
      }
    } catch (err) {
      log(`catalog broadcast error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function buildTargetAgents(
    protocolKind: ShareableAccountInfo['protocolKind'],
    wire?: RuntimeWireSpec | null,
    upstreamBaseURL?: string,
  ): Promise<TargetAgentShareOption[]> {
    const installedById = new Map<string, { installed: boolean; label: string }>();

    for (const card of host?.agentCards || host?.agents || []) {
      if (!card || card.hidden || card.id === 'gui') continue;
      installedById.set(card.id, {
        installed: Boolean(card.installed),
        label: card.label?.trim() || getAgentDisplayLabel(card.id, host),
      });
    }

    const hasInstalledFromCards = [...installedById.values()].some((v) => v.installed);
    if (typeof host?.cliRows === 'function') {
      const now = Date.now();
      let rows: Array<{ id: string; label?: string; installed?: boolean }> | null = null;
      if (cachedCliRows && now < cachedCliRows.expiresAt) {
        rows = cachedCliRows.rows;
      } else {
        const kickCliRows = () => {
          if (cliRowsInflight) return cliRowsInflight;
          const p = Promise.resolve()
            .then(() => host.cliRows!(false))
            .then((res) => {
              const list = Array.isArray(res) ? res : [];
              cachedCliRows = { rows: list, expiresAt: Date.now() + 60_000 };
              return list;
            })
            .catch(() => [])
            .finally(() => {
              if (cliRowsInflight === p) cliRowsInflight = null;
            });
          cliRowsInflight = p;
          return p;
        };
        if (hasInstalledFromCards) {
          // Live server already populated host.agentCards with installed agents — return immediately
          // (<10 ms) without blocking the event loop on synchronous CLI probes; warm cache in background.
          const bg = setTimeout(() => {
            if (!disposed) void kickCliRows();
          }, 50);
          bg.unref?.();
        } else {
          const p = kickCliRows();
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            rows = await Promise.race([
              p,
              new Promise<null>((resolve) => {
                timer = setTimeout(() => resolve(null), 2500);
                timer.unref?.();
              }),
            ]);
          } catch {
            rows = null;
          } finally {
            if (timer) clearTimeout(timer);
          }
        }
      }
      for (const row of rows || []) {
        if (!row?.id || row.id === 'gui') continue;
        const prev = installedById.get(row.id);
        installedById.set(row.id, {
          installed: Boolean(row.installed ?? prev?.installed),
          label: row.label?.trim() || prev?.label || getAgentDisplayLabel(row.id, host),
        });
      }
    }

    return SUPPORTED_TARGET_AGENT_IDS.map((id) => {
      const entry = installedById.get(id);
      const compat = resolveTargetBridgeMode(id, protocolKind, wire, upstreamBaseURL);
      return {
        id,
        label: entry?.label || getAgentDisplayLabel(id, host),
        installed: entry?.installed ?? false,
        supported: compat.supported,
        bridgeMode: compat.bridgeMode,
      };
    });
  }

  async function getState(query?: { accountId?: string; sourceAgent?: string }): Promise<ModelShareStatePayload> {
    const cfg = loadConfig();
    const { list, byId } = extractAllAccounts();
    syncRuntimeGlobals(cfg);

    let refMeta: ExtractedAccountShareMeta | undefined;
    if (query?.accountId && byId.has(query.accountId.trim())) {
      refMeta = byId.get(query.accountId.trim());
    } else if (query?.sourceAgent) {
      refMeta = list.find((m) => m.info.sourceAgent === query.sourceAgent && m.info.shareable);
    } else {
      refMeta = list.find((m) => m.info.sourceAgent === 'vibe' && m.info.shareable) || list.find((m) => m.info.shareable);
    }

    const protocolKind = refMeta?.info.shareable ? refMeta.info.protocolKind : 'openai-compatible';
    const targetAgents = await buildTargetAgents(protocolKind, refMeta?.wire, refMeta?.info.upstreamBaseURL);

    return {
      accounts: list.map((m) => m.info),
      targetAgents,
      shares: cfg.shares,
    };
  }

  async function fetchJsonWithTimeout(
    url: string,
    headers: Record<string, string>,
    timeoutMs = MODEL_FETCH_TIMEOUT_MS,
  ): Promise<{ ok: boolean; status: number; data?: unknown; error?: string }> {
    if (typeof fetchImpl !== 'function') {
      return { ok: false, status: 0, error: 'fetch unavailable' };
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    timer.unref?.();
    try {
      const resp = await fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json', ...headers },
        signal: ctrl.signal,
      });
      if (!resp.ok) {
        return { ok: false, status: resp.status, error: `HTTP ${resp.status}` };
      }
      const data = await resp.json();
      return { ok: true, status: resp.status, data };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, status: 0, error: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  function readVibeLocalCatalogCache(vibeDir: string): SharedModelEntry[] {
    const raw = safeReadJson<
      Record<
        string,
        {
          stored_at_timestamp?: number;
          payload?: {
            models?: Array<{
              id?: string;
              label?: string;
              max_context_length?: number;
              parameters?: { reasoning?: string[] };
              capabilities?: { completion_chat?: boolean; function_calling?: boolean; vision?: boolean };
            }>;
          };
        }
      >
    >(path.join(vibeDir, 'model_catalog_cache.json'));
    if (!raw || typeof raw !== 'object') return [];
    let bestModels: NonNullable<NonNullable<(typeof raw)[string]['payload']>['models']> = [];
    let bestStamp = -1;
    for (const entry of Object.values(raw)) {
      const list = entry?.payload?.models;
      if (!Array.isArray(list) || list.length === 0) continue;
      const stamp = Number(entry?.stored_at_timestamp) || 0;
      if (stamp >= bestStamp) {
        bestStamp = stamp;
        bestModels = list;
      }
    }
    const out: SharedModelEntry[] = [];
    const seen = new Set<string>();
    for (const m of bestModels) {
      const id = typeof m?.id === 'string' ? m.id.trim() : '';
      if (!id || seen.has(id) || MISTRAL_NON_CHAT_RE.test(id)) continue;
      if (m.capabilities && m.capabilities.completion_chat === false) continue;
      seen.add(id);
      out.push({
        id,
        label: (typeof m.label === 'string' && m.label.trim()) || formatFriendlyMistralLabel(id),
        contextWindow:
          typeof m.max_context_length === 'number' && m.max_context_length > 0
            ? Math.floor(m.max_context_length)
            : null,
        reasoning: Array.isArray(m.parameters?.reasoning) && m.parameters.reasoning.length > 0,
        vision: m.capabilities?.vision === true,
        tools: m.capabilities?.function_calling !== false,
      });
    }
    return out;
  }

  async function readHostCatalogModels(sourceAgent: string): Promise<SharedModelEntry[]> {
    if (typeof host?.getCatalog !== 'function') return [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const res = await Promise.race([
        host.getCatalog(sourceAgent),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), HOST_CATALOG_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
      const rec = (res && typeof res === 'object' ? res : {}) as { models?: unknown[] };
      if (!Array.isArray(rec.models)) return [];
      const out: SharedModelEntry[] = [];
      const seen = new Set<string>();
      for (const item of rec.models) {
        if (!item) continue;
        let id = '';
        let label = '';
        let contextWindow: number | null | undefined;
        if (typeof item === 'string') {
          id = item.trim();
          label = id;
        } else if (typeof item === 'object') {
          const m = item as Record<string, unknown>;
          id = typeof m.id === 'string' ? m.id.trim() : '';
          if (id.startsWith('profile:')) continue; // never re-share virtual profiles recursively!
          label =
            (typeof m.label === 'string' && m.label.trim()) ||
            (typeof m.name === 'string' && m.name.trim()) ||
            id;
          if (typeof m.contextWindow === 'number' && m.contextWindow > 0) {
            contextWindow = Math.floor(m.contextWindow);
          }
        }
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({
          id,
          label: sourceAgent === 'vibe' ? label || formatFriendlyMistralLabel(id) : label,
          ...(contextWindow !== undefined ? { contextWindow } : {}),
        });
      }
      return out;
    } catch {
      return [];
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function mergeModelLists(primary: SharedModelEntry[], secondary: SharedModelEntry[]): SharedModelEntry[] {
    const byId = new Map<string, SharedModelEntry>();
    for (const m of primary) {
      byId.set(m.id, { ...m });
    }
    for (const m of secondary) {
      const existing = byId.get(m.id);
      if (!existing) {
        byId.set(m.id, { ...m });
      } else {
        // Fill missing metadata without overwriting richer fields from primary.
        if ((!existing.label || existing.label === existing.id) && m.label && m.label !== m.id) {
          existing.label = m.label;
        }
        if (!existing.contextWindow && m.contextWindow) {
          existing.contextWindow = m.contextWindow;
        }
        if (existing.reasoning === undefined && m.reasoning !== undefined) existing.reasoning = m.reasoning;
        if (existing.vision === undefined && m.vision !== undefined) existing.vision = m.vision;
        if (existing.tools === undefined && m.tools !== undefined) existing.tools = m.tools;
      }
    }
    return [...byId.values()];
  }

  async function fetchSourceModels(accountIdRaw: string, refresh = false): Promise<SourceModelsPayload> {
    const accountId = String(accountIdRaw || '').trim();
    if (!accountId) {
      throw new ModelShareHttpError(400, 'accountId is required');
    }

    const now = Date.now();
    if (!refresh) {
      const cached = sourceModelsCache.get(accountId);
      if (cached && now < cached.expiresAt) {
        return cached.payload;
      }
    }

    const { byId } = extractAllAccounts();
    const meta = byId.get(accountId);
    if (!meta) {
      throw new ModelShareHttpError(404, `Account not found: ${accountId}`);
    }
    if (!meta.info.shareable) {
      throw new ModelShareHttpError(
        400,
        meta.info.unavailableReason || `Account ${accountId} cannot be shared`,
      );
    }

    const secret = meta.resolveSecret();
    const sourceAgent = meta.info.sourceAgent;
    const baseURL = (meta.info.upstreamBaseURL || '').replace(/\/+$/, '');
    let liveModels: SharedModelEntry[] = [];
    let apiError: string | undefined;

    if (sourceAgent === 'vibe') {
      const [apiRes, hostModels] = await Promise.all([
        secret && baseURL
          ? fetchJsonWithTimeout(`${baseURL}/models`, { Authorization: `Bearer ${secret}` })
          : Promise.resolve<{ ok: boolean; status: number; data?: unknown; error?: string }>({
              ok: false,
              status: 0,
              error: 'Missing MISTRAL_API_KEY',
            }),
        readHostCatalogModels('vibe'),
      ]);

      if (apiRes.ok) {
        liveModels = parseMistralModelsResponse(apiRes.data);
      } else {
        apiError = apiRes.error;
      }

      const localCacheModels = readVibeLocalCatalogCache(path.join(meta.accountDir, '.vibe'));
      const catalogModels = mergeModelLists(localCacheModels, hostModels);
      const merged = mergeModelLists(liveModels, catalogModels);

      const source: SourceModelsPayload['source'] =
        liveModels.length > 0 && catalogModels.length > 0
          ? 'merged'
          : liveModels.length > 0
            ? 'live-api'
            : catalogModels.length > 0
              ? 'cli-catalog'
              : 'fallback';

      const payload: SourceModelsPayload = {
        accountId,
        sourceAgent,
        models: merged,
        source,
        ...(apiError && merged.length === 0 ? { error: apiError } : {}),
        refreshedAt: new Date().toISOString(),
      };
      if (merged.length > 0) {
        sourceModelsCache.set(accountId, { payload, expiresAt: Date.now() + modelsCacheTtlMs });
      }
      return payload;
    }

    // Other shareable accounts: OpenAI / OpenAI-compatible / Anthropic / Google
    const hostModelsPromise = readHostCatalogModels(sourceAgent);

    if (secret && baseURL) {
      if (meta.info.protocolKind === 'anthropic') {
        const modelsUrl = /\/v1$/i.test(baseURL) ? `${baseURL}/models` : `${baseURL}/v1/models`;
        const apiRes = await fetchJsonWithTimeout(modelsUrl, {
          'x-api-key': secret,
          'anthropic-version': '2023-06-01',
        });
        if (apiRes.ok) {
          const rawList = Array.isArray((apiRes.data as { data?: unknown[] })?.data)
            ? ((apiRes.data as { data: Array<Record<string, unknown>> }).data)
            : [];
          liveModels = rawList
            .map((m) => {
              const id = typeof m?.id === 'string' ? m.id.trim() : '';
              if (!id) return null;
              const entry: SharedModelEntry = {
                id,
                label:
                  (typeof m.display_name === 'string' && m.display_name.trim()) ||
                  (typeof m.name === 'string' && m.name.trim()) ||
                  id,
                tools: true,
              };
              return entry;
            })
            .filter((x): x is SharedModelEntry => x !== null);
        } else {
          apiError = apiRes.error;
        }
      } else if (meta.info.protocolKind === 'google') {
        const modelsUrl = `${baseURL}/models?key=${encodeURIComponent(secret)}`;
        const apiRes = await fetchJsonWithTimeout(modelsUrl, {});
        if (apiRes.ok) {
          const rawList = Array.isArray((apiRes.data as { models?: unknown[] })?.models)
            ? ((apiRes.data as { models: Array<Record<string, unknown>> }).models)
            : [];
          liveModels = rawList
            .filter((m) => {
              const methods = Array.isArray(m?.supportedGenerationMethods)
                ? (m.supportedGenerationMethods as string[])
                : [];
              return methods.length === 0 || methods.includes('generateContent');
            })
            .map((m) => {
              const rawName = typeof m?.name === 'string' ? m.name.trim() : '';
              const id = rawName.replace(/^models\//, '');
              if (!id || /embedding|aqa|imagen|veo/i.test(id)) return null;
              const entry: SharedModelEntry = {
                id,
                label: (typeof m.displayName === 'string' && m.displayName.trim()) || id,
                contextWindow:
                  typeof m.inputTokenLimit === 'number' && m.inputTokenLimit > 0
                    ? Math.floor(m.inputTokenLimit)
                    : null,
                tools: true,
              };
              return entry;
            })
            .filter((x): x is SharedModelEntry => x !== null);
        } else {
          apiError = apiRes.error;
        }
      } else {
        const apiRes = await fetchJsonWithTimeout(`${baseURL}/models`, {
          Authorization: `Bearer ${secret}`,
        });
        if (apiRes.ok) {
          const rawList = Array.isArray((apiRes.data as { data?: unknown[] })?.data)
            ? ((apiRes.data as { data: Array<Record<string, unknown>> }).data)
            : [];
          liveModels = rawList
            .map((m) => {
              const id = typeof m?.id === 'string' ? m.id.trim() : '';
              if (!id || OPENAI_NON_CHAT_RE.test(id)) return null;
              const ctx =
                typeof m.max_context_length === 'number' && m.max_context_length > 0
                  ? Math.floor(m.max_context_length)
                  : typeof m.context_window === 'number' && m.context_window > 0
                    ? Math.floor(m.context_window)
                    : null;
              const entry: SharedModelEntry = {
                id,
                label: (typeof m.name === 'string' && m.name.trim()) || id,
                contextWindow: ctx,
                tools: true,
              };
              return entry;
            })
            .filter((x): x is SharedModelEntry => x !== null);
        } else {
          apiError = apiRes.error;
        }
      }
    }

    const hostModels = await hostModelsPromise;
    const merged = mergeModelLists(liveModels, hostModels);
    const source: SourceModelsPayload['source'] =
      liveModels.length > 0 && hostModels.length > 0
        ? 'merged'
        : liveModels.length > 0
          ? 'live-api'
          : hostModels.length > 0
            ? 'cli-catalog'
            : 'fallback';

    const payload: SourceModelsPayload = {
      accountId,
      sourceAgent,
      models: merged,
      source,
      ...(apiError && merged.length === 0 ? { error: apiError } : {}),
      refreshedAt: new Date().toISOString(),
    };
    if (merged.length > 0) {
      sourceModelsCache.set(accountId, { payload, expiresAt: Date.now() + modelsCacheTtlMs });
    }
    return payload;
  }

  async function saveShareRule(body: unknown): Promise<{
    ok: true;
    rule: AccountModelShareRule;
    state: ModelShareStatePayload;
  }> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new ModelShareHttpError(400, 'Request body must be a JSON object');
    }
    const raw = body as Record<string, unknown>;
    const accountId = typeof raw.accountId === 'string' ? raw.accountId.trim() : '';
    if (!accountId || /[\r\n\0/\\]/.test(accountId) || accountId.includes('..')) {
      throw new ModelShareHttpError(400, 'Invalid accountId');
    }

    const { byId } = extractAllAccounts();
    const meta = byId.get(accountId);
    const sourceAgent =
      meta?.info.sourceAgent || (typeof raw.sourceAgent === 'string' ? raw.sourceAgent.trim() : '');
    if (!sourceAgent) {
      throw new ModelShareHttpError(400, `Unknown account: ${accountId}`);
    }
    if (raw.enabled === true && (!meta || !meta.info.shareable)) {
      throw new ModelShareHttpError(
        400,
        meta?.info.unavailableReason || `Account ${accountId} cannot be shared`,
      );
    }

    const sanitized = sanitizeRule({
      ...raw,
      accountId,
      sourceAgent,
      providerLabel:
        typeof raw.providerLabel === 'string' && raw.providerLabel.trim()
          ? raw.providerLabel
          : `来自 ${meta?.info.sourceAgentLabel || getAgentDisplayLabel(sourceAgent, host)}`,
      updatedAt: new Date().toISOString(),
    });
    if (!sanitized) {
      throw new ModelShareHttpError(400, 'Invalid model share rule payload');
    }

    const cfg = loadConfig();
    const prevTargets = cfg.shares[accountId]?.targetAgents || [];
    cfg.shares[accountId] = sanitized;
    saveConfig(cfg);
    syncRuntimeGlobals(cfg);
    triggerCatalogBroadcast([...prevTargets, ...sanitized.targetAgents]);

    return {
      ok: true,
      rule: sanitized,
      state: await getState({ accountId }),
    };
  }

  async function deleteShareRule(body: unknown): Promise<{
    ok: true;
    state: ModelShareStatePayload;
  }> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new ModelShareHttpError(400, 'Request body must be a JSON object');
    }
    const raw = body as Record<string, unknown>;
    const accountId = typeof raw.accountId === 'string' ? raw.accountId.trim() : '';
    if (!accountId || /[\r\n\0/\\]/.test(accountId) || accountId.includes('..')) {
      throw new ModelShareHttpError(400, 'Invalid accountId');
    }

    const cfg = loadConfig();
    const prevTargets = cfg.shares[accountId]?.targetAgents || [];
    delete cfg.shares[accountId];
    saveConfig(cfg);
    syncRuntimeGlobals(cfg);
    triggerCatalogBroadcast(prevTargets);

    return {
      ok: true,
      state: await getState(),
    };
  }

  // Immediately publish active shares at startup so server-main.cjs hooks see them right away.
  syncRuntimeGlobals();

  function dispose(): void {
    disposed = true;
    sourceModelsCache.clear();
  }

  return {
    configFile,
    loadConfig,
    syncRuntimeGlobals,
    resolveShareCredential,
    getState,
    fetchSourceModels,
    saveShareRule,
    deleteShareRule,
    dispose,
  };
}

export type ModelShareService = ReturnType<typeof createModelShareService>;

// ============================================================================
// HTTP Route Mounting (4 Simple-CORS Routes under /api/model-share/*)
// ============================================================================

async function readJsonBody<T = Record<string, unknown>>(c: ModelShareRouteContext): Promise<T> {
  const raw = await c.req.text();
  if (!raw || !raw.trim()) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new ModelShareHttpError(400, 'Request body must be valid JSON');
  }
}

export function mountModelShare(ctx: ModelShareMountContext): {
  service: ModelShareService;
  dispose: () => void;
} {
  const service = createModelShareService(ctx);
  const { app } = ctx;

  const wrap =
    (handler: (c: ModelShareRouteContext) => Promise<unknown> | unknown) =>
    async (c: ModelShareRouteContext) => {
      try {
        const payload = await handler(c);
        return c.json(payload, 200);
      } catch (err) {
        if (err instanceof ModelShareHttpError) {
          return c.json({ ok: false, error: err.message }, err.status);
        }
        const msg = err instanceof Error ? err.message : String(err);
        ctx.log?.(`[model-share] route error: ${msg}`);
        return c.json({ ok: false, error: msg }, 500);
      }
    };

  // 1. GET /api/model-share/state
  app.get(
    '/api/model-share/state',
    wrap((c) =>
      service.getState({
        accountId: c.req.query('accountId'),
        sourceAgent: c.req.query('sourceAgent'),
      }),
    ),
  );

  // 2. GET /api/model-share/source-models?accountId=<id>&refresh=<0|1>
  app.get(
    '/api/model-share/source-models',
    wrap((c) => {
      const accountId = c.req.query('accountId') ?? '';
      const refreshRaw = c.req.query('refresh') ?? '';
      const refresh = refreshRaw === '1' || refreshRaw.toLowerCase() === 'true';
      return service.fetchSourceModels(accountId, refresh);
    }),
  );

  // 3. POST /api/model-share/save
  app.post(
    '/api/model-share/save',
    wrap(async (c) => service.saveShareRule(await readJsonBody(c))),
  );

  // 4. POST /api/model-share/delete
  app.post(
    '/api/model-share/delete',
    wrap(async (c) => service.deleteShareRule(await readJsonBody(c))),
  );

  return {
    service,
    dispose: () => service.dispose(),
  };
}
