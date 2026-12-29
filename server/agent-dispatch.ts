import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import fallbackAgentsCatalog from '../shared/agents.json';
import {
  DEFAULT_MAX_CONCURRENCY,
  DEFAULT_MAX_CORRECTION_ROUNDS,
  DEFAULT_SUPERVISION_CHECK_INTERVAL_SEC,
  DEFAULT_SUPERVISION_MODE,
  DISPATCH_ROLE_TEMPLATES,
  DISPATCH_SUPERVISION_MODES,
  MAX_CORRECTION_ROUNDS_LIMIT,
  MAX_DISPATCH_CUSTOM_PROMPT_CHARS,
  MAX_SUPERVISION_CHECK_INTERVAL_SEC,
  MIN_SUPERVISION_CHECK_INTERVAL_SEC,
  PERMISSION_TIERS,
  PERMISSION_TIER_RANK,
  clampDispatchMaxConcurrency,
  createDefaultCliDispatchConfig,
  createEmptyAgentDispatchConfig,
  formatDispatchModelLabel,
  type AgentDispatchConfigFile,
  type CliDispatchConfig,
  type DispatchAgentOption,
  type DispatchBoardNoteKind,
  type DispatchCatalogResponse,
  type DispatchDeadLetterSummary,
  type DispatchDiffResponse,
  type DispatchEffortOption,
  type DispatchInteractWorkerResponse,
  type DispatchLiveToolSummary,
  type DispatchMissionBoardResponse,
  type DispatchModelOption,
  type DispatchPendingInteraction,
  type DispatchPendingInteractionOption,
  type DispatchProgressResponse,
  type DispatchResetWorkerResponse,
  type DispatchRoleTemplate,
  type DispatchStateResponse,
  type DispatchSteerWorkerResponse,
  type DispatchStopWorkerResponse,
  type DispatchSupervisionMode,
  type DispatchTargetConfig,
  type DispatchTriggerMode,
  type DispatchVerifyResult,
  type DispatchWatchdogAlert,
  type DispatchWorkerBinding,
  type DispatchWorkerLiveProgress,
  type DispatchWorkersResponse,
  type KswarmBoardPayload,
  type KswarmExpandResult,
  type KswarmHostCommand,
  type KswarmSubAgent,
  type KswarmSubAgentTool,
  type PermissionTier,
} from '../shared/dispatch-types';
import {
  DispatchBlackboard,
  DispatchTaskGraph,
  KswarmRunStore,
  PersistentReportQueue,
} from './agent-dispatch-graph';
import {
  KSWARM_HOST_COMMAND,
  buildKswarmCoordinatorPrompt,
  buildKswarmUsageMessage,
  mergeSwarmWorkerPool,
  parseKswarmCommand,
} from './swarm-command';
import {
  collectGitChangedFiles,
  collectWorkerGitDiff,
  detectFileClaimConflicts,
  runVerificationGate,
  type WorkerFileClaim,
} from './agent-dispatch-verify';

// ============================================================================
// Constants, Public Interfaces & Error Type
// ============================================================================

export class AgentDispatchHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'AgentDispatchHttpError';
    this.status = status;
  }
}

/** The 13 runnable drivers registered in Kitsune `pqi`. */
export const RUNNABLE_DISPATCH_AGENT_IDS = [
  'kitsune',
  'claude',
  'codex',
  'antigravity',
  'vibe',
  'opencode',
  'kimi',
  'grok',
  'zcode',
  'qwen',
  'codebuddy',
  'pi',
  'dsh',
] as const;

export const RUNNABLE_DISPATCH_AGENT_SET: ReadonlySet<string> = new Set(RUNNABLE_DISPATCH_AGENT_IDS);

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

const CLI_ROWS_CACHE_TTL_MS = 60_000;
const CATALOG_CACHE_TTL_MS = 60_000;
const CATALOG_HOST_TIMEOUT_MS = 22_000;
const ATOM_CATALOG_LAZY_TIMEOUT_MS = 20_000;
const ATOM_CATALOG_REFRESH_TIMEOUT_MS = 28_000;
const MAX_PERSISTED_WORKERS = 200;
const MAX_KNOWN_WORKER_KEYS = 2000;
const MAX_RETIRED_WORKER_META = 512;
const SESSION_POLICY_SIG_MAX = 512;
const MAX_WORKER_IDLE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_REPLY_CHARS = 32_000;

export const DISPATCH_TOOL_NAME = 'dispatch_agent';
export const RESET_WORKER_TOOL_NAME = 'reset_dispatched_worker';
export const INSPECT_WORKER_TOOL_NAME = 'inspect_dispatched_worker';
export const STEER_WORKER_TOOL_NAME = 'steer_dispatched_worker';
export const STOP_WORKER_TOOL_NAME = 'stop_dispatched_worker';
export const POST_BOARD_NOTE_TOOL_NAME = 'post_board_note';
export const READ_BOARD_NOTES_TOOL_NAME = 'read_board_notes';

const VALID_SUPERVISION_MODES = new Set<string>(DISPATCH_SUPERVISION_MODES);
const VALID_ROLE_TEMPLATES = new Set<string>(DISPATCH_ROLE_TEMPLATES);
const VALID_BOARD_NOTE_KINDS = new Set<string>(['note', 'decision', 'file-claim', 'alert']);
const DEFAULT_WATCHDOG_TICK_MS = 6_000;
const DEFAULT_STALL_THRESHOLD_MS = 90_000;
const DEFAULT_CHECK_COOLDOWN_MS = 45_000;
const CONSECUTIVE_TOOL_ERROR_THRESHOLD = 3;
const SLIDING_TOOL_WINDOW_SIZE = 10;
const SLIDING_TOOL_ERROR_THRESHOLD = 6;
const STOP_POLL_INTERVAL_MS = 50;
const STOP_SETTLE_TIMEOUT_MS = 2_500;
const RECENT_WORKERS_TTL_MS = 5 * 60 * 1000;
const MAX_RECENT_WORKERS_PER_PARENT = 20;
const MAX_VERIFY_COMMAND_CHARS = 500;
const SSE_HEARTBEAT_INTERVAL_MS = 15_000;

export const DISPATCH_DISABLED_NOTICE =
  '<agent-dispatch mode="disabled">Agent dispatch is now OFF. Do not attempt to call dispatch_agent; handle tasks directly.</agent-dispatch>';

export interface DispatchPolicyPromptResult {
  system: string;
  prefix: string;
}

const READ_ONLY_PROMPT_CONSTRAINT =
  '[Permission Policy: READ-ONLY] You are running under a strict read-only permission tier inherited from the coordinator. Inspect, analyze, and answer ONLY. Do NOT edit, create, delete, or modify any files, and do NOT run state-mutating commands.';

const ASK_PROMPT_CONSTRAINT =
  '[Permission Policy: ASK] You are running under an ask/confirmation permission tier inherited from the coordinator. Avoid destructive or out-of-workspace mutations unless explicitly approved.';

const WORKSPACE_EDIT_PROMPT_CONSTRAINT =
  '[Permission Policy: WORKSPACE-EDIT] You are running under a workspace-edit permission tier inherited from the coordinator. Confine all file edits and commands strictly to the current workspace; do NOT modify files outside the workspace or run privileged system operations.';

const VALID_TIER_SET = new Set<string>(PERMISSION_TIERS);

export interface BrainPermissionContext {
  approvalMode?: string | null;
  vibePermissionMode?: string | null;
  agentMode?: string | null;
  sideQuestion?: boolean;
  judgement?: boolean;
  publicPermissions?: string | null;
}

export interface BrainPermissionInput extends BrainPermissionContext {
  agent: string;
  permissionCap?: PermissionTier | null;
}

export interface DriverPermissionPolicy {
  agent: string;
  requestedTier: PermissionTier;
  /** Effective tier achieved by the driver (always <= requestedTier; NEVER escalates). */
  effectiveTier: PermissionTier;
  claudePermissionMode?: 'plan' | 'default' | 'acceptEdits' | 'bypassPermissions';
  codexParams?: {
    approvalPolicy: 'never' | 'on-request';
    sandbox: 'read-only' | 'workspace-write' | 'danger-full-access';
  };
  fullAccess?: boolean;
  extraArgs?: string[];
  mode?: string | null;
  opencodeReadOnlyConfig?: boolean;
  autoApprove?: boolean;
  promptConstraint?: string | null;
}

export interface DispatchMcpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface DispatchChangedFile {
  path: string;
  added?: number;
  removed?: number;
  binary?: boolean;
}

export interface DispatchToolCallLike {
  id?: string;
  name?: string;
  status?: string;
  summary?: string;
  input?: Record<string, unknown> | string | null;
  result?: string | null;
  stat?: {
    added?: number;
    removed?: number;
    binary?: boolean;
    files?: Array<{ path?: string; added?: number; removed?: number; binary?: boolean }>;
  };
}

export interface DispatchTurnSnapshotLike {
  taskId?: string;
  phase?: string;
  startedAt?: number;
  text?: string;
  error?: string | null;
  incomplete?: boolean;
  usage?: Record<string, unknown> | null;
  interactions?: Array<{
    id?: string;
    promptId?: string;
    kind?: string;
    title?: string;
    detail?: string;
    options?: DispatchPendingInteractionOption[];
  }>;
  toolCalls?: DispatchToolCallLike[];
  subAgents?: Array<{
    tools?: DispatchToolCallLike[];
  }>;
}

export interface AgentDispatchHostLike {
  workdir?: string;
  agentCards?: Array<{
    id: string;
    label?: string;
    installed?: boolean;
    hidden?: boolean;
    capabilities?: unknown;
  }>;
  agents?: Array<{
    id: string;
    label?: string;
    installed?: boolean;
    hidden?: boolean;
    capabilities?: unknown;
  }>;
  cliRows?: (
    refresh?: boolean,
  ) => Promise<Array<{ id: string; label?: string; installed?: boolean }>>;
  accountPool?: (agent: string) => unknown[];
  getCatalog?: (agent: string, arg?: unknown) => Promise<unknown>;
  refreshCatalog?: (agent: string) => Promise<unknown>;
  loom?: {
    io?: {
      listAgentInfo?: () => Array<{ id: string; capabilities?: unknown }>;
    };
  };
  agentModeOverrides?: Map<string, string>;
  titleOverrides?: Map<string, string>;
  userStoppedTurns?: Map<string, string>;
  oneShotSessions?: Set<string>;
  workdirForSession?: (sessionKey: string) => Promise<string>;
  syncWorkdirForSession?: (sessionKey: string) => string;
  liveTaskId?: (sessionKey: string) => string | null;
  snapshotFor?: (
    sessionKey: string,
  ) => { snapshot?: DispatchTurnSnapshotLike } | null | undefined;
  lastSettledByKey?: Map<string, DispatchTurnSnapshotLike>;
  getHistory?: (sessionKey: string) => Promise<DispatchTurnSnapshotLike[]>;
  onTurnSettled?: (
    cb: (sessionKey: string, taskId: string | null, failure: unknown) => void,
  ) => (() => void) | void;
  onSession?: (cb: (sessionKey: string) => void) => (() => void) | void;
  prompt?: (
    req: Record<string, unknown>,
    opts?: { presetSessionId?: string },
  ) => Promise<{ sessionKey: string; taskId?: string; busy?: boolean; queued?: boolean }>;
  noteTurnOrigin?: (
    sessionKey: string,
    taskId: string,
    origin: Record<string, unknown>,
  ) => void;
  noteOrigin?: (
    sessionKey: string,
    taskId: string,
    origin: Record<string, unknown>,
  ) => void;
  noteSpawnedPrompt?: (req: Record<string, unknown>) => Promise<unknown>;
  scheduleSessionsChanged?: () => void;
  stopSession?: (sessionKey: string) => void | Promise<void>;
  deleteSession?: (sessionKey: string) => Promise<void>;
  pushKswarmSnapshot?: (sessionKey: string) => void;
  interact?: (promptId: string, action: string) => void | Promise<void>;
  respondInteraction?: (args: {
    sessionKey: string;
    interactionId?: string;
    decision: 'approve' | 'approve_turn' | 'reject';
    note?: string;
  }) => Promise<unknown> | unknown;
  messaging?: () => {
    adoptSpawned?: (args: {
      fromKey: string;
      toKey: string;
      taskId: string;
      text: string;
      via?: string;
    }) => Promise<unknown>;
  } | null;
  getPermissionContext?: (agent: string, sessionId: string | null) => BrainPermissionContext | null;
}

export interface AgentDispatchAtomRunnerLike {
  call?: (req: {
    atom: string;
    args?: Record<string, unknown>;
    timeoutMs?: number;
  }) => Promise<{ ok?: boolean; frames?: Array<Record<string, unknown>>; error?: string }>;
}

export interface AgentDispatchRouteContext {
  req: {
    query: (name: string) => string | undefined;
    text: () => Promise<string>;
  };
  json: (data: unknown, status?: number) => unknown;
}

export interface AgentDispatchHonoAppLike {
  get: (path: string, handler: (c: AgentDispatchRouteContext) => unknown) => unknown;
  post: (path: string, handler: (c: AgentDispatchRouteContext) => unknown) => unknown;
}

export interface AgentDispatchServiceOptions {
  host?: AgentDispatchHostLike | null;
  homeDir: string;
  log?: (msg: string) => void;
  suppressTitle?: (sessionKey: string) => unknown;
  atomRunner?: AgentDispatchAtomRunnerLike | null;
  getPermissionContext?: (agent: string, sessionId: string | null) => BrainPermissionContext | null;
  registerGlobalBridge?: boolean;
  /** Optional watchdog tick interval override (ms) for testing. */
  watchdogTickMs?: number;
  /** Optional stall threshold override (ms) for testing. */
  stallThresholdMs?: number;
  /** Optional cooldown between repeated check-in wakeups per worker (ms) for testing. */
  checkCooldownMs?: number;
  /** Optional max delivery attempts before moving a report to dead-letter queue (default: 6). */
  maxReportDeliveryAttempts?: number;
  /** Optional retry backoff delays (ms) for report delivery (for testing). */
  reportRetryDelaysMs?: readonly number[];
  /** Optional poll interval (ms) while awaiting worker stop settle (default: 50). */
  stopPollIntervalMs?: number;
  /** Optional max wait (ms) while awaiting worker stop settle (default: 2500). */
  stopSettleTimeoutMs?: number;
  /** Optional SSE heartbeat interval (ms) (default: 15000). */
  sseHeartbeatIntervalMs?: number;
}

export interface AgentDispatchMountContext extends AgentDispatchServiceOptions {
  app: AgentDispatchHonoAppLike;
}

export interface DispatchBackgroundJob {
  id: string;
  description: string | null;
  kind: 'local_agent';
  status: 'running' | 'completed' | 'failed' | 'killed';
  detail: string | null;
  endedAt: number | null;
  startedAt: number | null;
  toolUseId: string | null;
  model?: string;
  progress?: {
    toolUses: number;
    lastTool: string | null;
    summary: string | null;
  };
}

export interface KswarmDriverRunInput {
  prompt: string;
  attachments?: unknown[];
  sessionId?: string | null;
  kernelSessionId?: string | null;
  fork?: unknown;
  rewind?: unknown;
  [key: string]: unknown;
}

export interface KswarmDriverEvent {
  type: string;
  [key: string]: unknown;
}

export type KswarmSteerFn = (
  text: string,
  attachments?: unknown[],
) => boolean | 'queued' | Promise<boolean | 'queued'>;

export interface KswarmDriverRunContext {
  signal: AbortSignal;
  emit: (event: KswarmDriverEvent) => void;
  askUser?: (prompt: unknown) => Promise<unknown>;
  registerSteer?: (fn: KswarmSteerFn) => void;
  [key: string]: unknown;
}

export interface KswarmDriverRunResult {
  ok: boolean;
  text?: string;
  reasoning?: string;
  sessionId?: string | null;
  anchor?: unknown;
  usage?: Record<string, unknown> | null;
  heldMs?: number;
  error?: string | null;
  stopReason?: string;
  detached?: string[];
  unconsumedSteers?: string[];
  rewound?: boolean;
  [key: string]: unknown;
}

export interface KswarmDriverLike {
  run: (input: KswarmDriverRunInput, ctx: KswarmDriverRunContext) => Promise<KswarmDriverRunResult>;
  [key: string]: unknown;
}

export interface AgentDispatchRuntimeBridge {
  isDelegatedWorker: (sessionKey: string | null | undefined) => boolean;
  getPermissionTier: (agent: string, sessionId: string | null | undefined) => PermissionTier | null;
  getDriverPolicy: (agent: string, sessionId: string | null | undefined) => DriverPermissionPolicy | null;
  getVibeMode: (sessionId: string | null | undefined) => string | null;
  getPolicyPrompt: (
    agent: string,
    sessionKey: string | null | undefined,
    isFirstTurn: boolean,
  ) => DispatchPolicyPromptResult;
  getMcpSignature: (agent: string, sessionKey: string | null | undefined) => string;
  getTools: (sessionKey: string | null | undefined) => DispatchMcpToolDefinition[];
  handlesTool: (toolName: string | null | undefined) => boolean;
  isLongTool: (toolName: string | null | undefined) => boolean;
  callTool: (
    toolName: string,
    args: unknown,
    sessionKey: string | null | undefined,
    signal?: AbortSignal | null,
  ) => Promise<{ ok: boolean; message: string }>;
  onSessionDeleted: (sessionKey: string | null | undefined) => void;
  getBackgroundJobsForParent: (
    parentSessionKey: string | null | undefined,
  ) => DispatchBackgroundJob[] | null;
  onParentStopped: (sessionKey: string | null | undefined) => boolean;
  getHostCommands: (agent: string) => KswarmHostCommand[];
  expandSwarmPrompt: (
    agent: string,
    sessionKey: string | null | undefined,
    prompt: string,
  ) => Promise<KswarmExpandResult>;
  activateSwarmSession: (sessionKey: string | null | undefined) => void;
  isKswarmSession: (sessionKey: string | null | undefined) => boolean;
  hasKswarmHold: (sessionKey: string | null | undefined) => boolean;
  wrapKswarmDriver: (
    sessionKey: string | null | undefined,
    taskId: string | null | undefined,
    driver: KswarmDriverLike,
  ) => KswarmDriverLike;
  readKswarmBoard: (
    sessionKey: string | null | undefined,
    swarmId: string | null | undefined,
    afterSeq?: number,
  ) => KswarmBoardPayload | null;
  getKswarmSubAgents: (
    sessionKey: string | null | undefined,
    snapshot?: DispatchTurnSnapshotLike | null,
  ) => KswarmSubAgent[] | null;
  decorateHistoryTurns: (
    sessionKey: string | null | undefined,
    turns: unknown[],
  ) => unknown[];
}

declare global {
  // eslint-disable-next-line no-var
  var __kitsuneAgentDispatch: AgentDispatchRuntimeBridge | undefined;
  // eslint-disable-next-line no-var
  var __kitsunePermissionContext:
    | ((agent: string, sessionId: string | null) => BrainPermissionContext | null)
    | undefined;
}

// ============================================================================
// Pure Permission Inheritance Engine (Brain -> Worker, NEVER Escalate)
// ============================================================================

export function isValidPermissionTier(value: unknown): value is PermissionTier {
  return typeof value === 'string' && VALID_TIER_SET.has(value);
}

export function minPermissionTier(a: PermissionTier, b?: PermissionTier | null): PermissionTier {
  if (!b || !isValidPermissionTier(b)) return a;
  return PERMISSION_TIER_RANK[a] <= PERMISSION_TIER_RANK[b] ? a : b;
}

/**
 * Infer the canonical permission tier (`read-only` < `ask` < `workspace-edit` < `full-access`)
 * of a parent "brain" CLI session from its live settings, overrides, and session restrictions.
 */
export function inferBrainPermissionTier(input: BrainPermissionInput): PermissionTier {
  const agent = String(input.agent || '').trim().toLowerCase();
  const approvalMode = typeof input.approvalMode === 'string' ? input.approvalMode.trim() : null;
  const agentMode = typeof input.agentMode === 'string' ? input.agentMode.trim().toLowerCase() : null;
  const vibeMode =
    typeof input.vibePermissionMode === 'string'
      ? input.vibePermissionMode.trim().toLowerCase()
      : null;
  const pubPerm =
    typeof input.publicPermissions === 'string'
      ? input.publicPermissions.trim().toLowerCase()
      : null;

  // Step 1: Hard session-level restrictions always apply first.
  if (input.sideQuestion || input.judgement) {
    return minPermissionTier('read-only', input.permissionCap);
  }
  if (pubPerm === 'readonly' || pubPerm === 'exec') {
    return minPermissionTier('read-only', input.permissionCap);
  }

  let base: PermissionTier;

  // Step 2: Per-agent brain permission inference.
  switch (agent) {
    case 'kitsune': {
      const mode = (agentMode || approvalMode || '').toLowerCase();
      if (mode === 'plan' || mode === 'read-only' || mode === 'readonly') base = 'read-only';
      else if (mode === 'bypasspermissions' || mode === 'full' || mode === 'yolo' || mode === 'auto-approve') base = 'full-access';
      // `acceptEdits` (file edits auto inside workspace, shell still asks) is stricter than
      // kitsune's `workspace` mode (safe shell auto). Never escalate it to `workspace-edit`
      // (which maps to `workspace`), so downgrade to `ask` for workers.
      else if (mode === 'acceptedits' || mode === 'accept-edits' || mode === 'auto-edit') base = 'ask';
      else if (mode === 'workspace' || mode === 'workspace-edit' || mode === '') base = 'workspace-edit';
      else base = 'ask';
      break;
    }
    case 'claude': {
      if (agentMode === 'plan') base = 'read-only';
      else if (approvalMode === 'bypassPermissions' || approvalMode === 'full' || approvalMode == null) base = 'full-access';
      else if (approvalMode === 'auto') base = 'ask';
      else if (approvalMode === 'workspace' || approvalMode === 'acceptEdits' || approvalMode === 'accept-edits') base = 'workspace-edit';
      else if (approvalMode === 'plan') base = 'read-only';
      else base = 'ask';
      break;
    }
    case 'codex': {
      if (agentMode === 'plan' || approvalMode === 'plan' || approvalMode === 'read-only') base = 'read-only';
      else if (approvalMode === 'bypassPermissions' || approvalMode === 'full' || approvalMode == null) base = 'full-access';
      else if (approvalMode === 'workspace' || approvalMode === 'acceptEdits' || approvalMode === 'accept-edits' || approvalMode === 'auto') base = 'workspace-edit';
      else base = 'ask';
      break;
    }
    case 'vibe': {
      const mode = (agentMode || vibeMode || approvalMode || '').toLowerCase();
      if (mode === 'plan' || mode === 'read-only') base = 'read-only';
      else if (mode === 'default' || mode === 'auto') base = 'ask';
      else if (mode === 'accept-edits' || mode === 'workspace' || mode === 'acceptedits') base = 'workspace-edit';
      else if (mode === 'auto-approve' || mode === 'bypasspermissions' || mode === 'full') base = 'full-access';
      else base = 'ask';
      break;
    }
    case 'antigravity': {
      if (agentMode === 'plan' || approvalMode === 'plan' || approvalMode === 'read-only') base = 'read-only';
      else if (agentMode === 'default') base = 'ask';
      else if (agentMode === 'accept-edits') base = 'workspace-edit';
      else if (approvalMode === 'workspace' || approvalMode === 'acceptEdits' || approvalMode === 'accept-edits') base = 'workspace-edit';
      else if (approvalMode === 'auto') base = 'ask';
      else base = 'full-access';
      break;
    }
    case 'opencode': {
      if (agentMode === 'plan' || approvalMode === 'plan' || approvalMode === 'read-only') base = 'read-only';
      else if (approvalMode === 'bypassPermissions' || approvalMode === 'full' || approvalMode == null) base = 'full-access';
      else if (approvalMode === 'workspace' || approvalMode === 'acceptEdits' || approvalMode === 'accept-edits') base = 'workspace-edit';
      else if (approvalMode === 'auto') base = 'ask';
      else base = 'ask';
      break;
    }
    case 'kimi':
    case 'grok':
    case 'zcode': {
      if (agentMode === 'plan' || approvalMode === 'plan' || approvalMode === 'read-only') base = 'read-only';
      else if (approvalMode === 'bypassPermissions' || approvalMode === 'full' || approvalMode == null) base = 'full-access';
      else if (approvalMode === 'workspace' || approvalMode === 'acceptEdits' || approvalMode === 'accept-edits') base = 'workspace-edit';
      else if (approvalMode === 'auto') base = 'ask';
      else base = 'ask';
      break;
    }
    case 'qwen':
    case 'codebuddy': {
      if (agentMode === 'plan' || approvalMode === 'plan' || approvalMode === 'read-only') base = 'read-only';
      else if (approvalMode === 'workspace' || approvalMode === 'acceptEdits' || approvalMode === 'accept-edits') base = 'workspace-edit';
      else if (approvalMode === 'auto') base = 'ask';
      else base = 'full-access';
      break;
    }
    case 'pi':
    case 'dsh': {
      if (agentMode === 'plan') base = 'read-only';
      else base = 'full-access';
      break;
    }
    default: {
      base = 'ask';
      break;
    }
  }

  // Intersect with public-session `workspace` restriction if active.
  if (pubPerm === 'workspace') {
    base = minPermissionTier(base, 'workspace-edit');
  }

  // Step 3: Intersect with optional user-configured ceiling cap.
  return minPermissionTier(base, input.permissionCap);
}

/**
 * Map a canonical permission tier to the exact native driver enforcement policy for any
 * of the 12 runnable CLIs. Guarantees workers NEVER escalate above `tier` (downgrading
 * when a CLI lacks an exact intermediate tier).
 */
export function mapTierToDriverPolicy(agentRaw: string, tier: PermissionTier): DriverPermissionPolicy {
  const agent = String(agentRaw || '').trim().toLowerCase();
  const safeTier: PermissionTier = isValidPermissionTier(tier) ? tier : 'ask';

  switch (agent) {
    case 'kitsune': {
      const modeMap: Record<PermissionTier, 'plan' | 'auto' | 'workspace' | 'full'> = {
        'read-only': 'plan',
        ask: 'auto',
        'workspace-edit': 'workspace',
        'full-access': 'full',
      };
      const mode = modeMap[safeTier];
      return {
        agent,
        requestedTier: safeTier,
        effectiveTier: safeTier,
        mode,
        fullAccess: safeTier === 'full-access',
        extraArgs: ['--perm', mode],
      };
    }

    case 'claude': {
      const modeMap: Record<PermissionTier, 'plan' | 'default' | 'acceptEdits' | 'bypassPermissions'> = {
        'read-only': 'plan',
        ask: 'default',
        'workspace-edit': 'acceptEdits',
        'full-access': 'bypassPermissions',
      };
      const claudePermissionMode = modeMap[safeTier];
      return {
        agent,
        requestedTier: safeTier,
        effectiveTier: safeTier,
        claudePermissionMode,
        extraArgs: ['--permission-mode', claudePermissionMode],
      };
    }

    case 'codex': {
      if (safeTier === 'read-only') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'read-only',
          codexParams: { approvalPolicy: 'never', sandbox: 'read-only' },
          fullAccess: false,
        };
      }
      if (safeTier === 'ask') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'ask',
          codexParams: { approvalPolicy: 'on-request', sandbox: 'workspace-write' },
          fullAccess: false,
        };
      }
      if (safeTier === 'workspace-edit') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'workspace-edit',
          codexParams: { approvalPolicy: 'never', sandbox: 'workspace-write' },
          fullAccess: false,
        };
      }
      return {
        agent,
        requestedTier: safeTier,
        effectiveTier: 'full-access',
        codexParams: { approvalPolicy: 'on-request', sandbox: 'danger-full-access' },
        fullAccess: true,
      };
    }

    case 'antigravity': {
      if (safeTier === 'read-only') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'read-only',
          mode: 'plan',
          extraArgs: ['--mode', 'plan'],
        };
      }
      if (safeTier === 'ask') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'ask',
          mode: 'default',
          extraArgs: ['--mode', 'default'],
        };
      }
      if (safeTier === 'workspace-edit') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'workspace-edit',
          mode: 'accept-edits',
          extraArgs: ['--mode', 'accept-edits'],
        };
      }
      // `FAe.spawnArgs` adds `--dangerously-skip-permissions` when no `--mode` is given.
      return {
        agent,
        requestedTier: safeTier,
        effectiveTier: 'full-access',
        mode: null,
        extraArgs: [],
      };
    }

    case 'vibe': {
      const modeMap: Record<PermissionTier, string> = {
        'read-only': 'plan',
        ask: 'default',
        'workspace-edit': 'accept-edits',
        'full-access': 'auto-approve',
      };
      return {
        agent,
        requestedTier: safeTier,
        effectiveTier: safeTier,
        mode: modeMap[safeTier],
      };
    }

    case 'opencode': {
      if (safeTier === 'read-only') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'read-only',
          opencodeReadOnlyConfig: true,
          fullAccess: false,
        };
      }
      if (safeTier === 'full-access') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'full-access',
          opencodeReadOnlyConfig: false,
          fullAccess: true,
        };
      }
      // Both `ask` and `workspace-edit` downgrade to interactive `fullAccess: false` (never escalate).
      return {
        agent,
        requestedTier: safeTier,
        effectiveTier: 'ask',
        opencodeReadOnlyConfig: false,
        fullAccess: false,
      };
    }

    case 'kimi': {
      if (safeTier === 'read-only') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'read-only',
          fullAccess: false,
          mode: 'plan',
        };
      }
      if (safeTier === 'full-access') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'full-access',
          fullAccess: true,
          mode: 'yolo',
        };
      }
      // Both `ask` and `workspace-edit` downgrade to `default` + `fullAccess: false`.
      return {
        agent,
        requestedTier: safeTier,
        effectiveTier: 'ask',
        fullAccess: false,
        mode: 'default',
      };
    }

    case 'grok': {
      if (safeTier === 'full-access') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'full-access',
          fullAccess: true,
        };
      }
      if (safeTier === 'read-only') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'read-only',
          fullAccess: false,
          promptConstraint: READ_ONLY_PROMPT_CONSTRAINT,
        };
      }
      return {
        agent,
        requestedTier: safeTier,
        effectiveTier: 'ask',
        fullAccess: false,
      };
    }

    case 'zcode': {
      if (safeTier === 'full-access') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'full-access',
          fullAccess: true,
        };
      }
      if (safeTier === 'read-only') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'read-only',
          fullAccess: false,
          promptConstraint: READ_ONLY_PROMPT_CONSTRAINT,
        };
      }
      return {
        agent,
        requestedTier: safeTier,
        effectiveTier: 'ask',
        fullAccess: false,
      };
    }

    case 'qwen': {
      const modeMap: Record<PermissionTier, string> = {
        'read-only': 'plan',
        ask: 'default',
        'workspace-edit': 'auto-edit',
        'full-access': 'yolo',
      };
      const approvalMode = modeMap[safeTier];
      return {
        agent,
        requestedTier: safeTier,
        effectiveTier: safeTier,
        mode: approvalMode,
        extraArgs: ['--approval-mode', approvalMode],
      };
    }

    case 'codebuddy': {
      if (safeTier === 'full-access') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'full-access',
          autoApprove: true,
        };
      }
      if (safeTier === 'read-only') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'read-only',
          autoApprove: false,
          promptConstraint: READ_ONLY_PROMPT_CONSTRAINT,
        };
      }
      return {
        agent,
        requestedTier: safeTier,
        effectiveTier: 'ask',
        autoApprove: false,
      };
    }

    case 'pi':
    case 'dsh': {
      if (safeTier === 'read-only') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'read-only',
          promptConstraint: READ_ONLY_PROMPT_CONSTRAINT,
        };
      }
      if (safeTier === 'ask') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'ask',
          promptConstraint: ASK_PROMPT_CONSTRAINT,
        };
      }
      if (safeTier === 'workspace-edit') {
        return {
          agent,
          requestedTier: safeTier,
          effectiveTier: 'workspace-edit',
          promptConstraint: WORKSPACE_EDIT_PROMPT_CONSTRAINT,
        };
      }
      return {
        agent,
        requestedTier: safeTier,
        effectiveTier: 'full-access',
        promptConstraint: null,
      };
    }

    default: {
      return {
        agent,
        requestedTier: safeTier,
        effectiveTier: minPermissionTier(safeTier, 'ask'),
        fullAccess: false,
        autoApprove: false,
        promptConstraint: safeTier === 'read-only' ? READ_ONLY_PROMPT_CONSTRAINT : ASK_PROMPT_CONSTRAINT,
      };
    }
  }
}

// ============================================================================
// Pure Sanitization, Prompt, Catalog & Diff Helpers
// ============================================================================

const FALLBACK_LABELS: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  const list = Array.isArray(fallbackAgentsCatalog) ? fallbackAgentsCatalog : [];
  for (const item of list as Array<{ id?: string; label?: string }>) {
    if (item?.id && item?.label) map[item.id] = item.label;
  }
  if (!map.vibe) map.vibe = 'Mistral Vibe';
  if (!map.antigravity) map.antigravity = 'Antigravity';
  if (!map.claude) map.claude = 'Claude Code';
  if (!map.codex) map.codex = 'Codex';
  return map;
})();

function getAgentDisplayLabel(agentId: string, host?: AgentDispatchHostLike | null): string {
  const fromCard = (host?.agentCards || host?.agents || []).find((c) => c?.id === agentId)?.label;
  if (typeof fromCard === 'string' && fromCard.trim()) return fromCard.trim();
  return FALLBACK_LABELS[agentId] || agentId;
}

function sanitizeIdToken(raw: unknown, maxLen = 64): string {
  return String(raw ?? '')
    .trim()
    .replace(/[\r\n\0]/g, '')
    .slice(0, maxLen);
}

export function sanitizeDispatchTarget(raw: unknown, index = 0): DispatchTargetConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const agent = sanitizeIdToken(rec.agent, 48).toLowerCase();
  if (!agent || /[/\\]/.test(agent)) return null;

  const id = sanitizeIdToken(rec.id, 64) || `target-${agent}-${index + 1}`;
  const alias = sanitizeIdToken(rec.alias, 64) || id;
  const model = typeof rec.model === 'string' && rec.model.trim() ? rec.model.trim().slice(0, 160) : null;
  const effort = typeof rec.effort === 'string' && rec.effort.trim() ? rec.effort.trim().slice(0, 48) : null;
  const roleNote = typeof rec.roleNote === 'string' ? rec.roleNote.trim().slice(0, 320) : '';
  const enabled = rec.enabled !== false;
  const permissionCap = isValidPermissionTier(rec.permissionCap) ? rec.permissionCap : undefined;
  const roleTemplate =
    typeof rec.roleTemplate === 'string' && VALID_ROLE_TEMPLATES.has(rec.roleTemplate.trim())
      ? (rec.roleTemplate.trim() as DispatchRoleTemplate)
      : undefined;
  const verifyCommand =
    typeof rec.verifyCommand === 'string' && rec.verifyCommand.trim()
      ? rec.verifyCommand.trim().replace(/[\r\n\0]/g, '').slice(0, MAX_VERIFY_COMMAND_CHARS)
      : undefined;
  const isolateWorktree = rec.isolateWorktree === true ? true : undefined;

  return {
    id,
    alias,
    agent,
    model,
    effort,
    roleNote,
    enabled,
    ...(permissionCap ? { permissionCap } : {}),
    ...(roleTemplate ? { roleTemplate } : {}),
    ...(verifyCommand ? { verifyCommand } : {}),
    ...(isolateWorktree ? { isolateWorktree } : {}),
  };
}

function sanitizeCustomPrompt(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/\0/g, '')
    .trim()
    .slice(0, MAX_DISPATCH_CUSTOM_PROMPT_CHARS);
}

export function sanitizeSupervisionMode(raw: unknown): DispatchSupervisionMode {
  if (typeof raw === 'string' && VALID_SUPERVISION_MODES.has(raw.trim())) {
    return raw.trim() as DispatchSupervisionMode;
  }
  return DEFAULT_SUPERVISION_MODE;
}

export function sanitizeCheckIntervalSec(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_SUPERVISION_CHECK_INTERVAL_SEC;
  return Math.max(
    MIN_SUPERVISION_CHECK_INTERVAL_SEC,
    Math.min(MAX_SUPERVISION_CHECK_INTERVAL_SEC, Math.round(num)),
  );
}

export function sanitizeMaxCorrectionRounds(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_MAX_CORRECTION_ROUNDS;
  return Math.max(0, Math.min(MAX_CORRECTION_ROUNDS_LIMIT, Math.round(num)));
}

