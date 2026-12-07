/**
 * Shared types, defaults, and API contracts for the Kitsune Work Log (工作日志) module.
 * Used by both `server/worklog*.ts` (backend) and `src/worklog/**` (renderer UI).
 */

export type WorklogMode = 'auto_ai' | 'direct_extract' | 'manual';
export type WorklogDetailStyle = 'concise' | 'standard';
export type WorklogDedupeMode = 'update' | 'append';
export type WorklogStorageMode = 'central' | 'workspace';

export interface WorklogModuleRule {
  id: string;
  name: string;
  description?: string;
  /** Keywords & path hints used by both AI classification and rule-based fallback. */
  keywords: string[];
  color?: string;
}

export interface WorklogSettingsBase {
  /** Master auto-recording toggle for session-end updates. */
  autoEnabled: boolean;
  /** Summarization mode when a session turn settles. */
  mode: WorklogMode;
  /** Local agent ID (e.g. 'claude', 'codex', 'gemini', 'antigravity', ...). Empty = auto pick first installed. */
  agentId: string;
  /** Model ID belonging to `agentId`. Empty = agent default model. */
  modelId: string;
  /** Optional reasoning effort level supported by the model. */
  effort: string;
  /** Strictly filter out pure Q&A, code lookup, chitchat, and unrelated project sessions. */
  filterNoise: boolean;
  /** Prioritize extracting the session's final outcome/summary directly. */
  preferFinalResult: boolean;
  /** Fallback to deterministic direct extraction if the configured agent/model fails. */
  fallbackToDirectExtract: boolean;
  /** Entry verbosity: concise (1-line + key files) or standard (concise + brief impact/verification). */
  detailStyle: WorklogDetailStyle;
  /** Same-session updates in the same day: overwrite/update existing entry or append new entry. */
  dedupeMode: WorklogDedupeMode;
  /** Optional user phrases/prefixes to ignore (one per item). */
  ignoreKeywords: string[];
  /** Optional extra prompt instruction appended to the summarizer prompt. */
  customPrompt: string;
  /** Storage mode: 'central' (<storageRoot>/<workspaceSlug>/YYYY/YYYY-MM/YYYY-MM-DD.md) or 'workspace' (<ws>/.worklog/YYYY/YYYY-MM/YYYY-MM-DD.md). */
  storageMode: WorklogStorageMode;
  /** Custom central storage root path. Empty = default `<JAY_HOME>/worklog/logs`. */
  storageRoot: string;
  /** Functional modules used to categorize daily changelog entries. */
  modules: WorklogModuleRule[];
}

export interface WorklogWorkspaceOverride {
  workspacePath: string;
  displayName?: string;
  /** When false, inherits `defaults` for all fields except `workspacePath` / `displayName`. */
  useCustomSettings: boolean;
  autoEnabled?: boolean;
  mode?: WorklogMode;
  agentId?: string;
  modelId?: string;
  effort?: string;
  filterNoise?: boolean;
  preferFinalResult?: boolean;
  fallbackToDirectExtract?: boolean;
  detailStyle?: WorklogDetailStyle;
  dedupeMode?: WorklogDedupeMode;
  ignoreKeywords?: string[];
  customPrompt?: string;
  storageMode?: WorklogStorageMode;
  storageRoot?: string;
  modules?: WorklogModuleRule[];
  addedAt: string;
}

export interface WorklogConfig {
  version: 1;
  defaults: WorklogSettingsBase;
  /** Tracked workspaces keyed by normalized workspace path. */
  workspaces: Record<string, WorklogWorkspaceOverride>;
}

/** Fully resolved effective settings for a given workspace (defaults merged with override). */
export interface WorklogEffectiveSettings extends WorklogSettingsBase {
  workspacePath: string;
  displayName: string;
  useCustomSettings: boolean;
  resolvedLogsDir: string;
}

