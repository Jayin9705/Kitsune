/**
 * Shared types for Kitsune native Plugin Pack Panels & One-Click Model Sync.
 *
 * A plugin pack declares `.claude-plugin/kitsune-panel.json` (fallback: `kitsune-panel.json`)
 * to register a local web panel + managed background daemon + optional OpenAI/Anthropic
 * Model Sync integration directly inside Kitsune.
 */

export type PluginPanelDaemonState = 'running' | 'starting' | 'stopped' | 'error';

export type PluginModelSyncMode = 'unified' | 'per-source';

export type PluginModelSyncProtocol = 'openai-compatible' | 'anthropic';

export interface PluginPanelDataDirSpec {
  env?: string;
  win32?: string;
  darwin?: string;
  linux?: string;
}

export interface PluginPanelDaemonSpec {
  command: string;
  args: string[];
  autoStart?: boolean;
  stopOnDisable?: boolean;
  stopOnExit?: boolean;
  startupTimeoutMs?: number;
  discovery: {
    type: 'runtime-file';
    dataDir: PluginPanelDataDirSpec;
    runtimeFile: string;
    lockFile?: string;
  };
  health: {
    path: string;
    expectOk?: boolean;
  };
  shutdown?: {
    method?: string;
    path: string;
    tokenHeader?: string;
    tokenField?: string;
  };
}

export interface PluginPanelAutoSyncSpec {
  enabled?: boolean;
  mode?: PluginModelSyncMode;
  protocol?: PluginModelSyncProtocol;
  maxInitialModels?: number;
  agents?: string[];
}

export type PluginPanelAutoSyncSkipReason =
  | 'no_models'
  | 'capacity_full'
  | 'duplicate_provider'
  | 'user_disconnected';

export interface PluginPanelModelSyncSpec {
  enabled: boolean;
  defaultProviderName?: string;
  defaultProtocol?: PluginModelSyncProtocol;
  catalogEndpoint?: string;
  accountsEndpoint?: string;
  accountActionEndpoint?: string;
  gatewayInfoInvokeChannel?: string;
  supportsPerSource?: boolean;
  supportsAnthropic?: boolean;
  autoSync?: boolean | PluginPanelAutoSyncSpec;
  wireApi?: string;
}

export interface PluginPanelManifest {
  schemaVersion: 1;
  title: string;
  subtitle?: string;
  entry: string;
  daemon: PluginPanelDaemonSpec;
  modelSync?: PluginPanelModelSyncSpec;
}

export interface PluginPanelSyncSummary {
  supported: boolean;
  connected: boolean;
  mode: PluginModelSyncMode;
  protocol: PluginModelSyncProtocol;
  providerName: string;
  syncedProviderCount: number;
  syncedModelCount: number;
  endpointDrifted: boolean;
  lastSyncedAt: string | null;
  supportsPerSource?: boolean;
  supportsAnthropic?: boolean;
  autoSyncEnabled?: boolean;
  userDisconnected?: boolean;
  autoSynced?: boolean;
  autoSyncSkippedReason?: PluginPanelAutoSyncSkipReason | null;
  managedProviderIds?: string[];
  managedProfileIds?: string[];
  selectedModelKeys?: string[];
}

export interface PluginPanelSummary {
  pluginId: string;
  name: string;
  version: string;
  enabled: boolean;
  installPath: string;
  title: string;
  subtitle: string;
  daemonStatus: PluginPanelDaemonState;
  port: number | null;
  ready: boolean;
  totalAccounts: number;
  activeAccounts?: number | null;
  expiredAccounts?: number | null;
  coolingAccounts?: number | null;
  totalModels: number;
  directPanelUrl: string | null;
  lastError: string | null;
  modelSync: PluginPanelSyncSummary;
}

export interface PluginPanelModelItem {
  /** Native model ID within its source (e.g. `claude-sonnet-4`). */
  id: string;
  /** Unified prefixed model ID (e.g. `workbuddy-cn/claude-sonnet-4`). */
  prefixedId: string;
  /** Display name. */
  name: string;
  sourceId: string;
  sourceLabel: string;
  contextWindow: number | null;
  maxTokens: number | null;
  supportsImages: boolean;
  thinkingLevels: string[];
  defaultThinkingLevel?: string | null;
}

