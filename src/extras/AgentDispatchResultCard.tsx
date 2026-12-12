/**
 * Native Left-Aligned Collapsible Card for `<dispatch-result>` Agent Dispatch wakeups.
 *
 * Mounted via `u2` in `vendor/renderer/assets/back-link-CjrrYOzb.js` (`kitsuneDispatchResultWrap`)
 * so delegated worker reports render as calm, Kitsune-native sub-agent/tool cards (matching
 * Dark & Light themes) instead of right-aligned raw-XML user bubbles.
 *
 * Supports:
 * - Single-worker result cards (collapsed by default with crisp 1-line preview)
 * - Multi-worker Wait-All batch cards (unified summary header + stacked collapsible rows)
 * - Optional `<dispatch-pending running="N">` trailer notice
 * - Safe fallback to native `lxe` user bubble whenever input is malformed or mixed prose
 */

import React, { useCallback, useMemo, useState } from 'react';
import {
  formatDispatchModelLabel,
  type DispatchDiffResponse,
  type DispatchVerifyStatus,
} from '../../shared/dispatch-types';
import { DispatchRouteIcon, type NativeBrandIconComponent } from './AgentDispatchPicker';
import { agentDispatchApi } from './agentDispatchStore';
import { normalizeLocale, type ExtrasLocale } from './api';

// ---------------------------------------------------------------------------
// Public Parser Types
// ---------------------------------------------------------------------------

export interface ParsedDispatchChangedFile {
  path: string;
  added?: number;
  removed?: number;
  binary?: boolean;
}

export interface ParsedDispatchUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  totalTokens?: number;
  raw: string;
}

export interface ParsedDispatchResultItem {
  target: string;
  agent: string;
  model: string | null;
  workerSessionKey: string;
  status: 'completed' | 'error';
  reused: boolean;
  turns: number;
  durationMs: number;
  error: string | null;
  verify: DispatchVerifyStatus | null;
  verifyDetail: string | null;
  changedFiles: ParsedDispatchChangedFile[];
  usage: ParsedDispatchUsage | null;
  reply: string;
}

export interface ParsedDispatchPending {
  running: number;
  message: string;
}

export interface ParsedDispatchResultMessage {
  items: ParsedDispatchResultItem[];
  pending: ParsedDispatchPending | null;
}

export interface ParsedDispatchCheckItem {
  target: string;
  agent: string;
  model: string | null;
  workerSessionKey: string;
  reason: string;
  elapsedMs: number;
  correctionRounds: number;
  maxCorrectionRounds: number;
  trigger: string;
  phase: string;
  activeTool: string | null;
  recentTools: string | null;
  pendingInteraction: string | null;
  changedFiles: ParsedDispatchChangedFile[];
  latestOutput: string;
  rawBody: string;
}

export interface ParsedDispatchCheckMessage {
  checks: ParsedDispatchCheckItem[];
}

// ---------------------------------------------------------------------------
// Pure XML / Result Message Parser
// ---------------------------------------------------------------------------

export function unescapeXmlAttr(value: string): string {
  return value.replace(/&(amp|quot|lt|gt|apos|#39|#x27);/g, (match, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'quot':
        return '"';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'apos':
      case '#39':
      case '#x27':
        return "'";
      default:
        return match;
    }
  });
}

function parseXmlTagOpening(
  src: string,
  startPos: number,
  tagName: string,
): { attrs: Record<string, string>; endPos: number } | null {
  const prefix = `<${tagName}`;
  if (!src.startsWith(prefix, startPos)) return null;
  let pos = startPos + prefix.length;
  if (pos >= src.length) return null;
  const boundary = src[pos];
  if (boundary !== '>' && !/\s/.test(boundary)) return null;

  const attrs: Record<string, string> = {};
  while (pos < src.length) {
    while (pos < src.length && /\s/.test(src[pos])) pos += 1;
    if (pos >= src.length) return null;
    if (src[pos] === '>') {
      return { attrs, endPos: pos + 1 };
    }
    const nameMatch = /^[A-Za-z_][A-Za-z0-9_:-]*/.exec(src.slice(pos));
    if (!nameMatch) return null;
    const name = nameMatch[0];
    pos += name.length;
    while (pos < src.length && /\s/.test(src[pos])) pos += 1;
    if (src[pos] !== '=') return null;
    pos += 1;
    while (pos < src.length && /\s/.test(src[pos])) pos += 1;
    const quote = src[pos];
    if (quote !== '"' && quote !== "'") return null;
    pos += 1;
    const closeQuote = src.indexOf(quote, pos);
    if (closeQuote === -1) return null;
    attrs[name] = unescapeXmlAttr(src.slice(pos, closeQuote));
    pos = closeQuote + 1;
  }
  return null;
}

function splitTopLevelComma(input: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')' && depth > 0) {
      depth -= 1;
    } else if (ch === ',' && depth === 0) {
      const part = input.slice(start, i).trim();
      if (part) out.push(part);
      start = i + 1;
    }
  }
  const tail = input.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function parseChangedFilesLine(rawList: string): ParsedDispatchChangedFile[] {
  const files: ParsedDispatchChangedFile[] = [];
  for (const entry of splitTopLevelComma(rawList)) {
    const statMatch = /^(.*?)\s*\(([^()]+)\)$/.exec(entry);
    if (statMatch) {
      const filePath = statMatch[1].trim();
      const statTokens = statMatch[2]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      let added: number | undefined;
      let removed: number | undefined;
      let binary = false;
      let recognized = false;
      for (const tok of statTokens) {
        const diffMatch = /^\+(\d+)\/-(\d+)$/.exec(tok);
        if (diffMatch) {
          added = Number(diffMatch[1]);
          removed = Number(diffMatch[2]);
          recognized = true;
        } else if (tok.toLowerCase() === 'binary') {
          binary = true;
          recognized = true;
        }
      }
      if (recognized && filePath) {
        files.push({
          path: filePath,
          ...(added !== undefined ? { added } : {}),
          ...(removed !== undefined ? { removed } : {}),
          ...(binary ? { binary: true } : {}),
        });
        continue;
      }
    }
    if (entry) {
      files.push({ path: entry });
    }
  }
  return files;
}

