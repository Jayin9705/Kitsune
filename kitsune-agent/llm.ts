import { resolveWireProtocol, validateModelConfig } from './config';
import type {
  ContentBlock,
  LlmResponse,
  LlmStreamCallbacks,
  Message,
  ModelConfig,
  ReasoningEffort,
  ResolvedWireProtocol,
  StopReason,
  TokenUsage,
  ToolCall,
  ToolDefinition,
} from './types';
import { createEmptyUsage } from './types';

export function mapOpenAiReasoningEffort(effort?: ReasoningEffort): string | undefined {
  if (!effort) return undefined;
  switch (effort) {
    case 'off':
      return 'none';
    case 'minimal':
      return 'low';
    case 'low':
      return 'low';
    case 'medium':
      return 'medium';
    case 'high':
      return 'high';
    case 'xhigh':
      return 'xhigh';
    case 'max':
      return 'max';
    default:
      return undefined;
  }
}

export function mapAnthropicThinkingBudget(
  effort: ReasoningEffort | undefined,
  maxTokens?: number,
): { budgetTokens: number; maxTokens: number } | null {
  if (!effort || effort === 'off') return null;
  const rawBudgetMap: Record<Exclude<ReasoningEffort, 'off'>, number> = {
    minimal: 1024,
    low: 2048,
    medium: 8192,
    high: 16384,
    xhigh: 32768,
    max: 65536,
  };
  const rawBudget = rawBudgetMap[effort];
  if (!rawBudget) return null;

  if (typeof maxTokens === 'number' && Number.isFinite(maxTokens) && maxTokens > 0) {
    const cap = Math.floor(maxTokens);
    if (cap <= 1024) return null;
    const budgetTokens = Math.max(1024, Math.min(rawBudget, cap - 1024));
    return {
      budgetTokens,
      maxTokens: Math.max(cap, budgetTokens + 1024),
    };
  }

  return {
    budgetTokens: rawBudget,
    maxTokens: Math.max(8192, rawBudget + 4096),
  };
}

export function isContextLengthError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const body = err instanceof LlmHttpError ? err.body : '';
  const combined = `${msg}\n${body}`.toLowerCase();
  if (err instanceof LlmHttpError && err.status === 413) return true;
  return /context_length_exceeded|context window|maximum context length|prompt is too long|input is too long|too many tokens|exceeds the maximum|token limit exceeded|reduce the length of the messages/.test(
    combined,
  );
}

export interface LlmRequestOptions {
  config: ModelConfig;
  messages: Message[];
  tools?: ToolDefinition[];
  signal?: AbortSignal;
  callbacks?: LlmStreamCallbacks;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

export class LlmConfigError extends Error {
  readonly code = 'UNCONFIGURED_MODEL';
  constructor(message: string) {
    super(message);
    this.name = 'LlmConfigError';
  }
}

export class LlmHttpError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(status: number, body: string, wire: ResolvedWireProtocol) {
    const snippet = body.length > 600 ? `${body.slice(0, 600)}...` : body;
    super(`LLM request failed (${wire} HTTP ${status}): ${snippet}`);
    this.name = 'LlmHttpError';
    this.status = status;
    this.body = body;
  }
}

export function buildOpenAiEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed;
  try {
    const u = new URL(trimmed);
    const pathname = u.pathname.replace(/\/+$/, '');
    if (!pathname || pathname === '/') {
      return `${trimmed}/v1/chat/completions`;
    }
    return `${trimmed}/chat/completions`;
  } catch {
    return `${trimmed}/v1/chat/completions`;
  }
}

export function buildAnthropicEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  if (/\/messages$/i.test(trimmed)) return trimmed;
  if (/\/v1$/i.test(trimmed)) return `${trimmed}/messages`;
  return `${trimmed}/v1/messages`;
}

type ToolCallWithParseError = ToolCall & { parseError?: string };

function parseToolCallArguments(
  raw: string,
  opts?: { truncatedAtMaxTokens?: boolean },
): { args: Record<string, unknown>; rawArguments: string; parseError?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    if (opts?.truncatedAtMaxTokens) {
      return {
        args: {},
        rawArguments: '{}',
        parseError: 'Tool arguments were truncated at max_tokens.',
      };
    }
    return { args: {}, rawArguments: '{}' };
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { args: parsed as Record<string, unknown>, rawArguments: trimmed };
    }
    return {
      args: {},
      rawArguments: '{}',
      parseError: 'Tool arguments JSON must be an object.',
    };
  } catch (err) {
    return {
      args: {},
      rawArguments: '{}',
      parseError: err instanceof Error ? err.message : 'Invalid JSON arguments',
    };
  }
}

function buildParsedToolCall(
  id: string,
  name: string,
  rawArgs: string,
  opts?: { truncatedAtMaxTokens?: boolean },
): ToolCallWithParseError {
  const parsed = parseToolCallArguments(rawArgs, opts);
  const call: ToolCallWithParseError = {
    id,
    name,
    arguments: parsed.args,
    rawArguments: parsed.rawArguments,
  };
  if (parsed.parseError) {
    call.parseError = parsed.parseError;
  }
  return call;
}

