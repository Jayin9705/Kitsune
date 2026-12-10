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

export type DispatchWorkerStatus = 'idle' | 'running' | 'error';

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

export const MAX_DISPATCH_CUSTOM_PROMPT_CHARS = 2000;

export const DEFAULT_CLI_DISPATCH_CONFIG: Readonly<CliDispatchConfig> = Object.freeze({
  enabled: false,
  triggerMode: 'active',
  reuseSession: true,
  targets: [],
  customPrompt: '',
});

export function createDefaultCliDispatchConfig(): CliDispatchConfig {
  return {
    enabled: false,
    triggerMode: 'active',
    reuseSession: true,
    targets: [],
    customPrompt: '',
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