function parseUsageLine(rawUsage: string): ParsedDispatchUsage | null {
  const trimmed = rawUsage.trim();
  if (!trimmed) return null;
  const usage: ParsedDispatchUsage = { raw: trimmed };
  let matched = false;
  for (const token of trimmed.split(/\s+/)) {
    const kv = /^([A-Za-z]+)=(\d+)$/.exec(token);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const num = Number(kv[2]);
    if (!Number.isFinite(num)) continue;
    if (key === 'in' || key === 'input') {
      usage.inputTokens = num;
      matched = true;
    } else if (key === 'out' || key === 'output') {
      usage.outputTokens = num;
      matched = true;
    } else if (key === 'cached' || key === 'cacheread') {
      usage.cachedInputTokens = num;
      matched = true;
    } else if (key === 'total') {
      usage.totalTokens = num;
      matched = true;
    }
  }
  return matched ? usage : null;
}

function parseVerifyStatus(raw: string | undefined): DispatchVerifyStatus | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  if (norm === 'passed' || norm === 'pass' || norm === 'ok') return 'passed';
  if (norm === 'failed' || norm === 'fail' || norm === 'error') return 'failed';
  if (norm === 'pending' || norm === 'running') return 'pending';
  if (norm === 'skipped' || norm === 'skip') return 'skipped';
  return null;
}