function extractOpenAiCacheReadTokens(rawUsage: Record<string, any>): number | undefined {
  const cachedTokens = rawUsage.prompt_tokens_details?.cached_tokens;
  const cacheHitTokens = rawUsage.prompt_cache_hit_tokens;
  if (cachedTokens !== undefined && Number(cachedTokens) > 0) {
    return Number(cachedTokens);
  }
  if (cacheHitTokens !== undefined) {
    return Number(cacheHitTokens);
  }
  if (cachedTokens !== undefined) {
    return Number(cachedTokens);
  }
  return undefined;
}

function toBlocks(content: string | ContentBlock[]): ContentBlock[] {
  if (typeof content === 'string') {
    return content ? [{ type: 'text', text: content }] : [];
  }
  return content;
}

function toOpenAiImageUrl(block: Extract<ContentBlock, { type: 'image' }>): string {
  if (block.url) return block.url;
  if (block.data.startsWith('data:')) return block.data;
  const mime = block.mimeType || 'image/png';
  return `data:${mime};base64,${block.data}`;
}

function toAnthropicImageBlock(
  block: Extract<ContentBlock, { type: 'image' }>,
): Record<string, unknown> {
  if (block.url) {
    return {
      type: 'image',
      source: {
        type: 'url',
        url: block.url,
      },
    };
  }
  let mediaType = block.mimeType || 'image/png';
  let data = block.data;
  const dataUriMatch = /^data:([^;,]+);base64,(.*)$/is.exec(data);
  if (dataUriMatch) {
    mediaType = block.mimeType || dataUriMatch[1] || mediaType;
    data = dataUriMatch[2];
  } else if (data.startsWith('data:')) {
    const commaIdx = data.indexOf(',');
    if (commaIdx !== -1) data = data.slice(commaIdx + 1);
  }
  return {
    type: 'image',
    source: {
      type: 'base64',
      media_type: mediaType,
      data,
    },
  };
}

const RETRYABLE_HTTP_STATUS = new Set([408, 429, 500, 502, 503, 504, 529]);
const MAX_TRANSIENT_RETRIES = 3;
const MAX_RETRY_DELAY_MS = 15_000;

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(MAX_RETRY_DELAY_MS, Math.round(secs * 1000));
    }
  }
  const ts = Date.parse(trimmed);
  if (Number.isFinite(ts)) {
    return Math.min(MAX_RETRY_DELAY_MS, Math.max(0, ts - Date.now()));
  }
  return null;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
}

async function fetchWithRetry(
  fetchFn: typeof fetch,
  endpoint: string,
  init: RequestInit,
  env?: NodeJS.ProcessEnv,
): Promise<Response> {
  const rawBase = Number(env?.KITSUNE_RETRY_BASE_MS ?? '');
  const baseMs = Number.isFinite(rawBase) && rawBase >= 0 ? rawBase : 500;
  const signal = init.signal ?? undefined;

  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetchFn(endpoint, init);
      if (res.ok || !RETRYABLE_HTTP_STATUS.has(res.status) || attempt >= MAX_TRANSIENT_RETRIES) {
        return res;
      }
      const retryAfter = parseRetryAfterMs(res.headers?.get?.('retry-after') ?? null);
      // Drain body cleanly before retrying so sockets can be reused
      try {
        await res.text();
      } catch {
        // ignore drain error
      }
      const delayMs =
        retryAfter !== null
          ? retryAfter
          : Math.min(MAX_RETRY_DELAY_MS, baseMs * Math.pow(2.5, attempt));
      await sleepAbortable(delayMs, signal);
    } catch (err) {
      if (isAbortError(err, signal) || attempt >= MAX_TRANSIENT_RETRIES) {
        throw err;
      }
      const delayMs = Math.min(MAX_RETRY_DELAY_MS, baseMs * Math.pow(2.5, attempt));
      await sleepAbortable(delayMs, signal);
    }
  }
}

