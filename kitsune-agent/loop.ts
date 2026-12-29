import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_AUTO_COMPACT_PERCENT,
  DEFAULT_FALLBACK_CONTEXT_WINDOW,
  DEFAULT_MAX_STEPS,
  KITSUNE_AGENT_DISPLAY_NAME,
  KITSUNE_AGENT_VERSION,
  normalizeAutoCompactPercent,
  normalizeMaxSteps,
  normalizeReasoningEffort,
  parseModelSpec,
  resolveModelConfig,
  resolveWireProtocol,
  validateModelConfig,
} from './config';
import { callLlmStream, isContextLengthError, LlmConfigError } from './llm';
import { McpManager, resolveBundledComputerUseConfig } from './mcp';
import { normalizePermissionMode, PermissionManager } from './permissions';
import {
  buildDeterministicCompactionSummary,
  estimateMessagesTokens,
  SessionStore,
} from './session';
import {
  discoverInstructionsAndSkills,
  executeLoadSkill,
  formatInstructionsAndSkillsPrompt,
  LOAD_SKILL_TOOL_DEFINITION,
  type DiscoveredContext,
} from './skills';
import { BUILTIN_TOOL_DEFINITIONS, executeBuiltinTool, extractToolPaths } from './tools';
import type {
  AgentEvent,
  AgentEventListener,
  ContentBlock,
  McpServerConfig,
  Message,
  ModelConfig,
  PermissionMode,
  PermissionPromptHandler,
  ResolvedWireProtocol,
  StopReason,
  TokenUsage,
  ToolCall,
  ToolCategory,
  ToolDefinition,
  ToolResult,
} from './types';
import { addUsage, contentToPlainText, createEmptyUsage } from './types';

export interface AgentLoopOptions {
  cwd: string;
  config?: ModelConfig;
  permissionMode?: PermissionMode;
  session?: SessionStore;
  sessionsDir?: string;
  persistSession?: boolean;
  mcpServers?: McpServerConfig[];
  autoAttachComputerUse?: boolean;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  extraSkillDirs?: string[];
  maxSteps?: number;
}

export interface RunTurnResult {
  text: string;
  thinking: string;
  stopReason: StopReason;
  usage: TokenUsage;
  modelMs: number;
  wire: ResolvedWireProtocol;
  error?: string;
}

export interface CompactContextResult {
  compacted: boolean;
  beforeCount: number;
  afterCount: number;
  beforeTokens: number;
  afterTokens: number;
  durationMs: number;
  summary: string;
  error?: string;
}

function formatMessagesForSummaryPrompt(messages: Message[], maxChars = 48_000): string {
  const lines: string[] = [];
  let total = 0;
  for (const m of messages) {
    if (m.role === 'system') continue;
    const raw = contentToPlainText(m.content).trim();
    const snippet = raw.length > 2400 ? `${raw.slice(0, 2400)}\n...[truncated]` : raw;
    let entry: string;
    if (m.role === 'user') {
      entry = `USER:\n${snippet}`;
    } else if (m.role === 'assistant') {
      const tools =
        m.toolCalls && m.toolCalls.length > 0
          ? `\n[Tool calls: ${m.toolCalls.map((t) => t.name).join(', ')}]`
          : '';
      entry = `ASSISTANT:${tools}\n${snippet}`;
    } else {
      entry = `TOOL (${m.toolName ?? 'tool'}${m.isError ? ', error' : ''}):\n${snippet}`;
    }
    if (total + entry.length > maxChars) {
      const remaining = Math.max(0, maxChars - total);
      if (remaining > 200) {
        lines.push(`${entry.slice(0, remaining)}\n...[transcript truncated]`);
      }
      break;
    }
    lines.push(entry);
    total += entry.length;
  }
  return lines.join('\n\n---\n\n');
}

function formatToolTitle(call: ToolCall, serverName?: string): string {
  const args = call.arguments ?? {};
  switch (call.name) {
    case 'read_file':
      return `Read ${String(args.path ?? '')}`;
    case 'write_file':
      return `Write ${String(args.path ?? '')}`;
    case 'edit_file':
      return `Edit ${String(args.path ?? '')}`;
    case 'list_dir':
      return `List ${String(args.path ?? '.')}`;
    case 'glob':
      return `Glob ${String(args.pattern ?? '')}`;
    case 'search':
      return `Search "${String(args.pattern ?? '')}"`;
    case 'shell': {
      const cmd = String(args.command ?? '').trim();
      return `Shell: ${cmd.length > 72 ? `${cmd.slice(0, 72)}...` : cmd}`;
    }
    case 'web_fetch':
      return `Fetch ${String(args.url ?? '')}`;
    case 'load_skill': {
      const sName = String(args.name ?? '');
      const sFile = typeof args.file === 'string' && args.file.trim() ? args.file.trim() : '';
      return sFile ? `Load skill ${sName}/${sFile}` : `Load skill ${sName}`;
    }
    default:
      return serverName ? `${serverName}: ${call.name}` : call.name;
  }
}

export class KitsuneAgent {
  private config: ModelConfig;
  private workspaceRoot: string;
  private currentCwd: string;
  readonly permissions: PermissionManager;
  private session: SessionStore;
  readonly mcp: McpManager;
  private discovered: DiscoveredContext;
  private cumulativeUsage: TokenUsage = createEmptyUsage();
  private lastContextTokens = 0;
  private lastMeasuredEstimated = 0;
  private readonly listeners = new Set<AgentEventListener>();
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchImpl?: typeof fetch;
  private readonly maxSteps: number;
  private readonly extraSkillDirs?: string[];
  private activeAbort: AbortController | null = null;
  private running = false;
  private pendingSteers: Array<string | ContentBlock[]> = [];
  private mcpInitialized = false;
  private readonly autoAttachComputerUse: boolean;

