import readline from 'node:readline';
import {
  KITSUNE_AGENT_DISPLAY_NAME,
  KITSUNE_AGENT_NAME,
  KITSUNE_AGENT_VERSION,
  normalizeAutoCompactPercent,
  normalizeReasoningEffort,
  normalizeWireProtocol,
  resolveModelConfig,
  resolveWireProtocol,
  validateModelConfig,
} from './config';
import { KitsuneAgent } from './loop';
import { parseMcpServersConfig } from './mcp';
import { normalizePermissionMode } from './permissions';
import { resolveSessionsDir, SessionStore } from './session';
import type {
  AgentEvent,
  ContentBlock,
  McpServerConfig,
  ModelConfig,
  PermissionDecision,
  PermissionMode,
  PermissionRequest,
  ResolvedWireProtocol,
  ToolCategory,
  ToolResult,
} from './types';
import { contentToPlainText } from './types';

interface TurnTelemetryState {
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  modelMs: number;
  wire: ResolvedWireProtocol;
  cachedInputIncluded: boolean;
}

interface JsonRpcIncoming {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, any>;
  result?: any;
  error?: { code?: number; message?: string; data?: unknown };
}

interface PendingHostRequest {
  resolve: (result: any) => void;
  reject: (err: Error) => void;
}

interface SteerSettlement {
  stopReason: string;
  error?: { message: string; data?: unknown };
  meta?: Record<string, unknown>;
}

export interface AcpServerOptions {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  baseConfig?: Partial<ModelConfig>;
  defaultPermissionMode?: PermissionMode;
  defaultCwd?: string;
  sessionsDir?: string;
  extraMcpServers?: McpServerConfig[];
  autoAttachComputerUse?: boolean;
  maxSteps?: number;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

const ACP_MODES = [
  {
    id: 'plan',
    name: 'Read-only',
    description: 'Read-only inspection and planning mode; file edits and shell commands are blocked.',
  },
  {
    id: 'auto',
    name: 'Ask',
    description: 'Read-only tools auto-approved; writes, shell commands, MCP, and GUI ask for approval.',
  },
  {
    id: 'acceptEdits',
    name: 'Auto Edit',
    description: 'File reads and edits inside workspace auto-approved; shell commands, outside paths, and GUI ask.',
  },
  {
    id: 'workspace',
    name: 'Workspace',
    description: 'Reads, edits, and safe shell commands inside workspace auto-approved; outside paths, destructive shell, and GUI ask.',
  },
  {
    id: 'full',
    name: 'Full',
    description: 'All tools including shell, outside-workspace writes, and Computer Use auto-approved.',
  },
];

function mapAcpToolKind(category: ToolCategory, toolName: string): string {
  switch (category) {
    case 'read':
      if (toolName === 'search' || toolName === 'glob') return 'search';
      return 'read';
    case 'write':
      return 'edit';
    case 'shell':
      return 'execute';
    case 'network':
      return 'fetch';
    case 'computer_use':
      return 'other';
    case 'skill':
      return 'read';
    default:
      return 'other';
  }
}

function formatAcpToolContent(result?: ToolResult): Array<{ type: 'text'; text: string }> | undefined {
  if (!result) return undefined;
  const text = contentToPlainText(result.content);
  if (!text) return undefined;
  return [{ type: 'text', text: text.length > 16_000 ? `${text.slice(0, 16_000)}\n...[truncated]` : text }];
}

function parseAcpPrompt(rawPrompt: unknown): string | ContentBlock[] {
  if (typeof rawPrompt === 'string') return rawPrompt;
  if (!Array.isArray(rawPrompt)) return String(rawPrompt ?? '');

  const blocks: ContentBlock[] = [];
  for (const item of rawPrompt) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, any>;
    if (obj.type === 'text' && typeof obj.text === 'string') {
      blocks.push({ type: 'text', text: obj.text });
    } else if (obj.type === 'image' && typeof obj.data === 'string') {
      blocks.push({
        type: 'image',
        mimeType: typeof obj.mimeType === 'string' && obj.mimeType ? obj.mimeType : 'image/png',
        data: obj.data,
      });
    } else if (obj.type === 'resource' && obj.resource && typeof obj.resource.text === 'string') {
      blocks.push({ type: 'text', text: obj.resource.text });
    }
  }
  if (blocks.length === 1 && blocks[0].type === 'text') {
    return blocks[0].text;
  }
  return blocks.length > 0 ? blocks : '';
}