export function formatOpenAiMessages(
  messages: Message[],
  opts?: { includeReasoningContent?: boolean },
): Array<Record<string, unknown>> {
  const includeReasoning = opts?.includeReasoningContent !== false;
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  const out: Array<Record<string, unknown>> = [];
  let pendingToolImages: Array<{ toolName: string; image: Extract<ContentBlock, { type: 'image' }> }> =
    [];

  const flushToolImages = () => {
    if (pendingToolImages.length === 0) return;
    const parts: Array<Record<string, unknown>> = [
      {
        type: 'text',
        text: `Visual output (screenshot/image) returned by tool(s): ${[
          ...new Set(pendingToolImages.map((i) => i.toolName)),
        ].join(', ')}`,
      },
    ];
    for (const item of pendingToolImages) {
      parts.push({
        type: 'image_url',
        image_url: { url: toOpenAiImageUrl(item.image) },
      });
    }
    out.push({ role: 'user', content: parts });
    pendingToolImages = [];
  };

  for (let idx = 0; idx < messages.length; idx++) {
    const msg = messages[idx];
    if (msg.role !== 'tool') {
      flushToolImages();
    }

    if (msg.role === 'system') {
      const text =
        typeof msg.content === 'string'
          ? msg.content
          : msg.content
              .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
              .map((b) => b.text)
              .join('\n');
      if (text) out.push({ role: 'system', content: text });
      continue;
    }

    if (msg.role === 'user') {
      const blocks = toBlocks(msg.content);
      const hasImages = blocks.some((b) => b.type === 'image');
      if (!hasImages) {
        out.push({
          role: 'user',
          content: blocks
            .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
            .map((b) => b.text)
            .join('\n'),
        });
      } else {
        out.push({
          role: 'user',
          content: blocks.map((b) =>
            b.type === 'text'
              ? { type: 'text', text: b.text }
              : { type: 'image_url', image_url: { url: toOpenAiImageUrl(b) } },
          ),
        });
      }
      continue;
    }

    if (msg.role === 'assistant') {
      const text =
        typeof msg.content === 'string'
          ? msg.content
          : msg.content
              .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
              .map((b) => b.text)
              .join('\n');
      const entry: Record<string, unknown> = {
        role: 'assistant',
        content: text || (msg.toolCalls && msg.toolCalls.length > 0 ? null : ''),
      };
      // DeepSeek / DS1214 multi-turn thinking spec: echo `reasoning_content` for assistant
      // sub-turns AFTER the latest user message (current tool-call loop), omitting older turns.
      if (includeReasoning && idx > lastUserIdx && typeof msg.thinking === 'string' && msg.thinking) {
        entry.reasoning_content = msg.thinking;
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        entry.tool_calls = msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: tc.rawArguments ?? JSON.stringify(tc.arguments ?? {}),
          },
        }));
      }
      out.push(entry);
      continue;
    }

    if (msg.role === 'tool') {
      const blocks = toBlocks(msg.content);
      const textParts: string[] = [];
      for (const b of blocks) {
        if (b.type === 'text') {
          textParts.push(b.text);
        } else if (b.type === 'image') {
          pendingToolImages.push({
            toolName: msg.toolName || 'tool',
            image: b,
          });
          textParts.push(`[Attached image: ${b.mimeType}]`);
        }
      }
      out.push({
        role: 'tool',
        tool_call_id: msg.toolCallId ?? '',
        content: textParts.join('\n') || '(empty tool output)',
      });
    }
  }

  flushToolImages();
  return out;
}

const ANTHROPIC_EPHEMERAL_CACHE = { type: 'ephemeral' } as const;
// Anthropic allows at most 4 cache_control breakpoints per request.
const ANTHROPIC_MAX_CACHE_BREAKPOINTS = 4;

function withAnthropicCacheControl(block: Record<string, unknown>): Record<string, unknown> {
  return { ...block, cache_control: { ...ANTHROPIC_EPHEMERAL_CACHE } };
}