function parseDispatchBody(
  rawBody: string,
  allowErrorHeader: boolean,
): {
  error: string | null;
  verify: DispatchVerifyStatus | null;
  verifyDetail: string | null;
  changedFiles: ParsedDispatchChangedFile[];
  usage: ParsedDispatchUsage | null;
  reply: string;
} {
  const lines = rawBody.split('\n');
  let idx = 0;
  while (idx < lines.length && lines[idx].trim() === '') idx += 1;

  let error: string | null = null;
  let verify: DispatchVerifyStatus | null = null;
  let verifyDetail: string | null = null;
  let changedFiles: ParsedDispatchChangedFile[] = [];
  let usage: ParsedDispatchUsage | null = null;
  let seenError = false;
  let seenVerify = false;
  let seenFiles = false;
  let seenUsage = false;

  while (idx < lines.length) {
    const line = lines[idx];
    if (allowErrorHeader && !seenError && line.startsWith('Error: ')) {
      error = line.slice('Error: '.length).trim() || null;
      seenError = true;
      idx += 1;
      continue;
    }
    if (!seenVerify && line.startsWith('Verify: ')) {
      const rest = line.slice('Verify: '.length).trim();
      const firstWord = rest.split(/[\s(]/)[0];
      const parsedVerify = parseVerifyStatus(firstWord);
      if (parsedVerify) {
        verify = parsedVerify;
        verifyDetail = rest;
        seenVerify = true;
        idx += 1;
        continue;
      }
    }
    if (!seenFiles && line.startsWith('Changed files: ')) {
      changedFiles = parseChangedFilesLine(line.slice('Changed files: '.length));
      seenFiles = true;
      idx += 1;
      continue;
    }
    if (!seenUsage && line.startsWith('Usage: ')) {
      const parsedUsage = parseUsageLine(line.slice('Usage: '.length));
      if (parsedUsage) {
        usage = parsedUsage;
        seenUsage = true;
        idx += 1;
        continue;
      }
    }
    break;
  }

  const remaining = lines.slice(idx).join('\n').trim();
  const reply = remaining === '(no text output)' ? '' : remaining;
  return { error, verify, verifyDetail, changedFiles, usage, reply };
}

function findAnchoredClosingTag(src: string, bodyStart: number): { closeLineStart: number; afterClose: number } | null {
  const closeTag = '</dispatch-result>';
  const nextBoundaryRe = /^\s*(?:$|<dispatch-result(?:\s|>)|<dispatch-pending(?:\s|>))/;

  // Handle inline empty block: <dispatch-result ...></dispatch-result>
  if (src.startsWith(closeTag, bodyStart)) {
    const afterEmpty = bodyStart + closeTag.length;
    if (nextBoundaryRe.test(src.slice(afterEmpty))) {
      return { closeLineStart: bodyStart, afterClose: afterEmpty };
    }
  }

  let lineStart = bodyStart;
  let inFence: { ch: '`' | '~'; len: number } | null = null;
  let fallbackMatch: { closeLineStart: number; afterClose: number } | null = null;

  while (lineStart <= src.length) {
    const nlIdx = src.indexOf('\n', lineStart);
    const lineEnd = nlIdx === -1 ? src.length : nlIdx;
    const line = src.slice(lineStart, lineEnd);
    const trimmed = line.trim();

    if (trimmed === closeTag) {
      const tagPos = src.indexOf(closeTag, lineStart);
      const afterClose = tagPos + closeTag.length;
      if (nextBoundaryRe.test(src.slice(afterClose))) {
        if (!inFence) {
          return { closeLineStart: lineStart, afterClose };
        }
        fallbackMatch = { closeLineStart: lineStart, afterClose };
      }
    } else {
      const fenceMatch = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
      if (fenceMatch) {
        const ch = fenceMatch[1][0] as '`' | '~';
        const len = fenceMatch[1].length;
        if (!inFence) {
          inFence = { ch, len };
        } else if (inFence.ch === ch && len >= inFence.len && fenceMatch[2].trim() === '') {
          inFence = null;
        }
      }
    }

    if (nlIdx === -1) break;
    lineStart = nlIdx + 1;
  }

  return fallbackMatch;
}

/**
 * Parse a `<dispatch-result ...>...</dispatch-result>` wakeup prompt (1 or N blocks + optional
 * `<dispatch-pending running="N">...</dispatch-pending>` trailer).
 *
 * Returns `null` if the text is malformed, truncated, or mixed with unrelated prose so callers
 * can safely fall back to the native message bubble.
 */
export function parseDispatchResultMessage(text: string): ParsedDispatchResultMessage | null {
  if (typeof text !== 'string' || !text.includes('<dispatch-result')) return null;

  const src = text.replace(/\r\n?/g, '\n');
  let pos = 0;
  const skipWs = () => {
    while (pos < src.length && /\s/.test(src[pos])) pos += 1;
  };

  skipWs();
  if (!src.startsWith('<dispatch-result', pos)) return null;

  const items: ParsedDispatchResultItem[] = [];

  while (pos < src.length) {
    skipWs();
    if (!src.startsWith('<dispatch-result', pos)) break;

    const open = parseXmlTagOpening(src, pos, 'dispatch-result');
    if (!open) return null;

    const { attrs, endPos } = open;
    const target = (attrs.target ?? '').trim();
    const agent = (attrs.agent ?? '').trim();
    const workerSessionKey = (attrs.workerSessionKey ?? '').trim();
    if (!target && !agent && !workerSessionKey) return null;

    let bodyStart = endPos;
    if (src[bodyStart] === '\n') bodyStart += 1;

    const closed = findAnchoredClosingTag(src, bodyStart);
    if (!closed) return null;

    let bodyEnd = closed.closeLineStart;
    if (bodyEnd > bodyStart && src[bodyEnd - 1] === '\n') {
      bodyEnd -= 1;
    }
    const rawBody = src.slice(bodyStart, bodyEnd);
    const { error, verify: bodyVerify, verifyDetail, changedFiles, usage, reply } = parseDispatchBody(
      rawBody,
      attrs.status !== 'completed',
    );
    const verify = parseVerifyStatus(attrs.verify) ?? bodyVerify;

    const status: 'completed' | 'error' = attrs.status === 'error' || (Boolean(error) && attrs.status !== 'completed')
      ? 'error'
      : 'completed';
    const reused = attrs.reused === 'true';
    const parsedTurns = Number.parseInt(attrs.turns ?? '', 10);
    const turns = Number.isFinite(parsedTurns) && parsedTurns >= 0 ? parsedTurns : 1;
    const parsedDuration = Number.parseInt(attrs.durationMs ?? '', 10);
    const durationMs = Number.isFinite(parsedDuration) && parsedDuration > 0 ? parsedDuration : 0;
    const model = attrs.model && attrs.model.trim() ? attrs.model.trim() : null;

    items.push({
      target: target || agent || workerSessionKey,
      agent: agent || workerSessionKey.split(':')[0] || '',
      model,
      workerSessionKey,
      status,
      reused,
      turns,
      durationMs,
      error,
      verify,
      verifyDetail,
      changedFiles,
      usage,
      reply,
    });

    pos = closed.afterClose;
  }

  if (items.length === 0) return null;

  skipWs();
  let pending: ParsedDispatchPending | null = null;
  if (src.startsWith('<dispatch-pending', pos)) {
    const openPending = parseXmlTagOpening(src, pos, 'dispatch-pending');
    if (!openPending) return null;
    const closePendingIdx = src.indexOf('</dispatch-pending>', openPending.endPos);
    if (closePendingIdx === -1) return null;
    const parsedRunning = Number.parseInt(openPending.attrs.running ?? '', 10);
    const running = Number.isFinite(parsedRunning) && parsedRunning > 0 ? parsedRunning : 1;
    const message = src.slice(openPending.endPos, closePendingIdx).trim();
    pending = { running, message };
    pos = closePendingIdx + '</dispatch-pending>'.length;
    skipWs();
  }

  // Reject any unexpected leftover text so non-dispatch prose is never silently dropped
  if (pos < src.length) return null;

  return { items, pending };
}

/**
 * Parse `<dispatch-check ...>...</dispatch-check>` supervision check-in wakeups
 * emitted by the backend watchdog so they render as calm, muted collapsible cards
 * instead of raw XML user bubbles.
 */
export function parseDispatchCheckMessage(text: string): ParsedDispatchCheckMessage | null {
  if (typeof text !== 'string' || !text.includes('<dispatch-check')) return null;

  const src = text.replace(/\r\n?/g, '\n');
  let pos = 0;
  const skipWs = () => {
    while (pos < src.length && /\s/.test(src[pos])) pos += 1;
  };

  skipWs();
  if (!src.startsWith('<dispatch-check', pos)) return null;

  const closeTag = '</dispatch-check>';
  const checks: ParsedDispatchCheckItem[] = [];

  while (pos < src.length) {
    skipWs();
    if (!src.startsWith('<dispatch-check', pos)) break;

    const open = parseXmlTagOpening(src, pos, 'dispatch-check');
    if (!open) return null;
    const { attrs, endPos } = open;

    let bodyStart = endPos;
    if (src[bodyStart] === '\n') bodyStart += 1;
    const closeIdx = src.indexOf(closeTag, bodyStart);
    if (closeIdx === -1) return null;

    const rawBody = src.slice(bodyStart, closeIdx).trim();
    const lines = rawBody.split('\n');
    let trigger = '';
    let phase = '';
    let activeTool: string | null = null;
    let recentTools: string | null = null;
    let pendingInteraction: string | null = null;
    let changedFiles: ParsedDispatchChangedFile[] = [];
    let latestOutput = '';

    for (const line of lines) {
      if (line.startsWith('Trigger: ')) trigger = line.slice('Trigger: '.length).trim();
      else if (line.startsWith('Phase: ')) phase = line.slice('Phase: '.length).trim();
      else if (line.startsWith('Active tool: ')) activeTool = line.slice('Active tool: '.length).trim() || null;
      else if (line.startsWith('Recent tools: ')) recentTools = line.slice('Recent tools: '.length).trim() || null;
      else if (line.startsWith('Pending interaction: '))
        pendingInteraction = line.slice('Pending interaction: '.length).trim() || null;
      else if (line.startsWith('Changed files: '))
        changedFiles = parseChangedFilesLine(line.slice('Changed files: '.length));
      else if (line.startsWith('Latest output: ')) latestOutput = line.slice('Latest output: '.length).trim();
    }

    const elapsedMs = Number.parseInt(attrs.elapsedMs ?? '', 10);
    const correctionRounds = Number.parseInt(attrs.correctionRounds ?? '', 10);
    const maxCorrectionRounds = Number.parseInt(attrs.maxCorrectionRounds ?? '', 10);

    checks.push({
      target: (attrs.target ?? '').trim() || (attrs.agent ?? '').trim() || (attrs.workerSessionKey ?? '').trim(),
      agent: (attrs.agent ?? '').trim() || (attrs.workerSessionKey ?? '').split(':')[0] || '',
      model: attrs.model && attrs.model.trim() ? attrs.model.trim() : null,
      workerSessionKey: (attrs.workerSessionKey ?? '').trim(),
      reason: (attrs.reason ?? 'milestone').trim() || 'milestone',
      elapsedMs: Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0,
      correctionRounds: Number.isFinite(correctionRounds) && correctionRounds >= 0 ? correctionRounds : 0,
      maxCorrectionRounds: Number.isFinite(maxCorrectionRounds) && maxCorrectionRounds >= 0 ? maxCorrectionRounds : 2,
      trigger,
      phase,
      activeTool,
      recentTools,
      pendingInteraction,
      changedFiles,
      latestOutput,
      rawBody,
    });

    pos = closeIdx + closeTag.length;
  }

  skipWs();
  if (checks.length === 0 || pos < src.length) return null;
  return { checks };
}

// ---------------------------------------------------------------------------
// Localization & Formatting Helpers
// ---------------------------------------------------------------------------

interface ResultCardCopy {
  statusDone: string;
  statusFailed: string;
  reusedTurn: (n: number) => string;
  filesCount: (n: number) => string;
  openSubSession: string;
  openFullSubSession: string;
  batchTitleAllDone: (n: number) => string;
  batchTitlePrefix: string;
  batchDoneCount: (n: number) => string;
  batchFailedCount: (n: number) => string;
  batchRunningCount: (n: number) => string;
  verifyLabels: Record<DispatchVerifyStatus, string>;
  diffLoading: string;
  diffEmpty: string;
  diffClose: string;
  expandAll: string;
  collapseAll: string;
  expandDetails: string;
  collapseDetails: string;
  changedFilesLabel: string;
  noTextOutput: string;
  pendingNotice: (n: number) => string;
  copyReply: string;
  copied: string;
  usageIn: string;
  usageOut: string;
  usageCached: string;
  binaryTag: string;
  checkBadgeMilestone: string;
  checkBadgeStalled: string;
  checkBadgeBlocked: string;
  checkBadgeErrorLoop: string;
  checkActiveToolLabel: string;
  checkRecentToolsLabel: string;
  checkPendingInteractionLabel: string;
  checkLatestOutputLabel: string;
}

const RESULT_COPY: Record<ExtrasLocale, ResultCardCopy> = {
  'zh-CN': {
    statusDone: '完成',
    statusFailed: '失败',
    reusedTurn: (n) => `第 ${n} 轮`,
    filesCount: (n) => `${n} 文件`,
    openSubSession: '查看子会话',
    openFullSubSession: '打开完整子会话',
    batchTitleAllDone: (n) => `协同执行完成 · ${n} 个执行器`,
    batchTitlePrefix: '协同执行汇总',
    batchDoneCount: (n) => `${n} 已完成`,
    batchFailedCount: (n) => `${n} 失败`,
    batchRunningCount: (n) => `${n} 运行中`,
    verifyLabels: {
      pending: '验证中',
      passed: '验证通过',
      failed: '验证失败',
      skipped: '跳过验证',
    },
    diffLoading: '正在加载 Diff…',
    diffEmpty: '暂无可展示的代码变更',
    diffClose: '收起',
    expandAll: '全部展开',
    collapseAll: '全部收起',
    expandDetails: '展开执行详情',
    collapseDetails: '收起执行详情',
    changedFilesLabel: '变更文件',
    noTextOutput: '（无文本输出）',
    pendingNotice: (n) => `还有 ${n} 个执行器仍在运行，完成后将自动汇总`,
    copyReply: '复制内容',
    copied: '已复制',
    usageIn: '输入',
    usageOut: '输出',
    usageCached: '缓存',
    binaryTag: '二进制',
    checkBadgeMilestone: '定时巡检',
    checkBadgeStalled: '停滞告警',
    checkBadgeBlocked: '等待审批',
    checkBadgeErrorLoop: '连续出错',
    checkActiveToolLabel: '当前工具',
    checkRecentToolsLabel: '最近步骤',
    checkPendingInteractionLabel: '待审批操作',
    checkLatestOutputLabel: '最新输出',
  },
  en: {
    statusDone: 'Done',
    statusFailed: 'Failed',
    reusedTurn: (n) => `Turn ${n}`,
    filesCount: (n) => `${n} file${n === 1 ? '' : 's'}`,
    openSubSession: 'View Sub-session',
    openFullSubSession: 'Open full sub-session',
    batchTitleAllDone: (n) => `Dispatch Complete · ${n} executors`,
    batchTitlePrefix: 'Dispatch Summary',
    batchDoneCount: (n) => `${n} done`,
    batchFailedCount: (n) => `${n} failed`,
    batchRunningCount: (n) => `${n} running`,
    verifyLabels: {
      pending: 'Verifying',
      passed: 'Verify Passed',
      failed: 'Verify Failed',
      skipped: 'Verify Skipped',
    },
    diffLoading: 'Loading diff…',
    diffEmpty: 'No diff available',
    diffClose: 'Close',
    expandAll: 'Expand all',
    collapseAll: 'Collapse all',
    expandDetails: 'Expand details',
    collapseDetails: 'Collapse details',
    changedFilesLabel: 'Changed files',
    noTextOutput: '(no text output)',
    pendingNotice: (n) => `${n} other executor${n === 1 ? '' : 's'} still running — will wake when finished`,
    copyReply: 'Copy',
    copied: 'Copied',
    usageIn: 'in',
    usageOut: 'out',
    usageCached: 'cached',
    binaryTag: 'binary',
    checkBadgeMilestone: 'Check-in',
    checkBadgeStalled: 'Stalled',
    checkBadgeBlocked: 'Needs Approval',
    checkBadgeErrorLoop: 'Error Loop',
    checkActiveToolLabel: 'Active tool',
    checkRecentToolsLabel: 'Recent tools',
    checkPendingInteractionLabel: 'Pending approval',
    checkLatestOutputLabel: 'Latest output',
  },
  ja: {
    statusDone: '完了',
    statusFailed: '失敗',
    reusedTurn: (n) => `第 ${n} ターン`,
    filesCount: (n) => `${n} ファイル`,
    openSubSession: '子セッション',
    openFullSubSession: '子セッションを開く',
    batchTitleAllDone: (n) => `連携実行完了 · ${n} 件の実行先`,
    batchTitlePrefix: '連携実行結果',
    batchDoneCount: (n) => `${n} 完了`,
    batchFailedCount: (n) => `${n} 失敗`,
    batchRunningCount: (n) => `${n} 実行中`,
    verifyLabels: {
      pending: '検証中',
      passed: '検証通過',
      failed: '検証失敗',
      skipped: '検証スキップ',
    },
    diffLoading: '差分を読み込み中…',
    diffEmpty: '表示できる差分がありません',
    diffClose: '閉じる',
    expandAll: 'すべて展開',
    collapseAll: 'すべて折りたたむ',
    expandDetails: '詳細を展開',
    collapseDetails: '詳細を折りたたむ',
    changedFilesLabel: '変更ファイル',
    noTextOutput: '（テキスト出力なし）',
    pendingNotice: (n) => `他 ${n} 件の実行先が稼働中 — 完了後に自動で結果が届きます`,
    copyReply: 'コピー',
    copied: 'コピー済み',
    usageIn: '入力',
    usageOut: '出力',
    usageCached: 'キャッシュ',
    binaryTag: 'バイナリ',
    checkBadgeMilestone: '定期確認',
    checkBadgeStalled: '停滞検知',
    checkBadgeBlocked: '承認待ち',
    checkBadgeErrorLoop: '連続エラー',
    checkActiveToolLabel: '実行中ツール',
    checkRecentToolsLabel: '直近ステップ',
    checkPendingInteractionLabel: '承認待ち操作',
    checkLatestOutputLabel: '最新出力',
  },
};

export function formatBatchHeaderSummary(
  doneCount: number,
  failedCount: number,
  runningCount: number,
  totalCount: number,
  locale?: string,
): string {
  const copy = RESULT_COPY[normalizeLocale(locale)];
  if (failedCount === 0 && runningCount === 0 && doneCount === totalCount) {
    return copy.batchTitleAllDone(totalCount);
  }
  const segments: string[] = [];
  if (doneCount > 0) segments.push(copy.batchDoneCount(doneCount));
  if (failedCount > 0) segments.push(copy.batchFailedCount(failedCount));
  if (runningCount > 0) segments.push(copy.batchRunningCount(runningCount));
  if (segments.length === 0) {
    segments.push(copy.batchDoneCount(0));
  }
  return `${copy.batchTitlePrefix} · ${segments.join(' · ')}`;
}

function fallbackFormatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return `${mins}m${String(secs).padStart(2, '0')}s`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h${String(remMins).padStart(2, '0')}m`;
}

function formatCompactTokens(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(Math.round(n));
}

function getFileBasename(filePath: string): string {
  const norm = filePath.replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) || norm : norm;
}

function summarizeDiff(files: ParsedDispatchChangedFile[]): {
  fileCount: number;
  added: number;
  removed: number;
  hasLines: boolean;
} {
  let added = 0;
  let removed = 0;
  let hasLines = false;
  for (const f of files) {
    if (typeof f.added === 'number') {
      added += f.added;
      hasLines = true;
    }
    if (typeof f.removed === 'number') {
      removed += f.removed;
      hasLines = true;
    }
  }
  return { fileCount: files.length, added, removed, hasLines };
}

function extractCollapsedPreview(item: ParsedDispatchResultItem): string {
  const source = item.error ? item.error : item.reply;
  if (!source) return '';
  for (const rawLine of source.split('\n')) {
    const cleaned = rawLine
      .trim()
      .replace(/^```[\w-]*$/, '')
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^\d+\.\s+/, '')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned) {
      return cleaned.length > 140 ? `${cleaned.slice(0, 139)}…` : cleaned;
    }
  }
  return '';
}

