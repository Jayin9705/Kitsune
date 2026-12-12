/**
 * Main-Chat Mission Dock & Expandable Task Drawer for Kitsune Agent Dispatch.
 *
 * Mounted directly above the main chat composer in `vendor/renderer/assets/back-link-CjrrYOzb.js`.
 * Features:
 * - Real-time SSE push via `agentDispatchApi.subscribeProgressEvents` with adaptive polling fallback
 * - Compact 1-line mission bar (`N 任务 · X 运行 · Y 待审批`) that stays visible after completion with `×` dismiss
 * - Inline amber Needs-You Approval Strip (`批准本次 / 本轮允许 / 拒绝`)
 * - Expandable worker cards with status/verify badges, tool timeline, auto-scrolling output tail (`aria-live="off"`),
 *   inline unified Diff Preview Panel, 1-line Direct Steer input, View Sub-session, and Stop controls
 * - Mission Board / Blackboard sub-tab showing DAG task dependencies & shared notes + dead-letter alerts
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
import { DispatchRouteIcon, type NativeBrandIconComponent } from './AgentDispatchPicker';
import { agentDispatchApi, agentDispatchStore, getAgentDispatchSummary } from './agentDispatchStore';

export interface AgentDispatchLiveBannerProps {
  sessionKey?: string | null;
  agentId?: string | null;
  locale?: string;
  BrandIcon?: NativeBrandIconComponent;
  onOpenSession?: (sessionKey: string) => void;
  /** Optional polling interval override (ms) for testing. */
  pollIntervalMs?: number;
}

export interface LiveBannerCopy {
  dockTasks: (n: number) => string;
  dockRunning: (n: number) => string;
  dockPendingApproval: (n: number) => string;
  dockAllDone: string;
  dockFailed: (n: number) => string;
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
  tabWorkers: string;
  tabBoard: string;
  boardLoading: string;
  boardEmpty: string;
  boardTasksTitle: string;
  boardNotesTitle: string;
  boardDependsOn: string;
  boardSummary: string;
  boardCompleted: (done: number, total: number) => string;
  boardActive: (n: number) => string;
  boardRound: (n: number) => string;
  boardWaitingDeps: string;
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
  statusIdle: string;
  verifyLabels: Record<DispatchVerifyStatus, string>;
  taskStatusLabels: Record<DispatchTaskStatus, string>;
  noteKindLabels: Record<DispatchBoardNoteKind, string>;
  alerts: Record<DispatchWatchdogAlert, string>;
}