export interface WorklogWorkspaceSummary {
  workspacePath: string;
  workspaceKey: string;
  displayName: string;
  /** True if known to Kitsune's main workspace list. */
  fromKitsune: boolean;
  /** True if explicitly added or customized in Worklog config. */
  tracked: boolean;
  exists: boolean;
  autoEnabled: boolean;
  mode: WorklogMode;
  agentId: string;
  modelId: string;
  useCustomSettings: boolean;
  totalDays: number;
  totalEntries: number;
  latestDate: string | null;
  resolvedLogsDir: string;
}

export interface WorklogDateNode {
  date: string; // YYYY-MM-DD
  filePath: string;
  modules: string[];
  entryCount: number;
  updatedAt: string;
  preview: string;
}

export interface WorklogMonthNode {
  month: string; // YYYY-MM
  year: string;  // YYYY
  entryCount: number;
  days: WorklogDateNode[];
}

export interface WorklogYearNode {
  year: string; // YYYY
  entryCount: number;
  months: WorklogMonthNode[];
}

export interface WorklogWorkspaceTree {
  workspacePath: string;
  workspaceKey: string;
  displayName: string;
  resolvedLogsDir: string;
  totalDays: number;
  totalEntries: number;
  years: WorklogYearNode[];
}

export interface WorklogEntry {
  id: string;
  module: string;
  title: string;
  time: string; // HH:mm
  bullets: string[];
  files: string[];
  source: 'ai' | 'direct' | 'manual' | 'rule-fallback';
  agentId?: string;
  modelId?: string;
  sessionKey?: string;
  sessionTitle?: string;
  createdAt?: string;
}

export interface WorklogDocument {
  workspacePath: string;
  workspaceKey: string;
  displayName: string;
  date: string; // YYYY-MM-DD
  filePath: string;
  exists: boolean;
  updatedAt: string;
  modules: string[];
  entries: WorklogEntry[];
  /** Full raw Markdown content including YAML frontmatter. */
  markdown: string;
  /** Markdown body without YAML frontmatter (ready for visual rendering). */
  bodyMarkdown: string;
}

export interface WorklogSearchHit {
  workspacePath: string;
  displayName: string;
  date: string;
  filePath: string;
  module: string;
  title: string;
  snippet: string;
  entryCount: number;
}

export interface WorklogAgentOption {
  id: string;
  label: string;
  installed: boolean;
  hidden?: boolean;
  path?: string;
  version?: string;
}

export interface WorklogModelOption {
  id: string;
  label: string;
  efforts?: string[];
}

export interface WorklogModelCatalog {
  agentId: string;
  models: WorklogModelOption[];
  defaultModel: string;
  effort: string;
  effortByModel: Record<string, string[]>;
  refreshedAt: string;
}

export type WorklogActivityStatus = 'running' | 'logged' | 'skipped' | 'failed';

export interface WorklogActivityItem {
  id: string;
  timestamp: string;
  status: WorklogActivityStatus;
  trigger: 'auto' | 'manual' | 'backfill' | 'test';
  workspacePath: string;
  displayName: string;
  sessionKey?: string;
  sessionTitle?: string;
  date?: string;
  module?: string;
  title?: string;
  agentId?: string;
  modelId?: string;
  source?: WorklogEntry['source'];
  reason?: string;
  durationMs?: number;
}

export interface WorklogSessionCandidate {
  sessionKey: string;
  agent: string;
  sessionId: string;
  title: string;
  preview: string;
  workdir: string;
  updatedAt: string;
  runState: string;
  status: 'logged' | 'skipped' | 'pending';
  lastDate?: string;
  lastModule?: string;
  lastReason?: string;
}

export interface WorklogStatePayload {
  defaultStorageRoot: string;
  config: WorklogConfig;
  workspaces: WorklogWorkspaceSummary[];
  trees: WorklogWorkspaceTree[];
  activeJobs: number;
  recentActivity: WorklogActivityItem[];
}

