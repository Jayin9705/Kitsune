/**
 * Shared types and defaults for Kitsune v1.2.2:
 * 1) Session Auto-Title Settings (`title-gen.json` & `/api/title-gen/*`)
 * 2) Portable GitHub Releases Auto-Updater (`updater.json` & `jay:updates:*`)
 */

export interface TitleGenConfig {
  /** Master toggle for automatic background session title generation. */
  enabled: boolean;
  /** Local agent ID (e.g. 'antigravity', 'claude', 'codex', ...). Empty = auto pick default/signed-in local agent. */
  agentId: string;
  /** Model ID belonging to `agentId`. Empty = auto pick agent's light/default model. */
  modelId: string;
}

export interface TitleGenState extends TitleGenConfig {
  /** Effective agent that will be used right now when `agentId` is empty or set. */
  resolvedAgent: string | null;
  /** Effective model that will be used right now. */
  resolvedModel: string | null;
}

export const DEFAULT_TITLE_GEN_CONFIG: TitleGenConfig = {
  enabled: true,
  agentId: '',
  modelId: '',
};

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'installing'
  | 'error';

export type UpdatePackageKind = 'app' | 'portable';

export interface UpdaterConfig {
  /** Automatically check GitHub Releases shortly after app launch. */
  autoCheckOnStart: boolean;
  /** Optional GitHub download mirror/proxy prefix (e.g. "https://mirror.example/"). Empty = direct GitHub. */
  mirrorPrefix: string;
}

export const DEFAULT_UPDATER_CONFIG: UpdaterConfig = {
  autoCheckOnStart: true,
  mirrorPrefix: '',
};

export interface UpdateManifestAsset {
  name: string;
  size: number;
  sha256: string;
}

/**
 * Published alongside GitHub Release assets as `update-manifest.json` so the portable
 * updater can verify SHA-256 cleanly and choose the fast ~25MB app-only bundle whenever
 * Electron runtime versions match, falling back to the full portable ZIP otherwise.
 */
export interface UpdateManifest {
  schemaVersion: 1;
  version: string;
  electronVersion: string;
  publishedAt?: string;
  portableZip: UpdateManifestAsset;
  appUpdate?: UpdateManifestAsset;
}

export interface UpdateStatus {
  phase: UpdatePhase;
  currentVersion: string;
  latestVersion?: string;
  /** True when the app is running as a packaged Windows portable executable eligible for self-swap. */
  canAutoApply: boolean;
  /** 'app' = fast resources/app hot-update (~25 MB), 'portable' = full portable ZIP (~173 MB). */
  packageKind?: UpdatePackageKind;
  assetName?: string;
  progress?: number; // 0..100
  downloadedBytes?: number;
  totalBytes?: number;
  releaseName?: string;
  releaseNotes?: string;
  releaseUrl?: string;
  publishedAt?: string;
  checkedAt?: string;
  error?: string;
  autoCheckOnStart: boolean;
  mirrorPrefix: string;
}

export type UpdaterRpcRequest =
  | { action: 'status' }
  | { action: 'check' }
  | { action: 'download' }
  | { action: 'apply' }
  | { action: 'cancel' }
  | { action: 'getConfig' }
  | { action: 'setConfig'; autoCheckOnStart?: boolean; mirrorPrefix?: string };

// ---------------------------------------------------------------------------
// 3) Cross-Agent Model Sharing (`model-shares.json` & `/api/model-share/*`)
// ---------------------------------------------------------------------------

export interface SharedModelEntry {
  id: string;
  label?: string;
  contextWindow?: number | null;
  reasoning?: boolean;
  vision?: boolean;
  tools?: boolean;
}

export interface AccountModelShareRule {
  accountId: string;
  sourceAgent: string;
  enabled: boolean;
  /** Group header & badge shown in target agent model pickers (e.g. "来自 Vibe"). */
  providerLabel?: string;
  /** Target agent IDs allowed to read models from this account (e.g. ["claude", "codex", ...]). */
  targetAgents: string[];
  /** Selected models shared across `targetAgents` by default. */
  models: SharedModelEntry[];
  /**
   * Optional per-target-agent model ID override (`targetAgentId -> modelId[]`).
   * When present for a target agent, only those model IDs are exposed to that agent;
   * when omitted, the agent receives all `models`.
   */
  perAgentModels?: Record<string, string[]>;
  updatedAt?: string;
}

export interface ModelShareConfigFile {
  version: 1;
  shares: Record<string, AccountModelShareRule>;
}

export interface ShareableAccountInfo {
  accountId: string;
  sourceAgent: string;
  sourceAgentLabel: string;
  label: string;
  email?: string;
  kind: string;
  current: boolean;
  shareable: boolean;
  unavailableReason?: string;
  protocolKind: 'openai-compatible' | 'openai' | 'anthropic' | 'google' | 'unsupported';
  upstreamBaseURL?: string;
}

export interface TargetAgentShareOption {
  id: string;
  label: string;
  installed: boolean;
  supported: boolean;
  bridgeMode: 'direct' | 'anthropic-bridge' | 'responses-bridge' | 'chat-bridge' | 'unsupported';
}

export interface ModelShareStatePayload {
  accounts: ShareableAccountInfo[];
  targetAgents: TargetAgentShareOption[];
  shares: Record<string, AccountModelShareRule>;
}

export interface SourceModelsPayload {
  accountId: string;
  sourceAgent: string;
  models: SharedModelEntry[];
  source: 'live-api' | 'cli-catalog' | 'merged' | 'fallback';
  error?: string;
  refreshedAt: string;
}

