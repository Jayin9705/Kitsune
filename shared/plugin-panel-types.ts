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

export interface PluginPanelModelSyncSpec {
  enabled: boolean;
  defaultProviderName?: string;
  defaultProtocol?: PluginModelSyncProtocol;
  catalogEndpoint?: string;
  gatewayInfoInvokeChannel?: string;
  supportsPerSource?: boolean;
  supportsAnthropic?: boolean;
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

export interface PluginPanelModelCatalog {
  ready: boolean;
  version: string;
  port: number | null;
  baseUrl: string;
  anthropicBaseUrl: string;
  panelUrl: string;
  apiKeyPreview: string;
  sources: PluginPanelModelSource[];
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
}

export interface PluginPanelModelsResponse {
  ok: true;
  pluginId: string;
  summary: PluginPanelSummary;
  catalog: PluginPanelModelCatalog | null;
  syncState: PluginPanelSyncState;
  capacity: PluginPanelProfileCapacity;
  agents: PluginPanelAgentOption[];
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
