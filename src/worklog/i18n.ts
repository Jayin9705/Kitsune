/**
 * Internationalization strings & date helpers for Kitsune Work Log (工作日志).
 * Supports zh-CN (default), en, and ja.
 */

export type WorklogLocale = 'zh-CN' | 'en' | 'ja';

export function normalizeLocale(locale?: string): WorklogLocale {
  if (!locale) return 'zh-CN';
  const lower = locale.toLowerCase();
  if (lower.startsWith('en')) return 'en';
  if (lower.startsWith('ja')) return 'ja';
  return 'zh-CN';
}

export interface WorklogDict {
  // General & Navigation
  appTitle: string;
  allWorkspaces: string;
  currentWorkspaceBadge: string;
  selectFolder: string;
  pickFolderTooltip: string;
  settings: string;
  refresh: string;
  save: string;
  saving: string;
  cancel: string;
  close: string;
  delete: string;
  confirmDelete: string;
  discard: string;
  loading: string;
  retry: string;
  copy: string;
  copied: string;
  revealFile: string;
  revealFolder: string;
  openSession: string;
  none: string;
  unknownError: string;
  connectingBackend: string;
  backendErrorTitle: string;

  // Sidebar
  searchPlaceholder: string;
  searchClear: string;
  searchEmpty: string;
  searchHitsCount: string;
  workspaceCountDays: string;
  workspaceCountEntries: string;
  entriesUnit: string;
  modulesUnit: string;
  daysUnit: string;
  emptySidebarTitle: string;
  emptySidebarDesc: string;
  actionConfigureAuto: string;
  actionScanSessions: string;
  actionAddManual: string;
  statusRunning: string;
  statusAutoAi: string;
  statusDirectExtract: string;
  statusManual: string;
  statusPaused: string;
  activityLog: string;
  workspaceAdded: string;

  // Stage Header & Toolbar
  modePreview: string;
  modeSource: string;
  addEntry: string;
  backfillSessions: string;
  weeklyDigest: string;
  copyMd: string;
  openFile: string;
  updatedAt: string;
  moduleAll: string;
  clearFilter: string;
  unsavedChanges: string;
  draftOutdated: string;
  savedDoc: string;
  deletedDoc: string;
  deletedEntry: string;
  addedEntry: string;
  confirmDeleteDoc: string;
  confirmDeleteEntry: string;
  sourcePlaceholder: string;
  sourceHint: string;
  freeformNotesTitle: string;
  noEntriesInModule: string;

  // Source labels
  sourceAi: string;
  sourceDirect: string;
  sourceManual: string;
  sourceFallback: string;

  // Empty / Welcome stage
  welcomeTitle: string;
  welcomeSubtitle: string;
  step1Title: string;
  step1Desc: string;
  step1Selected: string;
  step2Title: string;
  step2Desc: string;
  step2Current: string;
  step3Title: string;
  step3Desc: string;
  autoPickAgent: string;
  agentDefaultModel: string;

  // Settings Modal
  settingsTitle: string;
  scopeWorkspace: string;
  scopeGlobal: string;
  useCustomSettings: string;
  useCustomSettingsDesc: string;
  inheritingGlobalHint: string;
  sectionEngine: string;
  sectionRules: string;
  sectionModules: string;
  sectionStorage: string;
  autoEnabledLabel: string;
  autoEnabledDesc: string;
  triggerModeLabel: string;
  modeAutoAiLabel: string;
  modeDirectLabel: string;
  modeManualLabel: string;
  agentLabel: string;
  agentAutoOption: string;
  agentInstalled: string;
  agentUninstalled: string;
  modelLabel: string;
  modelDefaultOption: string;
  refreshModels: string;
  effortLabel: string;
  effortDefault: string;
  testConnection: string;
  testingConnection: string;
  testSuccess: string;
  testFailed: string;
  filterNoiseLabel: string;
  filterNoiseDesc: string;
  preferFinalResultLabel: string;
  preferFinalResultDesc: string;
  fallbackDirectLabel: string;
  fallbackDirectDesc: string;
  detailStyleLabel: string;
  detailConcise: string;
  detailStandard: string;
  dedupeModeLabel: string;
  dedupeUpdate: string;
  dedupeAppend: string;
  ignoreKeywordsLabel: string;
  ignoreKeywordsPlaceholder: string;
  customPromptLabel: string;
  customPromptPlaceholder: string;
  modulesDesc: string;
  moduleNamePlaceholder: string;
  moduleKeywordsPlaceholder: string;
  addModule: string;
  resetModules: string;
  storageModeLabel: string;
  storageCentral: string;
  storageWorkspace: string;
  storageRootLabel: string;
  storageRootDefaultHint: string;
  resetDefaultPath: string;
  settingsSaved: string;

