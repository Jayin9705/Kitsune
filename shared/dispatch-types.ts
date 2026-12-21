/**
 * Shared contract types & defaults for Kitsune Agent Dispatch (智能体协同调度).
 *
 * Used by:
 * - Backend (`server/agent-dispatch.ts`, `server/worklog.ts`)
 * - Renderer extras UI (`src/extras/agentDispatchStore.ts`, `AgentDispatchStage.tsx`, `AgentDispatchPicker.tsx`)
 * - Tests (`tests/v125-agent-dispatch*.test.ts`)
 */

export type PermissionTier = 'read-only' | 'ask' | 'workspace-edit' | 'full-access';

export const PERMISSION_TIER_RANK: Record<PermissionTier, number> = {
  'read-only': 0,
  ask: 1,
  'workspace-edit': 2,
  'full-access': 3,
};

export const PERMISSION_TIERS: readonly PermissionTier[] = [
  'read-only',
  'ask',
  'workspace-edit',
  'full-access',
] as const;

export type DispatchTriggerMode = 'active' | 'on-demand';

export type DispatchRoleTemplate = 'general' | 'coder' | 'reviewer' | 'tester';

export const DISPATCH_ROLE_TEMPLATES: readonly DispatchRoleTemplate[] = [
  'general',
  'coder',
  'reviewer',
  'tester',
] as const;

export type DispatchWorkerStatus = 'idle' | 'running' | 'stopping' | 'error';

export type DispatchSupervisionMode = 'off' | 'watchdog' | 'milestone';

export const DISPATCH_SUPERVISION_MODES: readonly DispatchSupervisionMode[] = [
  'off',
  'watchdog',
  'milestone',
] as const;

export type DispatchWatchdogAlert = 'stalled' | 'blocked_interaction' | 'error_loop' | 'milestone';

export const DEFAULT_SUPERVISION_MODE: DispatchSupervisionMode = 'watchdog';
export const DEFAULT_SUPERVISION_CHECK_INTERVAL_SEC = 90;
export const MIN_SUPERVISION_CHECK_INTERVAL_SEC = 30;
export const MAX_SUPERVISION_CHECK_INTERVAL_SEC = 600;
export const DEFAULT_MAX_CORRECTION_ROUNDS = 2;
export const MAX_CORRECTION_ROUNDS_LIMIT = 5;
export const DEFAULT_MAX_CONCURRENCY = 4;
export const MIN_MAX_CONCURRENCY = 1;
export const MAX_MAX_CONCURRENCY = 12;

export interface DispatchTargetConfig {
  id: string;
  alias: string;
  agent: string;
  model: string | null;
  effort: string | null;
  roleNote: string;
  enabled: boolean;
  /** Optional upper-bound permission ceiling (effective tier = min(brainTier, permissionCap)). */
  permissionCap?: PermissionTier | null;
  /** Optional preset role template guiding worker behavior. */
  roleTemplate?: DispatchRoleTemplate;
  /** Optional shell command to verify worker output before reporting completion. */
  verifyCommand?: string;
  /** Optional flag to isolate worker edits in a dedicated git worktree. */
  isolateWorktree?: boolean;
}

export interface CliDispatchConfig {
  enabled: boolean;
  triggerMode: DispatchTriggerMode;
  reuseSession: boolean;
  targets: DispatchTargetConfig[];
  /** Optional custom dispatch instructions appended to the active policy prompt (trimmed, max 2000 chars). */
  customPrompt: string;
  /** Optional upper-bound permission ceiling for all workers spawned by this brain CLI. */
  permissionCap?: PermissionTier | null;
  /** Supervision mode for running workers: 'off' | 'watchdog' | 'milestone' (default: 'watchdog'). */
  supervisionMode?: DispatchSupervisionMode;
  /** Interval in seconds between milestone check-ins when supervisionMode === 'milestone' (default: 90, range: 30-600). */
  checkIntervalSec?: number;
  /** Maximum brain-initiated steer/correction rounds per worker before escalating to user (default: 2, range: 0-5). */
  maxCorrectionRounds?: number;
  /** Maximum number of concurrently running workers per parent session (default: 4, range: 1-12). */
  maxConcurrency?: number;
  /** Optional default shell verification command applied to workers without a target-specific verifyCommand. */
  verifyCommand?: string;
}