export function formatAnthropicPayload(
  messages: Message[],
  tools: ToolDefinition[] | undefined,
  config: ModelConfig,
  opts?: { includeThinking?: boolean; cacheControl?: boolean },
): Record<string, unknown> {
  const systemParts: string[] = [];
  const anthropicMessages: Array<{ role: 'user' | 'assistant'; content: Array<Record<string, unknown>> }> =
    [];

  const pushMessage = (role: 'user' | 'assistant', blocks: Array<Record<string, unknown>>) => {
    if (blocks.length === 0) return;
    const prev = anthropicMessages[anthropicMessages.length - 1];
    if (prev && prev.role === role) {
      prev.content.push(...blocks);
    } else {
      anthropicMessages.push({ role, content: blocks });
    }
  };

  for (const msg of messages) {
    if (msg.role === 'system') {
      const text =
        typeof msg.content === 'string'
          ? msg.content
          : msg.content
              .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
              .map((b) => b.text)
              .join('\n');
      if (text) systemParts.push(text);
      continue;
    }

    if (msg.role === 'user') {
      const blocks = toBlocks(msg.content).map((b): Record<string, unknown> =>
        b.type === 'text' ? { type: 'text', text: b.text } : toAnthropicImageBlock(b),
      );
      pushMessage('user', blocks);
      continue;
    }

    if (msg.role === 'assistant') {
      const blocks: Array<Record<string, unknown>> = [];
      if (msg.thinking && msg.thinkingSignature) {
        blocks.push({
          type: 'thinking',
          thinking: msg.thinking,
          signature: msg.thinkingSignature,
        });
      }
      for (const b of toBlocks(msg.content)) {
        if (b.type === 'text' && b.text) {
          blocks.push({ type: 'text', text: b.text });
        }
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (const tc of msg.toolCalls) {
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.name,
            input: tc.arguments ?? {},
          });
        }
      }
      pushMessage('assistant', blocks);
      continue;
    }

    if (msg.role === 'tool') {
      const blocks = toBlocks(msg.content);
      const toolResultContent: Array<Record<string, unknown>> = blocks.map((b) =>
        b.type === 'text' ? { type: 'text', text: b.text } : toAnthropicImageBlock(b),
      );
      if (toolResultContent.length === 0) {
        toolResultContent.push({ type: 'text', text: '(empty tool output)' });
      }
      pushMessage('user', [
        {
          type: 'tool_result',
          tool_use_id: msg.toolCallId ?? '',
          content: toolResultContent,
          ...(msg.isError ? { is_error: true } : {}),
        },
      ]);
    }
  }

  const thinkingCfg =
    opts?.includeThinking === false
      ? null
      : mapAnthropicThinkingBudget(config.reasoningEffort, config.maxTokens);

  const payload: Record<string, unknown> = {
    model: config.model,
    max_tokens: thinkingCfg ? thinkingCfg.maxTokens : (config.maxTokens ?? 8192),
    stream: true,
    messages: anthropicMessages,
  };

  // Prompt caching (Anthropic wire only): stable breakpoints on the system prompt, the last
  // tool definition, and the end of the latest conversation prefix (≤4 total). Any message
  // appended after that point then reuses the cached prefix.
  const useCacheControl = opts?.cacheControl !== false;
  let cacheBreakpoints = 0;
  const takeBreakpoint = (): boolean =>
    useCacheControl && cacheBreakpoints < ANTHROPIC_MAX_CACHE_BREAKPOINTS
      ? (cacheBreakpoints++, true)
      : false;

  if (systemParts.length > 0) {
    const systemText = systemParts.join('\n\n');
    payload.system = takeBreakpoint()
      ? [{ type: 'text', text: systemText, cache_control: { ...ANTHROPIC_EPHEMERAL_CACHE } }]
      : systemText;
  }
  if (thinkingCfg) {
    payload.thinking = {
      type: 'enabled',
      budget_tokens: thinkingCfg.budgetTokens,
    };
  } else if (config.temperature !== undefined) {
    payload.temperature = config.temperature;
  }
  if (tools && tools.length > 0) {
    const toolDefs = tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema,
    }));
    if (takeBreakpoint()) {
      toolDefs[toolDefs.length - 1] = withAnthropicCacheControl(
        toolDefs[toolDefs.length - 1],
      ) as (typeof toolDefs)[number];
    }
    payload.tools = toolDefs;
  }

  if (takeBreakpoint()) {
    // Messages alternate user/assistant, so the latest prefix ends with a user or tool message.
    const lastMsg = anthropicMessages[anthropicMessages.length - 1];
    if (lastMsg && lastMsg.role === 'user' && lastMsg.content.length > 0) {
      const lastBlock = lastMsg.content[lastMsg.content.length - 1];
      // `text`, `image`, and `tool_result` blocks all accept cache_control.
      lastMsg.content[lastMsg.content.length - 1] = withAnthropicCacheControl(lastBlock);
    }
  }

  return payload;
}

interface SseEvent {
  event?: string;
  data: string;
}

async function* iterateSseStream(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let currentEvent: string | undefined;
  let dataLines: string[] = [];

  const flushEvent = (): SseEvent | null => {
    if (dataLines.length === 0) {
      currentEvent = undefined;
      return null;
    }
    const ev: SseEvent = {
      event: currentEvent,
      data: dataLines.join('\n'),
    };
    currentEvent = undefined;
    dataLines = [];
    return ev;
  };

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  try {
    while (true) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const { value, done } = await reader.read();
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx: number;
      while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
        const rawLine = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

        if (line === '') {
          const ev = flushEvent();
          if (ev) yield ev;
          continue;
        }
        if (line.startsWith(':')) continue;
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          const val = line.slice(5);
          dataLines.push(val.startsWith(' ') ? val.slice(1) : val);
        }
      }
    }

    // Flush remaining buffered line if stream closed without trailing newline
    buffer += decoder.decode();
    if (buffer.trim()) {
      const line = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
      if (line.startsWith('data:')) {
        const val = line.slice(5);
        dataLines.push(val.startsWith(' ') ? val.slice(1) : val);
      }
    }
    const lastEv = flushEvent();
    if (lastEv) yield lastEv;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

function mapOpenAiFinishReason(reason: string | undefined | null, hasToolCalls: boolean): StopReason {
  if (reason === 'tool_calls' || reason === 'function_call') return 'tool_use';
  if (reason === 'length') return 'max_tokens';
  if (hasToolCalls) return 'tool_use';
  return 'end_turn';
}

function mapAnthropicStopReason(reason: string | undefined | null, hasToolCalls: boolean): StopReason {
  if (reason === 'tool_use') return 'tool_use';
  if (reason === 'max_tokens') return 'max_tokens';
  if (hasToolCalls) return 'tool_use';
  return 'end_turn';
}