export class AcpServer {
  private readonly input: NodeJS.ReadableStream;
  private readonly output: NodeJS.WritableStream;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchImpl?: typeof fetch;
  private readonly baseConfig: ModelConfig;
  private readonly defaultPermissionMode: PermissionMode;
  private readonly defaultCwd: string;
  private readonly sessionsDir: string;
  private readonly extraMcpServers: McpServerConfig[];
  private readonly autoAttachComputerUse: boolean;
  private readonly maxSteps?: number;

  private readonly sessions = new Map<string, KitsuneAgent>();
  private readonly activePrompts = new Map<
    string,
    { waiters: Array<(settlement: SteerSettlement) => void> }
  >();
  private readonly pendingHostRequests = new Map<number, PendingHostRequest>();
  private nextHostReqId = 1;
  private rl: readline.Interface | null = null;
  private closed = false;

  constructor(opts: AcpServerOptions = {}) {
    this.input = opts.input ?? process.stdin;
    this.output = opts.output ?? process.stdout;
    this.env = opts.env ?? process.env;
    this.fetchImpl = opts.fetchImpl;
    this.baseConfig = resolveModelConfig({
      model: opts.baseConfig?.model,
      baseUrl: opts.baseConfig?.baseUrl,
      apiKey: opts.baseConfig?.apiKey,
      wire: opts.baseConfig?.wire,
      maxTokens: opts.baseConfig?.maxTokens,
      contextWindow: opts.baseConfig?.contextWindow,
      temperature: opts.baseConfig?.temperature,
      reasoningEffort: opts.baseConfig?.reasoningEffort,
      autoCompactPercent: opts.baseConfig?.autoCompactPercent,
      headers: opts.baseConfig?.headers,
      env: this.env,
    });
    this.defaultPermissionMode =
      opts.defaultPermissionMode ??
      normalizePermissionMode(this.env.KITSUNE_PERMISSION_MODE, 'workspace');
    this.defaultCwd = opts.defaultCwd ?? process.cwd();
    this.sessionsDir = opts.sessionsDir ?? resolveSessionsDir(this.env);
    this.extraMcpServers = opts.extraMcpServers ?? [];
    this.autoAttachComputerUse = opts.autoAttachComputerUse ?? true;
    this.maxSteps = opts.maxSteps;
  }

  private writeLine(payload: Record<string, unknown>): void {
    if (this.closed) return;
    try {
      this.output.write(`${JSON.stringify(payload)}\n`);
    } catch {
      // ignore broken pipe
    }
  }

  private sendResult(id: number | string, result: unknown): void {
    this.writeLine({ jsonrpc: '2.0', id, result });
  }

  private sendError(id: number | string, code: number, message: string, data?: unknown): void {
    this.writeLine({
      jsonrpc: '2.0',
      id,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    });
  }

  private sendNotification(method: string, params: Record<string, unknown>): void {
    this.writeLine({ jsonrpc: '2.0', method, params });
  }

  private requestHost(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<any> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      const id = this.nextHostReqId++;
      const onAbort = () => {
        if (this.pendingHostRequests.delete(id)) {
          reject(new DOMException('Aborted', 'AbortError'));
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      this.pendingHostRequests.set(id, {
        resolve: (val) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(val);
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
      });

      this.writeLine({ jsonrpc: '2.0', id, method, params });
    });
  }