export interface PluginPanelModelSource {
  id: string;
  label: string;
  bound: boolean;
  baseUrl: string;
  anthropicBaseUrl: string;
  accountCount: number;
  activeAccountCount: number;
  models: PluginPanelModelItem[];
}

export interface PluginPanelAccountSourceSummary {
  id: string;
  label: string;
  enabled: boolean;
  total: number;
  active: number;
  expired: number;
  cooling: number;
  lastError?: string | null;
}

export interface PluginPanelAccountSummary {
  total: number;
  active: number;
  expired: number;
  cooling: number;
  bySource: PluginPanelAccountSourceSummary[];
}

export interface PluginPanelModelCatalog {
  ready: boolean;
  version: string;
  port: number | null;
  baseUrl: string;
  anthropicBaseUrl: string;
  panelUrl: string;
  apiKeyPreview: string;
  sources: PluginPanelModelSource[];
  accountSummary?: PluginPanelAccountSummary | null;
}

export interface PluginPanelSyncState {
  connected: boolean;
  mode: PluginModelSyncMode;
  protocol: PluginModelSyncProtocol;
  providerName: string;
  selectedSources: string[];
  /** Unified keys (`<sourceId>/<modelId>`) that are currently selected / synced. */
  selectedModelKeys: string[];
  /** Target agent IDs (`[]` means all agents). */
  agents: string[];
  managedProviderIds: string[];
  managedProfileIds: string[];
  endpointDrifted: boolean;
  lastBaseUrl: string | null;
  lastSyncedAt: string | null;
  userDisconnected?: boolean;
}

export interface PluginPanelProfileCapacity {
  maxProfiles: number;
  totalProfilesNow: number;
  managedProfilesNow: number;
  remainingForPlugin: number;
}

export interface PluginPanelAgentOption {
  id: string;
  label: string;
  installed: boolean;
}

export interface PluginPanelListResponse {
  ok: true;
  panels: PluginPanelSummary[];
}

export interface PluginPanelOpenResponse {
  ok: true;
  pluginId: string;
  /** Relative path on Kitsune's local HTTP server (e.g. `/plugin-panel/<token>/<encodedId>/panel`). */
  panelPath: string;
  directPanelUrl: string | null;
  summary: PluginPanelSummary;
  catalog: PluginPanelModelCatalog | null;
  syncState: PluginPanelSyncState;
  capacity: PluginPanelProfileCapacity;
  agents: PluginPanelAgentOption[];
  autoSynced?: boolean;
  autoSyncSkippedReason?: PluginPanelAutoSyncSkipReason | null;
  managedProviderIds?: string[];
  managedProfileIds?: string[];
  selectedModelKeys?: string[];
}

export interface PluginPanelModelsResponse {
  ok: true;
  pluginId: string;
  summary: PluginPanelSummary;
  catalog: PluginPanelModelCatalog | null;
  syncState: PluginPanelSyncState;
  capacity: PluginPanelProfileCapacity;
  agents: PluginPanelAgentOption[];
  autoSynced?: boolean;
  autoSyncSkippedReason?: PluginPanelAutoSyncSkipReason | null;
  managedProviderIds?: string[];
  managedProfileIds?: string[];
  selectedModelKeys?: string[];
}

export interface PluginPanelSyncRequest {
  pluginId: string;
  mode: PluginModelSyncMode;
  protocol: PluginModelSyncProtocol;
  providerName?: string;
  selectedSources: string[];
  selectedModelKeys: string[];
  agents?: string[];
}

export interface PluginPanelSyncResponse {
  ok: true;
  pluginId: string;
  providerCount: number;
  profileCount: number;
  summary: PluginPanelSummary;
  syncState: PluginPanelSyncState;
  capacity: PluginPanelProfileCapacity;
}