export interface AgentDispatchConfigFile {
  version: 1;
  byAgent: Record<string, CliDispatchConfig>;
}

export interface DispatchAgentOption {
  id: string;
  label: string;
  installed: boolean;
  signedIn: boolean;
  runnable: boolean;
  currentPermissionTier: PermissionTier;
}

export interface DispatchModelOption {
  id: string;
  label: string;
  provider?: string;
}

export interface DispatchEffortOption {
  id: string;
  label: string;
  default?: boolean;
  unavailable?: boolean;
}

export interface DispatchCatalogResponse {
  ok: true;
  agent: string;
  models: DispatchModelOption[];
  defaultModel: string | null;
  effortByModel: Record<string, DispatchEffortOption[]>;
  defaultEffort: string | null;
}

export interface DispatchWorkerBinding {
  parentSessionKey: string;
  parentAgent: string;
  slotKey: string;
  targetId: string;
  targetAlias: string;
  workerSessionKey: string;
  workerAgent: string;
  workerModel: string | null;
  inheritedTier: PermissionTier;
  turns: number;
  createdAt: number;
  lastUsedAt: number;
  status: DispatchWorkerStatus;
}

export interface DispatchStateResponse {
  ok: true;
  config: AgentDispatchConfigFile;
  agents: DispatchAgentOption[];
  uninstalledReferenced: string[];
  workers: DispatchWorkerBinding[];
  enabledCount: number;
}

export type DispatchConfigSaveRequest =
  | { agent: string; config: CliDispatchConfig }
  | { byAgent: Record<string, CliDispatchConfig> };

export interface DispatchWorkersResponse {
  ok: true;
  workers: DispatchWorkerBinding[];
}

export interface DispatchResetWorkerRequest {
  workerSessionKey?: string;
  parentSessionKey?: string;
  targetId?: string;
}

export interface DispatchResetWorkerResponse {
  ok: true;
  removed: number;
  workers: DispatchWorkerBinding[];
}

export interface DispatchLiveToolSummary {
  name: string;
  status: string;
  summary?: string;
}

export interface DispatchPendingInteractionOption {
  id: string;
  label: string;
  kind?: string;
}

export interface DispatchPendingInteraction {
  id?: string;
  kind: string;
  title: string;
  detail?: string;
  options?: DispatchPendingInteractionOption[];
}

export type DispatchVerifyStatus = 'pending' | 'passed' | 'failed' | 'skipped';

export interface DispatchVerifyResult {
  status: DispatchVerifyStatus;
  command?: string;
  exitCode?: number;
  durationMs?: number;
  outputTail?: string;
}

export interface DispatchDeadLetterSummary {
  id: string;
  workerSessionKey: string;
  targetAlias: string;
  error: string;
  failedAt: number;
}

export interface DispatchWorkerLiveProgress {
  workerSessionKey: string;
  parentSessionKey: string;
  targetId: string;
  targetAlias: string;
  workerAgent: string;
  workerModel: string | null;
  inheritedTier: PermissionTier;
  status: DispatchWorkerStatus;
  phase: string;
  turns: number;
  correctionRounds: number;
  startedAt: number;
  elapsedMs: number;
  lastActivityAt: number;
  activeTool: DispatchLiveToolSummary | null;
  recentTools: DispatchLiveToolSummary[];
  toolCallCount: number;
  changedFilesCount: number;
  changedFiles: Array<{ path: string; added?: number; removed?: number; binary?: boolean }>;
  textPreview: string;
  pendingInteraction: string | null;
  alert: DispatchWatchdogAlert | null;
  alertDetail: string | null;
  error: string | null;
  /** Tail of recent worker output lines for live inspection. */
  recentOutputLines?: string[];
  /** Structured details for an active pending approval / interaction request. */
  pendingInteractionDetail?: DispatchPendingInteraction | null;
  /** Verification gate outcome for this worker run. */
  verifyResult?: DispatchVerifyResult | null;
  /** Files explicitly claimed by this worker. */
  claimedFiles?: string[];
  /** Optional task graph node ID associated with this worker. */
  taskId?: string;
  /** Optional upstream task IDs this worker depends on. */
  dependsOn?: string[];
  /** Timestamp of the worker's last settled run (used for recentWorkers). */
  lastCompletedAt?: number;
  /** Settlement status of the worker's last run. */
  lastStatus?: 'completed' | 'error' | 'stopped';
  /** Short summary of the worker's last completed run. */
  lastSummary?: string;
}