  // Add Entry Modal
  addEntryTitle: string;
  targetWorkspace: string;
  entryDate: string;
  entryModule: string;
  entryTitleLabel: string;
  entryTitlePlaceholder: string;
  entryBulletsLabel: string;
  entryBulletsPlaceholder: string;
  entryFilesLabel: string;
  entryFilesPlaceholder: string;
  submitEntry: string;

  // Backfill Drawer
  backfillTitle: string;
  backfillDesc: string;
  scanToday: string;
  summarizeSelected: string;
  forceOverwrite: string;
  sessionLogged: string;
  sessionSkipped: string;
  sessionPending: string;
  summarizeNow: string;
  resummarize: string;
  noSessionsFound: string;
  backfillDoneSummary: string;
  selectWorkspaceFirst: string;

  // Digest Modal
  digestTitle: string;
  digestDesc: string;
  rangeThisWeek: string;
  rangeLast7Days: string;
  rangeThisMonth: string;
  fromDate: string;
  toDate: string;
  polishWithModel: string;
  generateDigest: string;
  generatingDigest: string;
  saveToLogsDir: string;
  digestSavedToast: string;
  digestEmpty: string;
  digestStats: string;
  polishedBy: string;

  // Activity Drawer
  activityTitle: string;
  activityDesc: string;
  filterAll: string;
  statusLogged: string;
  statusSkipped: string;
  statusFailed: string;
  statusActive: string;
  triggerAuto: string;
  triggerManual: string;
  triggerBackfill: string;
  triggerTest: string;
  forceRetry: string;
  noActivityYet: string;
  viewDoc: string;
}