export function sanitizeCliDispatchConfig(raw: unknown): CliDispatchConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createDefaultCliDispatchConfig();
  }
  const rec = raw as Record<string, unknown>;
  const seenIds = new Set<string>();
  const targets: DispatchTargetConfig[] = [];
  if (Array.isArray(rec.targets)) {
    for (let i = 0; i < rec.targets.length && targets.length < 32; i++) {
      const t = sanitizeDispatchTarget(rec.targets[i], i);
      if (!t) continue;
      let uniqueId = t.id;
      let suffix = 2;
      while (seenIds.has(uniqueId)) {
        uniqueId = `${t.id}-${suffix++}`;
      }
      seenIds.add(uniqueId);
      targets.push(uniqueId === t.id ? t : { ...t, id: uniqueId });
    }
  }
  // Backwards-compatible: accept legacy 'on-demand' in persisted JSON and upgrade to 'active';
  // silently ignore legacy `timeoutSec` if present in persisted JSON.
  const triggerMode: DispatchTriggerMode =
    rec.triggerMode === 'on-demand' || rec.triggerMode === 'active' ? 'active' : 'active';
  const customPrompt = sanitizeCustomPrompt(rec.customPrompt);
  const permissionCap = isValidPermissionTier(rec.permissionCap) ? rec.permissionCap : undefined;
  const supervisionMode = sanitizeSupervisionMode(rec.supervisionMode);
  const checkIntervalSec = sanitizeCheckIntervalSec(rec.checkIntervalSec);
  const maxCorrectionRounds = sanitizeMaxCorrectionRounds(rec.maxCorrectionRounds);
  const maxConcurrency =
    rec.maxConcurrency !== undefined
      ? clampDispatchMaxConcurrency(rec.maxConcurrency)
      : DEFAULT_MAX_CONCURRENCY;
  const verifyCommand =
    typeof rec.verifyCommand === 'string' && rec.verifyCommand.trim()
      ? rec.verifyCommand.trim().replace(/[\r\n\0]/g, '').slice(0, MAX_VERIFY_COMMAND_CHARS)
      : undefined;
  return {
    enabled: rec.enabled === true,
    triggerMode,
    reuseSession: rec.reuseSession !== false,
    targets,
    customPrompt,
    supervisionMode,
    checkIntervalSec,
    maxCorrectionRounds,
    maxConcurrency,
    ...(permissionCap ? { permissionCap } : {}),
    ...(verifyCommand ? { verifyCommand } : {}),
  };
}

export function sanitizeAgentDispatchConfigFile(raw: unknown): AgentDispatchConfigFile {
  const empty = createEmptyAgentDispatchConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return empty;
  const rec = raw as Record<string, unknown>;
  const byAgentRaw = rec.byAgent;
  if (!byAgentRaw || typeof byAgentRaw !== 'object' || Array.isArray(byAgentRaw)) return empty;
  const byAgent: Record<string, CliDispatchConfig> = {};
  for (const [k, v] of Object.entries(byAgentRaw as Record<string, unknown>)) {
    const cleanKey = sanitizeIdToken(k, 48).toLowerCase();
    if (!cleanKey || /[/\\]/.test(cleanKey)) continue;
    byAgent[cleanKey] = sanitizeCliDispatchConfig(v);
  }
  return { version: 1, byAgent };
}

export function buildDispatchPolicyPrompt(
  targets: DispatchTargetConfig[],
  customPrompt?: string,
): string {
  const active = targets
    .filter((t) => t.enabled)
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id));
  if (active.length === 0) return '';

  const lines = [
    '<agent-dispatch mode="active">',
    'Executors via `dispatch_agent` (inspect/steer/stop/reset: `inspect_dispatched_worker`, `steer_dispatched_worker`, `stop_dispatched_worker`, `reset_dispatched_worker`):',
  ];
  for (const t of active) {
    const displayModel = formatDispatchModelLabel(t.model) || 'default';
    const parts = [`alias="${t.alias}"`, `agent="${t.agent}"`, `model="${displayModel}"`];
    if (t.effort) parts.push(`effort="${t.effort}"`);
    const note = t.roleNote ? `: ${t.roleNote}` : '';
    lines.push(`- ${parts.join(' ')}${note}`);
  }
  lines.push(
    'Rules:',
    '- Delegate coding/edits/tests via `dispatch_agent` (fan out in parallel). Handle Q&A, quick reads, or 1-line edits directly.',
    '- Async: `dispatch_agent` returns immediately. End turn; Kitsune wakes you with `<dispatch-result>` (done/error) or `<dispatch-check>` (milestone/stall/error-loop). Do NOT poll or sleep.',
    '- Supervise: on `<dispatch-check>` or `<dispatch-result>`, verify progress/files/checks; if wrong or stuck, call `steer_dispatched_worker` immediately (or `stop_dispatched_worker` if futile).',
    '- Give a self-contained `task`. Reuse (`fresh: false`) by default; `fresh: true` only for parallel same-target runs or if asked. Workers inherit your permissions and cannot sub-dispatch.',
  );
  const cleanCustom = sanitizeCustomPrompt(customPrompt);
  if (cleanCustom) {
    lines.push('<custom-dispatch-rules>', cleanCustom, '</custom-dispatch-rules>');
  }
  lines.push('</agent-dispatch>');
  return lines.join('\n');
}

function normalizeEffortEntries(raw: unknown): DispatchEffortOption[] {
  if (!Array.isArray(raw)) return [];
  const out: DispatchEffortOption[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item === 'string') {
      const id = item.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, label: id });
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const label =
        (typeof rec.label === 'string' && rec.label.trim()) ||
        (typeof rec.name === 'string' && rec.name.trim()) ||
        id;
      out.push({
        id,
        label,
        ...(rec.default === true ? { default: true } : {}),
        ...(rec.unavailable === true ? { unavailable: true } : {}),
      });
    }
  }
  return out;
}

export function normalizeDispatchCatalog(agent: string, raw: unknown): DispatchCatalogResponse {
  const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const models: DispatchModelOption[] = [];
  const seenModels = new Set<string>();

  if (Array.isArray(rec.models)) {
    for (const item of rec.models) {
      if (typeof item === 'string') {
        const id = item.trim();
        if (!id || seenModels.has(id)) continue;
        seenModels.add(id);
        models.push({ id, label: id });
      } else if (item && typeof item === 'object') {
        const m = item as Record<string, unknown>;
        const id = typeof m.id === 'string' ? m.id.trim() : '';
        if (!id || seenModels.has(id)) continue;
        seenModels.add(id);
        const label =
          (typeof m.label === 'string' && m.label.trim()) ||
          (typeof m.name === 'string' && m.name.trim()) ||
          id;
        const provider =
          typeof m.provider === 'string' && m.provider.trim()
            ? m.provider.trim()
            : typeof m.providerName === 'string' && m.providerName.trim()
              ? m.providerName.trim()
              : undefined;
        models.push({ id, label, ...(provider ? { provider } : {}) });
      }
    }
  }

  const defaultModelRaw = typeof rec.defaultModel === 'string' ? rec.defaultModel.trim() : '';
  const defaultModel = defaultModelRaw || models[0]?.id || null;

  const effortByModel: Record<string, DispatchEffortOption[]> = {};
  if (rec.effortByModel && typeof rec.effortByModel === 'object' && !Array.isArray(rec.effortByModel)) {
    for (const [modelId, list] of Object.entries(rec.effortByModel as Record<string, unknown>)) {
      const cleanId = modelId.trim();
      if (!cleanId) continue;
      const norm = normalizeEffortEntries(list);
      if (norm.length > 0) effortByModel[cleanId] = norm;
    }
  }

  const topEffort = normalizeEffortEntries(rec.effort);
  if (topEffort.length > 0) {
    if (defaultModel && !effortByModel[defaultModel]) {
      effortByModel[defaultModel] = topEffort;
    }
    if (Object.keys(effortByModel).length === 0) {
      for (const m of models) {
        effortByModel[m.id] = topEffort;
      }
    }
  }

  const defaultEffortRaw =
    typeof rec.defaultEffort === 'string' && rec.defaultEffort.trim()
      ? rec.defaultEffort.trim()
      : typeof rec.effort === 'string' && rec.effort.trim()
        ? rec.effort.trim()
        : null;
  const fallbackDefaultEffort =
    (defaultModel ? effortByModel[defaultModel]?.find((e) => e.default && !e.unavailable)?.id : null) ??
    null;

  return {
    ok: true,
    agent,
    models,
    defaultModel,
    effortByModel,
    defaultEffort: defaultEffortRaw || fallbackDefaultEffort,
  };
}

const FILE_MUTATION_TOOL_NAMES = new Set([
  'edit',
  'multiedit',
  'editfile',
  'fileedit',
  'filechange',
  'write',
  'writefile',
  'filewrite',
  'writetofile',
  'createfile',
  'updatefile',
  'deletefile',
  'notebookedit',
  'applypatch',
  'patch',
  'patchfile',
  'replace',
  'replacefilecontent',
  'multireplacefilecontent',
  'searchreplace',
  'strreplace',
  'strreplaceeditor',
  'strreplacebasededittool',
]);

const PATH_INPUT_KEYS = [
  'file_path',
  'notebook_path',
  'path',
  'target_file',
  'TargetFile',
  'filePath',
] as const;

function isFileMutationToolName(name: string): boolean {
  const norm = name.toLowerCase().replace(/[^a-z]/g, '');
  return norm.length > 0 && FILE_MUTATION_TOOL_NAMES.has(norm);
}

function cleanExtractedFilePath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw
    .trim()
    .replace(/\r?\n[\s\S]*$/, '')
    .replace(/^['"`]|['"`]$/g, '')
    .trim();
  if (!trimmed || trimmed === '/dev/null' || trimmed.includes('\u2026')) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return null;
  const cleaned = trimmed.replace(/[\\/]+$/, '');
  return cleaned || null;
}

function unescapeJsonFragment(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw.replace(/\\\\/g, '\\').replace(/\\"/g, '"');
  }
}

function extractPathsFromPatchText(
  text: string,
  jsonEscaped: boolean,
  add: (raw: unknown) => void,
): void {
  if (text.includes('*** ')) {
    const re = jsonEscaped
      ? /\*\*\* (?:Add|Update|Move to|Delete) File:\s*((?:[^\\\r\n"]|\\\\)+)/g
      : /\*\*\* (?:Add|Update|Move to|Delete) File:\s*([^\r\n]+)/g;
    for (const m of text.matchAll(re)) {
      const candidate = jsonEscaped ? m[1].replace(/\\\\/g, '\\') : m[1];
      add(candidate);
    }
  }
  if (text.includes('+++ b/')) {
    const re = jsonEscaped
      ? /(?:^|\\n)\+\+\+ b\/((?:[^\\\r\n"\t]|\\\\)+)/g
      : /(?:^|\r?\n)\+\+\+ b\/([^\r\n\t]+)/g;
    for (const m of text.matchAll(re)) {
      const candidate = jsonEscaped ? m[1].replace(/\\\\/g, '\\') : m[1];
      add(candidate);
    }
  }
}

function extractPathsFromInputObject(
  obj: Record<string, unknown>,
  add: (raw: unknown) => void,
): void {
  for (const key of PATH_INPUT_KEYS) {
    if (typeof obj[key] === 'string') add(obj[key]);
  }
  for (const listKey of ['files', 'changes'] as const) {
    const list = obj[listKey];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === 'string') {
        add(item);
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>;
        for (const key of PATH_INPUT_KEYS) {
          if (typeof rec[key] === 'string') add(rec[key]);
        }
      }
    }
  }
  for (const textKey of ['patch', 'diff', 'input', 'raw'] as const) {
    const val = obj[textKey];
    if (typeof val === 'string' && (val.includes('*** ') || val.includes('+++ b/'))) {
      extractPathsFromPatchText(val, false, add);
    }
  }
}

function extractPathFromSummary(summary: string): string | null {
  const s = summary.trim();
  if (!s) return null;
  let candidate = s;
  const colonIdx = s.indexOf(': ');
  if (colonIdx > 0 && colonIdx <= 24) {
    candidate = s.slice(colonIdx + 2).trim();
  } else {
    const spaceIdx = s.indexOf(' ');
    if (spaceIdx > 0 && spaceIdx <= 24 && !/[\\/]/.test(s.slice(0, spaceIdx))) {
      candidate = s.slice(spaceIdx + 1).trim();
    }
  }
  candidate = candidate.replace(/\s+\(\+\d+(?:\s*[,/]?\s*-\d+)?\)\s*$/, '').trim();
  const cleaned = cleanExtractedFilePath(candidate);
  if (!cleaned) return null;
  // Require at least a path separator or file extension so plain prose summaries are ignored.
  if (!/[\\/]|[A-Za-z0-9_-]\.[A-Za-z0-9_-]{1,16}$/.test(cleaned)) return null;
  return cleaned;
}

function mergeChangedFile(
  byPath: Map<string, DispatchChangedFile>,
  filePath: string,
  added: number,
  removed: number,
  binary: boolean,
): void {
  const prev = byPath.get(filePath);
  if (!prev) {
    byPath.set(filePath, {
      path: filePath,
      ...(added > 0 || removed > 0 ? { added, removed } : {}),
      ...(binary ? { binary: true } : {}),
    });
  } else {
    if (added > 0 || prev.added !== undefined) prev.added = (prev.added ?? 0) + added;
    if (removed > 0 || prev.removed !== undefined) prev.removed = (prev.removed ?? 0) + removed;
    if (binary) prev.binary = true;
  }
}

export function extractChangedFilesFromToolCalls(
  toolCalls: DispatchTurnSnapshotLike['toolCalls'],
  subAgents?: DispatchTurnSnapshotLike['subAgents'],
): DispatchChangedFile[] {
  const byPath = new Map<string, DispatchChangedFile>();

  const processCall = (call: DispatchToolCallLike | null | undefined) => {
    if (!call || typeof call !== 'object') return;
    if (call.status === 'failed' || call.status === 'running') return;

    const statFiles = call.stat?.files;
    if (Array.isArray(statFiles) && statFiles.length > 0) {
      for (const f of statFiles) {
        const p = cleanExtractedFilePath(f?.path);
        if (!p) continue;
        const added = typeof f.added === 'number' && Number.isFinite(f.added) ? f.added : 0;
        const removed = typeof f.removed === 'number' && Number.isFinite(f.removed) ? f.removed : 0;
        mergeChangedFile(byPath, p, added, removed, Boolean(f.binary));
      }
      return;
    }

    const name = typeof call.name === 'string' ? call.name.trim() : '';
    if (!isFileMutationToolName(name)) return;

    const extracted: string[] = [];
    const addPath = (raw: unknown) => {
      const p = cleanExtractedFilePath(raw);
      if (p && !extracted.includes(p)) extracted.push(p);
    };

    if (call.input && typeof call.input === 'object' && !Array.isArray(call.input)) {
      extractPathsFromInputObject(call.input as Record<string, unknown>, addPath);
    } else if (typeof call.input === 'string') {
      const raw = call.input.trim();
      if (raw.startsWith('{')) {
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = null;
        }
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          extractPathsFromInputObject(parsed as Record<string, unknown>, addPath);
        } else {
          // Truncated JSON string fallback (Kitsune tTi truncates large tool inputs)
          for (const key of PATH_INPUT_KEYS) {
            const m = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(raw);
            if (m) addPath(unescapeJsonFragment(m[1]));
          }
          extractPathsFromPatchText(raw, true, addPath);
        }
      } else if (raw) {
        extractPathsFromPatchText(raw, false, addPath);
      }
    }

    if (extracted.length === 0 && typeof call.summary === 'string') {
      const fromSummary = extractPathFromSummary(call.summary);
      if (fromSummary) addPath(fromSummary);
    }

    if (extracted.length === 0) return;

    const flatAdded =
      typeof call.stat?.added === 'number' && Number.isFinite(call.stat.added) ? call.stat.added : 0;
    const flatRemoved =
      typeof call.stat?.removed === 'number' && Number.isFinite(call.stat.removed)
        ? call.stat.removed
        : 0;
    const flatBinary = call.stat?.binary === true;

    for (const p of extracted) {
      mergeChangedFile(byPath, p, flatAdded, flatRemoved, flatBinary);
    }
  };

  if (Array.isArray(toolCalls)) {
    for (const call of toolCalls) processCall(call);
  }
  if (Array.isArray(subAgents)) {
    for (const sub of subAgents) {
      if (Array.isArray(sub?.tools)) {
        for (const subCall of sub.tools) processCall(subCall);
      }
    }
  }

  return [...byPath.values()];
}

export function summarizeUsage(
  raw: Record<string, unknown> | null | undefined,
): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Record<string, number> = {};
  const totals = (raw.sessionTotals && typeof raw.sessionTotals === 'object'
    ? raw.sessionTotals
    : raw) as Record<string, unknown>;
  const readNum = (obj: Record<string, unknown> | null | undefined, ...keys: string[]): number | undefined => {
    if (!obj) return undefined;
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        return Math.floor(v);
      }
    }
    return undefined;
  };
  const pick = (dest: string, ...keys: string[]) => {
    for (const k of keys) {
      const v = totals[k] ?? raw[k];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        out[dest] = Math.floor(v);
        return;
      }
    }
  };
  pick('inputTokens', 'input', 'inputTokens', 'promptTokens');
  pick('outputTokens', 'output', 'outputTokens', 'completionTokens');
  pick('cachedInputTokens', 'cachedInput', 'cachedInputTokens', 'cacheReadTokens', 'cachedTokens');

  // Match native AGY `Sne.stamp()` and Claude subagents:
  // `totalTokens = (contextUsedTokens || (input + cached + cacheWrite)) + (turnOutputTokens || output)`
  // instead of preferring Vibe's inflated multi-step cumulative `sessionTokenTotal`.
  const contextUsed = readNum(raw, 'contextUsedTokens');
  let contextTokens = contextUsed && contextUsed > 0 ? contextUsed : 0;
  if (contextTokens === 0) {
    const rawInput = readNum(raw, 'inputTokens', 'input', 'promptTokens');
    const rawCached = readNum(raw, 'cachedInputTokens', 'cachedInput', 'cacheReadTokens', 'cachedTokens');
    const rawCacheWrite = readNum(raw, 'cacheWriteTokens', 'cacheCreationTokens', 'cacheWrite') ?? 0;
    const input = rawInput ?? out.inputTokens ?? 0;
    const cached = rawCached ?? out.cachedInputTokens ?? 0;
    const cachedIncluded =
      raw.cachedInputIncluded === true ||
      (rawInput === undefined &&
        raw.sessionTotals != null &&
        typeof raw.sessionTotals === 'object' &&
        (raw.sessionTotals as Record<string, unknown>).cachedIncluded === true);
    contextTokens = cachedIncluded
      ? (input > 0 ? input : cached) + rawCacheWrite
      : input + cached + rawCacheWrite;
  }

  const turnOutput = readNum(raw, 'turnOutputTokens');
  const rawOutput = readNum(raw, 'outputTokens', 'output', 'completionTokens');
  const outputForTotal =
    turnOutput && turnOutput > 0
      ? turnOutput
      : rawOutput && rawOutput > 0
        ? rawOutput
        : out.outputTokens ?? 0;

  const computedTotal = contextTokens + outputForTotal;
  if (computedTotal > 0) {
    out.totalTokens = Math.floor(computedTotal);
  } else {
    pick('totalTokens', 'totalTokens', 'sessionTokenTotal');
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

const CONTEXT_PRESERVE_NON_NULL_KEYS = new Set([
  'contextUsedTokens',
  'contextPercent',
  'contextWindowTokens',
  'contextWindow',
]);

function mergeWithinRoundUsage(
  prev: Record<string, unknown> | null,
  next: Record<string, unknown>,
): Record<string, unknown> {
  if (!prev) return { ...next };
  const merged: Record<string, unknown> = { ...prev };
  for (const [k, v] of Object.entries(next)) {
    if (v === undefined) continue;
    if (v === null && CONTEXT_PRESERVE_NON_NULL_KEYS.has(k) && prev[k] != null) continue;
    merged[k] = v;
  }
  return merged;
}

function sumNullableNums(a: unknown, b: unknown): number | undefined {
  const aValid = typeof a === 'number' && Number.isFinite(a);
  const bValid = typeof b === 'number' && Number.isFinite(b);
  if (!aValid && !bValid) return undefined;
  return (aValid ? a : 0) + (bValid ? b : 0);
}

function combineAcrossRoundsUsage(
  priorRounds: Record<string, unknown> | undefined,
  currentRound: Record<string, unknown> | null | undefined,
): Record<string, unknown> | undefined {
  if (!priorRounds && !currentRound) return undefined;
  if (!priorRounds) return currentRound ? { ...currentRound } : undefined;
  if (!currentRound) return { ...priorRounds };

  const merged = mergeWithinRoundUsage(priorRounds, currentRound);

  for (const sumKey of ['turnOutputTokens', 'usageDeltaTokens', 'modelMs', 'reasoningTokens'] as const) {
    const summed = sumNullableNums(priorRounds[sumKey], currentRound[sumKey]);
    if (summed !== undefined) {
      merged[sumKey] = summed;
    }
  }

  const prevTotals =
    priorRounds.turnTotals && typeof priorRounds.turnTotals === 'object' && !Array.isArray(priorRounds.turnTotals)
      ? (priorRounds.turnTotals as Record<string, unknown>)
      : null;
  const currTotals =
    currentRound.turnTotals &&
    typeof currentRound.turnTotals === 'object' &&
    !Array.isArray(currentRound.turnTotals)
      ? (currentRound.turnTotals as Record<string, unknown>)
      : null;

  if (prevTotals && currTotals) {
    const summedTotals: Record<string, unknown> = { ...prevTotals, ...currTotals };
    const allKeys = new Set([...Object.keys(prevTotals), ...Object.keys(currTotals)]);
    for (const k of allKeys) {
      const pv = prevTotals[k];
      const cv = currTotals[k];
      if (
        (typeof pv === 'number' && Number.isFinite(pv)) ||
        (typeof cv === 'number' && Number.isFinite(cv))
      ) {
        summedTotals[k] =
          (typeof pv === 'number' && Number.isFinite(pv) ? pv : 0) +
          (typeof cv === 'number' && Number.isFinite(cv) ? cv : 0);
      }
    }
    merged.turnTotals = summedTotals;
  } else if (prevTotals || currTotals) {
    merged.turnTotals = { ...(currTotals ?? prevTotals) };
  }

  return merged;
}

function computeParagraphSeparator(existing: string, incoming: string): string {
  if (!existing || !incoming) return '';
  if (existing.endsWith('\n\n') || incoming.startsWith('\n\n')) return '';
  if (existing.endsWith('\n') || incoming.startsWith('\n')) return '\n';
  return '\n\n';
}

// ============================================================================
// Atomic Disk Persistence Helpers
// ============================================================================

function safeReadJson<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    if (!raw.trim()) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  const text = JSON.stringify(data, null, 2) + '\n';
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    try {
      fs.renameSync(tmp, filePath);
    } catch {
      fs.copyFileSync(tmp, filePath);
    }
  } finally {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
  }
}

interface PersistedWorkersFile {
  version: 1;
  workers: DispatchWorkerBinding[];
  knownWorkerKeys?: string[];
}

interface RetiredWorkerMeta {
  parentSessionKey: string;
  parentAgent: string;
  targetId: string;
  inheritedTier: PermissionTier;
}

function splitSessionKey(sessionKey: string | null | undefined): { agent: string; sessionId: string } | null {
  const s = typeof sessionKey === 'string' ? sessionKey.trim() : '';
  const idx = s.indexOf(':');
  if (idx <= 0 || idx === s.length - 1) return null;
  return { agent: s.slice(0, idx).toLowerCase(), sessionId: s.slice(idx + 1) };
}

interface InflightDispatch {
  workerSessionKey: string;
  taskId: string;
  dagTaskId?: string;
  dependsOn?: string[];
  claimedFiles?: string[];
  workdir?: string;
  baselineChangedFiles?: Set<string>;
  verifyCommand?: string;
  parentSessionKey: string;
  binding: DispatchWorkerBinding;
  target: DispatchTargetConfig;
  keepReusableSlot: boolean;
  idxKey: string;
  reused: boolean;
  startedAt: number;
  lastActivityAt: number;
  lastProgressFingerprint: string;
  lastCheckSentAt: number;
  lastAlert: DispatchWatchdogAlert | null;
  lastAlertDetail: string | null;
  settled: boolean;
  cancelled?: boolean;
  isKswarm?: boolean;
  swarmId?: string;
  swarmMember?: string;
}

interface PendingDispatchCheck {
  workerSessionKey: string;
  target: string;
  agent: string;
  model: string | null;
  reason: DispatchWatchdogAlert;
  detail: string;
  elapsedMs: number;
  correctionRounds: number;
  maxCorrectionRounds: number;
  phase: string;
  activeTool: DispatchLiveToolSummary | null;
  recentTools: DispatchLiveToolSummary[];
  changedFiles: DispatchChangedFile[];
  pendingInteraction: string | null;
  textPreview: string;
}

interface PendingDispatchReport {
  workerSessionKey: string;
  taskId: string;
  dagTaskId?: string;
  target: string;
  targetId: string;
  agent: string;
  model: string | null;
  inheritedTier: PermissionTier;
  reused: boolean;
  turns: number;
  durationMs: number;
  status: 'completed' | 'error';
  changedFiles: DispatchChangedFile[];
  verifyResult?: DispatchVerifyResult | null;
  usage?: Record<string, number>;
  reply: string;
  error?: string;
}

const PARENT_DELIVERY_SETTLE_DELAY_MS = 50;
const PARENT_RETRY_DELAYS_MS = [300, 600, 1200, 2400, 4800, 8000] as const;
const DEFAULT_MAX_REPORT_DELIVERY_ATTEMPTS = 6;

export function truncateReplyHeadTail(
  rawReply: string,
  workerSessionKey: string,
  maxChars = MAX_REPLY_CHARS,
): string {
  if (rawReply.length <= maxChars) return rawReply;
  const headChars = Math.max(100, Math.floor(maxChars * 0.6));
  const tailChars = Math.max(80, Math.floor(maxChars * 0.35));
  if (headChars + tailChars >= rawReply.length) return rawReply;
  const omitted = rawReply.length - headChars - tailChars;
  return `${rawReply.slice(0, headChars)}\n\n[... truncated ${omitted} chars; full output in session ${workerSessionKey} ...]\n\n${rawReply.slice(rawReply.length - tailChars)}`;
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatDispatchWakeupPrompt(
  reports: PendingDispatchReport[],
  stillRunningCount: number,
): string {
  const blocks: string[] = [];
  for (const r of reports) {
    const displayModel = formatDispatchModelLabel(r.model);
    const verifyStatus =
      r.verifyResult && r.verifyResult.status !== 'skipped' ? r.verifyResult.status : null;
    const attrs = [
      `target="${escapeXmlAttr(r.target)}"`,
      `agent="${escapeXmlAttr(r.agent)}"`,
      ...(displayModel ? [`model="${escapeXmlAttr(displayModel)}"`] : []),
      `workerSessionKey="${escapeXmlAttr(r.workerSessionKey)}"`,
      `status="${r.status}"`,
      ...(verifyStatus ? [`verify="${escapeXmlAttr(verifyStatus)}"`] : []),
      ...(r.dagTaskId ? [`taskId="${escapeXmlAttr(r.dagTaskId)}"`] : []),
      `reused="${r.reused ? 'true' : 'false'}"`,
      `turns="${r.turns}"`,
      `durationMs="${r.durationMs}"`,
    ].join(' ');

    const lines: string[] = [`<dispatch-result ${attrs}>`];
    if (r.error) {
      lines.push(`Error: ${r.error}`);
    }
    if (r.verifyResult && r.verifyResult.status !== 'skipped') {
      const cmdLabel = r.verifyResult.command ? ` (${r.verifyResult.command})` : '';
      const exitLabel =
        typeof r.verifyResult.exitCode === 'number' ? ` exit=${r.verifyResult.exitCode}` : '';
      lines.push(`Verification: ${r.verifyResult.status}${cmdLabel}${exitLabel}`);
      if (r.verifyResult.outputTail) {
        lines.push(`Verification output:\n${r.verifyResult.outputTail}`);
      }
    }
    if (r.changedFiles.length > 0) {
      const fileList = r.changedFiles
        .map((f) => {
          const stats: string[] = [];
          if (typeof f.added === 'number' || typeof f.removed === 'number') {
            stats.push(`+${f.added ?? 0}/-${f.removed ?? 0}`);
          }
          if (f.binary) stats.push('binary');
          return stats.length > 0 ? `${f.path} (${stats.join(', ')})` : f.path;
        })
        .join(', ');
      lines.push(`Changed files: ${fileList}`);
    }
    if (r.usage && Object.keys(r.usage).length > 0) {
      const parts: string[] = [];
      if (r.usage.inputTokens !== undefined) parts.push(`in=${r.usage.inputTokens}`);
      if (r.usage.outputTokens !== undefined) parts.push(`out=${r.usage.outputTokens}`);
      if (r.usage.cachedInputTokens !== undefined) parts.push(`cached=${r.usage.cachedInputTokens}`);
      if (r.usage.totalTokens !== undefined) parts.push(`total=${r.usage.totalTokens}`);
      if (parts.length > 0) lines.push(`Usage: ${parts.join(' ')}`);
    }
    if (r.reply) {
      lines.push(truncateReplyHeadTail(r.reply, r.workerSessionKey));
    } else if (!r.error) {
      lines.push('(no text output)');
    }
    lines.push('</dispatch-result>');
    blocks.push(lines.join('\n'));
  }

  if (stillRunningCount > 0) {
    blocks.push(
      `<dispatch-pending running="${stillRunningCount}">${stillRunningCount} other worker(s) still running; Kitsune will wake you when they finish.</dispatch-pending>`,
    );
  }
  return blocks.join('\n\n');
}

function summarizeLiveTools(
  toolCalls: DispatchTurnSnapshotLike['toolCalls'],
): {
  activeTool: DispatchLiveToolSummary | null;
  recentTools: DispatchLiveToolSummary[];
  toolCallCount: number;
} {
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
    return { activeTool: null, recentTools: [], toolCallCount: 0 };
  }
  let activeTool: DispatchLiveToolSummary | null = null;
  const recent: DispatchLiveToolSummary[] = [];
  for (let i = toolCalls.length - 1; i >= 0; i -= 1) {
    const tc = toolCalls[i];
    if (!tc || typeof tc !== 'object') continue;
    const name = typeof tc.name === 'string' && tc.name.trim() ? tc.name.trim() : 'tool';
    const status = typeof tc.status === 'string' && tc.status.trim() ? tc.status.trim() : 'done';
    const summary =
      typeof tc.summary === 'string' && tc.summary.trim()
        ? tc.summary.trim().slice(0, 120)
        : undefined;
    const item: DispatchLiveToolSummary = { name, status, ...(summary ? { summary } : {}) };
    if (!activeTool && (status === 'running' || status === 'pending' || status === 'in_progress')) {
      activeTool = item;
    }
    if (recent.length < 8) {
      recent.push(item);
    }
  }
  recent.reverse();
  return { activeTool, recentTools: recent, toolCallCount: toolCalls.length };
}

function extractTextPreview(raw: unknown, maxLen = 180): string {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const lines = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return '';
  const tail = lines[lines.length - 1];
  return tail.length > maxLen ? `${tail.slice(0, maxLen - 1)}…` : tail;
}

function extractRecentOutputLines(raw: unknown, maxLines = 6, maxLineLen = 220): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const lines = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];
  return lines.slice(-maxLines).map((l) => (l.length > maxLineLen ? `${l.slice(0, maxLineLen - 1)}…` : l));
}

function buildPendingInteractionDetail(
  inter: NonNullable<DispatchTurnSnapshotLike['interactions']>[number] | null | undefined,
): DispatchPendingInteraction | null {
  if (!inter) return null;
  const id =
    (typeof inter.id === 'string' && inter.id.trim()) ||
    (typeof inter.promptId === 'string' && inter.promptId.trim()) ||
    undefined;
  const kind = typeof inter.kind === 'string' && inter.kind.trim() ? inter.kind.trim() : 'approval';
  const title =
    (typeof inter.title === 'string' && inter.title.trim()) ||
    (typeof inter.kind === 'string' && inter.kind.trim()) ||
    'Waiting for approval';
  const detail =
    typeof inter.detail === 'string' && inter.detail.trim() ? inter.detail.trim() : undefined;
  const options = Array.isArray(inter.options) && inter.options.length > 0 ? inter.options : undefined;
  return {
    ...(id ? { id } : {}),
    kind,
    title,
    ...(detail ? { detail } : {}),
    ...(options ? { options } : {}),
  };
}

function detectConsecutiveToolErrors(
  toolCalls: DispatchTurnSnapshotLike['toolCalls'],
): number {
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) return 0;
  let consecutive = 0;
  for (let i = toolCalls.length - 1; i >= 0; i -= 1) {
    const st = String(toolCalls[i]?.status ?? '').toLowerCase();
    if (st === 'running' || st === 'pending' || st === 'in_progress') continue;
    if (st === 'failed' || st === 'error') {
      consecutive += 1;
    } else {
      break;
    }
  }
  return consecutive;
}

function detectToolErrorLoop(
  toolCalls: DispatchTurnSnapshotLike['toolCalls'],
): { triggered: boolean; detail: string } {
  const consecutive = detectConsecutiveToolErrors(toolCalls);
  if (consecutive >= CONSECUTIVE_TOOL_ERROR_THRESHOLD) {
    return {
      triggered: true,
      detail: `Worker hit ${consecutive} consecutive failed tool calls.`,
    };
  }
  if (!Array.isArray(toolCalls) || toolCalls.length < SLIDING_TOOL_ERROR_THRESHOLD) {
    return { triggered: false, detail: '' };
  }
  const settled: string[] = [];
  for (let i = toolCalls.length - 1; i >= 0 && settled.length < SLIDING_TOOL_WINDOW_SIZE; i -= 1) {
    const st = String(toolCalls[i]?.status ?? '').toLowerCase();
    if (st === 'running' || st === 'pending' || st === 'in_progress') continue;
    settled.push(st);
  }
  if (settled.length < SLIDING_TOOL_ERROR_THRESHOLD) {
    return { triggered: false, detail: '' };
  }
  const windowFailures = settled.filter((st) => st === 'failed' || st === 'error').length;
  if (windowFailures >= SLIDING_TOOL_ERROR_THRESHOLD) {
    return {
      triggered: true,
      detail: `Worker hit ${windowFailures}/${settled.length} failed tool calls in recent window.`,
    };
  }
  return { triggered: false, detail: '' };
}

function computeSnapshotFingerprint(snap: DispatchTurnSnapshotLike | null): string {
  if (!snap) return 'none';
  const tcLen = Array.isArray(snap.toolCalls) ? snap.toolCalls.length : 0;
  const lastTc = tcLen > 0 ? snap.toolCalls![tcLen - 1] : null;
  const textLen = typeof snap.text === 'string' ? snap.text.length : 0;
  const interLen = Array.isArray(snap.interactions) ? snap.interactions.length : 0;
  return `${snap.phase ?? ''}|${tcLen}|${lastTc?.name ?? ''}:${lastTc?.status ?? ''}|${textLen}|${interLen}`;
}