async function streamOpenAi(opts: LlmRequestOptions): Promise<LlmResponse> {
  const { config, messages, tools, signal, callbacks } = opts;
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const endpoint = buildOpenAiEndpoint(config.baseUrl);

  const buildBody = (
    includeStreamOptions: boolean,
    reasoningEffortVal?: string,
    useMaxCompletionTokens = false,
    includeReasoningContent = true,
  ): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      model: config.model,
      messages: formatOpenAiMessages(messages, { includeReasoningContent }),
      stream: true,
    };
    if (includeStreamOptions) {
      body.stream_options = { include_usage: true };
    }
    if (reasoningEffortVal) {
      body.reasoning_effort = reasoningEffortVal;
    }
    if (config.maxTokens !== undefined) {
      if (useMaxCompletionTokens) {
        body.max_completion_tokens = config.maxTokens;
      } else {
        body.max_tokens = config.maxTokens;
      }
    }
    if (config.temperature !== undefined) body.temperature = config.temperature;
    if (tools && tools.length > 0) {
      body.tools = tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.inputSchema,
        },
      }));
    }
    return body;
  };

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'text/event-stream, application/json',
    ...(config.headers ?? {}),
  };
  if (config.apiKey) {
    headers.authorization = config.apiKey.startsWith('Bearer ')
      ? config.apiKey
      : `Bearer ${config.apiKey}`;
  }

  let includeStreamOptions = true;
  let reasoningEffortVal = mapOpenAiReasoningEffort(config.reasoningEffort);
  let useMaxCompletionTokens = false;
  let includeReasoningContent = true;
  let res: Response | null = null;

  for (let attempt = 0; attempt < 6; attempt++) {
    res = await fetchWithRetry(
      fetchFn,
      endpoint,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(
          buildBody(
            includeStreamOptions,
            reasoningEffortVal,
            useMaxCompletionTokens,
            includeReasoningContent,
          ),
        ),
        signal,
      },
      opts.env,
    );

    if (res.ok) break;
    if (res.status !== 400 && res.status !== 422) {
      const errText = await res.text();
      throw new LlmHttpError(res.status, errText, 'openai');
    }

    const errText = await res.text();
    if (includeStreamOptions && /stream_options|include_usage/i.test(errText)) {
      includeStreamOptions = false;
      continue;
    }
    if (
      includeReasoningContent &&
      /reasoning_content|extra_forbidden|unrecognized|unknown/i.test(errText) &&
      !isContextLengthError(new LlmHttpError(res.status, errText, 'openai'))
    ) {
      includeReasoningContent = false;
      continue;
    }
    if (
      config.maxTokens !== undefined &&
      !useMaxCompletionTokens &&
      /max_tokens|max_completion_tokens/i.test(errText) &&
      !isContextLengthError(new LlmHttpError(res.status, errText, 'openai'))
    ) {
      useMaxCompletionTokens = true;
      continue;
    }
    if (
      reasoningEffortVal &&
      /reasoning_effort|reasoning|effort|unsupported|unrecognized|unknown|extra_forbidden|not permitted|invalid/i.test(
        errText,
      ) &&
      !isContextLengthError(new LlmHttpError(res.status, errText, 'openai'))
    ) {
      if (reasoningEffortVal === 'xhigh' || reasoningEffortVal === 'max') {
        reasoningEffortVal = 'high';
      } else {
        reasoningEffortVal = undefined;
      }
      continue;
    }
    throw new LlmHttpError(res.status, errText, 'openai');
  }

  if (!res || !res.ok) {
    const errText = res ? await res.text() : 'No HTTP response';
    throw new LlmHttpError(res?.status ?? 500, errText, 'openai');
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const usage: TokenUsage = createEmptyUsage();

  // Handle non-streaming JSON fallback gracefully
  if (contentType.includes('application/json') || !res.body) {
    const data = (await res.json()) as Record<string, any>;
    const choice = data.choices?.[0];
    const message = choice?.message ?? {};
    const text = typeof message.content === 'string' ? message.content : '';
    const thinking =
      typeof message.reasoning_content === 'string'
        ? message.reasoning_content
        : typeof message.reasoning === 'string'
          ? message.reasoning
          : '';
    if (thinking) callbacks?.onThinkingDelta?.(thinking);
    if (text) callbacks?.onTextDelta?.(text);

    const isLength = choice?.finish_reason === 'length';
    const toolCalls: ToolCall[] = Array.isArray(message.tool_calls)
      ? message.tool_calls.map((tc: any, idx: number) => {
          const rawArgs = String(tc.function?.arguments ?? '');
          return buildParsedToolCall(
            String(tc.id || `call_${idx}`),
            String(tc.function?.name || ''),
            rawArgs,
            { truncatedAtMaxTokens: isLength },
          );
        })
      : [];

    if (data.usage) {
      usage.inputTokens = Number(data.usage.prompt_tokens ?? 0);
      usage.outputTokens = Number(data.usage.completion_tokens ?? 0);
      usage.reasoningTokens = Number(data.usage.completion_tokens_details?.reasoning_tokens ?? 0);
      usage.cacheReadTokens = extractOpenAiCacheReadTokens(data.usage) ?? 0;
      usage.totalTokens = Number(data.usage.total_tokens ?? usage.inputTokens + usage.outputTokens);
    }

    return {
      text,
      thinking,
      toolCalls,
      usage,
      stopReason: mapOpenAiFinishReason(choice?.finish_reason, toolCalls.length > 0),
    };
  }

  let text = '';
  let thinking = '';
  let finishReason: string | null = null;
  let sawDoneOrFinish = false;
  let lastToolIdx: number | undefined;
  const toolAcc = new Map<number, { id: string; name: string; rawArgs: string }>();

  for await (const ev of iterateSseStream(res.body, signal)) {
    const raw = ev.data.trim();
    if (!raw) continue;
    if (raw === '[DONE]') {
      sawDoneOrFinish = true;
      continue;
    }

    let chunk: any;
    try {
      chunk = JSON.parse(raw);
    } catch {
      continue;
    }

    if (chunk.error) {
      const msg =
        typeof chunk.error === 'string'
          ? chunk.error
          : chunk.error.message || JSON.stringify(chunk.error);
      throw new Error(`OpenAI stream error: ${msg}`);
    }

    if (chunk.usage) {
      usage.inputTokens = Number(chunk.usage.prompt_tokens ?? usage.inputTokens);
      usage.outputTokens = Number(chunk.usage.completion_tokens ?? usage.outputTokens);
      usage.reasoningTokens = Number(
        chunk.usage.completion_tokens_details?.reasoning_tokens ?? usage.reasoningTokens ?? 0,
      );
      const cacheRead = extractOpenAiCacheReadTokens(chunk.usage);
      if (cacheRead !== undefined) {
        usage.cacheReadTokens = cacheRead;
      }
      usage.totalTokens = Number(
        chunk.usage.total_tokens ?? usage.inputTokens + usage.outputTokens,
      );
    }

    const choice = chunk.choices?.[0];
    if (!choice) continue;
    if (choice.finish_reason) {
      finishReason = String(choice.finish_reason);
      sawDoneOrFinish = true;
    }

    const delta = choice.delta;
    if (!delta) continue;

    const reasoningDelta =
      typeof delta.reasoning_content === 'string'
        ? delta.reasoning_content
        : typeof delta.reasoning === 'string'
          ? delta.reasoning
          : '';
    if (reasoningDelta) {
      thinking += reasoningDelta;
      callbacks?.onThinkingDelta?.(reasoningDelta);
    }

    if (typeof delta.content === 'string' && delta.content.length > 0) {
      text += delta.content;
      callbacks?.onTextDelta?.(delta.content);
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const tcDelta of delta.tool_calls) {
        let idx: number;
        if (typeof tcDelta.index === 'number') {
          idx = tcDelta.index;
        } else if (!tcDelta.id && !tcDelta.function?.name && lastToolIdx !== undefined) {
          idx = lastToolIdx;
        } else {
          idx = toolAcc.size > 0 ? Math.max(...toolAcc.keys()) + 1 : 0;
        }
        lastToolIdx = idx;
        let entry = toolAcc.get(idx);
        if (!entry) {
          entry = {
            id: tcDelta.id ? String(tcDelta.id) : `call_${idx}`,
            name: tcDelta.function?.name ? String(tcDelta.function.name) : '',
            rawArgs: '',
          };
          toolAcc.set(idx, entry);
        }
        if (tcDelta.id) entry.id = String(tcDelta.id);
        if (tcDelta.function?.name) {
          const fnName = String(tcDelta.function.name);
          if (!entry.name) {
            entry.name = fnName;
          } else if (entry.name === fnName) {
            // Skip exact full-name repeats sent by some OpenAI-compatible proxies
          } else if (fnName.startsWith(entry.name)) {
            entry.name = fnName;
          } else {
            entry.name += fnName;
          }
        }
        const argChunk =
          typeof tcDelta.function?.arguments === 'string' ? tcDelta.function.arguments : '';
        if (argChunk) {
          entry.rawArgs += argChunk;
          callbacks?.onToolCallDelta?.({
            id: entry.id,
            name: entry.name,
            argumentsDelta: argChunk,
          });
        }
      }
    }
  }

  const isLength = finishReason === 'length';
  const toolCalls: ToolCall[] = [...toolAcc.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, entry]) =>
      buildParsedToolCall(entry.id, entry.name, entry.rawArgs, {
        truncatedAtMaxTokens: isLength,
      }),
    );

  if (!text && !thinking && toolCalls.length === 0 && !sawDoneOrFinish) {
    throw new Error('Empty response from model (stream ended before any content)');
  }

  return {
    text,
    thinking,
    toolCalls,
    usage,
    stopReason: mapOpenAiFinishReason(finishReason, toolCalls.length > 0),
  };
}

