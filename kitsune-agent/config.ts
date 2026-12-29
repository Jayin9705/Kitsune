import type { ModelConfig, ReasoningEffort, ResolvedWireProtocol, WireProtocol } from './types';

export const KITSUNE_AGENT_NAME = 'kitsune';
export const KITSUNE_AGENT_DISPLAY_NAME = 'Kitsune';
export const KITSUNE_AGENT_VERSION = '0.1.0';
export const DEFAULT_AUTO_COMPACT_PERCENT = 85;
export const DEFAULT_FALLBACK_CONTEXT_WINDOW = 200_000;
/** `0` means unlimited tool-loop steps (matching pi-agent-core `while (true)` design). */
export const DEFAULT_MAX_STEPS = 0;

export const VALID_REASONING_EFFORTS: readonly ReasoningEffort[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

export interface ConfigResolutionInput {
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  wire?: string;
  maxTokens?: number;
  contextWindow?: number;
  temperature?: number;
  reasoningEffort?: string;
  autoCompactPercent?: number | string;
  headers?: Record<string, string>;
  env?: NodeJS.ProcessEnv;
}

export interface ConfigValidationResult {
  ok: boolean;
  missing: Array<'model' | 'baseUrl' | 'apiKey'>;
  message?: string;
}

function firstNonEmpty(...values: Array<string | undefined | null>): string {
  for (const v of values) {
    const trimmed = String(v ?? '').trim();
    if (trimmed) return trimmed;
  }
  return '';
}

export function normalizeWireProtocol(raw: string | undefined | null): WireProtocol {
  const val = String(raw ?? '').trim().toLowerCase();
  if (val === 'anthropic' || val === 'claude' || val === 'messages' || val === 'anthropic-messages') {
    return 'anthropic';
  }
  if (
    val === 'openai' ||
    val === 'openai-completions' ||
    val === 'openai-compatible' ||
    val === 'chat-completions'
  ) {
    return 'openai';
  }
  return 'auto';
}

export function normalizeReasoningEffort(raw: string | undefined | null): ReasoningEffort | undefined {
  const val = String(raw ?? '').trim().toLowerCase();
  if (!val) return undefined;
  switch (val) {
    case 'off':
    case 'none':
    case 'disabled':
    case '0':
      return 'off';
    case 'minimal':
    case 'min':
      return 'minimal';
    case 'low':
      return 'low';
    case 'medium':
    case 'med':
    case 'normal':
      return 'medium';
    case 'high':
      return 'high';
    case 'xhigh':
    case 'extra-high':
    case 'extra_high':
    case 'very-high':
      return 'xhigh';
    case 'max':
    case 'ultra':
    case 'maximum':
      return 'max';
    default:
      return undefined;
  }
}

export function normalizeAutoCompactPercent(
  raw: number | string | undefined | null,
): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed) return undefined;
    if (trimmed === 'off' || trimmed === 'false' || trimmed === 'none' || trimmed === 'disabled') {
      return 0;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return undefined;
    if (parsed <= 0) return 0;
    return Math.min(100, Math.max(1, Math.round(parsed)));
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw <= 0) return 0;
    return Math.min(100, Math.max(1, Math.round(raw)));
  }
  return undefined;
}

export function normalizeMaxSteps(raw: number | string | undefined | null): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed) return undefined;
    if (
      trimmed === '0' ||
      trimmed === 'unlimited' ||
      trimmed === 'none' ||
      trimmed === 'off' ||
      trimmed === 'inf' ||
      trimmed === 'infinity'
    ) {
      return 0;
    }
    if (!/^\d+$/.test(trimmed)) return undefined;
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed)) return undefined;
    return Math.min(1000, Math.max(1, parsed));
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && Number.isInteger(raw)) {
    if (raw === 0) return 0;
    if (raw < 0) return undefined;
    return Math.min(1000, Math.max(1, raw));
  }
  return undefined;
}

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host === '0.0.0.0'
    );
  } catch {
    return false;
  }
}

/**
 * Resolves model configuration strictly from explicit overrides and environment variables.
 * NEVER hardcodes a default model or bundled API key.
 */