export function formatDispatchCheckPrompt(checks: PendingDispatchCheck[]): string {
  const blocks: string[] = [];
  for (const c of checks) {
    const displayModel = formatDispatchModelLabel(c.model);
    const attrs = [
      `target="${escapeXmlAttr(c.target)}"`,
      `agent="${escapeXmlAttr(c.agent)}"`,
      ...(displayModel ? [`model="${escapeXmlAttr(displayModel)}"`] : []),
      `workerSessionKey="${escapeXmlAttr(c.workerSessionKey)}"`,
      `reason="${escapeXmlAttr(c.reason)}"`,
      `elapsedMs="${Math.max(0, Math.round(c.elapsedMs))}"`,
      `correctionRounds="${c.correctionRounds}"`,
      `maxCorrectionRounds="${c.maxCorrectionRounds}"`,
    ].join(' ');
    const lines: string[] = [`<dispatch-check ${attrs}>`];
    lines.push(`Trigger: ${c.detail}`);
    lines.push(`Phase: ${c.phase}`);
    if (c.pendingInteraction) {
      lines.push(`Pending interaction: ${c.pendingInteraction}`);
    }
    if (c.activeTool) {
      lines.push(
        `Active tool: ${c.activeTool.name}${c.activeTool.summary ? ` (${c.activeTool.summary})` : ''} [${c.activeTool.status}]`,
      );
    }
    if (c.recentTools.length > 0) {
      const toolStr = c.recentTools
        .map((t) => `${t.name}${t.summary ? `:${t.summary}` : ''}[${t.status}]`)
        .join(', ');
      lines.push(`Recent tools: ${toolStr}`);
    }
    if (c.changedFiles.length > 0) {
      const fileList = c.changedFiles
        .map((f) => {
          const stats: string[] = [];
          if (typeof f.added === 'number' || typeof f.removed === 'number') {
            stats.push(`+${f.added ?? 0}/-${f.removed ?? 0}`);
          }
          if (f.binary) stats.push('binary');
          return stats.length > 0 ? `${f.path} (${stats.join(', ')})` : f.path;
        })
        .join(', ');
      lines.push(`Changed files: ${fileList}`);
    }
    if (c.textPreview) {
      lines.push(`Latest output: ${c.textPreview}`);
    }
    lines.push(
      'Action: Verify if the worker is progressing correctly. If wrong, stuck, or drifting, call `steer_dispatched_worker` to correct it (or `stop_dispatched_worker` to abort). Otherwise briefly acknowledge and wait.',
    );
    lines.push('</dispatch-check>');
    blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n');
}

function extractFailureText(
  snap: DispatchTurnSnapshotLike | null,
  failure: unknown,
): string | null {
  if (snap?.error && String(snap.error).trim()) {
    return String(snap.error).trim();
  }
  if (!failure) {
    if (snap?.incomplete) return 'Worker turn ended incomplete.';
    return null;
  }
  if (failure instanceof Error) return failure.message || String(failure);
  if (typeof failure === 'string') return failure.trim() || null;
  if (typeof failure === 'object') {
    const rec = failure as Record<string, unknown>;
    if (typeof rec.error === 'string' && rec.error.trim()) return rec.error.trim();
    if (typeof rec.message === 'string' && rec.message.trim()) return rec.message.trim();
    if (rec.incomplete === true) return 'Worker turn ended incomplete.';
  }
  return String(failure);
}

// ============================================================================
// Agent Dispatch Service
// ============================================================================

export function createAgentDispatchService(options: AgentDispatchServiceOptions) {
  const host = options.host ?? null;
  const homeDir = path.resolve(options.homeDir);
  const log = (msg: string) => options.log?.(`[agent-dispatch] ${msg}`);
  const configFile = path.join(homeDir, 'agent-dispatch.json');
  const workersFile = path.join(homeDir, 'agent-dispatch-workers.json');

  let disposed = false;
  let configCache: AgentDispatchConfigFile | null = null;
  let cachedCliRows: { rows: Array<{ id: string; label?: string; installed?: boolean }>; expiresAt: number } | null =
    null;
  let cliRowsInflight: Promise<Array<{ id: string; label?: string; installed?: boolean }>> | null = null;
  const catalogCache = new Map<string, { payload: DispatchCatalogResponse; expiresAt: number }>();
  const catalogInflight = new Map<string, Promise<DispatchCatalogResponse>>();
  let atomCatalogChain: Promise<unknown> = Promise.resolve();

  // Active reusable (or currently running) delegated worker bindings.
  const workerByKey = new Map<string, DispatchWorkerBinding>();
  // Reverse lookup: `${parentSessionKey}\0${slotKey}` -> workerSessionKey (active reusable slot only).
  const slotToWorkerKey = new Map<string, string>();
  // Persisted set of ALL delegated worker sessionKeys ever created (strict anti-recursion even after eviction/reset).
  const knownWorkerKeys = new Set<string>();
  // Bounded in-memory permission lookup metadata for retired/evicted workers (never escalates).
  const retiredWorkerMeta = new Map<string, RetiredWorkerMeta>();
  // Bounded LRU tracking last delivered policy signature per brain sessionKey for zero-bust mid-session toggles.
  const sessionPolicySig = new Map<string, string>();
  // Active async delegated worker turns (keyed by actual workerSessionKey).
  const inflightDispatches = new Map<string, InflightDispatch>();
  // Count of concurrent `dispatch_agent` launches still awaiting workdir/host.prompt per parentSessionKey.
  const pendingLaunchCountByParent = new Map<string, number>();
  // Count of workers currently inside async handleWorkerSettled (between inflight removal and report enqueue).
  const settlingWorkerCountByParent = new Map<string, number>();
  // Parents with an active (unfinished) dispatch mission; cleared once Brain settles idle with no pending work.
  const activeMissionParents = new Set<string>();
  // Parents woken with a <dispatch-result> whose follow-up Brain turn has not yet settled.
  const awaitingBrainAfterReport = new Map<string, { taskId: string | null; wokenAt: number }>();
  // Last observed parentBusy state per parentSessionKey for edge-triggered SSE pushes on host.onSession.
  const lastParentBusyByKey = new Map<string, boolean>();
  // Last projected backgroundJobs structural signature per parentSessionKey to avoid redundant session list pushes.
  const lastBgJobsSigByParent = new Map<string, string>();
  // Re-entrancy guard for cascading stop when user clicks Stop on the Brain session.
  const stoppingParents = new Set<string>();
  // Monotonic stop epoch per parentSessionKey to abort in-flight launches/settlements across user Stop.
  const parentStopEpoch = new Map<string, number>();
  // Monotonic per-parent turn settlement counter to detect synchronous settlement during host.prompt.
  const parentSettleSeq = new Map<string, number>();
  // Persistent buffered worker completion reports + dead-letter queue (keyed by parentSessionKey).
  const reportQueue = new PersistentReportQueue<PendingDispatchReport>(homeDir);
  // AGY-compatible per-run `/kswarm` store under `<homeDir>/kswarms/<safeParentKey>/<swarmId>/`.
  const kswarmStore = new KswarmRunStore(homeDir);
  // Sessions where the user explicitly invoked `/kswarm` (restored from kswarms/ on startup, cleaned up on parent delete).
  const swarmSessions = new Set<string>();
  const activeSwarmIdByParent = new Map<string, string>();
  const kswarmWorkerMeta = new Map<string, { parentSessionKey: string; swarmId: string; member: string }>();
  const ephemeralWorkerKeys = new Set<string>();
  const cleaningEphemeralWorkers = new Set<string>();
  let pendingTurn1SwarmGoal: string | null = null;
  // Universal in-flight KSwarm turn holds (parentSessionKey -> active Runner hold).
  type KswarmHoldWakeAction =
    | { kind: 'steer' }
    | { kind: 'wakeup' }
    | { kind: 'aborted' }
    | { kind: 'done' };
  interface KswarmTurnHold {
    sessionKey: string;
    taskId: string;
    state: 'running_round' | 'holding';
    emit: (event: KswarmDriverEvent) => void;
    signal: AbortSignal;
    pendingSteers: Array<{ text: string; attachments?: unknown[] }>;
    resolveHold: ((action: KswarmHoldWakeAction) => void) | null;
  }
  const activeKswarmHolds = new Map<string, KswarmTurnHold>();
  // DAG task dependency graph & shared blackboard notes per parentSessionKey.
  const taskGraph = new DispatchTaskGraph();
  const blackboard = new DispatchBlackboard({ homeDir });
  // Stored launch arguments for blocked/pending DAG tasks awaiting dependencies.
  const pendingDagPayloads = new Map<
    string,
    { rawArgs: Record<string, unknown>; target: DispatchTargetConfig }
  >();
  // Coalesced pending <dispatch-check> alerts when parent is busy (parentSessionKey -> workerSessionKey -> check).
  const pendingChecksByParent = new Map<string, Map<string, PendingDispatchCheck>>();
  // Recently completed/stopped/errored workers per parentSessionKey (5-min retention for UI handoff summary).
  const recentWorkersByParent = new Map<string, DispatchWorkerLiveProgress[]>();
  // Last verification gate result, workdir, and DAG/file-claim metadata per workerSessionKey.
  const workerVerifyResults = new Map<string, DispatchVerifyResult>();
  const workerWorkdirs = new Map<string, string>();
  const workerDagMeta = new Map<
    string,
    { taskId?: string; dependsOn?: string[]; claimedFiles?: string[] }
  >();
  // Active SSE listeners for live push updates.
  interface SseSubscriber {
    parentSessionKey: string | null;
    send: (event: string, data: unknown) => void;
    close: () => void;
  }
  const sseSubscribers = new Set<SseSubscriber>();
  // Re-entrancy guard preventing concurrent parent wakeup prompts for the same parentSessionKey.
  const deliveringParents = new Set<string>();
  // Scheduled delivery / backoff retry timers per parentSessionKey.
  const parentDeliveryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const parentRetryCounts = new Map<string, number>();
  // Tracks brain-initiated correction rounds per workerSessionKey (bounded by maxCorrectionRounds).
  const workerCorrectionRounds = new Map<string, number>();
  // Zero-token supervision watchdog timer (active ONLY while inflightDispatches.size > 0).
  let watchdogTimer: ReturnType<typeof setInterval> | null = null;
  const watchdogTickMs =
    typeof options.watchdogTickMs === 'number' && Number.isFinite(options.watchdogTickMs) && options.watchdogTickMs > 0
      ? Math.max(10, Math.floor(options.watchdogTickMs))
      : DEFAULT_WATCHDOG_TICK_MS;
  const stallThresholdMs =
    typeof options.stallThresholdMs === 'number' && Number.isFinite(options.stallThresholdMs) && options.stallThresholdMs > 0
      ? Math.max(20, Math.floor(options.stallThresholdMs))
      : DEFAULT_STALL_THRESHOLD_MS;
  const checkCooldownMs =
    typeof options.checkCooldownMs === 'number' && Number.isFinite(options.checkCooldownMs) && options.checkCooldownMs >= 0
      ? Math.floor(options.checkCooldownMs)
      : DEFAULT_CHECK_COOLDOWN_MS;
  const maxReportDeliveryAttempts =
    typeof options.maxReportDeliveryAttempts === 'number' &&
    Number.isFinite(options.maxReportDeliveryAttempts) &&
    options.maxReportDeliveryAttempts >= 1
      ? Math.floor(options.maxReportDeliveryAttempts)
      : DEFAULT_MAX_REPORT_DELIVERY_ATTEMPTS;
  const reportRetryDelaysMs: readonly number[] =
    Array.isArray(options.reportRetryDelaysMs) && options.reportRetryDelaysMs.length > 0
      ? options.reportRetryDelaysMs
      : PARENT_RETRY_DELAYS_MS;
  const stopPollIntervalMs =
    typeof options.stopPollIntervalMs === 'number' && Number.isFinite(options.stopPollIntervalMs) && options.stopPollIntervalMs > 0
      ? Math.max(5, Math.floor(options.stopPollIntervalMs))
      : STOP_POLL_INTERVAL_MS;
  const stopSettleTimeoutMs =
    typeof options.stopSettleTimeoutMs === 'number' && Number.isFinite(options.stopSettleTimeoutMs) && options.stopSettleTimeoutMs >= 0
      ? Math.floor(options.stopSettleTimeoutMs)
      : STOP_SETTLE_TIMEOUT_MS;
  const sseHeartbeatIntervalMs =
    typeof options.sseHeartbeatIntervalMs === 'number' &&
    Number.isFinite(options.sseHeartbeatIntervalMs) &&
    options.sseHeartbeatIntervalMs > 0
      ? Math.max(50, Math.floor(options.sseHeartbeatIntervalMs))
      : SSE_HEARTBEAT_INTERVAL_MS;
  let unsubTurnSettled: (() => void) | null = null;
  let unsubSession: (() => void) | null = null;

  function dagPayloadKey(parentSessionKey: string, taskId: string): string {
    return `${parentSessionKey}\0${taskId}`;
  }

  function hasSseSubscriberFor(parentSessionKey: string): boolean {
    for (const sub of sseSubscribers) {
      if (!sub.parentSessionKey || sub.parentSessionKey === parentSessionKey) {
        return true;
      }
    }
    return false;
  }

  function incSettlingWorker(parentSessionKey: string): void {
    settlingWorkerCountByParent.set(
      parentSessionKey,
      (settlingWorkerCountByParent.get(parentSessionKey) ?? 0) + 1,
    );
  }

  function decSettlingWorker(parentSessionKey: string): void {
    const next = (settlingWorkerCountByParent.get(parentSessionKey) ?? 0) - 1;
    if (next > 0) {
      settlingWorkerCountByParent.set(parentSessionKey, next);
    } else {
      settlingWorkerCountByParent.delete(parentSessionKey);
    }
  }

  function countPendingDagTasks(parentSessionKey: string): number {
    let count = 0;
    for (const node of taskGraph.getTasks(parentSessionKey)) {
      if (node.status === 'pending' || node.status === 'blocked') {
        count += 1;
      }
    }
    return count;
  }

  function countPendingReports(parentSessionKey: string): number {
    return (
      reportQueue.getPending(parentSessionKey).length +
      (deliveringParents.has(parentSessionKey) ? 1 : 0) +
      (settlingWorkerCountByParent.get(parentSessionKey) ?? 0)
    );
  }

  function isParentBusyOrWaking(parentSessionKey: string): boolean {
    return isParentBusy(parentSessionKey) || awaitingBrainAfterReport.has(parentSessionKey);
  }

  function hasPendingDispatchWork(parentSessionKey: string): boolean {
    if (countRunningWorkersForParent(parentSessionKey) > 0) return true;
    if ((pendingLaunchCountByParent.get(parentSessionKey) ?? 0) > 0) return true;
    if ((settlingWorkerCountByParent.get(parentSessionKey) ?? 0) > 0) return true;
    if (countPendingDagTasks(parentSessionKey) > 0) return true;
    if (reportQueue.getPending(parentSessionKey).length > 0) return true;
    if (deliveringParents.has(parentSessionKey)) return true;
    if ((pendingChecksByParent.get(parentSessionKey)?.size ?? 0) > 0) return true;
    if (reportQueue.getDeadLetters(parentSessionKey).length > 0) return true;
    for (const b of workerByKey.values()) {
      if (
        b.parentSessionKey === parentSessionKey &&
        (b.status === 'running' || b.status === 'stopping')
      ) {
        return true;
      }
    }
    return false;
  }

  function syncMissionActive(parentSessionKey: string): boolean {
    if (hasPendingDispatchWork(parentSessionKey)) {
      activeMissionParents.add(parentSessionKey);
      return true;
    }
    if (!activeMissionParents.has(parentSessionKey)) {
      return false;
    }
    if (isParentBusyOrWaking(parentSessionKey)) {
      return true;
    }
    activeMissionParents.delete(parentSessionKey);
    return false;
  }

  function cleanBackgroundJobBrief(raw: string | null | undefined, maxLen = 56): string {
    if (typeof raw !== 'string') return '';
    const line = raw
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((l) =>
        l
          .trim()
          .replace(/^#{1,6}\s+/, '')
          .replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/[*_`~]/g, '')
          .replace(/\s+/g, ' ')
          .trim(),
      )
      .find(Boolean);
    if (!line) return '';
    return line.length > maxLen ? `${line.slice(0, maxLen - 1).trimEnd()}…` : line;
  }

  /**
   * Projects active dispatched workers, queued/blocked DAG tasks, and pre-wakeup handoff
   * work onto the parent Brain session's native `backgroundJobs` field.
   * This keeps the Brain chat in active running state (sidebar running dot, composer Stop
   * button while still allowing messages, and live background strip) until Brain settles
   * idle with all dispatched work complete, without marking Brain itself busy for wakeups.
   */
  function getBackgroundJobsForParent(
    parentSessionKey: string | null | undefined,
  ): DispatchBackgroundJob[] | null {
    const cleanKey = typeof parentSessionKey === 'string' ? parentSessionKey.trim() : '';
    if (!cleanKey || disposed) return null;

    const now = Date.now();
    const hasKswarmTurnHold = activeKswarmHolds.has(cleanKey);
    const jobs: DispatchBackgroundJob[] = [];
    const seenWorkerKeys = new Set<string>();
    const tasks = taskGraph.getTasks(cleanKey);
    const taskByWorker = new Map<string, (typeof tasks)[number]>();
    for (const t of tasks) {
      if (t.workerSessionKey) taskByWorker.set(t.workerSessionKey, t);
    }

    for (const entry of inflightDispatches.values()) {
      if (entry.parentSessionKey !== cleanKey || entry.settled || entry.cancelled) continue;
      if (hasKswarmTurnHold && entry.isKswarm) {
        seenWorkerKeys.add(entry.workerSessionKey);
        continue;
      }
      seenWorkerKeys.add(entry.workerSessionKey);
      const snap = host?.snapshotFor?.(entry.workerSessionKey)?.snapshot ?? null;
      const { activeTool } = summarizeLiveTools(snap?.toolCalls);
      const firstInter =
        Array.isArray(snap?.interactions) && snap.interactions.length > 0
          ? snap.interactions[0]
          : null;
      const dagTask = entry.dagTaskId
        ? taskGraph.getTask(cleanKey, entry.dagTaskId)
        : taskByWorker.get(entry.workerSessionKey) ?? null;
      const brief = cleanBackgroundJobBrief(dagTask?.task);
      const alias = entry.target.alias || entry.binding.targetAlias || entry.target.agent;
      const description = brief ? `${alias} · ${brief}` : alias;
      const activeToolName = activeTool?.name ? activeTool.name.trim() : null;
      const activeToolSummary = activeTool?.summary
        ? cleanBackgroundJobBrief(activeTool.summary, 64)
        : activeToolName;
      const summary = firstInter
        ? String(firstInter.title || firstInter.kind || 'Awaiting approval').trim()
        : activeToolSummary || null;
      jobs.push({
        id: `dispatch:${entry.workerSessionKey}`,
        description,
        kind: 'local_agent',
        status: 'running',
        detail: null,
        endedAt: null,
        startedAt: entry.startedAt || now,
        toolUseId: null,
        ...(entry.target.model ? { model: entry.target.model } : {}),
        progress: {
          toolUses: Array.isArray(snap?.toolCalls) ? snap.toolCalls.length : 0,
          lastTool: activeToolName,
          summary,
        },
      });
    }

    for (const binding of workerByKey.values()) {
      if (binding.parentSessionKey !== cleanKey) continue;
      if (binding.status !== 'running' && binding.status !== 'stopping') continue;
      if (seenWorkerKeys.has(binding.workerSessionKey)) continue;
      if (
        hasKswarmTurnHold &&
        (ephemeralWorkerKeys.has(binding.workerSessionKey) ||
          kswarmWorkerMeta.has(binding.workerSessionKey))
      ) {
        continue;
      }
      seenWorkerKeys.add(binding.workerSessionKey);
      const dagTask = taskByWorker.get(binding.workerSessionKey) ?? null;
      const brief = cleanBackgroundJobBrief(dagTask?.task);
      const alias = binding.targetAlias || binding.workerAgent;
      jobs.push({
        id: `dispatch:${binding.workerSessionKey}`,
        description: brief ? `${alias} · ${brief}` : alias,
        kind: 'local_agent',
        status: 'running',
        detail: null,
        endedAt: null,
        startedAt: binding.lastUsedAt || now,
        toolUseId: null,
        ...(binding.workerModel ? { model: binding.workerModel } : {}),
      });
    }

    if (!(hasKswarmTurnHold && swarmSessions.has(cleanKey))) {
      for (const node of tasks) {
        if (node.status !== 'pending' && node.status !== 'blocked') continue;
        const brief = cleanBackgroundJobBrief(node.task);
        const alias = node.targetAlias || node.taskId;
        jobs.push({
          id: `dispatch-dag:${node.taskId}`,
          description: brief ? `${alias} · ${brief}` : alias,
          kind: 'local_agent',
          status: 'running',
          detail: null,
          endedAt: null,
          startedAt: node.createdAt || now,
          toolUseId: null,
          progress: {
            toolUses: 0,
            lastTool: null,
            summary: node.status === 'blocked' ? 'Waiting on dependency' : 'Queued',
          },
        });
      }
    }

    // Flicker-free handoff job while workers are settling/verifying or reports are about to wake
    // an idle Brain session. Once Brain itself becomes busy (streaming synthesis) or owns a live
    // KSwarm turn hold, Brain's own live turn owns the active UI state.
    if (jobs.length === 0 && !hasKswarmTurnHold && !isParentBusy(cleanKey)) {
      const awaiting = awaitingBrainAfterReport.get(cleanKey);
      const awaitingFresh = Boolean(awaiting && now - awaiting.wokenAt < 15_000);
      const hasHandoffWork =
        (pendingLaunchCountByParent.get(cleanKey) ?? 0) > 0 ||
        (settlingWorkerCountByParent.get(cleanKey) ?? 0) > 0 ||
        reportQueue.getPending(cleanKey).length > 0 ||
        deliveringParents.has(cleanKey) ||
        (pendingChecksByParent.get(cleanKey)?.size ?? 0) > 0 ||
        awaitingFresh;
      if (hasHandoffWork) {
        const recent = recentWorkersByParent.get(cleanKey);
        const startedAt =
          awaiting?.wokenAt ??
          (recent && recent.length > 0 ? recent[0].startedAt : now);
        jobs.push({
          id: `dispatch-handoff:${cleanKey}`,
          description: 'Agent Dispatch · Synthesizing results',
          kind: 'local_agent',
          status: 'running',
          detail: null,
          endedAt: null,
          startedAt: startedAt || now,
          toolUseId: null,
        });
      }
    }

    return jobs.length > 0 ? jobs : null;
  }

  function syncParentBackgroundJobs(
    parentSessionKey: string,
    opts?: { forceEmit?: boolean },
  ): void {
    if (disposed || !parentSessionKey) return;
    const jobs = getBackgroundJobsForParent(parentSessionKey);
    const nextSig = jobs
      ? jobs
          .map(
            (j) =>
              `${j.id}|${j.status}|${j.description ?? ''}|${j.progress?.toolUses ?? 0}|${j.progress?.lastTool ?? ''}|${j.progress?.summary ?? ''}`,
          )
          .join('\n')
      : '';
    const prevSig = lastBgJobsSigByParent.get(parentSessionKey) ?? '';
    if (!opts?.forceEmit && prevSig === nextSig) return;
    if (nextSig) {
      lastBgJobsSigByParent.set(parentSessionKey, nextSig);
    } else {
      lastBgJobsSigByParent.delete(parentSessionKey);
    }
    try {
      host?.scheduleSessionsChanged?.();
    } catch {
      // ignore
    }
  }

  /**
   * Called from `Host.stopSession(sessionKey)` when the user clicks Stop in a Brain session.
   * If `sessionKey` owns active dispatched workers, queued DAG tasks, buffered reports, or an
   * active dispatch mission, cascades the stop cleanly to all child workers and closes the
   * dispatch mission so the composer/sidebar return to idle immediately.
   */
  function onParentStopped(sessionKey: string | null | undefined): boolean {
    const cleanKey = typeof sessionKey === 'string' ? sessionKey.trim() : '';
    if (!cleanKey || disposed || stoppingParents.has(cleanKey)) return false;

    const matchingInflight: InflightDispatch[] = [];
    for (const entry of inflightDispatches.values()) {
      if (entry.parentSessionKey === cleanKey && !entry.settled && !entry.cancelled) {
        matchingInflight.push(entry);
      }
    }
    const matchingRunningBindings: DispatchWorkerBinding[] = [];
    for (const b of workerByKey.values()) {
      if (
        b.parentSessionKey === cleanKey &&
        (b.status === 'running' || b.status === 'stopping')
      ) {
        matchingRunningBindings.push(b);
      }
    }
    const activeDagNodes = taskGraph
      .getTasks(cleanKey)
      .filter((n) => n.status === 'pending' || n.status === 'blocked' || n.status === 'running');
    const pendingReports = reportQueue.getPending(cleanKey);
    const activeHold = activeKswarmHolds.get(cleanKey);
    const hasActiveState =
      Boolean(activeHold) ||
      matchingInflight.length > 0 ||
      matchingRunningBindings.length > 0 ||
      activeDagNodes.length > 0 ||
      pendingReports.length > 0 ||
      (pendingLaunchCountByParent.get(cleanKey) ?? 0) > 0 ||
      (settlingWorkerCountByParent.get(cleanKey) ?? 0) > 0 ||
      (pendingChecksByParent.get(cleanKey)?.size ?? 0) > 0 ||
      activeMissionParents.has(cleanKey) ||
      awaitingBrainAfterReport.has(cleanKey) ||
      lastBgJobsSigByParent.has(cleanKey);

    if (!hasActiveState) return false;

    stoppingParents.add(cleanKey);
    let stoppedWorkers = 0;
    let cancelledDag = 0;
    let workersMutated = false;
    let hadKswarmStopped = false;
    try {
      parentStopEpoch.set(cleanKey, (parentStopEpoch.get(cleanKey) ?? 0) + 1);
      clearParentDeliveryTimer(cleanKey);
      parentRetryCounts.delete(cleanKey);
      pendingChecksByParent.delete(cleanKey);
      awaitingBrainAfterReport.delete(cleanKey);
      activeMissionParents.delete(cleanKey);
      pendingLaunchCountByParent.delete(cleanKey);
      settlingWorkerCountByParent.delete(cleanKey);

      for (const item of pendingReports) {
        reportQueue.ack(cleanKey, item.id);
      }

      for (const node of activeDagNodes) {
        taskGraph.markSettled(cleanKey, node.taskId, {
          status: 'stopped',
          error: 'Stopped by user',
        });
        pendingDagPayloads.delete(dagPayloadKey(cleanKey, node.taskId));
        cancelledDag += 1;
      }

      const stoppedKeySet = new Set<string>();
      for (const entry of matchingInflight) {
        entry.cancelled = true;
        entry.settled = true;
        inflightDispatches.delete(entry.workerSessionKey);
        stoppedKeySet.add(entry.workerSessionKey);
        const liveProgress = buildWorkerLiveProgress(entry.binding, entry);
        entry.binding.status = 'idle';
        entry.binding.lastUsedAt = Date.now();
        workersMutated = true;
        recordRecentWorker(cleanKey, liveProgress, 'stopped', 'Stopped by user');
        if (entry.isKswarm && entry.swarmId && entry.swarmMember) {
          hadKswarmStopped = true;
          kswarmStore.settleWorker({
            parentSessionKey: cleanKey,
            swarmId: entry.swarmId,
            member: entry.swarmMember,
            status: 'killed',
            unfinished: true,
            error: 'Stopped by user',
            durationMs: Math.max(0, Date.now() - entry.startedAt),
            tools: toKswarmTools(host?.snapshotFor?.(entry.workerSessionKey)?.snapshot?.toolCalls),
            postText: '@coordinator [stopped] Stopped by user',
          });
          void cleanupEphemeralWorkerSession(entry.workerSessionKey);
        }
        stoppedWorkers += 1;
        try {
          host?.stopSession?.(entry.workerSessionKey);
        } catch {
          // ignore
        }
      }

      if (hadKswarmStopped || (activeHold && kswarmStore.hasRuns(cleanKey))) {
        notifyKswarmSnapshot(cleanKey);
      }

      if (activeHold?.resolveHold) {
        const wake = activeHold.resolveHold;
        activeHold.resolveHold = null;
        wake({ kind: 'aborted' });
      }

      for (const binding of matchingRunningBindings) {
        if (stoppedKeySet.has(binding.workerSessionKey)) continue;
        stoppedKeySet.add(binding.workerSessionKey);
        binding.status = 'idle';
        binding.lastUsedAt = Date.now();
        workersMutated = true;
        stoppedWorkers += 1;
        try {
          host?.stopSession?.(binding.workerSessionKey);
        } catch {
          // ignore
        }
      }

      if (workersMutated) {
        persistWorkersToDisk();
      }
      stopWatchdogIfIdle();
      lastParentBusyByKey.set(cleanKey, isParentBusy(cleanKey));
      syncParentBackgroundJobs(cleanKey);
      emitSseEvent('progress', cleanKey);
      if (cancelledDag > 0) {
        emitSseEvent('board', cleanKey);
      }
      log(
        `cascaded parent stop for ${cleanKey}: stopped ${stoppedWorkers} worker(s), cancelled ${cancelledDag} DAG task(s), dropped ${pendingReports.length} pending report(s)`,
      );
      return true;
    } finally {
      stoppingParents.delete(cleanKey);
    }
  }

  function emitSseEvent(
    event: 'progress' | 'board',
    parentSessionKey: string,
    opts?: { skipSessionsSync?: boolean },
  ): void {
    if (disposed) return;
    if (!opts?.skipSessionsSync && (event === 'progress' || event === 'board')) {
      syncParentBackgroundJobs(parentSessionKey);
    }
    if (sseSubscribers.size === 0) return;
    for (const sub of [...sseSubscribers]) {
      if (sub.parentSessionKey && sub.parentSessionKey !== parentSessionKey) continue;
      try {
        if (event === 'progress') {
          sub.send('progress', getLiveProgress(sub.parentSessionKey ?? undefined));
        } else {
          sub.send('board', getMissionBoard(sub.parentSessionKey ?? parentSessionKey));
        }
      } catch {
        sseSubscribers.delete(sub);
      }
    }
  }

  function recordRecentWorker(
    parentSessionKey: string,
    progress: DispatchWorkerLiveProgress,
    lastStatus: 'completed' | 'error' | 'stopped',
    lastSummary?: string,
  ): void {
    const now = Date.now();
    const cutoff = now - RECENT_WORKERS_TTL_MS;
    const list = (recentWorkersByParent.get(parentSessionKey) ?? []).filter(
      (w) =>
        w.workerSessionKey !== progress.workerSessionKey &&
        (w.lastCompletedAt ?? 0) >= cutoff,
    );
    list.unshift({
      ...progress,
      status: lastStatus === 'error' ? 'error' : 'idle',
      lastCompletedAt: now,
      lastStatus,
      ...(lastSummary ? { lastSummary: lastSummary.slice(0, 280) } : {}),
    });
    if (list.length > MAX_RECENT_WORKERS_PER_PARENT) {
      list.length = MAX_RECENT_WORKERS_PER_PARENT;
    }
    recentWorkersByParent.set(parentSessionKey, list);
  }

  function getRecentWorkers(parentSessionKey: string | null, activeKeys: Set<string>, now: number): DispatchWorkerLiveProgress[] {
    const cutoff = now - RECENT_WORKERS_TTL_MS;
    const out: DispatchWorkerLiveProgress[] = [];
    const keys = parentSessionKey ? [parentSessionKey] : [...recentWorkersByParent.keys()];
    for (const pKey of keys) {
      const list = recentWorkersByParent.get(pKey);
      if (!list || list.length === 0) continue;
      const fresh = list.filter((w) => (w.lastCompletedAt ?? 0) >= cutoff);
      if (fresh.length === 0) {
        recentWorkersByParent.delete(pKey);
        continue;
      }
      if (fresh.length !== list.length) {
        recentWorkersByParent.set(pKey, fresh);
      }
      for (const w of fresh) {
        if (!activeKeys.has(w.workerSessionKey)) {
          out.push(w);
        }
      }
    }
    out.sort((a, b) => (b.lastCompletedAt ?? 0) - (a.lastCompletedAt ?? 0));
    return out;
  }

  async function stopAndAwaitWorkerSettle(
    workerSessionKey: string,
    binding: DispatchWorkerBinding | null,
  ): Promise<void> {
    if (binding) {
      binding.status = 'stopping';
      emitSseEvent('progress', binding.parentSessionKey);
    }
    try {
      await host?.stopSession?.(workerSessionKey);
    } catch {
      // ignore
    }
    const deadline = Date.now() + stopSettleTimeoutMs;
    while (!disposed && Date.now() < deadline) {
      const liveId = (() => {
        try {
          return host?.liveTaskId?.(workerSessionKey) ?? null;
        } catch {
          return null;
        }
      })();
      const snapPhase = host?.snapshotFor?.(workerSessionKey)?.snapshot?.phase;
      const stillRunningSnap =
        snapPhase === 'streaming' || snapPhase === 'running' || snapPhase === 'queued';
      if (!liveId && !stillRunningSnap) {
        break;
      }
      await new Promise((r) => setTimeout(r, stopPollIntervalMs));
    }
  }

  function slotIndexKey(parentSessionKey: string, slotKey: string): string {
    return `${parentSessionKey}\0${slotKey}`;
  }

  function rememberKnownWorkerKey(key: string): void {
    if (!key) return;
    if (knownWorkerKeys.has(key)) {
      knownWorkerKeys.delete(key);
    }
    knownWorkerKeys.add(key);
    if (knownWorkerKeys.size > MAX_KNOWN_WORKER_KEYS) {
      const oldest = knownWorkerKeys.values().next().value;
      if (oldest !== undefined) knownWorkerKeys.delete(oldest);
    }
  }

  function rememberRetiredMeta(binding: DispatchWorkerBinding): void {
    retiredWorkerMeta.delete(binding.workerSessionKey);
    retiredWorkerMeta.set(binding.workerSessionKey, {
      parentSessionKey: binding.parentSessionKey,
      parentAgent: binding.parentAgent,
      targetId: binding.targetId,
      inheritedTier: binding.inheritedTier,
    });
    if (retiredWorkerMeta.size > MAX_RETIRED_WORKER_META) {
      const oldest = retiredWorkerMeta.keys().next().value;
      if (oldest !== undefined) retiredWorkerMeta.delete(oldest);
    }
  }

  function evictWorkerFromActiveList(workerKey: string): void {
    const existing = workerByKey.get(workerKey);
    workerCorrectionRounds.delete(workerKey);
    if (existing) {
      rememberKnownWorkerKey(existing.workerSessionKey);
      rememberRetiredMeta(existing);
      workerByKey.delete(workerKey);
      const idxKey = slotIndexKey(existing.parentSessionKey, existing.slotKey);
      if (slotToWorkerKey.get(idxKey) === workerKey) {
        slotToWorkerKey.delete(idxKey);
      }
    }
  }

  function setSessionPolicySig(key: string, sig: string): void {
    sessionPolicySig.delete(key);
    if (sig === 'off') return;
    sessionPolicySig.set(key, sig);
    if (sessionPolicySig.size > SESSION_POLICY_SIG_MAX) {
      const oldest = sessionPolicySig.keys().next().value;
      if (oldest !== undefined) sessionPolicySig.delete(oldest);
    }
  }

  function loadWorkersFromDisk(): void {
    const parsed = safeReadJson<PersistedWorkersFile>(workersFile);
    if (!parsed || typeof parsed !== 'object') return;
    if (Array.isArray(parsed.knownWorkerKeys)) {
      for (const k of parsed.knownWorkerKeys) {
        if (typeof k === 'string' && k.includes(':')) {
          rememberKnownWorkerKey(k.trim());
        }
      }
    }
    if (!Array.isArray(parsed.workers)) return;
    const cutoff = Date.now() - MAX_WORKER_IDLE_AGE_MS;
    // Keep only the newest binding per (parentSessionKey, slotKey) to clean legacy ghost entries.
    const latestBySlot = new Map<string, DispatchWorkerBinding>();
    for (const item of parsed.workers) {
      if (!item || typeof item !== 'object') continue;
      if (
        typeof item.workerSessionKey !== 'string' ||
        !item.workerSessionKey.includes(':') ||
        typeof item.parentSessionKey !== 'string' ||
        !item.parentSessionKey.includes(':') ||
        typeof item.slotKey !== 'string' ||
        !item.slotKey
      ) {
        continue;
      }
      rememberKnownWorkerKey(item.workerSessionKey);
      const lastUsedAt = typeof item.lastUsedAt === 'number' && Number.isFinite(item.lastUsedAt) ? item.lastUsedAt : 0;
      if (lastUsedAt > 0 && lastUsedAt < cutoff) continue;
      const binding: DispatchWorkerBinding = {
        parentSessionKey: item.parentSessionKey,
        parentAgent: item.parentAgent || splitSessionKey(item.parentSessionKey)?.agent || '',
        slotKey: item.slotKey,
        targetId: item.targetId || item.slotKey,
        targetAlias: item.targetAlias || item.targetId || item.slotKey,
        workerSessionKey: item.workerSessionKey,
        workerAgent: item.workerAgent || splitSessionKey(item.workerSessionKey)?.agent || '',
        workerModel: typeof item.workerModel === 'string' && item.workerModel ? item.workerModel : null,
        inheritedTier: isValidPermissionTier(item.inheritedTier) ? item.inheritedTier : 'ask',
        turns: typeof item.turns === 'number' && Number.isFinite(item.turns) ? Math.max(0, Math.floor(item.turns)) : 0,
        createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
        lastUsedAt: lastUsedAt || Date.now(),
        // Any previously running turn before a restart is no longer actively awaited here.
        status: item.status === 'error' ? 'error' : 'idle',
      };
      const idxKey = slotIndexKey(binding.parentSessionKey, binding.slotKey);
      const prev = latestBySlot.get(idxKey);
      if (!prev || binding.lastUsedAt >= prev.lastUsedAt) {
        if (prev) rememberRetiredMeta(prev);
        latestBySlot.set(idxKey, binding);
      } else {
        rememberRetiredMeta(binding);
      }
    }
    for (const [idxKey, binding] of latestBySlot) {
      workerByKey.set(binding.workerSessionKey, binding);
      slotToWorkerKey.set(idxKey, binding.workerSessionKey);
    }
  }

  function persistWorkersToDisk(): void {
    const now = Date.now();
    const cutoff = now - MAX_WORKER_IDLE_AGE_MS;
    // Only persist currently bound reusable slots (plus running/stopping workers, excluding ephemeral `/kswarm` workers).
    const all = [...workerByKey.values()]
      .filter((w) => {
        if (ephemeralWorkerKeys.has(w.workerSessionKey) || kswarmWorkerMeta.has(w.workerSessionKey)) {
          return false;
        }
        if (w.status === 'running' || w.status === 'stopping') return true;
        if (w.lastUsedAt < cutoff) return false;
        const idxKey = slotIndexKey(w.parentSessionKey, w.slotKey);
        return slotToWorkerKey.get(idxKey) === w.workerSessionKey;
      })
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
    if (all.length > MAX_PERSISTED_WORKERS) {
      const dropped = all.splice(MAX_PERSISTED_WORKERS);
      for (const d of dropped) {
        evictWorkerFromActiveList(d.workerSessionKey);
      }
    }
    const persistedKnown = [...knownWorkerKeys].slice(-MAX_KNOWN_WORKER_KEYS);
    try {
      atomicWriteJson(workersFile, {
        version: 1,
        workers: all,
        knownWorkerKeys: persistedKnown,
      } satisfies PersistedWorkersFile);
    } catch (err) {
      log(`failed to write ${workersFile}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function loadConfig(): AgentDispatchConfigFile {
    if (configCache) return configCache;
    const parsed = safeReadJson<unknown>(configFile);
    configCache = sanitizeAgentDispatchConfigFile(parsed);
    return configCache;
  }

  function saveConfigFile(cfg: AgentDispatchConfigFile): AgentDispatchConfigFile {
    const clean = sanitizeAgentDispatchConfigFile(cfg);
    atomicWriteJson(configFile, clean);
    configCache = clean;
    return clean;
  }

  function getCliConfig(agentId: string): CliDispatchConfig {
    const cfg = loadConfig();
    return cfg.byAgent[agentId] ?? createDefaultCliDispatchConfig();
  }

  function getRunnableAgentIds(): Set<string> {
    try {
      const infos = host?.loom?.io?.listAgentInfo?.();
      if (Array.isArray(infos) && infos.length > 0) {
        const set = new Set<string>();
        for (const info of infos) {
          if (info?.id && info.id !== 'gui') set.add(info.id);
        }
        if (set.size > 0) return set;
      }
    } catch {
      // fall back to static list
    }
    return new Set(RUNNABLE_DISPATCH_AGENT_IDS);
  }

  function readLivePermissionContext(agent: string, sessionId: string | null): BrainPermissionContext {
    const fromGlobal =
      typeof globalThis.__kitsunePermissionContext === 'function'
        ? globalThis.__kitsunePermissionContext(agent, sessionId)
        : null;
    const fromHost = host?.getPermissionContext?.(agent, sessionId) ?? null;
    const fromOpt = options.getPermissionContext?.(agent, sessionId) ?? null;
    const merged: BrainPermissionContext = {
      ...(fromGlobal || {}),
      ...(fromHost || {}),
      ...(fromOpt || {}),
    };
    const sessionKey = sessionId ? `${agent}:${sessionId}` : null;
    if (sessionKey && merged.agentMode == null) {
      const override = host?.agentModeOverrides?.get(sessionKey);
      if (typeof override === 'string' && override.trim()) {
        merged.agentMode = override.trim();
      }
    }
    return merged;
  }

  function computeLiveBrainTier(
    parentSessionKey: string,
    extraCap?: PermissionTier | null,
  ): PermissionTier {
    const parsed = splitSessionKey(parentSessionKey);
    if (!parsed) return 'ask';
    const ctx = readLivePermissionContext(parsed.agent, parsed.sessionId);
    const cliCfg = getCliConfig(parsed.agent);
    const cap = minPermissionTier(
      cliCfg.permissionCap ?? 'full-access',
      extraCap ?? 'full-access',
    );
    return inferBrainPermissionTier({
      agent: parsed.agent,
      ...ctx,
      permissionCap: cap,
    });
  }

  function findWorkerBinding(agent: string, sessionIdOrKey: string | null | undefined): DispatchWorkerBinding | null {
    const raw = typeof sessionIdOrKey === 'string' ? sessionIdOrKey.trim() : '';
    if (!raw) return null;
    const direct = workerByKey.get(raw);
    if (direct) return direct;
    if (agent) {
      const keyed = workerByKey.get(`${agent}:${raw}`);
      if (keyed) return keyed;
    }
    // Fallback check if bare sessionId was passed without agent prefix.
    if (!raw.includes(':')) {
      const suffix = `:${raw}`;
      for (const [k, b] of workerByKey) {
        if (k.endsWith(suffix)) return b;
      }
    }
    return null;
  }

  function findRetiredWorkerMeta(
    agent: string,
    sessionIdOrKey: string | null | undefined,
  ): RetiredWorkerMeta | null {
    const raw = typeof sessionIdOrKey === 'string' ? sessionIdOrKey.trim() : '';
    if (!raw) return null;
    const direct = retiredWorkerMeta.get(raw);
    if (direct) return direct;
    if (agent) {
      const keyed = retiredWorkerMeta.get(`${agent}:${raw}`);
      if (keyed) return keyed;
    }
    if (!raw.includes(':')) {
      const suffix = `:${raw}`;
      for (const [k, m] of retiredWorkerMeta) {
        if (k.endsWith(suffix)) return m;
      }
    }
    return null;
  }

  function isDelegatedWorker(sessionKey: string | null | undefined): boolean {
    const raw = typeof sessionKey === 'string' ? sessionKey.trim() : '';
    if (!raw) return false;
    if (workerByKey.has(raw) || knownWorkerKeys.has(raw)) return true;
    if (!raw.includes(':')) {
      const suffix = `:${raw}`;
      for (const k of workerByKey.keys()) {
        if (k.endsWith(suffix)) return true;
      }
      for (const k of knownWorkerKeys) {
        if (k.endsWith(suffix)) return true;
      }
    }
    return false;
  }

  function getPermissionTierForWorker(
    agent: string,
    sessionIdOrKey: string | null | undefined,
  ): PermissionTier | null {
    const binding = findWorkerBinding(agent, sessionIdOrKey);
    if (binding) {
      const cliCfg = getCliConfig(binding.parentAgent);
      const targetCfg = cliCfg.targets.find((t) => t.id === binding.targetId);
      const liveTier = computeLiveBrainTier(binding.parentSessionKey, targetCfg?.permissionCap);
      binding.inheritedTier = liveTier;
      return liveTier;
    }
    const retired = findRetiredWorkerMeta(agent, sessionIdOrKey);
    if (retired) {
      const cliCfg = getCliConfig(retired.parentAgent);
      const targetCfg = cliCfg.targets.find((t) => t.id === retired.targetId);
      const liveTier = computeLiveBrainTier(retired.parentSessionKey, targetCfg?.permissionCap);
      retired.inheritedTier = liveTier;
      return liveTier;
    }
    // Persisted known worker key without live parent binding (e.g., after restart + reset):
    // enforce conservative 'ask' ceiling rather than allowing full-access escalation.
    const raw = typeof sessionIdOrKey === 'string' ? sessionIdOrKey.trim() : '';
    if (raw && (isDelegatedWorker(raw) || (agent && isDelegatedWorker(`${agent}:${raw}`)))) {
      return 'ask';
    }
    return null;
  }

  function getDriverPolicyForWorker(
    agent: string,
    sessionIdOrKey: string | null | undefined,
  ): DriverPermissionPolicy | null {
    const tier = getPermissionTierForWorker(agent, sessionIdOrKey);
    if (!tier) return null;
    return mapTierToDriverPolicy(agent, tier);
  }

  function getVibeModeForWorker(sessionIdOrKey: string | null | undefined): string | null {
    const policy = getDriverPolicyForWorker('vibe', sessionIdOrKey);
    return policy?.mode ?? null;
  }

  async function detectInstalledRunnableAgents(): Promise<DispatchAgentOption[]> {
    const runnableSet = getRunnableAgentIds();
    const byId = new Map<string, { installed: boolean; label: string; capabilitiesKnown: boolean }>();

    for (const card of host?.agentCards || host?.agents || []) {
      if (!card || card.hidden || card.id === 'gui') continue;
      byId.set(card.id, {
        installed: Boolean(card.installed),
        label: card.label?.trim() || getAgentDisplayLabel(card.id, host),
        capabilitiesKnown: card.capabilities !== undefined ? card.capabilities != null : true,
      });
    }

    const hasInstalledFromCards = [...byId.entries()].some(
      ([id, v]) => v.installed && runnableSet.has(id),
    );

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
              cachedCliRows = { rows: list, expiresAt: Date.now() + CLI_ROWS_CACHE_TTL_MS };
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
        const prev = byId.get(row.id);
        byId.set(row.id, {
          installed: Boolean(row.installed ?? prev?.installed),
          label: row.label?.trim() || prev?.label || getAgentDisplayLabel(row.id, host),
          capabilitiesKnown: prev?.capabilitiesKnown ?? true,
        });
      }
    }

    // Preserve a predictable preferred ordering (RUNNABLE_DISPATCH_AGENT_IDS first, then any extra runnable).
    const orderedIds: string[] = [];
    for (const id of RUNNABLE_DISPATCH_AGENT_IDS) {
      if (runnableSet.has(id)) orderedIds.push(id);
    }
    for (const id of runnableSet) {
      if (!orderedIds.includes(id)) orderedIds.push(id);
    }

    const out: DispatchAgentOption[] = [];
    for (const id of orderedIds) {
      const entry = byId.get(id);
      if (!entry || !entry.installed || !entry.capabilitiesKnown) continue;
      let signedIn = false;
      try {
        const pool = host?.accountPool?.(id);
        signedIn = Array.isArray(pool) && pool.length > 0;
      } catch {
        signedIn = false;
      }
      const ctx = readLivePermissionContext(id, null);
      const currentPermissionTier = inferBrainPermissionTier({ agent: id, ...ctx });
      out.push({
        id,
        label: entry.label || getAgentDisplayLabel(id, host),
        installed: true,
        signedIn,
        runnable: true,
        currentPermissionTier,
      });
    }
    return out;
  }

  function getAvailableAgentsSync(): DispatchAgentOption[] {
    const runnableSet = getRunnableAgentIds();
    const byId = new Map<string, { installed: boolean; label: string; capabilitiesKnown: boolean }>();

    for (const card of host?.agentCards || host?.agents || []) {
      if (!card || card.hidden || card.id === 'gui') continue;
      byId.set(card.id, {
        installed: Boolean(card.installed),
        label: card.label?.trim() || getAgentDisplayLabel(card.id, host),
        capabilitiesKnown: card.capabilities !== undefined ? card.capabilities != null : true,
      });
    }

    for (const row of cachedCliRows?.rows || []) {
      if (!row?.id || row.id === 'gui') continue;
      const prev = byId.get(row.id);
      byId.set(row.id, {
        installed: Boolean(row.installed ?? prev?.installed),
        label: row.label?.trim() || prev?.label || getAgentDisplayLabel(row.id, host),
        capabilitiesKnown: prev?.capabilitiesKnown ?? true,
      });
    }

    const orderedIds: string[] = [];
    for (const id of RUNNABLE_DISPATCH_AGENT_IDS) {
      if (runnableSet.has(id)) orderedIds.push(id);
    }
    for (const id of runnableSet) {
      if (!orderedIds.includes(id)) orderedIds.push(id);
    }

    const out: DispatchAgentOption[] = [];
    for (const id of orderedIds) {
      const entry = byId.get(id);
      if (!entry || !entry.installed || !entry.capabilitiesKnown) continue;
      let signedIn = false;
      try {
        const pool = host?.accountPool?.(id);
        signedIn = Array.isArray(pool) && pool.length > 0;
      } catch {
        signedIn = false;
      }
      const ctx = readLivePermissionContext(id, null);
      const currentPermissionTier = inferBrainPermissionTier({ agent: id, ...ctx });
      out.push({
        id,
        label: entry.label || getAgentDisplayLabel(id, host),
        installed: true,
        signedIn,
        runnable: true,
        currentPermissionTier,
      });
    }
    return out;
  }

  function listWorkers(parentSessionKey?: string): DispatchWorkerBinding[] {
    const filterKey = typeof parentSessionKey === 'string' && parentSessionKey.trim() ? parentSessionKey.trim() : null;
    const out: DispatchWorkerBinding[] = [];
    for (const b of workerByKey.values()) {
      if (b.status !== 'running' && b.status !== 'stopping') {
        const idxKey = slotIndexKey(b.parentSessionKey, b.slotKey);
        if (slotToWorkerKey.get(idxKey) !== b.workerSessionKey) continue;
      }
      if (filterKey && b.parentSessionKey !== filterKey) continue;
      out.push({ ...b });
    }
    return out.sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  }

  function buildWorkerLiveProgress(
    binding: DispatchWorkerBinding,
    inflight: InflightDispatch | null,
    now = Date.now(),
  ): DispatchWorkerLiveProgress {
    const liveSnap = host?.snapshotFor?.(binding.workerSessionKey)?.snapshot ?? null;
    const settledSnap = host?.lastSettledByKey?.get(binding.workerSessionKey) ?? null;
    const snap = inflight ? (liveSnap ?? settledSnap) : (liveSnap ?? settledSnap);
    const { activeTool, recentTools, toolCallCount } = summarizeLiveTools(snap?.toolCalls);
    const changedFiles = extractChangedFilesFromToolCalls(snap?.toolCalls, snap?.subAgents);
    const firstInter =
      Array.isArray(snap?.interactions) && snap.interactions.length > 0 ? snap.interactions[0] : null;
    const pendingInteraction = firstInter
      ? String(firstInter.title || firstInter.kind || 'Waiting for approval').trim()
      : null;
    const pendingInteractionDetail = buildPendingInteractionDetail(firstInter);
    const isStopping = binding.status === 'stopping';
    const isRunning =
      !isStopping &&
      (Boolean(inflight && !inflight.settled && !inflight.cancelled) || binding.status === 'running');
    const startedAt = inflight ? inflight.startedAt : binding.lastUsedAt || binding.createdAt;
    const elapsedMs = (isRunning || isStopping) && startedAt > 0 ? Math.max(0, now - startedAt) : 0;
    const phase = isStopping
      ? 'stopping'
      : typeof snap?.phase === 'string' && snap.phase.trim()
        ? snap.phase.trim()
        : isRunning
          ? 'running'
          : binding.status;
    const dagMeta = workerDagMeta.get(binding.workerSessionKey);
    const verifyResult = workerVerifyResults.get(binding.workerSessionKey) ?? null;
    const recentOutputLines = extractRecentOutputLines(snap?.text);

    return {
      workerSessionKey: binding.workerSessionKey,
      parentSessionKey: binding.parentSessionKey,
      targetId: binding.targetId,
      targetAlias: binding.targetAlias,
      workerAgent: binding.workerAgent,
      workerModel: binding.workerModel,
      inheritedTier: binding.inheritedTier,
      status: isStopping ? 'stopping' : isRunning ? 'running' : binding.status,
      phase,
      turns: binding.turns,
      correctionRounds: workerCorrectionRounds.get(binding.workerSessionKey) ?? 0,
      startedAt,
      elapsedMs,
      lastActivityAt: inflight ? inflight.lastActivityAt : binding.lastUsedAt,
      activeTool,
      recentTools,
      toolCallCount,
      changedFilesCount: changedFiles.length,
      changedFiles,
      textPreview: extractTextPreview(snap?.text),
      recentOutputLines,
      pendingInteraction,
      pendingInteractionDetail,
      verifyResult,
      ...(inflight?.claimedFiles ?? dagMeta?.claimedFiles
        ? { claimedFiles: inflight?.claimedFiles ?? dagMeta?.claimedFiles }
        : {}),
      ...(inflight?.dagTaskId ?? dagMeta?.taskId
        ? { taskId: inflight?.dagTaskId ?? dagMeta?.taskId }
        : {}),
      ...(inflight?.dependsOn ?? dagMeta?.dependsOn
        ? { dependsOn: inflight?.dependsOn ?? dagMeta?.dependsOn }
        : {}),
      alert: inflight?.lastAlert ?? null,
      alertDetail: inflight?.lastAlertDetail ?? null,
      error: snap?.error ? String(snap.error).trim() : null,
    };
  }

  function getLiveProgress(parentSessionKey?: string): DispatchProgressResponse {
    const filterKey =
      typeof parentSessionKey === 'string' && parentSessionKey.trim()
        ? parentSessionKey.trim()
        : null;
    const now = Date.now();
    const seen = new Set<string>();
    const workers: DispatchWorkerLiveProgress[] = [];

    for (const inflight of inflightDispatches.values()) {
      if (inflight.settled || inflight.cancelled) continue;
      if (filterKey && inflight.parentSessionKey !== filterKey) continue;
      seen.add(inflight.workerSessionKey);
      workers.push(buildWorkerLiveProgress(inflight.binding, inflight, now));
    }

    for (const binding of listWorkers(filterKey ?? undefined)) {
      if (seen.has(binding.workerSessionKey)) continue;
      seen.add(binding.workerSessionKey);
      workers.push(buildWorkerLiveProgress(binding, null, now));
    }

    // Running/stopping workers first (newest started first), then idle/error by lastUsedAt desc.
    workers.sort((a, b) => {
      const ar = a.status === 'running' || a.status === 'stopping' ? 1 : 0;
      const br = b.status === 'running' || b.status === 'stopping' ? 1 : 0;
      if (ar !== br) return br - ar;
      return (b.lastActivityAt || b.startedAt) - (a.lastActivityAt || a.startedAt);
    });

    const activeRunningKeys = new Set(
      workers.filter((w) => w.status === 'running' || w.status === 'stopping').map((w) => w.workerSessionKey),
    );
    const runningCount = workers.filter((w) => w.status === 'running').length;
    const pendingApprovalCount = workers.filter(
      (w) =>
        (w.status === 'running' || w.status === 'stopping') &&
        (w.pendingInteraction !== null || w.pendingInteractionDetail !== null),
    ).length;
    const recentWorkers = getRecentWorkers(filterKey, activeRunningKeys, now);
    const deadLetters: DispatchDeadLetterSummary[] = reportQueue
      .getDeadLetters(filterKey ?? undefined)
      .map((dl) => ({
        id: dl.id,
        workerSessionKey: dl.workerSessionKey,
        targetAlias: dl.targetAlias,
        error: dl.error,
        failedAt: dl.failedAt,
      }));

    const parentBusy = filterKey ? isParentBusyOrWaking(filterKey) : undefined;
    const pendingDagCount = filterKey ? countPendingDagTasks(filterKey) : undefined;
    const pendingReportCount = filterKey ? countPendingReports(filterKey) : undefined;
    const missionActive = filterKey ? syncMissionActive(filterKey) : undefined;
    const swarmId = filterKey
      ? (activeSwarmIdByParent.get(filterKey) ?? kswarmStore.getLatestSwarmId(filterKey))
      : null;
    const isSwarm = Boolean(filterKey && (swarmSessions.has(filterKey) || swarmId !== null));

    return {
      ok: true,
      parentSessionKey: filterKey,
      runningCount,
      workers,
      updatedAt: now,
      recentWorkers,
      deadLetters,
      pendingApprovalCount,
      ...(parentBusy !== undefined ? { parentBusy } : {}),
      ...(pendingDagCount !== undefined ? { pendingDagCount } : {}),
      ...(pendingReportCount !== undefined ? { pendingReportCount } : {}),
      ...(missionActive !== undefined ? { missionActive } : {}),
      ...(isSwarm ? { isSwarm: true, swarmId } : {}),
    };
  }

  function stopWatchdogIfIdle(): void {
    if (inflightDispatches.size === 0 && watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
  }

  function queuePendingCheck(parentSessionKey: string, check: PendingDispatchCheck): void {
    let byWorker = pendingChecksByParent.get(parentSessionKey);
    if (!byWorker) {
      byWorker = new Map<string, PendingDispatchCheck>();
      pendingChecksByParent.set(parentSessionKey, byWorker);
    }
    byWorker.set(check.workerSessionKey, check);
  }

  function clearPendingCheckForWorker(parentSessionKey: string, workerSessionKey: string): void {
    const byWorker = pendingChecksByParent.get(parentSessionKey);
    if (!byWorker) return;
    byWorker.delete(workerSessionKey);
    if (byWorker.size === 0) {
      pendingChecksByParent.delete(parentSessionKey);
    }
  }

  function drainPendingChecks(parentSessionKey: string): void {
    if (disposed) return;
    const byWorker = pendingChecksByParent.get(parentSessionKey);
    if (!byWorker || byWorker.size === 0) return;
    if (reportQueue.getPending(parentSessionKey).length > 0) return;
    // Check activeKswarmHolds BEFORE isParentBusy so in-flight KSwarm turns receive checks cleanly.
    const kswarmHold = activeKswarmHolds.get(parentSessionKey);
    if (kswarmHold && !kswarmHold.signal.aborted) {
      if (kswarmHold.state === 'holding' && kswarmHold.resolveHold) {
        const wake = kswarmHold.resolveHold;
        kswarmHold.resolveHold = null;
        wake({ kind: 'wakeup' });
      }
      return;
    }
    if (deliveringParents.has(parentSessionKey) || isParentBusy(parentSessionKey)) return;
    const checks = [...byWorker.values()];
    pendingChecksByParent.delete(parentSessionKey);
    void deliverChecksToParent(parentSessionKey, checks);
  }

  async function deliverChecksToParent(
    parentSessionKey: string,
    checks: PendingDispatchCheck[],
  ): Promise<void> {
    if (disposed || checks.length === 0) return;
    if (typeof host?.prompt !== 'function') return;
    if (deliveringParents.has(parentSessionKey) || isParentBusy(parentSessionKey)) {
      for (const c of checks) queuePendingCheck(parentSessionKey, c);
      return;
    }
    // Never preempt settled worker results waiting for delivery; coalesce checks until after results deliver.
    if (reportQueue.getPending(parentSessionKey).length > 0) {
      for (const c of checks) queuePendingCheck(parentSessionKey, c);
      return;
    }

    deliveringParents.add(parentSessionKey);
    try {
      const promptText = formatDispatchCheckPrompt(checks);
      const clientRef = `dispatch-check:${crypto.randomUUID()}`;
      const receipt = await host.prompt({
        origin: 'agent',
        clientRef,
        prompt: promptText,
        sessionKey: parentSessionKey,
        noQueue: true,
      });

      if (!receipt || receipt.busy) {
        for (const c of checks) queuePendingCheck(parentSessionKey, c);
        return;
      }

      const actualParentKey =
        typeof receipt.sessionKey === 'string' && receipt.sessionKey.trim()
          ? receipt.sessionKey.trim()
          : parentSessionKey;
      const receiptTaskId =
        typeof receipt.taskId === 'string' && receipt.taskId ? receipt.taskId : null;
      if (receiptTaskId) {
        const firstCheck = checks[0];
        const msgId = `dc-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
        const originPayload = {
          kind: 'session',
          fromKey: firstCheck.workerSessionKey,
          fromTitle: firstCheck.target,
          msgId,
          initiator: 'agent',
          authorRole: 'agent',
        };
        try {
          if (typeof host.noteTurnOrigin === 'function') {
            host.noteTurnOrigin(actualParentKey, receiptTaskId, originPayload);
          } else if (typeof host.noteOrigin === 'function') {
            host.noteOrigin(actualParentKey, receiptTaskId, originPayload);
          }
        } catch {
          // ignore
        }
      }
    } catch (err) {
      log(
        `failed to deliver dispatch check to parent ${parentSessionKey}: ${err instanceof Error ? err.message : String(err)}`,
      );
      for (const c of checks) queuePendingCheck(parentSessionKey, c);
    } finally {
      deliveringParents.delete(parentSessionKey);
    }
  }

  function runWatchdogTick(): void {
    if (disposed || inflightDispatches.size === 0) {
      stopWatchdogIfIdle();
      return;
    }

    const now = Date.now();
    const checksByParent = new Map<string, PendingDispatchCheck[]>();
    const parentsWithAlertChange = new Set<string>();
    const kswarmParentsToNotify = new Set<string>();

    for (const entry of inflightDispatches.values()) {
      if (entry.settled || entry.cancelled) continue;
      const snap = host?.snapshotFor?.(entry.workerSessionKey)?.snapshot ?? null;
      const fp = computeSnapshotFingerprint(snap);
      if (fp !== entry.lastProgressFingerprint) {
        entry.lastProgressFingerprint = fp;
        entry.lastActivityAt = now;
        syncParentBackgroundJobs(entry.parentSessionKey);
        if (entry.isKswarm && entry.swarmId && entry.swarmMember) {
          const usageSummary = summarizeUsage(snap?.usage);
          kswarmStore.recordWorkerProgress({
            parentSessionKey: entry.parentSessionKey,
            swarmId: entry.swarmId,
            member: entry.swarmMember,
            tools: toKswarmTools(snap?.toolCalls),
            durationMs: Math.max(0, now - entry.startedAt),
            ...(usageSummary?.totalTokens !== undefined ? { totalTokens: usageSummary.totalTokens } : {}),
          });
          kswarmParentsToNotify.add(entry.parentSessionKey);
        }
      } else if (entry.isKswarm && activeKswarmHolds.has(entry.parentSessionKey)) {
        // Periodic kernel subagent heartbeat keeps `lastPatchAt` fresh so UI stall warning stays hidden.
        kswarmParentsToNotify.add(entry.parentSessionKey);
      }

      const cliCfg = getCliConfig(entry.binding.parentAgent);
      const mode: DispatchSupervisionMode = sanitizeSupervisionMode(cliCfg.supervisionMode);
      if (mode === 'off') {
        if (entry.lastAlert !== null) {
          entry.lastAlert = null;
          entry.lastAlertDetail = null;
          parentsWithAlertChange.add(entry.parentSessionKey);
        }
        continue;
      }

      const checkIntervalMs = sanitizeCheckIntervalSec(cliCfg.checkIntervalSec) * 1000;
      const maxCorrectionRounds = sanitizeMaxCorrectionRounds(cliCfg.maxCorrectionRounds);
      const firstInter =
        Array.isArray(snap?.interactions) && snap.interactions.length > 0 ? snap.interactions[0] : null;
      const { activeTool, recentTools } = summarizeLiveTools(snap?.toolCalls);
      const errorLoop = detectToolErrorLoop(snap?.toolCalls);
      const idleMs = Math.max(0, now - entry.lastActivityAt);
      const sinceLastCheck = entry.lastCheckSentAt > 0 ? now - entry.lastCheckSentAt : now - entry.startedAt;

      let reason: DispatchWatchdogAlert | null = null;
      let detail = '';

      if (firstInter) {
        reason = 'blocked_interaction';
        detail = `Worker is waiting for approval/interaction: ${String(firstInter.title || firstInter.kind || 'approval required')}`;
      } else if (errorLoop.triggered) {
        reason = 'error_loop';
        detail = errorLoop.detail;
      } else if (!activeTool && idleMs >= stallThresholdMs) {
        // Only mark stalled when NO active tool is running and fingerprint unchanged > threshold.
        reason = 'stalled';
        detail = `No worker activity for ${Math.round(idleMs / 1000)}s.`;
      } else if (mode === 'milestone' && sinceLastCheck >= checkIntervalMs) {
        reason = 'milestone';
        detail = `Periodic supervision check-in (${Math.round((now - entry.startedAt) / 1000)}s elapsed).`;
      }

      if (entry.lastAlert !== reason || entry.lastAlertDetail !== (reason ? detail : null)) {
        entry.lastAlert = reason;
        entry.lastAlertDetail = reason ? detail : null;
        parentsWithAlertChange.add(entry.parentSessionKey);
      }

      if (!reason) continue;

      // Respect cooldown for anomaly checks; milestone already checked against checkIntervalMs.
      if (
        reason !== 'milestone' &&
        entry.lastCheckSentAt > 0 &&
        now - entry.lastCheckSentAt < checkCooldownMs
      ) {
        continue;
      }

      const changedFiles = extractChangedFilesFromToolCalls(snap?.toolCalls, snap?.subAgents);
      const check: PendingDispatchCheck = {
        workerSessionKey: entry.workerSessionKey,
        target: entry.target.alias,
        agent: entry.target.agent,
        model: entry.target.model,
        reason,
        detail,
        elapsedMs: Math.max(0, now - entry.startedAt),
        correctionRounds: workerCorrectionRounds.get(entry.workerSessionKey) ?? 0,
        maxCorrectionRounds,
        phase: typeof snap?.phase === 'string' && snap.phase.trim() ? snap.phase.trim() : 'running',
        activeTool,
        recentTools,
        changedFiles,
        pendingInteraction: firstInter
          ? String(firstInter.title || firstInter.kind || 'approval required').trim()
          : null,
        textPreview: extractTextPreview(snap?.text),
      };

      // Coalesce pending checks when parent is currently busy or held in KSwarm instead of dropping them!
      if (
        activeKswarmHolds.has(entry.parentSessionKey) ||
        isParentBusy(entry.parentSessionKey) ||
        deliveringParents.has(entry.parentSessionKey)
      ) {
        queuePendingCheck(entry.parentSessionKey, check);
        continue;
      }

      entry.lastCheckSentAt = now;
      const list = checksByParent.get(entry.parentSessionKey) ?? [];
      list.push(check);
      checksByParent.set(entry.parentSessionKey, list);
    }

    for (const pKey of kswarmParentsToNotify) {
      notifyKswarmSnapshot(pKey);
    }

    for (const pKey of parentsWithAlertChange) {
      emitSseEvent('progress', pKey);
    }

    for (const [pKey, checks] of checksByParent) {
      const coalesced = pendingChecksByParent.get(pKey);
      if (coalesced && coalesced.size > 0) {
        for (const c of checks) coalesced.set(c.workerSessionKey, c);
        const merged = [...coalesced.values()];
        pendingChecksByParent.delete(pKey);
        void deliverChecksToParent(pKey, merged);
      } else {
        void deliverChecksToParent(pKey, checks);
      }
    }

    // Drain any previously coalesced checks for parents that have since become idle.
    for (const pKey of [...pendingChecksByParent.keys()]) {
      if (!checksByParent.has(pKey)) {
        drainPendingChecks(pKey);
      }
    }
  }

  function ensureWatchdogRunning(): void {
    if (disposed || watchdogTimer || inflightDispatches.size === 0) return;
    watchdogTimer = setInterval(() => {
      runWatchdogTick();
    }, watchdogTickMs);
    watchdogTimer.unref?.();
  }

  async function stopWorker(body: unknown): Promise<DispatchStopWorkerResponse> {
    const raw = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<
      string,
      unknown
    >;
    const workerSessionKey =
      typeof raw.workerSessionKey === 'string' && raw.workerSessionKey.trim()
        ? raw.workerSessionKey.trim()
        : null;
    const parentSessionKey =
      typeof raw.parentSessionKey === 'string' && raw.parentSessionKey.trim()
        ? raw.parentSessionKey.trim()
        : null;
    const targetId =
      typeof raw.targetId === 'string' && raw.targetId.trim() ? raw.targetId.trim() : null;

    if (!workerSessionKey && !parentSessionKey && !targetId) {
      throw new AgentDispatchHttpError(
        400,
        'Provide workerSessionKey, parentSessionKey, or targetId to stop',
      );
    }

    let stopped = 0;
    const affectedParents = new Set<string>();
    const toStop: Array<{ wKey: string; inflight: InflightDispatch }> = [];
    for (const [wKey, inflight] of [...inflightDispatches.entries()]) {
      if (workerSessionKey && wKey !== workerSessionKey) continue;
      if (parentSessionKey && inflight.parentSessionKey !== parentSessionKey) continue;
      if (
        targetId &&
        inflight.target.id !== targetId &&
        inflight.target.alias.toLowerCase() !== targetId.toLowerCase() &&
        inflight.target.agent.toLowerCase() !== targetId.toLowerCase()
      ) {
        continue;
      }
      inflight.cancelled = true;
      inflight.settled = true;
      inflightDispatches.delete(wKey);
      clearPendingCheckForWorker(inflight.parentSessionKey, wKey);
      affectedParents.add(inflight.parentSessionKey);
      toStop.push({ wKey, inflight });
    }

    for (const { wKey, inflight } of toStop) {
      stopped += 1;
      const progressBefore = buildWorkerLiveProgress(inflight.binding, inflight);
      await stopAndAwaitWorkerSettle(wKey, inflight.binding);
      // Keep reusable slot intact so worker context/history is preserved for inspection or follow-up.
      inflight.binding.status = 'idle';
      inflight.binding.lastUsedAt = Date.now();
      const stopReason =
        typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : 'Stopped';
      recordRecentWorker(inflight.parentSessionKey, progressBefore, 'stopped', stopReason);
      if (inflight.isKswarm && inflight.swarmId && inflight.swarmMember) {
        kswarmStore.settleWorker({
          parentSessionKey: inflight.parentSessionKey,
          swarmId: inflight.swarmId,
          member: inflight.swarmMember,
          status: 'killed',
          unfinished: true,
          error: stopReason,
          durationMs: Math.max(0, Date.now() - inflight.startedAt),
          tools: toKswarmTools(host?.snapshotFor?.(wKey)?.snapshot?.toolCalls),
          postText: `@coordinator [stopped] ${stopReason}`,
        });
        notifyKswarmSnapshot(inflight.parentSessionKey);
        void cleanupEphemeralWorkerSession(wKey);
      }
      if (inflight.dagTaskId) {
        taskGraph.markSettled(inflight.parentSessionKey, inflight.dagTaskId, {
          status: 'stopped',
          error: stopReason,
        });
        // Drop queued payloads for any downstream nodes cascaded to `stopped`.
        for (const node of taskGraph.getTasks(inflight.parentSessionKey)) {
          if (node.status === 'stopped') {
            pendingDagPayloads.delete(dagPayloadKey(inflight.parentSessionKey, node.taskId));
          }
        }
        emitSseEvent('board', inflight.parentSessionKey);
      }
    }

    if (stopped > 0) {
      persistWorkersToDisk();
      stopWatchdogIfIdle();
    }

    for (const pKey of affectedParents) {
      const remainingQueue = reportQueue.getPending(pKey);
      if (
        remainingQueue.length > 0 &&
        countRunningWorkersForParent(pKey) === 0 &&
        (pendingLaunchCountByParent.get(pKey) ?? 0) === 0
      ) {
        scheduleParentDelivery(pKey, PARENT_DELIVERY_SETTLE_DELAY_MS);
      }
      wakeKswarmHoldIfReady(pKey);
      syncMissionActive(pKey);
      if (stopped > 0) {
        emitSseEvent('progress', pKey);
      }
    }

    return {
      ok: true,
      stopped,
      workers: getLiveProgress(parentSessionKey ?? undefined).workers,
    };
  }

  async function getState(): Promise<DispatchStateResponse> {
    const config = loadConfig();
    const agents = await detectInstalledRunnableAgents();
    const installedSet = new Set(agents.map((a) => a.id));

    const uninstalledRefSet = new Set<string>();
    for (const [brainId, cliCfg] of Object.entries(config.byAgent)) {
      if ((cliCfg.enabled || cliCfg.targets.length > 0) && !installedSet.has(brainId)) {
        uninstalledRefSet.add(brainId);
      }
      for (const t of cliCfg.targets) {
        if (t.agent && !installedSet.has(t.agent)) {
          uninstalledRefSet.add(t.agent);
        }
      }
    }

    let enabledCount = 0;
    for (const a of agents) {
      if (config.byAgent[a.id]?.enabled) enabledCount += 1;
    }

    return {
      ok: true,
      config,
      agents,
      uninstalledReferenced: [...uninstalledRefSet].sort(),
      workers: listWorkers(),
      enabledCount,
    };
  }

  async function saveConfig(body: unknown): Promise<DispatchStateResponse> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new AgentDispatchHttpError(400, 'Request body must be a JSON object');
    }
    const raw = body as Record<string, unknown>;
    const current = loadConfig();
    const nextByAgent: Record<string, CliDispatchConfig> = { ...current.byAgent };

    if (typeof raw.agent === 'string' && raw.agent.trim()) {
      const agentId = sanitizeIdToken(raw.agent, 48).toLowerCase();
      if (!agentId || /[/\\]/.test(agentId)) {
        throw new AgentDispatchHttpError(400, 'Invalid agent id');
      }
      if (!raw.config || typeof raw.config !== 'object' || Array.isArray(raw.config)) {
        throw new AgentDispatchHttpError(400, 'config object is required when saving by agent');
      }
      nextByAgent[agentId] = sanitizeCliDispatchConfig(raw.config);
    } else if (raw.byAgent && typeof raw.byAgent === 'object' && !Array.isArray(raw.byAgent)) {
      const sanitizedFile = sanitizeAgentDispatchConfigFile({ version: 1, byAgent: raw.byAgent });
      for (const [k, v] of Object.entries(sanitizedFile.byAgent)) {
        nextByAgent[k] = v;
      }
    } else {
      throw new AgentDispatchHttpError(400, 'Expected { agent, config } or { byAgent }');
    }

    saveConfigFile({ version: 1, byAgent: nextByAgent });
    // Prune idle workers whose target was deleted OR whose parent brain disabled reuseSession.
    let evicted = 0;
    for (const b of [...workerByKey.values()]) {
      if (b.status === 'running') continue;
      const parentCfg = nextByAgent[b.parentAgent];
      const stillDefined = parentCfg?.targets.some((t) => t.id === b.targetId);
      if (parentCfg && (!stillDefined || !parentCfg.reuseSession)) {
        evictWorkerFromActiveList(b.workerSessionKey);
        evicted += 1;
      }
    }
    if (evicted > 0) persistWorkersToDisk();
    return getState();
  }

  function runAtomCatalogSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = atomCatalogChain.then(fn, fn);
    atomCatalogChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async function getModelsCatalog(agentRaw: string, refresh = false): Promise<DispatchCatalogResponse> {
    const cleanAgent = sanitizeIdToken(agentRaw, 48).toLowerCase();
    if (!cleanAgent || /[/\\]/.test(cleanAgent)) {
      throw new AgentDispatchHttpError(400, 'agent query parameter is required');
    }

    const now = Date.now();
    if (!refresh) {
      const cached = catalogCache.get(cleanAgent);
      if (cached && now < cached.expiresAt) {
        return cached.payload;
      }
      const existingRefresh = catalogInflight.get(`${cleanAgent}:1`);
      if (existingRefresh) return existingRefresh;
    }

    const inflightKey = `${cleanAgent}:${refresh ? '1' : '0'}`;
    const existingInflight = catalogInflight.get(inflightKey);
    if (existingInflight) return existingInflight;

    const task = (async (): Promise<DispatchCatalogResponse> => {
      const tryAtomRefresh = async (doRefresh: boolean): Promise<unknown> => {
        if (typeof options.atomRunner?.call !== 'function') return null;
        return runAtomCatalogSerialized(async () => {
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

      const callHostGetCatalogWithTimeout = async (): Promise<unknown> => {
        if (typeof host?.getCatalog !== 'function') return null;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            host.getCatalog(cleanAgent),
            new Promise<null>((resolve) => {
              timer = setTimeout(() => resolve(null), CATALOG_HOST_TIMEOUT_MS);
              timer.unref?.();
            }),
          ]);
        } catch {
          return null;
        } finally {
          if (timer) clearTimeout(timer);
        }
      };

      let rawCatalog: unknown = null;
      if (refresh) {
        rawCatalog = await tryAtomRefresh(true);
        if (!rawCatalog && typeof host?.refreshCatalog === 'function') {
          try {
            rawCatalog = await host.refreshCatalog(cleanAgent);
          } catch {
            rawCatalog = null;
          }
        }
      }

      let catalog = rawCatalog ? normalizeDispatchCatalog(cleanAgent, rawCatalog) : null;

      if (!catalog || catalog.models.length === 0) {
        const hostRaw = await callHostGetCatalogWithTimeout();
        if (hostRaw) {
          const norm = normalizeDispatchCatalog(cleanAgent, hostRaw);
          if (!catalog || norm.models.length >= catalog.models.length) {
            catalog = norm;
          }
        }
      }

      if (!refresh && (!catalog || catalog.models.length === 0) && LAZY_CATALOG_AGENTS.has(cleanAgent)) {
        const lazyRaw = await tryAtomRefresh(false);
        if (lazyRaw) {
          const norm = normalizeDispatchCatalog(cleanAgent, lazyRaw);
          if (norm.models.length > 0) catalog = norm;
        } else if (typeof host?.refreshCatalog === 'function') {
          try {
            const refreshed = await host.refreshCatalog(cleanAgent);
            const norm = normalizeDispatchCatalog(cleanAgent, refreshed);
            if (norm.models.length > 0) catalog = norm;
          } catch {
            // ignore
          }
        }
      }

      const result: DispatchCatalogResponse = catalog ?? {
        ok: true,
        agent: cleanAgent,
        models: [],
        defaultModel: null,
        effortByModel: {},
        defaultEffort: null,
      };

      if (result.models.length > 0) {
        catalogCache.set(cleanAgent, {
          payload: result,
          expiresAt: Date.now() + CATALOG_CACHE_TTL_MS,
        });
      }
      return result;
    })();

    catalogInflight.set(inflightKey, task);
    try {
      return await task;
    } finally {
      if (catalogInflight.get(inflightKey) === task) {
        catalogInflight.delete(inflightKey);
      }
    }
  }

  function clearParentDeliveryTimer(parentSessionKey: string): void {
    const timer = parentDeliveryTimers.get(parentSessionKey);
    if (timer) {
      clearTimeout(timer);
      parentDeliveryTimers.delete(parentSessionKey);
    }
  }

  function prunePendingReports(predicate: (report: PendingDispatchReport, parentKey: string) => boolean): void {
    for (const pKey of reportQueue.getPendingParents()) {
      const list = reportQueue.getPending(pKey);
      for (const item of list) {
        if (predicate(item.payload, pKey)) {
          reportQueue.ack(pKey, item.id);
        }
      }
      if (reportQueue.getPending(pKey).length === 0) {
        clearParentDeliveryTimer(pKey);
        parentRetryCounts.delete(pKey);
      }
    }
  }

  async function resetWorker(body: unknown): Promise<DispatchResetWorkerResponse> {
    const raw = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<
      string,
      unknown
    >;
    const workerSessionKey =
      typeof raw.workerSessionKey === 'string' && raw.workerSessionKey.trim()
        ? raw.workerSessionKey.trim()
        : null;
    const parentSessionKey =
      typeof raw.parentSessionKey === 'string' && raw.parentSessionKey.trim()
        ? raw.parentSessionKey.trim()
        : null;
    const targetId =
      typeof raw.targetId === 'string' && raw.targetId.trim() ? raw.targetId.trim() : null;

    if (!workerSessionKey && !parentSessionKey && !targetId) {
      // Explicit safety: require at least one filter when calling HTTP reset-worker.
      throw new AgentDispatchHttpError(
        400,
        'Provide workerSessionKey, parentSessionKey, or targetId to reset',
      );
    }

    const toRemove: DispatchWorkerBinding[] = [];
    for (const binding of workerByKey.values()) {
      if (workerSessionKey && binding.workerSessionKey !== workerSessionKey) continue;
      if (parentSessionKey && binding.parentSessionKey !== parentSessionKey) continue;
      if (
        targetId &&
        binding.targetId !== targetId &&
        binding.targetAlias.toLowerCase() !== targetId.toLowerCase()
      ) {
        continue;
      }
      toRemove.push(binding);
    }

    const removedKeys = new Set<string>();
    const affectedParents = new Set<string>();
    for (const b of toRemove) {
      removedKeys.add(b.workerSessionKey);
      affectedParents.add(b.parentSessionKey);
      const inflight = inflightDispatches.get(b.workerSessionKey);
      if (inflight) {
        inflight.cancelled = true;
        inflight.settled = true;
        inflightDispatches.delete(b.workerSessionKey);
      }
      if (b.status === 'running' || inflight) {
        try {
          host?.stopSession?.(b.workerSessionKey);
        } catch {
          // ignore
        }
      }
      evictWorkerFromActiveList(b.workerSessionKey);
    }

    // Cancel any matching inflight dispatches even if already evicted from workerByKey.
    for (const [wKey, inflight] of [...inflightDispatches.entries()]) {
      if (workerSessionKey && wKey !== workerSessionKey) continue;
      if (parentSessionKey && inflight.parentSessionKey !== parentSessionKey) continue;
      if (
        targetId &&
        inflight.target.id !== targetId &&
        inflight.target.alias.toLowerCase() !== targetId.toLowerCase()
      ) {
        continue;
      }
      inflight.cancelled = true;
      inflight.settled = true;
      inflightDispatches.delete(wKey);
      removedKeys.add(wKey);
      affectedParents.add(inflight.parentSessionKey);
      try {
        host?.stopSession?.(wKey);
      } catch {
        // ignore
      }
    }

    // Prune undelivered reports from reset workers (and matching filters).
    prunePendingReports((report, pKey) => {
      if (removedKeys.has(report.workerSessionKey)) return true;
      if (workerSessionKey && report.workerSessionKey !== workerSessionKey) return false;
      if (parentSessionKey && pKey !== parentSessionKey) return false;
      if (
        targetId &&
        report.targetId !== targetId &&
        report.target.toLowerCase() !== targetId.toLowerCase()
      ) {
        return false;
      }
      return Boolean(workerSessionKey || parentSessionKey || targetId);
    });

    if (toRemove.length > 0) {
      persistWorkersToDisk();
    }
    stopWatchdogIfIdle();

    // Wait-All deadlock prevention: if resetting a running worker leaves a parent with
    // buffered sibling reports and 0 remaining running/launching workers, wake immediately!
    for (const pKey of affectedParents) {
      const remainingQueue = reportQueue.getPending(pKey);
      if (
        remainingQueue.length > 0 &&
        countRunningWorkersForParent(pKey) === 0 &&
        (pendingLaunchCountByParent.get(pKey) ?? 0) === 0
      ) {
        scheduleParentDelivery(pKey, PARENT_DELIVERY_SETTLE_DELAY_MS);
      }
      syncMissionActive(pKey);
      emitSseEvent('progress', pKey);
    }

    return {
      ok: true,
      removed: toRemove.length,
      // Always return the global worker list (consistent with GET /api/agent-dispatch/state)
      // so calling reset-worker with a parentSessionKey filter never wipes other parents' workers in UI store.
      workers: listWorkers(),
    };
  }

  function onSessionDeleted(sessionKey: string | null | undefined): void {
    const cleanKey = typeof sessionKey === 'string' ? sessionKey.trim() : '';
    if (!cleanKey) return;

    // Intentional ephemeral `/kswarm` worker cleanup after snapshot & wakeup enqueue:
    // keep anti-recursion `knownWorkerKeys`, pending reports, and kswarm run history intact.
    if (cleaningEphemeralWorkers.has(cleanKey)) {
      const binding = workerByKey.get(cleanKey);
      if (binding) {
        workerByKey.delete(cleanKey);
        const idxKey = slotIndexKey(binding.parentSessionKey, binding.slotKey);
        if (slotToWorkerKey.get(idxKey) === cleanKey) slotToWorkerKey.delete(idxKey);
      }
      inflightDispatches.delete(cleanKey);
      return;
    }

    sessionPolicySig.delete(cleanKey);
    swarmSessions.delete(cleanKey);
    activeSwarmIdByParent.delete(cleanKey);
    kswarmStore.deleteParent(cleanKey);
    const deletedParentHold = activeKswarmHolds.get(cleanKey);
    if (deletedParentHold?.resolveHold) {
      const wake = deletedParentHold.resolveHold;
      deletedParentHold.resolveHold = null;
      wake({ kind: 'aborted' });
    }

    const affectedParents = new Set<string>();
    const removedWorkerKeys = new Set<string>();
    let workersMutated = false;

    // 1) Deleted session is itself a tracked delegated worker (evict zombie slot & cancel inflight without spurious wakeup).
    const directBinding = workerByKey.get(cleanKey);
    if (directBinding) {
      affectedParents.add(directBinding.parentSessionKey);
      removedWorkerKeys.add(cleanKey);
      evictWorkerFromActiveList(cleanKey);
      workersMutated = true;
    }
    const directInflight = inflightDispatches.get(cleanKey);
    if (directInflight) {
      directInflight.cancelled = true;
      directInflight.settled = true;
      inflightDispatches.delete(cleanKey);
      affectedParents.add(directInflight.parentSessionKey);
      removedWorkerKeys.add(cleanKey);
    }

    // 2) Deleted session is a parent session — clean up all child workers, stop orphaned running workers, drop pending reports.
    for (const binding of [...workerByKey.values()]) {
      if (binding.parentSessionKey !== cleanKey) continue;
      removedWorkerKeys.add(binding.workerSessionKey);
      const childInflight = inflightDispatches.get(binding.workerSessionKey);
      if (childInflight) {
        childInflight.cancelled = true;
        childInflight.settled = true;
        inflightDispatches.delete(binding.workerSessionKey);
      }
      if (binding.status === 'running' || childInflight) {
        try {
          host?.stopSession?.(binding.workerSessionKey);
        } catch {
          // ignore
        }
      }
      evictWorkerFromActiveList(binding.workerSessionKey);
      workersMutated = true;
    }

    for (const [wKey, inflight] of [...inflightDispatches.entries()]) {
      if (inflight.parentSessionKey !== cleanKey) continue;
      inflight.cancelled = true;
      inflight.settled = true;
      inflightDispatches.delete(wKey);
      removedWorkerKeys.add(wKey);
      try {
        host?.stopSession?.(wKey);
      } catch {
        // ignore
      }
    }

    pendingLaunchCountByParent.delete(cleanKey);
    settlingWorkerCountByParent.delete(cleanKey);
    activeMissionParents.delete(cleanKey);
    awaitingBrainAfterReport.delete(cleanKey);
    lastParentBusyByKey.delete(cleanKey);
    lastBgJobsSigByParent.delete(cleanKey);
    parentStopEpoch.delete(cleanKey);
    parentSettleSeq.delete(cleanKey);
    pendingChecksByParent.delete(cleanKey);
    recentWorkersByParent.delete(cleanKey);
    taskGraph.clearParent(cleanKey);
    blackboard.clearParent(cleanKey);
    for (const k of [...pendingDagPayloads.keys()]) {
      if (k.startsWith(`${cleanKey}\0`)) pendingDagPayloads.delete(k);
    }
    reportQueue.clearParent(cleanKey);
    clearParentDeliveryTimer(cleanKey);
    parentRetryCounts.delete(cleanKey);
    if (removedWorkerKeys.size > 0) {
      for (const rk of removedWorkerKeys) {
        workerVerifyResults.delete(rk);
        workerWorkdirs.delete(rk);
        workerDagMeta.delete(rk);
      }
      prunePendingReports((report) => removedWorkerKeys.has(report.workerSessionKey));
    }

    if (workersMutated) {
      persistWorkersToDisk();
    }
    stopWatchdogIfIdle();

    // Deadlock prevention: if a deleted child worker was the last running sibling blocking
    // buffered reports for a surviving parent, wake the parent immediately!
    affectedParents.delete(cleanKey);
    for (const pKey of affectedParents) {
      const remainingQueue = reportQueue.getPending(pKey);
      if (
        remainingQueue.length > 0 &&
        countRunningWorkersForParent(pKey) === 0 &&
        (pendingLaunchCountByParent.get(pKey) ?? 0) === 0
      ) {
        scheduleParentDelivery(pKey, PARENT_DELIVERY_SETTLE_DELAY_MS);
      }
      wakeKswarmHoldIfReady(pKey);
      syncMissionActive(pKey);
      emitSseEvent('progress', pKey);
    }
  }

  // --------------------------------------------------------------------------
  // Runtime Bridge: MCP Tools, Policy Prompt & Worker Execution
  // --------------------------------------------------------------------------

  function getActiveTargetsForAgent(agentRaw: string): {
    parentAgent: string;
    cliCfg: CliDispatchConfig;
    activeTargets: DispatchTargetConfig[];
  } | null {
    const parentAgent = sanitizeIdToken(agentRaw, 48).toLowerCase();
    if (!parentAgent) return null;
    const cliCfg = getCliConfig(parentAgent);
    if (!cliCfg.enabled) return null;
    const runnable = getRunnableAgentIds();
    const activeTargets = cliCfg.targets.filter((t) => t.enabled && runnable.has(t.agent));
    if (activeTargets.length === 0) return null;
    return { parentAgent, cliCfg, activeTargets };
  }

  function isInternalBackgroundSession(
    agentHint: string,
    sessionKeyOrId: string | null | undefined,
  ): boolean {
    const raw = typeof sessionKeyOrId === 'string' ? sessionKeyOrId.trim() : '';
    if (!raw) return false;
    const cleanAgent = sanitizeIdToken(agentHint, 48).toLowerCase();
    const parsed = splitSessionKey(raw);
    const fullKey = parsed ? raw : cleanAgent ? `${cleanAgent}:${raw}` : raw;
    const effectiveAgent = parsed?.agent || cleanAgent;
    const sessionId = parsed?.sessionId || (raw.includes(':') ? null : raw);

    // 1) Guard Kitsune one-shot background sessions (auto-naming `nameSession`, Work Log AI digest).
    const oneShots = host?.oneShotSessions;
    if (oneShots && typeof oneShots.has === 'function') {
      if (oneShots.has(raw) || oneShots.has(fullKey)) return true;
      if (!raw.includes(':')) {
        const suffix = `:${raw}`;
        for (const k of oneShots) {
          if (typeof k === 'string' && k.endsWith(suffix)) return true;
        }
      }
    }

    // 2) Guard sideQuestion (`BCe`) and judgement (`Bce`) internal sessions.
    if (effectiveAgent && sessionId) {
      const ctx = readLivePermissionContext(effectiveAgent, sessionId);
      if (ctx.sideQuestion || ctx.judgement) return true;
    }

    return false;
  }

  function getHostCommands(agent: string): KswarmHostCommand[] {
    const cleanAgent = sanitizeIdToken(agent, 48).toLowerCase();
    if (!cleanAgent || !RUNNABLE_DISPATCH_AGENT_SET.has(cleanAgent)) {
      return [];
    }
    return [{ ...KSWARM_HOST_COMMAND }];
  }

  function toKswarmTools(toolCalls: DispatchTurnSnapshotLike['toolCalls']): KswarmSubAgentTool[] {
    if (!Array.isArray(toolCalls) || toolCalls.length === 0) return [];
    const out: KswarmSubAgentTool[] = [];
    for (let i = 0; i < toolCalls.length; i += 1) {
      const tc = toolCalls[i];
      if (!tc || typeof tc !== 'object') continue;
      const name = typeof tc.name === 'string' && tc.name.trim() ? tc.name.trim() : 'tool';
      const status = typeof tc.status === 'string' && tc.status.trim() ? tc.status.trim() : 'done';
      const summary =
        typeof tc.summary === 'string' && tc.summary.trim()
          ? tc.summary.trim().slice(0, 140)
          : undefined;
      const id =
        typeof tc.id === 'string' && tc.id.trim()
          ? tc.id.trim()
          : `${name}-${i}`;
      out.push({ id, name, status, ...(summary ? { summary } : {}) });
    }
    return out;
  }

  function notifyKswarmSnapshot(parentSessionKey: string): void {
    const cleanKey = typeof parentSessionKey === 'string' ? parentSessionKey.trim() : '';
    if (!cleanKey || disposed) return;
    const hold = activeKswarmHolds.get(cleanKey);
    if (hold) {
      const subs = getKswarmSubAgents(cleanKey, { taskId: hold.taskId });
      if (subs && subs.length > 0) {
        for (const subagent of subs) {
          try {
            hold.emit({ type: 'subagent', subagent });
          } catch {
            // ignore emit errors
          }
        }
      }
      return;
    }
    try {
      host?.pushKswarmSnapshot?.(cleanKey);
    } catch {
      // ignore snapshot push errors
    }
  }

  async function cleanupEphemeralWorkerSession(workerSessionKey: string): Promise<void> {
    if (!workerSessionKey) return;
    if (typeof host?.deleteSession !== 'function') {
      // Keep hidden in oneShotSessions when host cannot delete ephemeral sessions.
      return;
    }
    cleaningEphemeralWorkers.add(workerSessionKey);
    try {
      await host.deleteSession(workerSessionKey);
      host.oneShotSessions?.delete(workerSessionKey);
    } catch {
      // On delete failure, leave in oneShotSessions so worker never leaks into sidebar.
    } finally {
      cleaningEphemeralWorkers.delete(workerSessionKey);
    }
  }

  function readKswarmBoard(
    sessionKey: string | null | undefined,
    swarmId: string | null | undefined,
    afterSeq = 0,
  ): KswarmBoardPayload | null {
    const cleanKey = typeof sessionKey === 'string' ? sessionKey.trim() : '';
    const cleanId = typeof swarmId === 'string' ? swarmId.trim() : '';
    if (!cleanKey || !cleanId) return null;
    const board = kswarmStore.readBoard(cleanKey, cleanId, afterSeq);
    if (!board) return null;
    const liveResolver = buildLiveMemberResolver(cleanKey);
    const subAgents = kswarmStore.buildSubAgentsForRun(cleanKey, cleanId, liveResolver);
    return subAgents.length > 0 ? { ...board, subAgents } : board;
  }

  function buildLiveMemberResolver(parentSessionKey: string) {
    return (conversationId: string) => {
      const inflight = inflightDispatches.get(conversationId);
      if (inflight && inflight.parentSessionKey === parentSessionKey && !inflight.settled && !inflight.cancelled) {
        const snap = host?.snapshotFor?.(conversationId)?.snapshot ?? null;
        const usageSummary = summarizeUsage(snap?.usage);
        return {
          status: 'running' as const,
          waiting: false,
          tools: toKswarmTools(snap?.toolCalls),
          durationMs: Math.max(0, Date.now() - inflight.startedAt),
          ...(usageSummary?.totalTokens !== undefined ? { totalTokens: usageSummary.totalTokens } : {}),
        };
      }
      return null;
    };
  }

  function getKswarmSubAgents(
    sessionKey: string | null | undefined,
    snapshot?: DispatchTurnSnapshotLike | null,
  ): KswarmSubAgent[] | null {
    const cleanKey = typeof sessionKey === 'string' ? sessionKey.trim() : '';
    if (!cleanKey || disposed) return null;
    const runs = kswarmStore.listRuns(cleanKey);
    if (runs.length === 0) return null;

    const snapTaskId =
      typeof snapshot?.taskId === 'string' && snapshot.taskId.trim() ? snapshot.taskId.trim() : null;
    const snapStartedAt =
      typeof snapshot?.startedAt === 'number' && Number.isFinite(snapshot.startedAt)
        ? snapshot.startedAt
        : null;

    const matched = runs.filter((r) => {
      if (snapTaskId && r.triggerTaskId) return r.triggerTaskId === snapTaskId;
      if (!snapTaskId) return true;
      if (snapStartedAt !== null) return r.createdAtMs >= snapStartedAt - 2000;
      return activeSwarmIdByParent.get(cleanKey) === r.swarmId;
    });
    if (matched.length === 0) return null;

    const liveResolver = buildLiveMemberResolver(cleanKey);
    const out: KswarmSubAgent[] = [];
    for (const run of matched) {
      out.push(...kswarmStore.buildSubAgentsForRun(cleanKey, run.swarmId, liveResolver));
    }
    return out.length > 0 ? out : null;
  }

  function decorateHistoryTurns(
    sessionKey: string | null | undefined,
    turns: unknown[],
  ): unknown[] {
    const cleanKey = typeof sessionKey === 'string' ? sessionKey.trim() : '';
    if (!cleanKey || !Array.isArray(turns) || turns.length === 0) return turns;
    const runs = kswarmStore.listRuns(cleanKey);
    if (runs.length === 0) return turns;

    const liveResolver = buildLiveMemberResolver(cleanKey);
    const nextTurns = turns.slice();
    const touchedIdx = new Map<number, Record<string, unknown>>();

    for (const run of runs) {
      const subs = kswarmStore.buildSubAgentsForRun(cleanKey, run.swarmId, liveResolver);
      if (subs.length === 0) continue;

      let targetIdx = -1;
      if (run.triggerTaskId) {
        targetIdx = nextTurns.findIndex(
          (t) => t && typeof t === 'object' && (t as Record<string, unknown>).taskId === run.triggerTaskId,
        );
      }
      if (targetIdx < 0) {
        let bestIdx = -1;
        for (let i = 0; i < nextTurns.length; i += 1) {
          const rec = nextTurns[i] as Record<string, unknown> | null;
          if (!rec || typeof rec !== 'object') continue;
          const started = typeof rec.startedAt === 'number' ? rec.startedAt : 0;
          const updated = typeof rec.updatedAt === 'number' ? rec.updatedAt : started;
          if (started > 0 && run.createdAtMs >= started - 5000 && run.createdAtMs <= updated + 60_000) {
            targetIdx = i;
            break;
          }
          if (started > 0 && started <= run.createdAtMs) {
            bestIdx = i;
          }
        }
        if (targetIdx < 0) targetIdx = bestIdx >= 0 ? bestIdx : nextTurns.length - 1;
      }
      if (targetIdx < 0) continue;

      const base = touchedIdx.get(targetIdx) ?? { ...(nextTurns[targetIdx] as Record<string, unknown>) };
      const existingSubs = Array.isArray(base.subAgents) ? (base.subAgents as Array<Record<string, unknown>>) : [];
      const byId = new Map<string, Record<string, unknown>>();
      for (const s of existingSubs) {
        if (s && typeof s.id === 'string') byId.set(s.id, s);
      }
      const addedIds: string[] = [];
      for (const s of subs) {
        const prev = byId.get(s.id);
        if (!prev) addedIds.push(s.id);
        byId.set(s.id, {
          ...(prev && prev.textAt !== undefined ? { textAt: prev.textAt } : {}),
          ...(prev && prev.backAt !== undefined ? { backAt: prev.backAt } : {}),
          ...(s as unknown as Record<string, unknown>),
        });
      }
      base.subAgents = [...byId.values()];
      if (addedIds.length > 0 && Array.isArray(base.segments)) {
        const existingSegments = base.segments as Array<Record<string, unknown>>;
        const alreadyListedIds = new Set<string>();
        for (const seg of existingSegments) {
          if (seg && typeof seg === 'object' && seg.kind === 'agents' && Array.isArray(seg.ids)) {
            for (const id of seg.ids) {
              if (typeof id === 'string') alreadyListedIds.add(id);
            }
          }
        }
        const missingIds = addedIds.filter((id) => !alreadyListedIds.has(id));
        if (missingIds.length > 0) {
          const existingAgentsSegIdx = existingSegments.findIndex(
            (seg) =>
              seg &&
              typeof seg === 'object' &&
              seg.kind === 'agents' &&
              Array.isArray(seg.ids) &&
              (seg.ids as unknown[]).some(
                (id) => typeof id === 'string' && id.startsWith(`kswarm:${run.swarmId}:`),
              ),
          );
          if (existingAgentsSegIdx >= 0) {
            base.segments = existingSegments.map((seg, idx) =>
              idx === existingAgentsSegIdx
                ? { ...seg, ids: [...(seg.ids as string[]), ...missingIds] }
                : seg,
            );
          } else {
            base.segments = [...existingSegments, { kind: 'agents', ids: missingIds }];
          }
        }
      }
      touchedIdx.set(targetIdx, base);
      nextTurns[targetIdx] = base;
    }

    return nextTurns;
  }

  function getActiveParentTaskId(sessionKey: string): string | null {
    const hold = activeKswarmHolds.get(sessionKey);
    if (hold) return hold.taskId;
    const snap = host?.snapshotFor?.(sessionKey)?.snapshot;
    if (
      snap &&
      typeof snap.taskId === 'string' &&
      snap.taskId.trim() &&
      (snap.phase === 'streaming' || snap.phase === 'queued' || snap.phase === 'running')
    ) {
      return snap.taskId.trim();
    }
    return null;
  }

  function activateSwarmSession(sessionKey: string | null | undefined): void {
    const cleanKey = typeof sessionKey === 'string' ? sessionKey.trim() : '';
    if (!cleanKey) return;
    if (isDelegatedWorker(cleanKey)) return;
    const parsed = splitSessionKey(cleanKey);
    if (parsed && isInternalBackgroundSession(parsed.agent, cleanKey)) return;
    swarmSessions.add(cleanKey);
    if (pendingTurn1SwarmGoal !== null) {
      const goal = pendingTurn1SwarmGoal;
      pendingTurn1SwarmGoal = null;
      const run = kswarmStore.createRun({
        parentSessionKey: cleanKey,
        goal,
        coordinatorAgent: parsed?.agent,
        triggerTaskId: getActiveParentTaskId(cleanKey),
      });
      activeSwarmIdByParent.set(cleanKey, run.swarmId);
    }
  }

  function isKswarmSession(sessionKey: string | null | undefined): boolean {
    const cleanKey = typeof sessionKey === 'string' ? sessionKey.trim() : '';
    if (!cleanKey || disposed || isDelegatedWorker(cleanKey)) return false;
    return swarmSessions.has(cleanKey);
  }

  function hasKswarmHold(sessionKey: string | null | undefined): boolean {
    const cleanKey = typeof sessionKey === 'string' ? sessionKey.trim() : '';
    if (!cleanKey || disposed) return false;
    const hold = activeKswarmHolds.get(cleanKey);
    return Boolean(hold && !hold.signal.aborted);
  }

  function hasActiveKswarmWork(parentSessionKey: string): boolean {
    if (countRunningWorkersForParent(parentSessionKey) > 0) return true;
    if ((pendingLaunchCountByParent.get(parentSessionKey) ?? 0) > 0) return true;
    if ((settlingWorkerCountByParent.get(parentSessionKey) ?? 0) > 0) return true;
    if (taskGraph.getReadyTasks(parentSessionKey).length > 0) return true;
    return false;
  }

  function tryDrainKswarmWakeup(parentSessionKey: string): string | null {
    const queuedItems = reportQueue.getPending(parentSessionKey);
    if (queuedItems.length > 0) {
      const runningSiblings = countRunningWorkersForParent(parentSessionKey);
      const launchingSiblings = pendingLaunchCountByParent.get(parentSessionKey) ?? 0;
      const settlingSiblings = settlingWorkerCountByParent.get(parentSessionKey) ?? 0;
      const hasErrorReport = queuedItems.some((item) => item.payload.status === 'error');
      if ((runningSiblings > 0 || launchingSiblings > 0 || settlingSiblings > 0) && !hasErrorReport) {
        return null;
      }
      clearParentDeliveryTimer(parentSessionKey);
      parentRetryCounts.delete(parentSessionKey);
      const batch = queuedItems.map((item) => item.payload);
      const stillRunning = countRunningWorkersForParent(parentSessionKey);
      for (const item of queuedItems) {
        reportQueue.ack(parentSessionKey, item.id);
      }
      emitSseEvent('progress', parentSessionKey);
      return formatDispatchWakeupPrompt(batch, stillRunning);
    }

    const byWorker = pendingChecksByParent.get(parentSessionKey);
    if (byWorker && byWorker.size > 0) {
      const checks = [...byWorker.values()];
      pendingChecksByParent.delete(parentSessionKey);
      const now = Date.now();
      for (const c of checks) {
        const inflight = inflightDispatches.get(c.workerSessionKey);
        if (inflight) {
          inflight.lastCheckSentAt = now;
        }
      }
      return formatDispatchCheckPrompt(checks);
    }

    return null;
  }

  function wakeKswarmHoldIfReady(parentSessionKey: string): void {
    const hold = activeKswarmHolds.get(parentSessionKey);
    if (!hold || hold.signal.aborted || hold.state !== 'holding' || !hold.resolveHold) {
      return;
    }
    const pendingReports = reportQueue.getPending(parentSessionKey);
    if (pendingReports.length > 0) {
      const running = countRunningWorkersForParent(parentSessionKey);
      const launching = pendingLaunchCountByParent.get(parentSessionKey) ?? 0;
      const settling = settlingWorkerCountByParent.get(parentSessionKey) ?? 0;
      const hasErr = pendingReports.some((item) => item.payload.status === 'error');
      if (hasErr || (running === 0 && launching === 0 && settling === 0)) {
        const wake = hold.resolveHold;
        hold.resolveHold = null;
        wake({ kind: 'wakeup' });
      }
      return;
    }
    if ((pendingChecksByParent.get(parentSessionKey)?.size ?? 0) > 0) {
      const wake = hold.resolveHold;
      hold.resolveHold = null;
      wake({ kind: 'wakeup' });
      return;
    }
    if (!hasActiveKswarmWork(parentSessionKey)) {
      const wake = hold.resolveHold;
      hold.resolveHold = null;
      wake({ kind: 'done' });
    }
  }

  function wrapKswarmDriver(
    sessionKey: string | null | undefined,
    taskId: string | null | undefined,
    driver: KswarmDriverLike,
  ): KswarmDriverLike {
    const cleanKey = typeof sessionKey === 'string' ? sessionKey.trim() : '';
    if (!cleanKey || disposed || !driver || typeof driver.run !== 'function') return driver;
    if (isDelegatedWorker(cleanKey) || !swarmSessions.has(cleanKey)) return driver;

    const cleanTaskId =
      typeof taskId === 'string' && taskId.trim() ? taskId.trim() : `kswarm-${crypto.randomUUID()}`;

    const wrappedRun = async (
      initialInput: KswarmDriverRunInput,
      ctx: KswarmDriverRunContext,
    ): Promise<KswarmDriverRunResult> => {
      if (disposed || isDelegatedWorker(cleanKey) || !swarmSessions.has(cleanKey)) {
        return driver.run(initialInput, ctx);
      }

      const existingSwarmId = activeSwarmIdByParent.get(cleanKey);
      if (existingSwarmId) {
        kswarmStore.setTriggerTaskId(cleanKey, existingSwarmId, cleanTaskId);
      }

      const hold: KswarmTurnHold = {
        sessionKey: cleanKey,
        taskId: cleanTaskId,
        state: 'running_round',
        emit: (ev) => ctx.emit(ev),
        signal: ctx.signal,
        pendingSteers: [],
        resolveHold: null,
      };
      activeKswarmHolds.set(cleanKey, hold);

      let round = 0;
      let driverSteerFn: KswarmSteerFn | null = null;
      let lastSessionId: string | null =
        typeof initialInput.sessionId === 'string' && initialInput.sessionId.trim()
          ? initialInput.sessionId.trim()
          : null;
      let lastAnchor: unknown = undefined;
      let accumulatedText = '';
      let accumulatedReasoning = '';
      let completedRoundsUsage: Record<string, unknown> | undefined = undefined;
      let totalHeldMs = 0;
      let sawTextDone = false;
      let sawReasoningDone = false;
      let lastRes: KswarmDriverRunResult = { ok: true, text: '' };
      let abortedByHold = false;
      const prevRoundToolIds = new Set<string>();

      const unifiedSteerFn: KswarmSteerFn = async (text, attachments) => {
        if (disposed || ctx.signal.aborted || activeKswarmHolds.get(cleanKey) !== hold) {
          return false;
        }
        if (hold.state === 'running_round' && driverSteerFn) {
          try {
            const delegated = await driverSteerFn(text, attachments);
            if (delegated !== false) {
              return delegated;
            }
          } catch {
            // Fall through to queue steer if native mid-round steer fails at round boundary.
          }
          if (disposed || ctx.signal.aborted || activeKswarmHolds.get(cleanKey) !== hold) {
            return false;
          }
        }
        hold.pendingSteers.push({
          text,
          ...(Array.isArray(attachments) && attachments.length > 0
            ? { attachments: [...attachments] }
            : {}),
        });
        if (hold.state === 'holding' && hold.resolveHold) {
          const wake = hold.resolveHold;
          hold.resolveHold = null;
          wake({ kind: 'steer' });
        }
        return 'queued';
      };

      ctx.registerSteer?.(unifiedSteerFn);

      const waitForHoldWake = (): Promise<KswarmHoldWakeAction> => {
        if (ctx.signal.aborted || disposed) {
          return Promise.resolve({ kind: 'aborted' });
        }
        return new Promise<KswarmHoldWakeAction>((resolve) => {
          let settled = false;
          const finish = (action: KswarmHoldWakeAction) => {
            if (settled) return;
            settled = true;
            if (hold.resolveHold === finish) {
              hold.resolveHold = null;
            }
            ctx.signal.removeEventListener('abort', onAbort);
            resolve(action);
          };
          const onAbort = () => finish({ kind: 'aborted' });
          hold.resolveHold = finish;
          ctx.signal.addEventListener('abort', onAbort, { once: true });
        });
      };

      const executeRound = async (roundInput: KswarmDriverRunInput): Promise<KswarmDriverRunResult> => {
        round += 1;
        hold.state = 'running_round';
        driverSteerFn = null;

        let roundEmittedText = false;
        let roundEmittedReasoning = false;
        let currentRoundUsage: Record<string, unknown> | null = null;
        const currentRoundToolIdMap = new Map<string, string>();

        const roundCtx: KswarmDriverRunContext = {
          ...ctx,
          registerSteer: (fn: KswarmSteerFn) => {
            driverSteerFn = fn;
          },
          emit: (ev: KswarmDriverEvent) => {
            if (!ev || typeof ev !== 'object') return;
            switch (ev.type) {
              case 'session': {
                if (typeof ev.sessionId === 'string' && ev.sessionId.trim()) {
                  lastSessionId = ev.sessionId.trim();
                }
                ctx.emit(ev);
                return;
              }
              case 'text':
              case 'textDelta': {
                const rawDelta = typeof ev.delta === 'string' ? ev.delta : '';
                if (rawDelta.length > 0) {
                  let delta = rawDelta;
                  if (round >= 2 && !roundEmittedText && accumulatedText.length > 0) {
                    delta = computeParagraphSeparator(accumulatedText, delta) + delta;
                  }
                  roundEmittedText = true;
                  accumulatedText += delta;
                  ctx.emit(delta === rawDelta && ev.type === 'text' ? ev : { ...ev, type: 'text', delta });
                } else {
                  ctx.emit(ev.type === 'text' ? ev : { ...ev, type: 'text' });
                }
                return;
              }
              case 'reasoning':
              case 'reasoningDelta': {
                const rawDelta = typeof ev.delta === 'string' ? ev.delta : '';
                if (rawDelta.length > 0) {
                  let delta = rawDelta;
                  if (round >= 2 && !roundEmittedReasoning && accumulatedReasoning.length > 0) {
                    delta = computeParagraphSeparator(accumulatedReasoning, delta) + delta;
                  }
                  roundEmittedReasoning = true;
                  accumulatedReasoning += delta;
                  ctx.emit(
                    delta === rawDelta && ev.type === 'reasoning'
                      ? ev
                      : { ...ev, type: 'reasoning', delta },
                  );
                } else {
                  ctx.emit(ev.type === 'reasoning' ? ev : { ...ev, type: 'reasoning' });
                }
                return;
              }
              case 'textDone': {
                sawTextDone = true;
                return;
              }
              case 'reasoningDone': {
                sawReasoningDone = true;
                return;
              }
              case 'tool': {
                const call =
                  ev.call && typeof ev.call === 'object' ? (ev.call as Record<string, unknown>) : null;
                if (call && typeof call.id === 'string' && call.id.length > 0) {
                  const rawId = call.id;
                  let mappedId = currentRoundToolIdMap.get(rawId);
                  if (!mappedId) {
                    if (round >= 2 && prevRoundToolIds.has(rawId)) {
                      mappedId = `r${round}:${rawId}`;
                      while (prevRoundToolIds.has(mappedId)) {
                        mappedId = `r${round}:${mappedId}`;
                      }
                    } else {
                      mappedId = rawId;
                    }
                    currentRoundToolIdMap.set(rawId, mappedId);
                  }
                  ctx.emit(mappedId === rawId ? ev : { ...ev, call: { ...call, id: mappedId } });
                } else {
                  ctx.emit(ev);
                }
                return;
              }
              case 'usage': {
                if (ev.usage && typeof ev.usage === 'object' && !Array.isArray(ev.usage)) {
                  currentRoundUsage = mergeWithinRoundUsage(
                    currentRoundUsage,
                    ev.usage as Record<string, unknown>,
                  );
                  const combined = combineAcrossRoundsUsage(completedRoundsUsage, currentRoundUsage);
                  ctx.emit({ ...ev, usage: combined });
                } else {
                  ctx.emit(ev);
                }
                return;
              }
              default: {
                ctx.emit(ev);
                return;
              }
            }
          },
        };

        let res: KswarmDriverRunResult;
        try {
          res = await driver.run(roundInput, roundCtx);
        } finally {
          driverSteerFn = null;
        }

        if (typeof res.sessionId === 'string' && res.sessionId.trim()) {
          lastSessionId = res.sessionId.trim();
        }
        if (res.anchor !== undefined && res.anchor !== null) {
          lastAnchor = res.anchor;
        }
        if (!roundEmittedText && typeof res.text === 'string' && res.text.trim().length > 0) {
          const sep =
            round >= 2 && accumulatedText.length > 0
              ? computeParagraphSeparator(accumulatedText, res.text)
              : '';
          const delta = sep + res.text;
          accumulatedText += delta;
          ctx.emit({ type: 'text', delta });
        }
        if (!roundEmittedReasoning && typeof res.reasoning === 'string' && res.reasoning.trim().length > 0) {
          const sep =
            round >= 2 && accumulatedReasoning.length > 0
              ? computeParagraphSeparator(accumulatedReasoning, res.reasoning)
              : '';
          const delta = sep + res.reasoning;
          accumulatedReasoning += delta;
          ctx.emit({ type: 'reasoning', delta });
        }
        if (res.usage && typeof res.usage === 'object' && !Array.isArray(res.usage)) {
          currentRoundUsage = mergeWithinRoundUsage(
            currentRoundUsage,
            res.usage as Record<string, unknown>,
          );
        }
        completedRoundsUsage = combineAcrossRoundsUsage(completedRoundsUsage, currentRoundUsage);
        if (round >= 2 && completedRoundsUsage) {
          ctx.emit({ type: 'usage', usage: completedRoundsUsage });
        }
        if (typeof res.heldMs === 'number' && Number.isFinite(res.heldMs) && res.heldMs > 0) {
          totalHeldMs += res.heldMs;
        }

        let mappedRes = res;
        if (Array.isArray(res.detached) && res.detached.length > 0 && currentRoundToolIdMap.size > 0) {
          mappedRes = {
            ...res,
            detached: res.detached.map((id) => currentRoundToolIdMap.get(id) ?? id),
          };
        }
        for (const [rawId, mappedId] of currentRoundToolIdMap) {
          prevRoundToolIds.add(rawId);
          prevRoundToolIds.add(mappedId);
        }
        return mappedRes;
      };

      try {
        lastRes = await executeRound(initialInput);

        while (!ctx.signal.aborted && !disposed && lastRes.ok) {
          // Priority 1: queued user mid-swarm steer -> emit steerTaken and run Steer Round.
          if (hold.pendingSteers.length > 0) {
            const steer = hold.pendingSteers.shift()!;
            ctx.emit({ type: 'steerTaken', text: steer.text, round: true });
            const effectiveSessionId = lastSessionId || initialInput.sessionId || null;
            lastRes = await executeRound({
              ...initialInput,
              sessionId: effectiveSessionId,
              fork: null,
              rewind: null,
              prompt: steer.text,
              attachments: steer.attachments ?? [],
            });
            continue;
          }

          // Priority 2: Wait-All barrier satisfied (or error report / watchdog check ready) -> Synthesis Round.
          const wakeupPrompt = tryDrainKswarmWakeup(cleanKey);
          if (wakeupPrompt !== null) {
            const effectiveSessionId = lastSessionId || initialInput.sessionId || null;
            lastRes = await executeRound({
              ...initialInput,
              sessionId: effectiveSessionId,
              fork: null,
              rewind: null,
              prompt: `<kswarm-wakeup>\n${wakeupPrompt}`,
              attachments: [],
            });
            continue;
          }

          // Priority 3: KSwarm still has active workers / launches / settling / ready DAG tasks -> hold in-flight.
          if (hasActiveKswarmWork(cleanKey)) {
            hold.state = 'holding';
            const holdStart = Date.now();
            const action = await waitForHoldWake();
            totalHeldMs += Math.max(0, Date.now() - holdStart);
            if (action.kind === 'aborted' || ctx.signal.aborted || disposed) {
              abortedByHold = true;
              break;
            }
            continue;
          }

          // Priority 4: All workers, reports, checks, and steers finished -> settle unified turn cleanly!
          break;
        }

        const isAborted = abortedByHold || ctx.signal.aborted;
        if (isAborted) {
          if (!stoppingParents.has(cleanKey)) {
            onParentStopped(cleanKey);
          }
          const unconsumedSteers = [
            ...(Array.isArray(lastRes.unconsumedSteers) ? lastRes.unconsumedSteers : []),
            ...hold.pendingSteers.map((s) => s.text),
          ];
          const abortReason =
            typeof ctx.signal.reason === 'string' && ctx.signal.reason.trim()
              ? ctx.signal.reason.trim()
              : lastRes.ok
                ? 'Interrupted by user.'
                : lastRes.error || 'Interrupted by user.';
          return {
            ...lastRes,
            ok: false,
            text: accumulatedText,
            ...(accumulatedReasoning ? { reasoning: accumulatedReasoning } : {}),
            ...(lastSessionId ? { sessionId: lastSessionId } : {}),
            ...(lastAnchor !== undefined ? { anchor: lastAnchor } : {}),
            ...(completedRoundsUsage ? { usage: completedRoundsUsage } : {}),
            ...(totalHeldMs > 0 ? { heldMs: Math.round(totalHeldMs) } : {}),
            error: abortReason,
            stopReason: lastRes.ok ? 'interrupted' : lastRes.stopReason || 'interrupted',
            ...(unconsumedSteers.length > 0 ? { unconsumedSteers } : {}),
          };
        }

        if (!lastRes.ok) {
          const unconsumedSteers = [
            ...(Array.isArray(lastRes.unconsumedSteers) ? lastRes.unconsumedSteers : []),
            ...hold.pendingSteers.map((s) => s.text),
          ];
          return {
            ...lastRes,
            ok: false,
            text: accumulatedText,
            ...(accumulatedReasoning ? { reasoning: accumulatedReasoning } : {}),
            ...(lastSessionId ? { sessionId: lastSessionId } : {}),
            ...(lastAnchor !== undefined ? { anchor: lastAnchor } : {}),
            ...(completedRoundsUsage ? { usage: completedRoundsUsage } : {}),
            ...(totalHeldMs > 0 ? { heldMs: Math.round(totalHeldMs) } : {}),
            ...(unconsumedSteers.length > 0 ? { unconsumedSteers } : {}),
          };
        }

        if (sawTextDone) {
          ctx.emit({ type: 'textDone' });
        }
        if (sawReasoningDone) {
          ctx.emit({ type: 'reasoningDone' });
        }

        return {
          ...lastRes,
          ok: true,
          text: accumulatedText,
          ...(accumulatedReasoning ? { reasoning: accumulatedReasoning } : {}),
          ...(lastSessionId ? { sessionId: lastSessionId } : {}),
          ...(lastAnchor !== undefined ? { anchor: lastAnchor } : {}),
          ...(completedRoundsUsage ? { usage: completedRoundsUsage } : {}),
          ...(totalHeldMs > 0 ? { heldMs: Math.round(totalHeldMs) } : {}),
        };
      } finally {
        if (activeKswarmHolds.get(cleanKey) === hold) {
          activeKswarmHolds.delete(cleanKey);
        }
        syncParentBackgroundJobs(cleanKey);
      }
    };

    return new Proxy(driver, {
      get(target, prop) {
        if (prop === 'run') return wrappedRun;
        const val = Reflect.get(target, prop);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });
  }

  async function expandSwarmPrompt(
    agent: string,
    sessionKey: string | null | undefined,
    prompt: string,
  ): Promise<KswarmExpandResult> {
    const parsed = parseKswarmCommand(prompt);
    if (!parsed.matched) {
      return { handled: false };
    }

    const cleanKey = typeof sessionKey === 'string' && sessionKey.trim() ? sessionKey.trim() : null;
    const keyParsed = cleanKey ? splitSessionKey(cleanKey) : null;
    const cleanAgent = sanitizeIdToken(keyParsed?.agent || agent, 48).toLowerCase();

    if (
      cleanKey &&
      (isDelegatedWorker(cleanKey) ||
        (!cleanKey.includes(':') && cleanAgent && isDelegatedWorker(`${cleanAgent}:${cleanKey}`)))
    ) {
      return {
        handled: true,
        error: 'Delegated workers cannot invoke /kswarm recursively.',
      };
    }

    if (!cleanAgent || !RUNNABLE_DISPATCH_AGENT_SET.has(cleanAgent)) {
      return {
        handled: true,
        error: `CLI "${cleanAgent || agent}" is not supported for /kswarm orchestration.`,
      };
    }

    const cliCfg = getCliConfig(cleanAgent);
    const runnableIds = getRunnableAgentIds();

    let available = getAvailableAgentsSync();
    if (available.length === 0 && !cachedCliRows && typeof host?.cliRows === 'function') {
      available = await detectInstalledRunnableAgents();
    }

    const pool = mergeSwarmWorkerPool({
      brainAgent: cleanAgent,
      configuredTargets: cliCfg.targets,
      availableAgents: available,
      runnableIds,
    });

    if (!parsed.argument.trim()) {
      return {
        handled: true,
        error: buildKswarmUsageMessage(pool),
      };
    }

    if (cleanKey) {
      activateSwarmSession(cleanKey);
      const run = kswarmStore.createRun({
        parentSessionKey: cleanKey,
        goal: parsed.argument,
        coordinatorAgent: cleanAgent,
        triggerTaskId: getActiveParentTaskId(cleanKey),
      });
      activeSwarmIdByParent.set(cleanKey, run.swarmId);
    } else {
      pendingTurn1SwarmGoal = parsed.argument;
    }

    const maxConcurrency = clampDispatchMaxConcurrency(cliCfg.maxConcurrency);
    const expanded = buildKswarmCoordinatorPrompt({
      goal: parsed.argument,
      brainAgent: cleanAgent,
      pool,
      maxConcurrency,
    });

    return {
      handled: true,
      prompt: expanded,
      activate: true,
      sessionKey: cleanKey,
    };
  }

  function getActiveTargetsForBrain(sessionKey: string | null | undefined): {
    parentAgent: string;
    cliCfg: CliDispatchConfig;
    activeTargets: DispatchTargetConfig[];
  } | null {
    const cleanKey = typeof sessionKey === 'string' ? sessionKey.trim() : '';
    const parsed = splitSessionKey(cleanKey);
    if (!parsed) return null;
    if (isDelegatedWorker(cleanKey)) return null;
    if (isInternalBackgroundSession(parsed.agent, cleanKey)) return null;
    if (swarmSessions.has(cleanKey)) {
      const rawCfg = getCliConfig(parsed.agent);
      const cliCfg: CliDispatchConfig = {
        ...createDefaultCliDispatchConfig(),
        ...rawCfg,
        enabled: true,
        // `/kswarm` workers are strictly ephemeral one-shot sessions (zero sidebar clutter).
        reuseSession: false,
        maxConcurrency: rawCfg.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY,
      };
      const activeTargets = mergeSwarmWorkerPool({
        brainAgent: parsed.agent,
        configuredTargets: rawCfg.targets,
        availableAgents: getAvailableAgentsSync(),
        runnableIds: getRunnableAgentIds(),
      });
      if (activeTargets.length === 0) return null;
      return { parentAgent: parsed.agent, cliCfg, activeTargets };
    }
    return getActiveTargetsForAgent(parsed.agent);
  }

  function computePolicySig(
    active: { cliCfg: CliDispatchConfig; activeTargets: DispatchTargetConfig[] } | null,
  ): string {
    if (!active) return 'off';
    const sorted = active.activeTargets
      .slice()
      .sort((a, b) => a.id.localeCompare(b.id));
    const hash = crypto
      .createHash('sha1')
      .update(
        JSON.stringify({
          t: sorted.map((t) => [t.id, t.alias, t.agent, t.model ?? '', t.effort ?? '', t.roleNote]),
          p: active.cliCfg.customPrompt || '',
        }),
      )
      .digest('hex')
      .slice(0, 12);
    return `on:${hash}`;
  }

  /**
   * Pure, side-effect-free MCP toolset signature for Layer-2 warm-process invalidation.
   * Returns `'0'` when disabled/worker/no runnable targets, or `'1-<sha1-8>'` when active.
   */
  function getMcpSignature(
    agent: string,
    sessionKey: string | null | undefined,
  ): string {
    const rawKey = typeof sessionKey === 'string' ? sessionKey.trim() : '';
    const cleanAgent = sanitizeIdToken(agent, 48).toLowerCase();
    if (rawKey) {
      if (isDelegatedWorker(rawKey)) return '0';
      if (!rawKey.includes(':') && cleanAgent && isDelegatedWorker(`${cleanAgent}:${rawKey}`)) {
        return '0';
      }
      if (isInternalBackgroundSession(cleanAgent, rawKey)) return '0';
    }
    const parsed = rawKey ? splitSessionKey(rawKey) : null;
    const effectiveAgent = parsed?.agent || cleanAgent;
    if (!effectiveAgent) return '0';
    const swarmKey = rawKey
      ? swarmSessions.has(rawKey)
        ? rawKey
        : !rawKey.includes(':') && cleanAgent && swarmSessions.has(`${cleanAgent}:${rawKey}`)
          ? `${cleanAgent}:${rawKey}`
          : ''
      : '';
    const active = swarmKey
      ? getActiveTargetsForBrain(swarmKey)
      : getActiveTargetsForAgent(effectiveAgent);
    if (!active) return '0';
    const sorted = active.activeTargets
      .slice()
      .sort((a, b) => a.id.localeCompare(b.id));
    const hash = crypto
      .createHash('sha1')
      .update(
        JSON.stringify(
          sorted.map((t) => [t.id, t.alias, t.agent, t.model ?? '', t.effort ?? '', t.roleNote]),
        ),
      )
      .digest('hex')
      .slice(0, 8);
    return `1-${hash}`;
  }

  function getPolicyPrompt(
    agent: string,
    sessionKey: string | null | undefined,
    isFirstTurn: boolean,
  ): DispatchPolicyPromptResult {
    const empty: DispatchPolicyPromptResult = { system: '', prefix: '' };
    const cleanKey = typeof sessionKey === 'string' ? sessionKey.trim() : '';
    const cleanAgent = sanitizeIdToken(agent, 48).toLowerCase();
    if (!cleanKey || isDelegatedWorker(cleanKey) || isInternalBackgroundSession(cleanAgent, cleanKey)) {
      return empty;
    }

    const active = getActiveTargetsForBrain(cleanKey);
    const currentSig = computePolicySig(active);
    const prevSig = isFirstTurn ? 'off' : (sessionPolicySig.get(cleanKey) ?? 'off');
    setSessionPolicySig(cleanKey, currentSig);

    if (cleanAgent === 'claude') {
      if (currentSig !== 'off' && active) {
        const policy = buildDispatchPolicyPrompt(active.activeTargets, active.cliCfg.customPrompt);
        // Steady-state & Turn-1 & off->on (Layer-2 respawns Claude with fresh --append-system-prompt):
        // return byte-identical `system` with empty `prefix` for 100% Anthropic prompt cache hits.
        // On mid-session config/customPrompt edit (on:A -> on:B while warm), also deliver `prefix` once
        // in case the warm process was not respawned (e.g., customPrompt-only change).
        const warmConfigChanged = !isFirstTurn && prevSig.startsWith('on:') && prevSig !== currentSig;
        return { system: policy, prefix: warmConfigChanged ? policy : '' };
      }
      if (!isFirstTurn && prevSig.startsWith('on:') && currentSig === 'off') {
        return { system: '', prefix: DISPATCH_DISABLED_NOTICE };
      }
      return empty;
    }

    // All non-Claude drivers (antigravity, vibe, codex, kimi, opencode, grok, zcode, qwen, codebuddy, pi, dsh):
    // - Steady-state (!isFirstTurn && prevSig === currentSig): 0 bytes injected -> 100% KV prompt cache preserved!
    // - Leaves Codex W.systemPrompt untouched so WGt never drifts between Turn 1 and Turn 2.
    if (!isFirstTurn && prevSig === currentSig) {
      return empty;
    }
    if (currentSig !== 'off' && active) {
      return {
        system: '',
        prefix: buildDispatchPolicyPrompt(active.activeTargets, active.cliCfg.customPrompt),
      };
    }
    if (prevSig.startsWith('on:') && currentSig === 'off') {
      return { system: '', prefix: DISPATCH_DISABLED_NOTICE };
    }
    return empty;
  }

  function buildBlackboardTools(): DispatchMcpToolDefinition[] {
    return [
      {
        name: POST_BOARD_NOTE_TOOL_NAME,
        description:
          'Post a shared note, architectural decision, file-claim, or alert to the mission blackboard visible to the coordinator and sibling workers in this chat.',
        inputSchema: {
          type: 'object',
          properties: {
            kind: {
              type: 'string',
              enum: ['note', 'decision', 'file-claim', 'alert'],
              description: 'Category of blackboard note (default: "note").',
            },
            text: {
              type: 'string',
              description: 'Concise message to share on the blackboard.',
            },
            files: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional list of file paths associated with this note or claim.',
            },
          },
          required: ['text'],
        },
      },
      {
        name: READ_BOARD_NOTES_TOOL_NAME,
        description:
          'Read shared blackboard notes (and optional incremental updates via sinceSeq) posted by the coordinator and sibling workers in this chat.',
        inputSchema: {
          type: 'object',
          properties: {
            sinceSeq: {
              type: 'number',
              description: 'Optional sequence number; return only notes with seq > sinceSeq.',
            },
          },
        },
      },
    ];
  }

  function getTools(sessionKey: string | null | undefined): DispatchMcpToolDefinition[] {
    const cleanKey = typeof sessionKey === 'string' ? sessionKey.trim() : '';
    if (!cleanKey) return [];

    // Strict anti-recursion: delegated workers (including ephemeral `/kswarm` workers held in
    // `oneShotSessions`) ONLY receive shared blackboard tools, NEVER dispatch/inspect/steer/stop/reset!
    if (isDelegatedWorker(cleanKey)) {
      return buildBlackboardTools();
    }

    const parsed = splitSessionKey(cleanKey);
    if (isInternalBackgroundSession(parsed?.agent || '', cleanKey)) return [];

    const active = getActiveTargetsForBrain(cleanKey);
    if (!active) return [];

    const targetList = active.activeTargets
      .map(
        (t) =>
          `${t.alias} (agent=${t.agent}, model=${formatDispatchModelLabel(t.model) || 'default'}${t.effort ? `, effort=${t.effort}` : ''}${t.roleNote ? `, role=${t.roleNote}` : ''})`,
      )
      .join('; ');

    return [
      {
        name: DISPATCH_TOOL_NAME,
        description: `Async delegate coding/editing/testing to a local worker (inherits your permissions, reuses session by default). Returns immediately; Kitsune wakes you when done. Targets: ${targetList}.`,
        inputSchema: {
          type: 'object',
          properties: {
            target: {
              type: 'string',
              description:
                'Target alias, id, or agent name (optional when only one target is enabled).',
            },
            task: {
              type: 'string',
              description:
                'Self-contained brief: goal, exact file paths, constraints, and verification.',
            },
            context: {
              type: 'string',
              description: 'Optional concise plan/decision context.',
            },
            workdir: {
              type: 'string',
              description: 'Optional working directory override (defaults to current session workdir).',
            },
            fresh: {
              type: 'boolean',
              description:
                'Always leave false to reuse the cached worker session within this conversation; pass true ONLY for concurrent parallel instances of the same target or when the user explicitly requests a fresh session (default: false).',
            },
            taskId: {
              type: 'string',
              description:
                'Optional DAG task identifier so downstream tasks can reference it in `dependsOn`.',
            },
            dependsOn: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Optional list of upstream `taskId` values that must complete before this task launches.',
            },
            claimedFiles: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Optional list of file paths this worker intends to modify (used for conflict detection).',
            },
            verifyCommand: {
              type: 'string',
              description:
                'Optional shell verification command to run after the worker settles before reporting.',
            },
          },
          required: ['task'],
        },
      },
      {
        name: INSPECT_WORKER_TOOL_NAME,
        description:
          'Inspect live progress of running or cached dispatched worker(s) in this chat (phase, active/recent tools, changed files, latest output, watchdog alerts).',
        inputSchema: {
          type: 'object',
          properties: {
            target: {
              type: 'string',
              description: 'Optional target alias, id, or agent name to filter; omit to inspect all workers.',
            },
            workerSessionKey: {
              type: 'string',
              description: 'Optional exact workerSessionKey to inspect.',
            },
          },
        },
      },
      {
        name: STEER_WORKER_TOOL_NAME,
        description:
          'Correct or redirect a dispatched worker immediately. Stops its current turn if running (default) and sends a corrective instruction on the same reused worker session.',
        inputSchema: {
          type: 'object',
          properties: {
            target: {
              type: 'string',
              description: 'Target alias, id, or agent name (optional when only one worker exists).',
            },
            workerSessionKey: {
              type: 'string',
              description: 'Exact workerSessionKey to steer (preferred when multiple workers exist).',
            },
            instruction: {
              type: 'string',
              description: 'Concrete correction or redirection instruction explaining what was wrong and what to do instead.',
            },
            stopFirst: {
              type: 'boolean',
              description: 'Stop the worker current turn before sending the correction (default: true).',
            },
          },
          required: ['instruction'],
        },
      },
      {
        name: STOP_WORKER_TOOL_NAME,
        description:
          'Abort a running dispatched worker turn without deleting its session history.',
        inputSchema: {
          type: 'object',
          properties: {
            target: {
              type: 'string',
              description: 'Optional target alias, id, or agent name; omit to stop all running workers.',
            },
            workerSessionKey: {
              type: 'string',
              description: 'Optional exact workerSessionKey to stop.',
            },
            reason: {
              type: 'string',
              description: 'Optional brief reason for stopping the worker.',
            },
          },
        },
      },
      {
        name: RESET_WORKER_TOOL_NAME,
        description:
          'Reset the cached worker session for a dispatch target (or all targets in this conversation) so the next dispatch starts fresh.',
        inputSchema: {
          type: 'object',
          properties: {
            target: {
              type: 'string',
              description: 'Optional target alias or id to reset; omit to reset all cached workers.',
            },
          },
        },
      },
      ...buildBlackboardTools(),
    ];
  }

  function handlesTool(toolName: string | null | undefined): boolean {
    return (
      toolName === DISPATCH_TOOL_NAME ||
      toolName === INSPECT_WORKER_TOOL_NAME ||
      toolName === STEER_WORKER_TOOL_NAME ||
      toolName === STOP_WORKER_TOOL_NAME ||
      toolName === RESET_WORKER_TOOL_NAME ||
      toolName === POST_BOARD_NOTE_TOOL_NAME ||
      toolName === READ_BOARD_NOTES_TOOL_NAME
    );
  }

  function isLongTool(_toolName: string | null | undefined): boolean {
    return false;
  }

  function resolveTarget(
    activeTargets: DispatchTargetConfig[],
    requested?: string | null,
  ): DispatchTargetConfig | null {
    const q = typeof requested === 'string' ? requested.trim() : '';
    if (!q) {
      return activeTargets.length === 1 ? activeTargets[0] : activeTargets[0] ?? null;
    }
    const low = q.toLowerCase();
    return (
      activeTargets.find((t) => t.id === q || t.alias.toLowerCase() === low) ||
      activeTargets.find((t) => t.agent.toLowerCase() === low) ||
      null
    );
  }

  async function resolveWorkdirForParent(
    parentSessionKey: string,
    explicitWorkdir?: string,
  ): Promise<string> {
    if (typeof explicitWorkdir === 'string' && explicitWorkdir.trim()) {
      return explicitWorkdir.trim();
    }
    try {
      const asyncWd = await host?.workdirForSession?.(parentSessionKey);
      if (typeof asyncWd === 'string' && asyncWd.trim()) return asyncWd.trim();
    } catch {
      // ignore
    }
    try {
      const syncWd = host?.syncWorkdirForSession?.(parentSessionKey);
      if (typeof syncWd === 'string' && syncWd.trim()) return syncWd.trim();
    } catch {
      // ignore
    }
    return host?.workdir || process.cwd();
  }

  function getSnapForTask(
    sessionKey: string,
    taskId: string,
  ): DispatchTurnSnapshotLike | null {
    const live = host?.snapshotFor?.(sessionKey)?.snapshot;
    if (live && live.taskId === taskId) return live;
    const last = host?.lastSettledByKey?.get(sessionKey);
    if (last && last.taskId === taskId) return last;
    return null;
  }

  async function resolveFinalSnap(
    sessionKey: string,
    taskId: string,
  ): Promise<DispatchTurnSnapshotLike | null> {
    const strict = getSnapForTask(sessionKey, taskId);
    if (strict) return strict;
    if (typeof host?.getHistory === 'function') {
      try {
        const hist = await host.getHistory(sessionKey);
        if (Array.isArray(hist) && hist.length > 0) {
          const matched = [...hist].reverse().find((h) => h?.taskId === taskId);
          if (matched) return matched;
        }
      } catch {
        // ignore
      }
    }
    const live = host?.snapshotFor?.(sessionKey)?.snapshot;
    if (live && !live.taskId) return live;
    const last = host?.lastSettledByKey?.get(sessionKey);
    if (last && !last.taskId) return last;
    return null;
  }

  function settleBindingForEntry(entry: InflightDispatch, nextStatus: 'idle' | 'error'): void {
    entry.binding.status = nextStatus;
    entry.binding.lastUsedAt = Date.now();
    const isCurrentReusable =
      entry.keepReusableSlot &&
      getCliConfig(entry.binding.parentAgent).reuseSession &&
      slotToWorkerKey.get(entry.idxKey) === entry.workerSessionKey;
    if (!isCurrentReusable) {
      evictWorkerFromActiveList(entry.workerSessionKey);
    }
    persistWorkersToDisk();
  }

  function incPendingLaunch(parentSessionKey: string): void {
    pendingLaunchCountByParent.set(
      parentSessionKey,
      (pendingLaunchCountByParent.get(parentSessionKey) ?? 0) + 1,
    );
  }

  function decPendingLaunch(parentSessionKey: string): void {
    const next = (pendingLaunchCountByParent.get(parentSessionKey) ?? 0) - 1;
    if (next > 0) {
      pendingLaunchCountByParent.set(parentSessionKey, next);
    } else {
      pendingLaunchCountByParent.delete(parentSessionKey);
    }
  }

  function countRunningWorkersForParent(parentSessionKey: string): number {
    let count = 0;
    for (const entry of inflightDispatches.values()) {
      if (!entry.settled && !entry.cancelled && entry.parentSessionKey === parentSessionKey) {
        count += 1;
      }
    }
    return count;
  }

  function isParentBusy(parentSessionKey: string): boolean {
    try {
      if (host?.liveTaskId?.(parentSessionKey)) return true;
    } catch {
      // ignore
    }
    const snap = host?.snapshotFor?.(parentSessionKey)?.snapshot;
    if (!snap) return false;
    if (snap.phase === 'streaming' || snap.phase === 'queued' || snap.phase === 'running') {
      return true;
    }
    if (Array.isArray(snap.interactions) && snap.interactions.length > 0) {
      return true;
    }
    return false;
  }

  function isUserStoppedSettlement(
    sessionKey: string,
    taskId: string | null,
    failure: unknown,
  ): boolean {
    if (failure && typeof failure === 'object') {
      const rec = failure as Record<string, unknown>;
      if (rec.stoppedByUser === true) return true;
      const errStr =
        typeof rec.error === 'string'
          ? rec.error
          : typeof rec.message === 'string'
            ? rec.message
            : '';
      if (/interrupted by user|stopped by user/i.test(errStr)) return true;
    } else if (typeof failure === 'string' && /interrupted by user|stopped by user/i.test(failure)) {
      return true;
    } else if (failure instanceof Error && /interrupted by user|stopped by user/i.test(failure.message)) {
      return true;
    }

    const snap =
      (taskId ? getSnapForTask(sessionKey, taskId) : null) ??
      host?.snapshotFor?.(sessionKey)?.snapshot ??
      host?.lastSettledByKey?.get(sessionKey) ??
      null;
    const effectiveTaskId = taskId || snap?.taskId || null;
    if (effectiveTaskId && host?.userStoppedTurns?.get(sessionKey) === effectiveTaskId) {
      return true;
    }
    if (snap?.error && /interrupted by user|stopped by user/i.test(String(snap.error))) {
      return true;
    }
    return false;
  }

  function scheduleParentDelivery(parentSessionKey: string, delayMs: number): void {
    if (disposed) return;
    if (reportQueue.getPending(parentSessionKey).length === 0) return;
    clearParentDeliveryTimer(parentSessionKey);
    const timer = setTimeout(() => {
      parentDeliveryTimers.delete(parentSessionKey);
      void deliverReportsToParent(parentSessionKey);
    }, delayMs);
    timer.unref?.();
    parentDeliveryTimers.set(parentSessionKey, timer);
  }

  async function deliverReportsToParent(parentSessionKey: string): Promise<void> {
    if (disposed) return;
    if (deliveringParents.has(parentSessionKey)) return;

    const queuedItems = reportQueue.getPending(parentSessionKey);
    if (queuedItems.length === 0) {
      return;
    }

    // Wait-All Batch Barrier: hold completed reports until all in-flight, launching, and
    // settling sibling workers for this parent finish, EXCEPT when any buffered report
    // has `status === 'error'` (smart error escape hatch: wake immediately so the brain
    // can handle/retry the error without waiting blindly for slow siblings).
    const runningSiblings = countRunningWorkersForParent(parentSessionKey);
    const launchingSiblings = pendingLaunchCountByParent.get(parentSessionKey) ?? 0;
    const settlingSiblings = settlingWorkerCountByParent.get(parentSessionKey) ?? 0;
    const hasErrorReport = queuedItems.some((item) => item.payload.status === 'error');
    if ((runningSiblings > 0 || launchingSiblings > 0 || settlingSiblings > 0) && !hasErrorReport) {
      return;
    }

    // CRITICAL: Check activeKswarmHolds BEFORE isParentBusy (an active KSwarm hold keeps
    // the parent turn in phase === 'streaming', so isParentBusy is always true!).
    const kswarmHold = activeKswarmHolds.get(parentSessionKey);
    if (kswarmHold && !kswarmHold.signal.aborted) {
      if (kswarmHold.state === 'holding' && kswarmHold.resolveHold) {
        const wake = kswarmHold.resolveHold;
        kswarmHold.resolveHold = null;
        wake({ kind: 'wakeup' });
      }
      // If state === 'running_round', the hold loop drains immediately when the round ends.
      return;
    }

    if (typeof host?.prompt !== 'function') return;

    if (isParentBusy(parentSessionKey)) {
      // Wait for parent's onTurnSettled to drain buffered reports when idle.
      return;
    }

    deliveringParents.add(parentSessionKey);
    const batch = queuedItems.map((item) => item.payload);

    const handleDeliveryFailure = (reason: string) => {
      let anyDeadLettered = false;
      for (const item of queuedItems) {
        const res = reportQueue.requeueOrDeadLetter(
          parentSessionKey,
          item.id,
          reason,
          maxReportDeliveryAttempts,
        );
        if (res.deadLettered) {
          anyDeadLettered = true;
          log(
            `moved report ${item.id} (${item.targetAlias}) for parent ${parentSessionKey} to dead-letter queue after ${maxReportDeliveryAttempts} attempts: ${reason}`,
          );
        }
      }
      const remaining = reportQueue.getPending(parentSessionKey);
      if (remaining.length > 0) {
        const attempt = parentRetryCounts.get(parentSessionKey) ?? 0;
        parentRetryCounts.set(parentSessionKey, attempt + 1);
        const delay =
          reportRetryDelaysMs[Math.min(attempt, reportRetryDelaysMs.length - 1)] ?? 1000;
        log(`parent ${parentSessionKey} delivery deferred (${reason}); retrying in ${delay}ms`);
        scheduleParentDelivery(parentSessionKey, delay);
      } else {
        parentRetryCounts.delete(parentSessionKey);
      }
      if (anyDeadLettered) {
        emitSseEvent('progress', parentSessionKey);
      }
    };

    try {
      const stillRunning = countRunningWorkersForParent(parentSessionKey);
      const promptText = formatDispatchWakeupPrompt(batch, stillRunning);
      const clientRef = `dispatch-report:${crypto.randomUUID()}`;
      const seqBeforePrompt = parentSettleSeq.get(parentSessionKey) ?? 0;

      // Omit `model`/`effort` so parent's remembered model/effort stays intact (zero launchDrift).
      const receipt = await host.prompt({
        origin: 'agent',
        clientRef,
        prompt: promptText,
        sessionKey: parentSessionKey,
        noQueue: true,
      });

      if (!receipt || receipt.busy) {
        handleDeliveryFailure('Parent session is busy');
        return;
      }

      const actualParentKey =
        typeof receipt.sessionKey === 'string' && receipt.sessionKey.trim()
          ? receipt.sessionKey.trim()
          : parentSessionKey;
      const receiptTaskId = typeof receipt.taskId === 'string' && receipt.taskId ? receipt.taskId : null;

      // Guard against closing the dock in the brief window between report ack and Brain turn streaming.
      const snapAfterPrompt = receiptTaskId ? getSnapForTask(actualParentKey, receiptTaskId) : null;
      const alreadySettled =
        (parentSettleSeq.get(actualParentKey) ?? 0) > seqBeforePrompt ||
        Boolean(snapAfterPrompt && (snapAfterPrompt.phase === 'done' || snapAfterPrompt.phase === 'idle'));
      if (!alreadySettled) {
        awaitingBrainAfterReport.set(actualParentKey, {
          taskId: receiptTaskId,
          wokenAt: Date.now(),
        });
        activeMissionParents.add(actualParentKey);
        lastParentBusyByKey.set(actualParentKey, true);
      }

      for (const item of queuedItems) {
        reportQueue.ack(parentSessionKey, item.id);
      }
      parentRetryCounts.delete(parentSessionKey);

      if (receiptTaskId) {
        const lastReport = batch[batch.length - 1];
        const msgId = `dr-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
        const originPayload = {
          kind: 'session',
          fromKey: lastReport.workerSessionKey,
          fromTitle: lastReport.target,
          msgId,
          initiator: 'agent',
          authorRole: 'agent',
        };
        try {
          if (typeof host.noteTurnOrigin === 'function') {
            host.noteTurnOrigin(actualParentKey, receiptTaskId, originPayload);
          } else if (typeof host.noteOrigin === 'function') {
            host.noteOrigin(actualParentKey, receiptTaskId, originPayload);
          }
        } catch {
          // ignore origin annotation error
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      handleDeliveryFailure(msg);
    } finally {
      deliveringParents.delete(parentSessionKey);
      const remaining = reportQueue.getPending(parentSessionKey);
      if (
        !disposed &&
        remaining.length > 0 &&
        !parentDeliveryTimers.has(parentSessionKey) &&
        !isParentBusy(parentSessionKey)
      ) {
        const stillRunning = countRunningWorkersForParent(parentSessionKey);
        const stillLaunching = pendingLaunchCountByParent.get(parentSessionKey) ?? 0;
        if (
          (stillRunning === 0 && stillLaunching === 0) ||
          remaining.some((r) => r.payload.status === 'error')
        ) {
          scheduleParentDelivery(parentSessionKey, PARENT_DELIVERY_SETTLE_DELAY_MS);
        }
      } else if (!disposed && remaining.length === 0) {
        drainPendingChecks(parentSessionKey);
      }
      if (!disposed) {
        syncMissionActive(parentSessionKey);
        emitSseEvent('progress', parentSessionKey);
      }
    }
  }

  function mergeChangedFiles(
    gitFiles: Array<{ path: string; added: number; removed: number }>,
    toolFiles: DispatchChangedFile[],
  ): DispatchChangedFile[] {
    const byPath = new Map<string, DispatchChangedFile>();
    for (const f of toolFiles) {
      const norm = f.path.replace(/\\/g, '/').replace(/^\.\//, '');
      byPath.set(norm, { ...f, path: norm });
    }
    for (const gf of gitFiles) {
      const norm = gf.path.replace(/\\/g, '/').replace(/^\.\//, '');
      byPath.set(norm, {
        path: norm,
        added: gf.added,
        removed: gf.removed,
      });
    }
    return [...byPath.values()];
  }

  function drainReadyDagTasks(parentSessionKey: string): void {
    if (disposed) return;
    const active = getActiveTargetsForBrain(parentSessionKey);
    if (!active) return;
    const maxConcurrency = clampDispatchMaxConcurrency(active.cliCfg.maxConcurrency);
    const ready = taskGraph.getReadyTasks(parentSessionKey);
    for (const node of ready) {
      const key = dagPayloadKey(parentSessionKey, node.taskId);
      const saved = pendingDagPayloads.get(key);
      if (!saved) continue;
      const inFlight =
        countRunningWorkersForParent(parentSessionKey) +
        (pendingLaunchCountByParent.get(parentSessionKey) ?? 0);
      if (inFlight >= maxConcurrency) break;
      pendingDagPayloads.delete(key);
      void executeDispatchAgent(
        { ...saved.rawArgs, taskId: node.taskId, _fromDagQueue: true },
        parentSessionKey,
        null,
      );
    }
  }

  async function handleWorkerSettled(entry: InflightDispatch, failure: unknown): Promise<void> {
    if (entry.settled || entry.cancelled || disposed) return;
    const settleEpoch = parentStopEpoch.get(entry.parentSessionKey) ?? 0;
    entry.settled = true;
    incSettlingWorker(entry.parentSessionKey);
    activeMissionParents.add(entry.parentSessionKey);
    try {
      if (inflightDispatches.get(entry.workerSessionKey) === entry) {
        inflightDispatches.delete(entry.workerSessionKey);
      }
      clearPendingCheckForWorker(entry.parentSessionKey, entry.workerSessionKey);
      stopWatchdogIfIdle();

      const finalSnap = await resolveFinalSnap(entry.workerSessionKey, entry.taskId);
      if (
        entry.cancelled ||
        disposed ||
        (parentStopEpoch.get(entry.parentSessionKey) ?? 0) !== settleEpoch
      ) {
        return;
      }

      const rawError = extractFailureText(finalSnap, failure);
      const rawReply = String(finalSnap?.text ?? '').trim();
      const reply = truncateReplyHeadTail(rawReply, entry.workerSessionKey, MAX_REPLY_CHARS);
      const toolChangedFiles = extractChangedFilesFromToolCalls(
        finalSnap?.toolCalls,
        finalSnap?.subAgents,
      );
      const gitChangedFiles = entry.workdir
        ? collectGitChangedFiles(entry.workdir, entry.baselineChangedFiles)
        : [];
      const changedFiles = mergeChangedFiles(gitChangedFiles, toolChangedFiles);
      const usage = summarizeUsage(finalSnap?.usage);

      let verifyResult: DispatchVerifyResult | null = null;
      if (!rawError && entry.verifyCommand && entry.workdir) {
        try {
          verifyResult = await runVerificationGate(entry.workdir, entry.verifyCommand);
        } catch (err) {
          verifyResult = {
            status: 'failed',
            command: entry.verifyCommand,
            exitCode: 1,
            durationMs: 0,
            outputTail: err instanceof Error ? err.message : String(err),
          };
        }
        if (verifyResult) {
          workerVerifyResults.set(entry.workerSessionKey, verifyResult);
        }
      }
      if (
        entry.cancelled ||
        disposed ||
        (parentStopEpoch.get(entry.parentSessionKey) ?? 0) !== settleEpoch
      ) {
        return;
      }

      if (entry.cancelled || disposed) return;

      const verifyFailed = !rawError && verifyResult?.status === 'failed';
      const effectiveError =
        rawError ??
        (verifyFailed
          ? `Verification gate failed${verifyResult?.exitCode !== undefined ? ` (exit ${verifyResult.exitCode})` : ''}${verifyResult?.outputTail ? `: ${verifyResult.outputTail.trim().slice(0, 200)}` : ''}`
          : null);

      entry.binding.turns += 1;
      const progressBeforeSettle = buildWorkerLiveProgress(entry.binding, entry);
      settleBindingForEntry(entry, effectiveError ? 'error' : 'idle');

      const lastSummary = effectiveError
        ? effectiveError
        : extractTextPreview(rawReply, 240) ||
          (changedFiles.length > 0 ? `Changed ${changedFiles.length} file(s)` : 'Completed');
      const endedAt = Date.now();
      const durationMs = Math.max(0, endedAt - entry.startedAt);
      const recentOutputLines = extractRecentOutputLines(rawReply);

      if (entry.isKswarm && entry.swarmId && entry.swarmMember) {
        kswarmStore.settleWorker({
          parentSessionKey: entry.parentSessionKey,
          swarmId: entry.swarmId,
          member: entry.swarmMember,
          status: effectiveError ? 'failed' : 'done',
          report: reply || lastSummary,
          error: effectiveError,
          durationMs,
          endedAt,
          ...(usage?.totalTokens !== undefined ? { totalTokens: usage.totalTokens } : {}),
          tools: toKswarmTools(finalSnap?.toolCalls),
          recentOutputLines,
          changedFiles,
          verifyResult,
        });
        notifyKswarmSnapshot(entry.parentSessionKey);
      }

      recordRecentWorker(
        entry.parentSessionKey,
        {
          ...progressBeforeSettle,
          changedFilesCount: changedFiles.length,
          changedFiles,
          verifyResult,
          error: effectiveError,
        },
        effectiveError ? 'error' : 'completed',
        lastSummary,
      );

      if (entry.dagTaskId) {
        taskGraph.markSettled(entry.parentSessionKey, entry.dagTaskId, {
          status: effectiveError ? 'failed' : 'completed',
          summary: lastSummary,
          error: effectiveError ?? undefined,
          verifyResult,
        });
        emitSseEvent('board', entry.parentSessionKey);
        drainReadyDagTasks(entry.parentSessionKey);
      }

      const report: PendingDispatchReport = {
        workerSessionKey: entry.workerSessionKey,
        taskId: entry.taskId,
        ...(entry.dagTaskId ? { dagTaskId: entry.dagTaskId } : {}),
        target: entry.target.alias,
        targetId: entry.target.id,
        agent: entry.target.agent,
        model: entry.target.model,
        inheritedTier: entry.binding.inheritedTier,
        reused: entry.reused,
        turns: entry.binding.turns,
        durationMs,
        status: effectiveError ? 'error' : 'completed',
        changedFiles,
        ...(verifyResult ? { verifyResult } : {}),
        ...(usage ? { usage } : {}),
        reply,
        ...(effectiveError ? { error: effectiveError } : {}),
      };

      reportQueue.enqueue(entry.parentSessionKey, {
        workerSessionKey: entry.workerSessionKey,
        targetAlias: entry.target.alias,
        payload: report,
      });
      if (entry.isKswarm) {
        await cleanupEphemeralWorkerSession(entry.workerSessionKey);
      }
      emitSseEvent('progress', entry.parentSessionKey);
      scheduleParentDelivery(entry.parentSessionKey, PARENT_DELIVERY_SETTLE_DELAY_MS);
    } finally {
      decSettlingWorker(entry.parentSessionKey);
      if (!disposed) {
        wakeKswarmHoldIfReady(entry.parentSessionKey);
        const pKey = entry.parentSessionKey;
        const remaining = reportQueue.getPending(pKey);
        if (
          remaining.length > 0 &&
          !parentDeliveryTimers.has(pKey) &&
          !activeKswarmHolds.has(pKey) &&
          countRunningWorkersForParent(pKey) === 0 &&
          (pendingLaunchCountByParent.get(pKey) ?? 0) === 0 &&
          (settlingWorkerCountByParent.get(pKey) ?? 0) === 0
        ) {
          scheduleParentDelivery(pKey, PARENT_DELIVERY_SETTLE_DELAY_MS);
        }
      }
    }
  }

  async function executeDispatchAgent(
    rawArgs: Record<string, unknown>,
    parentSessionKey: string,
    signal?: AbortSignal | null,
  ): Promise<{ ok: boolean; message: string }> {
    const active = getActiveTargetsForBrain(parentSessionKey);
    if (!active) {
      return {
        ok: false,
        message: 'Agent dispatch is disabled or has no enabled targets for this CLI.',
      };
    }
    if (typeof host?.prompt !== 'function') {
      return {
        ok: false,
        message: 'Host prompt runner is unavailable.',
      };
    }

    const task = typeof rawArgs.task === 'string' ? rawArgs.task.trim() : '';
    if (!task) {
      return { ok: false, message: 'dispatch_agent requires a non-empty `task` string.' };
    }

    const requestedTarget = typeof rawArgs.target === 'string' ? rawArgs.target.trim() : '';
    const target = resolveTarget(active.activeTargets, requestedTarget || null);
    if (!target) {
      const available = active.activeTargets.map((t) => t.alias).join(', ');
      return {
        ok: false,
        message: `Unknown dispatch target "${requestedTarget}". Available targets: ${available}.`,
      };
    }

    // Verify target CLI is installed when host reports agent cards.
    const cards = host.agentCards || host.agents || [];
    if (cards.length > 0) {
      const card = cards.find((c) => c?.id === target.agent);
      if (card && card.installed === false) {
        return {
          ok: false,
          message: `Dispatch target "${target.alias}" references uninstalled CLI "${target.agent}".`,
        };
      }
    }

    const contextText = typeof rawArgs.context === 'string' ? rawArgs.context.trim() : '';
    const explicitWorkdir = typeof rawArgs.workdir === 'string' ? rawArgs.workdir.trim() : undefined;
    const fresh = rawArgs.fresh === true;
    const fromDagQueue = rawArgs._fromDagQueue === true;
    const requestedDagTaskId =
      typeof rawArgs.taskId === 'string' && rawArgs.taskId.trim() ? rawArgs.taskId.trim() : undefined;
    const dependsOn = Array.isArray(rawArgs.dependsOn)
      ? rawArgs.dependsOn
          .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
          .map((d) => d.trim())
      : [];
    const claimedFiles = Array.isArray(rawArgs.claimedFiles)
      ? rawArgs.claimedFiles
          .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
          .map((f) => f.trim())
      : [];
    const explicitVerifyCommand =
      typeof rawArgs.verifyCommand === 'string' && rawArgs.verifyCommand.trim()
        ? rawArgs.verifyCommand.trim().replace(/[\r\n\0]/g, '').slice(0, MAX_VERIFY_COMMAND_CHARS)
        : '';
    const effectiveVerifyCommand =
      explicitVerifyCommand || target.verifyCommand || active.cliCfg.verifyCommand || '';

    // DAG registration + file-claim conflict detection (when taskId / dependsOn / claimedFiles provided,
    // or when replacing an earlier failed DAG task with a matching description).
    let dagNode = requestedDagTaskId ? taskGraph.getTask(parentSessionKey, requestedDagTaskId) : undefined;
    let fileClaimConflicts: Array<{ file: string; workers: string[] }> = [];
    const matchesExistingFailedTask =
      !fromDagQueue &&
      !requestedDagTaskId &&
      dependsOn.length === 0 &&
      claimedFiles.length === 0 &&
      taskGraph.hasMatchingFailedTask(parentSessionKey, {
        taskId: '',
        task,
        dependsOn: [],
        claimedFiles: undefined,
      });
    if (
      !fromDagQueue &&
      (requestedDagTaskId || dependsOn.length > 0 || claimedFiles.length > 0 || matchesExistingFailedTask)
    ) {
      activeMissionParents.add(parentSessionKey);
      try {
        dagNode = taskGraph.addTask({
          parentSessionKey,
          taskId: requestedDagTaskId,
          targetAlias: target.alias,
          task,
          context: contextText || undefined,
          dependsOn,
          claimedFiles: claimedFiles.length > 0 ? claimedFiles : undefined,
        });
      } catch (err) {
        return {
          ok: false,
          message: JSON.stringify({
            status: 'error',
            error: err instanceof Error ? err.message : String(err),
          }),
        };
      }

      if (claimedFiles.length > 0) {
        const allClaims: WorkerFileClaim[] = [];
        for (const inflight of inflightDispatches.values()) {
          if (inflight.settled || inflight.cancelled) continue;
          if (inflight.parentSessionKey !== parentSessionKey) continue;
          if (inflight.claimedFiles && inflight.claimedFiles.length > 0) {
            allClaims.push({
              workerKey: inflight.dagTaskId || inflight.workerSessionKey,
              targetAlias: inflight.target.alias,
              files: inflight.claimedFiles,
            });
          }
        }
        for (const tNode of taskGraph.getTasks(parentSessionKey)) {
          if (tNode.taskId === dagNode.taskId) continue;
          if (tNode.status !== 'pending' && tNode.status !== 'blocked' && tNode.status !== 'running') {
            continue;
          }
          if (tNode.claimedFiles && tNode.claimedFiles.length > 0) {
            allClaims.push({
              workerKey: tNode.taskId,
              targetAlias: tNode.targetAlias,
              files: tNode.claimedFiles,
            });
          }
        }
        allClaims.push({
          workerKey: dagNode.taskId,
          targetAlias: target.alias,
          files: claimedFiles,
        });
        fileClaimConflicts = detectFileClaimConflicts(allClaims);
        if (fileClaimConflicts.length > 0) {
          const summary = fileClaimConflicts
            .map((c) => `${c.file} (${c.workers.join(', ')})`)
            .join('; ');
          blackboard.postNote({
            parentSessionKey,
            author: 'system',
            kind: 'alert',
            text: `File-claim conflict detected: ${summary}`,
            files: fileClaimConflicts.map((c) => c.file),
          });
        }
      }

      emitSseEvent('board', parentSessionKey);

      if (dagNode.status === 'blocked') {
        pendingDagPayloads.set(dagPayloadKey(parentSessionKey, dagNode.taskId), {
          rawArgs: { ...rawArgs, taskId: dagNode.taskId },
          target,
        });
        emitSseEvent('progress', parentSessionKey);
        return {
          ok: true,
          message: JSON.stringify({
            status: 'blocked',
            taskId: dagNode.taskId,
            target: target.alias,
            agent: target.agent,
            dependsOn: dagNode.dependsOn,
            ...(fileClaimConflicts.length > 0 ? { fileClaimConflicts } : {}),
            message: `Task "${dagNode.taskId}" queued as blocked; will auto-launch once dependencies [${dagNode.dependsOn.join(', ')}] complete.`,
          }),
        };
      }
    }

    // Enforce maxConcurrency cap (default 4) per parent session.
    const maxConcurrency = clampDispatchMaxConcurrency(active.cliCfg.maxConcurrency);
    const activeCount =
      countRunningWorkersForParent(parentSessionKey) +
      (pendingLaunchCountByParent.get(parentSessionKey) ?? 0);
    if (activeCount >= maxConcurrency) {
      if (dagNode && !fromDagQueue) {
        pendingDagPayloads.set(dagPayloadKey(parentSessionKey, dagNode.taskId), {
          rawArgs: { ...rawArgs, taskId: dagNode.taskId },
          target,
        });
      }
      return {
        ok: false,
        message: JSON.stringify({
          status: 'concurrency_limit',
          runningCount: activeCount,
          maxConcurrency,
          target: target.alias,
          message: `Max concurrent workers (${maxConcurrency}) reached for this chat. Wait for a running worker to finish before launching more.`,
        }),
      };
    }

    // Live brain permission tier evaluation (re-evaluated on EVERY dispatch turn!).
    const inheritedTier = computeLiveBrainTier(parentSessionKey, target.permissionCap);
    const policy = mapTierToDriverPolicy(target.agent, inheritedTier);

    const slotKey = target.id;
    const idxKey = slotIndexKey(parentSessionKey, slotKey);
    const prevKey = slotToWorkerKey.get(idxKey);
    const prevBinding = prevKey ? workerByKey.get(prevKey) ?? null : null;

    if (prevBinding && (prevBinding.status === 'running' || prevBinding.status === 'stopping') && !fresh) {
      if (dagNode && !pendingDagPayloads.has(dagPayloadKey(parentSessionKey, dagNode.taskId))) {
        taskGraph.markSettled(parentSessionKey, dagNode.taskId, {
          status: 'failed',
          error: 'Worker session is busy.',
        });
        emitSseEvent('board', parentSessionKey);
      }
      return {
        ok: false,
        message: JSON.stringify({
          status: 'busy',
          workerSessionKey: prevBinding.workerSessionKey,
          target: target.alias,
          message:
            'This worker session is already executing a turn. Wait for it to finish or pass fresh: true for an independent parallel session.',
        }),
      };
    }

    const isKswarmDispatch = swarmSessions.has(parentSessionKey);
    const canReuse =
      !isKswarmDispatch &&
      active.cliCfg.reuseSession &&
      !fresh &&
      prevBinding !== null &&
      prevBinding.workerAgent === target.agent &&
      prevBinding.workerModel === (target.model ?? null);

    let binding: DispatchWorkerBinding;
    let presetSessionId: string | undefined;
    const now = Date.now();
    const keepReusableSlot = !isKswarmDispatch && active.cliCfg.reuseSession;
    const claimReusableSlot =
      keepReusableSlot &&
      (!prevBinding || (prevBinding.status !== 'running' && prevBinding.status !== 'stopping'));

    if (canReuse && prevBinding) {
      binding = prevBinding;
      binding.inheritedTier = inheritedTier;
      binding.lastUsedAt = now;
      binding.status = 'running';
      rememberKnownWorkerKey(binding.workerSessionKey);
    } else {
      // Evict superseded idle binding so replaced workers never accumulate in listWorkers().
      // Do NOT clobber an active running reusable slot when spawning parallel `fresh: true` workers.
      if (claimReusableSlot && prevBinding) {
        evictWorkerFromActiveList(prevBinding.workerSessionKey);
      }
      const workerSessionId = crypto.randomUUID();
      const provisionalKey = `${target.agent}:${workerSessionId}`;
      presetSessionId = workerSessionId;
      binding = {
        parentSessionKey,
        parentAgent: active.parentAgent,
        slotKey,
        targetId: target.id,
        targetAlias: target.alias,
        workerSessionKey: provisionalKey,
        workerAgent: target.agent,
        workerModel: target.model ?? null,
        inheritedTier,
        turns: 0,
        createdAt: now,
        lastUsedAt: now,
        status: 'running',
      };
      // Register BEFORE host.prompt so anti-recursion and permission hooks see it immediately!
      rememberKnownWorkerKey(provisionalKey);
      if (isKswarmDispatch) {
        ephemeralWorkerKeys.add(provisionalKey);
      }
      workerByKey.set(provisionalKey, binding);
      if (claimReusableSlot) {
        slotToWorkerKey.set(idxKey, provisionalKey);
      }
    }
    if (!isKswarmDispatch) {
      persistWorkersToDisk();
    }

    const provisionalWorkerKey = binding.workerSessionKey;

    const rollbackProvisional = (
      nextStatus: 'idle' | 'error',
      dagFailure?: { status: 'failed' | 'stopped'; error?: string },
    ) => {
      if (isKswarmDispatch) {
        host?.oneShotSessions?.delete(binding.workerSessionKey);
        host?.oneShotSessions?.delete(provisionalWorkerKey);
      }
      if (!canReuse) {
        evictWorkerFromActiveList(binding.workerSessionKey);
      } else {
        binding.status = nextStatus;
        binding.lastUsedAt = Date.now();
      }
      if (
        dagNode &&
        dagFailure &&
        !pendingDagPayloads.has(dagPayloadKey(parentSessionKey, dagNode.taskId))
      ) {
        taskGraph.markSettled(parentSessionKey, dagNode.taskId, {
          status: dagFailure.status,
          error: dagFailure.error,
        });
        emitSseEvent('board', parentSessionKey);
      }
      if (!isKswarmDispatch) {
        persistWorkersToDisk();
      }
    };

    if (signal?.aborted) {
      rollbackProvisional('idle', { status: 'stopped', error: 'Aborted' });
      return {
        ok: false,
        message: JSON.stringify({
          status: 'aborted',
          workerSessionKey: provisionalWorkerKey,
          target: target.alias,
          agent: target.agent,
        }),
      };
    }

    const workerTitle = target.alias || getAgentDisplayLabel(target.agent, host);

    // Track concurrent launches before awaiting workdir/prompt so parallel dispatch_agent calls
    // in the same turn never race the Wait-All barrier.
    const launchEpoch = parentStopEpoch.get(parentSessionKey) ?? 0;
    activeMissionParents.add(parentSessionKey);
    incPendingLaunch(parentSessionKey);
    try {
      const workdir = await resolveWorkdirForParent(parentSessionKey, explicitWorkdir);
      if (disposed || (parentStopEpoch.get(parentSessionKey) ?? 0) !== launchEpoch) {
        rollbackProvisional('idle', { status: 'stopped', error: 'Stopped by user' });
        return {
          ok: false,
          message: JSON.stringify({
            status: 'aborted',
            workerSessionKey: provisionalWorkerKey,
            target: target.alias,
            agent: target.agent,
          }),
        };
      }
      const baselineChangedFiles = new Set(collectGitChangedFiles(workdir).map((f) => f.path));

      const promptSections: string[] = [];
      if (policy.promptConstraint) {
        promptSections.push(policy.promptConstraint);
      }
      if (contextText) {
        promptSections.push(`## Context\n${contextText}`);
      }
      promptSections.push(task);
      const fullPrompt = promptSections.join('\n\n');

      const startedAt = Date.now();
      const clientRef = `dispatch:${target.id}:${crypto.randomUUID()}`;

      const promptReq: Record<string, unknown> = {
        origin: 'agent',
        clientRef,
        prompt: fullPrompt,
        agent: target.agent,
        workdir,
        noQueue: true,
        ...(isKswarmDispatch ? { background: true } : {}),
      };
      if (canReuse) {
        promptReq.sessionKey = provisionalWorkerKey;
      } else if (!isKswarmDispatch) {
        // Native two-stage naming: immediate placeholder `workerTitle` + async `queueGeneratedTitle`
        // from clean raw `task` (honoring user's `会话自动起名` setting cleanly without blocking).
        promptReq.naming = { title: workerTitle, opening: task };
      }
      if (target.model) promptReq.model = target.model;
      if (target.effort) promptReq.effort = target.effort;
      if (target.agent === 'vibe' && policy.mode) {
        promptReq.agentMode = policy.mode;
      }

      // Hide `/kswarm` workers from sidebar, notifications, Dynamic Island & Task Monitor BEFORE launch.
      if (isKswarmDispatch) {
        host.oneShotSessions?.add(provisionalWorkerKey);
      }

      const receipt = await host.prompt(
        promptReq,
        presetSessionId ? { presetSessionId } : undefined,
      );

      if (!receipt || receipt.busy) {
        rollbackProvisional('idle', {
          status: 'failed',
          error: `Worker agent "${target.agent}" is busy.`,
        });
        return {
          ok: false,
          message: JSON.stringify({
            status: 'busy',
            workerSessionKey: provisionalWorkerKey,
            target: target.alias,
            error: `Worker agent "${target.agent}" is busy.`,
          }),
        };
      }

      const receiptKey =
        typeof receipt.sessionKey === 'string' && receipt.sessionKey.trim()
          ? receipt.sessionKey.trim()
          : '';
      const actualWorkerKey = receiptKey || provisionalWorkerKey;
      const taskId = typeof receipt.taskId === 'string' && receipt.taskId.trim() ? receipt.taskId.trim() : null;

      // Reconcile receipt.sessionKey cleanly on both fresh and reused dispatches so we never track a ghost key.
      if (actualWorkerKey !== provisionalWorkerKey) {
        if (!canReuse && inflightDispatches.has(actualWorkerKey)) {
          rollbackProvisional('error', {
            status: 'failed',
            error: `Fresh dispatch collided with an already-running session (${actualWorkerKey}).`,
          });
          return {
            ok: false,
            message: JSON.stringify({
              status: 'error',
              workerSessionKey: actualWorkerKey,
              target: target.alias,
              agent: target.agent,
              error: `Fresh dispatch collided with an already-running session (${actualWorkerKey}).`,
            }),
          };
        }
        workerByKey.delete(provisionalWorkerKey);
        if (slotToWorkerKey.get(idxKey) === provisionalWorkerKey) {
          slotToWorkerKey.set(idxKey, actualWorkerKey);
        }
        binding.workerSessionKey = actualWorkerKey;
        workerByKey.set(actualWorkerKey, binding);
        rememberKnownWorkerKey(actualWorkerKey);
        if (isKswarmDispatch) {
          ephemeralWorkerKeys.add(actualWorkerKey);
          host.oneShotSessions?.add(actualWorkerKey);
          host.oneShotSessions?.delete(provisionalWorkerKey);
        } else {
          persistWorkersToDisk();
        }
      }

      if (!taskId) {
        rollbackProvisional('error', {
          status: 'failed',
          error: 'Host did not return a taskId for worker turn.',
        });
        return {
          ok: false,
          message: JSON.stringify({
            status: 'error',
            workerSessionKey: actualWorkerKey,
            target: target.alias,
            agent: target.agent,
            error: 'Host did not return a taskId for worker turn.',
          }),
        };
      }

      // If parent was stopped while host.prompt was awaiting, stop this newly launched worker immediately!
      if (disposed || (parentStopEpoch.get(parentSessionKey) ?? 0) !== launchEpoch) {
        try {
          host?.stopSession?.(actualWorkerKey);
        } catch {
          // ignore
        }
        rollbackProvisional('idle', { status: 'stopped', error: 'Stopped by user' });
        return {
          ok: false,
          message: JSON.stringify({
            status: 'aborted',
            workerSessionKey: actualWorkerKey,
            target: target.alias,
            agent: target.agent,
          }),
        };
      }

      // Register inflight BEFORE awaiting any async metadata hooks so fast turns never miss settlement.
      const initialSnap = host?.snapshotFor?.(actualWorkerKey)?.snapshot ?? null;
      workerWorkdirs.set(actualWorkerKey, workdir);
      if (dagNode || claimedFiles.length > 0 || dependsOn.length > 0) {
        workerDagMeta.set(actualWorkerKey, {
          ...(dagNode ? { taskId: dagNode.taskId } : {}),
          ...(dependsOn.length > 0 ? { dependsOn } : {}),
          ...(claimedFiles.length > 0 ? { claimedFiles } : {}),
        });
      }
      const willNotifySpawned =
        !isKswarmDispatch && !canReuse && typeof host.noteSpawnedPrompt === 'function';
      if (dagNode) {
        taskGraph.markRunning(
          parentSessionKey,
          dagNode.taskId,
          actualWorkerKey,
          claimedFiles.length > 0 ? claimedFiles : undefined,
        );
        emitSseEvent('board', parentSessionKey, { skipSessionsSync: willNotifySpawned });
      }
      let kswarmReg: { swarmId: string; member: string } | null = null;
      if (isKswarmDispatch) {
        const currentRunId = activeSwarmIdByParent.get(parentSessionKey) ?? kswarmStore.getLatestSwarmId(parentSessionKey);
        const parentSnapTaskId =
          activeKswarmHolds.get(parentSessionKey)?.taskId ??
          host?.snapshotFor?.(parentSessionKey)?.snapshot?.taskId ??
          null;
        kswarmReg = kswarmStore.registerWorker({
          parentSessionKey,
          swarmId: currentRunId,
          preferredName: dagNode?.taskId || target.alias || target.agent,
          workerSessionKey: actualWorkerKey,
          agent: target.agent,
          model: target.model ?? null,
          task,
          taskId: dagNode?.taskId,
          dependsOn: dependsOn.length > 0 ? dependsOn : undefined,
          claimedFiles: claimedFiles.length > 0 ? claimedFiles : undefined,
          startedAt,
        });
        activeSwarmIdByParent.set(parentSessionKey, kswarmReg.swarmId);
        if (parentSnapTaskId) {
          kswarmStore.setTriggerTaskId(parentSessionKey, kswarmReg.swarmId, parentSnapTaskId);
        }
        kswarmWorkerMeta.set(actualWorkerKey, {
          parentSessionKey,
          swarmId: kswarmReg.swarmId,
          member: kswarmReg.member,
        });
      }
      const inflightEntry: InflightDispatch = {
        workerSessionKey: actualWorkerKey,
        taskId,
        ...(dagNode ? { dagTaskId: dagNode.taskId } : {}),
        ...(dependsOn.length > 0 ? { dependsOn } : {}),
        ...(claimedFiles.length > 0 ? { claimedFiles } : {}),
        workdir,
        baselineChangedFiles,
        ...(effectiveVerifyCommand ? { verifyCommand: effectiveVerifyCommand } : {}),
        parentSessionKey,
        binding,
        target,
        keepReusableSlot,
        idxKey,
        reused: canReuse,
        startedAt,
        lastActivityAt: startedAt,
        lastProgressFingerprint: computeSnapshotFingerprint(initialSnap),
        lastCheckSentAt: 0,
        lastAlert: null,
        lastAlertDetail: null,
        settled: false,
        ...(kswarmReg ? { isKswarm: true, swarmId: kswarmReg.swarmId, swarmMember: kswarmReg.member } : {}),
      };
      inflightDispatches.set(actualWorkerKey, inflightEntry);
      if (kswarmReg) {
        notifyKswarmSnapshot(parentSessionKey);
      }
      ensureWatchdogRunning();
      emitSseEvent('progress', parentSessionKey, { skipSessionsSync: willNotifySpawned });

      const msgId = `dp-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const fromTitle = host.titleOverrides?.get(parentSessionKey) || parentSessionKey;
      const originPayload = {
        kind: 'session',
        fromKey: parentSessionKey,
        fromTitle,
        msgId,
        initiator: 'agent',
        authorRole: 'agent',
      };
      try {
        if (typeof host.noteTurnOrigin === 'function') {
          host.noteTurnOrigin(actualWorkerKey, taskId, originPayload);
        } else if (typeof host.noteOrigin === 'function') {
          host.noteOrigin(actualWorkerKey, taskId, originPayload);
        }
      } catch {
        // ignore origin annotation error
      }

      // On fresh spawn, link worker under parent in Kitsune's sidebar tree WITHOUT messaging enrollment (via !== 'atom').
      if (willNotifySpawned) {
        try {
          await host.noteSpawnedPrompt!({
            from: parentSessionKey,
            sessionKey: actualWorkerKey,
            taskId,
            text: task,
            via: 'dispatch',
            quiet: true,
          });
          syncParentBackgroundJobs(parentSessionKey, { forceEmit: true });
        } catch {
          // best-effort sidebar nesting
          syncParentBackgroundJobs(parentSessionKey);
        }
      }

      // Fast-path race check: if the worker already settled before or during prompt return, enqueue immediately.
      if (!inflightEntry.settled && !inflightEntry.cancelled) {
        const alreadySnap = getSnapForTask(actualWorkerKey, taskId);
        if (alreadySnap && (alreadySnap.phase === 'done' || alreadySnap.phase === 'idle')) {
          void handleWorkerSettled(inflightEntry, null);
        }
      }

      return {
        ok: true,
        message: JSON.stringify({
          status: 'dispatched',
          workerSessionKey: actualWorkerKey,
          taskId,
          ...(dagNode ? { dagTaskId: dagNode.taskId } : {}),
          target: target.alias,
          agent: target.agent,
          model: formatDispatchModelLabel(target.model) || null,
          inheritedTier,
          reused: canReuse,
          turns: binding.turns,
          ...(fileClaimConflicts.length > 0 ? { fileClaimConflicts } : {}),
        }),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      rollbackProvisional('error', { status: 'failed', error: msg });
      return {
        ok: false,
        message: JSON.stringify({
          status: 'error',
          workerSessionKey: binding.workerSessionKey,
          target: target.alias,
          agent: target.agent,
          error: msg,
        }),
      };
    } finally {
      decPendingLaunch(parentSessionKey);
      // Unblock buffered sibling reports if this launch failed/aborted or settled during launch
      // and no other running/launching workers remain for this parent.
      const remainingQueue = reportQueue.getPending(parentSessionKey);
      if (
        !disposed &&
        remainingQueue.length > 0 &&
        countRunningWorkersForParent(parentSessionKey) === 0 &&
        (pendingLaunchCountByParent.get(parentSessionKey) ?? 0) === 0 &&
        !parentDeliveryTimers.has(parentSessionKey)
      ) {
        scheduleParentDelivery(parentSessionKey, PARENT_DELIVERY_SETTLE_DELAY_MS);
      }
      if (!disposed) {
        wakeKswarmHoldIfReady(parentSessionKey);
      }
    }
  }

  function resolveWorkerBindingForParent(
    parentSessionKey: string,
    requestedWorkerKey?: string,
    requestedTarget?: string,
  ): DispatchWorkerBinding | null {
    if (requestedWorkerKey) {
      const direct = workerByKey.get(requestedWorkerKey);
      if (direct && direct.parentSessionKey === parentSessionKey) return direct;
      const inflight = inflightDispatches.get(requestedWorkerKey);
      if (inflight && inflight.parentSessionKey === parentSessionKey) return inflight.binding;
      return null;
    }

    const candidates: DispatchWorkerBinding[] = [];
    const seen = new Set<string>();
    for (const inflight of inflightDispatches.values()) {
      if (inflight.settled || inflight.cancelled) continue;
      if (inflight.parentSessionKey !== parentSessionKey) continue;
      seen.add(inflight.workerSessionKey);
      candidates.push(inflight.binding);
    }
    for (const b of listWorkers(parentSessionKey)) {
      if (!seen.has(b.workerSessionKey)) {
        seen.add(b.workerSessionKey);
        candidates.push(b);
      }
    }
    if (candidates.length === 0) return null;
    if (!requestedTarget) return candidates[0];
    const low = requestedTarget.toLowerCase();
    return (
      candidates.find((b) => b.targetId === requestedTarget || b.targetAlias.toLowerCase() === low) ||
      candidates.find((b) => b.workerAgent.toLowerCase() === low) ||
      null
    );
  }

  async function executeSteerWorker(
    rawArgs: Record<string, unknown>,
    parentSessionKey: string,
    opts?: { bypassCorrectionLimit?: boolean },
  ): Promise<{ ok: boolean; message: string }> {
    const active = getActiveTargetsForBrain(parentSessionKey);
    if (!active && !opts?.bypassCorrectionLimit) {
      return {
        ok: false,
        message: 'Agent dispatch is disabled or has no enabled targets for this CLI.',
      };
    }
    if (typeof host?.prompt !== 'function') {
      return { ok: false, message: 'Host prompt runner is unavailable.' };
    }

    const instruction = typeof rawArgs.instruction === 'string' ? rawArgs.instruction.trim() : '';
    if (!instruction) {
      return { ok: false, message: 'steer_dispatched_worker requires a non-empty `instruction` string.' };
    }

    const requestedWorkerKey =
      typeof rawArgs.workerSessionKey === 'string' && rawArgs.workerSessionKey.trim()
        ? rawArgs.workerSessionKey.trim()
        : undefined;
    const requestedTarget =
      typeof rawArgs.target === 'string' && rawArgs.target.trim() ? rawArgs.target.trim() : undefined;
    const stopFirst = rawArgs.stopFirst !== false;

    const binding = resolveWorkerBindingForParent(parentSessionKey, requestedWorkerKey, requestedTarget);
    if (!binding) {
      return {
        ok: false,
        message: JSON.stringify({
          status: 'not_found',
          message: 'No matching dispatched worker session found for this chat.',
        }),
      };
    }

    const cliCfg = active?.cliCfg ?? getCliConfig(binding.parentAgent);
    const maxCorrectionRounds = sanitizeMaxCorrectionRounds(cliCfg.maxCorrectionRounds);
    const currentRounds = workerCorrectionRounds.get(binding.workerSessionKey) ?? 0;
    if (!opts?.bypassCorrectionLimit && currentRounds >= maxCorrectionRounds) {
      return {
        ok: false,
        message: JSON.stringify({
          status: 'max_corrections_reached',
          workerSessionKey: binding.workerSessionKey,
          target: binding.targetAlias,
          correctionRounds: currentRounds,
          maxCorrectionRounds,
          message: `Reached max correction rounds (${maxCorrectionRounds}) for worker "${binding.targetAlias}". Escalate to the user or reset the worker.`,
        }),
      };
    }

    const target =
      active?.activeTargets.find((t) => t.id === binding.targetId) ??
      active?.activeTargets.find((t) => t.agent === binding.workerAgent) ?? {
        id: binding.targetId,
        alias: binding.targetAlias,
        agent: binding.workerAgent,
        model: binding.workerModel,
        effort: null,
        roleNote: '',
        enabled: true,
      };

    const existingInflight = inflightDispatches.get(binding.workerSessionKey);
    if (existingInflight && !existingInflight.settled && !existingInflight.cancelled) {
      if (!stopFirst) {
        return {
          ok: false,
          message: JSON.stringify({
            status: 'busy',
            workerSessionKey: binding.workerSessionKey,
            target: binding.targetAlias,
            message: 'Worker is currently running and stopFirst is false.',
          }),
        };
      }
      existingInflight.cancelled = true;
      existingInflight.settled = true;
      inflightDispatches.delete(binding.workerSessionKey);
      clearPendingCheckForWorker(parentSessionKey, binding.workerSessionKey);
      await stopAndAwaitWorkerSettle(binding.workerSessionKey, binding);
      binding.status = 'idle';
    }

    const nextRound = opts?.bypassCorrectionLimit ? currentRounds : currentRounds + 1;
    if (!opts?.bypassCorrectionLimit) {
      workerCorrectionRounds.set(binding.workerSessionKey, nextRound);
    }

    const kswarmMeta = kswarmWorkerMeta.get(binding.workerSessionKey) ?? null;
    const isKswarmSteer = Boolean(kswarmMeta || existingInflight?.isKswarm);
    const inheritedTier = computeLiveBrainTier(parentSessionKey, target.permissionCap);
    const policy = mapTierToDriverPolicy(target.agent, inheritedTier);
    const idxKey = slotIndexKey(parentSessionKey, binding.slotKey);

    binding.inheritedTier = inheritedTier;
    binding.status = 'running';
    binding.lastUsedAt = Date.now();
    workerByKey.set(binding.workerSessionKey, binding);
    if (!isKswarmSteer) {
      persistWorkersToDisk();
    }

    activeMissionParents.add(parentSessionKey);
    const launchEpoch = parentStopEpoch.get(parentSessionKey) ?? 0;
    incPendingLaunch(parentSessionKey);
    try {
      const workdir = await resolveWorkdirForParent(parentSessionKey);
      if (disposed || (parentStopEpoch.get(parentSessionKey) ?? 0) !== launchEpoch) {
        binding.status = 'idle';
        if (!isKswarmSteer) persistWorkersToDisk();
        return {
          ok: false,
          message: JSON.stringify({
            status: 'aborted',
            workerSessionKey: binding.workerSessionKey,
            target: target.alias,
          }),
        };
      }
      const promptSections: string[] = [];
      if (policy.promptConstraint) {
        promptSections.push(policy.promptConstraint);
      }
      promptSections.push(
        `[Supervisor Correction #${nextRound}/${maxCorrectionRounds}]\nThe coordinator reviewed your progress and found an issue to correct immediately:\n\n${instruction}`,
      );
      const fullPrompt = promptSections.join('\n\n');
      const startedAt = Date.now();
      const promptReq: Record<string, unknown> = {
        origin: 'agent',
        clientRef: `dispatch-steer:${target.id}:${crypto.randomUUID()}`,
        prompt: fullPrompt,
        agent: target.agent,
        sessionKey: binding.workerSessionKey,
        workdir,
        noQueue: true,
        ...(isKswarmSteer ? { background: true } : {}),
      };
      if (target.model) promptReq.model = target.model;
      if (target.effort) promptReq.effort = target.effort;
      if (target.agent === 'vibe' && policy.mode) {
        promptReq.agentMode = policy.mode;
      }

      const receipt = await host.prompt(promptReq);
      if (disposed || (parentStopEpoch.get(parentSessionKey) ?? 0) !== launchEpoch) {
        try {
          host?.stopSession?.(binding.workerSessionKey);
        } catch {
          // ignore
        }
        binding.status = 'idle';
        persistWorkersToDisk();
        return {
          ok: false,
          message: JSON.stringify({
            status: 'aborted',
            workerSessionKey: binding.workerSessionKey,
            target: target.alias,
          }),
        };
      }
      if (!receipt || receipt.busy) {
        binding.status = 'idle';
        workerCorrectionRounds.set(binding.workerSessionKey, currentRounds);
        persistWorkersToDisk();
        return {
          ok: false,
          message: JSON.stringify({
            status: 'busy',
            workerSessionKey: binding.workerSessionKey,
            target: target.alias,
            error: `Worker agent "${target.agent}" is busy.`,
          }),
        };
      }

      const taskId = typeof receipt.taskId === 'string' && receipt.taskId.trim() ? receipt.taskId.trim() : null;
      if (!taskId) {
        binding.status = 'error';
        workerCorrectionRounds.set(binding.workerSessionKey, currentRounds);
        persistWorkersToDisk();
        return {
          ok: false,
          message: JSON.stringify({
            status: 'error',
            workerSessionKey: binding.workerSessionKey,
            target: target.alias,
            error: 'Host did not return a taskId for steered worker turn.',
          }),
        };
      }

      const initialSnap = host?.snapshotFor?.(binding.workerSessionKey)?.snapshot ?? null;
      const dagMeta = workerDagMeta.get(binding.workerSessionKey);
      const effectiveVerify = target.verifyCommand || cliCfg.verifyCommand || '';
      const inflightEntry: InflightDispatch = {
        workerSessionKey: binding.workerSessionKey,
        taskId,
        ...(dagMeta?.taskId ? { dagTaskId: dagMeta.taskId } : {}),
        ...(dagMeta?.dependsOn ? { dependsOn: dagMeta.dependsOn } : {}),
        ...(dagMeta?.claimedFiles ? { claimedFiles: dagMeta.claimedFiles } : {}),
        workdir,
        baselineChangedFiles: new Set(collectGitChangedFiles(workdir).map((f) => f.path)),
        ...(effectiveVerify ? { verifyCommand: effectiveVerify } : {}),
        parentSessionKey,
        binding,
        target,
        keepReusableSlot: cliCfg.reuseSession,
        idxKey,
        reused: true,
        startedAt,
        lastActivityAt: startedAt,
        lastProgressFingerprint: computeSnapshotFingerprint(initialSnap),
        lastCheckSentAt: 0,
        lastAlert: null,
        lastAlertDetail: null,
        settled: false,
        ...(isKswarmSteer && kswarmMeta
          ? { isKswarm: true, swarmId: kswarmMeta.swarmId, swarmMember: kswarmMeta.member }
          : existingInflight?.isKswarm && existingInflight.swarmId && existingInflight.swarmMember
            ? {
                isKswarm: true,
                swarmId: existingInflight.swarmId,
                swarmMember: existingInflight.swarmMember,
              }
            : {}),
      };
      inflightDispatches.set(binding.workerSessionKey, inflightEntry);
      if (inflightEntry.isKswarm) {
        notifyKswarmSnapshot(parentSessionKey);
      }
      ensureWatchdogRunning();
      emitSseEvent('progress', parentSessionKey);

      const msgId = `ds-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const fromTitle = host.titleOverrides?.get(parentSessionKey) || parentSessionKey;
      const originPayload = {
        kind: 'session',
        fromKey: parentSessionKey,
        fromTitle,
        msgId,
        initiator: 'agent',
        authorRole: 'agent',
      };
      try {
        if (typeof host.noteTurnOrigin === 'function') {
          host.noteTurnOrigin(binding.workerSessionKey, taskId, originPayload);
        } else if (typeof host.noteOrigin === 'function') {
          host.noteOrigin(binding.workerSessionKey, taskId, originPayload);
        }
      } catch {
        // ignore
      }

      if (!inflightEntry.settled && !inflightEntry.cancelled) {
        const alreadySnap = getSnapForTask(binding.workerSessionKey, taskId);
        if (alreadySnap && (alreadySnap.phase === 'done' || alreadySnap.phase === 'idle')) {
          void handleWorkerSettled(inflightEntry, null);
        }
      }

      return {
        ok: true,
        message: JSON.stringify({
          status: 'steered',
          workerSessionKey: binding.workerSessionKey,
          taskId,
          target: target.alias,
          agent: target.agent,
          correctionRounds: nextRound,
          maxCorrectionRounds,
        }),
      };
    } catch (err) {
      binding.status = 'error';
      workerCorrectionRounds.set(binding.workerSessionKey, currentRounds);
      persistWorkersToDisk();
      return {
        ok: false,
        message: JSON.stringify({
          status: 'error',
          workerSessionKey: binding.workerSessionKey,
          target: target.alias,
          error: err instanceof Error ? err.message : String(err),
        }),
      };
    } finally {
      decPendingLaunch(parentSessionKey);
      if (!disposed) {
        wakeKswarmHoldIfReady(parentSessionKey);
      }
    }
  }

  function resolveBoardContextForCaller(callerSessionKey: string): {
    parentSessionKey: string;
    author: string;
  } | null {
    const kmeta = kswarmWorkerMeta.get(callerSessionKey);
    if (kmeta) {
      return { parentSessionKey: kmeta.parentSessionKey, author: kmeta.member };
    }
    if (isDelegatedWorker(callerSessionKey)) {
      const inflight = inflightDispatches.get(callerSessionKey);
      if (inflight) {
        return { parentSessionKey: inflight.parentSessionKey, author: inflight.target.alias };
      }
      const binding = findWorkerBinding('', callerSessionKey);
      if (binding) {
        return { parentSessionKey: binding.parentSessionKey, author: binding.targetAlias };
      }
      const retired = findRetiredWorkerMeta('', callerSessionKey);
      if (retired) {
        return { parentSessionKey: retired.parentSessionKey, author: callerSessionKey };
      }
      return null;
    }
    return { parentSessionKey: callerSessionKey, author: 'coordinator' };
  }

  async function steerWorkerFromUi(body: unknown): Promise<DispatchSteerWorkerResponse> {
    const raw = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<
      string,
      unknown
    >;
    const parentSessionKey =
      typeof raw.parentSessionKey === 'string' && raw.parentSessionKey.trim()
        ? raw.parentSessionKey.trim()
        : '';
    const workerSessionKey =
      typeof raw.workerSessionKey === 'string' && raw.workerSessionKey.trim()
        ? raw.workerSessionKey.trim()
        : '';
    const instruction =
      typeof raw.instruction === 'string' && raw.instruction.trim() ? raw.instruction.trim() : '';
    const stopFirst = raw.stopFirst !== false;

    if (!parentSessionKey || !workerSessionKey || !instruction) {
      throw new AgentDispatchHttpError(
        400,
        'parentSessionKey, workerSessionKey, and instruction are required',
      );
    }

    const res = await executeSteerWorker(
      { workerSessionKey, instruction, stopFirst },
      parentSessionKey,
      { bypassCorrectionLimit: true },
    );
    if (!res.ok) {
      let errMsg = res.message;
      try {
        const parsed = JSON.parse(res.message) as { error?: string; message?: string };
        errMsg = parsed.error || parsed.message || res.message;
      } catch {
        // keep raw message
      }
      return { ok: false, workerSessionKey, error: errMsg };
    }
    return { ok: true, workerSessionKey };
  }

  async function interactWorker(body: unknown): Promise<DispatchInteractWorkerResponse> {
    const raw = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<
      string,
      unknown
    >;
    const parentSessionKey =
      typeof raw.parentSessionKey === 'string' && raw.parentSessionKey.trim()
        ? raw.parentSessionKey.trim()
        : '';
    const workerSessionKey =
      typeof raw.workerSessionKey === 'string' && raw.workerSessionKey.trim()
        ? raw.workerSessionKey.trim()
        : '';
    const decisionRaw = typeof raw.decision === 'string' ? raw.decision.trim() : '';
    const decision =
      decisionRaw === 'approve' || decisionRaw === 'approve_turn' || decisionRaw === 'reject'
        ? decisionRaw
        : null;
    const note = typeof raw.note === 'string' && raw.note.trim() ? raw.note.trim() : undefined;
    let interactionId =
      typeof raw.interactionId === 'string' && raw.interactionId.trim()
        ? raw.interactionId.trim()
        : undefined;

    if (!parentSessionKey || !workerSessionKey || !decision) {
      throw new AgentDispatchHttpError(
        400,
        'parentSessionKey, workerSessionKey, and decision (approve|approve_turn|reject) are required',
      );
    }

    const binding = resolveWorkerBindingForParent(parentSessionKey, workerSessionKey);
    if (!binding) {
      return { ok: false, error: 'Worker session not found for this parent chat.' };
    }

    if (!interactionId) {
      const snap = host?.snapshotFor?.(workerSessionKey)?.snapshot;
      const firstInter = Array.isArray(snap?.interactions) ? snap.interactions[0] : null;
      interactionId =
        (typeof firstInter?.id === 'string' && firstInter.id.trim()) ||
        (typeof firstInter?.promptId === 'string' && firstInter.promptId.trim()) ||
        undefined;
    }

    try {
      if (typeof host?.respondInteraction === 'function') {
        await host.respondInteraction({
          sessionKey: workerSessionKey,
          ...(interactionId ? { interactionId } : {}),
          decision,
          ...(note ? { note } : {}),
        });
        emitSseEvent('progress', parentSessionKey);
        return { ok: true };
      }
      if (typeof host?.interact === 'function') {
        if (!interactionId) {
          return { ok: false, error: 'No pending interaction promptId found for this worker.' };
        }
        const action =
          decision === 'approve'
            ? 'allow'
            : decision === 'approve_turn'
              ? 'allow_session'
              : 'cancel';
        await host.interact(interactionId, action);
        emitSseEvent('progress', parentSessionKey);
        return { ok: true };
      }
      return { ok: false, error: 'Host does not support remote worker interaction.' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async function getWorkerDiff(
    workerSessionKeyRaw: string,
    parentSessionKeyRaw?: string,
  ): Promise<DispatchDiffResponse> {
    const workerSessionKey = workerSessionKeyRaw.trim();
    if (!workerSessionKey) {
      throw new AgentDispatchHttpError(400, 'workerSessionKey query parameter is required');
    }
    const inflight = inflightDispatches.get(workerSessionKey);
    const binding = findWorkerBinding('', workerSessionKey);
    const parentKey =
      (parentSessionKeyRaw && parentSessionKeyRaw.trim()) ||
      inflight?.parentSessionKey ||
      binding?.parentSessionKey ||
      '';
    const workdir =
      inflight?.workdir ||
      workerWorkdirs.get(workerSessionKey) ||
      (parentKey ? await resolveWorkdirForParent(parentKey) : host?.workdir || process.cwd());

    const gitDiff = collectWorkerGitDiff(workdir, undefined, undefined, workerSessionKey);
    if (gitDiff.files.length > 0) {
      return { ok: true, ...gitDiff };
    }

    // Fallback to tool-inferred changed files when workspace is not a git repo or has no git diff.
    const snap =
      host?.snapshotFor?.(workerSessionKey)?.snapshot ??
      host?.lastSettledByKey?.get(workerSessionKey) ??
      null;
    const inferred = extractChangedFilesFromToolCalls(snap?.toolCalls, snap?.subAgents);
    if (inferred.length > 0) {
      const files = inferred.map((f) => ({
        path: f.path,
        status: 'modified',
        additions: f.added ?? 0,
        deletions: f.removed ?? 0,
        patch: '',
      }));
      return {
        ok: true,
        workerSessionKey,
        files,
        totalAdditions: files.reduce((acc, f) => acc + f.additions, 0),
        totalDeletions: files.reduce((acc, f) => acc + f.deletions, 0),
        source: 'inferred',
        truncated: false,
      };
    }

    return { ok: true, ...gitDiff };
  }

  function getMissionBoard(parentSessionKeyRaw: string): DispatchMissionBoardResponse {
    const parentSessionKey = parentSessionKeyRaw.trim();
    if (!parentSessionKey) {
      throw new AgentDispatchHttpError(400, 'parentSessionKey query parameter is required');
    }
    return {
      ok: true,
      parentSessionKey,
      tasks: taskGraph.getTasks(parentSessionKey),
      notes: blackboard.readNotes(parentSessionKey),
    };
  }

  function subscribeEvents(
    parentSessionKey: string | null,
    send: (event: string, data: unknown) => void,
    close: () => void,
  ): () => void {
    const sub: SseSubscriber = { parentSessionKey, send, close };
    sseSubscribers.add(sub);
    return () => {
      sseSubscribers.delete(sub);
    };
  }

  async function callTool(
    toolName: string,
    args: unknown,
    sessionKey: string | null | undefined,
    signal?: AbortSignal | null,
  ): Promise<{ ok: boolean; message: string }> {
    const cleanKey = typeof sessionKey === 'string' ? sessionKey.trim() : '';
    if (!cleanKey) {
      return { ok: false, message: 'Missing caller session identity.' };
    }
    const isWorkerCaller = isDelegatedWorker(cleanKey);
    const isBoardTool =
      toolName === POST_BOARD_NOTE_TOOL_NAME || toolName === READ_BOARD_NOTES_TOOL_NAME;
    // Allow delegated workers (including ephemeral `/kswarm` workers held in `oneShotSessions`)
    // to access ONLY blackboard tools; still block unrelated internal background sessions.
    if (!isWorkerCaller && isInternalBackgroundSession(splitSessionKey(cleanKey)?.agent || '', cleanKey)) {
      return {
        ok: false,
        message: 'Internal background sessions cannot use agent dispatch tools.',
      };
    }

    const argObj =
      args && typeof args === 'object' && !Array.isArray(args)
        ? (args as Record<string, unknown>)
        : {};

    // Blackboard tools are available to BOTH brain and delegated workers (no recursion risk).
    if (toolName === POST_BOARD_NOTE_TOOL_NAME) {
      const text = typeof argObj.text === 'string' ? argObj.text.trim() : '';
      if (!text) {
        return { ok: false, message: 'post_board_note requires a non-empty `text` string.' };
      }
      const boardCtx = resolveBoardContextForCaller(cleanKey);
      if (!boardCtx) {
        return { ok: false, message: 'Unable to resolve mission board for this session.' };
      }
      const kindRaw = typeof argObj.kind === 'string' ? argObj.kind.trim() : 'note';
      const kind: DispatchBoardNoteKind = VALID_BOARD_NOTE_KINDS.has(kindRaw)
        ? (kindRaw as DispatchBoardNoteKind)
        : 'note';
      const files = Array.isArray(argObj.files)
        ? argObj.files
            .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
            .map((f) => f.trim())
        : undefined;
      const note = blackboard.postNote({
        parentSessionKey: boardCtx.parentSessionKey,
        author: boardCtx.author,
        kind,
        text,
        files,
      });
      const activeSwarmId =
        activeSwarmIdByParent.get(boardCtx.parentSessionKey) ??
        kswarmStore.getLatestSwarmId(boardCtx.parentSessionKey);
      if (activeSwarmId) {
        kswarmStore.appendBoardPost({
          parentSessionKey: boardCtx.parentSessionKey,
          swarmId: activeSwarmId,
          agent: boardCtx.author,
          text,
          timeMs: note.createdAt,
        });
      }
      emitSseEvent('board', boardCtx.parentSessionKey);
      return {
        ok: true,
        message: JSON.stringify({ status: 'posted', note }),
      };
    }

    if (toolName === READ_BOARD_NOTES_TOOL_NAME) {
      const boardCtx = resolveBoardContextForCaller(cleanKey);
      if (!boardCtx) {
        return { ok: false, message: 'Unable to resolve mission board for this session.' };
      }
      const sinceSeq =
        typeof argObj.sinceSeq === 'number' && Number.isFinite(argObj.sinceSeq)
          ? argObj.sinceSeq
          : undefined;
      const notes = blackboard.readNotes(boardCtx.parentSessionKey, sinceSeq);
      return {
        ok: true,
        message: JSON.stringify({ status: 'ok', notes }),
      };
    }

    if (isWorkerCaller && !isBoardTool) {
      return {
        ok: false,
        message:
          'Delegated worker sessions cannot dispatch further sub-agents (recursion is strictly disabled).',
      };
    }

    if (toolName === INSPECT_WORKER_TOOL_NAME) {
      const progress = getLiveProgress(cleanKey);
      const reqKey =
        typeof argObj.workerSessionKey === 'string' && argObj.workerSessionKey.trim()
          ? argObj.workerSessionKey.trim()
          : null;
      const reqTarget =
        typeof argObj.target === 'string' && argObj.target.trim() ? argObj.target.trim().toLowerCase() : null;
      const filtered = progress.workers.filter((w) => {
        if (reqKey && w.workerSessionKey !== reqKey) return false;
        if (
          reqTarget &&
          w.targetId.toLowerCase() !== reqTarget &&
          w.targetAlias.toLowerCase() !== reqTarget &&
          w.workerAgent.toLowerCase() !== reqTarget
        ) {
          return false;
        }
        return true;
      });
      return {
        ok: true,
        message: JSON.stringify({
          status: 'ok',
          runningCount: filtered.filter((w) => w.status === 'running').length,
          workers: filtered,
        }),
      };
    }

    if (toolName === STEER_WORKER_TOOL_NAME) {
      return executeSteerWorker(argObj, cleanKey);
    }

    if (toolName === STOP_WORKER_TOOL_NAME) {
      const reqKey =
        typeof argObj.workerSessionKey === 'string' && argObj.workerSessionKey.trim()
          ? argObj.workerSessionKey.trim()
          : undefined;
      const reqTarget =
        typeof argObj.target === 'string' && argObj.target.trim() ? argObj.target.trim() : undefined;
      const res = await stopWorker({
        parentSessionKey: cleanKey,
        ...(reqKey ? { workerSessionKey: reqKey } : {}),
        ...(reqTarget ? { targetId: reqTarget } : {}),
      });
      return {
        ok: true,
        message: JSON.stringify({
          status: 'stopped',
          stopped: res.stopped,
          runningCount: res.workers.filter((w) => w.status === 'running').length,
        }),
      };
    }

    if (toolName === RESET_WORKER_TOOL_NAME) {
      const target = typeof argObj.target === 'string' && argObj.target.trim() ? argObj.target.trim() : undefined;
      const res = await resetWorker({ parentSessionKey: cleanKey, ...(target ? { targetId: target } : {}) });
      return {
        ok: true,
        message: JSON.stringify({
          status: 'reset',
          removed: res.removed,
          remainingWorkers: listWorkers(cleanKey).length,
        }),
      };
    }

    if (toolName === DISPATCH_TOOL_NAME) {
      return executeDispatchAgent(argObj, cleanKey, signal);
    }

    return { ok: false, message: `Unknown dispatch tool: ${toolName}` };
  }

  // Load persisted worker bindings & pending/dead-letter report queue so state survives restarts.
  loadWorkersFromDisk();
  const reconciledKswarmWorkers = kswarmStore.reconcileInterruptedRuns();
  if (reconciledKswarmWorkers > 0) {
    log(`reconciled ${reconciledKswarmWorkers} interrupted KSwarm worker(s) from prior server process`);
  }
  for (const pKey of kswarmStore.listParentSessionKeys()) {
    if (!isDelegatedWorker(pKey)) {
      swarmSessions.add(pKey);
      const latestId = kswarmStore.getLatestSwarmId(pKey);
      if (latestId) activeSwarmIdByParent.set(pKey, latestId);
    }
  }
  reportQueue.load();
  for (const pendingParentKey of reportQueue.getPendingParents()) {
    activeMissionParents.add(pendingParentKey);
    scheduleParentDelivery(pendingParentKey, PARENT_DELIVERY_SETTLE_DELAY_MS);
  }
  for (const dl of reportQueue.getDeadLetters()) {
    if (dl.parentSessionKey) {
      activeMissionParents.add(dl.parentSessionKey);
    }
  }

  // Single persistent turn-settlement listener for async worker completion + coalesced parent wakeups.
  const maybeUnsub = host?.onTurnSettled?.((key, tid, failure) => {
    if (disposed) return;

    const inflight = inflightDispatches.get(key);
    if (inflight && (!tid || tid === inflight.taskId)) {
      void handleWorkerSettled(inflight, failure);
      return;
    }

    parentSettleSeq.set(key, (parentSettleSeq.get(key) ?? 0) + 1);
    const awaiting = awaitingBrainAfterReport.get(key);
    if (awaiting && (!tid || !awaiting.taskId || tid === awaiting.taskId || !isParentBusy(key))) {
      awaitingBrainAfterReport.delete(key);
    }

    if (reportQueue.getPending(key).length > 0) {
      if (isUserStoppedSettlement(key, tid, failure)) {
        for (const item of reportQueue.getPending(key)) {
          reportQueue.ack(key, item.id);
        }
        clearParentDeliveryTimer(key);
        parentRetryCounts.delete(key);
        pendingChecksByParent.delete(key);
        lastParentBusyByKey.set(key, isParentBusy(key));
        syncMissionActive(key);
        emitSseEvent('progress', key);
        log(`dropped buffered dispatch report(s) for user-stopped parent ${key}`);
        return;
      }
      parentRetryCounts.delete(key);
      lastParentBusyByKey.set(key, isParentBusy(key));
      syncParentBackgroundJobs(key);
      scheduleParentDelivery(key, PARENT_DELIVERY_SETTLE_DELAY_MS);
      return;
    }

    if (pendingChecksByParent.has(key)) {
      if (isUserStoppedSettlement(key, tid, failure)) {
        pendingChecksByParent.delete(key);
      } else {
        drainPendingChecks(key);
      }
    }

    const wasActive = activeMissionParents.has(key);
    lastParentBusyByKey.set(key, isParentBusy(key));
    const nowActive = syncMissionActive(key);
    if (
      wasActive ||
      nowActive ||
      lastBgJobsSigByParent.has(key) ||
      (hasSseSubscriberFor(key) &&
        (recentWorkersByParent.has(key) || taskGraph.getTasks(key).length > 0))
    ) {
      emitSseEvent('progress', key);
    }
  });
  unsubTurnSettled = typeof maybeUnsub === 'function' ? maybeUnsub : null;

  const maybeUnsubSession = host?.onSession?.((key) => {
    if (disposed || !key) return;
    if (inflightDispatches.has(key)) return;
    const hasDispatchContext =
      activeMissionParents.has(key) ||
      recentWorkersByParent.has(key) ||
      reportQueue.getPending(key).length > 0 ||
      reportQueue.getDeadLetters(key).length > 0 ||
      lastBgJobsSigByParent.has(key);
    if (!hasDispatchContext) return;
    syncParentBackgroundJobs(key);
    const busy = isParentBusyOrWaking(key);
    const prevBusy = lastParentBusyByKey.get(key);
    if (prevBusy === busy) return;
    lastParentBusyByKey.set(key, busy);
    if (!busy && !awaitingBrainAfterReport.has(key)) {
      syncMissionActive(key);
    }
    emitSseEvent('progress', key);
  });
  unsubSession = typeof maybeUnsubSession === 'function' ? maybeUnsubSession : null;

  const runtimeBridge: AgentDispatchRuntimeBridge = {
    isDelegatedWorker,
    getPermissionTier: getPermissionTierForWorker,
    getDriverPolicy: getDriverPolicyForWorker,
    getVibeMode: getVibeModeForWorker,
    getPolicyPrompt,
    getMcpSignature,
    getTools,
    handlesTool,
    isLongTool,
    callTool,
    onSessionDeleted,
    getBackgroundJobsForParent,
    onParentStopped,
    getHostCommands,
    expandSwarmPrompt,
    activateSwarmSession,
    isKswarmSession,
    hasKswarmHold,
    wrapKswarmDriver,
    readKswarmBoard,
    getKswarmSubAgents,
    decorateHistoryTurns,
  };

  if (options.registerGlobalBridge !== false) {
    globalThis.__kitsuneAgentDispatch = runtimeBridge;
  }

  function dispose(): void {
    disposed = true;
    for (const hold of activeKswarmHolds.values()) {
      if (hold.resolveHold) {
        const wake = hold.resolveHold;
        hold.resolveHold = null;
        wake({ kind: 'aborted' });
      }
    }
    activeKswarmHolds.clear();
    catalogCache.clear();
    catalogInflight.clear();
    sessionPolicySig.clear();
    swarmSessions.clear();
    activeSwarmIdByParent.clear();
    kswarmWorkerMeta.clear();
    ephemeralWorkerKeys.clear();
    cleaningEphemeralWorkers.clear();
    pendingTurn1SwarmGoal = null;
    if (unsubTurnSettled) {
      try {
        unsubTurnSettled();
      } catch {
        // ignore
      }
      unsubTurnSettled = null;
    }
    if (unsubSession) {
      try {
        unsubSession();
      } catch {
        // ignore
      }
      unsubSession = null;
    }
    for (const timer of parentDeliveryTimers.values()) {
      clearTimeout(timer);
    }
    parentDeliveryTimers.clear();
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
    for (const sub of [...sseSubscribers]) {
      try {
        sub.close();
      } catch {
        // ignore
      }
    }
    sseSubscribers.clear();
    // Clean stale running/stopping bindings on dispose and flush persistent report queue.
    let cleanedRunning = false;
    for (const b of workerByKey.values()) {
      if (b.status === 'running' || b.status === 'stopping') {
        b.status = 'idle';
        cleanedRunning = true;
      }
    }
    if (cleanedRunning) {
      persistWorkersToDisk();
    }
    reportQueue.flush();
    workerCorrectionRounds.clear();
    parentRetryCounts.clear();
    pendingLaunchCountByParent.clear();
    settlingWorkerCountByParent.clear();
    activeMissionParents.clear();
    awaitingBrainAfterReport.clear();
    lastParentBusyByKey.clear();
    lastBgJobsSigByParent.clear();
    stoppingParents.clear();
    parentStopEpoch.clear();
    parentSettleSeq.clear();
    pendingChecksByParent.clear();
    pendingDagPayloads.clear();
    deliveringParents.clear();
    for (const entry of inflightDispatches.values()) {
      entry.cancelled = true;
      entry.settled = true;
    }
    inflightDispatches.clear();
    if (options.registerGlobalBridge !== false && globalThis.__kitsuneAgentDispatch === runtimeBridge) {
      delete globalThis.__kitsuneAgentDispatch;
    }
  }

  return {
    configFile,
    workersFile,
    runtimeBridge,
    sseHeartbeatIntervalMs,
    loadConfig,
    getState,
    saveConfig,
    getModelsCatalog,
    listWorkers,
    getLiveProgress,
    stopWorker,
    resetWorker,
    steerWorkerFromUi,
    interactWorker,
    getWorkerDiff,
    getMissionBoard,
    subscribeEvents,
    runWatchdogTick,
    onSessionDeleted,
    getBackgroundJobsForParent,
    onParentStopped,
    getHostCommands,
    expandSwarmPrompt,
    activateSwarmSession,
    isKswarmSession,
    hasKswarmHold,
    wrapKswarmDriver,
    readKswarmBoard,
    getKswarmSubAgents,
    decorateHistoryTurns,
    isDelegatedWorker,
    getPermissionTier: getPermissionTierForWorker,
    getDriverPolicy: getDriverPolicyForWorker,
    getVibeMode: getVibeModeForWorker,
    getPolicyPrompt,
    getMcpSignature,
    getTools,
    handlesTool,
    isLongTool,
    callTool,
    dispose,
  };
}

export type AgentDispatchService = ReturnType<typeof createAgentDispatchService>;

// ============================================================================
// HTTP Route Mounting (5 Plain-JSON Routes under /api/agent-dispatch/*)
// ============================================================================

async function readJsonBody<T = Record<string, unknown>>(c: AgentDispatchRouteContext): Promise<T> {
  const raw = await c.req.text();
  if (!raw || !raw.trim()) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new AgentDispatchHttpError(400, 'Request body must be valid JSON');
  }
}

export function mountAgentDispatch(ctx: AgentDispatchMountContext): {
  service: AgentDispatchService;
  dispose: () => void;
} {
  const service = createAgentDispatchService(ctx);
  const { app } = ctx;

  const wrap =
    (handler: (c: AgentDispatchRouteContext) => Promise<unknown> | unknown) =>
    async (c: AgentDispatchRouteContext) => {
      try {
        const payload = await handler(c);
        return c.json(payload, 200);
      } catch (err) {
        if (err instanceof AgentDispatchHttpError) {
          return c.json({ ok: false, error: err.message }, err.status);
        }
        const msg = err instanceof Error ? err.message : String(err);
        ctx.log?.(`[agent-dispatch] route error: ${msg}`);
        return c.json({ ok: false, error: msg }, 500);
      }
    };

  // 1. GET /api/agent-dispatch/state
  app.get('/api/agent-dispatch/state', wrap(() => service.getState()));

  // 2. POST /api/agent-dispatch/config
  app.post(
    '/api/agent-dispatch/config',
    wrap(async (c) => service.saveConfig(await readJsonBody(c))),
  );

  // 3. GET /api/agent-dispatch/models?agent=<id>&refresh=<0|1>
  app.get(
    '/api/agent-dispatch/models',
    wrap((c) => {
      const agent = c.req.query('agent') ?? '';
      const refreshRaw = c.req.query('refresh') ?? '';
      const refresh = refreshRaw === '1' || refreshRaw.toLowerCase() === 'true';
      return service.getModelsCatalog(agent, refresh);
    }),
  );

  // 4. GET /api/agent-dispatch/workers?parentSessionKey=<optional>
  app.get(
    '/api/agent-dispatch/workers',
    wrap((c): DispatchWorkersResponse => ({
      ok: true,
      workers: service.listWorkers(c.req.query('parentSessionKey')),
    })),
  );

  // 5. POST /api/agent-dispatch/reset-worker
  app.post(
    '/api/agent-dispatch/reset-worker',
    wrap(async (c) => service.resetWorker(await readJsonBody(c))),
  );

  // 6. GET /api/agent-dispatch/progress?parentSessionKey=<optional>
  app.get(
    '/api/agent-dispatch/progress',
    wrap((c): DispatchProgressResponse => service.getLiveProgress(c.req.query('parentSessionKey'))),
  );

  // 7. POST /api/agent-dispatch/stop-worker
  app.post(
    '/api/agent-dispatch/stop-worker',
    wrap(async (c): Promise<DispatchStopWorkerResponse> => service.stopWorker(await readJsonBody(c))),
  );

  // 8. GET /api/agent-dispatch/events?parentSessionKey=<optional> (SSE live stream)
  app.get('/api/agent-dispatch/events', (c) => {
    const parentSessionKeyRaw = c.req.query('parentSessionKey');
    const parentSessionKey =
      typeof parentSessionKeyRaw === 'string' && parentSessionKeyRaw.trim()
        ? parentSessionKeyRaw.trim()
        : null;
    const encoder = new TextEncoder();
    let cleanup: (() => void) | null = null;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        const push = (event: string, data: unknown) => {
          if (closed) return;
          try {
            const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
            controller.enqueue(encoder.encode(payload));
          } catch {
            doCleanup();
          }
        };
        const doClose = () => {
          if (closed) return;
          closed = true;
          if (heartbeat) {
            clearInterval(heartbeat);
            heartbeat = null;
          }
          if (unsub) {
            unsub();
            unsub = null;
          }
          try {
            controller.close();
          } catch {
            // ignore already closed
          }
        };
        const doCleanup = () => {
          doClose();
        };

        let unsub: (() => void) | null = service.subscribeEvents(parentSessionKey, push, doClose);
        let heartbeat: ReturnType<typeof setInterval> | null = setInterval(() => {
          push('heartbeat', { ts: Date.now() });
        }, service.sseHeartbeatIntervalMs);
        heartbeat.unref?.();
        cleanup = doCleanup;

        // Send initial state immediately on connect.
        push('progress', service.getLiveProgress(parentSessionKey ?? undefined));
        if (parentSessionKey) {
          push('board', service.getMissionBoard(parentSessionKey));
        }
      },
      cancel() {
        cleanup?.();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  });

  // 9. POST /api/agent-dispatch/steer-worker
  app.post(
    '/api/agent-dispatch/steer-worker',
    wrap(async (c): Promise<DispatchSteerWorkerResponse> =>
      service.steerWorkerFromUi(await readJsonBody(c)),
    ),
  );

  // 10. POST /api/agent-dispatch/interact-worker
  app.post(
    '/api/agent-dispatch/interact-worker',
    wrap(async (c): Promise<DispatchInteractWorkerResponse> =>
      service.interactWorker(await readJsonBody(c)),
    ),
  );

  // 11. GET /api/agent-dispatch/diff?workerSessionKey=<key>&parentSessionKey=<optional>
  app.get(
    '/api/agent-dispatch/diff',
    wrap((c): Promise<DispatchDiffResponse> =>
      service.getWorkerDiff(c.req.query('workerSessionKey') ?? '', c.req.query('parentSessionKey')),
    ),
  );

  // 12. GET /api/agent-dispatch/board?parentSessionKey=<key>
  app.get(
    '/api/agent-dispatch/board',
    wrap((c): DispatchMissionBoardResponse =>
      service.getMissionBoard(c.req.query('parentSessionKey') ?? ''),
    ),
  );

  return {
    service,
    dispose: () => service.dispose(),
  };
}
