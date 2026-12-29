/**
 * Main-Chat Collaboration Dock ("协同面板") for Kitsune Agent Dispatch.
 *
 * Mounted directly ABOVE `[data-composer="root"]` in `vendor/renderer/assets/back-link-CjrrYOzb.js`
 * (patch marker `kitsune-dispatch-live-v2`) so the chat composer always stays anchored at the bottom.
 *
 * Design language (Swarm-card architecture):
 * - Single matte rounded dark/theme-native card with zero nested boxy containers
 * - Unified header bar (`协同 · 多智能体任务`, tabular metrics, collapse chevron, settled `×` dismiss)
 * - Hairline underline tab bar (`概览` | `任务清单 N` | `笔记 N`) with crisp 2px active underline
 * - Full-width borderless emerald progress bar (`X/Y 完成 · N 个在运行`)
 * - Spacious 2-line executor rows (28px avatar badge + corner live dot, bold alias · task brief,
 *   live `>_` short tool verb + human-readable activity summary, clickable file count, uniform
 *   status pill, and `›` click-to-expand inline action/detail panel with Steer / Diff / Sub-session / Stop)
 * - Fixed-width aligned numbered task checklist (`1.`, `2.`, `3.`) with live `>_` micro-line for active tasks
 * - Dedicated Notes tab for shared blackboard entries
 * - Always-visible inline Needs-You Approval Strip & Dead-Letter warning bar
 * - Compact 42px single-line collapsed bar with mini emerald progress bar & live ticker
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  formatDispatchModelLabel,
  type DispatchBoardNoteKind,
  type DispatchDeadLetterSummary,
  type DispatchDiffResponse,
  type DispatchMissionBoardResponse,
  type DispatchProgressResponse,
  type DispatchTaskNode,
  type DispatchTaskStatus,
  type DispatchVerifyStatus,
  type DispatchWatchdogAlert,
  type DispatchWorkerLiveProgress,
} from '../../shared/dispatch-types';
import { normalizeLocale, type ExtrasLocale } from './api';
import { type NativeBrandIconComponent } from './AgentDispatchPicker';
import { agentDispatchApi, agentDispatchStore, getAgentDispatchSummary } from './agentDispatchStore';

export interface AgentDispatchLiveBannerProps {
  sessionKey?: string | null;
  agentId?: string | null;
  locale?: string;
  BrandIcon?: NativeBrandIconComponent;
  onOpenSession?: (sessionKey: string) => void;
  /** Optional polling interval override (ms) for testing. */
  pollIntervalMs?: number;
  /** Optional initial progress snapshot for SSR / deterministic unit testing. */
  initialProgress?: DispatchProgressResponse | null;
  /** Optional initial mission board snapshot for SSR / deterministic unit testing. */
  initialBoard?: DispatchMissionBoardResponse | null;
  /** Optional initial active tab for SSR / deterministic unit testing. */
  initialTab?: 'workers' | 'board' | 'notes';
}

export interface LiveBannerCopy {
  dockTitle: string;
  dockTasks: (n: number) => string;
  dockRunning: (n: number) => string;
  dockRunningLong: (n: number) => string;
  dockPendingApproval: (n: number) => string;
  dockAllDone: string;
  dockFailed: (n: number) => string;
  progressDone: string;
  filesCount: (n: number) => string;
  toolsCount: (n: number) => string;
  openSubSession: string;
  stopWorker: string;
  stopping: string;
  expand: string;
  collapse: string;
  dismiss: string;
  phaseWorking: string;
  correctionBadge: (n: number) => string;
  approveOnce: string;
  approveTurn: string;
  reject: string;
  approvalRequired: string;
  steerPlaceholder: string;
  steerSend: string;
  steerSent: string;
  diffTitle: string;
  diffLoading: string;
  diffEmpty: string;
  diffClose: string;
  diffTruncated: string;
  tabOverview: string;
  tabWorkers: string;
  tabBoard: string;
  tabChecklist: string;
  tabNotes: string;
  boardLoading: string;
  boardEmpty: string;
  notesEmpty: string;
  boardTasksTitle: string;
  boardNotesTitle: string;
  boardDependsOn: string;
  boardSummary: string;
  boardCompleted: (done: number, total: number) => string;
  boardActive: (n: number) => string;
  boardRound: (n: number) => string;
  boardWaitingDeps: string;
  boardWaitingRefs: (refs: string) => string;
  boardSupersededBy: (target: string) => string;
  steerToggle: string;
  detailsShow: string;
  detailsHide: string;
  openTaskSession: string;
  viewFiles: string;
  deadLetterTitle: (n: number) => string;
  statusRunning: string;
  statusStopping: string;
  statusCompleted: string;
  statusFailed: string;
  statusStopped: string;
  statusSuperseded: string;
  statusIdle: string;
  statusAwaitingApproval: string;
  verifyLabels: Record<DispatchVerifyStatus, string>;
  taskStatusLabels: Record<DispatchTaskStatus, string>;
  noteKindLabels: Record<DispatchBoardNoteKind, string>;
  alerts: Record<DispatchWatchdogAlert, string>;
}

export const LIVE_COPY: Record<ExtrasLocale, LiveBannerCopy> = {
  'zh-CN': {
    dockTitle: '协同 · 多智能体任务',
    dockTasks: (n) => `${n} 任务`,
    dockRunning: (n) => `${n} 运行`,
    dockRunningLong: (n) => `${n} 个在运行`,
    dockPendingApproval: (n) => `${n} 待审批`,
    dockAllDone: '已完成',
    dockFailed: (n) => `${n} 失败`,
    progressDone: '完成',
    filesCount: (n) => `${n} 文件`,
    toolsCount: (n) => `${n} 步工具`,
    openSubSession: '查看子会话',
    stopWorker: '停止',
    stopping: '停止中…',
    expand: '展开协同面板',
    collapse: '收起协同面板',
    dismiss: '关闭摘要',
    phaseWorking: '执行中…',
    correctionBadge: (n) => `纠偏 #${n}`,
    approveOnce: '批准本次',
    approveTurn: '本轮允许',
    reject: '拒绝',
    approvalRequired: '需要审批',
    steerPlaceholder: '给执行者发纠偏指令…',
    steerSend: '发送',
    steerSent: '已发送纠偏指令',
    diffTitle: '变更 Diff',
    diffLoading: '正在加载 Diff…',
    diffEmpty: '暂无可展示的代码变更',
    diffClose: '收起',
    diffTruncated: '已截断部分超长 Diff',
    tabOverview: '概览',
    tabWorkers: '执行器',
    tabBoard: '任务板',
    tabChecklist: '任务清单',
    tabNotes: '笔记',
    boardLoading: '加载任务清单中…',
    boardEmpty: '暂无任务清单记录',
    notesEmpty: '暂无共享笔记',
    boardTasksTitle: '任务清单',
    boardNotesTitle: '共享笔记',
    boardDependsOn: '依赖',
    boardSummary: '任务摘要',
    boardCompleted: (done, total) => `已完成 ${done}/${total}`,
    boardActive: (n) => `进行中 ${n}`,
    boardRound: (n) => `第 ${n} 轮`,
    boardWaitingDeps: '等待前置',
    boardWaitingRefs: (refs) => `等待 ${refs}`,
    boardSupersededBy: (target) => `已改派至 ${target}`,
    steerToggle: '纠偏',
    detailsShow: '详情',
    detailsHide: '收起',
    openTaskSession: '查看',
    viewFiles: '文件',
    deadLetterTitle: (n) => `${n} 条执行结果投递失败`,
    statusRunning: '运行中',
    statusStopping: '停止中',
    statusCompleted: '已完成',
    statusFailed: '失败',
    statusStopped: '已停止',
    statusSuperseded: '已改派',
    statusIdle: '空闲',
    statusAwaitingApproval: '待审批',
    verifyLabels: {
      pending: '验证中',
      passed: '验证通过',
      failed: '验证失败',
      skipped: '跳过验证',
    },
    taskStatusLabels: {
      pending: '待执行',
      blocked: '等待依赖',
      running: '运行中',
      completed: '已完成',
      failed: '失败',
      stopped: '已停止',
      superseded: '已改派',
    },
    noteKindLabels: {
      note: '笔记',
      decision: '决策',
      'file-claim': '文件占用',
      alert: '告警',
    },
    alerts: {
      stalled: '疑似停滞',
      blocked_interaction: '等待审批',
      error_loop: '连续出错',
      milestone: '巡检中',
    },
  },
  en: {
    dockTitle: 'Collaboration · Multi-Agent',
    dockTasks: (n) => `${n} task${n === 1 ? '' : 's'}`,
    dockRunning: (n) => `${n} running`,
    dockRunningLong: (n) => `${n} running`,
    dockPendingApproval: (n) => `${n} awaiting approval`,
    dockAllDone: 'Completed',
    dockFailed: (n) => `${n} failed`,
    progressDone: 'done',
    filesCount: (n) => `${n} file${n === 1 ? '' : 's'}`,
    toolsCount: (n) => `${n} tool${n === 1 ? '' : 's'}`,
    openSubSession: 'View Sub-session',
    stopWorker: 'Stop',
    stopping: 'Stopping…',
    expand: 'Expand collaboration panel',
    collapse: 'Collapse collaboration panel',
    dismiss: 'Dismiss summary',
    phaseWorking: 'Working…',
    correctionBadge: (n) => `Steer #${n}`,
    approveOnce: 'Approve Once',
    approveTurn: 'Allow Turn',
    reject: 'Reject',
    approvalRequired: 'Approval Needed',
    steerPlaceholder: 'Send steering instruction to worker…',
    steerSend: 'Send',
    steerSent: 'Steer instruction sent',
    diffTitle: 'Diff Preview',
    diffLoading: 'Loading diff…',
    diffEmpty: 'No diff available yet',
    diffClose: 'Close',
    diffTruncated: 'Diff output truncated',
    tabOverview: 'Overview',
    tabWorkers: 'Workers',
    tabBoard: 'Mission Board',
    tabChecklist: 'Checklist',
    tabNotes: 'Notes',
    boardLoading: 'Loading checklist…',
    boardEmpty: 'No checklist tasks yet',
    notesEmpty: 'No shared notes yet',
    boardTasksTitle: 'Task Checklist',
    boardNotesTitle: 'Shared Notes',
    boardDependsOn: 'Depends on',
    boardSummary: 'Task summary',
    boardCompleted: (done, total) => `Done ${done}/${total}`,
    boardActive: (n) => `Active ${n}`,
    boardRound: (n) => `Round ${n}`,
    boardWaitingDeps: 'Waiting on dependency',
    boardWaitingRefs: (refs) => `Waiting ${refs}`,
    boardSupersededBy: (target) => `Reassigned to ${target}`,
    steerToggle: 'Steer',
    detailsShow: 'Details',
    detailsHide: 'Hide',
    openTaskSession: 'Open',
    viewFiles: 'files',
    deadLetterTitle: (n) => `${n} worker report${n === 1 ? '' : 's'} failed to deliver`,
    statusRunning: 'Running',
    statusStopping: 'Stopping',
    statusCompleted: 'Done',
    statusFailed: 'Failed',
    statusStopped: 'Stopped',
    statusSuperseded: 'Reassigned',
    statusIdle: 'Idle',
    statusAwaitingApproval: 'Approval',
    verifyLabels: {
      pending: 'Verifying',
      passed: 'Verify Passed',
      failed: 'Verify Failed',
      skipped: 'Verify Skipped',
    },
    taskStatusLabels: {
      pending: 'Pending',
      blocked: 'Blocked',
      running: 'Running',
      completed: 'Done',
      failed: 'Failed',
      stopped: 'Stopped',
      superseded: 'Reassigned',
    },
    noteKindLabels: {
      note: 'Note',
      decision: 'Decision',
      'file-claim': 'File Claim',
      alert: 'Alert',
    },
    alerts: {
      stalled: 'Stalled',
      blocked_interaction: 'Needs Approval',
      error_loop: 'Error Loop',
      milestone: 'Check-in',
    },
  },
  ja: {
    dockTitle: '連携 · マルチエージェント',
    dockTasks: (n) => `${n} タスク`,
    dockRunning: (n) => `${n} 実行中`,
    dockRunningLong: (n) => `${n} 件実行中`,
    dockPendingApproval: (n) => `${n} 承認待ち`,
    dockAllDone: '完了',
    dockFailed: (n) => `${n} 失敗`,
    progressDone: '完了',
    filesCount: (n) => `${n} ファイル`,
    toolsCount: (n) => `${n} ステップ`,
    openSubSession: '子セッション',
    stopWorker: '停止',
    stopping: '停止中…',
    expand: '連携パネルを展開',
    collapse: '連携パネルを折りたたむ',
    dismiss: '閉じる',
    phaseWorking: '実行中…',
    correctionBadge: (n) => `修正 #${n}`,
    approveOnce: '今回のみ承認',
    approveTurn: 'このターン許可',
    reject: '拒否',
    approvalRequired: '承認が必要',
    steerPlaceholder: '実行者へ修正指示を送信…',
    steerSend: '送信',
    steerSent: '修正指示を送信しました',
    diffTitle: '差分プレビュー',
    diffLoading: '差分を読み込み中…',
    diffEmpty: '表示できる差分がありません',
    diffClose: '閉じる',
    diffTruncated: '一部の差分が省略されました',
    tabOverview: '概要',
    tabWorkers: '実行者',
    tabBoard: 'タスクボード',
    tabChecklist: 'タスク一覧',
    tabNotes: 'メモ',
    boardLoading: 'タスク一覧を読み込み中…',
    boardEmpty: 'タスクはまだありません',
    notesEmpty: '共有メモはまだありません',
    boardTasksTitle: 'タスク一覧',
    boardNotesTitle: '共有メモ',
    boardDependsOn: '依存',
    boardSummary: 'タスク概要',
    boardCompleted: (done, total) => `完了 ${done}/${total}`,
    boardActive: (n) => `実行中 ${n}`,
    boardRound: (n) => `第 ${n} ラウンド`,
    boardWaitingDeps: '依存待ち',
    boardWaitingRefs: (refs) => `${refs} 待ち`,
    boardSupersededBy: (target) => `${target} に再割当`,
    steerToggle: '修正',
    detailsShow: '詳細',
    detailsHide: '閉じる',
    openTaskSession: '開く',
    viewFiles: 'ファイル',
    deadLetterTitle: (n) => `${n} 件の実行結果の配信に失敗`,
    statusRunning: '実行中',
    statusStopping: '停止中',
    statusCompleted: '完了',
    statusFailed: '失敗',
    statusStopped: '停止済み',
    statusSuperseded: '再割当',
    statusIdle: '待機中',
    statusAwaitingApproval: '承認待ち',
    verifyLabels: {
      pending: '検証中',
      passed: '検証通過',
      failed: '検証失敗',
      skipped: '検証スキップ',
    },
    taskStatusLabels: {
      pending: '待機中',
      blocked: '依存待ち',
      running: '実行中',
      completed: '完了',
      failed: '失敗',
      stopped: '停止済み',
      superseded: '再割当',
    },
    noteKindLabels: {
      note: 'メモ',
      decision: '決定',
      'file-claim': 'ファイル占有',
      alert: 'アラート',
    },
    alerts: {
      stalled: '停滞検知',
      blocked_interaction: '承認待ち',
      error_loop: '連続エラー',
      milestone: '定期確認',
    },
  },
};