const ZH_CN: WorklogDict = {
  appTitle: '工作日志',
  allWorkspaces: '全部工作区',
  currentWorkspaceBadge: '当前',
  selectFolder: '选择目录',
  pickFolderTooltip: '选择项目工作区目录并纳入日志跟踪',
  settings: '设置',
  refresh: '刷新',
  save: '保存',
  saving: '保存中...',
  cancel: '取消',
  close: '关闭',
  delete: '删除',
  confirmDelete: '确认删除',
  discard: '放弃修改',
  loading: '加载中...',
  retry: '重试',
  copy: '复制',
  copied: '已复制',
  revealFile: '打开文件',
  revealFolder: '打开目录',
  openSession: '定位会话',
  none: '无',
  unknownError: '操作失败，请稍后重试',
  connectingBackend: '正在连接工作日志服务...',
  backendErrorTitle: '工作日志服务暂不可用',

  searchPlaceholder: '搜索日期、模块、标题或内容...',
  searchClear: '清空搜索',
  searchEmpty: '未找到匹配的日志条目',
  searchHitsCount: '找到 {count} 条相关记录',
  workspaceCountDays: '{count} 天',
  workspaceCountEntries: '{count} 条',
  entriesUnit: '条记录',
  modulesUnit: '个模块',
  daysUnit: '天',
  emptySidebarTitle: '当前工作区暂无日志',
  emptySidebarDesc: '配置自动整理规则，或扫描近期会话快速补录每日变更记录。',
  actionConfigureAuto: '配置自动整理',
  actionScanSessions: '扫描近期会话',
  actionAddManual: '手动记一条',
  statusRunning: '正在整理会话 ({count})...',
  statusAutoAi: '自动整理',
  statusDirectExtract: '结果直提',
  statusManual: '仅手动',
  statusPaused: '自动已暂停',
  activityLog: '处理记录',
  workspaceAdded: '已跟踪工作区：{name}',

  modePreview: '可视化预览',
  modeSource: '源码编辑',
  addEntry: '记一条',
  backfillSessions: '补录会话',
  weeklyDigest: '周报汇总',
  copyMd: '复制 MD',
  openFile: '打开文件',
  updatedAt: '更新于 {time}',
  moduleAll: '全部',
  clearFilter: '清除筛选',
  unsavedChanges: '有未保存修改',
  draftOutdated: '后台已更新此日志，保存会覆盖新内容',
  savedDoc: '日志已保存',
  deletedDoc: '已删除当日日志',
  deletedEntry: '已删除该条目',
  addedEntry: '已记录到工作日志',
  confirmDeleteDoc: '确定删除 {date} 的整篇工作日志吗？此操作不可撤销。',
  confirmDeleteEntry: '删除此条日志记录？',
  sourcePlaceholder: '在此直接编辑 Markdown 日志内容...',
  sourceHint: 'Ctrl+S 保存 · 支持标准 Markdown 与 YAML Frontmatter',
  freeformNotesTitle: '补充记录',
  noEntriesInModule: '当前模块筛选下暂无条目',

  sourceAi: 'AI 整理',
  sourceDirect: '结果直提',
  sourceManual: '手动记录',
  sourceFallback: '规则降级',

  welcomeTitle: '开始记录你的工作日志',
  welcomeSubtitle: '按工作区与年月日期自动沉淀实质项目变更，自动过滤问答闲聊，随时可视化回顾与汇总周报。',
  step1Title: '1. 选择工作区',
  step1Desc: '自动识别 Kitsune 工作区，也可手动添加任意本地项目目录。',
  step1Selected: '当前选中：{name}',
  step2Title: '2. 配置智能体与模型',
  step2Desc: '挑选本地已安装的智能体及模型，按功能模块精简整理会话结果。',
  step2Current: '当前引擎：{engine}',
  step3Title: '3. 补录会话或开始记录',
  step3Desc: '对话结束后将自动提取变更并写入日志，也可立即扫描历史会话补录。',
  autoPickAgent: '自动选择已安装智能体',
  agentDefaultModel: '默认模型',

  settingsTitle: '工作日志设置',
  scopeWorkspace: '当前工作区 ({name})',
  scopeGlobal: '全局默认设置',
  useCustomSettings: '为此工作区使用独立配置',
  useCustomSettingsDesc: '关闭时继承全局默认设置；开启后可为当前项目单独指定模型、模块分类与存储目录。',
  inheritingGlobalHint: '当前正在继承全局默认配置。开启上方开关即可覆盖此工作区的专属规则。',
  sectionEngine: '自动整理引擎（智能体与模型）',
  sectionRules: '过滤与精简规则',
  sectionModules: '功能模块分类',
  sectionStorage: '日志存储位置',
  autoEnabledLabel: '启用会话结束自动更新日志',
  autoEnabledDesc: '当工作区内的对话回合完成时，在后台静默判断并整理写入当日工作日志。',
  triggerModeLabel: '整理模式',
  modeAutoAiLabel: '智能体自动整理',
  modeDirectLabel: '结果快速直提',
  modeManualLabel: '仅手动整理',
  agentLabel: '本地智能体',
  agentAutoOption: '自动选择首个已安装智能体',
  agentInstalled: '已安装',
  agentUninstalled: '未安装',
  modelLabel: '整理模型',
  modelDefaultOption: '使用智能体默认模型',
  refreshModels: '刷新模型列表',
  effortLabel: '推理强度 (Effort)',
  effortDefault: '默认',
  testConnection: '测试连通性',
  testingConnection: '测试中...',
  testSuccess: '连通成功 ({ms}ms)',
  testFailed: '连通失败：{error}',
  filterNoiseLabel: '仅记录实质变更日志',
  filterNoiseDesc: '自动过滤纯查询、代码解释、问答、闲聊与无关项目对话，只保留产生实质改动或交付成果的会话。',
  preferFinalResultLabel: '优先直接提取会话最终结果',
  preferFinalResultDesc: '直接基于会话最终输出与变更文件提炼结论，减少冗余过程描述。',
  fallbackDirectLabel: '模型不可用时自动降级为规则直提',
  fallbackDirectDesc: '当选定智能体超时或调用失败时，自动改用本地规则提取要点，避免漏记。',
  detailStyleLabel: '日志精简度',
  detailConcise: '极简要点',
  detailStandard: '标准日志',
  dedupeModeLabel: '同会话合并策略',
  dedupeUpdate: '更新同会话条目（去重）',
  dedupeAppend: '追加新条目',
  ignoreKeywordsLabel: '额外忽略关键词',
  ignoreKeywordsPlaceholder: '逗号或换行分隔，例如：临时测试, 随便问问, 翻译一下',
  customPromptLabel: '附加整理提示词',
  customPromptPlaceholder: '可选：补充你的团队术语、模块归类偏好或输出要求...',
  modulesDesc: '定义日志的功能模块分组及匹配关键词，AI 整理与规则提取都会按此归类。',
  moduleNamePlaceholder: '模块名称，如 页面修改',
  moduleKeywordsPlaceholder: '关键词（逗号分隔），如 页面, 组件, tsx, css',
  addModule: '添加模块',
  resetModules: '恢复默认模块',
  storageModeLabel: '存储组织方式',
  storageCentral: '集中目录（按工作区 / 年月 / 日期建树）',
  storageWorkspace: '随工作区存放（<工作区>/.worklog/）',
  storageRootLabel: '集中日志根目录',
  storageRootDefaultHint: '留空则使用默认路径：{path}',
  resetDefaultPath: '恢复默认',
  settingsSaved: '工作日志设置已保存',

  addEntryTitle: '手动记录工作日志',
  targetWorkspace: '所属工作区',
  entryDate: '日志日期',
  entryModule: '功能模块',
  entryTitleLabel: '变更摘要标题',
  entryTitlePlaceholder: '例如：优化工作日志侧边栏工作区切换与目录树交互',
  entryBulletsLabel: '要点说明（可选，每行一条）',
  entryBulletsPlaceholder: '支持工作区独立配置与目录树折叠\n新增按模块筛选与源码实时编辑',
  entryFilesLabel: '涉及文件（可选，逗号或换行分隔）',
  entryFilesPlaceholder: 'src/worklog/components/WorklogSidebar.tsx, src/worklog/store.ts',
  submitEntry: '写入日志',

  backfillTitle: '补录历史会话',
  backfillDesc: '查看当前工作区近期会话，批量或单条整理写入对应日期的工作日志。',
  scanToday: '扫描今天未整理',
  summarizeSelected: '整理选中 ({count})',
  forceOverwrite: '强制重新整理已处理会话',
  sessionLogged: '已记录',
  sessionSkipped: '已跳过',
  sessionPending: '未整理',
  summarizeNow: '立即整理',
  resummarize: '重新整理',
  noSessionsFound: '当前工作区暂无可补录的近期会话',
  backfillDoneSummary: '补录完成：已写入 {logged} 条，跳过 {skipped} 条，失败 {failed} 条',
  selectWorkspaceFirst: '请先在左侧选择一个具体工作区',

  digestTitle: '阶段周报 / 汇总',
  digestDesc: '按日期范围自动归并当前工作区的日志条目，按功能模块生成精简汇总。',
  rangeThisWeek: '本周',
  rangeLast7Days: '近 7 天',
  rangeThisMonth: '本月',
  fromDate: '开始日期',
  toDate: '结束日期',
  polishWithModel: '用设定模型润色提炼',
  generateDigest: '生成汇总',
  generatingDigest: '正在生成汇总...',
  saveToLogsDir: '保存到日志目录',
  digestSavedToast: '汇总已保存至：{path}',
  digestEmpty: '所选日期范围内暂无工作日志记录',
  digestStats: '覆盖 {days} 天 · 共 {entries} 条变更',
  polishedBy: '已由 {model} 润色',

  activityTitle: '自动整理处理记录',
  activityDesc: '查看后台自动与手动整理会话的执行状态、跳过原因及耗时。',
  filterAll: '全部',
  statusLogged: '已写入',
  statusSkipped: '已跳过',
  statusFailed: '失败',
  statusActive: '整理中',
  triggerAuto: '自动',
  triggerManual: '手动',
  triggerBackfill: '补录',
  triggerTest: '测试',
  forceRetry: '强制整理',
  noActivityYet: '暂无整理处理记录',
  viewDoc: '查看日志',
};