export interface PluginPanelDisconnectResponse {
  ok: true;
  pluginId: string;
  removedProviders: number;
  removedProfiles: number;
  summary: PluginPanelSummary;
  syncState: PluginPanelSyncState;
  capacity: PluginPanelProfileCapacity;
}

export interface PluginPanelTestRequest {
  pluginId: string;
  providerId?: string;
  modelId?: string;
  prefixedModelId?: string;
}

export interface PluginPanelTestResponse {
  ok: boolean;
  latencyMs: number;
  modelId?: string;
  reply?: string;
  error?: string;
  diagnostic?: string;
}

export interface PluginPanelAccountCreditPackage {
  name: string;
  remain: number;
  size: number;
  monthly?: boolean;
  resetAtMs?: number | null;
  expiresAtMs?: number | null;
}

export interface PluginPanelAccountCredits {
  total: number | null;
  used?: number | null;
  limit?: number | null;
  unit: string;
  expiringSoon?: number | null;
  nearestExpiryMs?: number | null;
  packages: PluginPanelAccountCreditPackage[];
}

export interface PluginPanelAccountCheckin {
  supported: boolean;
  todayCheckedIn: boolean;
  streakDays: number;
  dailyCredit: number;
  todayCredit: number;
}

export interface PluginPanelAccountEntry {
  id: string;
  sourceId: string;
  vendor: string;
  region: string;
  label: string;
  plan?: string | null;
  active: boolean;
  preferred: boolean;
  enabled: boolean;
  expired: boolean;
  cooling: boolean;
  cooldownUntil?: string | number | null;
  expiresAt?: string | number | null;
  credits: PluginPanelAccountCredits | null;
  checkin?: PluginPanelAccountCheckin | null;
}

export interface PluginPanelAccountSourceBucket {
  id: string;
  vendor: string;
  region: string;
  label: string;
  enabled: boolean;
  strategy?: string | null;
  preferredId?: string | null;
  activeAccountId?: string | null;
  totalAccounts: number;
  activeAccounts: number;
  creditsTotal: number | null;
  creditsUnit: string | null;
}

export interface PluginPanelAccountsSnapshot {
  pluginId: string;
  title: string;
  updatedAt: string;
  totalAccounts: number;
  activeAccounts: number;
  expiredAccounts: number;
  coolingAccounts: number;
  sources: PluginPanelAccountSourceBucket[];
  accounts: PluginPanelAccountEntry[];
}

export interface PluginPanelAccountsResponse {
  ok: true;
  snapshots: PluginPanelAccountsSnapshot[];
}

export interface PluginPanelAccountActionRequest {
  pluginId: string;
  action: 'prefer' | 'checkin' | 'refresh';
  sourceId?: string;
  vendor?: string;
  region?: string;
  accountId?: string;
}

export interface PluginPanelAccountActionResponse {
  ok: boolean;
  message?: string;
  error?: string;
  snapshot?: PluginPanelAccountsSnapshot | null;
}

export interface PluginPanelAppearanceTokens {
  bg?: string;
  bgSoft?: string;
  card?: string;
  surface0?: string;
  surface1?: string;
  surface2?: string;
  fg?: string;
  muted?: string;
  subtle?: string;
  border?: string;
  borderStrong?: string;
  accent?: string;
  accentHover?: string;
  onAccent?: string;
  brandInk?: string;
  ok?: string;
  okFg?: string;
  warn?: string;
  danger?: string;
}

export type PluginPanelHostMessage =
  | {
      type: 'kitsune:appearance';
      base: 'dark' | 'light';
      theme?: string;
      lang?: string;
      tokens?: PluginPanelAppearanceTokens;
    }
  | { type: 'kitsune:refresh' };

export type PluginPanelClientMessage =
  | { type: 'kitsune:ready'; version?: number }
  | {
      type: 'kitsune:panel-data-changed';
      channel?: string;
      counts?: {
        totalAccounts: number;
        activeAccounts: number;
        expiredAccounts: number;
        coolingAccounts?: number;
        totalModels: number;
      };
    }
  | { type: 'kitsune:open-external'; url: string }
  | { type: 'kitsune:close' };