export interface DispatchProgressResponse {
  ok: true;
  parentSessionKey: string | null;
  runningCount: number;
  workers: DispatchWorkerLiveProgress[];
  updatedAt: number;
  /** Recently completed/stopped/errored workers for post-run inspection. */
  recentWorkers?: DispatchWorkerLiveProgress[];
  /** Failed worker reports moved to the dead-letter queue after max retries. */
  deadLetters?: DispatchDeadLetterSummary[];
  /** Count of workers currently blocked awaiting user approval/interaction. */
  pendingApprovalCount?: number;
  /** True while the parent Brain session is actively running or awaiting a follow-up turn. */
  parentBusy?: boolean;
  /** Count of queued/blocked DAG tasks waiting to launch for this parent session. */
  pendingDagCount?: number;
  /** Count of undelivered, settling, or in-flight worker reports pending Brain wakeup. */
  pendingReportCount?: number;
  /** Server-authoritative flag: true while a dispatch mission is still active; false once Brain settles idle. */
  missionActive?: boolean;
  /** True when parentSessionKey is a `/kswarm` session (active or settled run). */
  isSwarm?: boolean;
  /** Latest `/kswarm` run ID for parentSessionKey when `isSwarm` is true. */
  swarmId?: string | null;
}

export interface KswarmBoardPost {
  seq: number;
  agent: string;
  text: string;
  time: string | null;
  brief?: true;
  at?: number;
}

export interface KswarmBoardMember {
  name: string;
  killed: boolean;
  helper: boolean;
}

export interface KswarmBoardPlanThread {
  id: string;
  title: string;
  goal: string | null;
  tasks: string[];
}

export interface KswarmBoardPlan {
  goal: { title: string; line: string | null } | null;
  tasks: Record<string, string>;
  threads: KswarmBoardPlanThread[];
}

export interface KswarmBoardPayload {
  title: string | null;
  posts: KswarmBoardPost[];
  members: KswarmBoardMember[];
  plan: KswarmBoardPlan | null;
  truncated: boolean;
  /** Optional live sub-agent snapshots included by `/kswarm` so the inline card updates every poll. */
  subAgents?: KswarmSubAgent[];
}

export interface KswarmSubAgentTool {
  id: string;
  name: string;
  status: string;
  summary?: string;
}

export interface KswarmSubAgent {
  id: string;
  kind: 'kswarm';
  description: string;
  model: string | null;
  status: 'running' | 'done' | 'failed';
  durationMs?: number;
  startedAt?: number;
  totalTokens?: number;
  tools: KswarmSubAgentTool[];
  prompt?: string;
  report?: string;
  unfinished?: boolean;
  swarm: {
    id: string;
    member: string;
    title?: string;
    waiting?: boolean;
    done?: boolean;
  };
}

export interface DispatchDiffFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
}

export interface DispatchDiffResponse {
  ok?: true;
  workerSessionKey: string;
  files: DispatchDiffFile[];
  totalAdditions: number;
  totalDeletions: number;
  source: 'git' | 'inferred';
  truncated?: boolean;
}

export type DispatchTaskStatus =
  | 'pending'
  | 'blocked'
  | 'running'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'superseded';

export interface DispatchTaskNode {
  taskId: string;
  parentSessionKey: string;
  targetAlias: string;
  workerSessionKey?: string;
  status: DispatchTaskStatus;
  dependsOn: string[];
  task: string;
  context?: string;
  claimedFiles?: string[];
  verifyResult?: DispatchVerifyResult | null;
  createdAt: number;
  updatedAt: number;
  error?: string;
  summary?: string;
  /** When `status === 'superseded'`, the taskId of the replacement task that took over this work. */
  supersededBy?: string;
}

export type DispatchBoardNoteKind = 'note' | 'decision' | 'file-claim' | 'alert';