  private buildSessionMetadataResponse(agent: KitsuneAgent): Record<string, unknown> {
    const cfg = agent.getConfig();
    const res: Record<string, unknown> = {
      sessionId: agent.getSession().id,
      modes: {
        availableModes: ACP_MODES,
        currentModeId: agent.permissions.getMode(),
      },
    };
    if (cfg.model) {
      res.models = {
        availableModels: [{ modelId: cfg.model, name: cfg.model }],
        currentModelId: cfg.model,
      };
    }
    return res;
  }

  private createAgent(opts: {
    cwd: string;
    session?: SessionStore;
    mcpServers?: McpServerConfig[];
    permissionMode?: PermissionMode;
  }): KitsuneAgent {
    const combinedMcp = [...this.extraMcpServers, ...(opts.mcpServers ?? [])];
    return new KitsuneAgent({
      cwd: opts.cwd,
      config: { ...this.baseConfig },
      permissionMode: opts.permissionMode ?? this.defaultPermissionMode,
      session: opts.session,
      sessionsDir: this.sessionsDir,
      mcpServers: combinedMcp,
      autoAttachComputerUse: this.autoAttachComputerUse,
      maxSteps: this.maxSteps,
      env: this.env,
      fetchImpl: this.fetchImpl,
    });
  }