  constructor(opts: AgentLoopOptions) {
    this.env = opts.env ?? process.env;
    this.fetchImpl = opts.fetchImpl;
    this.maxSteps =
      opts.maxSteps !== undefined
        ? (normalizeMaxSteps(opts.maxSteps) ?? DEFAULT_MAX_STEPS)
        : (normalizeMaxSteps(this.env.KITSUNE_MAX_STEPS) ?? DEFAULT_MAX_STEPS);
    this.extraSkillDirs = opts.extraSkillDirs;
    this.workspaceRoot = path.resolve(opts.cwd);
    this.currentCwd = this.workspaceRoot;
    this.config = opts.config ? { ...opts.config } : resolveModelConfig({ env: this.env });
    const initialPermMode =
      opts.permissionMode ??
      normalizePermissionMode(this.env.KITSUNE_PERMISSION_MODE, 'workspace');
    this.permissions = new PermissionManager({
      mode: initialPermMode,
      workspaceRoot: this.workspaceRoot,
    });
    this.session =
      opts.session ??
      new SessionStore({
        cwd: this.workspaceRoot,
        sessionsDir: opts.sessionsDir,
        model: this.config.model || undefined,
        permissionMode: this.permissions.getMode(),
        persist: opts.persistSession ?? true,
      });
    const initialMeta = this.session.getMeta();
    this.lastContextTokens = initialMeta.lastContextTokens ?? 0;
    this.lastMeasuredEstimated = initialMeta.lastEstimatedTokens ?? 0;
    this.mcp = new McpManager(this.env, this.fetchImpl);
    this.autoAttachComputerUse = opts.autoAttachComputerUse ?? true;

    if (opts.mcpServers && opts.mcpServers.length > 0) {
      this.mcp.addServers(opts.mcpServers);
    }

    this.discovered = discoverInstructionsAndSkills({
      workspaceRoot: this.workspaceRoot,
      env: this.env,
      extraSkillDirs: this.extraSkillDirs,
    });
  }

