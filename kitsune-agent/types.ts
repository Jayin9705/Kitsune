/**
 * Core types for the built-in minimalist `kitsune` agent.
 * Zero external runtime dependencies — Node >= 20 built-ins only.
 */

export type WireProtocol = 'openai' | 'anthropic' | 'auto';
export type ResolvedWireProtocol = 'openai' | 'anthropic';

export type ReasoningEffort = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/**
 * Adjustable 5-tier permission modes (ordered safest -> highest privilege):
 * - `plan`: read-only mode (reads/search/network/skills allowed; mutating tools & shell blocked).
 * - `auto`: ask-before-acting mode (read-only/search/network allowed; writes, shell, MCP, and GUI ask).
 * - `acceptEdits`: auto-edit mode (inside-workspace reads & file edits auto; shell, outside paths, MCP, and GUI ask).
 * - `workspace`: workspace-auto mode (inside-workspace reads, writes & safe shell auto; outside paths, destructive shell, MCP, and GUI ask).
 * - `full`: all tools including shell, outside-workspace writes, MCP, and computer-use auto-approved.
 */
export type PermissionMode = 'plan' | 'auto' | 'acceptEdits' | 'workspace' | 'full';

export type ToolCategory =
  | 'read'
  | 'write'
  | 'shell'
  | 'network'
  | 'computer_use'
  | 'mcp'
  | 'skill';

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; data: string; url?: string };

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  rawArguments?: string;
}

export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ContentBlock[];
  thinking?: string;
  thinkingSignature?: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  timestamp?: number;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens: number;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  category: ToolCategory;
  source?: 'builtin' | 'mcp' | 'skill';
  serverName?: string;
}

export interface ToolResult {
  content: ContentBlock[];
  isError?: boolean;
  metadata?: Record<string, unknown>;
}

export interface ModelConfig {
  model: string;
  baseUrl: string;
  apiKey: string;
  wire: WireProtocol;
  maxTokens?: number;
  contextWindow?: number;
  temperature?: number;
  reasoningEffort?: ReasoningEffort;
  autoCompactPercent?: number;
  headers?: Record<string, string>;
}

export type McpServerConfig =
  | {
      type?: 'stdio';
      name: string;
      command: string;
      args?: string[];
      env?: Record<string, string>;
      cwd?: string;
      isComputerUse?: boolean;
      disabled?: boolean;
    }
  | {
      type: 'http';
      name: string;
      url: string;
      headers?: Record<string, string>;
      isComputerUse?: boolean;
      disabled?: boolean;
    };

export type PermissionDecision = 'allow' | 'allow_always' | 'deny';

export interface PermissionRequest {
  toolCallId?: string;
  title?: string;
  toolName: string;
  category: ToolCategory;
  args: Record<string, unknown>;
  reason: string;
  summary: string;
  ruleKey: string;
  paths?: string[];
  outsideWorkspace?: boolean;
  destructive?: boolean;
  serverName?: string;
}

export type PermissionPromptHandler = (
  request: PermissionRequest,
  signal?: AbortSignal,
) => Promise<PermissionDecision>;

export interface SkillEntry {
  name: string;
  description: string;
  filePath: string;
  source: 'workspace' | 'kitsune' | 'user' | 'builtin';
  /** Inline skill body for built-in skills that are not backed by a file on disk. */
  body?: string;
}

export interface SessionMeta {
  id: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
  title?: string;
  model?: string;
  permissionMode?: PermissionMode;
  lastContextTokens?: number;
  lastEstimatedTokens?: number;
  messageCount: number;
  estimatedTokens: number;
}

export type StopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'cancelled' | 'error';

export type AgentEvent =
  | { type: 'turn_start'; turn: number }
  | { type: 'thinking_delta'; text: string }
  | { type: 'text_delta'; text: string }
  | {
      type: 'tool_call_start';
      call: ToolCall;
      category: ToolCategory;
      title: string;
      serverName?: string;
    }
  | {
      type: 'tool_call_update';
      id: string;
      name: string;
      status: 'pending' | 'awaiting_approval' | 'running' | 'completed' | 'failed' | 'denied';
      title?: string;
      result?: ToolResult;
    }
  | { type: 'permission_request'; request: PermissionRequest }
  | {
      type: 'usage';
      usage: TokenUsage;
      cumulative: TokenUsage;
      contextTokens: number;
      contextWindow?: number;
      modelMs: number;
      stepModelMs: number;
      stepOutputTokens: number;
      wire: ResolvedWireProtocol;
      cachedInputIncluded: boolean;
    }
  | {
      type: 'compaction_start';
      trigger: 'auto' | 'manual';
      beforeTokens: number;
      contextWindow?: number;
    }
  | {
      type: 'compaction_end';
      trigger: 'auto' | 'manual';
      beforeCount: number;
      afterCount: number;
      beforeTokens: number;
      afterTokens: number;
      durationMs: number;
      summary: string;
    }
  | {
      type: 'compaction_failed';
      trigger: 'auto' | 'manual';
      error: string;
    }
  | { type: 'steer_taken'; text: string }
  | { type: 'turn_end'; turn: number; stopReason: StopReason; error?: string }
  | { type: 'info'; message: string };

export type AgentEventListener = (event: AgentEvent) => void;

export interface LlmStreamCallbacks {
  onTextDelta?: (text: string) => void;
  onThinkingDelta?: (text: string) => void;
  onToolCallDelta?: (call: { id: string; name: string; argumentsDelta: string }) => void;
}

export interface LlmResponse {
  text: string;
  thinking: string;
  thinkingSignature?: string;
  toolCalls: ToolCall[];
  usage: TokenUsage;
  stopReason: StopReason;
}

export function createEmptyUsage(): TokenUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
  };
}

export function addUsage(base: TokenUsage, delta: TokenUsage): TokenUsage {
  const inputTokens = base.inputTokens + delta.inputTokens;
  const outputTokens = base.outputTokens + delta.outputTokens;
  const reasoningTokens = (base.reasoningTokens ?? 0) + (delta.reasoningTokens ?? 0);
  const cacheReadTokens = (base.cacheReadTokens ?? 0) + (delta.cacheReadTokens ?? 0);
  const cacheWriteTokens = (base.cacheWriteTokens ?? 0) + (delta.cacheWriteTokens ?? 0);
  const totalTokens =
    delta.totalTokens > 0
      ? base.totalTokens + delta.totalTokens
      : base.totalTokens + delta.inputTokens + delta.outputTokens;
  return {
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens,
  };
}

export function contentToPlainText(content: string | ContentBlock[]): string {
  if (typeof content === 'string') return content;
  return content
    .map((block) =>
      block.type === 'text'
        ? block.text
        : `[image: ${block.mimeType} (${Math.round((block.data.length * 3) / 4 / 1024)} KB)]`,
    )
    .join('\n');
}