  private async handleRequest(msg: JsonRpcIncoming): Promise<void> {
    const id = msg.id;
    const method = msg.method ?? '';
    const params = msg.params ?? {};

    const replyOk = (result: unknown) => {
      if (id !== undefined && id !== null) this.sendResult(id, result);
    };
    const replyErr = (code: number, message: string, data?: unknown) => {
      if (id !== undefined && id !== null) this.sendError(id, code, message, data);
    };

    try {
      switch (method) {
        case 'initialize': {
          replyOk({
            protocolVersion: 1,
            agentInfo: {
              name: KITSUNE_AGENT_NAME,
              title: KITSUNE_AGENT_DISPLAY_NAME,
              version: KITSUNE_AGENT_VERSION,
            },
            agentCapabilities: {
              loadSession: true,
              sessionCapabilities: {
                resume: {},
                close: {},
              },
              promptCapabilities: {
                image: true,
              },
            },
          });
          return;
        }

        case 'session/new': {
          const cwd = typeof params.cwd === 'string' && params.cwd.trim() ? params.cwd : this.defaultCwd;
          const mcpServers = parseMcpServersConfig(params.mcpServers);
          const agent = this.createAgent({ cwd, mcpServers });
          await agent.initMcp();
          this.sessions.set(agent.getSession().id, agent);
          replyOk(this.buildSessionMetadataResponse(agent));
          return;
        }

        case 'session/load':
        case 'session/resume': {
          const sessionId = String(params.sessionId ?? '').trim();
          if (!sessionId) {
            replyErr(-32602, 'Missing required parameter: sessionId');
            return;
          }
          const mcpServers = parseMcpServersConfig(params.mcpServers);
          let agent = this.sessions.get(sessionId);
          if (!agent) {
            const loaded = SessionStore.load(sessionId, this.sessionsDir);
            if (!loaded) {
              replyErr(-32002, `Session not found: ${sessionId}`);
              return;
            }
            const meta = loaded.getMeta();
            const cwd =
              typeof params.cwd === 'string' && params.cwd.trim()
                ? params.cwd
                : meta.cwd || this.defaultCwd;
            agent = this.createAgent({
              cwd,
              session: loaded,
              mcpServers,
              permissionMode: meta.permissionMode ?? this.defaultPermissionMode,
            });
            if (meta.model && !this.baseConfig.model) {
              agent.updateConfig({ model: meta.model });
            }
            await agent.initMcp();
            this.sessions.set(sessionId, agent);
          } else if (mcpServers.length > 0) {
            await agent.initMcp(mcpServers);
          }
          replyOk(this.buildSessionMetadataResponse(agent));
          return;
        }

        case 'session/close': {
          const sessionId = String(params.sessionId ?? '').trim();
          const agent = this.sessions.get(sessionId);
          if (agent) {
            await agent.close();
            this.sessions.delete(sessionId);
          }
          replyOk({});
          return;
        }

        case 'session/set_model': {
          const sessionId = String(params.sessionId ?? '').trim();
          const agent = this.sessions.get(sessionId);
          if (!agent) {
            replyErr(-32002, `Session not found: ${sessionId}`);
            return;
          }
          const modelId = String(params.modelId ?? params.model ?? '').trim();
          const patch: Partial<ModelConfig> = {};
          if (modelId) patch.model = modelId;
          if (typeof params.baseUrl === 'string' && params.baseUrl.trim()) {
            patch.baseUrl = params.baseUrl.trim();
          }
          if (typeof params.apiKey === 'string') {
            patch.apiKey = params.apiKey.trim();
          }
          if (typeof params.protocol === 'string' && params.protocol.trim()) {
            patch.wire = normalizeWireProtocol(params.protocol);
          }
          if (params.effort !== undefined || params.reasoningEffort !== undefined) {
            patch.reasoningEffort = normalizeReasoningEffort(
              String(params.effort ?? params.reasoningEffort ?? ''),
            );
          }
          if (typeof params.contextWindow === 'number' && params.contextWindow > 0) {
            patch.contextWindow = Math.floor(params.contextWindow);
          }
          if (typeof params.maxTokens === 'number' && params.maxTokens > 0) {
            patch.maxTokens = Math.floor(params.maxTokens);
          }
          if (params.autoCompactPercent !== undefined) {
            patch.autoCompactPercent = normalizeAutoCompactPercent(params.autoCompactPercent);
          }
          agent.updateConfig(patch);
          replyOk({});
          return;
        }

        case 'session/set_mode': {
          const sessionId = String(params.sessionId ?? '').trim();
          const agent = this.sessions.get(sessionId);
          if (!agent) {
            replyErr(-32002, `Session not found: ${sessionId}`);
            return;
          }
          const modeId = String(params.modeId ?? params.mode ?? '').trim();
          if (modeId) {
            agent.setPermissionMode(normalizePermissionMode(modeId, agent.permissions.getMode()));
          }
          replyOk({});
          return;
        }

        case 'session/set_config_option': {
          const sessionId = String(params.sessionId ?? '').trim();
          const agent = this.sessions.get(sessionId);
          if (!agent) {
            replyErr(-32002, `Session not found: ${sessionId}`);
            return;
          }
          const configId = String(params.configId ?? '').trim().toLowerCase();
          const value = params.value !== undefined ? String(params.value).trim() : '';
          if (
            configId === 'mode' ||
            configId === 'permission' ||
            configId === 'permissionmode' ||
            configId === 'approvalmode'
          ) {
            if (value) {
              agent.setPermissionMode(normalizePermissionMode(value, agent.permissions.getMode()));
            }
          } else if (configId === 'model' || configId === 'modelid') {
            if (value) agent.updateConfig({ model: value });
          } else if (configId === 'baseurl' || configId === 'api_base_url') {
            if (value) agent.updateConfig({ baseUrl: value });
          } else if (configId === 'apikey' || configId === 'api_key') {
            agent.updateConfig({ apiKey: value });
          } else if (configId === 'wire' || configId === 'protocol' || configId === 'api_protocol') {
            agent.updateConfig({ wire: normalizeWireProtocol(value) });
          } else if (
            configId === 'effort' ||
            configId === 'reasoning_effort' ||
            configId === 'reasoningeffort' ||
            configId === 'thinking'
          ) {
            agent.updateConfig({ reasoningEffort: normalizeReasoningEffort(value) });
          } else if (configId === 'context_window' || configId === 'contextwindow') {
            const cw = Number(value);
            if (Number.isFinite(cw) && cw > 0) {
              agent.updateConfig({ contextWindow: Math.floor(cw) });
            }
          } else if (
            configId === 'max_tokens' ||
            configId === 'maxtokens' ||
            configId === 'max_output_tokens'
          ) {
            const mt = Number(value);
            if (Number.isFinite(mt) && mt > 0) {
              agent.updateConfig({ maxTokens: Math.floor(mt) });
            }
          } else if (
            configId === 'auto_compact_percent' ||
            configId === 'autocompactpercent' ||
            configId === 'auto_compact'
          ) {
            agent.updateConfig({ autoCompactPercent: normalizeAutoCompactPercent(value) });
          } else if (configId === 'headers' || configId === 'api_headers') {
            try {
              const parsed = JSON.parse(value);
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                agent.updateConfig({ headers: parsed as Record<string, string> });
              }
            } catch {
              // ignore malformed headers JSON
            }
          }
          replyOk({});
          return;
        }

        case 'session/cancel': {
          const sessionId = String(params.sessionId ?? '').trim();
          const agent = this.sessions.get(sessionId);
          agent?.cancel();
          return;
        }

        case 'session/prompt': {
          const sessionId = String(params.sessionId ?? '').trim();
          const agent = this.sessions.get(sessionId);
          if (!agent) {
            replyErr(-32002, `Session not found: ${sessionId}`);
            return;
          }

          const promptInput = parseAcpPrompt(params.prompt);

          // Mid-turn steer (Kitsune `promptSteer` / `hbt`): when a concurrent `session/prompt`
          // arrives while this session already has an in-flight turn, enqueue it onto the running
          // loop and settle cleanly when the active turn ends without double-counting usage.
          const existingActive = this.activePrompts.get(sessionId);
          if (existingActive && agent.isRunning()) {
            agent.enqueueSteer(promptInput);
            const settlement = await new Promise<SteerSettlement>((resolve) => {
              existingActive.waiters.push(resolve);
            });
            if (settlement.error) {
              replyErr(-32000, settlement.error.message, settlement.error.data);
              return;
            }
            const steerWire = resolveWireProtocol(agent.getConfig(), this.env);
            const metaKitsune =
              settlement.meta?.kitsune && typeof settlement.meta.kitsune === 'object'
                ? (settlement.meta.kitsune as Record<string, unknown>)
                : null;
            const steerCachedIncluded =
              typeof metaKitsune?.cachedInputIncluded === 'boolean'
                ? metaKitsune.cachedInputIncluded
                : steerWire === 'openai';
            const steerMeta = settlement.meta ?? {
              kitsune: {
                modelMs: 0,
                reasoningTokens: 0,
                cacheWriteTokens: 0,
                cachedInputIncluded: steerCachedIncluded,
                wire: steerWire,
                inputTokens: 0,
                outputTokens: 0,
                cachedReadTokens: 0,
              },
            };
            replyOk({
              stopReason: settlement.stopReason,
              usage: {
                inputTokens: 0,
                outputTokens: 0,
                cachedReadTokens: 0,
                cacheWriteTokens: 0,
                reasoningTokens: 0,
                cachedInputIncluded: steerCachedIncluded,
                modelMs: 0,
                totalTokens: 0,
              },
              _meta: steerMeta,
            });
            return;
          }

          const initialWire = resolveWireProtocol(agent.getConfig(), this.env);
          const turn: TurnTelemetryState = {
            inputTokens: 0,
            outputTokens: 0,
            cachedReadTokens: 0,
            cacheWriteTokens: 0,
            reasoningTokens: 0,
            modelMs: 0,
            wire: initialWire,
            cachedInputIncluded: initialWire === 'openai',
          };
          const unsub = agent.onEvent((ev: AgentEvent) => {
            this.forwardEventToAcp(sessionId, agent, ev, turn);
          });

          // Handle manual `/compact [focus]` directly without appending `/compact` to conversation history
          const compactMatch =
            typeof promptInput === 'string'
              ? /^\/compact(?:\s+([\s\S]*))?$/i.exec(promptInput.trim())
              : null;
          if (compactMatch) {
            try {
              const focus = compactMatch[1]?.trim() || undefined;
              const compactRes = await agent.compactContext('manual', { focus });
              if (!compactRes.compacted) {
                const reason = compactRes.error || 'Not enough conversation history to compact.';
                const text = reason.toLowerCase().includes('not enough')
                  ? `Compaction skipped: ${reason}`
                  : `Compaction failed: ${reason}`;
                this.sendNotification('session/update', {
                  sessionId,
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: { type: 'text', text },
                  },
                });
              }
              const compactWire = resolveWireProtocol(agent.getConfig(), this.env);
              const compactCachedIncluded = compactWire === 'openai';
              replyOk({
                stopReason: 'end_turn',
                usage: {
                  inputTokens: 0,
                  outputTokens: 0,
                  cachedReadTokens: 0,
                  cacheWriteTokens: 0,
                  reasoningTokens: 0,
                  cachedInputIncluded: compactCachedIncluded,
                  modelMs: 0,
                  totalTokens: 0,
                },
                _meta: {
                  kitsune: {
                    modelMs: 0,
                    reasoningTokens: 0,
                    cacheWriteTokens: 0,
                    cachedInputIncluded: compactCachedIncluded,
                    wire: compactWire,
                    inputTokens: 0,
                    outputTokens: 0,
                    cachedReadTokens: 0,
                  },
                },
              });
            } finally {
              unsub();
            }
            return;
          }

          const permissionHandler = async (
            req: PermissionRequest,
            signal?: AbortSignal,
          ): Promise<PermissionDecision> => {
            try {
              const res = await this.requestHost(
                'session/request_permission',
                {
                  sessionId,
                  toolCall: {
                    toolCallId: req.toolCallId ?? `perm_${Date.now()}`,
                    title: req.title ?? req.summary,
                    kind: mapAcpToolKind(req.category, req.toolName),
                    rawInput: req.args,
                    content: [{ type: 'text', text: req.reason }],
                  },
                  options: [
                    { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
                    { optionId: 'allow_always', name: 'Always allow', kind: 'allow_always' },
                    { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
                  ],
                },
                signal,
              );
              const outcome = res?.outcome;
              if (outcome?.outcome === 'selected') {
                if (outcome.optionId === 'allow_always') return 'allow_always';
                if (outcome.optionId === 'allow_once') return 'allow';
              }
              return 'deny';
            } catch {
              return 'deny';
            }
          };

          const activeEntry = { waiters: [] as Array<(settlement: SteerSettlement) => void> };
          this.activePrompts.set(sessionId, activeEntry);
          let settled: SteerSettlement = { stopReason: 'end_turn' };
          try {
            const emitOpeningChunk = (text: string) => {
              if (!text) return;
              this.sendNotification('session/update', {
                sessionId,
                update: {
                  sessionUpdate: 'user_message_chunk',
                  content: { type: 'text', text },
                },
              });
            };
            if (typeof promptInput === 'string') {
              emitOpeningChunk(promptInput);
            } else {
              for (const block of promptInput) {
                if (block.type === 'text') emitOpeningChunk(block.text);
              }
            }

            const wasConfigured = validateModelConfig(agent.getConfig()).ok;
            const res = await agent.runTurn(promptInput, { permissionHandler });
            const wire = res.wire;
            const cachedInputIncluded = wire === 'openai';
            const cacheWriteTokens = res.usage.cacheWriteTokens ?? 0;
            const reasoningTokens = res.usage.reasoningTokens ?? 0;
            const cachedReadTokens = res.usage.cacheReadTokens ?? 0;
            const acpUsage = {
              inputTokens: res.usage.inputTokens,
              outputTokens: res.usage.outputTokens,
              cachedReadTokens,
              cacheWriteTokens,
              reasoningTokens,
              cachedInputIncluded,
              modelMs: res.modelMs,
              totalTokens: res.usage.totalTokens,
            };
            const acpMeta = {
              kitsune: {
                modelMs: res.modelMs,
                reasoningTokens,
                cacheWriteTokens,
                cachedInputIncluded,
                wire,
                inputTokens: res.usage.inputTokens,
                outputTokens: res.usage.outputTokens,
                cachedReadTokens,
              },
            };

            if (res.stopReason === 'error' && wasConfigured) {
              const errMsg = res.error ?? 'Agent turn failed';
              settled = {
                stopReason: 'error',
                error: { message: errMsg, data: { usage: acpUsage } },
              };
              replyErr(-32000, errMsg, { usage: acpUsage });
              return;
            }

            const acpStopReason =
              res.stopReason === 'cancelled'
                ? 'cancelled'
                : res.stopReason === 'max_tokens'
                  ? 'max_tokens'
                  : 'end_turn';
            settled = {
              stopReason: acpStopReason,
              meta: acpMeta,
            };

            replyOk({
              stopReason: acpStopReason,
              usage: acpUsage,
              _meta: acpMeta,
            });
          } catch (turnErr) {
            const errMsg = turnErr instanceof Error ? turnErr.message : String(turnErr);
            const fallbackWire = resolveWireProtocol(agent.getConfig(), this.env);
            settled = {
              stopReason: 'error',
              error: {
                message: errMsg,
                data: {
                  usage: {
                    inputTokens: 0,
                    outputTokens: 0,
                    cachedReadTokens: 0,
                    cacheWriteTokens: 0,
                    reasoningTokens: 0,
                    cachedInputIncluded: fallbackWire === 'openai',
                    modelMs: 0,
                    totalTokens: 0,
                  },
                },
              },
            };
            throw turnErr;
          } finally {
            unsub();
            if (this.activePrompts.get(sessionId) === activeEntry) {
              this.activePrompts.delete(sessionId);
            }
            for (const wake of activeEntry.waiters) {
              wake(settled);
            }
          }
          return;
        }

        case 'ping': {
          replyOk({});
          return;
        }

        default: {
          if (id !== undefined && id !== null) {
            replyErr(-32601, `Method not found: ${method}`);
          }
        }
      }
    } catch (err) {
      replyErr(-32603, err instanceof Error ? err.message : String(err));
    }
  }