export interface WorklogDigestResult {
  workspacePath: string;
  displayName: string;
  fromDate: string;
  toDate: string;
  daysCount: number;
  entriesCount: number;
  modules: Array<{ name: string; count: number }>;
  markdown: string;
  polishedBy?: string;
}

export const DEFAULT_WORKLOG_MODULES: WorklogModuleRule[] = [
  {
    id: 'ui-page',
    name: '页面修改',
    description: '前端页面、组件、样式、交互、路由、主题与可视化界面变更',
    keywords: ['页面', '前端', '组件', '样式', 'css', 'tsx', 'jsx', 'html', 'ui', 'ux', '布局', '弹窗', '侧边栏', '表单', '视图', '主题', 'src/pages', 'src/components'],
    color: '#60a5fa',
  },
  {
    id: 'workflow',
    name: '工作流修改',
    description: '工作流编排、自动化任务、智能体调度、脚本流程与状态机修改',
    keywords: ['工作流', 'workflow', '流程', '编排', '自动化', '调度', '任务流', 'dag', 'agent', 'swarm', 'hook', 'pipeline', '脚本', '触发器'],
    color: '#a78bfa',
  },
  {
    id: 'etl',
    name: 'ETL修改',
    description: '数据抽取、清洗转换、加载管道、SQL、数仓表结构与数据同步任务',
    keywords: ['etl', 'sql', '数据管道', '同步', '清洗', '转换', '抽取', '导入', '导出', '数仓', 'ods', 'dwd', 'dws', 'ads', 'spark', 'flink', 'dbt', 'airflow', 'kettle', 'hive', 'clickhouse'],
    color: '#34d399',
  },
  {
    id: 'backend-api',
    name: '接口与后端',
    description: '服务端逻辑、REST/RPC/IPC 接口、数据库模型、鉴权与存储层变更',
    keywords: ['接口', 'api', '后端', 'server', 'ipc', 'electron', '数据库', 'db', 'schema', '鉴权', '路由', '缓存', 'websocket', 'service', 'controller'],
    color: '#fbbf24',
  },
  {
    id: 'bugfix',
    name: '缺陷修复',
    description: 'Bug 修复、报错排查解决、兼容性修复与异常处理加固',
    keywords: ['修复', 'fix', 'bug', '报错', '异常', '崩溃', '兼容', '白屏', '卡死', '泄漏', '回归', 'hotfix'],
    color: '#f87171',
  },
  {
    id: 'build-ops',
    name: '构建与配置',
    description: '构建打包、依赖升级、工程配置、测试与部署运维调整',
    keywords: ['构建', '打包', 'build', 'vite', 'webpack', 'esbuild', 'docker', 'ci', 'cd', '配置', '依赖', '测试', 'test', 'vitest', '部署', 'release'],
    color: '#38bdf8',
  },
  {
    id: 'other',
    name: '其他变更',
    description: '文档更新、重构整理或其他不属于上述分类的项目实质改动',
    keywords: ['文档', 'readme', '重构', 'refactor', '优化', '清理', '变更'],
    color: '#94a3b8',
  },
];

export function createDefaultWorklogSettings(): WorklogSettingsBase {
  return {
    autoEnabled: true,
    mode: 'auto_ai',
    agentId: '',
    modelId: '',
    effort: '',
    filterNoise: true,
    preferFinalResult: true,
    fallbackToDirectExtract: true,
    detailStyle: 'concise',
    dedupeMode: 'update',
    ignoreKeywords: [],
    customPrompt: '',
    storageMode: 'central',
    storageRoot: '',
    modules: DEFAULT_WORKLOG_MODULES.map((m) => ({ ...m, keywords: [...m.keywords] })),
  };
}

export function createDefaultWorklogConfig(): WorklogConfig {
  return {
    version: 1,
    defaults: createDefaultWorklogSettings(),
    workspaces: {},
  };
}