const EN: WorklogDict = {
  appTitle: 'Work Log',
  allWorkspaces: 'All Workspaces',
  currentWorkspaceBadge: 'Active',
  selectFolder: 'Add Folder',
  pickFolderTooltip: 'Pick a local project directory to track in Work Log',
  settings: 'Settings',
  refresh: 'Refresh',
  save: 'Save',
  saving: 'Saving...',
  cancel: 'Cancel',
  close: 'Close',
  delete: 'Delete',
  confirmDelete: 'Confirm Delete',
  discard: 'Discard',
  loading: 'Loading...',
  retry: 'Retry',
  copy: 'Copy',
  copied: 'Copied',
  revealFile: 'Reveal File',
  revealFolder: 'Open Folder',
  openSession: 'Open Session',
  none: 'None',
  unknownError: 'Operation failed, please try again.',
  connectingBackend: 'Connecting to Work Log service...',
  backendErrorTitle: 'Work Log service unavailable',

  searchPlaceholder: 'Search dates, modules, titles, or content...',
  searchClear: 'Clear search',
  searchEmpty: 'No matching worklog entries found',
  searchHitsCount: '{count} matching entries',
  workspaceCountDays: '{count}d',
  workspaceCountEntries: '{count}',
  entriesUnit: 'entries',
  modulesUnit: 'modules',
  daysUnit: 'days',
  emptySidebarTitle: 'No logs in this workspace yet',
  emptySidebarDesc: 'Configure automatic summarization or scan recent sessions to populate daily logs.',
  actionConfigureAuto: 'Configure Auto-Log',
  actionScanSessions: 'Scan Sessions',
  actionAddManual: 'Add Manual Entry',
  statusRunning: 'Summarizing ({count})...',
  statusAutoAi: 'Auto AI',
  statusDirectExtract: 'Direct Extract',
  statusManual: 'Manual Only',
  statusPaused: 'Auto Paused',
  activityLog: 'Activity',
  workspaceAdded: 'Tracked workspace: {name}',

  modePreview: 'Visual',
  modeSource: 'Markdown',
  addEntry: 'Add Entry',
  backfillSessions: 'Backfill',
  weeklyDigest: 'Digest',
  copyMd: 'Copy MD',
  openFile: 'Reveal',
  updatedAt: 'Updated {time}',
  moduleAll: 'All',
  clearFilter: 'Clear filter',
  unsavedChanges: 'Unsaved changes',
  draftOutdated: 'Updated in the background; saving overwrites it',
  savedDoc: 'Work log saved',
  deletedDoc: 'Daily work log deleted',
  deletedEntry: 'Entry deleted',
  addedEntry: 'Entry added to work log',
  confirmDeleteDoc: 'Delete the entire work log for {date}? This cannot be undone.',
  confirmDeleteEntry: 'Delete this work log entry?',
  sourcePlaceholder: 'Edit Markdown work log directly...',
  sourceHint: 'Ctrl+S to save · Standard Markdown with YAML frontmatter',
  freeformNotesTitle: 'Additional Notes',
  noEntriesInModule: 'No entries match this module filter',

  sourceAi: 'AI Summary',
  sourceDirect: 'Direct Extract',
  sourceManual: 'Manual',
  sourceFallback: 'Rule Fallback',

  welcomeTitle: 'Start Your Project Work Log',
  welcomeSubtitle: 'Automatically capture substantive changes by workspace and date, filter out noise/Q&A, and generate digests anytime.',
  step1Title: '1. Choose Workspace',
  step1Desc: 'Auto-discovers Kitsune workspaces or add any local folder.',
  step1Selected: 'Selected: {name}',
  step2Title: '2. Select Agent & Model',
  step2Desc: 'Choose any installed local agent & model to organize changes by functional module.',
  step2Current: 'Current engine: {engine}',
  step3Title: '3. Backfill or Auto-Record',
  step3Desc: 'Completed sessions auto-update today\'s log, or scan recent sessions right now.',
  autoPickAgent: 'Auto-pick installed agent',
  agentDefaultModel: 'Default model',

  settingsTitle: 'Work Log Settings',
  scopeWorkspace: 'Workspace ({name})',
  scopeGlobal: 'Global Defaults',
  useCustomSettings: 'Use custom settings for this workspace',
  useCustomSettingsDesc: 'When disabled, inherits global defaults. Enable to customize model, modules, or storage for this project.',
  inheritingGlobalHint: 'Currently inheriting global defaults. Toggle the switch above to override for this workspace.',
  sectionEngine: 'Summarization Engine (Agent & Model)',
  sectionRules: 'Noise Filtering & Conciseness',
  sectionModules: 'Functional Modules',
  sectionStorage: 'Log Storage Location',
  autoEnabledLabel: 'Auto-update work log when session finishes',
  autoEnabledDesc: 'Silently summarize substantive workspace turns in the background into today\'s Markdown log.',
  triggerModeLabel: 'Summarization Mode',
  modeAutoAiLabel: 'Agent AI Summary',
  modeDirectLabel: 'Fast Direct Extract',
  modeManualLabel: 'Manual Only',
  agentLabel: 'Local Agent',
  agentAutoOption: 'Auto-pick first installed agent',
  agentInstalled: 'Installed',
  agentUninstalled: 'Not installed',
  modelLabel: 'Model',
  modelDefaultOption: 'Agent default model',
  refreshModels: 'Refresh Models',
  effortLabel: 'Reasoning Effort',
  effortDefault: 'Default',
  testConnection: 'Test Connection',
  testingConnection: 'Testing...',
  testSuccess: 'Connected ({ms}ms)',
  testFailed: 'Failed: {error}',
  filterNoiseLabel: 'Record substantive changes only',
  filterNoiseDesc: 'Automatically skip pure Q&A, lookups, chitchat, and unrelated conversations.',
  preferFinalResultLabel: 'Prioritize final session result',
  preferFinalResultDesc: 'Extract concise outcomes directly from the final response and touched files.',
  fallbackDirectLabel: 'Fallback to rule extraction if model fails',
  fallbackDirectDesc: 'Use deterministic local extraction when the configured agent/model times out or errors.',
  detailStyleLabel: 'Detail Level',
  detailConcise: 'Concise',
  detailStandard: 'Standard',
  dedupeModeLabel: 'Same-Session Strategy',
  dedupeUpdate: 'Update existing entry (dedupe)',
  dedupeAppend: 'Append new entry',
  ignoreKeywordsLabel: 'Extra Ignore Keywords',
  ignoreKeywordsPlaceholder: 'Comma or newline separated, e.g. scratch test, quick question',
  customPromptLabel: 'Extra Summarizer Instruction',
  customPromptPlaceholder: 'Optional: team conventions, module classification hints, or tone...',
  modulesDesc: 'Define functional modules and matching keywords used by AI and rule extraction.',
  moduleNamePlaceholder: 'Module name, e.g. UI Changes',
  moduleKeywordsPlaceholder: 'Keywords (comma separated), e.g. page, component, tsx, css',
  addModule: 'Add Module',
  resetModules: 'Reset Defaults',
  storageModeLabel: 'Storage Layout',
  storageCentral: 'Central Directory (<root>/<workspace>/YYYY/YYYY-MM/YYYY-MM-DD.md)',
  storageWorkspace: 'Inside Workspace (<workspace>/.worklog/)',
  storageRootLabel: 'Central Storage Root',
  storageRootDefaultHint: 'Leave empty to use default: {path}',
  resetDefaultPath: 'Use Default',
  settingsSaved: 'Work log settings saved',

  addEntryTitle: 'Add Manual Log Entry',
  targetWorkspace: 'Workspace',
  entryDate: 'Date',
  entryModule: 'Functional Module',
  entryTitleLabel: 'Change Summary Title',
  entryTitlePlaceholder: 'e.g. Refined sidebar workspace switcher and tree view',
  entryBulletsLabel: 'Key Points (optional, one per line)',
  entryBulletsPlaceholder: 'Added per-workspace overrides\nImplemented module filter ribbon',
  entryFilesLabel: 'Touched Files (optional, comma or newline separated)',
  entryFilesPlaceholder: 'src/worklog/components/WorklogSidebar.tsx, src/worklog/store.ts',
  submitEntry: 'Add Entry',

  backfillTitle: 'Backfill Recent Sessions',
  backfillDesc: 'Inspect recent workspace sessions and summarize selected or missed sessions into daily logs.',
  scanToday: 'Scan Unlogged Today',
  summarizeSelected: 'Summarize Selected ({count})',
  forceOverwrite: 'Force re-summarize already processed sessions',
  sessionLogged: 'Logged',
  sessionSkipped: 'Skipped',
  sessionPending: 'Pending',
  summarizeNow: 'Summarize',
  resummarize: 'Re-run',
  noSessionsFound: 'No recent sessions found for this workspace',
  backfillDoneSummary: 'Done: {logged} logged, {skipped} skipped, {failed} failed',
  selectWorkspaceFirst: 'Select a specific workspace in the sidebar first',

  digestTitle: 'Range Digest & Report',
  digestDesc: 'Aggregate daily work logs across a date range grouped by functional module.',
  rangeThisWeek: 'This Week',
  rangeLast7Days: 'Last 7 Days',
  rangeThisMonth: 'This Month',
  fromDate: 'From Date',
  toDate: 'To Date',
  polishWithModel: 'Polish with configured model',
  generateDigest: 'Generate Digest',
  generatingDigest: 'Generating...',
  saveToLogsDir: 'Save to Logs Folder',
  digestSavedToast: 'Digest saved to: {path}',
  digestEmpty: 'No work log entries found in this date range',
  digestStats: '{days} days · {entries} changes',
  polishedBy: 'Polished by {model}',

  activityTitle: 'Summarization Activity',
  activityDesc: 'Recent automatic and manual summarization events, skip reasons, and timing.',
  filterAll: 'All',
  statusLogged: 'Logged',
  statusSkipped: 'Skipped',
  statusFailed: 'Failed',
  statusActive: 'Running',
  triggerAuto: 'Auto',
  triggerManual: 'Manual',
  triggerBackfill: 'Backfill',
  triggerTest: 'Test',
  forceRetry: 'Force Summarize',
  noActivityYet: 'No activity recorded yet',
  viewDoc: 'Open Log',
};