  private forwardEventToAcp(
    sessionId: string,
    agent: KitsuneAgent,
    ev: AgentEvent,
    turn?: TurnTelemetryState,
  ): void {
    switch (ev.type) {
      case 'thinking_delta':
        this.sendNotification('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: ev.text },
          },
        });
        break;

      case 'steer_taken':
        this.sendNotification('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'user_message_chunk',
            content: { type: 'text', text: ev.text },
          },
        });
        break;

      case 'text_delta':
        this.sendNotification('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: ev.text },
          },
        });
        break;

      case 'tool_call_start':
        this.sendNotification('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: ev.call.id,
            title: ev.title,
            kind: mapAcpToolKind(ev.category, ev.call.name),
            status: 'pending',
            rawInput: ev.call.arguments,
          },
        });
        break;

      case 'tool_call_update': {
        if (ev.status === 'pending' || ev.status === 'awaiting_approval') {
          return;
        }
        const acpStatus =
          ev.status === 'running'
            ? 'in_progress'
            : ev.status === 'completed'
              ? 'completed'
              : 'failed';
        const content = formatAcpToolContent(ev.result);
        this.sendNotification('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: ev.id,
            ...(ev.title ? { title: ev.title } : {}),
            status: acpStatus,
            ...(content ? { content } : {}),
            ...(ev.result ? { rawOutput: contentToPlainText(ev.result.content) } : {}),
          },
        });
        break;
      }

      case 'usage': {
        if (turn) {
          turn.inputTokens += ev.usage.inputTokens;
          turn.outputTokens += ev.usage.outputTokens;
          turn.cachedReadTokens += ev.usage.cacheReadTokens ?? 0;
          turn.cacheWriteTokens += ev.usage.cacheWriteTokens ?? 0;
          turn.reasoningTokens += ev.usage.reasoningTokens ?? 0;
          turn.modelMs += ev.stepModelMs;
          turn.wire = ev.wire;
          turn.cachedInputIncluded = ev.cachedInputIncluded;
        }
        const used = ev.contextTokens;
        const size = ev.contextWindow ?? agent.getConfig().contextWindow;
        this.sendNotification('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'usage_update',
            used,
            ...(size ? { size } : {}),
            kitsune: {
              inputTokens: turn ? turn.inputTokens : ev.usage.inputTokens,
              outputTokens: turn ? turn.outputTokens : ev.usage.outputTokens,
              cachedReadTokens: turn ? turn.cachedReadTokens : (ev.usage.cacheReadTokens ?? 0),
              cacheWriteTokens: turn ? turn.cacheWriteTokens : (ev.usage.cacheWriteTokens ?? 0),
              reasoningTokens: turn ? turn.reasoningTokens : (ev.usage.reasoningTokens ?? 0),
              cachedInputIncluded: ev.cachedInputIncluded,
              modelMs: turn ? turn.modelMs : ev.modelMs,
              stepOutputTokens: ev.stepOutputTokens,
              stepModelMs: ev.stepModelMs,
              wire: ev.wire,
            },
          },
        });
        break;
      }

      case 'compaction_start': {
        this.sendNotification('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'kitsune_compaction',
            phase: 'start',
            trigger: ev.trigger,
            atTokens: ev.beforeTokens,
          },
        });
        break;
      }

      case 'compaction_end': {
        this.sendNotification('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'kitsune_compaction',
            phase: 'done',
            trigger: ev.trigger,
            atTokens: ev.beforeTokens,
            afterTokens: ev.afterTokens,
            durationMs: ev.durationMs,
            summary: ev.summary,
          },
        });
        break;
      }

      case 'compaction_failed': {
        this.sendNotification('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'kitsune_compaction',
            phase: 'failed',
            trigger: ev.trigger,
            error: ev.error,
          },
        });
        break;
      }

      default:
        break;
    }
  }

  private handleIncomingLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: JsonRpcIncoming;
    try {
      msg = JSON.parse(trimmed) as JsonRpcIncoming;
    } catch {
      process.stderr.write(`[kitsune-acp] ignored malformed JSON line\n`);
      return;
    }

    // Response from host to an agent-initiated request (e.g. session/request_permission)
    if (!msg.method && msg.id !== undefined && msg.id !== null) {
      const pending = this.pendingHostRequests.get(Number(msg.id));
      if (!pending) return;
      this.pendingHostRequests.delete(Number(msg.id));
      if (msg.error) {
        pending.reject(new Error(msg.error.message ?? 'Host RPC error'));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // Request or notification from host — run asynchronously so cancel & permission responses are never blocked
    void this.handleRequest(msg);
  }

  start(): Promise<void> {
    return new Promise((resolve) => {
      const rl = readline.createInterface({
        input: this.input,
        crlfDelay: Infinity,
      });
      this.rl = rl;

      rl.on('line', (line) => {
        this.handleIncomingLine(line);
      });

      rl.on('close', () => {
        void this.close().then(resolve);
      });
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      this.rl?.close();
    } catch {
      // ignore
    }
    for (const [id, pending] of this.pendingHostRequests.entries()) {
      pending.reject(new Error('ACP server closed'));
      this.pendingHostRequests.delete(id);
    }
    await Promise.all([...this.sessions.values()].map((s) => s.close()));
    this.sessions.clear();
  }
}
