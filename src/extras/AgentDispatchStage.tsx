/**
 * Dedicated Full-Page Left-Rail Stage for Kitsune Agent Dispatch (智能体协同调度).
 *
 * Mounted inside `.mx-lent-stage[data-mx-lent="dispatch"]` via `desktop-app-CxaLn7oG.js`.
 * Features:
 * - Installed-only CLI list on left (responds to `window.__kitsuneDispatchFocus` & `kitsune:dispatch-open`)
 * - Master on-demand switch (default OFF), live permission inheritance readout, session reuse & timeout presets
 * - Executor Targets CRUD with live `/api/agent-dispatch/models` + dynamic `effortByModel`
 * - Active Cached Workers list with 1-click "View Sub-session" (`onOpenSession`) & "Reset Context"
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MAX_DISPATCH_CUSTOM_PROMPT_CHARS,
  createDefaultCliDispatchConfig,
  type CliDispatchConfig,
  type DispatchAgentOption,
  type DispatchCatalogResponse,
  type DispatchStateResponse,
  type DispatchTargetConfig,
  type DispatchWorkerBinding,
  type PermissionTier,
} from '../../shared/dispatch-types';
import { normalizeLocale, type ExtrasLocale } from './api';
import { DispatchRouteIcon, type NativeBrandIconComponent } from './AgentDispatchPicker';
import {
  DISPATCH_TIMEOUT_PRESETS,
  agentDispatchStore,
  createNewDispatchTarget,
  getCliDispatchConfig,
  resolveTargetEfforts,
  type AgentDispatchStoreSnapshot,
} from './agentDispatchStore';

export interface AgentDispatchStageProps {
  locale?: string;
  theme?: string;
  toast?: ((msg: string, ok?: boolean) => void) | null;
  agents?: Array<{ id?: string; label?: string; installed?: boolean }>;
  BrandIcon?: NativeBrandIconComponent;
  onOpenSettings?: (section?: string) => void;
  onOpenSession?: (sessionKey: string) => void;
}

interface StageCopy {
  pageTitle: string;
  pageSub: string;
  enabledSummary: (enabled: number, total: number) => string;
  refreshBtn: string;
  saving: string;
  saved: string;
  saveFailed: string;
  retry: string;
  leftTitle: string;
  leftEmptyTitle: string;
  leftEmptyDesc: string;
  leftOpenAgentsBtn: string;
  loadingState: string;
  loadErrorTitle: string;
  // Status & tiers
  statusOn: string;
  statusOff: string;
  tierLabels: Record<PermissionTier, string>;
  // Master card
  masterSwitchTitle: string;
  masterSwitchSub: string;
  triggerLabel: string;
  triggerBadge: string;
  triggerDesc: string;
  permLabel: string;
  permCurrentPrefix: string;
  permDesc: string;
  reuseTitle: string;
  reuseSub: string;
  timeoutTitle: string;
  timeoutSub: string;
  customPromptTitle: string;
  customPromptSub: string;
  customPromptPlaceholder: string;
  customPromptResetBtn: string;
  customPromptCount: (len: number, max: number) => string;
  // Targets card
  targetsTitle: string;
  targetsSub: string;
  addTargetBtn: string;
  addFirstTargetBtn: string;
  targetsEmptyTitle: string;
  targetsEmptyDesc: string;
  uninstalledBanner: (names: string) => string;
  uninstalledBadge: string;
  uninstalledOption: (id: string) => string;
  fieldAlias: string;
  fieldAliasPlaceholder: string;
  fieldAgent: string;
  fieldModel: string;
  fieldEffort: string;
  fieldRoleNote: string;
  fieldRoleNotePlaceholder: string;
  defaultModelOption: string;
  defaultEffortOption: string;
  noEffortOption: string;
  loadingModels: string;
  refreshModelsTitle: string;
  removeTargetAria: string;
  targetToggleAria: string;
  targetNumLabel: (n: number) => string;
  // Workers card
  workersTitle: string;
  workersSub: string;
  workersEmpty: string;
  resetAllWorkersBtn: string;
  openSubSessionBtn: string;
  resetContextBtn: string;
  resettingBtn: string;
  workerTurns: (n: number) => string;
  workerStatusIdle: string;
  workerStatusRunning: string;
  workerStatusError: string;
  workerResetToast: string;
  workerResetAllToast: (n: number) => string;
  justNow: string;
  minsAgo: (n: number) => string;
  hoursAgo: (n: number) => string;
  daysAgo: (n: number) => string;
}

const STAGE_COPY: Record<ExtrasLocale, StageCopy> = {
  'zh-CN': {
    pageTitle: '智能体协同调度',
    pageSub: '为已安装智能体挂载协同执行器，开启后自动生效，实时继承当前大脑权限并复用同会话上下文',
    enabledSummary: (enabled, total) => `已开启 ${enabled} / ${total} 个已安装智能体`,
    refreshBtn: '刷新状态',
    saving: '保存中…',
    saved: '已保存',
    saveFailed: '保存失败',
    retry: '重试',
    leftTitle: '已安装智能体',
    leftEmptyTitle: '暂未检测到已安装的智能体 CLI',
    leftEmptyDesc: '请先在设置中安装至少一个支持协同调度的智能体 CLI，再回来配置协同执行器。',
    leftOpenAgentsBtn: '前往管理智能体',
    loadingState: '正在加载协同调度状态…',
    loadErrorTitle: '无法连接本地调度服务',
    statusOn: '已开启',
    statusOff: '未开启',
    tierLabels: {
      'full-access': '全权限',
      'workspace-edit': '工作区编辑',
      ask: '询问确认',
      'read-only': '只读',
    },
    masterSwitchTitle: '启用协同调度',
    masterSwitchSub: '开启后自动生效：大脑思考规划后将主动调用下方执行器干活，关闭时零注入零调用。',
    triggerLabel: '调度方式',
    triggerBadge: '开启即主动派遣',
    triggerDesc: '开启后自动生效：大脑思考规划后将主动调用下方执行器干活，关闭时零注入零调用。也可在对话输入框右侧一键切换。',
    permLabel: '权限继承',
    permCurrentPrefix: '当前大脑：',
    permDesc: '自动继承当前大脑实时权限（全权限 → 全权限，工作区编辑 → 工作区编辑），子执行器永不越权。',
    reuseTitle: '同会话复用执行器',
    reuseSub: '同一对话内多次委派自动复用同一个执行器会话，保持高 Prompt Cache 命中率、不重复开新窗口。',
    timeoutTitle: '单次委派等待超时',
    timeoutSub: '超过等待时间后不中断子执行器，后台继续运行并返回子会话链接供查看。',
    customPromptTitle: '自定义派遣提示词（可选）',
    customPromptSub: '留空时使用内置默认策略；填写后将作为补充规则注入大脑协同策略，细化委派偏好与分工边界。',
    customPromptPlaceholder:
      '默认策略：大脑思考规划后，将具体的代码编写、批量修改与测试验证主动委派给下方执行器；纯问答或极简改动直接回答。你可补充专属规则，例如：“前端样式改动优先交给 Vibe，架构设计与最终验收由主模型完成”。',
    customPromptResetBtn: '恢复默认',
    customPromptCount: (len, max) => `${len} / ${max}`,
    targetsTitle: '执行器目标',
    targetsSub: '配置该大脑智能体开启协同后可主动调用的子执行器、模型、思考强度与擅长分工。',
    addTargetBtn: '添加执行器',
    addFirstTargetBtn: '添加第一个执行器',
    targetsEmptyTitle: '尚未添加执行器目标',
    targetsEmptyDesc: '示例：在 Antigravity 下添加 Mistral Vibe · DeepSeek，开启协同后思考规划完成即可主动派活写代码与跑测试。',
    uninstalledBanner: (names) => `部分已保存的执行器引用了未安装的 CLI（${names}），运行时将自动跳过。`,
    uninstalledBadge: '未安装',
    uninstalledOption: (id) => `${id}（未安装）`,
    fieldAlias: '别名',
    fieldAliasPlaceholder: '例如：Vibe 编码手',
    fieldAgent: '目标智能体 CLI',
    fieldModel: '模型',
    fieldEffort: '思考强度',
    fieldRoleNote: '分工说明（可选）',
    fieldRoleNotePlaceholder: '例如：快速写代码、批量修改与跑测试',
    defaultModelOption: '使用该 CLI 默认模型',
    defaultEffortOption: '默认强度',
    noEffortOption: '自动（无可调项）',
    loadingModels: '加载模型中…',
    refreshModelsTitle: '刷新该 CLI 模型目录',
    removeTargetAria: '删除该执行器目标',
    targetToggleAria: '启用或停用该执行器目标',
    targetNumLabel: (n) => `执行器 #${n}`,
    workersTitle: '复用中的执行器会话',
    workersSub: '当前大脑在活跃对话中已缓存的子执行器会话，可随时查看子会话详情或一键重置上下文。',
    workersEmpty: '当前智能体暂无复用中的执行器会话。大脑委派任务后，复用中的子会话会显示在这里。',
    resetAllWorkersBtn: '全部重置',
    openSubSessionBtn: '查看子会话',
    resetContextBtn: '重置上下文',
    resettingBtn: '重置中…',
    workerTurns: (n) => `已复用 ${n} 轮`,
    workerStatusIdle: '空闲',
    workerStatusRunning: '运行中',
    workerStatusError: '异常',
    workerResetToast: '已重置执行器上下文，下次委派将开启全新子会话',
    workerResetAllToast: (n) => `已重置 ${n} 个复用中的执行器会话`,
    justNow: '刚刚',
    minsAgo: (n) => `${n} 分钟前`,
    hoursAgo: (n) => `${n} 小时前`,
    daysAgo: (n) => `${n} 天前`,
  },
  en: {
    pageTitle: 'Agent Dispatch',
    pageSub: 'Attach worker CLIs to any installed agent — active immediately when ON with live permission inheritance & session reuse',
    enabledSummary: (enabled, total) => `${enabled} / ${total} installed agents enabled`,
    refreshBtn: 'Refresh',
    saving: 'Saving…',
    saved: 'Saved',
    saveFailed: 'Save failed',
    retry: 'Retry',
    leftTitle: 'Installed Agents',
    leftEmptyTitle: 'No installed agent CLIs detected',
    leftEmptyDesc: 'Install at least one supported CLI agent in Settings before configuring Agent Dispatch.',
    leftOpenAgentsBtn: 'Manage Agents',
    loadingState: 'Loading Agent Dispatch state…',
    loadErrorTitle: 'Failed to reach local dispatch service',
    statusOn: 'Enabled',
    statusOff: 'Off',
    tierLabels: {
      'full-access': 'Full Access',
      'workspace-edit': 'Workspace Edit',
      ask: 'Ask Approval',
      'read-only': 'Read Only',
    },
    masterSwitchTitle: 'Enable Agent Dispatch',
    masterSwitchSub: 'Active immediately when ON: the brain plans and proactively delegates work to the executors below; zero injection and zero calls when OFF.',
    triggerLabel: 'Dispatch Mode',
    triggerBadge: 'Active Dispatch',
    triggerDesc: 'Active immediately when ON: the brain plans and proactively delegates work to executors below; zero injection and zero calls when OFF. Toggle in 1 click from the Composer toolbar.',
    permLabel: 'Permission Inheritance',
    permCurrentPrefix: 'Current brain: ',
    permDesc: 'Workers automatically inherit the brain CLI’s live permission tier and can never escalate.',
    reuseTitle: 'Reuse Worker Session in Chat',
    reuseSub: 'Reuses the same worker session across turns for high Prompt Cache hit rate without spawning new windows.',
    timeoutTitle: 'Dispatch Wait Timeout',
    timeoutSub: 'On timeout, the worker keeps running in the background and returns its sub-session link.',
    customPromptTitle: 'Custom Dispatch Prompt (optional)',
    customPromptSub: 'Leave blank to use the built-in default policy. Any text entered here is appended as extra delegation rules for this brain CLI.',
    customPromptPlaceholder:
      'Built-in default: after planning, the brain proactively delegates concrete coding, batch edits, and test runs to the executors below; pure Q&A or trivial 1-liners are answered directly. Add custom rules here, e.g. "Send UI edits to Vibe and keep final review in the brain."',
    customPromptResetBtn: 'Reset to Default',
    customPromptCount: (len, max) => `${len} / ${max}`,
    targetsTitle: 'Executor Targets',
    targetsSub: 'Choose installed worker CLIs, models, reasoning effort, and role hints this brain agent can proactively delegate to.',
    addTargetBtn: 'Add Executor',
    addFirstTargetBtn: 'Add First Executor',
    targetsEmptyTitle: 'No executor targets configured',
    targetsEmptyDesc: 'Example: under Antigravity, add Mistral Vibe · DeepSeek so the brain plans first and proactively delegates coding and tests.',
    uninstalledBanner: (names) => `Some saved targets reference uninstalled CLIs (${names}) and will be skipped at runtime.`,
    uninstalledBadge: 'Uninstalled',
    uninstalledOption: (id) => `${id} (uninstalled)`,
    fieldAlias: 'Alias',
    fieldAliasPlaceholder: 'e.g. Vibe Coder',
    fieldAgent: 'Target CLI',
    fieldModel: 'Model',
    fieldEffort: 'Reasoning Effort',
    fieldRoleNote: 'Role Note (optional)',
    fieldRoleNotePlaceholder: 'e.g. Fast coding, batch edits & running tests',
    defaultModelOption: 'CLI Default Model',
    defaultEffortOption: 'Default effort',
    noEffortOption: 'Auto (N/A)',
    loadingModels: 'Loading models…',
    refreshModelsTitle: 'Refresh CLI model catalog',
    removeTargetAria: 'Remove executor target',
    targetToggleAria: 'Toggle executor target',
    targetNumLabel: (n) => `Executor #${n}`,
    workersTitle: 'Active Cached Worker Sessions',
    workersSub: 'Reused sub-sessions currently cached for this brain agent. Inspect or reset context anytime.',
    workersEmpty: 'No cached worker sessions for this agent yet. Reused sub-sessions appear here after delegation.',
    resetAllWorkersBtn: 'Reset All',
    openSubSessionBtn: 'View Sub-session',
    resetContextBtn: 'Reset Context',
    resettingBtn: 'Resetting…',
    workerTurns: (n) => `${n} turn${n === 1 ? '' : 's'}`,
    workerStatusIdle: 'Idle',
    workerStatusRunning: 'Running',
    workerStatusError: 'Error',
    workerResetToast: 'Worker context reset — next dispatch will start fresh',
    workerResetAllToast: (n) => `Reset ${n} cached worker session${n === 1 ? '' : 's'}`,
    justNow: 'just now',
    minsAgo: (n) => `${n}m ago`,
    hoursAgo: (n) => `${n}h ago`,
    daysAgo: (n) => `${n}d ago`,
  },
  ja: {
    pageTitle: 'エージェント連携',
    pageSub: 'インストール済みエージェントへ実行先 CLI を接続。オンで自動有効化・権限自動継承・セッション再利用',
    enabledSummary: (enabled, total) => `${enabled} / ${total} エージェント有効`,
    refreshBtn: '更新',
    saving: '保存中…',
    saved: '保存済み',
    saveFailed: '保存失敗',
    retry: '再試行',
    leftTitle: 'インストール済み',
    leftEmptyTitle: 'インストール済み CLI が見つかりません',
    leftEmptyDesc: '設定画面から対応 CLI を 1 つ以上インストールしてから構成してください。',
    leftOpenAgentsBtn: 'エージェント管理へ',
    loadingState: '連携設定を読み込み中…',
    loadErrorTitle: 'ローカル連携サービスに接続できません',
    statusOn: 'オン',
    statusOff: 'オフ',
    tierLabels: {
      'full-access': 'フル権限',
      'workspace-edit': 'ワークスペース編集',
      ask: '確認あり',
      'read-only': '読み取り専用',
    },
    masterSwitchTitle: 'エージェント連携を有効化',
    masterSwitchSub: 'オンで自動有効化：メイン側が思考・計画した後に下の実行先へ能動的に委譲します。オフ時は注入・呼出ともにゼロ。',
    triggerLabel: '動作方式',
    triggerBadge: 'オンで自動派遣',
    triggerDesc: 'オンで自動有効化：メイン側が設計・計画後に下の実行先へ能動的に作業を委譲します。オフ時はゼロ注入・ゼロ呼出。入力欄からもワンクリック切替可能。',
    permLabel: '権限継承',
    permCurrentPrefix: '現在の権限: ',
    permDesc: 'メイン側の現在権限をそのまま継承し、子エージェントが権限昇格することはありません。',
    reuseTitle: '同一会話でセッション再利用',
    reuseSub: '同じ会話内の委譲で子セッションを再利用し、Prompt Cache のヒット率を高く保ちます。',
    timeoutTitle: '委譲待機タイムアウト',
    timeoutSub: '時間超過時も子エージェントを停止せず継続実行し、子セッションのリンクを返します。',
    customPromptTitle: 'カスタム派遣プロンプト（任意）',
    customPromptSub: '空欄時は内蔵の既定ポリシーを使用します。入力すると追加ルールとしてメイン側の連携ポリシーに注入されます。',
    customPromptPlaceholder:
      '既定動作：メイン側が思考・計画した後に、具体的なコード実装・一括編集・テスト実行を下の実行先へ能動的に委譲します（単純な質問は直接回答）。独自ルールを追記できます。',
    customPromptResetBtn: '既定に戻す',
    customPromptCount: (len, max) => `${len} / ${max}`,
    targetsTitle: '実行先ターゲット',
    targetsSub: 'このエージェントが能動的に委譲できる CLI、モデル、思考強度、役割メモを設定します。',
    addTargetBtn: '実行先を追加',
    addFirstTargetBtn: '最初の実行先を追加',
    targetsEmptyTitle: '実行先がまだありません',
    targetsEmptyDesc: '例: Antigravity 配下に Mistral Vibe · DeepSeek を追加し、設計後に実装やテストを自動で委譲。',
    uninstalledBanner: (names) => `未インストールの CLI（${names}）を参照するターゲットは実行時にスキップされます。`,
    uninstalledBadge: '未導入',
    uninstalledOption: (id) => `${id}（未導入）`,
    fieldAlias: 'エイリアス',
    fieldAliasPlaceholder: '例: Vibe 実装役',
    fieldAgent: '実行 CLI',
    fieldModel: 'モデル',
    fieldEffort: '思考強度',
    fieldRoleNote: '役割メモ（任意）',
    fieldRoleNotePlaceholder: '例: 高速コーディング・一括編集・テスト実行',
    defaultModelOption: 'CLI 既定モデル',
    defaultEffortOption: '既定',
    noEffortOption: '自動（選択肢なし）',
    loadingModels: 'モデル読込中…',
    refreshModelsTitle: 'モデル一覧を更新',
    removeTargetAria: 'ターゲットを削除',
    targetToggleAria: 'ターゲットの有効/無効を切替',
    targetNumLabel: (n) => `ターゲット #${n}`,
    workersTitle: '再利用中の子セッション',
    workersSub: 'キャッシュ済みの子エージェントセッション。詳細確認やコンテキスト初期化が可能です。',
    workersEmpty: '再利用中の子セッションはまだありません。委譲後にここへ表示されます。',
    resetAllWorkersBtn: 'すべて初期化',
    openSubSessionBtn: '子セッションを開く',
    resetContextBtn: 'コンテキスト初期化',
    resettingBtn: '初期化中…',
    workerTurns: (n) => `${n} ターン`,
    workerStatusIdle: '待機中',
    workerStatusRunning: '実行中',
    workerStatusError: 'エラー',
    workerResetToast: '子セッションを初期化しました',
    workerResetAllToast: (n) => `${n} 件の子セッションを初期化しました`,
    justNow: 'たった今',
    minsAgo: (n) => `${n} 分前`,
    hoursAgo: (n) => `${n} 時間前`,
    daysAgo: (n) => `${n} 日前`,
  },
};

const AGENT_MONOGRAM: Record<string, { abbr: string; tone: string }> = {
  claude: { abbr: 'CL', tone: 'claude' },
  codex: { abbr: 'CX', tone: 'codex' },
  antigravity: { abbr: 'AG', tone: 'antigravity' },
  vibe: { abbr: 'VB', tone: 'vibe' },
  opencode: { abbr: 'OC', tone: 'opencode' },
  kimi: { abbr: 'KM', tone: 'kimi' },
  grok: { abbr: 'GK', tone: 'grok' },
  qwen: { abbr: 'QW', tone: 'qwen' },
  zcode: { abbr: 'ZC', tone: 'zcode' },
  codebuddy: { abbr: 'CB', tone: 'codebuddy' },
  pi: { abbr: 'PI', tone: 'pi' },
  dsh: { abbr: 'DS', tone: 'dsh' },
};

function getAgentBadgeMeta(agent: DispatchAgentOption): { abbr: string; tone: string } {
  const known = AGENT_MONOGRAM[agent.id];
  if (known) return known;
  const clean = (agent.label || agent.id).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return { abbr: (clean.slice(0, 2) || 'AI').padEnd(2, '·').slice(0, 2), tone: 'default' };
}

function tierToneClass(tier: PermissionTier): string {
  switch (tier) {
    case 'full-access':
      return 'is-full';
    case 'workspace-edit':
      return 'is-edit';
    case 'ask':
      return 'is-ask';
    case 'read-only':
      return 'is-ro';
    default:
      return 'is-ask';
  }
}

export function formatRelativeTime(ts: number, copy: StageCopy, now = Date.now()): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 60) return copy.justNow;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return copy.minsAgo(mins);
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return copy.hoursAgo(hrs);
  return copy.daysAgo(Math.floor(hrs / 24));
}

function RefreshIcon({ spinning = false, size = 13 }: { spinning?: boolean; size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={spinning ? 'kx-ico kx-spin' : 'kx-ico'}
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

function PlusIcon({ size = 13 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="kx-ico"
      aria-hidden="true"
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function TrashIcon({ size = 13 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="kx-ico"
      aria-hidden="true"
    >
      <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    </svg>
  );
}

function ShieldIcon({ size = 13 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="kx-ico"
      aria-hidden="true"
    >
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  );
}

function SparkIcon({ size = 13 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="kx-ico"
      aria-hidden="true"
    >
      <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z" />
    </svg>
  );
}

function ExternalSessionIcon({ size = 12 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="kx-ico"
      aria-hidden="true"
    >
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <path d="M15 3h6v6M10 14 21 3" />
    </svg>
  );
}

function consumeWindowDispatchFocus(): string | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as { __kitsuneDispatchFocus?: string | null };
  const val = typeof win.__kitsuneDispatchFocus === 'string' && win.__kitsuneDispatchFocus.trim()
    ? win.__kitsuneDispatchFocus.trim()
    : null;
  if (val) win.__kitsuneDispatchFocus = null;
  return val;
}

export function AgentDispatchStage({
  locale,
  toast,
  BrandIcon,
  onOpenSettings,
  onOpenSession,
}: AgentDispatchStageProps): React.ReactElement {
  const loc = normalizeLocale(locale);
  const copy = STAGE_COPY[loc];

  const [snap, setSnap] = useState<AgentDispatchStoreSnapshot>(() => agentDispatchStore.getSnapshot());
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(() => consumeWindowDispatchFocus());
  const [draftConfig, setDraftConfig] = useState<CliDispatchConfig | null>(null);
  const [savePhase, setSavePhase] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [catalogs, setCatalogs] = useState<Record<string, DispatchCatalogResponse>>({});
  const [catalogLoading, setCatalogLoading] = useState<Record<string, boolean>>({});
  const [resettingKeys, setResettingKeys] = useState<Record<string, boolean>>({});

  const pendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPayloadRef = useRef<{ agentId: string; config: CliDispatchConfig } | null>(null);
  const savedBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveSeqRef = useRef(0);
  const draftAgentRef = useRef<string | null>(null);

  // Subscribe to shared store and fetch fresh state on mount
  useEffect(() => {
    const off = agentDispatchStore.subscribe(() => {
      setSnap(agentDispatchStore.getSnapshot());
    });
    setSnap(agentDispatchStore.getSnapshot());
    void agentDispatchStore.load(true).catch(() => {});
    return off;
  }, []);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (pendingTimerRef.current) clearTimeout(pendingTimerRef.current);
      if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current);
    };
  }, []);

  const state: DispatchStateResponse | null = snap.state;
  const installedAgents = useMemo<DispatchAgentOption[]>(
    () => (state?.agents ?? []).filter((a) => a.installed && a.runnable),
    [state],
  );
  const installedMap = useMemo(() => {
    const m = new Map<string, DispatchAgentOption>();
    for (const a of installedAgents) m.set(a.id, a);
    return m;
  }, [installedAgents]);

  // Persist helper (latest-wins sequence guard)
  const commitSave = useCallback(
    async (agentId: string, cfg: CliDispatchConfig) => {
      if (pendingTimerRef.current) {
        clearTimeout(pendingTimerRef.current);
        pendingTimerRef.current = null;
      }
      pendingPayloadRef.current = null;
      const seq = ++saveSeqRef.current;
      setSavePhase('saving');
      setSaveError(null);
      try {
        await agentDispatchStore.saveAgentConfig(agentId, cfg);
        if (saveSeqRef.current === seq) {
          setSavePhase('saved');
          if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current);
          savedBadgeTimerRef.current = setTimeout(() => {
            setSavePhase((cur) => (cur === 'saved' ? 'idle' : cur));
          }, 2200);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (saveSeqRef.current === seq) {
          setSavePhase('error');
          setSaveError(msg);
          toast?.(`${copy.saveFailed}: ${msg}`, false);
        }
      }
    },
    [copy.saveFailed, toast],
  );

  const flushPendingSave = useCallback(() => {
    if (pendingPayloadRef.current) {
      const { agentId, config } = pendingPayloadRef.current;
      void commitSave(agentId, config);
    }
  }, [commitSave]);

  // Listen for hot navigation events (`kitsune:dispatch-open`) from Composer Picker
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handler = (ev: Event) => {
      const custom = ev as CustomEvent<{ agentId?: string | null }>;
      const nextId = typeof custom.detail?.agentId === 'string' ? custom.detail.agentId.trim() : '';
      consumeWindowDispatchFocus();
      if (nextId) {
        flushPendingSave();
        setSelectedAgentId(nextId);
      }
      void agentDispatchStore.load(true).catch(() => {});
    };
    window.addEventListener('kitsune:dispatch-open', handler);
    return () => window.removeEventListener('kitsune:dispatch-open', handler);
  }, [flushPendingSave]);

  // Resolve effective selected Brain CLI (prefer focused -> enabled -> first installed)
  const effectiveAgentId = useMemo<string | null>(() => {
    if (installedAgents.length === 0) return null;
    if (selectedAgentId && installedMap.has(selectedAgentId)) return selectedAgentId;
    const firstEnabled = installedAgents.find((a) => state?.config?.byAgent?.[a.id]?.enabled);
    return firstEnabled?.id ?? installedAgents[0].id;
  }, [installedAgents, installedMap, selectedAgentId, state]);

  // Sync draftConfig whenever effectiveAgentId changes or initial state arrives
  useEffect(() => {
    if (!effectiveAgentId) {
      draftAgentRef.current = null;
      setDraftConfig(null);
      return;
    }
    const storeCfg = getCliDispatchConfig(state, effectiveAgentId);
    if (draftAgentRef.current !== effectiveAgentId || !pendingPayloadRef.current) {
      draftAgentRef.current = effectiveAgentId;
      setDraftConfig(storeCfg);
    }
  }, [effectiveAgentId, state]);

  const selectedAgent = effectiveAgentId ? installedMap.get(effectiveAgentId) ?? null : null;
  const activeConfig: CliDispatchConfig =
    draftConfig ?? (effectiveAgentId ? getCliDispatchConfig(state, effectiveAgentId) : createDefaultCliDispatchConfig());

  const scheduleSave = useCallback(
    (agentId: string, nextCfg: CliDispatchConfig, immediate: boolean) => {
      setDraftConfig(nextCfg);
      if (immediate) {
        void commitSave(agentId, nextCfg);
        return;
      }
      pendingPayloadRef.current = { agentId, config: nextCfg };
      if (pendingTimerRef.current) clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = setTimeout(() => {
        if (pendingPayloadRef.current) {
          const p = pendingPayloadRef.current;
          void commitSave(p.agentId, p.config);
        }
      }, 480);
    },
    [commitSave],
  );

  // Lazy model catalog loader per target CLI
  const ensureCatalog = useCallback(async (agentId: string, refresh = false) => {
    const clean = agentId.trim();
    if (!clean) return;
    if (!refresh) {
      const cached = agentDispatchStore.getCachedModels(clean);
      if (cached) {
        setCatalogs((prev) => (prev[clean] === cached ? prev : { ...prev, [clean]: cached }));
        return;
      }
    }
    setCatalogLoading((prev) => ({ ...prev, [clean]: true }));
    try {
      const catalog = await agentDispatchStore.loadModels(clean, refresh);
      setCatalogs((prev) => ({ ...prev, [clean]: catalog }));
    } catch {
      // Keep UI responsive; user can click inline refresh to retry
    } finally {
      setCatalogLoading((prev) => ({ ...prev, [clean]: false }));
    }
  }, []);

  // Preload catalogs for all installed target CLIs configured on the selected Brain CLI
  useEffect(() => {
    const targetAgents = new Set<string>();
    for (const t of activeConfig.targets) {
      if (t.agent && installedMap.has(t.agent)) {
        targetAgents.add(t.agent);
      }
    }
    for (const agentId of targetAgents) {
      void ensureCatalog(agentId, false);
    }
  }, [activeConfig.targets, ensureCatalog, installedMap]);

  const handleSelectBrain = (agentId: string) => {
    if (agentId === effectiveAgentId) return;
    flushPendingSave();
    setSavePhase('idle');
    setSaveError(null);
    setSelectedAgentId(agentId);
  };

  const handleRefreshAll = async () => {
    flushPendingSave();
    try {
      await agentDispatchStore.load(true);
      const agentsToRefresh = new Set(
        activeConfig.targets.map((t) => t.agent).filter((id) => installedMap.has(id)),
      );
      await Promise.all([...agentsToRefresh].map((id) => ensureCatalog(id, true)));
    } catch {
      // error reflected in snap.error
    }
  };

  // Config mutation helpers
  const patchConfig = (patch: Partial<CliDispatchConfig>, immediate = true) => {
    if (!effectiveAgentId) return;
    const next: CliDispatchConfig = { ...activeConfig, ...patch, triggerMode: 'active' };
    scheduleSave(effectiveAgentId, next, immediate);
  };

  const handleAddTarget = () => {
    if (!effectiveAgentId) return;
    const nextTarget = createNewDispatchTarget(installedAgents, activeConfig.targets, effectiveAgentId);
    const nextTargets = [...activeConfig.targets, nextTarget];
    patchConfig({ targets: nextTargets }, true);
    if (installedMap.has(nextTarget.agent)) {
      void ensureCatalog(nextTarget.agent, false);
    }
  };

  const handleUpdateTarget = (targetId: string, patch: Partial<DispatchTargetConfig>, immediate: boolean) => {
    if (!effectiveAgentId) return;
    const nextTargets = activeConfig.targets.map((t) => {
      if (t.id !== targetId) return t;
      return { ...t, ...patch };
    });
    patchConfig({ targets: nextTargets }, immediate);
  };

  const handleChangeTargetAgent = (target: DispatchTargetConfig, newAgentId: string) => {
    const oldLabel = installedMap.get(target.agent)?.label ?? target.agent;
    const newLabel = installedMap.get(newAgentId)?.label ?? newAgentId;
    const shouldUpdateAlias = !target.alias.trim() || target.alias.trim() === oldLabel;
    handleUpdateTarget(
      target.id,
      {
        agent: newAgentId,
        model: null,
        effort: null,
        ...(shouldUpdateAlias ? { alias: newLabel } : {}),
      },
      true,
    );
    if (installedMap.has(newAgentId)) {
      void ensureCatalog(newAgentId, false);
    }
  };

  const handleChangeTargetModel = (target: DispatchTargetConfig, nextModelRaw: string) => {
    const nextModel = nextModelRaw.trim() || null;
    const cat = catalogs[target.agent] ?? agentDispatchStore.getCachedModels(target.agent);
    const nextEfforts = resolveTargetEfforts(cat, nextModel);
    const keepEffort = target.effort && nextEfforts.some((e) => e.id === target.effort) ? target.effort : null;
    handleUpdateTarget(target.id, { model: nextModel, effort: keepEffort }, true);
  };

  const handleRemoveTarget = (targetId: string) => {
    if (!effectiveAgentId) return;
    const nextTargets = activeConfig.targets.filter((t) => t.id !== targetId);
    patchConfig({ targets: nextTargets }, true);
  };

  // Workers for selected Brain CLI
  const brainWorkers = useMemo<DispatchWorkerBinding[]>(() => {
    if (!effectiveAgentId || !state) return [];
    return state.workers
      .filter((w) => w.parentAgent === effectiveAgentId)
      .slice()
      .sort((a, b) => (b.lastUsedAt || b.createdAt) - (a.lastUsedAt || a.createdAt));
  }, [effectiveAgentId, state]);

  const handleResetWorker = async (worker: DispatchWorkerBinding) => {
    setResettingKeys((prev) => ({ ...prev, [worker.workerSessionKey]: true }));
    try {
      await agentDispatchStore.resetWorker({ workerSessionKey: worker.workerSessionKey });
      toast?.(copy.workerResetToast, true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast?.(msg, false);
    } finally {
      setResettingKeys((prev) => ({ ...prev, [worker.workerSessionKey]: false }));
    }
  };

  const handleResetAllBrainWorkers = async () => {
    if (!brainWorkers.length) return;
    const allKey = '__all__';
    setResettingKeys((prev) => ({ ...prev, [allKey]: true }));
    try {
      let totalRemoved = 0;
      const parentKeys = [...new Set(brainWorkers.map((w) => w.parentSessionKey).filter(Boolean))];
      for (const pk of parentKeys) {
        const res = await agentDispatchStore.resetWorker({ parentSessionKey: pk });
        totalRemoved += res.removed;
      }
      // Fallback if any worker lacked parentSessionKey
      if (parentKeys.length === 0) {
        for (const w of brainWorkers) {
          const res = await agentDispatchStore.resetWorker({ workerSessionKey: w.workerSessionKey });
          totalRemoved += res.removed;
        }
      }
      toast?.(copy.workerResetAllToast(totalRemoved || brainWorkers.length), true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast?.(msg, false);
    } finally {
      setResettingKeys((prev) => ({ ...prev, [allKey]: false }));
    }
  };

  const uninstalledInCurrent = useMemo(() => {
    const missing = new Set<string>();
    for (const t of activeConfig.targets) {
      if (t.agent && !installedMap.has(t.agent)) missing.add(t.agent);
    }
    return [...missing];
  }, [activeConfig.targets, installedMap]);

  const enabledAgentCount = useMemo(() => {
    if (!state) return 0;
    return installedAgents.reduce((acc, a) => acc + (state.config.byAgent[a.id]?.enabled ? 1 : 0), 0);
  }, [installedAgents, state]);

  return (
    <div className="ad-stage" data-kitsune-dispatch-stage="">
      {/* Native Top Drag-Region Header */}
      <header className="mx-lent-head drag-region ad-head">
        <div className="ad-head-inner">
          <div className="ad-head-l">
            <span className="ad-head-emblem" aria-hidden="true">
              <DispatchRouteIcon size={17} />
            </span>
            <div className="ad-head-copy">
              <h2 className="mx-col-title ad-head-title">{copy.pageTitle}</h2>
              <p className="ad-head-sub">{copy.pageSub}</p>
            </div>
          </div>

          <div className="ad-head-r no-drag">
            {savePhase === 'saving' && (
              <span className="kx-status-pill is-info ad-save-pill">
                <span className="kx-spinner kx-spinner-xs" aria-hidden="true" />
                {copy.saving}
              </span>
            )}
            {savePhase === 'saved' && <span className="kx-saved-pill ad-save-pill">{copy.saved}</span>}
            {savePhase === 'error' && (
              <button
                type="button"
                className="kx-status-pill is-err ad-save-pill"
                title={saveError ?? copy.saveFailed}
                onClick={() => effectiveAgentId && void commitSave(effectiveAgentId, activeConfig)}
              >
                {copy.saveFailed} · {copy.retry}
              </button>
            )}

            {state && (
              <span
                className={`kx-status-pill ${enabledAgentCount > 0 ? 'is-ok' : 'is-muted'}`}
                data-dispatch-summary-pill=""
              >
                {copy.enabledSummary(enabledAgentCount, installedAgents.length)}
              </span>
            )}

            <button
              type="button"
              className="kx-icon-btn ad-refresh-btn"
              title={copy.refreshBtn}
              aria-label={copy.refreshBtn}
              disabled={snap.loading}
              onClick={() => void handleRefreshAll()}
            >
              <RefreshIcon spinning={snap.loading} size={14} />
            </button>
          </div>
        </div>
      </header>

      {/* Main Scrollable Stage Body */}
      <div className="mx-lent-body ad-body">
        {snap.loading && !state ? (
          <div className="ad-center-state" role="status">
            <span className="kx-spinner kx-spinner-md" aria-hidden="true" />
            <span>{copy.loadingState}</span>
          </div>
        ) : snap.error && !state ? (
          <div className="ms-empty-panel ad-error-panel" role="alert">
            <div className="ms-empty-title">{copy.loadErrorTitle}</div>
            <div className="ms-empty-desc">{snap.error}</div>
            <button
              type="button"
              className="kx-btn kx-btn-sm kx-btn-secondary"
              onClick={() => void agentDispatchStore.load(true).catch(() => {})}
            >
              {copy.retry}
            </button>
          </div>
        ) : installedAgents.length === 0 ? (
          <div className="ms-empty-panel ad-empty-stage">
            <span className="ad-empty-emblem" aria-hidden="true">
              <DispatchRouteIcon size={22} />
            </span>
            <div className="ms-empty-title">{copy.leftEmptyTitle}</div>
            <div className="ms-empty-desc">{copy.leftEmptyDesc}</div>
            {onOpenSettings && (
              <button
                type="button"
                className="kx-btn kx-btn-sm kx-btn-primary"
                onClick={() => onOpenSettings('agents')}
              >
                {copy.leftOpenAgentsBtn}
              </button>
            )}
          </div>
        ) : (
          <div className="ad-shell">
            {/* Left Column: Installed CLIs Navigation */}
            <aside className="ad-nav" aria-label={copy.leftTitle}>
              <div className="ad-nav-hd">
                <span className="ad-nav-title">{copy.leftTitle}</span>
                <span className="ad-nav-count">{installedAgents.length}</span>
              </div>
              <div className="ad-nav-list" role="listbox" aria-label={copy.leftTitle}>
                {installedAgents.map((agent) => {
                  const cfg = state?.config?.byAgent?.[agent.id];
                  const isSelected = agent.id === effectiveAgentId;
                  const isOn = Boolean(cfg?.enabled);
                  const activeTargetsCount = (cfg?.targets ?? []).filter(
                    (t) => t.enabled && installedMap.has(t.agent),
                  ).length;
                  const badgeMeta = getAgentBadgeMeta(agent);
                  return (
                    <button
                      key={agent.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-dispatch-cli={agent.id}
                      className={`ad-cli-item${isSelected ? ' is-selected' : ''}${isOn ? ' is-enabled' : ''}`}
                      onClick={() => handleSelectBrain(agent.id)}
                    >
                      {BrandIcon ? (
                        <span className="ad-brand-box" aria-hidden="true">
                          <BrandIcon brand={agent.id} size={18} />
                        </span>
                      ) : (
                        <span className={`ad-monogram is-${badgeMeta.tone}`} aria-hidden="true">
                          {badgeMeta.abbr}
                        </span>
                      )}
                      <span className="ad-cli-main">
                        <span className="ad-cli-name">{agent.label}</span>
                        <span className="ad-cli-meta">
                          <span className={`ad-tier-chip ${tierToneClass(agent.currentPermissionTier)}`}>
                            {copy.tierLabels[agent.currentPermissionTier]}
                          </span>
                        </span>
                      </span>
                      <span className="ad-cli-trail">
                        {isOn && activeTargetsCount > 0 && (
                          <span className="ad-cli-count">{activeTargetsCount}</span>
                        )}
                        <span
                          className={`ad-cli-dot${isOn ? (activeTargetsCount > 0 ? ' is-on' : ' is-warn') : ''}`}
                          title={isOn ? copy.statusOn : copy.statusOff}
                        />
                      </span>
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Right Column: Selected Brain CLI Configuration */}
            {selectedAgent && (
              <section className="ad-detail" data-dispatch-selected-agent={selectedAgent.id}>
                {/* Card 1: Master Switch, Trigger Mode, Permission Inheritance, Session Reuse & Timeout */}
                <div className="kx-card ad-card">
                  <div className="ad-brain-hd">
                    <div className="ad-brain-hd-l">
                      {BrandIcon ? (
                        <span className="ad-brand-box is-lg" aria-hidden="true">
                          <BrandIcon brand={selectedAgent.id} size={22} />
                        </span>
                      ) : (
                        <span className={`ad-monogram is-lg is-${getAgentBadgeMeta(selectedAgent).tone}`} aria-hidden="true">
                          {getAgentBadgeMeta(selectedAgent).abbr}
                        </span>
                      )}
                      <div className="ad-brain-copy">
                        <div className="ad-brain-title-row">
                          <h3 className="ad-brain-title">{selectedAgent.label}</h3>
                          <span className={`kx-status-pill ${activeConfig.enabled ? 'is-ok' : 'is-muted'}`}>
                            {activeConfig.enabled ? copy.statusOn : copy.statusOff}
                          </span>
                        </div>
                        <p className="ad-brain-sub">{copy.masterSwitchSub}</p>
                      </div>
                    </div>

                    <div className="ad-brain-hd-r">
                      <label className="ad-master-toggle-label" htmlFor="ad-master-switch">
                        {copy.masterSwitchTitle}
                      </label>
                      <button
                        id="ad-master-switch"
                        type="button"
                        role="switch"
                        aria-checked={activeConfig.enabled}
                        data-dispatch-master-switch={selectedAgent.id}
                        className={`kx-switch${activeConfig.enabled ? ' is-on' : ''}`}
                        onClick={() => patchConfig({ enabled: !activeConfig.enabled }, true)}
                      >
                        <span className="kx-switch-thumb" />
                      </button>
                    </div>
                  </div>

                  {/* Trigger Mode + Live Permission Inheritance Readout */}
                  <div className="ad-info-grid">
                    <div className="ad-info-box">
                      <div className="ad-info-top">
                        <span className="ad-info-lbl">
                          <SparkIcon size={13} />
                          <span>{copy.triggerLabel}</span>
                        </span>
                        <span className="kx-status-pill is-info">{copy.triggerBadge}</span>
                      </div>
                      <p className="ad-info-desc">{copy.triggerDesc}</p>
                    </div>

                    <div className="ad-info-box">
                      <div className="ad-info-top">
                        <span className="ad-info-lbl">
                          <ShieldIcon size={13} />
                          <span>{copy.permLabel}</span>
                        </span>
                        <span
                          className={`ad-tier-chip is-md ${tierToneClass(selectedAgent.currentPermissionTier)}`}
                          data-dispatch-brain-tier={selectedAgent.currentPermissionTier}
                        >
                          {copy.permCurrentPrefix}
                          {copy.tierLabels[selectedAgent.currentPermissionTier]}
                        </span>
                      </div>
                      <p className="ad-info-desc">{copy.permDesc}</p>
                    </div>
                  </div>

                  {/* Session Reuse + Timeout Presets */}
                  <div className="kx-card-rows">
                    <div className="kx-row">
                      <div className="kx-row-copy">
                        <div className="kx-row-title">{copy.reuseTitle}</div>
                        <div className="kx-row-sub">{copy.reuseSub}</div>
                      </div>
                      <div className="kx-row-ctrl">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={activeConfig.reuseSession}
                          aria-label={copy.reuseTitle}
                          data-dispatch-reuse-switch=""
                          className={`kx-switch${activeConfig.reuseSession ? ' is-on' : ''}`}
                          onClick={() => patchConfig({ reuseSession: !activeConfig.reuseSession }, true)}
                        >
                          <span className="kx-switch-thumb" />
                        </button>
                      </div>
                    </div>

                    <div className="kx-row">
                      <div className="kx-row-copy">
                        <div className="kx-row-title">{copy.timeoutTitle}</div>
                        <div className="kx-row-sub">{copy.timeoutSub}</div>
                      </div>
                      <div className="kx-row-ctrl">
                        <div className="ad-seg" role="radiogroup" aria-label={copy.timeoutTitle}>
                          {DISPATCH_TIMEOUT_PRESETS.map((sec) => {
                            const active = activeConfig.timeoutSec === sec;
                            return (
                              <button
                                key={sec}
                                type="button"
                                role="radio"
                                aria-checked={active}
                                data-dispatch-timeout={sec}
                                className={`ad-seg-btn${active ? ' is-active' : ''}`}
                                onClick={() => patchConfig({ timeoutSec: sec }, true)}
                              >
                                {sec}s
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    {/* Optional Custom Dispatch Prompt */}
                    <div className="kx-row-block ad-prompt-block">
                      <div className="ad-prompt-hd">
                        <div className="kx-row-copy">
                          <div className="kx-row-title">{copy.customPromptTitle}</div>
                          <div className="kx-row-sub">{copy.customPromptSub}</div>
                        </div>
                        <div className="ad-prompt-acts">
                          <span className="ad-prompt-count" data-dispatch-custom-prompt-count="">
                            {copy.customPromptCount(activeConfig.customPrompt.length, MAX_DISPATCH_CUSTOM_PROMPT_CHARS)}
                          </span>
                          {activeConfig.customPrompt.length > 0 && (
                            <button
                              type="button"
                              className="kx-btn kx-btn-sm kx-btn-ghost ad-prompt-reset"
                              data-dispatch-custom-prompt-reset=""
                              onClick={() => patchConfig({ customPrompt: '' }, true)}
                            >
                              {copy.customPromptResetBtn}
                            </button>
                          )}
                        </div>
                      </div>
                      <textarea
                        className="kx-input ad-textarea"
                        data-dispatch-custom-prompt=""
                        rows={3}
                        maxLength={MAX_DISPATCH_CUSTOM_PROMPT_CHARS}
                        value={activeConfig.customPrompt}
                        placeholder={copy.customPromptPlaceholder}
                        onChange={(ev) =>
                          patchConfig(
                            { customPrompt: ev.target.value.slice(0, MAX_DISPATCH_CUSTOM_PROMPT_CHARS) },
                            false,
                          )
                        }
                        onBlur={flushPendingSave}
                      />
                    </div>
                  </div>
                </div>

                {/* Card 2: Executor Targets List */}
                <div className="kx-card ad-card">
                  <div className="kx-card-hd">
                    <div className="kx-card-hd-l">
                      <div className="ad-sec-title-line">
                        <h3 className="kx-card-title">{copy.targetsTitle}</h3>
                        <span className="ad-sec-count">{activeConfig.targets.length}</span>
                      </div>
                      <p className="kx-card-desc">{copy.targetsSub}</p>
                    </div>
                    <div className="kx-card-hd-r">
                      <button
                        type="button"
                        className="kx-btn kx-btn-sm kx-btn-primary"
                        data-dispatch-add-target=""
                        onClick={handleAddTarget}
                      >
                        <PlusIcon size={13} />
                        <span>{copy.addTargetBtn}</span>
                      </button>
                    </div>
                  </div>

                  {uninstalledInCurrent.length > 0 && (
                    <div className="ad-warn-banner" role="status">
                      {copy.uninstalledBanner(uninstalledInCurrent.join(', '))}
                    </div>
                  )}

                  {activeConfig.targets.length === 0 ? (
                    <div className="ad-empty-targets">
                      <div className="ad-empty-targets-title">{copy.targetsEmptyTitle}</div>
                      <div className="ad-empty-targets-desc">{copy.targetsEmptyDesc}</div>
                      <button
                        type="button"
                        className="kx-btn kx-btn-sm kx-btn-secondary"
                        onClick={handleAddTarget}
                      >
                        <PlusIcon size={13} />
                        <span>{copy.addFirstTargetBtn}</span>
                      </button>
                    </div>
                  ) : (
                    <div className="ad-target-list">
                      {activeConfig.targets.map((target, idx) => {
                        const isInstalled = installedMap.has(target.agent);
                        const cat = catalogs[target.agent] ?? agentDispatchStore.getCachedModels(target.agent);
                        const isLoadingCat = Boolean(catalogLoading[target.agent]);
                        const models = cat?.models ?? [];
                        const hasSavedModelInList = !target.model || models.some((m) => m.id === target.model);
                        const efforts = resolveTargetEfforts(cat, target.model);
                        const hasSavedEffortInList = !target.effort || efforts.some((e) => e.id === target.effort);

                        return (
                          <div
                            key={target.id}
                            data-dispatch-target={target.id}
                            className={`ad-target-card${!target.enabled ? ' is-disabled' : ''}${!isInstalled ? ' is-uninstalled' : ''}`}
                          >
                            <div className="ad-target-hd">
                              <div className="ad-target-hd-l">
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={target.enabled}
                                  aria-label={copy.targetToggleAria}
                                  className={`kx-switch ad-switch-sm${target.enabled ? ' is-on' : ''}`}
                                  onClick={() => handleUpdateTarget(target.id, { enabled: !target.enabled }, true)}
                                >
                                  <span className="kx-switch-thumb" />
                                </button>
                                {BrandIcon && (
                                  <span className="ad-brand-inline" aria-hidden="true">
                                    <BrandIcon brand={target.agent} size={15} />
                                  </span>
                                )}
                                <span className="ad-target-idx">{copy.targetNumLabel(idx + 1)}</span>
                                {!isInstalled && (
                                  <span className="kx-status-pill is-muted">{copy.uninstalledBadge}</span>
                                )}
                              </div>

                              <button
                                type="button"
                                className="kx-icon-btn ad-icon-danger"
                                title={copy.removeTargetAria}
                                aria-label={copy.removeTargetAria}
                                onClick={() => handleRemoveTarget(target.id)}
                              >
                                <TrashIcon size={13} />
                              </button>
                            </div>

                            <div className="ad-target-grid">
                              {/* Alias */}
                              <label className="ad-field">
                                <span className="ad-field-lbl">{copy.fieldAlias}</span>
                                <input
                                  type="text"
                                  className="kx-input ad-input"
                                  value={target.alias}
                                  placeholder={copy.fieldAliasPlaceholder}
                                  onChange={(ev) => handleUpdateTarget(target.id, { alias: ev.target.value }, false)}
                                  onBlur={flushPendingSave}
                                />
                              </label>

                              {/* Target CLI */}
                              <label className="ad-field">
                                <span className="ad-field-lbl">{copy.fieldAgent}</span>
                                <select
                                  className="kx-select ad-select"
                                  value={target.agent}
                                  onChange={(ev) => handleChangeTargetAgent(target, ev.target.value)}
                                >
                                  {!isInstalled && (
                                    <option value={target.agent}>{copy.uninstalledOption(target.agent)}</option>
                                  )}
                                  {installedAgents.map((opt) => (
                                    <option key={opt.id} value={opt.id}>
                                      {opt.label}
                                    </option>
                                  ))}
                                </select>
                              </label>

                              {/* Model + Inline Refresh */}
                              <div className="ad-field">
                                <span className="ad-field-lbl">{copy.fieldModel}</span>
                                <div className="ad-model-wrap">
                                  <select
                                    className="kx-select ad-select"
                                    value={target.model ?? ''}
                                    disabled={!isInstalled}
                                    aria-label={copy.fieldModel}
                                    onChange={(ev) => handleChangeTargetModel(target, ev.target.value)}
                                  >
                                    <option value="">
                                      {isLoadingCat && models.length === 0 ? copy.loadingModels : copy.defaultModelOption}
                                    </option>
                                    {!hasSavedModelInList && target.model && (
                                      <option value={target.model}>{target.model}</option>
                                    )}
                                    {models.map((m) => (
                                      <option key={m.id} value={m.id}>
                                        {m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id}
                                      </option>
                                    ))}
                                  </select>
                                  <button
                                    type="button"
                                    className="kx-icon-btn ad-inline-refresh"
                                    title={copy.refreshModelsTitle}
                                    aria-label={copy.refreshModelsTitle}
                                    disabled={!isInstalled || isLoadingCat}
                                    onClick={() => void ensureCatalog(target.agent, true)}
                                  >
                                    <RefreshIcon spinning={isLoadingCat} size={12} />
                                  </button>
                                </div>
                              </div>

                              {/* Reasoning Effort */}
                              <label className="ad-field">
                                <span className="ad-field-lbl">{copy.fieldEffort}</span>
                                <select
                                  className="kx-select ad-select"
                                  value={target.effort ?? ''}
                                  disabled={!isInstalled || (efforts.length === 0 && !target.effort)}
                                  onChange={(ev) =>
                                    handleUpdateTarget(target.id, { effort: ev.target.value.trim() || null }, true)
                                  }
                                >
                                  <option value="">
                                    {efforts.length > 0 ? copy.defaultEffortOption : copy.noEffortOption}
                                  </option>
                                  {!hasSavedEffortInList && target.effort && (
                                    <option value={target.effort}>{target.effort}</option>
                                  )}
                                  {efforts.map((eff) => (
                                    <option key={eff.id} value={eff.id}>
                                      {eff.label}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            </div>

                            {/* Role Note */}
                            <label className="ad-field ad-field-full">
                              <span className="ad-field-lbl">{copy.fieldRoleNote}</span>
                              <input
                                type="text"
                                className="kx-input ad-input"
                                value={target.roleNote}
                                placeholder={copy.fieldRoleNotePlaceholder}
                                onChange={(ev) => handleUpdateTarget(target.id, { roleNote: ev.target.value }, false)}
                                onBlur={flushPendingSave}
                              />
                            </label>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Card 3: Active Cached Workers */}
                <div className="kx-card ad-card">
                  <div className="kx-card-hd">
                    <div className="kx-card-hd-l">
                      <div className="ad-sec-title-line">
                        <h3 className="kx-card-title">{copy.workersTitle}</h3>
                        <span className="ad-sec-count">{brainWorkers.length}</span>
                      </div>
                      <p className="kx-card-desc">{copy.workersSub}</p>
                    </div>
                    {brainWorkers.length >= 2 && (
                      <div className="kx-card-hd-r">
                        <button
                          type="button"
                          className="kx-btn kx-btn-sm kx-btn-ghost"
                          disabled={Boolean(resettingKeys.__all__)}
                          onClick={() => void handleResetAllBrainWorkers()}
                        >
                          {resettingKeys.__all__ ? copy.resettingBtn : copy.resetAllWorkersBtn}
                        </button>
                      </div>
                    )}
                  </div>

                  {brainWorkers.length === 0 ? (
                    <div className="ad-workers-empty">{copy.workersEmpty}</div>
                  ) : (
                    <div className="ad-worker-list">
                      {brainWorkers.map((worker) => {
                        const isResetting = Boolean(resettingKeys[worker.workerSessionKey]);
                        const workerCliLabel = installedMap.get(worker.workerAgent)?.label ?? worker.workerAgent;
                        const statusLabel =
                          worker.status === 'running'
                            ? copy.workerStatusRunning
                            : worker.status === 'error'
                              ? copy.workerStatusError
                              : copy.workerStatusIdle;
                        const relTime = formatRelativeTime(worker.lastUsedAt || worker.createdAt, copy);

                        return (
                          <div
                            key={worker.workerSessionKey}
                            className="ad-worker-row"
                            data-dispatch-worker={worker.workerSessionKey}
                          >
                            <div className="ad-worker-main">
                              <div className="ad-worker-top">
                                <span
                                  className={`ad-worker-dot is-${worker.status}`}
                                  title={statusLabel}
                                  aria-label={statusLabel}
                                />
                                {BrandIcon && (
                                  <span className="ad-brand-inline" aria-hidden="true">
                                    <BrandIcon brand={worker.workerAgent} size={14} />
                                  </span>
                                )}
                                <span className="ad-worker-alias">{worker.targetAlias || workerCliLabel}</span>
                                <span className="ad-worker-cli">{workerCliLabel}</span>
                                {worker.workerModel && (
                                  <span className="ad-worker-model kx-mono">{worker.workerModel}</span>
                                )}
                                <span className={`ad-tier-chip ${tierToneClass(worker.inheritedTier)}`}>
                                  {copy.tierLabels[worker.inheritedTier]}
                                </span>
                              </div>
                              <div className="ad-worker-meta">
                                <span>{copy.workerTurns(worker.turns)}</span>
                                {relTime && (
                                  <>
                                    <span className="kx-sub-sep">·</span>
                                    <span>{relTime}</span>
                                  </>
                                )}
                                <span className="kx-sub-sep">·</span>
                                <span className="kx-mono ad-worker-key" title={worker.workerSessionKey}>
                                  {worker.workerSessionKey}
                                </span>
                              </div>
                            </div>

                            <div className="ad-worker-acts">
                              {onOpenSession && (
                                <button
                                  type="button"
                                  className="kx-btn kx-btn-sm kx-btn-secondary"
                                  data-dispatch-open-worker={worker.workerSessionKey}
                                  onClick={() => onOpenSession(worker.workerSessionKey)}
                                >
                                  <ExternalSessionIcon size={12} />
                                  <span>{copy.openSubSessionBtn}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                className="kx-btn kx-btn-sm kx-btn-ghost ad-reset-btn"
                                data-dispatch-reset-worker={worker.workerSessionKey}
                                disabled={isResetting}
                                onClick={() => void handleResetWorker(worker)}
                              >
                                {isResetting ? copy.resettingBtn : copy.resetContextBtn}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