const JA: WorklogDict = {
  ...EN,
  appTitle: '作業ログ',
  modulesUnit: 'モジュール',
  allWorkspaces: 'すべてのワークスペース',
  currentWorkspaceBadge: '現在',
  selectFolder: 'フォルダ選択',
  pickFolderTooltip: 'プロジェクトフォルダを選択して作業ログに追加',
  settings: '設定',
  refresh: '更新',
  save: '保存',
  saving: '保存中...',
  cancel: 'キャンセル',
  close: '閉じる',
  delete: '削除',
  confirmDelete: '削除を確認',
  discard: '破棄',
  loading: '読み込み中...',
  retry: '再試行',
  copy: 'コピー',
  copied: 'コピー済',
  revealFile: 'ファイルを開く',
  revealFolder: 'フォルダを開く',
  openSession: 'セッションを開く',
  searchPlaceholder: '日付・モジュール・タイトル・内容を検索...',
  searchEmpty: '一致するログが見つかりません',
  emptySidebarTitle: 'このワークスペースのログはまだありません',
  actionConfigureAuto: '自動整理を設定',
  actionScanSessions: '最近のセッションをスキャン',
  actionAddManual: '手動で記録',
  statusRunning: '整理中 ({count})...',
  statusAutoAi: '自動整理',
  statusDirectExtract: '直接抽出',
  statusManual: '手動のみ',
  statusPaused: '自動一時停止',
  activityLog: '処理履歴',
  modePreview: 'プレビュー',
  modeSource: 'Markdown',
  addEntry: '記録を追加',
  backfillSessions: 'セッション補完',
  weeklyDigest: '週報まとめ',
  copyMd: 'MD コピー',
  openFile: 'ファイルを開く',
  moduleAll: 'すべて',
  clearFilter: 'フィルタ解除',
  settingsTitle: '作業ログ設定',
  scopeWorkspace: '現在のワークスペース ({name})',
  scopeGlobal: 'グローバル既定設定',
  addEntryTitle: '手動で作業ログを追加',
  backfillTitle: '履歴セッションの補完',
  digestTitle: '期間まとめ / 週報',
  activityTitle: '自動整理の処理履歴',
};