function getAgentMonogram(agent: string): string {
  const clean = agent.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return (clean.slice(0, 2) || 'AI').padEnd(2, '·').slice(0, 2);
}

// ---------------------------------------------------------------------------
// Inline SVG Icons
// ---------------------------------------------------------------------------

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
      className={`ad-rc-chev${expanded ? ' is-open' : ''}`}
      aria-hidden="true"
    >
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

function OpenSessionIcon(): React.ReactElement {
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
      className="ad-rc-ico"
      aria-hidden="true"
    >
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <path d="M15 3h6v6M10 14 21 3" />
    </svg>
  );
}

function CopyIcon({ done }: { done: boolean }): React.ReactElement {
  if (done) {
    return (
      <svg
        width={11}
        height={11}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.3}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="ad-rc-ico"
        aria-hidden="true"
      >
        <path d="M20 6 9 17l-5-5" />
      </svg>
    );
  }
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
      className="ad-rc-ico"
      aria-hidden="true"
    >
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Component Props & Sub-Renderers
// ---------------------------------------------------------------------------

export interface NativeMarkdownProps {
  text: string;
  className?: string;
  dense?: boolean;
}

export interface AgentDispatchResultCardProps {
  text: string;
  locale?: string;
  BrandIcon?: NativeBrandIconComponent;
  Markdown?: React.ComponentType<NativeMarkdownProps>;
  formatDuration?: (ms: number) => string;
  copyText?: (text: string) => void | Promise<unknown>;
  liveTitles?: ReadonlyMap<string, string> | null;
  onOpenSession?: (sessionKey: string) => void;
  fallback?: React.ReactNode;
}