export interface DispatchBoardNote {
  id: string;
  seq: number;
  parentSessionKey: string;
  author: string;
  kind: DispatchBoardNoteKind;
  text: string;
  files?: string[];
  toAliases?: string[];
  all?: boolean;
  createdAt: number;
}

export interface KswarmHostCommand {
  name: string;
  description: string;
  source: 'host';
}

export interface KswarmExpandResult {
  handled: boolean;
  prompt?: string;
  error?: string;
  activate?: boolean;
  sessionKey?: string | null;
}

export interface DispatchMissionBoardResponse {
  ok?: true;
  parentSessionKey: string;
  tasks: DispatchTaskNode[];
  notes: DispatchBoardNote[];
}

export interface DispatchSteerWorkerRequest {
  parentSessionKey: string;
  workerSessionKey: string;
  instruction: string;
  stopFirst?: boolean;
}

export interface DispatchSteerWorkerResponse {
  ok: boolean;
  workerSessionKey?: string;
  error?: string;
}

export interface DispatchInteractWorkerRequest {
  parentSessionKey: string;
  workerSessionKey: string;
  interactionId?: string;
  decision: 'approve' | 'approve_turn' | 'reject';
  note?: string;
}

export interface DispatchInteractWorkerResponse {
  ok: boolean;
  error?: string;
}

export interface DispatchStopWorkerRequest {
  workerSessionKey?: string;
  parentSessionKey?: string;
  targetId?: string;
  reason?: string;
}

export interface DispatchStopWorkerResponse {
  ok: true;
  stopped: number;
  workers: DispatchWorkerLiveProgress[];
}

export const MAX_DISPATCH_CUSTOM_PROMPT_CHARS = 2000;

export function clampDispatchMaxConcurrency(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return DEFAULT_MAX_CONCURRENCY;
  return Math.max(MIN_MAX_CONCURRENCY, Math.min(MAX_MAX_CONCURRENCY, Math.round(num)));
}

export const DEFAULT_CLI_DISPATCH_CONFIG: Readonly<CliDispatchConfig> = Object.freeze({
  enabled: false,
  triggerMode: 'active',
  reuseSession: true,
  targets: [],
  customPrompt: '',
  supervisionMode: DEFAULT_SUPERVISION_MODE,
  checkIntervalSec: DEFAULT_SUPERVISION_CHECK_INTERVAL_SEC,
  maxCorrectionRounds: DEFAULT_MAX_CORRECTION_ROUNDS,
  maxConcurrency: DEFAULT_MAX_CONCURRENCY,
});

export function createDefaultCliDispatchConfig(): CliDispatchConfig {
  return {
    enabled: false,
    triggerMode: 'active',
    reuseSession: true,
    targets: [],
    customPrompt: '',
    supervisionMode: DEFAULT_SUPERVISION_MODE,
    checkIntervalSec: DEFAULT_SUPERVISION_CHECK_INTERVAL_SEC,
    maxCorrectionRounds: DEFAULT_MAX_CORRECTION_ROUNDS,
    maxConcurrency: DEFAULT_MAX_CONCURRENCY,
  };
}

export function createEmptyAgentDispatchConfig(): AgentDispatchConfigFile {
  return {
    version: 1,
    byAgent: {},
  };
}

/**
 * Format an internal model identifier for clean UI/prompt/XML display.
 * Strips Kitsune's internal Model Share / profile prefixes such as
 * `profile:share:<accountId>:<modelId>` -> `<modelId>`, while preserving
 * raw non-prefixed model identifiers and returning `''` for empty/null.
 */
export function formatDispatchModelLabel(modelId: string | null | undefined): string {
  const raw = typeof modelId === 'string' ? modelId.trim() : '';
  if (!raw) return '';
  const profileShareMatch = /^profile:share:[^:]+:(.+)$/i.exec(raw);
  if (profileShareMatch && profileShareMatch[1]) {
    return profileShareMatch[1].trim();
  }
  const shareMatch = /^share:[^:]+:(.+)$/i.exec(raw);
  if (shareMatch && shareMatch[1]) {
    return shareMatch[1].trim();
  }
  const profileMatch = /^profile:[^:]+:(.+)$/i.exec(raw);
  if (profileMatch && profileMatch[1]) {
    return profileMatch[1].trim();
  }
  return raw;
}