const DICTS: Record<WorklogLocale, WorklogDict> = {
  'zh-CN': ZH_CN,
  en: EN,
  ja: JA,
};

export function getDict(locale?: string): WorklogDict {
  return DICTS[normalizeLocale(locale)];
}

export function fmt(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, k: string) =>
    vars[k] !== undefined ? String(vars[k]) : `{${k}}`,
  );
}

const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAYS_JA = ['日', '月', '火', '水', '木', '金', '土'];

export function formatMonthHeading(month: string, locale?: string): string {
  const loc = normalizeLocale(locale);
  const [y, m] = month.split('-');
  if (!y || !m) return month;
  if (loc === 'zh-CN' || loc === 'ja') {
    return `${y}年${Number(m)}月`;
  }
  return month;
}

export function formatDateLeaf(dateStr: string, locale?: string): { shortDate: string; weekday: string } {
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    return { shortDate: dateStr, weekday: '' };
  }
  const [y, m, d] = parts;
  const dt = new Date(y, m - 1, d);
  const wd = dt.getDay();
  const loc = normalizeLocale(locale);
  const weekday = loc === 'zh-CN' ? WEEKDAYS_ZH[wd] : loc === 'ja' ? WEEKDAYS_JA[wd] : WEEKDAYS_EN[wd];
  return {
    shortDate: `${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
    weekday,
  };
}

export function formatTodayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function shiftDateIso(baseIso: string, deltaDays: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + deltaDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

export function getPresetRange(preset: 'week' | 'last7' | 'month'): { fromDate: string; toDate: string } {
  const today = formatTodayIso();
  const [y, m, d] = today.split('-').map(Number);
  const now = new Date(y, m - 1, d);
  if (preset === 'last7') {
    return { fromDate: shiftDateIso(today, -6), toDate: today };
  }
  if (preset === 'month') {
    return { fromDate: `${y}-${String(m).padStart(2, '0')}-01`, toDate: today };
  }
  // This week (Monday -> Today)
  const dow = now.getDay();
  const offsetToMon = dow === 0 ? -6 : 1 - dow;
  return { fromDate: shiftDateIso(today, offsetToMon), toDate: today };
}

export function formatShortTimestamp(iso?: string): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  const now = new Date();
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  if (
    dt.getFullYear() === now.getFullYear() &&
    dt.getMonth() === now.getMonth() &&
    dt.getDate() === now.getDate()
  ) {
    return `${hh}:${mm}`;
  }
  const mo = String(dt.getMonth() + 1).padStart(2, '0');
  const da = String(dt.getDate()).padStart(2, '0');
  return `${mo}-${da} ${hh}:${mm}`;
}

export function formatDurationMs(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}