export function resolveModelConfig(input: ConfigResolutionInput = {}): ModelConfig {
  const env = input.env ?? process.env;

  let wire = normalizeWireProtocol(
    firstNonEmpty(
      input.wire,
      env.KITSUNE_WIRE,
      env.KITSUNE_API_PROTOCOL,
      env.KITSUNE_PROVIDER_PROTOCOL,
      env.LLM_WIRE,
    ),
  );

  const rawModel = firstNonEmpty(
    input.model,
    env.KITSUNE_MODEL,
    env.KITSUNE_AGENT_MODEL,
    wire === 'anthropic' ? env.ANTHROPIC_MODEL : undefined,
    wire === 'openai' ? env.OPENAI_MODEL : undefined,
    env.OPENAI_MODEL,
    env.ANTHROPIC_MODEL,
    env.LLM_MODEL,
  );

  const parsedModel = parseModelSpec(rawModel);
  const model = parsedModel.model;
  if (wire === 'auto' && parsedModel.wire) {
    wire = parsedModel.wire;
  }

  let baseUrl = firstNonEmpty(
    input.baseUrl,
    env.KITSUNE_API_BASE_URL,
    env.KITSUNE_BASE_URL,
    env.KITSUNE_API_BASE,
    env.KITSUNE_API_URL,
    wire === 'anthropic' ? env.ANTHROPIC_BASE_URL : undefined,
    wire === 'openai' ? firstNonEmpty(env.OPENAI_BASE_URL, env.OPENAI_API_BASE) : undefined,
    env.OPENAI_BASE_URL,
    env.OPENAI_API_BASE,
    env.ANTHROPIC_BASE_URL,
    env.LLM_BASE_URL,
  );

  const apiKey = firstNonEmpty(
    input.apiKey,
    env.KITSUNE_API_KEY,
    wire === 'anthropic' ? firstNonEmpty(env.ANTHROPIC_API_KEY, env.ANTHROPIC_AUTH_TOKEN) : undefined,
    wire === 'openai' ? env.OPENAI_API_KEY : undefined,
    env.OPENAI_API_KEY,
    env.ANTHROPIC_API_KEY,
    env.ANTHROPIC_AUTH_TOKEN,
    env.LLM_API_KEY,
  );

  // If the user explicitly supplied a standard provider API key without a custom base URL,
  // allow routing to that provider's standard API endpoint (still zero bundled key or model).
  if (!baseUrl) {
    if (wire === 'anthropic' && firstNonEmpty(input.apiKey, env.ANTHROPIC_API_KEY, env.ANTHROPIC_AUTH_TOKEN)) {
      baseUrl = 'https://api.anthropic.com';
    } else if (wire === 'openai' && firstNonEmpty(input.apiKey, env.OPENAI_API_KEY)) {
      baseUrl = 'https://api.openai.com/v1';
    } else if (wire === 'auto') {
      const hasAnthropicKey = Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN);
      if (hasAnthropicKey && !env.OPENAI_API_KEY && !env.KITSUNE_API_KEY) {
        baseUrl = 'https://api.anthropic.com';
      } else if (env.OPENAI_API_KEY && !hasAnthropicKey && !env.KITSUNE_API_KEY) {
        baseUrl = 'https://api.openai.com/v1';
      }
    }
  }

  let headers: Record<string, string> | undefined = input.headers ? { ...input.headers } : undefined;
  const rawHeaders = firstNonEmpty(env.KITSUNE_API_HEADERS);
  if (rawHeaders) {
    try {
      const parsed = JSON.parse(rawHeaders);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        headers = { ...(parsed as Record<string, string>), ...(headers ?? {}) };
      }
    } catch {
      // Ignore malformed optional header JSON
    }
  }

  const maxTokensRaw =
    input.maxTokens ?? Number(env.KITSUNE_MAX_OUTPUT_TOKENS || env.KITSUNE_MAX_TOKENS || 0);
  const maxTokens =
    Number.isFinite(maxTokensRaw) && maxTokensRaw > 0 ? Math.floor(maxTokensRaw) : undefined;

  const contextWindowRaw =
    input.contextWindow ?? Number(env.KITSUNE_CONTEXT_WINDOW || 0);
  const contextWindow =
    Number.isFinite(contextWindowRaw) && contextWindowRaw > 0
      ? Math.floor(contextWindowRaw)
      : undefined;

  const tempRaw =
    input.temperature !== undefined
      ? input.temperature
      : env.KITSUNE_TEMPERATURE !== undefined && env.KITSUNE_TEMPERATURE !== ''
        ? Number(env.KITSUNE_TEMPERATURE)
        : undefined;
  const temperature = tempRaw !== undefined && Number.isFinite(tempRaw) ? tempRaw : undefined;

  const reasoningEffort = normalizeReasoningEffort(
    firstNonEmpty(
      input.reasoningEffort,
      env.KITSUNE_REASONING_EFFORT,
      env.KITSUNE_EFFORT,
    ),
  );

  const explicitCompactPct =
    normalizeAutoCompactPercent(input.autoCompactPercent) ??
    normalizeAutoCompactPercent(env.KITSUNE_AUTO_COMPACT_PERCENT);
  const autoCompactPercent =
    explicitCompactPct !== undefined ? explicitCompactPct : DEFAULT_AUTO_COMPACT_PERCENT;

  return {
    model,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey,
    wire,
    maxTokens,
    contextWindow,
    temperature,
    reasoningEffort,
    autoCompactPercent,
    headers,
  };
}