const DEFAULT_TASK_TITLE_LEN = 68;
const TASK_SNIPPET_LEN = 280;

function stripLeadingChecklistMarker(line: string): string {
  return line
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/^\s*\[[ xX-]\]\s+/, '')
    .trim();
}

function stripFencedCodeHeaders(raw: string): string {
  // Remove complete fenced code blocks (including language specifiers like ```ts / ```bash)
  let out = raw.replace(/(?:```|~~~)[A-Za-z0-9_+#.-]*\s*\n[\s\S]*?(?:\n[ \t]*(?:```|~~~)[ \t]*(?=\n|$)|$)/g, '\n');
  // Also strip inline/same-line fence openers/closers such as "Fix foo ```ts" or "```json ... ```"
  out = out.replace(/(?:```|~~~)[A-Za-z0-9_+#.-]*/g, ' ');
  return out;
}

const ROLE_PREAMBLE_METADATA_LINE_RE =
  /^(?:(?:当前)?工作目录|项目目录|仓库目录|目录|working\s+dir(?:ectory)?|work\s+dir|cwd|repo(?:sitory)?\s*(?:root|dir|path)?|workspace)\s*[:：][^\n]*(?:\n+|$)/i;

const ROLE_PREAMBLE_SENTENCE_RE =
  /^(?:(?:你是|你的角色是|你负责|角色\s*[:：]|约束\s*[:：]|注意\s*[:：]|请只读)[^。！？!?\n]*(?:[。！？!?]+\s*|\n+|$)|(?:you\s+are|you're|your\s+role\s+is|act\s+as|role\s*[:：])[^.!?\n]*(?:[.!?]+(?=\s|$)\s*|\n+|$))/i;

function stripLeadingRolePreamble(text: string): string {
  let rest = text.trimStart();
  for (let i = 0; i < 6; i += 1) {
    if (!rest) break;
    const prev = rest;
    const metaMatch = ROLE_PREAMBLE_METADATA_LINE_RE.exec(rest);
    if (metaMatch) {
      rest = rest.slice(metaMatch[0].length).trimStart();
    } else {
      const roleMatch = ROLE_PREAMBLE_SENTENCE_RE.exec(rest);
      if (roleMatch) {
        rest = rest.slice(roleMatch[0].length).trimStart();
      }
    }
    if (rest === prev) break;
  }
  return rest.trim();
}

function collectCleanTaskLines(sanitized: string): string[] {
  let inFence = false;
  const lines: string[] = [];
  for (const rawLine of sanitized.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const cleaned = stripLeadingChecklistMarker(
      line
        .replace(/<!--.*?-->/g, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/(?:```|~~~)[A-Za-z0-9_+#.-]*/g, ' ')
        .replace(/[*_`~]/g, ''),
    ).replace(/\s+/g, ' ');
    if (!cleaned || /^[|:\-\s]+$/.test(cleaned)) continue;
    lines.push(cleaned);
  }
  return lines;
}

function findRawTaskLine(raw: string): string {
  const sanitized = stripFencedCodeHeaders(raw);
  const lines = collectCleanTaskLines(sanitized);
  if (lines.length === 0) return '';
  const stripped = stripLeadingRolePreamble(lines.join('\n'));
  const firstAfterStrip = stripped.split('\n').map((l) => l.trim()).find(Boolean);
  return firstAfterStrip || lines[0];
}

function clampTaskTitle(raw: string, maxLen = DEFAULT_TASK_TITLE_LEN): string {
  const limit = Number.isFinite(maxLen) && maxLen > 0 ? Math.floor(maxLen) : DEFAULT_TASK_TITLE_LEN;
  const flat = raw
    .replace(/<\/?([A-Za-z][\w:-]*)\b[^>]*>/g, ' ')
    .replace(/(?:```|~~~)[A-Za-z0-9_+#.-]*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const sentence =
    /^(.{1,240}?[.!?。！？](?=\s|$))(?:\s|$)/.exec(flat)?.[1]?.trim() ||
    flat.split(/\s+(?:[-*+]\s+|#{1,6}\s+)/)[0]?.trim() ||
    flat;
  const characters = Array.from(sentence);
  return characters.length > limit
    ? `${characters.slice(0, Math.max(1, limit - 1)).join('')}…`
    : characters.join('');
}

/**
 * Converts a raw dispatch prompt into one concise checklist title. Fenced code,
 * language info tags (e.g. ```ts), markup, and display-only Markdown are removed
 * before selecting the first meaningful line.
 */
export function summarizeTaskTitle(rawTask: string, maxLen = DEFAULT_TASK_TITLE_LEN): string {
  if (typeof rawTask !== 'string' || !rawTask.trim()) return '';
  const firstLine = findRawTaskLine(rawTask.replace(/\r\n?/g, '\n'));
  if (!firstLine) return '';
  return clampTaskTitle(firstLine, maxLen);
}

function summarizeTaskSnippet(rawTask: string, maxLen = TASK_SNIPPET_LEN): string {
  if (typeof rawTask !== 'string' || !rawTask.trim()) return '';
  const sanitized = stripFencedCodeHeaders(rawTask.replace(/\r\n?/g, '\n'));
  const lines: string[] = [];
  for (const rawLine of sanitized.split('\n')) {
    const line = rawLine.trim();
    if (!line || /^(```|~~~)/.test(line)) continue;
    const cleaned = stripLeadingChecklistMarker(
      line
        .replace(/<!--.*?-->/g, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/(?:\*\*|__|`+)/g, ''),
    ).replace(/\s+/g, ' ');
    if (cleaned && !/^[|:\-\s]+$/.test(cleaned)) lines.push(cleaned);
  }
  const joined = lines.join(' ').trim();
  const characters = Array.from(joined);
  return characters.length > maxLen
    ? `${characters.slice(0, Math.max(1, maxLen - 1)).join('')}…`
    : characters.join('');
}

function orderMissionTasks(tasks: DispatchTaskNode[]): DispatchTaskNode[] {
  if (tasks.length < 2) return tasks;
  const byId = new Map(tasks.map((task) => [task.taskId, task]));
  const rank = new Map<string, [number, number]>();
  const visit = (id: string, stack: Set<string>): [number, number] => {
    const cached = rank.get(id);
    if (cached) return cached;
    if (stack.has(id)) return [0, 0];
    stack.add(id);
    const task = byId.get(id);
    const upstream = task
      ? task.dependsOn.map((dep) => visit(dep, stack)).sort((a, b) => a[0] - b[0] || a[1] - b[1])[0]
      : undefined;
    stack.delete(id);
    const value: [number, number] = upstream ? [upstream[0] + 1, rank.size] : [0, rank.size];
    rank.set(id, value);
    return value;
  };
  return tasks
    .map((task) => ({ task, position: visit(task.taskId, new Set<string>()) }))
    .sort((a, b) => a.position[0] - b.position[0] || a.position[1] - b.position[1])
    .map(({ task }) => task);
}

export interface MissionChecklistProgress {
  total: number;
  completed: number;
  active: number;
  failed: number;
  superseded: number;
  percent: number;
  round: number;
}

export interface MissionRoundContext {
  activeWorkers: readonly DispatchWorkerLiveProgress[];
  recentWorkers: readonly DispatchWorkerLiveProgress[];
}

export interface DispatchPanelVisibilityInput {
  hasSessionKey: boolean;
  activeWorkersCount: number;
  recentWorkersCount: number;
  deadLettersCount: number;
  pendingApprovalCount: number;
  pendingDagCount: number;
  pendingReportCount: number;
  parentBusy: boolean;
  /** Server-authoritative mission lifecycle flag (true while active/synthesizing; false once Brain settles idle). */
  missionActive?: boolean;
  dismissed: boolean;
}

/**
 * Determines whether the collaboration dock should be visible.
 * Automatically closes once the Brain finishes its turn and is idle with no
 * active workers, no pending/blocked DAG tasks, no pending reports, no pending
 * approvals, and no dead-letter delivery failures.
 */
export function shouldShowDispatchLiveBanner(input: DispatchPanelVisibilityInput): boolean {
  if (!input.hasSessionKey) return false;

  const hasActiveWork =
    input.activeWorkersCount > 0 ||
    input.pendingApprovalCount > 0 ||
    input.pendingDagCount > 0 ||
    input.pendingReportCount > 0;

  // Always show while workers are running, DAG tasks are queued/blocked, approvals are pending,
  // or worker reports are still being delivered.
  if (hasActiveWork) return true;

  // Keep dead-letter delivery failures visible until manually dismissed.
  if (input.deadLettersCount > 0) {
    return !input.dismissed;
  }

  // Nothing left to display at all.
  if (input.recentWorkersCount === 0) return false;

  // Respect manual dismiss while Brain is synthesizing settled results.
  if (input.dismissed) return false;

  // Auto-close once Brain considers the mission finished (idle or missionActive === false).
  if (input.missionActive === false) return false;
  if (!input.parentBusy) return false;

  return true;
}

/**
 * Derives the board strip from task states. Superseded failed tasks that were
 * reassigned to another worker are excluded from `total` and `failed` counts
 * so progress reflects real deliverables (e.g. 4/4 = 100% rather than 4/5).
 */
export function getMissionChecklistProgress(
  tasks: readonly DispatchTaskNode[],
): MissionChecklistProgress {
  const superseded = tasks.filter((task) => task.status === 'superseded').length;
  const effectiveTasks = tasks.filter((task) => task.status !== 'superseded');
  const total = effectiveTasks.length;
  const completed = effectiveTasks.filter((task) => task.status === 'completed').length;
  const active = effectiveTasks.filter((task) => task.status === 'running').length;
  const failed = effectiveTasks.filter((task) => task.status === 'failed').length;
  return {
    total,
    completed,
    active,
    failed,
    superseded,
    percent: total > 0 ? Math.min(100, Math.max(0, Math.round((completed / total) * 100))) : 0,
    round: 1,
  };
}

/**
 * Returns true when a failed worker's task was superseded/reassigned to a
 * subsequent task (or retried on another worker under the same taskId).
 */
export function isWorkerSuperseded(
  worker: Pick<DispatchWorkerLiveProgress, 'workerSessionKey' | 'taskId' | 'status' | 'lastStatus'>,
  tasks: readonly DispatchTaskNode[],
): boolean {
  const isFailedWorker = worker.status === 'error' || worker.lastStatus === 'error';
  if (!isFailedWorker || tasks.length === 0) return false;

  const byWorker = tasks.filter((t) => t.workerSessionKey === worker.workerSessionKey);
  if (byWorker.length > 0) {
    const latest = byWorker.reduce((a, b) => (b.updatedAt >= a.updatedAt ? b : a));
    if (latest.status === 'superseded') return true;
  }

  const cleanTaskId = worker.taskId?.trim();
  if (cleanTaskId) {
    const byId = tasks.find((t) => t.taskId === cleanTaskId);
    if (byId) {
      if (byId.status === 'superseded') return true;
      if (
        byId.workerSessionKey &&
        byId.workerSessionKey !== worker.workerSessionKey &&
        byId.status !== 'failed'
      ) {
        return true;
      }
    }
  }
  return false;
}

function findReplacementTaskLabel(
  tasks: readonly DispatchTaskNode[],
  supersededTask: DispatchTaskNode | null | undefined,
): string {
  if (!supersededTask) return '';
  if (supersededTask.supersededBy) {
    const replacement = tasks.find((t) => t.taskId === supersededTask.supersededBy);
    if (replacement) {
      return replacement.targetAlias || summarizeTaskTitle(replacement.task, 34) || replacement.taskId;
    }
    return supersededTask.supersededBy;
  }
  return '';
}

/** Finds the live/recent worker linked to a dependency-graph node. */
export function resolveMissionTaskWorker(
  task: Pick<DispatchTaskNode, 'taskId' | 'workerSessionKey'>,
  workers: readonly DispatchWorkerLiveProgress[],
): DispatchWorkerLiveProgress | null {
  const exactKey = task.workerSessionKey?.trim();
  if (exactKey) {
    const exact = workers.find((worker) => worker.workerSessionKey === exactKey);
    if (exact) return exact;
  }
  const refs = new Set([task.workerSessionKey?.trim(), task.taskId.trim()].filter((x): x is string => Boolean(x)));
  return (
    workers.find((worker) => Boolean(worker.taskId && refs.has(worker.taskId))) ||
    workers.find((worker) => Boolean(worker.workerSessionKey && refs.has(worker.workerSessionKey))) ||
    null
  );
}

/** Current correction round for this mission, defaulting to round one. */
export function getMissionRound(
  context: MissionRoundContext,
  taskWorker?: Pick<DispatchWorkerLiveProgress, 'correctionRounds'> | null,
): number {
  const linked = taskWorker ? taskWorker.correctionRounds + 1 : 0;
  const runningList = context.activeWorkers.filter((worker) => worker.status === 'running');
  const candidates = [
    linked,
    ...(runningList.length > 0 ? runningList : context.activeWorkers).map((worker) => worker.correctionRounds + 1),
    ...context.recentWorkers.map((worker) => worker.correctionRounds + 1),
  ].filter((round) => Number.isFinite(round) && round > 0);
  return Math.max(1, ...candidates.map((round) => Math.round(round)));
}

function findTaskByRef(tasks: readonly DispatchTaskNode[], ref: string): DispatchTaskNode | null {
  const clean = ref.trim();
  const suffix = clean.replace(/^[A-Za-z][A-Za-z0-9_-]*[-:]/, '');
  return (
    tasks.find((task) => task.taskId === clean) ||
    tasks.find((task) => Boolean(task.workerSessionKey) && task.workerSessionKey === clean) ||
    tasks.find((task) => suffix !== clean && task.taskId === suffix) ||
    null
  );
}

function formatDependencyLabel(tasks: readonly DispatchTaskNode[], dependency: string): string {
  const task = findTaskByRef(tasks, dependency);
  return task ? summarizeTaskTitle(task.task, 34) : dependency;
}

function formatDependencyIndices(tasks: readonly DispatchTaskNode[], dependsOn: readonly string[]): string {
  if (!Array.isArray(dependsOn) || dependsOn.length === 0) return '';
  const refs: string[] = [];
  for (const dep of dependsOn) {
    const matched = findTaskByRef(tasks, dep);
    if (matched) {
      const idx = tasks.indexOf(matched);
      if (idx >= 0) {
        refs.push(`#${idx + 1}`);
        continue;
      }
    }
    const clean = dep.trim();
    if (clean) refs.push(clean.length > 12 ? `${clean.slice(0, 11)}…` : clean);
  }
  return refs.join(', ');
}

/**
 * Some CLIs put an entire command line into the tool name. Keep only the
 * stable verb before `:` or whitespace so compact chips stay scannable.
 */
export function formatShortToolName(rawName: string): string {
  if (typeof rawName !== 'string') return '';
  const compact = rawName.replace(/\s+/g, ' ').trim();
  if (!compact) return '';
  const verb = compact
    .split(':', 1)[0]
    .trim()
    .split(/\s+/)[0]
    .replace(/^[`"'\\[\]({<]+|[`"'\])}>.,;]+$/g, '');
  const chars = Array.from(verb);
  return chars.length > 16 ? `${chars.slice(0, 15).join('')}…` : chars.join('');
}

function cleanSingleLine(raw: string | null | undefined, maxLen = 140): string {
  if (typeof raw !== 'string') return '';
  const flat = raw
    .replace(/(?:```|~~~)[A-Za-z0-9_+#.-]*/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!flat) return '';
  const chars = Array.from(flat);
  return chars.length > maxLen ? `${chars.slice(0, Math.max(1, maxLen - 1)).join('')}…` : flat;
}

function extractToolDetailFromName(rawName: string, shortVerb: string): string {
  if (typeof rawName !== 'string') return '';
  const compact = rawName.replace(/\s+/g, ' ').trim();
  if (!compact) return '';
  const colonIdx = compact.indexOf(':');
  if (colonIdx > 0) {
    const afterColon = compact.slice(colonIdx + 1).trim();
    if (afterColon && afterColon.toLowerCase() !== shortVerb.toLowerCase()) {
      return cleanSingleLine(afterColon, 110);
    }
  }
  const rest = compact.slice(shortVerb.length).trim().replace(/^[:\-—]\s*/, '');
  if (rest && rest.toLowerCase() !== shortVerb.toLowerCase()) {
    return cleanSingleLine(rest, 110);
  }
  return '';
}

function pickLatestOutputLine(worker: DispatchWorkerLiveProgress): string {
  const lines = Array.isArray(worker.recentOutputLines) ? worker.recentOutputLines : [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const candidate = cleanSingleLine(lines[i], 120);
    if (candidate && candidate.length >= 3 && !/^[\s\-=_*#|`~•·.]+$/.test(candidate)) {
      return candidate;
    }
  }
  return cleanSingleLine(worker.textPreview, 120);
}

interface WorkerLiveAction {
  prefix: string;
  verb: string | null;
  text: string;
  isDone: boolean;
  fullTitle: string;
}

function extractWorkerLiveAction(
  worker: DispatchWorkerLiveProgress,
  copy: LiveBannerCopy,
  options?: { superseded?: boolean; replacementLabel?: string },
): WorkerLiveAction {
  if (options?.superseded) {
    const reassignedCopy = options.replacementLabel
      ? copy.boardSupersededBy(options.replacementLabel)
      : cleanSingleLine(worker.error, 120) || copy.statusSuperseded;
    return {
      prefix: '↪',
      verb: copy.statusSuperseded,
      text: reassignedCopy,
      isDone: false,
      fullTitle: `${copy.statusSuperseded}: ${reassignedCopy}`,
    };
  }
  if (worker.pendingInteractionDetail?.title) {
    const detail = cleanSingleLine(worker.pendingInteractionDetail.detail, 90);
    const title = cleanSingleLine(worker.pendingInteractionDetail.title, 80);
    const text = detail ? `${title} — ${detail}` : title;
    return {
      prefix: '!',
      verb: copy.approvalRequired,
      text,
      isDone: false,
      fullTitle: `${copy.approvalRequired}: ${text}`,
    };
  }
  if (worker.pendingInteraction) {
    const text = cleanSingleLine(worker.pendingInteraction, 110);
    return {
      prefix: '!',
      verb: copy.approvalRequired,
      text,
      isDone: false,
      fullTitle: `${copy.approvalRequired}: ${text}`,
    };
  }
  if (worker.error) {
    const text = cleanSingleLine(worker.error, 120);
    return {
      prefix: '✕',
      verb: copy.statusFailed,
      text,
      isDone: false,
      fullTitle: `${copy.statusFailed}: ${text}`,
    };
  }

  const isRunning = worker.status === 'running' || worker.status === 'stopping';
  const recentTools = Array.isArray(worker.recentTools) ? worker.recentTools : [];
  const tool = worker.activeTool ?? recentTools[recentTools.length - 1] ?? null;
  const latestOutput = pickLatestOutputLine(worker);
  const lastSummary = cleanSingleLine(worker.lastSummary, 120);
  const changedFiles = Array.isArray(worker.changedFiles) ? worker.changedFiles : [];
  const latestFile = changedFiles.length > 0 ? cleanSingleLine(changedFiles[changedFiles.length - 1]?.path, 80) : '';

  if (!isRunning && (worker.lastStatus === 'completed' || worker.lastCompletedAt)) {
    const text = lastSummary || latestOutput || latestFile || copy.statusCompleted;
    return {
      prefix: '✓',
      verb: null,
      text,
      isDone: true,
      fullTitle: text,
    };
  }

  if (tool) {
    const verb = formatShortToolName(tool.name) || 'tool';
    const rawToolSummary = cleanSingleLine(tool.summary, 110) || extractToolDetailFromName(tool.name, verb);
    let detail = rawToolSummary;
    if (detail && latestOutput && detail.length < 48 && !latestOutput.toLowerCase().includes(detail.toLowerCase())) {
      detail = `${detail} — ${latestOutput}`;
    } else if (!detail) {
      detail = latestOutput || latestFile || lastSummary || copy.phaseWorking;
    }
    return {
      prefix: '>_',
      verb,
      text: detail,
      isDone: false,
      fullTitle: `${verb} ${detail}`,
    };
  }

  const fallbackText = latestOutput || lastSummary || latestFile || copy.phaseWorking;
  return {
    prefix: '>_',
    verb: null,
    text: fallbackText,
    isDone: false,
    fullTitle: fallbackText,
  };
}

export function formatDockSummary(
  totalCount: number,
  runningCount: number,
  pendingApprovalCount: number,
  failedCount: number,
  copy: LiveBannerCopy,
): string {
  const parts: string[] = [copy.dockTasks(totalCount)];
  if (runningCount > 0) {
    parts.push(copy.dockRunning(runningCount));
  } else if (failedCount > 0) {
    parts.push(copy.dockFailed(failedCount));
  } else {
    parts.push(copy.dockAllDone);
  }
  if (pendingApprovalCount > 0) {
    parts.push(copy.dockPendingApproval(pendingApprovalCount));
  }
  return parts.join(' · ');
}

function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return `${mins}m${String(secs).padStart(2, '0')}s`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h${String(remMins).padStart(2, '0')}m`;
}

function getAgentMonogram(agent: string): string {
  const clean = agent.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return (clean.slice(0, 2) || 'AI').padEnd(2, '·').slice(0, 2);
}

function resolveAgentAvatarTone(
  agent: string,
): 'claude' | 'mistral' | 'codex' | 'gemini' | 'kitsune' | 'default' {
  const lower = (agent || '').toLowerCase();
  if (lower.includes('kitsune')) return 'kitsune';
  if (lower.includes('claude')) return 'claude';
  if (lower.includes('vibe') || lower.includes('mistral')) return 'mistral';
  if (lower.includes('codex') || lower.includes('openai')) return 'codex';
  if (lower.includes('gemini') || lower.includes('antigravity')) return 'gemini';
  return 'default';
}

function describeWorkerStep(worker: DispatchWorkerLiveProgress, fallback: string): string {
  if (worker.pendingInteractionDetail?.title) {
    return worker.pendingInteractionDetail.detail
      ? `${worker.pendingInteractionDetail.title}: ${worker.pendingInteractionDetail.detail}`
      : worker.pendingInteractionDetail.title;
  }
  if (worker.pendingInteraction) {
    return worker.pendingInteraction;
  }
  if (worker.error) {
    return worker.error;
  }
  if (worker.activeTool) {
    return worker.activeTool.summary
      ? `${worker.activeTool.name}: ${worker.activeTool.summary}`
      : worker.activeTool.name;
  }
  const tools = Array.isArray(worker.recentTools) ? worker.recentTools : [];
  const lastTool = tools[tools.length - 1];
  if (lastTool) {
    return lastTool.summary ? `${lastTool.name}: ${lastTool.summary}` : lastTool.name;
  }
  if (worker.lastSummary) {
    return worker.lastSummary;
  }
  if (worker.textPreview) {
    return worker.textPreview;
  }
  return fallback;
}

type StatusPillTone = 'running' | 'stopping' | 'ok' | 'err' | 'muted' | 'warn' | 'superseded';

function resolveWorkerDisplayStatus(
  w: DispatchWorkerLiveProgress,
  copy: LiveBannerCopy,
  superseded = false,
): { label: string; tone: StatusPillTone } {
  if (w.pendingInteraction || w.pendingInteractionDetail || w.alert === 'blocked_interaction') {
    return { label: copy.statusAwaitingApproval, tone: 'warn' };
  }
  if (w.status === 'running') return { label: copy.statusRunning, tone: 'running' };
  if (w.status === 'stopping') return { label: copy.statusStopping, tone: 'stopping' };
  if (superseded) return { label: copy.statusSuperseded, tone: 'superseded' };
  if (w.status === 'error' || w.lastStatus === 'error') return { label: copy.statusFailed, tone: 'err' };
  if (w.lastStatus === 'stopped') return { label: copy.statusStopped, tone: 'muted' };
  if (w.lastStatus === 'completed' || w.lastCompletedAt) return { label: copy.statusCompleted, tone: 'ok' };
  return { label: copy.statusIdle, tone: 'muted' };
}

function resolveTaskStatusBadge(
  task: DispatchTaskNode,
  copy: LiveBannerCopy,
): { label: string; tone: StatusPillTone } {
  if (task.status === 'completed') return { label: copy.taskStatusLabels.completed, tone: 'ok' };
  if (task.status === 'running') return { label: copy.taskStatusLabels.running, tone: 'running' };
  if (task.status === 'superseded') return { label: copy.taskStatusLabels.superseded, tone: 'superseded' };
  if (task.status === 'failed') return { label: copy.taskStatusLabels.failed, tone: 'err' };
  if (task.status === 'stopped') return { label: copy.taskStatusLabels.stopped, tone: 'muted' };
  if (task.status === 'blocked') return { label: copy.taskStatusLabels.blocked, tone: 'muted' };
  return { label: copy.taskStatusLabels.pending, tone: 'muted' };
}

function SwarmGridIcon(): React.ReactElement {
  return (
    <svg width={14} height={14} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="4.5" cy="3.5" r="1.15" opacity="0.7" />
      <circle cx="8" cy="3.5" r="1.15" opacity="0.9" />
      <circle cx="11.5" cy="3.5" r="1.15" opacity="0.7" />
      <circle cx="4.5" cy="8" r="1.15" opacity="0.9" />
      <circle cx="8" cy="8" r="1.15" />
      <circle cx="11.5" cy="8" r="1.15" opacity="0.9" />
      <circle cx="4.5" cy="12.5" r="1.15" opacity="0.65" />
      <circle cx="8" cy="12.5" r="1.15" opacity="0.85" />
      <circle cx="11.5" cy="12.5" r="1.15" opacity="0.65" />
    </svg>
  );
}

function ChevronIcon({ expanded, direction = 'right' }: { expanded: boolean; direction?: 'right' | 'down' }): React.ReactElement {
  return (
    <svg
      width={12}
      height={12}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`ad-live-chev${direction === 'down' ? ' is-down' : ''}${expanded ? ' is-open' : ''}`}
      aria-hidden="true"
    >
      {direction === 'down' ? (
        <path d="M4.2 6.2 8 10l3.8-3.8" />
      ) : (
        <path d="M6.2 4.2 10 8l-3.8 3.8" />
      )}
    </svg>
  );
}

function StatusPillGlyph({ tone }: { tone: StatusPillTone }): React.ReactElement {
  if (tone === 'running') {
    return <span className="ad-pill-dot is-running" aria-hidden="true" />;
  }
  if (tone === 'warn' || tone === 'stopping') {
    return <span className="ad-pill-dot is-warn" aria-hidden="true" />;
  }
  if (tone === 'ok') {
    return (
      <svg width={10} height={10} viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path
          d="M2.2 6.2 4.7 8.7 9.8 3.4"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (tone === 'err') {
    return (
      <svg width={9} height={9} viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path
          d="M3 3 9 9M9 3 3 9"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (tone === 'superseded') {
    return (
      <svg width={10} height={10} viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path
          d="M2.5 4.2V6a1.8 1.8 0 0 0 1.8 1.8h5.2M7.3 5.6 9.5 7.8 7.3 10"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg width={9} height={9} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <circle cx="6" cy="6" r="4" stroke="currentColor" strokeWidth={1.5} />
    </svg>
  );
}

function TaskStatusGlyph({ status }: { status: DispatchTaskStatus }): React.ReactElement {
  if (status === 'completed') {
    return (
      <span className="ad-board-status is-completed" aria-hidden="true">
        <svg width={9.5} height={9.5} viewBox="0 0 12 12" fill="none">
          <path
            d="M2.3 6.2 4.8 8.7 9.7 3.4"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    );
  }
  if (status === 'running') {
    return (
      <span className="ad-board-status is-running is-live" aria-hidden="true">
        <span className="ad-board-status-core" />
      </span>
    );
  }
  if (status === 'superseded') {
    return (
      <span className="ad-board-status is-superseded" aria-hidden="true">
        <svg width={9.5} height={9.5} viewBox="0 0 12 12" fill="none">
          <path
            d="M2.5 4.2V6a1.8 1.8 0 0 0 1.8 1.8h5.2M7.3 5.6 9.5 7.8 7.3 10"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="ad-board-status is-failed" aria-hidden="true">
        <svg width={9} height={9} viewBox="0 0 12 12" fill="none">
          <path d="M3 3 9 9M9 3 3 9" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" />
        </svg>
      </span>
    );
  }
  if (status === 'stopped') {
    return <span className="ad-board-status is-stopped" aria-hidden="true">—</span>;
  }
  return <span className="ad-board-status is-pending" aria-hidden="true" />;
}

function ExternalIcon(): React.ReactElement {
  return (
    <svg
      width={11}
      height={11}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <path d="M15 3h6v6M10 14 21 3" />
    </svg>
  );
}

function StopIcon(): React.ReactElement {
  return (
    <svg width={9.5} height={9.5} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="5" y="5" width="14" height="14" rx="2.5" />
    </svg>
  );
}

function LiveOutputTail({ lines }: { lines: string[] }): React.ReactElement | null {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const autoScrollRef = useRef(true);

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    autoScrollRef.current = distanceFromBottom <= 20;
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !autoScrollRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [lines]);

  if (lines.length === 0) return null;

  return (
    <div
      ref={containerRef}
      className="ad-live-tail"
      aria-live="off"
      onScroll={handleScroll}
      data-dispatch-live-tail=""
    >
      {lines.map((line, idx) => (
        <div key={idx} className="ad-live-tail-line">
          {line}
        </div>
      ))}
    </div>
  );
}

function DiffPreviewPanel({
  diff,
  loading,
  error,
  copy,
  onClose,
}: {
  diff: DispatchDiffResponse | null;
  loading: boolean;
  error: string | null;
  copy: LiveBannerCopy;
  onClose: () => void;
}): React.ReactElement {
  return (
    <div className="ad-diff-panel" data-dispatch-diff-panel="">
      <div className="ad-diff-hd">
        <span className="ad-diff-title">
          {copy.diffTitle}
          {diff && (
            <span className="ad-diff-stats">
              <span className="ad-rc-diff-add">+{diff.totalAdditions}</span>
              <span className="ad-rc-diff-del">-{diff.totalDeletions}</span>
            </span>
          )}
        </span>
        <button type="button" className="ad-live-btn" onClick={onClose}>
          {copy.diffClose}
        </button>
      </div>
      {loading ? (
        <div className="ad-diff-empty">{copy.diffLoading}</div>
      ) : error ? (
        <div className="ad-live-inline-err" role="alert">
          {error}
        </div>
      ) : !diff || diff.files.length === 0 ? (
        <div className="ad-diff-empty">{copy.diffEmpty}</div>
      ) : (
        <div className="ad-diff-files">
          {diff.files.map((file, idx) => (
            <div key={`${file.path}-${idx}`} className="ad-diff-file">
              <div className="ad-diff-file-hd">
                <span className="ad-diff-file-path" title={file.path}>
                  {file.path}
                </span>
                <span className="ad-diff-file-stat">
                  <span className="ad-rc-diff-add">+{file.additions}</span>
                  <span className="ad-rc-diff-del">-{file.deletions}</span>
                </span>
              </div>
              {file.patch && (
                <pre className="ad-diff-code">
                  {file.patch.split('\n').map((line, lIdx) => {
                    const cls = line.startsWith('+') && !line.startsWith('+++')
                      ? 'is-add'
                      : line.startsWith('-') && !line.startsWith('---')
                        ? 'is-del'
                        : line.startsWith('@@')
                          ? 'is-hunk'
                          : '';
                    return (
                      <div key={lIdx} className={`ad-diff-line${cls ? ` ${cls}` : ''}`}>
                        {line}
                      </div>
                    );
                  })}
                </pre>
              )}
            </div>
          ))}
          {diff.truncated && <div className="ad-diff-trunc">{copy.diffTruncated}</div>}
        </div>
      )}
    </div>
  );
}

export function AgentDispatchLiveBanner({
  sessionKey,
  agentId,
  locale,
  BrandIcon,
  onOpenSession,
  pollIntervalMs,
  initialProgress,
  initialBoard,
  initialTab,
}: AgentDispatchLiveBannerProps): React.ReactElement | null {
  const loc = normalizeLocale(locale);
  const copy = LIVE_COPY[loc];

  const cleanKey = typeof sessionKey === 'string' && sessionKey.trim() ? sessionKey.trim() : null;
  const effectiveAgent = useMemo(() => {
    if (typeof agentId === 'string' && agentId.trim()) return agentId.trim();
    if (cleanKey && cleanKey.includes(':')) return cleanKey.split(':')[0];
    return '';
  }, [agentId, cleanKey]);

  const initialActiveWorkers = useMemo(
    () =>
      initialProgress?.workers.filter((w) => w.status === 'running' || w.status === 'stopping') ?? [],
    [initialProgress],
  );

  const [storeSnap, setStoreSnap] = useState(() => agentDispatchStore.getSnapshot());
  const [activeWorkers, setActiveWorkers] = useState<DispatchWorkerLiveProgress[]>(initialActiveWorkers);
  const [recentWorkers, setRecentWorkers] = useState<DispatchWorkerLiveProgress[]>(
    () => initialProgress?.recentWorkers ?? [],
  );
  const [deadLetters, setDeadLetters] = useState<DispatchDeadLetterSummary[]>(
    () => initialProgress?.deadLetters ?? [],
  );
  const [parentBusy, setParentBusy] = useState<boolean>(() => Boolean(initialProgress?.parentBusy));
  const [pendingDagCount, setPendingDagCount] = useState<number>(
    () => initialProgress?.pendingDagCount ?? 0,
  );
  const [hasServerPendingDag, setHasServerPendingDag] = useState<boolean>(
    () => typeof initialProgress?.pendingDagCount === 'number',
  );
  const [pendingReportCount, setPendingReportCount] = useState<number>(
    () => initialProgress?.pendingReportCount ?? 0,
  );
  const [missionActive, setMissionActive] = useState<boolean | undefined>(
    () => initialProgress?.missionActive,
  );
  const [isSwarm, setIsSwarm] = useState<boolean>(() => Boolean(initialProgress?.isSwarm));
  const [expanded, setExpanded] = useState(true);
  const [dismissed, setDismissed] = useState(false);
  const [activeTab, setActiveTab] = useState<'workers' | 'board' | 'notes'>(initialTab ?? 'workers');
  const [stoppingKeys, setStoppingKeys] = useState<Record<string, boolean>>({});
  const [interactingKeys, setInteractingKeys] = useState<Record<string, boolean>>({});
  const [steeringKeys, setSteeringKeys] = useState<Record<string, boolean>>({});
  const [steerInputs, setSteerInputs] = useState<Record<string, string>>({});
  const [workerFeedback, setWorkerFeedback] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [steerOpenKeys, setSteerOpenKeys] = useState<Record<string, boolean>>({});
  const [detailsOpenKeys, setDetailsOpenKeys] = useState<Record<string, boolean>>({});
  const [lastExpandedKey, setLastExpandedKey] = useState<string | null>(null);
  const detailElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const [openDiffKey, setOpenDiffKey] = useState<string | null>(null);
  const [diffByKey, setDiffByKey] = useState<Record<string, DispatchDiffResponse | null>>({});
  const [diffLoadingKey, setDiffLoadingKey] = useState<string | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [boardData, setBoardData] = useState<DispatchMissionBoardResponse | null>(
    () => initialBoard ?? null,
  );
  const [boardLoading, setBoardLoading] = useState(false);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [expandedTaskIds, setExpandedTaskIds] = useState<Record<string, boolean>>({});
  const [nowTick, setNowTick] = useState(() => Date.now());
  const mountedRef = useRef(true);
  const prevMissionActiveRef = useRef(Boolean(initialProgress?.missionActive));
  const lastSubscribedKeyRef = useRef<string | null>(initialProgress ? cleanKey : null);

  useEffect(() => {
    mountedRef.current = true;
    const off = agentDispatchStore.subscribe(() => {
      if (mountedRef.current) setStoreSnap(agentDispatchStore.getSnapshot());
    });
    setStoreSnap(agentDispatchStore.getSnapshot());
    void agentDispatchStore.load().catch(() => {});
    return () => {
      mountedRef.current = false;
      off();
    };
  }, []);

  const dispatchEnabled = useMemo(() => {
    if (!effectiveAgent) return true;
    if (!storeSnap.state) return true;
    const summary = getAgentDispatchSummary(storeSnap.state, effectiveAgent);
    if (summary.enabled) return true;
    return Boolean(
      cleanKey &&
        storeSnap.state.workers.some(
          (w) => w.parentSessionKey === cleanKey && (w.status === 'running' || w.status === 'stopping'),
        ),
    );
  }, [cleanKey, effectiveAgent, storeSnap.state]);

  const applyProgress = useCallback((res: DispatchProgressResponse) => {
    if (!mountedRef.current) return;
    const running = res.workers.filter((w) => w.status === 'running' || w.status === 'stopping');
    const recent = res.recentWorkers ?? [];
    const nextDeadLetters = res.deadLetters ?? [];
    const nextParentBusy = Boolean(res.parentBusy);
    const hasPendingDag = typeof res.pendingDagCount === 'number';
    const nextPendingDag = hasPendingDag ? res.pendingDagCount! : 0;
    const nextPendingReports = res.pendingReportCount ?? 0;
    const nextPendingApprovals =
      res.pendingApprovalCount ??
      running.filter(
        (w) => Boolean(w.pendingInteraction || w.pendingInteractionDetail) || w.alert === 'blocked_interaction',
      ).length;
    const nextMissionActive =
      typeof res.missionActive === 'boolean'
        ? res.missionActive
        : running.length > 0 ||
          nextPendingDag > 0 ||
          nextPendingReports > 0 ||
          nextPendingApprovals > 0 ||
          nextDeadLetters.length > 0 ||
          nextParentBusy;

    setActiveWorkers(running);
    setRecentWorkers(recent);
    setDeadLetters(nextDeadLetters);
    setParentBusy(nextParentBusy);
    setPendingDagCount(nextPendingDag);
    setHasServerPendingDag(hasPendingDag);
    setPendingReportCount(nextPendingReports);
    setMissionActive(nextMissionActive);
    setIsSwarm(Boolean(res.isSwarm));

    // Automatically re-open whenever a new dispatch wave starts or mission becomes active again.
    const missionReopened = !prevMissionActiveRef.current && nextMissionActive;
    const startedNewWave =
      running.length > 0 ||
      nextPendingDag > 0 ||
      nextPendingApprovals > 0 ||
      missionReopened;
    if (startedNewWave) {
      setDismissed(false);
    }
    if (missionReopened) {
      setExpanded(true);
    }
    prevMissionActiveRef.current = nextMissionActive;
    setNowTick(Date.now());
  }, []);

  useEffect(() => {
    const keyChanged = lastSubscribedKeyRef.current !== cleanKey;
    lastSubscribedKeyRef.current = cleanKey;

    if (keyChanged || !cleanKey || !dispatchEnabled) {
      setActiveWorkers([]);
      setRecentWorkers([]);
      setDeadLetters([]);
      setBoardData(null);
      setParentBusy(false);
      setPendingDagCount(0);
      setHasServerPendingDag(false);
      setPendingReportCount(0);
      setMissionActive(false);
      setIsSwarm(false);
      setDismissed(false);
      prevMissionActiveRef.current = false;
    }

    if (!cleanKey || !dispatchEnabled) {
      return;
    }

    const unsubscribe = agentDispatchApi.subscribeProgressEvents(cleanKey, applyProgress, {
      pollIntervalMs,
      onBoard: (board) => {
        if (mountedRef.current) {
          setBoardData(board);
          setBoardError(null);
        }
      },
    });
    return () => {
      unsubscribe();
    };
  }, [cleanKey, dispatchEnabled, applyProgress, pollIntervalMs]);

  // Smooth 1s elapsed timer tick while workers are running.
  useEffect(() => {
    if (activeWorkers.length === 0) return;
    const id = setInterval(() => {
      if (mountedRef.current) setNowTick(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, [activeWorkers.length]);

  const loadBoard = useCallback(
    async (silent = false) => {
      if (!cleanKey) return;
      if (!silent) {
        setBoardLoading(true);
        setBoardError(null);
      }
      try {
        const res = await agentDispatchApi.getMissionBoard(cleanKey);
        if (mountedRef.current) {
          setBoardData(res);
          setBoardError(null);
        }
      } catch (err) {
        if (mountedRef.current && !silent) {
          setBoardError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (mountedRef.current && !silent) setBoardLoading(false);
      }
    },
    [cleanKey],
  );

  // Proactively sync mission board while panel is visible so Overview briefs, progress bar & tab counts stay live.
  useEffect(() => {
    if (!cleanKey || isSwarm) return;
    const hasActiveOrPending =
      activeWorkers.length > 0 ||
      pendingDagCount > 0 ||
      pendingReportCount > 0 ||
      deadLetters.length > 0 ||
      (recentWorkers.length > 0 && parentBusy && missionActive !== false);
    if (!hasActiveOrPending) return;
    if (expanded && (activeTab === 'board' || activeTab === 'notes')) {
      void loadBoard(false);
      return;
    }
    void loadBoard(true);
  }, [
    expanded,
    activeTab,
    cleanKey,
    isSwarm,
    loadBoard,
    activeWorkers.length,
    recentWorkers.length,
    pendingDagCount,
    pendingReportCount,
    deadLetters.length,
    parentBusy,
    missionActive,
  ]);

  const toggleWorkerDetails = useCallback((workerKey: string, nextOpen: boolean) => {
    setDetailsOpenKeys((prev) => ({ ...prev, [workerKey]: nextOpen }));
    setLastExpandedKey(nextOpen ? workerKey : null);
  }, []);

  useEffect(() => {
    if (!lastExpandedKey || !detailsOpenKeys[lastExpandedKey]) return;
    const el = detailElsRef.current.get(lastExpandedKey);
    if (!el) return;
    const scrollFn = () => {
      const container =
        typeof el.closest === 'function' ? el.closest<HTMLElement>('.ad-live-scroll-area') : null;
      if (
        container &&
        typeof container.scrollTop === 'number' &&
        typeof el.getBoundingClientRect === 'function' &&
        typeof container.getBoundingClientRect === 'function'
      ) {
        const elRect = el.getBoundingClientRect();
        const cRect = container.getBoundingClientRect();
        const bottomMargin = 8;
        const deltaDown = elRect.bottom - (cRect.bottom - bottomMargin);
        const maxDown = elRect.top - (cRect.top + bottomMargin);
        if (deltaDown > 0 && maxDown > 0) {
          container.scrollTop += Math.min(deltaDown, maxDown);
        } else if (elRect.top < cRect.top + bottomMargin) {
          container.scrollTop -= cRect.top + bottomMargin - elRect.top;
        }
        return;
      }
      if (typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest', behavior: 'auto' });
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      const rafId = requestAnimationFrame(scrollFn);
      return () => {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      };
    }
    scrollFn();
  }, [lastExpandedKey, detailsOpenKeys]);

  const handleStopWorker = useCallback(
    async (worker: DispatchWorkerLiveProgress) => {
      setStoppingKeys((prev) => ({ ...prev, [worker.workerSessionKey]: true }));
      setWorkerFeedback((prev) => {
        const next = { ...prev };
        delete next[worker.workerSessionKey];
        return next;
      });
      try {
        const res = await agentDispatchApi.stopWorker({
          workerSessionKey: worker.workerSessionKey,
          parentSessionKey: cleanKey ?? undefined,
        });
        if (!mountedRef.current) return;
        const stillRunning = res.workers.filter((w) => w.status === 'running' || w.status === 'stopping');
        setActiveWorkers(stillRunning);
      } catch (err) {
        if (mountedRef.current) {
          setWorkerFeedback((prev) => ({
            ...prev,
            [worker.workerSessionKey]: {
              ok: false,
              text: err instanceof Error ? err.message : String(err),
            },
          }));
        }
      } finally {
        if (mountedRef.current) {
          setStoppingKeys((prev) => ({ ...prev, [worker.workerSessionKey]: false }));
        }
      }
    },
    [cleanKey],
  );

  const handleInteract = useCallback(
    async (worker: DispatchWorkerLiveProgress, decision: 'approve' | 'approve_turn' | 'reject') => {
      if (!cleanKey) return;
      setInteractingKeys((prev) => ({ ...prev, [worker.workerSessionKey]: true }));
      setWorkerFeedback((prev) => {
        const next = { ...prev };
        delete next[worker.workerSessionKey];
        return next;
      });
      try {
        const res = await agentDispatchApi.interactWorker({
          parentSessionKey: cleanKey,
          workerSessionKey: worker.workerSessionKey,
          interactionId: worker.pendingInteractionDetail?.id,
          decision,
        });
        if (!mountedRef.current) return;
        if (!res.ok) {
          setWorkerFeedback((prev) => ({
            ...prev,
            [worker.workerSessionKey]: { ok: false, text: res.error || 'Interaction failed' },
          }));
        } else {
          void agentDispatchApi.getProgress(cleanKey).then(applyProgress).catch(() => {});
        }
      } catch (err) {
        if (mountedRef.current) {
          setWorkerFeedback((prev) => ({
            ...prev,
            [worker.workerSessionKey]: {
              ok: false,
              text: err instanceof Error ? err.message : String(err),
            },
          }));
        }
      } finally {
        if (mountedRef.current) {
          setInteractingKeys((prev) => ({ ...prev, [worker.workerSessionKey]: false }));
        }
      }
    },
    [cleanKey, applyProgress],
  );

  const handleSteer = useCallback(
    async (worker: DispatchWorkerLiveProgress) => {
      if (!cleanKey) return;
      const instruction = (steerInputs[worker.workerSessionKey] ?? '').trim();
      if (!instruction) return;
      setSteeringKeys((prev) => ({ ...prev, [worker.workerSessionKey]: true }));
      setWorkerFeedback((prev) => {
        const next = { ...prev };
        delete next[worker.workerSessionKey];
        return next;
      });
      try {
        const res = await agentDispatchApi.steerWorker({
          parentSessionKey: cleanKey,
          workerSessionKey: worker.workerSessionKey,
          instruction,
        });
        if (!mountedRef.current) return;
        if (!res.ok) {
          setWorkerFeedback((prev) => ({
            ...prev,
            [worker.workerSessionKey]: { ok: false, text: res.error || 'Steer failed' },
          }));
        } else {
          setSteerInputs((prev) => ({ ...prev, [worker.workerSessionKey]: '' }));
          setWorkerFeedback((prev) => ({
            ...prev,
            [worker.workerSessionKey]: { ok: true, text: copy.steerSent },
          }));
        }
      } catch (err) {
        if (mountedRef.current) {
          setWorkerFeedback((prev) => ({
            ...prev,
            [worker.workerSessionKey]: {
              ok: false,
              text: err instanceof Error ? err.message : String(err),
            },
          }));
        }
      } finally {
        if (mountedRef.current) {
          setSteeringKeys((prev) => ({ ...prev, [worker.workerSessionKey]: false }));
        }
      }
    },
    [cleanKey, steerInputs, copy.steerSent],
  );

  const handleToggleDiff = useCallback(
    async (workerSessionKey: string) => {
      if (openDiffKey === workerSessionKey) {
        setOpenDiffKey(null);
        return;
      }
      setOpenDiffKey(workerSessionKey);
      setDiffError(null);
      setDiffLoadingKey(workerSessionKey);
      try {
        const res = await agentDispatchApi.getWorkerDiff(workerSessionKey);
        if (mountedRef.current) {
          setDiffByKey((prev) => ({ ...prev, [workerSessionKey]: res }));
        }
      } catch (err) {
        if (mountedRef.current) {
          setDiffError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (mountedRef.current) setDiffLoadingKey(null);
      }
    },
    [openDiffKey],
  );

  // Merge active + recent workers without duplicates
  const allWorkers = useMemo(() => {
    const seen = new Set<string>();
    const merged: DispatchWorkerLiveProgress[] = [];
    for (const w of activeWorkers) {
      seen.add(w.workerSessionKey);
      merged.push(w);
    }
    for (const w of recentWorkers) {
      if (!seen.has(w.workerSessionKey)) {
        seen.add(w.workerSessionKey);
        merged.push(w);
      }
    }
    return merged;
  }, [activeWorkers, recentWorkers]);

  const approvalWorkers = useMemo(
    () =>
      activeWorkers.filter(
        (w) => Boolean(w.pendingInteraction || w.pendingInteractionDetail) || w.alert === 'blocked_interaction',
      ),
    [activeWorkers],
  );

  const boardTasks = useMemo(() => orderMissionTasks(boardData?.tasks ?? []), [boardData]);
  const boardNotes = useMemo(() => (Array.isArray(boardData?.notes) ? boardData.notes : []), [boardData]);

  const boardProgress = useMemo(() => {
    const progress = getMissionChecklistProgress(boardTasks);
    const liveContext: MissionRoundContext = {
      activeWorkers,
      recentWorkers,
    };
    return {
      ...progress,
      round: getMissionRound(liveContext),
    };
  }, [activeWorkers, recentWorkers, boardTasks]);

  const taskByWorkerKey = useMemo(() => {
    const map = new Map<string, DispatchTaskNode>();
    const rankTask = (task: DispatchTaskNode): number => {
      if (task.status === 'running') return 3;
      if (task.status !== 'superseded') return 2;
      return 1;
    };
    for (const task of boardTasks) {
      const matched = resolveMissionTaskWorker(task, allWorkers);
      if (!matched) continue;
      const existing = map.get(matched.workerSessionKey);
      if (!existing) {
        map.set(matched.workerSessionKey, task);
        continue;
      }
      const nextRank = rankTask(task);
      const prevRank = rankTask(existing);
      if (nextRank > prevRank || (nextRank === prevRank && task.updatedAt >= existing.updatedAt)) {
        map.set(matched.workerSessionKey, task);
      }
    }
    return map;
  }, [boardTasks, allWorkers]);

  const boardPendingDagCount = useMemo(
    () => boardTasks.filter((t) => t.status === 'pending' || t.status === 'blocked').length,
    [boardTasks],
  );
  const effectivePendingDagCount = hasServerPendingDag ? pendingDagCount : boardPendingDagCount;

  if (isSwarm) return null;

  if (!dispatchEnabled) return null;

  const isVisible = shouldShowDispatchLiveBanner({
    hasSessionKey: Boolean(cleanKey),
    activeWorkersCount: activeWorkers.length,
    recentWorkersCount: recentWorkers.length,
    deadLettersCount: deadLetters.length,
    pendingApprovalCount: approvalWorkers.length,
    pendingDagCount: effectivePendingDagCount,
    pendingReportCount,
    parentBusy,
    missionActive,
    dismissed,
  });

  if (!isVisible) return null;

  const runningCount = activeWorkers.length;
  const useBoardCounts = boardProgress.total > 0;
  const nonSupersededFailedWorkersCount = allWorkers.filter(
    (w) => (w.status === 'error' || w.lastStatus === 'error') && !isWorkerSuperseded(w, boardTasks),
  ).length;
  // Derive failedCount from boardProgress.failed when board tasks exist so header & progress bar never contradict.
  const failedCount = useBoardCounts ? boardProgress.failed : nonSupersededFailedWorkersCount;
  const completedWorkersCount = allWorkers.filter(
    (w) =>
      w.status !== 'running' &&
      w.status !== 'stopping' &&
      w.status !== 'error' &&
      w.lastStatus !== 'error' &&
      (w.lastStatus === 'completed' || Boolean(w.lastCompletedAt)),
  ).length;
  const effectiveWorkersCount = allWorkers.filter((w) => !isWorkerSuperseded(w, boardTasks)).length;
  const hasWarningAlert =
    approvalWorkers.length > 0 ||
    deadLetters.length > 0 ||
    activeWorkers.some(
      (w) => w.alert === 'stalled' || w.alert === 'blocked_interaction' || w.alert === 'error_loop',
    );
  const totalChangedFiles = allWorkers.reduce((acc, w) => acc + (w.changedFilesCount || 0), 0);

  // Unified progress numbers (prefer mission board tasks when available, otherwise derive from workers)
  const progTotal = useBoardCounts ? boardProgress.total : Math.max(effectiveWorkersCount, completedWorkersCount);
  const progDone = useBoardCounts ? boardProgress.completed : completedWorkersCount;
  const progActive = useBoardCounts ? Math.max(boardProgress.active, runningCount) : runningCount;
  const progPercent = progTotal > 0 ? Math.min(100, Math.max(0, Math.round((progDone / progTotal) * 100))) : 0;
  const progActivePercent =
    progTotal > 0 && progActive > 0
      ? Math.min(Math.max(0, 100 - progPercent), Math.max(12, Math.round((progActive / progTotal) * 65)))
      : 0;

  // Mission elapsed time (longest live worker or total settled elapsed)
  const missionElapsedMs = allWorkers.reduce((maxMs, w) => {
    const isRun = w.status === 'running' || w.status === 'stopping';
    const ms = isRun && w.startedAt > 0 ? Math.max(w.elapsedMs, nowTick - w.startedAt) : w.elapsedMs;
    return Math.max(maxMs, ms || 0);
  }, 0);

  const primaryWorker =
    activeWorkers[0] ??
    allWorkers.find((w) => !isWorkerSuperseded(w, boardTasks)) ??
    allWorkers[0] ??
    null;
  const primaryWorkerTask = primaryWorker ? taskByWorkerKey.get(primaryWorker.workerSessionKey) ?? null : null;
  const primaryWorkerSuperseded = primaryWorker ? isWorkerSuperseded(primaryWorker, boardTasks) : false;
  const primaryAction = primaryWorker
    ? extractWorkerLiveAction(primaryWorker, copy, {
        superseded: primaryWorkerSuperseded,
        replacementLabel: primaryWorkerSuperseded
          ? findReplacementTaskLabel(boardTasks, primaryWorkerTask)
          : undefined,
      })
    : null;
  const collapsedTicker = primaryWorker && primaryAction
    ? `${primaryWorker.targetAlias}: ${primaryAction.verb ? `${primaryAction.verb} ` : ''}${primaryAction.text}`
    : '';

  const renderProgressStrip = (showRound: boolean) => (
    <div className="ad-board-progress" data-dispatch-board-progress="">
      <div
        className="ad-board-bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={progTotal}
        aria-valuenow={progDone}
        aria-label={copy.boardCompleted(progDone, progTotal)}
      >
        {progPercent > 0 && (
          <span className="ad-board-bar-fill" style={{ width: `${progPercent}%` }} />
        )}
        {progActivePercent > 0 && (
          <span
            className="ad-board-bar-active"
            style={{
              left: `${progPercent > 0 ? Math.min(98, progPercent + 0.5) : 0}%`,
              width: `${progActivePercent}%`,
            }}
          />
        )}
      </div>
      <div className="ad-board-progress-stats">
        <span className="ad-board-completed" data-dispatch-board-completed={progDone}>
          <span className="ad-board-frac">
            {progDone}/{progTotal}
          </span>
          <span className="ad-board-done-lbl">{copy.progressDone}</span>
        </span>
        {progActive > 0 ? (
          <>
            {showRound && <span className="ad-live-sep" aria-hidden="true">·</span>}
            <span className="ad-board-active">{copy.dockRunningLong(progActive)}</span>
          </>
        ) : failedCount > 0 ? (
          <span className="ad-board-failed">{copy.dockFailed(failedCount)}</span>
        ) : null}
        {showRound && (
          <>
            <span className="ad-live-sep" aria-hidden="true">·</span>
            <span className="ad-board-round" data-dispatch-board-round={boardProgress.round}>
              {copy.boardRound(boardProgress.round)}
            </span>
          </>
        )}
      </div>
    </div>
  );

  return (
    <div
      className={`ad-live-dock ad-live-drawer${hasWarningAlert ? ' has-warn' : ''}${expanded ? ' is-open' : ' is-collapsed'}${runningCount === 0 ? ' is-settled' : ''}`}
      data-kitsune-dispatch-live=""
      data-running-count={runningCount}
      data-pending-approval-count={approvalWorkers.length}
      data-parent-busy={parentBusy ? 'true' : 'false'}
      data-mission-active={missionActive === false ? 'false' : 'true'}
      role="status"
      aria-live="polite"
    >
      {/* Unified Header Bar (Expanded 44px / Collapsed 42px single-line bar) */}
      <div className="ad-live-hd">
        <button
          type="button"
          className="ad-live-toggle"
          aria-expanded={expanded}
          aria-label={expanded ? copy.collapse : copy.expand}
          onClick={() => setExpanded((v) => !v)}
        >
          <span className={`ad-live-ico${hasWarningAlert ? ' is-warn' : ''}`} aria-hidden="true">
            <SwarmGridIcon />
          </span>
          <span className="ad-live-title">{copy.dockTitle}</span>

          {!expanded && (
            <>
              <span className="ad-live-mini-track" aria-hidden="true">
                {progPercent > 0 && (
                  <span className="ad-live-mini-fill" style={{ width: `${progPercent}%` }} />
                )}
                {progActivePercent > 0 && (
                  <span
                    className="ad-live-mini-active"
                    style={{
                      left: `${progPercent}%`,
                      width: `${progActivePercent}%`,
                    }}
                  />
                )}
              </span>
              <span className="ad-live-collapsed-stat">
                <b>
                  {progDone}/{progTotal}
                </b>{' '}
                {copy.progressDone}
              </span>
              {runningCount > 0 ? (
                <span className="ad-live-collapsed-run">{copy.dockRunningLong(runningCount)}</span>
              ) : failedCount > 0 ? (
                <span className="ad-live-collapsed-err">{copy.dockFailed(failedCount)}</span>
              ) : (
                <span className="ad-live-collapsed-ok">{copy.dockAllDone}</span>
              )}
              {collapsedTicker && (
                <>
                  <span className="ad-live-sep" aria-hidden="true">·</span>
                  <span className="ad-live-summary" title={collapsedTicker}>
                    {collapsedTicker}
                  </span>
                </>
              )}
            </>
          )}

          <span className="ad-live-meta">
            <span className="ad-live-hd-metrics">
              {expanded && (
                <>
                  <span>
                    {runningCount > 0
                      ? copy.dockRunningLong(runningCount)
                      : failedCount > 0
                        ? copy.dockFailed(failedCount)
                        : copy.dockAllDone}
                  </span>
                  <span className="ad-live-sep" aria-hidden="true">·</span>
                </>
              )}
              <span>{copy.boardRound(boardProgress.round)}</span>
              {missionElapsedMs > 0 && (
                <>
                  <span className="ad-live-sep" aria-hidden="true">·</span>
                  <span className="ad-live-hd-mono">{formatElapsed(missionElapsedMs)}</span>
                </>
              )}
              {totalChangedFiles > 0 && expanded && (
                <>
                  <span className="ad-live-sep" aria-hidden="true">·</span>
                  <span className="ad-live-hd-mono">{copy.filesCount(totalChangedFiles)}</span>
                </>
              )}
            </span>
            <span className="ad-live-hd-chev">
              <ChevronIcon expanded={!expanded} direction="down" />
            </span>
          </span>
        </button>

        {runningCount === 0 && (
          <button
            type="button"
            className="ad-live-dismiss"
            data-dispatch-live-dismiss=""
            title={copy.dismiss}
            aria-label={copy.dismiss}
            onClick={() => setDismissed(true)}
          >
            ×
          </button>
        )}
      </div>

      {/* Inline Needs-You Approval Strip (always visible when any worker awaits approval) */}
      {approvalWorkers.length > 0 && (
        <div className="ad-approval-bar" data-dispatch-approval-bar="" role="alert">
          {approvalWorkers.map((w) => {
            const busy = Boolean(interactingKeys[w.workerSessionKey]);
            const fb = workerFeedback[w.workerSessionKey];
            const title = w.pendingInteractionDetail?.title || w.pendingInteraction || copy.approvalRequired;
            const detail = w.pendingInteractionDetail?.detail;
            return (
              <div
                key={`appr-${w.workerSessionKey}`}
                className="ad-approval-row"
                data-dispatch-approval-worker={w.workerSessionKey}
              >
                <div className="ad-approval-copy">
                  <span className="ad-approval-badge">{copy.approvalRequired}</span>
                  <span className="ad-approval-alias">{w.targetAlias}</span>
                  <span className="ad-approval-text" title={detail ? `${title}: ${detail}` : title}>
                    {title}
                    {detail ? ` — ${detail}` : ''}
                  </span>
                </div>
                <div className="ad-approval-acts">
                  <button
                    type="button"
                    className="ad-live-btn is-approve"
                    data-dispatch-approve={w.workerSessionKey}
                    disabled={busy}
                    onClick={() => void handleInteract(w, 'approve')}
                  >
                    {copy.approveOnce}
                  </button>
                  <button
                    type="button"
                    className="ad-live-btn is-approve-turn"
                    data-dispatch-approve-turn={w.workerSessionKey}
                    disabled={busy}
                    onClick={() => void handleInteract(w, 'approve_turn')}
                  >
                    {copy.approveTurn}
                  </button>
                  <button
                    type="button"
                    className="ad-live-btn is-danger"
                    data-dispatch-reject={w.workerSessionKey}
                    disabled={busy}
                    onClick={() => void handleInteract(w, 'reject')}
                  >
                    {copy.reject}
                  </button>
                </div>
                {fb && !fb.ok && (
                  <div className="ad-live-inline-err" role="alert">
                    {fb.text}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Dead-letter delivery warning banner */}
      {deadLetters.length > 0 && (
        <div className="ad-deadletter-bar" data-dispatch-deadletters="" role="alert">
          <strong>{copy.deadLetterTitle(deadLetters.length)}:</strong>{' '}
          {deadLetters.map((d) => `${d.targetAlias} (${d.error})`).join(' · ')}
        </div>
      )}

      {/* Expandable Swarm Drawer Body */}
      {expanded && (
        <div className="ad-live-drawer-body" data-dispatch-live-drawer-body="">
          {/* Sleek Underline Tab Bar: 概览 | 任务清单 N | 笔记 N */}
          <div className="ad-live-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'workers'}
              className={`ad-live-tab${activeTab === 'workers' ? ' is-active' : ''}`}
              onClick={() => setActiveTab('workers')}
            >
              <span>{copy.tabOverview}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'board'}
              data-dispatch-tab-board=""
              className={`ad-live-tab${activeTab === 'board' ? ' is-active' : ''}`}
              onClick={() => setActiveTab('board')}
            >
              <span>{copy.tabChecklist}</span>
              {boardTasks.length > 0 && (
                <span className="ad-live-tab-num">
                  {boardProgress.total > 0 ? boardProgress.total : boardTasks.length}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'notes'}
              data-dispatch-tab-notes=""
              className={`ad-live-tab${activeTab === 'notes' ? ' is-active' : ''}`}
              onClick={() => setActiveTab('notes')}
            >
              <span>{copy.tabNotes}</span>
              {boardNotes.length > 0 && <span className="ad-live-tab-num">{boardNotes.length}</span>}
            </button>
          </div>

          {activeTab === 'workers' ? (
            <div className="ad-live-scroll-area">
              {progTotal > 0 && renderProgressStrip(false)}
              <div className="ad-live-list">
                {allWorkers.length === 0 && (
                  <div className="ad-board-empty">
                    {effectivePendingDagCount > 0 ? copy.boardWaitingDeps : copy.dockAllDone}
                  </div>
                )}
                {allWorkers.map((w) => {
                  const isRunning = w.status === 'running' || w.status === 'stopping';
                  const isStopping = Boolean(stoppingKeys[w.workerSessionKey]) || w.status === 'stopping';
                  const isSteering = Boolean(steeringKeys[w.workerSessionKey]);
                  const modelLabel = formatDispatchModelLabel(w.workerModel);
                  const liveElapsed =
                    isRunning && w.startedAt > 0 ? Math.max(w.elapsedMs, nowTick - w.startedAt) : w.elapsedMs;
                  const stepText = describeWorkerStep(w, copy.phaseWorking);
                  const isWarn =
                    w.alert === 'stalled' || w.alert === 'blocked_interaction' || w.alert === 'error_loop';
                  const matchedTask = taskByWorkerKey.get(w.workerSessionKey) ?? null;
                  const workerSuperseded = isWorkerSuperseded(w, boardTasks);
                  const replacementLabel = workerSuperseded
                    ? findReplacementTaskLabel(boardTasks, matchedTask)
                    : '';
                  const statusBadge = resolveWorkerDisplayStatus(w, copy, workerSuperseded);
                  const feedback = workerFeedback[w.workerSessionKey];
                  const isDiffOpen = openDiffKey === w.workerSessionKey;
                  const isSteerOpen = Boolean(steerOpenKeys[w.workerSessionKey]);
                  const isDetailsOpen = Boolean(detailsOpenKeys[w.workerSessionKey]);
                  const round = getMissionRound({ activeWorkers, recentWorkers }, w);
                  const liveAction = extractWorkerLiveAction(w, copy, {
                    superseded: workerSuperseded,
                    replacementLabel,
                  });
                  const taskBrief =
                    (matchedTask ? summarizeTaskTitle(matchedTask.task, 58) : '') ||
                    (w.lastSummary && cleanSingleLine(w.lastSummary, 58) !== liveAction.text
                      ? summarizeTaskTitle(w.lastSummary, 58)
                      : '') ||
                    modelLabel ||
                    '';
                  const recentTools = Array.isArray(w.recentTools) ? w.recentTools : [];
                  const outputLines = Array.isArray(w.recentOutputLines) ? w.recentOutputLines : [];
                  const avatarTone = resolveAgentAvatarTone(w.workerAgent);
                  const avatarDotClass =
                    statusBadge.tone === 'running'
                      ? 'is-running'
                      : statusBadge.tone === 'warn' || statusBadge.tone === 'stopping'
                        ? 'is-warn'
                        : statusBadge.tone === 'err'
                          ? 'is-err'
                          : statusBadge.tone === 'ok'
                            ? 'is-done'
                            : 'is-muted';

                  return (
                    <div
                      key={w.workerSessionKey}
                      className={`ad-live-row${isWarn ? ' is-warn' : ''}${!isRunning ? ' is-settled' : ''}${workerSuperseded ? ' is-superseded' : ''}${isDetailsOpen ? ' is-expanded' : ''}`}
                      data-dispatch-live-worker={w.workerSessionKey}
                      data-dispatch-worker-superseded={workerSuperseded ? 'true' : undefined}
                    >
                      <div className="ad-live-row-header">
                        <button
                          type="button"
                          className="ad-live-row-trigger"
                          aria-expanded={isDetailsOpen}
                          data-dispatch-details-toggle={w.workerSessionKey}
                          onClick={() => toggleWorkerDetails(w.workerSessionKey, !isDetailsOpen)}
                        >
                          <span className={`ad-live-avatar is-agent-${avatarTone}`} aria-hidden="true">
                            {BrandIcon ? (
                              <BrandIcon brand={w.workerAgent} size={15} />
                            ) : (
                              <span className="ad-live-monogram">{getAgentMonogram(w.workerAgent)}</span>
                            )}
                            <span className={`ad-live-avatar-dot ${avatarDotClass}`} />
                          </span>

                          <span className="ad-live-row-main">
                            <span className="ad-live-row-top">
                              <span className="ad-live-alias" title={w.targetAlias}>
                                {w.targetAlias}
                              </span>
                              {taskBrief && (
                                <>
                                  <span className="ad-live-sep" aria-hidden="true">·</span>
                                  <span className="ad-live-brief" title={taskBrief}>
                                    {taskBrief}
                                  </span>
                                </>
                              )}
                            </span>

                            <span className="ad-live-row-step" title={liveAction.fullTitle}>
                              <span
                                className={`ad-live-cmd-pfx${liveAction.isDone ? ' is-done' : ''}`}
                                aria-hidden="true"
                              >
                                {liveAction.prefix}
                              </span>
                              {liveAction.verb && <span className="ad-live-cmd-verb">{liveAction.verb}</span>}
                              <span className="ad-live-step-txt">{liveAction.text}</span>
                            </span>
                          </span>
                        </button>

                        <div className="ad-live-row-meta">
                          {w.changedFilesCount > 0 && (
                            <>
                              <button
                                type="button"
                                className={`ad-live-files-btn${isDiffOpen ? ' is-active' : ''}`}
                                data-dispatch-live-diff={w.workerSessionKey}
                                title={copy.diffTitle}
                                onClick={() => void handleToggleDiff(w.workerSessionKey)}
                              >
                                {copy.filesCount(w.changedFilesCount)}
                              </button>
                              <span className="ad-live-sep" aria-hidden="true">·</span>
                            </>
                          )}
                          <span className="ad-live-dur">{formatElapsed(liveElapsed)}</span>
                          <span className={`ad-live-status is-${statusBadge.tone}`}>
                            <StatusPillGlyph tone={statusBadge.tone} />
                            <span>{statusBadge.label}</span>
                          </span>
                          <button
                            type="button"
                            className="ad-live-row-chev"
                            aria-expanded={isDetailsOpen}
                            aria-label={isDetailsOpen ? copy.detailsHide : copy.detailsShow}
                            onClick={() => toggleWorkerDetails(w.workerSessionKey, !isDetailsOpen)}
                          >
                            <ChevronIcon expanded={isDetailsOpen} />
                          </button>
                        </div>
                      </div>

                      {/* Expandable inline action & detail sub-panel */}
                      {isDetailsOpen && (
                        <div
                          ref={(el) => {
                            if (el) detailElsRef.current.set(w.workerSessionKey, el);
                            else detailElsRef.current.delete(w.workerSessionKey);
                          }}
                          className="ad-worker-details"
                          data-dispatch-worker-details={w.workerSessionKey}
                        >
                          <div className="ad-worker-detail-bar">
                            <div className="ad-live-row-acts">
                              {isRunning && (
                                <button
                                  type="button"
                                  className={`ad-live-btn is-compact${isSteerOpen ? ' is-active' : ''}`}
                                  aria-expanded={isSteerOpen}
                                  data-dispatch-steer-toggle={w.workerSessionKey}
                                  onClick={() =>
                                    setSteerOpenKeys((prev) => ({ ...prev, [w.workerSessionKey]: !isSteerOpen }))
                                  }
                                >
                                  {copy.steerToggle}
                                </button>
                              )}
                              {w.changedFilesCount > 0 && (
                                <button
                                  type="button"
                                  className={`ad-live-btn is-compact${isDiffOpen ? ' is-active' : ''}`}
                                  onClick={() => void handleToggleDiff(w.workerSessionKey)}
                                >
                                  {copy.diffTitle}
                                </button>
                              )}
                              {onOpenSession && (
                                <button
                                  type="button"
                                  className="ad-live-btn is-compact"
                                  data-dispatch-live-open={w.workerSessionKey}
                                  title={copy.openSubSession}
                                  onClick={() => onOpenSession(w.workerSessionKey)}
                                >
                                  <ExternalIcon />
                                  <span>{copy.openSubSession}</span>
                                </button>
                              )}
                              {isRunning && (
                                <button
                                  type="button"
                                  className="ad-live-btn is-danger is-compact"
                                  data-dispatch-live-stop={w.workerSessionKey}
                                  disabled={isStopping}
                                  title={copy.stopWorker}
                                  onClick={() => void handleStopWorker(w)}
                                >
                                  <StopIcon />
                                  <span>{isStopping ? copy.stopping : copy.stopWorker}</span>
                                </button>
                              )}
                            </div>

                            <div className="ad-worker-detail-badges">
                              <span className="ad-live-round" data-dispatch-round={round}>
                                {copy.boardRound(round)}
                              </span>
                              {w.toolCallCount > 0 && (
                                <span className="ad-live-count">{copy.toolsCount(w.toolCallCount)}</span>
                              )}
                              {modelLabel && (
                                <span className="ad-worker-detail-model" title={modelLabel}>
                                  {modelLabel}
                                </span>
                              )}
                              {w.verifyResult && (
                                <span
                                  className={`ad-live-verify is-${w.verifyResult.status}`}
                                  title={w.verifyResult.command ?? copy.verifyLabels[w.verifyResult.status]}
                                  data-dispatch-verify={w.verifyResult.status}
                                >
                                  {copy.verifyLabels[w.verifyResult.status]}
                                </span>
                              )}
                              {w.alert && (
                                <span
                                  className={`ad-live-alert${isWarn ? ' is-warn' : ' is-info'}`}
                                  title={w.alertDetail ?? copy.alerts[w.alert]}
                                  data-dispatch-live-alert={w.alert}
                                >
                                  {copy.alerts[w.alert]}
                                </span>
                              )}
                            </div>
                          </div>

                          {isRunning && isSteerOpen && (
                            <form
                              className="ad-steer-row"
                              onSubmit={(ev) => {
                                ev.preventDefault();
                                void handleSteer(w);
                              }}
                            >
                              <input
                                type="text"
                                className="ad-steer-input"
                                data-dispatch-steer-input={w.workerSessionKey}
                                placeholder={copy.steerPlaceholder}
                                value={steerInputs[w.workerSessionKey] ?? ''}
                                disabled={isSteering}
                                onChange={(ev) =>
                                  setSteerInputs((prev) => ({ ...prev, [w.workerSessionKey]: ev.target.value }))
                                }
                              />
                              <button
                                type="submit"
                                className="ad-live-btn"
                                data-dispatch-steer-send={w.workerSessionKey}
                                disabled={isSteering || !(steerInputs[w.workerSessionKey] ?? '').trim()}
                              >
                                {copy.steerSend}
                              </button>
                            </form>
                          )}

                          {recentTools.length > 0 && (
                            <div className="ad-live-tools">
                              {recentTools.slice(-8).map((tool, idx) => {
                                const shortName = formatShortToolName(tool.name);
                                const toolSummary = cleanSingleLine(tool.summary, 64);
                                return (
                                  <span
                                    key={`${tool.name}-${idx}`}
                                    className={`ad-live-tool-pill is-${tool.status}`}
                                    title={tool.summary ? `${tool.name}: ${tool.summary}` : tool.name}
                                  >
                                    <span className="ad-live-tool-verb">{shortName}</span>
                                    {toolSummary && <span className="ad-live-tool-sum">{toolSummary}</span>}
                                  </span>
                                );
                              })}
                            </div>
                          )}

                          {outputLines.length > 0 ? (
                            <LiveOutputTail lines={outputLines} />
                          ) : (
                            <div className="ad-worker-detail-note" title={stepText}>
                              {stepText}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Inline Diff Preview Panel */}
                      {isDiffOpen && (
                        <DiffPreviewPanel
                          diff={diffByKey[w.workerSessionKey] ?? null}
                          loading={diffLoadingKey === w.workerSessionKey}
                          error={diffError}
                          copy={copy}
                          onClose={() => setOpenDiffKey(null)}
                        />
                      )}

                      {/* Visible Feedback / Error Row */}
                      {feedback && (
                        <div
                          className={feedback.ok ? 'ad-live-inline-ok' : 'ad-live-inline-err'}
                          role={feedback.ok ? 'status' : 'alert'}
                        >
                          {feedback.text}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : activeTab === 'board' ? (
            /* Tab 2: Task Checklist (Swarm aesthetic) */
            <div className="ad-board-list" data-dispatch-board-panel="">
              {boardLoading && !boardData ? (
                <div className="ad-board-empty">{copy.boardLoading}</div>
              ) : boardError ? (
                <div className="ad-live-inline-err" role="alert">
                  {boardError}
                </div>
              ) : boardTasks.length === 0 ? (
                <div className="ad-board-empty">{copy.boardEmpty}</div>
              ) : (
                <>
                  {renderProgressStrip(true)}
                  <div className="ad-board-checklist">
                    {boardTasks.map((task, idx) => {
                      const worker = resolveMissionTaskWorker(task, allWorkers);
                      const round = getMissionRound({ activeWorkers, recentWorkers }, worker);
                      const badge = resolveTaskStatusBadge(task, copy);
                      const title = summarizeTaskTitle(task.task);
                      const taskExpanded = Boolean(expandedTaskIds[task.taskId]);
                      const liveElapsed =
                        worker && (worker.status === 'running' || worker.status === 'stopping') && worker.startedAt > 0
                          ? Math.max(worker.elapsedMs, nowTick - worker.startedAt)
                          : worker?.elapsedMs ?? 0;
                      const liveSub =
                        task.status === 'running' && worker ? extractWorkerLiveAction(worker, copy) : null;
                      const waitRefs =
                        (task.status === 'pending' || task.status === 'blocked') && task.dependsOn.length > 0
                          ? formatDependencyIndices(boardTasks, task.dependsOn)
                          : '';

                      return (
                        <div
                          key={task.taskId}
                          className={`ad-board-row is-${task.status}${taskExpanded ? ' is-open' : ''}`}
                          data-dispatch-task={task.taskId}
                          data-dispatch-task-status={task.status}
                        >
                          <button
                            type="button"
                            className="ad-board-row-main"
                            aria-expanded={taskExpanded}
                            aria-controls={`ad-board-detail-${task.taskId}`}
                            data-dispatch-task-toggle={task.taskId}
                            onClick={() =>
                              setExpandedTaskIds((prev) => ({ ...prev, [task.taskId]: !taskExpanded }))
                            }
                          >
                            <span className="ad-board-glyph-cell">
                              <TaskStatusGlyph status={task.status} />
                            </span>
                            <span className="ad-board-idx">{idx + 1}.</span>
                            <span className="ad-board-center">
                              <span className="ad-board-title" title={title}>
                                {title}
                              </span>
                              {liveSub && (
                                <span className="ad-board-live-sub" title={liveSub.fullTitle}>
                                  <span className="ad-live-cmd-pfx" aria-hidden="true">
                                    {liveSub.prefix}
                                  </span>
                                  {liveSub.verb && <span className="ad-live-cmd-verb">{liveSub.verb}</span>}
                                  <span className="ad-board-live-txt">{liveSub.text}</span>
                                </span>
                              )}
                            </span>
                            <span className="ad-board-row-meta">
                              {waitRefs ? (
                                <span className="ad-board-owner">{copy.boardWaitingRefs(waitRefs)}</span>
                              ) : (
                                <span className="ad-board-owner">
                                  <span className="ad-board-alias" title={task.targetAlias}>
                                    {task.targetAlias}
                                  </span>
                                  {' · '}
                                  {copy.boardRound(round)}
                                  {task.status === 'running' && liveElapsed > 0 ? (
                                    <>
                                      {' · '}
                                      <span className="ad-board-elapsed">{formatElapsed(liveElapsed)}</span>
                                    </>
                                  ) : null}
                                </span>
                              )}
                              <span className={`ad-board-state is-${badge.tone}`}>
                                <StatusPillGlyph tone={badge.tone} />
                                <span>{badge.label}</span>
                              </span>
                              <span className="ad-live-row-chev-static" aria-hidden="true">
                                <ChevronIcon expanded={taskExpanded} />
                              </span>
                            </span>
                          </button>

                          {taskExpanded && (
                            <div
                              id={`ad-board-detail-${task.taskId}`}
                              className="ad-board-detail"
                              data-dispatch-task-detail={task.taskId}
                            >
                              <div className="ad-board-detail-copy">
                                {summarizeTaskSnippet(task.task) || title}
                              </div>
                              {task.summary && (
                                <div className="ad-board-detail-note" title={task.summary}>
                                  <strong>{copy.boardSummary}:</strong> {task.summary}
                                </div>
                              )}
                              {task.status === 'superseded' && task.supersededBy && (
                                <div className="ad-board-detail-note" data-dispatch-task-superseded-by={task.supersededBy}>
                                  {copy.boardSupersededBy(
                                    findReplacementTaskLabel(boardTasks, task) || task.supersededBy,
                                  )}
                                </div>
                              )}
                              {task.error &&
                                (task.status === 'superseded' ? (
                                  <div className="ad-board-detail-note">{task.error}</div>
                                ) : (
                                  <div className="ad-live-inline-err" role="alert">
                                    {task.error}
                                  </div>
                                ))}
                              {task.dependsOn.length > 0 && (
                                <div className="ad-board-detail-note">
                                  <strong>{copy.boardDependsOn}:</strong>{' '}
                                  {task.dependsOn.map((dep) => formatDependencyLabel(boardTasks, dep)).join(' · ')}
                                </div>
                              )}
                              {onOpenSession && task.workerSessionKey && (
                                <button
                                  type="button"
                                  className="ad-live-btn is-compact"
                                  data-dispatch-task-open={task.workerSessionKey}
                                  onClick={() => onOpenSession(task.workerSessionKey!)}
                                >
                                  <ExternalIcon />
                                  <span>{copy.openSubSession}</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          ) : (
            /* Tab 3: Shared Blackboard Notes */
            <div className="ad-notes-list" data-dispatch-notes-panel="">
              {boardLoading && !boardData ? (
                <div className="ad-board-empty">{copy.boardLoading}</div>
              ) : boardError ? (
                <div className="ad-live-inline-err" role="alert">
                  {boardError}
                </div>
              ) : boardNotes.length === 0 ? (
                <div className="ad-board-empty">{copy.notesEmpty}</div>
              ) : (
                boardNotes.map((note) => (
                  <div key={note.id} className="ad-board-note" data-dispatch-note={note.id}>
                    <div className="ad-board-note-head">
                      <span className={`ad-board-note-kind is-${note.kind}`}>
                        {copy.noteKindLabels[note.kind]}
                      </span>
                      <span className="ad-board-note-author">{note.author}</span>
                    </div>
                    <div className="ad-board-note-txt">{note.text}</div>
                    {Array.isArray(note.files) && note.files.length > 0 && (
                      <div className="ad-board-note-files">
                        {note.files.map((file, idx) => (
                          <span key={`${file}-${idx}`} className="ad-board-note-file">
                            {file}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