interface ResultItemRowProps {
  item: ParsedDispatchResultItem;
  expanded: boolean;
  onToggle: () => void;
  copy: ResultCardCopy;
  BrandIcon?: NativeBrandIconComponent;
  Markdown?: React.ComponentType<NativeMarkdownProps>;
  formatDuration?: (ms: number) => string;
  copyText?: (text: string) => void | Promise<unknown>;
  liveTitles?: ReadonlyMap<string, string> | null;
  onOpenSession?: (sessionKey: string) => void;
  showCollapsedPreview: boolean;
}

function DiffBadge({
  files,
  copy,
}: {
  files: ParsedDispatchChangedFile[];
  copy: ResultCardCopy;
}): React.ReactElement | null {
  if (files.length === 0) return null;
  const { fileCount, added, removed, hasLines } = summarizeDiff(files);
  return (
    <span className="ad-rc-diff" data-dispatch-diff="">
      {hasLines && (
        <>
          <span className="ad-rc-diff-add">+{added}</span>
          <span className="ad-rc-diff-del">-{removed}</span>
          <span className="ad-rc-sep" aria-hidden="true">
            ·
          </span>
        </>
      )}
      <span className="ad-rc-diff-files">{copy.filesCount(fileCount)}</span>
    </span>
  );
}