/**
 * Resolves `'auto'` wire protocol to `'openai'` or `'anthropic'`.
 * Respects OpenAI-compatible gateways that proxy Claude models on `/v1/chat/completions`.
 */
export function resolveWireProtocol(
  config: Pick<ModelConfig, 'wire' | 'baseUrl' | 'model'>,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedWireProtocol {
  if (config.wire === 'openai' || config.wire === 'anthropic') {
    return config.wire;
  }
  const urlLower = (config.baseUrl || '').toLowerCase();
  if (urlLower.includes('/chat/completions') || urlLower.includes('/openai')) {
    return 'openai';
  }
  if (
    urlLower.includes('/v1/messages') ||
    urlLower.includes('/messages') ||
    urlLower.includes('anthropic.com') ||
    /\/anthropic(\/|$)/.test(urlLower)
  ) {
    return 'anthropic';
  }
  const hasAnthropicEnv = Boolean(
    env.ANTHROPIC_BASE_URL || env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN,
  );
  const hasOpenAiEnv = Boolean(
    env.KITSUNE_API_BASE_URL ||
      env.KITSUNE_BASE_URL ||
      env.OPENAI_BASE_URL ||
      env.OPENAI_API_KEY ||
      env.KITSUNE_API_KEY,
  );
  if (hasAnthropicEnv && !hasOpenAiEnv) {
    return 'anthropic';
  }
  return 'openai';
}

export function validateModelConfig(config: ModelConfig): ConfigValidationResult {
  const missing: Array<'model' | 'baseUrl' | 'apiKey'> = [];
  if (!config.model.trim()) missing.push('model');
  if (!config.baseUrl.trim()) missing.push('baseUrl');
  // Local loopback gateways (e.g. Ollama / local proxies) may not require an API key.
  if (!config.apiKey.trim() && (!config.baseUrl.trim() || !isLoopbackUrl(config.baseUrl))) {
    missing.push('apiKey');
  }

  if (missing.length === 0) {
    return { ok: true, missing: [] };
  }

  return {
    ok: false,
    missing,
    message: formatMissingConfigMessage(missing),
  };
}

export function formatMissingConfigMessage(
  missing: Array<'model' | 'baseUrl' | 'apiKey'>,
): string {
  const parts: string[] = [];
  if (missing.includes('model')) parts.push('model');
  if (missing.includes('baseUrl')) parts.push('base URL');
  if (missing.includes('apiKey')) parts.push('API key');

  return [
    `Kitsune agent has no configured ${parts.join(', ')} (Kitsune ships with no default model or bundled API key).`,
    '',
    'Configure a model/provider using one of these methods:',
    '  1. In Kitsune UI: open Settings -> Model Providers (or sync local gateway) and select a model in the composer.',
    '  2. In TUI mode:   /model <model-id> [base-url] [api-key] [openai|anthropic]',
    '  3. In CLI / Env:  set KITSUNE_MODEL, KITSUNE_BASE_URL, KITSUNE_API_KEY (optional KITSUNE_WIRE=openai|anthropic)',
    '                    or pass --model <id> --base-url <url> --api-key <key> --wire <openai|anthropic>.',
  ].join('\n');
}

/**
 * Parses model spec strings that may optionally encode provider/wire info,
 * e.g. `openai:gpt-4.1`, `anthropic:claude-sonnet-4`, or plain `gpt-4.1`.
 */
export function parseModelSpec(raw: string): { model: string; wire?: ResolvedWireProtocol } {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(openai|anthropic):(.+)$/i);
  if (match) {
    return {
      wire: match[1].toLowerCase() as ResolvedWireProtocol,
      model: match[2].trim(),
    };
  }
  return { model: trimmed };
}
