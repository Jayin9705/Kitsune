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
import { formatDispatchModelLabel } from '../../shared/dispatch-types';
import { DispatchRouteIcon, type NativeBrandIconComponent } from './AgentDispatchPicker';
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

function parseDispatchBody(
  rawBody: string,
  allowErrorHeader: boolean,
): {
  error: string | null;
  changedFiles: ParsedDispatchChangedFile[];
  usage: ParsedDispatchUsage | null;
  reply: string;
} {
  const lines = rawBody.split('\n');
  let idx = 0;
  while (idx < lines.length && lines[idx].trim() === '') idx += 1;

  let error: string | null = null;
  let changedFiles: ParsedDispatchChangedFile[] = [];
  let usage: ParsedDispatchUsage | null = null;
  let seenError = false;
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
  return { error, changedFiles, usage, reply };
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
    const { error, changedFiles, usage, reply } = parseDispatchBody(rawBody, attrs.status !== 'completed');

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
  batchTitlePartial: (done: number, total: number) => string;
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
    batchTitlePartial: (done, total) => `协同执行汇总 · ${done}/${total} 完成`,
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
  },
  en: {
    statusDone: 'Done',
    statusFailed: 'Failed',
    reusedTurn: (n) => `Turn ${n}`,
    filesCount: (n) => `${n} file${n === 1 ? '' : 's'}`,
    openSubSession: 'View Sub-session',
    openFullSubSession: 'Open full sub-session',
    batchTitleAllDone: (n) => `Dispatch Complete · ${n} executors`,
    batchTitlePartial: (done, total) => `Dispatch Summary · ${done}/${total} done`,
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
  },
  ja: {
    statusDone: '完了',
    statusFailed: '失敗',
    reusedTurn: (n) => `第 ${n} ターン`,
    filesCount: (n) => `${n} ファイル`,
    openSubSession: '子セッション',
    openFullSubSession: '子セッションを開く',
    batchTitleAllDone: (n) => `連携実行完了 · ${n} 件の実行先`,
    batchTitlePartial: (done, total) => `連携実行結果 · ${done}/${total} 完了`,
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
  },
};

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
              {item.changedFiles.map((file, idx) => (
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
              ))}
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
  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>({});

  const toggleItem = useCallback((key: string) => {
    setExpandedMap((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  if (!parsed) {
    return fallback !== undefined ? <>{fallback}</> : null;
  }

  const { items, pending } = parsed;
  const isBatch = items.length > 1;
  const itemKeys = items.map((it, i) => `${it.workerSessionKey || it.target || it.agent}#${i}`);
  const allExpanded = isBatch && itemKeys.every((k) => Boolean(expandedMap[k]));
  const doneCount = items.filter((it) => it.status === 'completed').length;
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
              {doneCount === items.length
                ? copy.batchTitleAllDone(items.length)
                : copy.batchTitlePartial(doneCount, items.length)}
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