export const LIVE_COPY: Record<ExtrasLocale, LiveBannerCopy> = {
  'zh-CN': {
    dockTasks: (n) => `${n} 任务`,
    dockRunning: (n) => `${n} 运行`,
    dockPendingApproval: (n) => `${n} 待审批`,
    dockAllDone: '已完成',
    dockFailed: (n) => `${n} 失败`,
    filesCount: (n) => `${n} 文件`,
    toolsCount: (n) => `${n} 步工具`,
    openSubSession: '查看子会话',
    stopWorker: '停止',
    stopping: '停止中…',
    expand: '展开任务抽屉',
    collapse: '收起任务抽屉',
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
    tabWorkers: '执行器',
    tabBoard: '任务板',
    boardLoading: '加载任务板中…',
    boardEmpty: '暂无协作任务或黑板记录',
    boardTasksTitle: '任务依赖图',
    boardNotesTitle: '共享黑板',
    boardDependsOn: '依赖',
    boardSummary: '任务摘要',
    boardCompleted: (done, total) => `已完成 ${done}/${total}`,
    boardActive: (n) => `进行中 ${n}`,
    boardRound: (n) => `第 ${n} 轮`,
    boardWaitingDeps: '等待前置',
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
    statusIdle: '空闲',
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
    dockTasks: (n) => `${n} task${n === 1 ? '' : 's'}`,
    dockRunning: (n) => `${n} running`,
    dockPendingApproval: (n) => `${n} awaiting approval`,
    dockAllDone: 'Completed',
    dockFailed: (n) => `${n} failed`,
    filesCount: (n) => `${n} file${n === 1 ? '' : 's'}`,
    toolsCount: (n) => `${n} tool${n === 1 ? '' : 's'}`,
    openSubSession: 'View Sub-session',
    stopWorker: 'Stop',
    stopping: 'Stopping…',
    expand: 'Expand task drawer',
    collapse: 'Collapse task drawer',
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
    tabWorkers: 'Workers',
    tabBoard: 'Mission Board',
    boardLoading: 'Loading mission board…',
    boardEmpty: 'No DAG tasks or blackboard notes yet',
    boardTasksTitle: 'Task Graph',
    boardNotesTitle: 'Shared Blackboard',
    boardDependsOn: 'Depends on',
    boardSummary: 'Task summary',
    boardCompleted: (done, total) => `Done ${done}/${total}`,
    boardActive: (n) => `Active ${n}`,
    boardRound: (n) => `Round ${n}`,
    boardWaitingDeps: 'Waiting on dependency',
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
    statusIdle: 'Idle',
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
    dockTasks: (n) => `${n} タスク`,
    dockRunning: (n) => `${n} 実行中`,
    dockPendingApproval: (n) => `${n} 承認待ち`,
    dockAllDone: '完了',
    dockFailed: (n) => `${n} 失敗`,
    filesCount: (n) => `${n} ファイル`,
    toolsCount: (n) => `${n} ステップ`,
    openSubSession: '子セッション',
    stopWorker: '停止',
    stopping: '停止中…',
    expand: 'タスクドロワーを展開',
    collapse: 'タスクドロワーを折りたたむ',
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
    tabWorkers: '実行者',
    tabBoard: 'タスクボード',
    boardLoading: 'タスクボードを読み込み中…',
    boardEmpty: 'タスクや共有メモはまだありません',
    boardTasksTitle: 'タスク依存グラフ',
    boardNotesTitle: '共有ブラックボード',
    boardDependsOn: '依存',
    boardSummary: 'タスク概要',
    boardCompleted: (done, total) => `完了 ${done}/${total}`,
    boardActive: (n) => `実行中 ${n}`,
    boardRound: (n) => `第 ${n} ラウンド`,
    boardWaitingDeps: '依存待ち',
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
    statusIdle: '待機中',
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

function findRawTaskLine(raw: string): string {
  let inFence = false;
  for (const rawLine of raw.split(/\r?\n/)) {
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
        .replace(/[*_`~]/g, ''),
    ).replace(/\s+/g, ' ');
    if (/^[|:\-\s]+$/.test(cleaned)) continue;
    if (cleaned) return cleaned;
  }
  return '';
}

function clampTaskTitle(raw: string, maxLen = DEFAULT_TASK_TITLE_LEN): string {
  const limit = Number.isFinite(maxLen) && maxLen > 0 ? Math.floor(maxLen) : DEFAULT_TASK_TITLE_LEN;
  const flat = raw.replace(/<\/?([A-Za-z][\w:-]*)\b[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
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
 * markup and display-only Markdown are removed before selecting the first meaningful line.
 */
export function summarizeTaskTitle(rawTask: string, maxLen = DEFAULT_TASK_TITLE_LEN): string {
  if (typeof rawTask !== 'string' || !rawTask.trim()) return '';
  const firstLine = findRawTaskLine(rawTask.replace(/\r\n?/g, '\n'));
  if (!firstLine) return '';
  return clampTaskTitle(firstLine, maxLen);
}

function summarizeTaskSnippet(rawTask: string, maxLen = TASK_SNIPPET_LEN): string {
  if (typeof rawTask !== 'string' || !rawTask.trim()) return '';
  let inFence = false;
  const lines: string[] = [];
  for (const rawLine of rawTask.replace(/\r\n?/g, '\n').split('\n')) {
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
  percent: number;
  round: number;
}

export interface MissionRoundContext {
  activeWorkers: readonly DispatchWorkerLiveProgress[];
  recentWorkers: readonly DispatchWorkerLiveProgress[];
}

/**
 * Derives the board strip from task states. Worker turns are intentionally not
 * counted here: a reused worker session can have many prior turns, while the
 * current mission still starts at round one.
 */
export function getMissionChecklistProgress(
  tasks: readonly DispatchTaskNode[],
): MissionChecklistProgress {
  const total = tasks.length;
  const completed = tasks.filter((task) => task.status === 'completed').length;
  const active = tasks.filter((task) => task.status === 'running').length;
  return {
    total,
    completed,
    active,
    percent: total > 0 ? Math.min(100, Math.max(0, Math.round((completed / total) * 100))) : 0,
    round: 1,
  };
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

function taskStatusSymbol(status: DispatchTaskStatus): string {
  if (status === 'completed') return '✓';
  if (status === 'running') return '';
  if (status === 'failed') return '✕';
  if (status === 'stopped') return '—';
  return '○';
}

function getBoardTaskMeta(
  task: DispatchTaskNode,
  worker: DispatchWorkerLiveProgress | null,
  copy: LiveBannerCopy,
  now: number,
  taskRound: number,
): { label: string; tone: string; round: number; title: string } {
  const round = worker ? Math.max(1, worker.correctionRounds + 1) : taskRound;
  if (task.status === 'completed') {
    return { label: copy.statusCompleted, tone: 'ok', round, title: copy.statusCompleted };
  }
  if (task.status === 'failed') {
    return { label: copy.statusFailed, tone: 'err', round, title: task.error || copy.statusFailed };
  }
  if (task.status === 'stopped') {
    return { label: copy.statusStopped, tone: 'muted', round, title: task.summary || copy.statusStopped };
  }
  if (task.status === 'blocked') {
    return {
      label: copy.taskStatusLabels.blocked,
      tone: 'blocked',
      round,
      title: task.dependsOn.length > 0 ? `${copy.boardDependsOn}: ${task.dependsOn.join(', ')}` : copy.statusIdle,
    };
  }
  if (task.status === 'pending') {
    return {
      label: task.dependsOn.length > 0 ? copy.boardWaitingDeps : copy.taskStatusLabels.pending,
      tone: 'muted',
      round,
      title: task.dependsOn.length > 0 ? `${copy.boardDependsOn}: ${task.dependsOn.join(', ')}` : '',
    };
  }
  if (!worker) {
    return { label: copy.statusRunning, tone: 'running', round, title: '' };
  }
  const liveElapsed =
    worker.status === 'running' && worker.startedAt > 0
      ? Math.max(worker.elapsedMs, now - worker.startedAt)
      : worker.elapsedMs;
  if (worker.status === 'running') {
    return {
      label: `${copy.statusRunning} · ${formatElapsed(liveElapsed)}`,
      tone: 'running',
      round,
      title: describeWorkerStep(worker, copy.phaseWorking),
    };
  }
  const display = resolveWorkerDisplayStatus(worker, copy);
  return { ...display, round, title: describeWorkerStep(worker, display.label) };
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

function formatActivitySummary(
  worker: DispatchWorkerLiveProgress,
  copy: LiveBannerCopy,
  now: number,
): string {
  const elapsed =
    worker.status === 'running' && worker.startedAt > 0
      ? Math.max(worker.elapsedMs, now - worker.startedAt)
      : worker.elapsedMs;
  const did = worker.status === 'running' ? copy.statusRunning : resolveWorkerDisplayStatus(worker, copy).label;
  if (worker.pendingInteractionDetail?.title) {
    return `等待审批：${worker.pendingInteractionDetail.title}`;
  }
  if (worker.pendingInteraction) return `等待审批：${worker.pendingInteraction}`;
  if (worker.error) return `执行失败：${worker.error}`;
  const tool = worker.activeTool ?? worker.recentTools[worker.recentTools.length - 1] ?? null;
  if (tool) {
    const name = formatShortToolName(tool.name) || 'tool';
    const summary = tool.summary?.replace(/\s+/g, ' ').trim();
    return summary
      ? `${did} ${name} · ${summary} · ${formatElapsed(elapsed)}`
      : `${did} ${name} · ${formatElapsed(elapsed)}`;
  }
  if (worker.lastSummary) return `${did} · ${worker.lastSummary} · ${formatElapsed(elapsed)}`;
  if (worker.textPreview) return `${did} · ${worker.textPreview} · ${formatElapsed(elapsed)}`;
  return `${did} · ${copy.phaseWorking} · ${formatElapsed(elapsed)}`;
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
  const lastTool = worker.recentTools[worker.recentTools.length - 1];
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

function resolveWorkerDisplayStatus(
  w: DispatchWorkerLiveProgress,
  copy: LiveBannerCopy,
): { label: string; tone: 'running' | 'stopping' | 'ok' | 'err' | 'muted' } {
  if (w.status === 'running') return { label: copy.statusRunning, tone: 'running' };
  if (w.status === 'stopping') return { label: copy.statusStopping, tone: 'stopping' };
  if (w.status === 'error' || w.lastStatus === 'error') return { label: copy.statusFailed, tone: 'err' };
  if (w.lastStatus === 'stopped') return { label: copy.statusStopped, tone: 'muted' };
  if (w.lastStatus === 'completed' || w.lastCompletedAt) return { label: copy.statusCompleted, tone: 'ok' };
  return { label: copy.statusIdle, tone: 'muted' };
}

function ChevronIcon({ expanded }: { expanded: boolean }): React.ReactElement {
  return (
    <svg
      width={12}
      height={12}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`ad-live-chev${expanded ? ' is-open' : ''}`}
      aria-hidden="true"
    >
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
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
    <svg width={10} height={10} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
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
}: AgentDispatchLiveBannerProps): React.ReactElement | null {
  const loc = normalizeLocale(locale);
  const copy = LIVE_COPY[loc];

  const cleanKey = typeof sessionKey === 'string' && sessionKey.trim() ? sessionKey.trim() : null;
  const effectiveAgent = useMemo(() => {
    if (typeof agentId === 'string' && agentId.trim()) return agentId.trim();
    if (cleanKey && cleanKey.includes(':')) return cleanKey.split(':')[0];
    return '';
  }, [agentId, cleanKey]);

  const [storeSnap, setStoreSnap] = useState(() => agentDispatchStore.getSnapshot());
  const [activeWorkers, setActiveWorkers] = useState<DispatchWorkerLiveProgress[]>([]);
  const [recentWorkers, setRecentWorkers] = useState<DispatchWorkerLiveProgress[]>([]);
  const [deadLetters, setDeadLetters] = useState<DispatchDeadLetterSummary[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [activeTab, setActiveTab] = useState<'workers' | 'board'>('workers');
  const [stoppingKeys, setStoppingKeys] = useState<Record<string, boolean>>({});
  const [interactingKeys, setInteractingKeys] = useState<Record<string, boolean>>({});
  const [steeringKeys, setSteeringKeys] = useState<Record<string, boolean>>({});
  const [steerInputs, setSteerInputs] = useState<Record<string, string>>({});
  const [workerFeedback, setWorkerFeedback] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [steerOpenKeys, setSteerOpenKeys] = useState<Record<string, boolean>>({});
  const [detailsOpenKeys, setDetailsOpenKeys] = useState<Record<string, boolean>>({});
  const [openDiffKey, setOpenDiffKey] = useState<string | null>(null);
  const [diffByKey, setDiffByKey] = useState<Record<string, DispatchDiffResponse | null>>({});
  const [diffLoadingKey, setDiffLoadingKey] = useState<string | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [boardData, setBoardData] = useState<DispatchMissionBoardResponse | null>(null);
  const [boardLoading, setBoardLoading] = useState(false);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [expandedTaskIds, setExpandedTaskIds] = useState<Record<string, boolean>>({});
  const [nowTick, setNowTick] = useState(() => Date.now());
  const mountedRef = useRef(true);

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
    setActiveWorkers(running);
    setRecentWorkers(recent);
    setDeadLetters(res.deadLetters ?? []);
    if (running.length > 0) {
      setDismissed(false);
    }
    setNowTick(Date.now());
  }, []);

  useEffect(() => {
    if (!cleanKey || !dispatchEnabled) {
      setActiveWorkers([]);
      setRecentWorkers([]);
      setDeadLetters([]);
      return;
    }

    const unsubscribe = agentDispatchApi.subscribeProgressEvents(cleanKey, applyProgress, {
      pollIntervalMs,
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

  const loadBoard = useCallback(async () => {
    if (!cleanKey) return;
    setBoardLoading(true);
    setBoardError(null);
    try {
      const res = await agentDispatchApi.getMissionBoard(cleanKey);
      if (mountedRef.current) setBoardData(res);
    } catch (err) {
      if (mountedRef.current) {
        setBoardError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) setBoardLoading(false);
    }
  }, [cleanKey]);

  useEffect(() => {
    if (expanded && activeTab === 'board' && cleanKey) {
      void loadBoard();
    }
  }, [expanded, activeTab, cleanKey, loadBoard, activeWorkers.length, recentWorkers.length]);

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
          // Refresh immediately after approval/rejection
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
  const boardTasks = useMemo(
    () => orderMissionTasks(boardData?.tasks ?? []),
    [boardData],
  );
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
  }, [activeWorkers, recentWorkers, ...boardTasks.map((task) => task.status)]);

  if (!cleanKey) return null;
  if (allWorkers.length === 0 && deadLetters.length === 0) return null;
  if (dismissed && activeWorkers.length === 0) return null;

  const runningCount = activeWorkers.length;
  const failedCount = allWorkers.filter((w) => w.status === 'error' || w.lastStatus === 'error').length;
  const hasWarningAlert =
    approvalWorkers.length > 0 ||
    deadLetters.length > 0 ||
    activeWorkers.some(
      (w) => w.alert === 'stalled' || w.alert === 'blocked_interaction' || w.alert === 'error_loop',
    );
  const totalChangedFiles = allWorkers.reduce((acc, w) => acc + w.changedFilesCount, 0);
  const dockSummaryText = formatDockSummary(
    allWorkers.length,
    runningCount,
    approvalWorkers.length,
    failedCount,
    copy,
  );
  const primaryStep = allWorkers[0] ? describeWorkerStep(allWorkers[0], copy.phaseWorking) : '';

  return (
    <div
      className={`ad-live-dock ad-live-drawer${hasWarningAlert ? ' has-warn' : ''}${expanded ? ' is-open' : ''}${runningCount === 0 ? ' is-settled' : ''}`}
      data-kitsune-dispatch-live=""
      data-running-count={runningCount}
      data-pending-approval-count={approvalWorkers.length}
      role="status"
      aria-live="polite"
    >
      {/* Compact 1-line Mission Bar */}
      <div className="ad-live-hd">
        <button
          type="button"
          className="ad-live-toggle"
          aria-expanded={expanded}
          aria-label={expanded ? copy.collapse : copy.expand}
          onClick={() => setExpanded((v) => !v)}
        >
          <span
            className={`ad-live-dot${hasWarningAlert ? ' is-warn' : runningCount === 0 ? (failedCount > 0 ? ' is-err' : ' is-done') : ''}`}
            aria-hidden="true"
          />
          <span className="ad-live-ico" aria-hidden="true">
            <DispatchRouteIcon size={12} />
          </span>
          <span className="ad-live-title">{dockSummaryText}</span>
          {!expanded && primaryStep && (
            <span className="ad-live-summary" title={primaryStep}>
              {primaryStep}
            </span>
          )}
          <span className="ad-live-meta">
            {totalChangedFiles > 0 && (
              <span className="ad-live-chip">{copy.filesCount(totalChangedFiles)}</span>
            )}
            <ChevronIcon expanded={expanded} />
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

      {/* Expandable Task Drawer Body */}
      {expanded && (
        <div className="ad-live-drawer-body" data-dispatch-live-drawer-body="">
          {/* Sub-tabs: Workers / Mission Board */}
          <div className="ad-live-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'workers'}
              className={`ad-live-tab${activeTab === 'workers' ? ' is-active' : ''}`}
              onClick={() => setActiveTab('workers')}
            >
              {copy.tabWorkers} ({allWorkers.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'board'}
              data-dispatch-tab-board=""
              className={`ad-live-tab${activeTab === 'board' ? ' is-active' : ''}`}
              onClick={() => setActiveTab('board')}
            >
              {copy.tabBoard}
              {boardData && boardData.tasks.length > 0 ? ` (${boardData.tasks.length})` : ''}
            </button>
          </div>

          {activeTab === 'workers' ? (
            <div className="ad-live-list">
              {allWorkers.length === 0 && <div className="ad-board-empty">{copy.dockAllDone}</div>}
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
                const statusBadge = resolveWorkerDisplayStatus(w, copy);
                const feedback = workerFeedback[w.workerSessionKey];
                const isDiffOpen = openDiffKey === w.workerSessionKey;
                const isSteerOpen = Boolean(steerOpenKeys[w.workerSessionKey]);
                const isDetailsOpen = Boolean(detailsOpenKeys[w.workerSessionKey]);
                const round = getMissionRound(
                  { activeWorkers, recentWorkers },
                  w,
                );
                const activity = formatActivitySummary(w, copy, nowTick);

                return (
                  <div
                    key={w.workerSessionKey}
                    className={`ad-live-row${isWarn ? ' is-warn' : ''}${!isRunning ? ' is-settled' : ''}`}
                    data-dispatch-live-worker={w.workerSessionKey}
                  >
                    <div className="ad-live-row-header">
                      <div className="ad-live-row-main">
                        <div className="ad-live-row-top">
                          <span className="ad-live-brand" aria-hidden="true">
                            {BrandIcon ? (
                              <BrandIcon brand={w.workerAgent} size={13} />
                            ) : (
                              <span className="ad-live-monogram">{getAgentMonogram(w.workerAgent)}</span>
                            )}
                          </span>
                          <span className="ad-live-alias" title={w.targetAlias}>
                            {w.targetAlias}
                          </span>
                          <span className={`ad-live-status is-${statusBadge.tone}`}>{statusBadge.label}</span>
                          <span className="ad-live-round" data-dispatch-round={round}>
                            {copy.boardRound(round)}
                          </span>
                        </div>

                        <div className="ad-live-row-step" title={activity}>
                          <span className="ad-live-step-txt">{activity}</span>
                        </div>
                      </div>

                      <div className="ad-live-row-meta">
                        <span className="ad-live-dur">{formatElapsed(liveElapsed)}</span>
                        {w.toolCallCount > 0 && <span className="ad-live-count">{copy.toolsCount(w.toolCallCount)}</span>}
                        {w.changedFilesCount > 0 && (
                          <button
                            type="button"
                            className={`ad-live-files-btn${isDiffOpen ? ' is-active' : ''}`}
                            data-dispatch-live-diff={w.workerSessionKey}
                            onClick={() => void handleToggleDiff(w.workerSessionKey)}
                          >
                            {copy.filesCount(w.changedFilesCount)}
                          </button>
                        )}
                      </div>
                      <div className="ad-live-row-acts">
                        {isRunning && (
                          <button
                            type="button"
                            className={`ad-live-btn is-compact${isSteerOpen ? ' is-active' : ''}`}
                            aria-expanded={isSteerOpen}
                            data-dispatch-steer-toggle={w.workerSessionKey}
                            onClick={() => setSteerOpenKeys((prev) => ({ ...prev, [w.workerSessionKey]: !isSteerOpen }))}
                          >
                            {copy.steerToggle}
                          </button>
                        )}
                        <button
                          type="button"
                          className={`ad-live-btn is-compact${isDetailsOpen ? ' is-active' : ''}`}
                          aria-expanded={isDetailsOpen}
                          data-dispatch-details-toggle={w.workerSessionKey}
                          onClick={() =>
                            setDetailsOpenKeys((prev) => ({ ...prev, [w.workerSessionKey]: !isDetailsOpen }))
                          }
                        >
                          {isDetailsOpen ? copy.detailsHide : copy.detailsShow}
                        </button>
                        {onOpenSession && (
                          <button
                            type="button"
                            className="ad-live-btn is-compact"
                            data-dispatch-live-open={w.workerSessionKey}
                            title={copy.openSubSession}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              onOpenSession(w.workerSessionKey);
                            }}
                          >
                            <ExternalIcon />
                            <span>{copy.openTaskSession}</span>
                          </button>
                        )}
                        {isRunning && (
                          <button
                            type="button"
                            className="ad-live-btn is-danger is-compact"
                            data-dispatch-live-stop={w.workerSessionKey}
                            disabled={isStopping}
                            title={copy.stopWorker}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              void handleStopWorker(w);
                            }}
                          >
                            <StopIcon />
                            <span>{isStopping ? copy.stopping : copy.stopWorker}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {isDetailsOpen && (
                      <div className="ad-worker-details" data-dispatch-worker-details={w.workerSessionKey}>
                        {modelLabel && (
                          <div className="ad-worker-detail-note" title={modelLabel}>
                            {modelLabel}
                          </div>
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
                        {w.recentTools.length > 0 && (
                          <div className="ad-live-tools">
                            {w.recentTools.slice(-5).map((tool, idx) => (
                              <span
                                key={`${tool.name}-${idx}`}
                                className={`ad-live-tool-pill is-${tool.status}`}
                                title={tool.summary ? `${tool.name}: ${tool.summary}` : tool.name}
                              >
                                {formatShortToolName(tool.name)}
                              </span>
                            ))}
                          </div>
                        )}
                        {w.recentOutputLines && w.recentOutputLines.length > 0 ? (
                          <LiveOutputTail lines={w.recentOutputLines} />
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
          ) : (
            /* Mission Board / Blackboard Sub-tab */
            <div className="ad-board-list" data-dispatch-board-panel="">
              {boardLoading && !boardData ? (
                <div className="ad-board-empty">{copy.boardLoading}</div>
              ) : boardError ? (
                <div className="ad-live-inline-err" role="alert">
                  {boardError}
                </div>
              ) : !boardData || (boardData.tasks.length === 0 && boardData.notes.length === 0) ? (
                <div className="ad-board-empty">{copy.boardEmpty}</div>
              ) : (
                <>
                  {boardData.tasks.length > 0 && (
                    <div className="ad-board-sec">
                      <div className="ad-board-progress" data-dispatch-board-progress="">
                        <div className="ad-board-progress-top">
                          <span className="ad-board-completed" data-dispatch-board-completed={boardProgress.completed}>
                            {copy.boardCompleted(boardProgress.completed, boardProgress.total)}
                          </span>
                          <span className="ad-board-active">{copy.boardActive(boardProgress.active)}</span>
                          <span className="ad-board-round" data-dispatch-board-round={boardProgress.round}>
                            {copy.boardRound(boardProgress.round)}
                          </span>
                          <span className="ad-board-count">{boardProgress.completed}/{boardProgress.total}</span>
                        </div>
                        <div
                          className="ad-board-bar"
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={boardProgress.total}
                          aria-valuenow={boardProgress.completed}
                          aria-label={copy.boardCompleted(boardProgress.completed, boardProgress.total)}
                        >
                          <span className="ad-board-bar-fill" style={{ width: `${boardProgress.percent}%` }} />
                        </div>
                      </div>

                      <div className="ad-board-checklist">
                        {boardTasks.map((task, idx) => {
                          const worker = resolveMissionTaskWorker(
                            task,
                            allWorkers,
                          );
                          const round = getMissionRound(
                            { activeWorkers, recentWorkers },
                            worker,
                          );
                          const meta = getBoardTaskMeta(task, worker, copy, nowTick, round);
                          const title = summarizeTaskTitle(task.task);
                          const expanded = Boolean(expandedTaskIds[task.taskId]);
                          return (
                            <div
                              key={task.taskId}
                              className={`ad-board-row is-${task.status}${expanded ? ' is-open' : ''}${meta.tone === 'blocked' ? ' is-blocked' : ''}`}
                              data-dispatch-task={task.taskId}
                              data-dispatch-task-status={task.status}
                            >
                              <button
                                type="button"
                                className="ad-board-row-main"
                                aria-expanded={expanded}
                                aria-controls={`ad-board-detail-${task.taskId}`}
                                data-dispatch-task-toggle={task.taskId}
                                onClick={() =>
                                  setExpandedTaskIds((prev) => ({ ...prev, [task.taskId]: !expanded }))
                                }
                              >
                                <span
                                  className={`ad-board-status is-${task.status}${task.status === 'running' ? ' is-live' : ''}`}
                                  aria-hidden="true"
                                >
                                  {taskStatusSymbol(task.status)}
                                </span>
                                <span className="ad-board-idx">{idx + 1}.</span>
                                <span className="ad-board-title" title={title}>{title}</span>
                                <span className="ad-board-row-meta">
                                  <span className="ad-board-alias" title={task.targetAlias}>{task.targetAlias}</span>
                                  <span className="ad-board-round-pill">{copy.boardRound(meta.round)}</span>
                                  <span className={`ad-board-state is-${meta.tone}`} title={meta.title}>{meta.label}</span>
                                </span>
                              </button>
                              {expanded && (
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
                                  {task.error && (
                                    <div className="ad-live-inline-err" role="alert">{task.error}</div>
                                  )}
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
                    </div>
                  )}

                  {boardData.notes.length > 0 && (
                    <div className="ad-board-sec">
                      <div className="ad-board-sec-hd">{copy.boardNotesTitle}</div>
                      {boardData.notes.map((note) => (
                        <div key={note.id} className="ad-board-note" data-dispatch-note={note.id}>
                          <span className={`ad-board-note-kind is-${note.kind}`}>
                            {copy.noteKindLabels[note.kind]}
                          </span>
                          <span className="ad-board-note-author">{note.author}</span>
                          <span className="ad-board-note-txt">{note.text}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