async function streamAnthropic(opts: LlmRequestOptions): Promise<LlmResponse> {
  const { config, messages, tools, signal, callbacks } = opts;
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const endpoint = buildAnthropicEndpoint(config.baseUrl);
  let includeThinking = true;
  let includeCacheControl = true;
  let payload = formatAnthropicPayload(messages, tools, config, {
    includeThinking,
    cacheControl: includeCacheControl,
  });

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'text/event-stream, application/json',
    'anthropic-version': '2023-06-01',
    ...(config.headers ?? {}),
  };
  if (config.apiKey) {
    if (config.apiKey.startsWith('Bearer ')) {
      headers.authorization = config.apiKey;
    } else {
      headers['x-api-key'] = config.apiKey;
    }
  }

  const postPayload = (body: Record<string, unknown>) =>
    fetchWithRetry(
      fetchFn,
      endpoint,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      },
      opts.env,
    );

  let res = await postPayload(payload);

  // Fallbacks for Anthropic-compatible proxies/models: each step fires at most once and only
  // on 400/422 whose error text names the rejected field; other errors surface unchanged.
  while (!res.ok && (res.status === 400 || res.status === 422)) {
    const errText = await res.text();
    if (isContextLengthError(new LlmHttpError(res.status, errText, 'anthropic'))) {
      throw new LlmHttpError(res.status, errText, 'anthropic');
    }
    if (includeCacheControl && /cache_control/i.test(errText)) {
      includeCacheControl = false;
    } else if (includeThinking && payload.thinking && /thinking|budget_tokens|unsupported|unrecognized|unknown|invalid/i.test(errText)) {
      includeThinking = false;
    } else {
      throw new LlmHttpError(res.status, errText, 'anthropic');
    }
    payload = formatAnthropicPayload(messages, tools, config, {
      includeThinking,
      cacheControl: includeCacheControl,
    });
    res = await postPayload(payload);
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new LlmHttpError(res.status, errText, 'anthropic');
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const usage: TokenUsage = createEmptyUsage();

  // Non-streaming JSON fallback
  if (contentType.includes('application/json') || !res.body) {
    const data = (await res.json()) as Record<string, any>;
    let text = '';
    let thinking = '';
    let thinkingSignature: string | undefined;
    const toolCalls: ToolCall[] = [];

    if (Array.isArray(data.content)) {
      for (const block of data.content) {
        if (block.type === 'text' && typeof block.text === 'string') {
          text += block.text;
          callbacks?.onTextDelta?.(block.text);
        } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
          thinking += block.thinking;
          if (typeof block.signature === 'string') thinkingSignature = block.signature;
          callbacks?.onThinkingDelta?.(block.thinking);
        } else if (block.type === 'tool_use') {
          toolCalls.push({
            id: String(block.id || `toolu_${toolCalls.length}`),
            name: String(block.name || ''),
            arguments:
              block.input && typeof block.input === 'object'
                ? (block.input as Record<string, unknown>)
                : {},
            rawArguments: JSON.stringify(block.input ?? {}),
          });
        }
      }
    }

    if (data.usage) {
      usage.inputTokens = Number(data.usage.input_tokens ?? 0);
      usage.outputTokens = Number(data.usage.output_tokens ?? 0);
      usage.cacheReadTokens = Number(data.usage.cache_read_input_tokens ?? 0);
      usage.cacheWriteTokens = Number(data.usage.cache_creation_input_tokens ?? 0);
      usage.totalTokens =
        usage.inputTokens +
        usage.outputTokens +
        (usage.cacheReadTokens ?? 0) +
        (usage.cacheWriteTokens ?? 0);
    }

    return {
      text,
      thinking,
      thinkingSignature,
      toolCalls,
      usage,
      stopReason: mapAnthropicStopReason(data.stop_reason, toolCalls.length > 0),
    };
  }

  let text = '';
  let thinking = '';
  let thinkingSignature = '';
  let stopReasonRaw: string | null = null;
  let sawStopOrDone = false;

  interface BlockAcc {
    type: 'text' | 'thinking' | 'tool_use' | 'other';
    id?: string;
    name?: string;
    rawArgs: string;
    initialInput?: Record<string, unknown>;
  }
  const blocks = new Map<number, BlockAcc>();

  for await (const ev of iterateSseStream(res.body, signal)) {
    const raw = ev.data.trim();
    if (!raw) continue;
    if (raw === '[DONE]') {
      sawStopOrDone = true;
      continue;
    }

    let data: any;
    try {
      data = JSON.parse(raw);
    } catch {
      continue;
    }

    const type = ev.event || data.type;
    if (type === 'error') {
      const errMsg = data.error?.message || JSON.stringify(data.error ?? data);
      throw new Error(`Anthropic stream error: ${errMsg}`);
    }

    if (type === 'message_stop') {
      sawStopOrDone = true;
      continue;
    }

    if (type === 'message_start') {
      const msgUsage = data.message?.usage;
      if (msgUsage) {
        usage.inputTokens = Number(msgUsage.input_tokens ?? 0);
        usage.outputTokens = Number(msgUsage.output_tokens ?? 0);
        usage.cacheReadTokens = Number(msgUsage.cache_read_input_tokens ?? 0);
        usage.cacheWriteTokens = Number(msgUsage.cache_creation_input_tokens ?? 0);
        usage.totalTokens =
          usage.inputTokens +
          usage.outputTokens +
          (usage.cacheReadTokens ?? 0) +
          (usage.cacheWriteTokens ?? 0);
      }
      continue;
    }

    if (type === 'content_block_start') {
      const idx = Number(data.index ?? blocks.size);
      const cb = data.content_block ?? {};
      if (cb.type === 'tool_use') {
        blocks.set(idx, {
          type: 'tool_use',
          id: String(cb.id || `toolu_${idx}`),
          name: String(cb.name || ''),
          rawArgs: '',
          initialInput:
            cb.input && typeof cb.input === 'object' && Object.keys(cb.input).length > 0
              ? (cb.input as Record<string, unknown>)
              : undefined,
        });
      } else if (cb.type === 'thinking') {
        blocks.set(idx, { type: 'thinking', rawArgs: '' });
        if (typeof cb.thinking === 'string' && cb.thinking) {
          thinking += cb.thinking;
          callbacks?.onThinkingDelta?.(cb.thinking);
        }
      } else if (cb.type === 'text') {
        blocks.set(idx, { type: 'text', rawArgs: '' });
        if (typeof cb.text === 'string' && cb.text) {
          text += cb.text;
          callbacks?.onTextDelta?.(cb.text);
        }
      } else {
        blocks.set(idx, { type: 'other', rawArgs: '' });
      }
      continue;
    }

    if (type === 'content_block_delta') {
      const idx = Number(data.index ?? 0);
      const delta = data.delta ?? {};
      const acc = blocks.get(idx);

      if (delta.type === 'text_delta' && typeof delta.text === 'string') {
        text += delta.text;
        callbacks?.onTextDelta?.(delta.text);
      } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
        thinking += delta.thinking;
        callbacks?.onThinkingDelta?.(delta.thinking);
      } else if (delta.type === 'signature_delta' && typeof delta.signature === 'string') {
        thinkingSignature += delta.signature;
      } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        if (acc && acc.type === 'tool_use') {
          acc.rawArgs += delta.partial_json;
          callbacks?.onToolCallDelta?.({
            id: acc.id ?? `toolu_${idx}`,
            name: acc.name ?? '',
            argumentsDelta: delta.partial_json,
          });
        }
      }
      continue;
    }

    if (type === 'message_delta') {
      if (data.delta?.stop_reason) {
        stopReasonRaw = String(data.delta.stop_reason);
        sawStopOrDone = true;
      }
      if (data.usage) {
        if (data.usage.input_tokens !== undefined && Number(data.usage.input_tokens) > 0) {
          usage.inputTokens = Number(data.usage.input_tokens);
        }
        if (data.usage.output_tokens !== undefined) {
          usage.outputTokens = Number(data.usage.output_tokens);
        }
        if (data.usage.cache_read_input_tokens !== undefined) {
          usage.cacheReadTokens = Number(data.usage.cache_read_input_tokens);
        }
        if (data.usage.cache_creation_input_tokens !== undefined) {
          usage.cacheWriteTokens = Number(data.usage.cache_creation_input_tokens);
        }
        usage.totalTokens =
          usage.inputTokens +
          usage.outputTokens +
          (usage.cacheReadTokens ?? 0) +
          (usage.cacheWriteTokens ?? 0);
      }
    }
  }

  const isMaxTokens = stopReasonRaw === 'max_tokens';
  const toolCalls: ToolCall[] = [...blocks.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, b]) => b.type === 'tool_use')
    .map(([idx, b]) => {
      const rawArgs = b.rawArgs.trim();
      if (!rawArgs && b.initialInput) {
        return {
          id: b.id ?? `toolu_${idx}`,
          name: b.name ?? '',
          arguments: b.initialInput,
          rawArguments: JSON.stringify(b.initialInput),
        };
      }
      return buildParsedToolCall(b.id ?? `toolu_${idx}`, b.name ?? '', rawArgs, {
        truncatedAtMaxTokens: isMaxTokens,
      });
    });

  if (!text && !thinking && toolCalls.length === 0 && !sawStopOrDone) {
    throw new Error('Empty response from model (stream ended before any content)');
  }

  return {
    text,
    thinking,
    thinkingSignature: thinkingSignature || undefined,
    toolCalls,
    usage,
    stopReason: mapAnthropicStopReason(stopReasonRaw, toolCalls.length > 0),
  };
}

export async function callLlmStream(opts: LlmRequestOptions): Promise<LlmResponse> {
  const validation = validateModelConfig(opts.config);
  if (!validation.ok) {
    throw new LlmConfigError(validation.message ?? 'Model configuration is incomplete.');
  }
  const wire = resolveWireProtocol(opts.config, opts.env);
  if (wire === 'anthropic') {
    return streamAnthropic(opts);
  }
  return streamOpenAi(opts);
}