  onEvent(listener: AgentEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: AgentEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Isolate listener failures
      }
    }
  }

  getConfig(): ModelConfig {
    return { ...this.config };
  }

  updateConfig(patch: Partial<ModelConfig>): void {
    if (patch.model !== undefined) {
      const parsed = parseModelSpec(patch.model);
      this.config.model = parsed.model;
      if (parsed.wire && !patch.wire) {
        this.config.wire = parsed.wire;
      }
    }
    if (patch.baseUrl !== undefined) this.config.baseUrl = patch.baseUrl.replace(/\/+$/, '');
    if (patch.apiKey !== undefined) this.config.apiKey = patch.apiKey;
    if (patch.wire !== undefined) this.config.wire = patch.wire;
    if (patch.maxTokens !== undefined) this.config.maxTokens = patch.maxTokens;
    if (patch.contextWindow !== undefined) this.config.contextWindow = patch.contextWindow;
    if (patch.temperature !== undefined) this.config.temperature = patch.temperature;
    if ('reasoningEffort' in patch) {
      this.config.reasoningEffort = normalizeReasoningEffort(patch.reasoningEffort);
    }
    if ('autoCompactPercent' in patch) {
      const norm = normalizeAutoCompactPercent(patch.autoCompactPercent);
      this.config.autoCompactPercent = norm !== undefined ? norm : DEFAULT_AUTO_COMPACT_PERCENT;
    }
    if (patch.headers !== undefined) this.config.headers = { ...patch.headers };
    if (this.config.model) {
      this.session.updateMeta({ model: this.config.model });
    }
  }

  getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  getCwd(): string {
    return this.currentCwd;
  }

  getSession(): SessionStore {
    return this.session;
  }

  replaceSession(nextSession: SessionStore): void {
    this.session = nextSession;
    this.cumulativeUsage = createEmptyUsage();
    const meta = nextSession.getMeta();
    this.lastContextTokens = meta.lastContextTokens ?? 0;
    this.lastMeasuredEstimated = meta.lastEstimatedTokens ?? 0;
  }

  clearSession(): void {
    this.session.clearMessages();
    this.lastContextTokens = 0;
    this.lastMeasuredEstimated = 0;
    this.cumulativeUsage = createEmptyUsage();
    this.pendingSteers = [];
  }

  getCurrentContextTokens(systemMessage?: Message): number {
    const sys = systemMessage ?? { role: 'system', content: this.buildSystemPrompt() };
    const estimated = estimateMessagesTokens([sys, ...this.session.getMessages()]);
    if (this.lastContextTokens > 0) {
      if (estimated >= this.lastMeasuredEstimated) {
        return this.lastContextTokens + (estimated - this.lastMeasuredEstimated);
      }
      return estimated;
    }
    return estimated;
  }

  getAutoCompactThreshold(): { window: number; percent: number; thresholdTokens: number } | null {
    const percent = this.config.autoCompactPercent ?? DEFAULT_AUTO_COMPACT_PERCENT;
    if (!Number.isFinite(percent) || percent <= 0) return null;
    const window =
      typeof this.config.contextWindow === 'number' && this.config.contextWindow > 0
        ? this.config.contextWindow
        : DEFAULT_FALLBACK_CONTEXT_WINDOW;
    return {
      window,
      percent,
      thresholdTokens: Math.max(1000, Math.floor((window * percent) / 100)),
    };
  }

  async compactContext(
    trigger: 'auto' | 'manual',
    opts?: {
      focus?: string;
      keepRecent?: number;
      aggressive?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<CompactContextResult> {
    const sysMsg: Message = { role: 'system', content: this.buildSystemPrompt() };
    const beforeTokens = this.getCurrentContextTokens(sysMsg);
    const startedAt = Date.now();

    this.emit({
      type: 'compaction_start',
      trigger,
      beforeTokens,
      contextWindow: this.config.contextWindow,
    });

    const summarizer = async (olderMessages: Message[]): Promise<string> => {
      if (!validateModelConfig(this.config).ok) {
        return buildDeterministicCompactionSummary(olderMessages);
      }
      const transcript = formatMessagesForSummaryPrompt(olderMessages);
      const focusLine = opts?.focus?.trim()
        ? `\nAdditional user focus instructions: ${opts.focus.trim()}`
        : '';
      const summaryConfig: ModelConfig = {
        ...this.config,
        reasoningEffort: undefined,
        maxTokens: Math.min(this.config.maxTokens ?? 4096, 2048),
        temperature: 0.2,
      };
      const res = await callLlmStream({
        config: summaryConfig,
        messages: [
          {
            role: 'system',
            content:
              'You compact earlier AI coding-agent conversation turns into a concise, accurate handoff summary so work can continue seamlessly. Preserve user goals, key file paths, edits made, command/tool findings, constraints, and remaining next steps. Be compact and factual.',
          },
          {
            role: 'user',
            content: `Summarize the earlier conversation turns below for continuation:${focusLine}\n\n${transcript}`,
          },
        ],
        signal: opts?.signal,
        fetchImpl: this.fetchImpl,
        env: this.env,
      });
      const text = res.text.trim();
      if (!text) return buildDeterministicCompactionSummary(olderMessages);
      return `[Compacted conversation summary — earlier turns condensed to save context]:\n${text}`;
    };

    try {
      const compactRes = await this.session.compact({
        keepRecent: opts?.keepRecent ?? (trigger === 'manual' ? 2 : 6),
        aggressive: opts?.aggressive ?? true,
        summarizer,
      });

      const durationMs = Date.now() - startedAt;
      if (!compactRes.compacted) {
        const errorMsg = 'Not enough conversation history to compact.';
        if (trigger === 'manual') {
          this.emit({
            type: 'compaction_failed',
            trigger,
            error: errorMsg,
          });
        }
        return {
          compacted: false,
          beforeCount: compactRes.beforeCount,
          afterCount: compactRes.afterCount,
          beforeTokens,
          afterTokens: beforeTokens,
          durationMs,
          summary: '',
          error: errorMsg,
        };
      }

      const afterTokens = estimateMessagesTokens([sysMsg, ...this.session.getMessages()]);
      this.lastContextTokens = afterTokens;
      this.lastMeasuredEstimated = afterTokens;
      this.session.updateMeta({
        lastContextTokens: afterTokens,
        lastEstimatedTokens: afterTokens,
      });

      this.emit({
        type: 'compaction_end',
        trigger,
        beforeCount: compactRes.beforeCount,
        afterCount: compactRes.afterCount,
        beforeTokens,
        afterTokens,
        durationMs,
        summary: compactRes.summary,
      });
      const resolvedWire = resolveWireProtocol(this.config, this.env);
      this.emit({
        type: 'usage',
        usage: createEmptyUsage(),
        cumulative: this.getUsage(),
        contextTokens: afterTokens,
        contextWindow: this.config.contextWindow,
        modelMs: 0,
        stepModelMs: 0,
        stepOutputTokens: 0,
        wire: resolvedWire,
        cachedInputIncluded: resolvedWire === 'openai',
      });

      return {
        compacted: true,
        beforeCount: compactRes.beforeCount,
        afterCount: compactRes.afterCount,
        beforeTokens,
        afterTokens,
        durationMs,
        summary: compactRes.summary,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emit({
        type: 'compaction_failed',
        trigger,
        error: message,
      });
      return {
        compacted: false,
        beforeCount: this.session.getMessages().length,
        afterCount: this.session.getMessages().length,
        beforeTokens,
        afterTokens: beforeTokens,
        durationMs: Date.now() - startedAt,
        summary: '',
        error: message,
      };
    }
  }

  getDiscoveredContext(): DiscoveredContext {
    return this.discovered;
  }

  refreshContext(): void {
    this.discovered = discoverInstructionsAndSkills({
      workspaceRoot: this.workspaceRoot,
      env: this.env,
      extraSkillDirs: this.extraSkillDirs,
    });
  }

  getUsage(): TokenUsage {
    return { ...this.cumulativeUsage };
  }

  setPermissionMode(mode: PermissionMode): void {
    this.permissions.setMode(mode);
    this.session.updateMeta({ permissionMode: mode });
  }

  async initMcp(extraServers?: McpServerConfig[]): Promise<{
    connected: string[];
    failed: Array<{ name: string; error: string }>;
  }> {
    if (extraServers && extraServers.length > 0) {
      this.mcp.addServers(extraServers);
    }
    // Connect explicit/ACP MCP servers first (e.g. Kitsune's `jay` HTTP MCP server).
    const firstPass = await this.mcp.connectAll();
    const connected = [...firstPass.connected];
    const failed = [...firstPass.failed];

    // If Computer Use (`computer_repl`) is not already exposed by an attached MCP server,
    // auto-attach Kitsune's bundled stdio `@jay/computer-use` server.
    if (!this.mcpInitialized && this.autoAttachComputerUse && !this.mcp.hasComputerUseTool()) {
      const cuConfig = resolveBundledComputerUseConfig({ env: this.env });
      if (cuConfig) {
        this.mcp.addServers([cuConfig]);
        const cuPass = await this.mcp.connectAll();
        for (const c of cuPass.connected) {
          if (!connected.includes(c)) connected.push(c);
        }
        for (const f of cuPass.failed) {
          if (!failed.some((x) => x.name === f.name)) failed.push(f);
        }
      }
    }
    this.mcpInitialized = true;

    for (const f of failed) {
      this.emit({ type: 'info', message: `MCP server "${f.name}" unavailable: ${f.error}` });
    }
    return { connected, failed };
  }

  getTools(): ToolDefinition[] {
    const tools: ToolDefinition[] = [...BUILTIN_TOOL_DEFINITIONS];
    if (this.discovered.skills.length > 0) {
      tools.push(LOAD_SKILL_TOOL_DEFINITION);
    }
    tools.push(...this.mcp.listTools());
    return tools;
  }

  buildSystemPrompt(): string {
    const mcpStatus = this.mcp.getStatus().filter((s) => s.connected);
    const hasCu = mcpStatus.some((s) => s.isComputerUse);

    // Keep the top prefix static across `cd` changes to maximize KV prefix cache hits (pi/DS1214 style).
    const lines: string[] = [
      `You are ${KITSUNE_AGENT_DISPLAY_NAME} (v${KITSUNE_AGENT_VERSION}), a minimalist local-first AI coding and computer-use agent.`,
      '',
      'Environment:',
      `- OS: ${process.platform} (${os.release()})`,
      `- Workspace root: ${this.workspaceRoot}`,
      `- Permission mode: ${this.permissions.getMode()}`,
      mcpStatus.length > 0
        ? `- Connected MCP servers: ${mcpStatus.map((s) => `${s.name} (${s.toolCount} tools)`).join(', ')}`
        : '- Connected MCP servers: none',
      '',
      'Guidelines:',
      '- Inspect files with `read_file`, `glob`, or `search` before editing them; prefer built-in `search`, `glob`, and `list_dir` over shell wrappers.',
      '- Batch independent read/search/glob tool calls in parallel in a single turn instead of calling them one by one.',
      '- Batch independent reads/searches and combine multi-step command/script work into one pass instead of many fragmented one-off scripts; never read compiled bundles/chunks to confirm routine syntax.',
      '- Prefer targeted `edit_file` changes over rewriting whole files.',
      '- Match thinking depth to task size: keep reasoning brief for small or clear edits and act immediately without circular deliberation.',
      '- Minimal necessary reading: read only directly needed files; stop searching after 1 miss if a file or doc does not exist; do not grep the entire repo for routine syntax or read hundreds of lines of helper source when `--help` suffices.',
      '- Act once confirmed & single-pass verification: once the target or root cause is clear, make the edit immediately, run the standard verification/test pass ONCE, and deliver if clean. Never re-verify the same conclusion from multiple angles, repeat identical diffs, or re-read unchanged files unless evidence conflicts or a check fails.',
      '- Ask directly on genuine ambiguity (permissions, target environment, or choice between approaches) in 1-2 direct sentences instead of digging through historical logs to guess.',
      '- Keep replies concise, direct, and grounded in observed tool output; never fabricate tool outputs or file contents.',
      '- Reply in the language the user writes in (match the user\'s language); keep explanations plain and concrete.',
    ];

    if (hasCu) {
      lines.push(
        '- Computer Use MCP tools are attached for browser and desktop GUI automation; inspect returned screenshots carefully before acting.',
      );
    }

    const discoveredPrompt = formatInstructionsAndSkillsPrompt(this.discovered);
    if (discoveredPrompt) {
      lines.push('', discoveredPrompt);
    }

    if (path.resolve(this.currentCwd) !== path.resolve(this.workspaceRoot)) {
      lines.push('', `Current working directory: ${this.currentCwd}`);
    }

    return lines.join('\n');
  }

  isRunning(): boolean {
    return this.running;
  }

  enqueueSteer(input: string | ContentBlock[]): boolean {
    if (!this.running) return false;
    this.pendingSteers.push(input);
    return true;
  }

  private drainSteers(): boolean {
    if (this.pendingSteers.length === 0) return false;
    const queued = this.pendingSteers.splice(0, this.pendingSteers.length);
    for (const steerInput of queued) {
      this.session.appendMessage({
        role: 'user',
        content: steerInput,
        timestamp: Date.now(),
      });
      this.emit({ type: 'steer_taken', text: contentToPlainText(steerInput) });
    }
    return true;
  }

  cancel(): void {
    if (this.activeAbort && !this.activeAbort.signal.aborted) {
      this.activeAbort.abort();
    }
  }

  async close(): Promise<void> {
    this.cancel();
    await this.mcp.closeAll();
  }

  private lookupToolMeta(name: string): {
    category: ToolCategory;
    source: 'builtin' | 'mcp' | 'skill';
    serverName?: string;
  } {
    if (name === 'load_skill') {
      return { category: 'skill', source: 'skill' };
    }
    const builtin = BUILTIN_TOOL_DEFINITIONS.find((t) => t.name === name);
    if (builtin) {
      return { category: builtin.category, source: 'builtin' };
    }
    const mcpInfo = this.mcp.getToolInfo(name);
    if (mcpInfo) {
      return {
        category: mcpInfo.definition.category,
        source: 'mcp',
        serverName: mcpInfo.serverName,
      };
    }
    return { category: 'mcp', source: 'mcp' };
  }

  private async executeSingleTool(
    call: ToolCall,
    meta: { category: ToolCategory; source: 'builtin' | 'mcp' | 'skill'; serverName?: string },
    signal: AbortSignal,
  ): Promise<ToolResult> {
    if (meta.source === 'skill') {
      const skillFile =
        typeof call.arguments?.file === 'string' && call.arguments.file.trim()
          ? call.arguments.file.trim()
          : undefined;
      return executeLoadSkill(String(call.arguments?.name ?? ''), this.discovered.skills, skillFile);
    }
    if (meta.source === 'builtin') {
      return executeBuiltinTool(call.name, call.arguments ?? {}, {
        cwd: this.currentCwd,
        workspaceRoot: this.workspaceRoot,
        setCwd: (nextCwd) => {
          this.currentCwd = nextCwd;
        },
        env: this.env,
        signal,
        fetchImpl: this.fetchImpl,
      });
    }
    return this.mcp.callTool(call.name, call.arguments ?? {}, signal);
  }

  async runTurn(
    userInput: string | ContentBlock[],
    opts?: {
      permissionHandler?: PermissionPromptHandler;
      signal?: AbortSignal;
    },
  ): Promise<RunTurnResult> {
    // Validate model configuration before touching history so user sees actionable guidance
    const validation = validateModelConfig(this.config);
    const initialWire = resolveWireProtocol(this.config, this.env);
    if (!validation.ok) {
      const msg = validation.message ?? 'Model configuration is missing.';
      this.emit({ type: 'turn_start', turn: 1 });
      this.emit({ type: 'text_delta', text: msg });
      this.emit({ type: 'turn_end', turn: 1, stopReason: 'error', error: msg });
      return {
        text: msg,
        thinking: '',
        stopReason: 'error',
        usage: createEmptyUsage(),
        modelMs: 0,
        wire: initialWire,
        error: msg,
      };
    }

    const abortController = new AbortController();
    this.activeAbort = abortController;
    this.running = true;
    this.pendingSteers = [];
    const onExternalAbort = () => abortController.abort();
    opts?.signal?.addEventListener('abort', onExternalAbort, { once: true });

    this.session.appendMessage({
      role: 'user',
      content: userInput,
      timestamp: Date.now(),
    });

    let turnUsage = createEmptyUsage();
    let turnModelMs = 0;
    let lastWire: ResolvedWireProtocol = initialWire;
    let finalText = '';
    let finalThinking = '';
    let finalStopReason: StopReason = 'end_turn';
    let finalError: string | undefined;
    let lastToolBatchSig = '';
    let repeatToolBatchCount = 0;

    try {
      for (let step = 1; this.maxSteps === 0 || step <= this.maxSteps; step++) {
        if (abortController.signal.aborted) {
          finalStopReason = 'cancelled';
          this.emit({ type: 'turn_end', turn: step, stopReason: 'cancelled' });
          break;
        }

        this.emit({ type: 'turn_start', turn: step });

        const systemMessage: Message = {
          role: 'system',
          content: this.buildSystemPrompt(),
        };
        const tools = this.getTools();

        // Proactive auto-compaction when context reaches configured threshold (default 85%)
        let compactedThisStep = false;
        const threshold = this.getAutoCompactThreshold();
        if (
          threshold &&
          this.session.getMessages().length >= 3 &&
          this.getCurrentContextTokens(systemMessage) >= threshold.thresholdTokens
        ) {
          const autoRes = await this.compactContext('auto', {
            keepRecent: 6,
            aggressive: true,
            signal: abortController.signal,
          });
          compactedThisStep = autoRes.compacted;
        }

        const runLlmStep = () => {
          const llmMessages: Message[] = [systemMessage, ...this.session.getMessages()];
          return {
            llmMessages,
            promise: callLlmStream({
              config: this.config,
              messages: llmMessages,
              tools,
              signal: abortController.signal,
              fetchImpl: this.fetchImpl,
              env: this.env,
              callbacks: {
                onThinkingDelta: (delta) => this.emit({ type: 'thinking_delta', text: delta }),
                onTextDelta: (delta) => this.emit({ type: 'text_delta', text: delta }),
              },
            }),
          };
        };

        const llmStartedAt = Date.now();
        let attempt = runLlmStep();
        let llmRes;
        let stepModelMs = 0;
        try {
          llmRes = await attempt.promise;
          stepModelMs = Math.max(0, Date.now() - llmStartedAt);
        } catch (err) {
          const firstAttemptMs = Math.max(0, Date.now() - llmStartedAt);
          // Reactive recovery: if provider still rejects due to context length, compact and retry once
          if (
            !compactedThisStep &&
            !abortController.signal.aborted &&
            isContextLengthError(err) &&
            this.session.getMessages().length >= 2
          ) {
            const emergencyRes = await this.compactContext('auto', {
              keepRecent: 4,
              aggressive: true,
              signal: abortController.signal,
            });
            if (emergencyRes.compacted) {
              compactedThisStep = true;
              const retryStartedAt = Date.now();
              attempt = runLlmStep();
              llmRes = await attempt.promise;
              stepModelMs = firstAttemptMs + Math.max(0, Date.now() - retryStartedAt);
            } else {
              throw err;
            }
          } else {
            throw err;
          }
        }

        const estimatedBefore = estimateMessagesTokens([
          systemMessage,
          ...this.session.getMessages(),
        ]);
        const assistantMsg: Message = {
          role: 'assistant',
          content: llmRes.text,
          thinking: llmRes.thinking || undefined,
          thinkingSignature: llmRes.thinkingSignature,
          toolCalls: llmRes.toolCalls.length > 0 ? llmRes.toolCalls : undefined,
          timestamp: Date.now(),
        };
        this.session.appendMessage(assistantMsg);

        turnUsage = addUsage(turnUsage, llmRes.usage);
        turnModelMs += stepModelMs;
        this.cumulativeUsage = addUsage(this.cumulativeUsage, llmRes.usage);

        const resolvedWire = resolveWireProtocol(this.config, this.env);
        lastWire = resolvedWire;
        const cachedInputIncluded = resolvedWire === 'openai';
        // Prompt-only context occupancy (matches Claude): exclude outputTokens
        const measuredContext =
          resolvedWire === 'anthropic'
            ? llmRes.usage.inputTokens +
              (llmRes.usage.cacheReadTokens ?? 0) +
              (llmRes.usage.cacheWriteTokens ?? 0)
            : llmRes.usage.inputTokens;
        const stepContextTokens = measuredContext > 0 ? measuredContext : estimatedBefore;
        this.lastContextTokens = stepContextTokens;
        this.lastMeasuredEstimated = estimatedBefore;
        this.session.updateMeta({
          lastContextTokens: stepContextTokens,
          lastEstimatedTokens: estimatedBefore,
        });

        this.emit({
          type: 'usage',
          usage: llmRes.usage,
          cumulative: this.getUsage(),
          contextTokens: stepContextTokens,
          contextWindow: this.config.contextWindow,
          modelMs: turnModelMs,
          stepModelMs,
          stepOutputTokens: llmRes.usage.outputTokens,
          wire: resolvedWire,
          cachedInputIncluded,
        });

        finalText = llmRes.text;
        finalThinking = llmRes.thinking;

        if (llmRes.toolCalls.length === 0) {
          // pi-style follow-up/steer drain: if a user steer arrived during the final LLM call,
          // inject it and continue the loop immediately instead of going idle.
          if ((this.maxSteps === 0 || step < this.maxSteps) && this.drainSteers()) {
            lastToolBatchSig = '';
            repeatToolBatchCount = 0;
            continue;
          }
          finalStopReason = llmRes.stopReason;
          this.emit({ type: 'turn_end', turn: step, stopReason: llmRes.stopReason });
          break;
        }

        // Duplicate-call loop guard (warns at 3+, hard-stops at 5 consecutive identical batches)
        const batchSig = llmRes.toolCalls
          .map((call) => {
            const parseErr = (call as ToolCall & { parseError?: string }).parseError;
            return parseErr
              ? `${call.name}:__parse_error__:${parseErr}`
              : `${call.name}:${JSON.stringify(call.arguments ?? {})}`;
          })
          .join('|');
        if (batchSig && batchSig === lastToolBatchSig) {
          repeatToolBatchCount += 1;
        } else {
          lastToolBatchSig = batchSig;
          repeatToolBatchCount = 1;
        }

        if (repeatToolBatchCount >= 5) {
          const guardStopMsg =
            '[Loop guard: identical tool call repeated 5 times consecutively. Stopped tool loop to prevent an infinite loop.]';
          for (const call of llmRes.toolCalls) {
            const meta = this.lookupToolMeta(call.name);
            const title = formatToolTitle(call, meta.serverName);
            const guardResult: ToolResult = {
              content: [{ type: 'text', text: guardStopMsg }],
              isError: true,
            };
            this.emit({
              type: 'tool_call_start',
              call,
              category: meta.category,
              title,
              serverName: meta.serverName,
            });
            this.emit({
              type: 'tool_call_update',
              id: call.id,
              name: call.name,
              status: 'failed',
              title,
              result: guardResult,
            });
            this.session.appendMessage({
              role: 'tool',
              toolCallId: call.id,
              toolName: call.name,
              content: guardResult.content,
              isError: true,
              timestamp: Date.now(),
            });
          }
          const delta = finalText ? `\n\n${guardStopMsg}` : guardStopMsg;
          finalStopReason = 'max_tokens';
          finalError = guardStopMsg;
          finalText = finalText ? `${finalText}\n\n${guardStopMsg}` : guardStopMsg;
          this.emit({ type: 'info', message: guardStopMsg });
          this.emit({ type: 'text_delta', text: delta });
          this.emit({
            type: 'turn_end',
            turn: step,
            stopReason: 'max_tokens',
            error: guardStopMsg,
          });
          break;
        }

        // Phase 1: Announce tool calls & perform permission checks sequentially (avoids overlapping prompts)
        interface PlannedToolCall {
          index: number;
          call: ToolCall;
          meta: { category: ToolCategory; source: 'builtin' | 'mcp' | 'skill'; serverName?: string };
          title: string;
          allowed: boolean;
          denyReason?: string;
          parseError?: string;
          cancelled?: boolean;
        }
        const planned: PlannedToolCall[] = [];
        const results = new Map<number, ToolResult>();
        let lastStartedIdx = -1;
        let toolResultsPersisted = false;

        const persistToolResults = (fallbackText: string, guardNotice = '') => {
          if (toolResultsPersisted) return;
          toolResultsPersisted = true;
          for (let i = 0; i < llmRes.toolCalls.length; i++) {
            const call = llmRes.toolCalls[i];
            const res = results.get(i) ?? {
              content: [{ type: 'text', text: fallbackText }],
              isError: true,
            };
            const contentWithGuard =
              guardNotice && i === llmRes.toolCalls.length - 1
                ? [...res.content, { type: 'text' as const, text: guardNotice }]
                : res.content;
            this.session.appendMessage({
              role: 'tool',
              toolCallId: call.id,
              toolName: call.name,
              content: contentWithGuard,
              isError: res.isError,
              timestamp: Date.now(),
            });
          }
        };

        try {
          for (let i = 0; i < llmRes.toolCalls.length; i++) {
            const call = llmRes.toolCalls[i];
            const meta = this.lookupToolMeta(call.name);
            const title = formatToolTitle(call, meta.serverName);
            lastStartedIdx = i;
            this.emit({
              type: 'tool_call_start',
              call,
              category: meta.category,
              title,
              serverName: meta.serverName,
            });
            this.emit({
              type: 'tool_call_update',
              id: call.id,
              name: call.name,
              status: 'pending',
              title,
            });

            const parseError = (call as ToolCall & { parseError?: string }).parseError;
            if (parseError) {
              planned.push({
                index: i,
                call,
                meta,
                title,
                allowed: false,
                parseError,
              });
              continue;
            }

            if (abortController.signal.aborted) {
              planned.push({
                index: i,
                call,
                meta,
                title,
                allowed: false,
                cancelled: true,
              });
              continue;
            }

            const paths = extractToolPaths(call.name, call.arguments ?? {}, this.currentCwd);
            const evaluation = this.permissions.evaluate({
              toolName: call.name,
              category: meta.category,
              args: call.arguments ?? {},
              cwd: this.currentCwd,
              paths,
              serverName: meta.serverName,
            });

            if (evaluation.action === 'allow') {
              planned.push({ index: i, call, meta, title, allowed: true });
              continue;
            }

            if (evaluation.action === 'deny') {
              planned.push({
                index: i,
                call,
                meta,
                title,
                allowed: false,
                denyReason: evaluation.reason ?? `Blocked in "${this.permissions.getMode()}" mode`,
              });
              continue;
            }

            const req = {
              ...evaluation.request!,
              toolCallId: call.id,
              title,
            };
            this.emit({ type: 'permission_request', request: req });
            this.emit({
              type: 'tool_call_update',
              id: call.id,
              name: call.name,
              status: 'awaiting_approval',
              title,
            });

            const check = await this.permissions.checkOrPrompt(
              {
                toolName: call.name,
                category: meta.category,
                args: call.arguments ?? {},
                cwd: this.currentCwd,
                paths,
                serverName: meta.serverName,
              },
              opts?.permissionHandler
                ? (innerReq, sig) =>
                    opts.permissionHandler!({ ...innerReq, toolCallId: call.id, title }, sig)
                : undefined,
              abortController.signal,
            );

            if (check.allowed) {
              planned.push({ index: i, call, meta, title, allowed: true });
            } else {
              planned.push({
                index: i,
                call,
                meta,
                title,
                allowed: false,
                denyReason: req.reason,
              });
            }
          }

          // Phase 2: Execute approved tools (parallel for non-stateful tools; sequential for shell & computer_use)
          const parallelBatch: PlannedToolCall[] = [];
          const sequentialBatch: PlannedToolCall[] = [];

          for (const item of planned) {
            if (item.parseError) {
              const truncatedHint =
                llmRes.stopReason === 'max_tokens'
                  ? ' (model output was truncated at max_tokens)'
                  : '';
              const parseErrResult: ToolResult = {
                content: [
                  {
                    type: 'text',
                    text: `Invalid tool arguments JSON for ${item.call.name}${truncatedHint}: ${item.parseError}. Tool was not executed; please retry the tool call with valid JSON arguments.`,
                  },
                ],
                isError: true,
              };
              results.set(item.index, parseErrResult);
              this.emit({
                type: 'tool_call_update',
                id: item.call.id,
                name: item.call.name,
                status: 'failed',
                title: item.title,
                result: parseErrResult,
              });
              continue;
            }

            if (item.cancelled) {
              const cancelledResult: ToolResult = {
                content: [{ type: 'text', text: 'Tool execution cancelled.' }],
                isError: true,
              };
              results.set(item.index, cancelledResult);
              this.emit({
                type: 'tool_call_update',
                id: item.call.id,
                name: item.call.name,
                status: 'failed',
                title: item.title,
                result: cancelledResult,
              });
              continue;
            }

            if (!item.allowed) {
              const deniedResult: ToolResult = {
                content: [
                  {
                    type: 'text',
                    text: `Permission denied by user for ${item.call.name}: ${item.denyReason ?? 'not approved'}`,
                  },
                ],
                isError: true,
              };
              results.set(item.index, deniedResult);
              this.emit({
                type: 'tool_call_update',
                id: item.call.id,
                name: item.call.name,
                status: 'denied',
                title: item.title,
                result: deniedResult,
              });
              continue;
            }

            if (item.meta.category === 'shell' || item.meta.category === 'computer_use') {
              sequentialBatch.push(item);
            } else {
              parallelBatch.push(item);
            }
          }

          const runOne = async (item: PlannedToolCall) => {
            this.emit({
              type: 'tool_call_update',
              id: item.call.id,
              name: item.call.name,
              status: 'running',
              title: item.title,
            });
            let result: ToolResult;
            try {
              result = await this.executeSingleTool(item.call, item.meta, abortController.signal);
            } catch (err) {
              result = {
                content: [
                  {
                    type: 'text',
                    text: `Tool execution error (${item.call.name}): ${err instanceof Error ? err.message : String(err)}`,
                  },
                ],
                isError: true,
              };
            }
            results.set(item.index, result);
            this.emit({
              type: 'tool_call_update',
              id: item.call.id,
              name: item.call.name,
              status: result.isError ? 'failed' : 'completed',
              title: item.title,
              result,
            });
          };

          if (parallelBatch.length > 0) {
            if (abortController.signal.aborted) {
              for (const item of parallelBatch) {
                const cancelledResult: ToolResult = {
                  content: [{ type: 'text', text: 'Tool execution cancelled.' }],
                  isError: true,
                };
                results.set(item.index, cancelledResult);
                this.emit({
                  type: 'tool_call_update',
                  id: item.call.id,
                  name: item.call.name,
                  status: 'failed',
                  title: item.title,
                  result: cancelledResult,
                });
              }
            } else {
              await Promise.all(parallelBatch.map((item) => runOne(item)));
            }
          }
          for (const item of sequentialBatch) {
            if (abortController.signal.aborted) {
              const cancelledResult: ToolResult = {
                content: [{ type: 'text', text: 'Tool execution cancelled.' }],
                isError: true,
              };
              results.set(item.index, cancelledResult);
              this.emit({
                type: 'tool_call_update',
                id: item.call.id,
                name: item.call.name,
                status: 'failed',
                title: item.title,
                result: cancelledResult,
              });
              continue;
            }
            // pi-style steering interruption: if user steered mid-batch, skip remaining queued sequential tools
            if (this.pendingSteers.length > 0) {
              const skippedResult: ToolResult = {
                content: [{ type: 'text', text: 'Skipped due to queued user steering message.' }],
                isError: true,
              };
              results.set(item.index, skippedResult);
              this.emit({
                type: 'tool_call_update',
                id: item.call.id,
                name: item.call.name,
                status: 'failed',
                title: item.title,
                result: skippedResult,
              });
              continue;
            }
            await runOne(item);
          }

          const loopGuardNotice =
            repeatToolBatchCount >= 3
              ? '\n[Loop guard: identical tool call repeated 3+ times. Change strategy, inspect a different target, or summarize and conclude.]'
              : '';

          // Phase 3: Append tool results to session in original tool_call order
          persistToolResults('Tool execution cancelled.', loopGuardNotice);
        } catch (toolPhaseErr) {
          const isAborted =
            abortController.signal.aborted ||
            (toolPhaseErr instanceof Error && toolPhaseErr.name === 'AbortError');
          const fallbackText = isAborted
            ? 'Tool execution cancelled.'
            : `Tool execution failed before completion: ${toolPhaseErr instanceof Error ? toolPhaseErr.message : String(toolPhaseErr)}`;
          for (let i = 0; i < llmRes.toolCalls.length; i++) {
            if (!results.has(i)) {
              const call = llmRes.toolCalls[i];
              const errResult: ToolResult = {
                content: [{ type: 'text', text: fallbackText }],
                isError: true,
              };
              results.set(i, errResult);
              if (i <= lastStartedIdx) {
                const meta = this.lookupToolMeta(call.name);
                this.emit({
                  type: 'tool_call_update',
                  id: call.id,
                  name: call.name,
                  status: 'failed',
                  title: formatToolTitle(call, meta.serverName),
                  result: errResult,
                });
              }
            }
          }
          persistToolResults(fallbackText);
          throw toolPhaseErr;
        }

        // Drain any user steering messages queued during tool execution before the next LLM call
        if (this.drainSteers()) {
          lastToolBatchSig = '';
          repeatToolBatchCount = 0;
        }

        if (this.maxSteps > 0 && step === this.maxSteps) {
          if (abortController.signal.aborted) {
            finalStopReason = 'cancelled';
            this.emit({ type: 'turn_end', turn: step, stopReason: 'cancelled' });
            break;
          }
          let synthesized = false;
          try {
            const synthSys: Message = { role: 'system', content: this.buildSystemPrompt() };
            const synthNotice: Message = {
              role: 'user',
              content: `[System notice: Reached the tool-call step limit (${this.maxSteps}). Do NOT call any more tools. Immediately provide a complete, concise final answer summarizing your findings, changes made, and any remaining next steps.]`,
            };
            const synthStartedAt = Date.now();
            const synthRes = await callLlmStream({
              config: this.config,
              messages: [synthSys, ...this.session.getMessages(), synthNotice],
              tools: [],
              signal: abortController.signal,
              fetchImpl: this.fetchImpl,
              env: this.env,
              callbacks: {
                onThinkingDelta: (delta) => this.emit({ type: 'thinking_delta', text: delta }),
                onTextDelta: (delta) => this.emit({ type: 'text_delta', text: delta }),
              },
            });
            const synthMs = Math.max(0, Date.now() - synthStartedAt);
            turnUsage = addUsage(turnUsage, synthRes.usage);
            turnModelMs += synthMs;
            this.cumulativeUsage = addUsage(this.cumulativeUsage, synthRes.usage);
            const synthText = synthRes.text.trim();
            if (synthText) {
              const synthEstBefore = estimateMessagesTokens([
                synthSys,
                ...this.session.getMessages(),
              ]);
              this.session.appendMessage({
                role: 'assistant',
                content: synthRes.text,
                thinking: synthRes.thinking || undefined,
                thinkingSignature: synthRes.thinkingSignature,
                timestamp: Date.now(),
              });
              const synthWire = resolveWireProtocol(this.config, this.env);
              lastWire = synthWire;
              const synthCachedIncluded = synthWire === 'openai';
              const synthMeasured =
                synthWire === 'anthropic'
                  ? synthRes.usage.inputTokens +
                    (synthRes.usage.cacheReadTokens ?? 0) +
                    (synthRes.usage.cacheWriteTokens ?? 0)
                  : synthRes.usage.inputTokens;
              const synthCtx = synthMeasured > 0 ? synthMeasured : synthEstBefore;
              this.lastContextTokens = synthCtx;
              this.lastMeasuredEstimated = synthEstBefore;
              this.session.updateMeta({
                lastContextTokens: synthCtx,
                lastEstimatedTokens: synthEstBefore,
              });
              this.emit({
                type: 'usage',
                usage: synthRes.usage,
                cumulative: this.getUsage(),
                contextTokens: synthCtx,
                contextWindow: this.config.contextWindow,
                modelMs: turnModelMs,
                stepModelMs: synthMs,
                stepOutputTokens: synthRes.usage.outputTokens,
                wire: synthWire,
                cachedInputIncluded: synthCachedIncluded,
              });
              finalText = synthRes.text;
              finalThinking = synthRes.thinking || finalThinking;
              finalStopReason = 'end_turn';
              synthesized = true;
              this.emit({ type: 'turn_end', turn: step, stopReason: 'end_turn' });
            }
          } catch {
            // Fall through to cancelled or concise maxSteps notice
          }
          if (!synthesized) {
            if (abortController.signal.aborted) {
              finalStopReason = 'cancelled';
              this.emit({ type: 'turn_end', turn: step, stopReason: 'cancelled' });
              break;
            }
            const maxStepsMsg = `Reached max tool loop steps (${this.maxSteps}).`;
            const delta = finalText ? `\n\n${maxStepsMsg}` : maxStepsMsg;
            finalStopReason = 'max_tokens';
            finalError = maxStepsMsg;
            finalText = finalText ? `${finalText}\n\n${maxStepsMsg}` : maxStepsMsg;
            this.emit({ type: 'info', message: maxStepsMsg });
            this.emit({ type: 'text_delta', text: delta });
            this.emit({
              type: 'turn_end',
              turn: step,
              stopReason: 'max_tokens',
              error: maxStepsMsg,
            });
          }
        }
      }
    } catch (err) {
      if (abortController.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        finalStopReason = 'cancelled';
        this.emit({ type: 'turn_end', turn: 0, stopReason: 'cancelled' });
      } else {
        finalStopReason = 'error';
        finalError = err instanceof Error ? err.message : String(err);
        if (err instanceof LlmConfigError) {
          finalText = finalError;
          this.emit({ type: 'text_delta', text: finalError });
        }
        this.emit({ type: 'turn_end', turn: 0, stopReason: 'error', error: finalError });
      }
    } finally {
      this.running = false;
      this.pendingSteers = [];
      opts?.signal?.removeEventListener('abort', onExternalAbort);
      if (this.activeAbort === abortController) {
        this.activeAbort = null;
      }
    }

    return {
      text: finalText,
      thinking: finalThinking,
      stopReason: finalStopReason,
      usage: turnUsage,
      modelMs: turnModelMs,
      wire: lastWire,
      error: finalError,
    };
  }
}