function ResultItemRow({
  item,
  expanded,
  onToggle,
  copy,
  BrandIcon,
  Markdown,
  formatDuration,
  copyText,
  liveTitles,
  onOpenSession,
  showCollapsedPreview,
}: ResultItemRowProps): React.ReactElement {
  const [copied, setCopied] = useState(false);
  const [selectedDiffFile, setSelectedDiffFile] = useState<string | null>(null);
  const [diffData, setDiffData] = useState<DispatchDiffResponse | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);

  const handleInspectFile = useCallback(
    async (filePath: string) => {
      if (!item.workerSessionKey) return;
      if (selectedDiffFile === filePath) {
        setSelectedDiffFile(null);
        return;
      }
      setSelectedDiffFile(filePath);
      if (diffData) return;
      setDiffLoading(true);
      setDiffError(null);
      try {
        const res = await agentDispatchApi.getWorkerDiff(item.workerSessionKey);
        setDiffData(res);
      } catch (err) {
        setDiffError(err instanceof Error ? err.message : String(err));
      } finally {
        setDiffLoading(false);
      }
    },
    [diffData, item.workerSessionKey, selectedDiffFile],
  );

  const liveTitle = item.workerSessionKey ? liveTitles?.get(item.workerSessionKey)?.trim() || '' : '';
  const displayTitle = liveTitle || item.target || item.agent;
  const showTargetAlias =
    Boolean(liveTitle) &&
    Boolean(item.target) &&
    liveTitle.toLowerCase() !== item.target.toLowerCase();
  const modelLabel = formatDispatchModelLabel(item.model);
  const durationLabel =
    item.durationMs > 0
      ? (formatDuration ? formatDuration(item.durationMs) : fallbackFormatDuration(item.durationMs))
      : '';
  const preview = useMemo(
    () => (showCollapsedPreview && !expanded ? extractCollapsedPreview(item) : ''),
    [item, expanded, showCollapsedPreview],
  );
  const isError = item.status === 'error';

  const handleCopy = useCallback(
    (ev: React.MouseEvent<HTMLButtonElement>) => {
      ev.stopPropagation();
      const content = item.reply || item.error || '';
      if (!content) return;
      const done = () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      };
      if (copyText) {
        Promise.resolve(copyText(content)).then(done, () => {});
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(content).then(done, () => {});
      }
    },
    [copyText, item.error, item.reply],
  );

  const usageParts = useMemo(() => {
    if (!item.usage) return [];
    const parts: string[] = [];
    if (item.usage.inputTokens !== undefined) {
      parts.push(`${copy.usageIn} ${formatCompactTokens(item.usage.inputTokens)}`);
    }
    if (item.usage.outputTokens !== undefined) {
      parts.push(`${copy.usageOut} ${formatCompactTokens(item.usage.outputTokens)}`);
    }
    if (item.usage.cachedInputTokens !== undefined && item.usage.cachedInputTokens > 0) {
      parts.push(`${copy.usageCached} ${formatCompactTokens(item.usage.cachedInputTokens)}`);
    }
    return parts;
  }, [copy.usageCached, copy.usageIn, copy.usageOut, item.usage]);

  return (
    <div
      className={`ad-rc-item${expanded ? ' is-open' : ''}${isError ? ' is-err' : ''}`}
      data-dispatch-result-item={item.workerSessionKey || item.target}
      data-dispatch-status={item.status}
    >
      <div className="ad-rc-head">
        <button
          type="button"
          className="ad-rc-toggle"
          data-dispatch-toggle=""
          aria-expanded={expanded}
          aria-label={expanded ? copy.collapseDetails : copy.expandDetails}
          onClick={onToggle}
        >
          <span className="ad-rc-head-l">
            <span className="ad-rc-brand" aria-hidden="true">
              {BrandIcon && item.agent ? (
                <BrandIcon brand={item.agent} size={15} />
              ) : (
                <span className="ad-rc-monogram">{getAgentMonogram(item.agent || item.target)}</span>
              )}
            </span>
            <span className="ad-rc-title" title={displayTitle}>
              {displayTitle}
            </span>
            {showTargetAlias && (
              <span className="ad-rc-alias" title={item.target}>
                {item.target}
              </span>
            )}
            <span className={`ad-rc-status ${isError ? 'is-err' : 'is-ok'}`}>
              {isError ? copy.statusFailed : copy.statusDone}
            </span>
            {item.verify && (
              <span
                className={`ad-live-verify is-${item.verify}`}
                title={item.verifyDetail ?? copy.verifyLabels[item.verify]}
                data-dispatch-verify={item.verify}
              >
                {copy.verifyLabels[item.verify]}
              </span>
            )}
            {modelLabel && (
              <span className="ad-rc-chip ad-rc-model" title={modelLabel}>
                {modelLabel}
              </span>
            )}
            {item.reused && item.turns > 1 && (
              <span className="ad-rc-chip ad-rc-turns">{copy.reusedTurn(item.turns)}</span>
            )}
          </span>

          <span className="ad-rc-head-meta">
            <DiffBadge files={item.changedFiles} copy={copy} />
            {durationLabel && <span className="ad-rc-dur">{durationLabel}</span>}
            <ChevronIcon expanded={expanded} />
          </span>
        </button>

        {onOpenSession && item.workerSessionKey && (
          <button
            type="button"
            className="ad-rc-open-btn"
            data-dispatch-open-session={item.workerSessionKey}
            title={copy.openFullSubSession}
            onClick={(ev) => {
              ev.stopPropagation();
              onOpenSession(item.workerSessionKey);
            }}
          >
            <OpenSessionIcon />
            <span>{copy.openSubSession}</span>
          </button>
        )}
      </div>

      {preview && (
        <div
          className={`ad-rc-preview${isError ? ' is-err' : ''}`}
          onClick={onToggle}
          role="presentation"
        >
          {preview}
        </div>
      )}

      {expanded && (
        <div className="ad-rc-body" data-dispatch-result-body="">
          {item.error && (
            <div className="ad-rc-error" role="alert">
              {item.error}
            </div>
          )}

          {item.changedFiles.length > 0 && (
            <div className="ad-rc-files" aria-label={copy.changedFilesLabel}>
              {item.changedFiles.map((file, idx) =>
                item.workerSessionKey ? (
                  <button
                    key={`${file.path}-${idx}`}
                    type="button"
                    className={`ad-rc-file-chip is-clickable${selectedDiffFile === file.path ? ' is-active' : ''}`}
                    data-dispatch-file-chip={file.path}
                    title={file.path}
                    onClick={() => void handleInspectFile(file.path)}
                  >
                    <span className="ad-rc-file-name">{getFileBasename(file.path)}</span>
                    {(file.added !== undefined || file.removed !== undefined) && (
                      <span className="ad-rc-file-stat">
                        <span className="ad-rc-diff-add">+{file.added ?? 0}</span>
                        <span className="ad-rc-diff-del">-{file.removed ?? 0}</span>
                      </span>
                    )}
                    {file.binary && <span className="ad-rc-file-bin">{copy.binaryTag}</span>}
                  </button>
                ) : (
                  <span
                    key={`${file.path}-${idx}`}
                    className="ad-rc-file-chip"
                    title={file.path}
                  >
                    <span className="ad-rc-file-name">{getFileBasename(file.path)}</span>
                    {(file.added !== undefined || file.removed !== undefined) && (
                      <span className="ad-rc-file-stat">
                        <span className="ad-rc-diff-add">+{file.added ?? 0}</span>
                        <span className="ad-rc-diff-del">-{file.removed ?? 0}</span>
                      </span>
                    )}
                    {file.binary && <span className="ad-rc-file-bin">{copy.binaryTag}</span>}
                  </span>
                ),
              )}
            </div>
          )}

          {selectedDiffFile && (
            <div className="ad-diff-panel" data-dispatch-rc-diff="">
              <div className="ad-diff-hd">
                <span className="ad-diff-title">{selectedDiffFile}</span>
                <button type="button" className="ad-live-btn" onClick={() => setSelectedDiffFile(null)}>
                  {copy.diffClose}
                </button>
              </div>
              {diffLoading ? (
                <div className="ad-diff-empty">{copy.diffLoading}</div>
              ) : diffError ? (
                <div className="ad-live-inline-err" role="alert">
                  {diffError}
                </div>
              ) : (() => {
                const matched = diffData?.files.filter(
                  (f) => f.path === selectedDiffFile || f.path.endsWith(`/${selectedDiffFile}`) || selectedDiffFile.endsWith(`/${f.path}`),
                );
                const toRender = matched && matched.length > 0 ? matched : diffData?.files ?? [];
                if (toRender.length === 0) {
                  return <div className="ad-diff-empty">{copy.diffEmpty}</div>;
                }
                return (
                  <div className="ad-diff-files">
                    {toRender.map((file, idx) => (
                      <div key={`${file.path}-${idx}`} className="ad-diff-file">
                        <div className="ad-diff-file-hd">
                          <span className="ad-diff-file-path">{file.path}</span>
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
                  </div>
                );
              })()}
            </div>
          )}

          <div className="ad-rc-scroll">
            {item.reply ? (
              Markdown ? (
                <div className="ad-rc-md sub-md session-md">
                  <Markdown text={item.reply} dense />
                </div>
              ) : (
                <pre className="ad-rc-pre">{item.reply}</pre>
              )
            ) : !item.error ? (
              <div className="ad-rc-empty">{copy.noTextOutput}</div>
            ) : null}
          </div>

          {(usageParts.length > 0 || Boolean(item.reply || item.error) || (onOpenSession && item.workerSessionKey)) && (
            <div className="ad-rc-foot">
              <div className="ad-rc-usage">
                {usageParts.length > 0 && <span>{usageParts.join(' · ')}</span>}
              </div>
              <div className="ad-rc-foot-acts">
                {(item.reply || item.error) && (
                  <button type="button" className="ad-rc-foot-btn" onClick={handleCopy}>
                    <CopyIcon done={copied} />
                    <span>{copied ? copy.copied : copy.copyReply}</span>
                  </button>
                )}
                {onOpenSession && item.workerSessionKey && (
                  <button
                    type="button"
                    className="ad-rc-foot-btn"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      onOpenSession(item.workerSessionKey);
                    }}
                  >
                    <OpenSessionIcon />
                    <span>{copy.openFullSubSession}</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main Component
// ---------------------------------------------------------------------------

export function AgentDispatchResultCard({
  text,
  locale,
  BrandIcon,
  Markdown,
  formatDuration,
  copyText,
  liveTitles,
  onOpenSession,
  fallback,
}: AgentDispatchResultCardProps): React.ReactElement | null {
  const loc = normalizeLocale(locale);
  const copy = RESULT_COPY[loc];
  const parsed = useMemo(() => parseDispatchResultMessage(text), [text]);
  const parsedChecks = useMemo(() => (parsed ? null : parseDispatchCheckMessage(text)), [parsed, text]);
  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>({});

  const toggleItem = useCallback((key: string) => {
    setExpandedMap((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  if (!parsed && parsedChecks) {
    const checkReasonLabel = (reason: string): string => {
      if (reason === 'stalled') return copy.checkBadgeStalled;
      if (reason === 'blocked_interaction') return copy.checkBadgeBlocked;
      if (reason === 'error_loop') return copy.checkBadgeErrorLoop;
      return copy.checkBadgeMilestone;
    };

    return (
      <div
        className="ad-rc-card is-check"
        data-dispatch-check-card=""
        data-dispatch-check-count={parsedChecks.checks.length}
      >
        <div className="ad-rc-list">
          {parsedChecks.checks.map((chk, idx) => {
            const key = `chk-${chk.workerSessionKey || chk.target}#${idx}`;
            const expanded = Boolean(expandedMap[key]);
            const isWarn =
              chk.reason === 'stalled' ||
              chk.reason === 'blocked_interaction' ||
              chk.reason === 'error_loop';
            const liveTitle = chk.workerSessionKey ? liveTitles?.get(chk.workerSessionKey)?.trim() || '' : '';
            const displayTitle = liveTitle || chk.target || chk.agent;
            const modelLabel = formatDispatchModelLabel(chk.model);
            const durationLabel =
              chk.elapsedMs > 0
                ? formatDuration
                  ? formatDuration(chk.elapsedMs)
                  : fallbackFormatDuration(chk.elapsedMs)
                : '';
            const preview = chk.pendingInteraction || chk.activeTool || chk.trigger || chk.latestOutput;

            return (
              <div
                key={key}
                className={`ad-rc-item is-check${expanded ? ' is-open' : ''}${isWarn ? ' is-warn' : ''}`}
                data-dispatch-check-item={chk.workerSessionKey || chk.target}
                data-dispatch-check-reason={chk.reason}
              >
                <div className="ad-rc-head">
                  <button
                    type="button"
                    className="ad-rc-toggle"
                    data-dispatch-toggle=""
                    aria-expanded={expanded}
                    aria-label={expanded ? copy.collapseDetails : copy.expandDetails}
                    onClick={() => toggleItem(key)}
                  >
                    <span className="ad-rc-head-l">
                      <span className="ad-rc-brand" aria-hidden="true">
                        {BrandIcon && chk.agent ? (
                          <BrandIcon brand={chk.agent} size={15} />
                        ) : (
                          <span className="ad-rc-monogram">{getAgentMonogram(chk.agent || chk.target)}</span>
                        )}
                      </span>
                      <span className="ad-rc-title" title={displayTitle}>
                        {displayTitle}
                      </span>
                      <span className={`ad-rc-status ${isWarn ? 'is-warn' : 'is-check'}`}>
                        {checkReasonLabel(chk.reason)}
                      </span>
                      {modelLabel && (
                        <span className="ad-rc-chip ad-rc-model" title={modelLabel}>
                          {modelLabel}
                        </span>
                      )}
                    </span>
                    <span className="ad-rc-head-meta">
                      <DiffBadge files={chk.changedFiles} copy={copy} />
                      {durationLabel && <span className="ad-rc-dur">{durationLabel}</span>}
                      <ChevronIcon expanded={expanded} />
                    </span>
                  </button>
                  {onOpenSession && chk.workerSessionKey && (
                    <button
                      type="button"
                      className="ad-rc-open-btn"
                      data-dispatch-open-session={chk.workerSessionKey}
                      title={copy.openFullSubSession}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        onOpenSession(chk.workerSessionKey);
                      }}
                    >
                      <OpenSessionIcon />
                      <span>{copy.openSubSession}</span>
                    </button>
                  )}
                </div>

                {!expanded && preview && (
                  <div className="ad-rc-preview" onClick={() => toggleItem(key)} role="presentation">
                    {preview}
                  </div>
                )}

                {expanded && (
                  <div className="ad-rc-body" data-dispatch-check-body="">
                    {chk.pendingInteraction && (
                      <div className="ad-rc-check-line is-pending" data-dispatch-check-pending="">
                        <strong>{copy.checkPendingInteractionLabel}:</strong> {chk.pendingInteraction}
                      </div>
                    )}
                    {chk.trigger && <div className="ad-rc-check-line">{chk.trigger}</div>}
                    {chk.activeTool && (
                      <div className="ad-rc-check-line">
                        <strong>{copy.checkActiveToolLabel}:</strong> {chk.activeTool}
                      </div>
                    )}
                    {chk.recentTools && (
                      <div className="ad-rc-check-line">
                        <strong>{copy.checkRecentToolsLabel}:</strong> {chk.recentTools}
                      </div>
                    )}
                    {chk.changedFiles.length > 0 && (
                      <div className="ad-rc-files" aria-label={copy.changedFilesLabel}>
                        {chk.changedFiles.map((file, fIdx) => (
                          <span key={`${file.path}-${fIdx}`} className="ad-rc-file-chip" title={file.path}>
                            <span className="ad-rc-file-name">{getFileBasename(file.path)}</span>
                            {(file.added !== undefined || file.removed !== undefined) && (
                              <span className="ad-rc-file-stat">
                                <span className="ad-rc-diff-add">+{file.added ?? 0}</span>
                                <span className="ad-rc-diff-del">-{file.removed ?? 0}</span>
                              </span>
                            )}
                          </span>
                        ))}
                      </div>
                    )}
                    {chk.latestOutput && (
                      <div className="ad-rc-check-line">
                        <strong>{copy.checkLatestOutputLabel}:</strong> {chk.latestOutput}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (!parsed) {
    return fallback !== undefined ? <>{fallback}</> : null;
  }

  const { items, pending } = parsed;
  const isBatch = items.length > 1;
  const itemKeys = items.map((it, i) => `${it.workerSessionKey || it.target || it.agent}#${i}`);
  const allExpanded = isBatch && itemKeys.every((k) => Boolean(expandedMap[k]));
  const doneCount = items.filter((it) => it.status === 'completed').length;
  const failedCount = items.filter((it) => it.status === 'error').length;
  const runningCount = pending?.running ?? 0;
  const allFiles = isBatch ? items.flatMap((it) => it.changedFiles) : [];

  const handleToggleAll = () => {
    const nextVal = !allExpanded;
    const next: Record<string, boolean> = {};
    for (const k of itemKeys) next[k] = nextVal;
    setExpandedMap(next);
  };

  return (
    <div
      className={`ad-rc-card${isBatch ? ' is-batch' : ''}`}
      data-dispatch-result-card=""
      data-dispatch-result-count={items.length}
    >
      {isBatch && (
        <div className="ad-rc-batch-hd" data-dispatch-batch-header="">
          <div className="ad-rc-batch-l">
            <span className="ad-rc-batch-ico" aria-hidden="true">
              <DispatchRouteIcon size={13} />
            </span>
            <span className="ad-rc-batch-title">
              {formatBatchHeaderSummary(doneCount, failedCount, runningCount, items.length, loc)}
            </span>
          </div>
          <div className="ad-rc-batch-r">
            <DiffBadge files={allFiles} copy={copy} />
            <button
              type="button"
              className="ad-rc-batch-toggle"
              onClick={handleToggleAll}
            >
              {allExpanded ? copy.collapseAll : copy.expandAll}
            </button>
          </div>
        </div>
      )}

      <div className="ad-rc-list">
        {items.map((item, idx) => {
          const key = itemKeys[idx];
          return (
            <ResultItemRow
              key={key}
              item={item}
              expanded={Boolean(expandedMap[key])}
              onToggle={() => toggleItem(key)}
              copy={copy}
              BrandIcon={BrandIcon}
              Markdown={Markdown}
              formatDuration={formatDuration}
              copyText={copyText}
              liveTitles={liveTitles}
              onOpenSession={onOpenSession}
              showCollapsedPreview={!isBatch}
            />
          );
        })}
      </div>

      {pending && (
        <div className="ad-rc-pending" data-dispatch-pending={pending.running} role="status">
          <span className="ad-rc-pending-dot" aria-hidden="true" />
          <span className="ad-rc-pending-text">{copy.pendingNotice(pending.running)}</span>
        </div>
      )}
    </div>
  );
}
