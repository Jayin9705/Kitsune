import crypto from 'node:crypto';
import path from 'node:path';
import {
  DEFAULT_WORKLOG_MODULES,
  type WorklogDedupeMode,
  type WorklogDetailStyle,
  type WorklogDigestResult,
  type WorklogDocument,
  type WorklogEntry,
  type WorklogModuleRule,
  type WorklogSettingsBase,
} from '../shared/worklog-types';

const WIN_DRIVE_RE = /^[a-zA-Z]:(?:[\\/]|$)/;
const WIN_UNC_RE = /^\\\\[^\\]/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WIN_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

// ============================================================================
// Path, Slug & Date/Time Helpers
// ============================================================================

export function isWindowsStylePath(rawPath: string): boolean {
  const s = rawPath.trim();
  return WIN_DRIVE_RE.test(s) || WIN_UNC_RE.test(s);
}

/**
 * Normalize a Windows or POSIX workspace path into a clean canonical form:
 * - Windows drive paths: uppercase drive letter, `\` separators, no trailing `\` (except `D:\`)
 * - UNC paths: `\\host\share\...`, no trailing `\`
 * - POSIX paths: `/` separators, no trailing `/` (except `/`)
 */
export function normalizeWorkspacePath(rawPath: string): string {
  const trimmed = String(rawPath ?? '').trim();
  if (!trimmed) return '';

  if (WIN_UNC_RE.test(trimmed)) {
    const rest = trimmed.slice(2).replace(/\//g, '\\');
    const normalized = '\\\\' + path.win32.normalize(rest).replace(/^\\+/, '');
    return normalized.replace(/\\+$/, '');
  }

  if (WIN_DRIVE_RE.test(trimmed)) {
    const drive = trimmed[0].toUpperCase();
    const rest = trimmed.slice(2).replace(/\//g, '\\');
    const combined = `${drive}:${rest.startsWith('\\') ? rest : '\\' + rest}`;
    const normalized = path.win32.normalize(combined);
    if (normalized.length > 3) {
      return normalized.replace(/\\+$/, '');
    }
    return normalized;
  }

  const posixInput = trimmed.replace(/\\/g, '/');
  const normalized = path.posix.normalize(posixInput);
  if (normalized.length > 1) {
    return normalized.replace(/\/+$/, '');
  }
  return normalized;
}

/**
 * Comparison/map key for workspace paths: case-insensitive on Windows paths,
 * case-sensitive on POSIX paths.
 */
export function canonicalWorkspaceKey(rawPath: string): string {
  const normalized = normalizeWorkspacePath(rawPath);
  if (!normalized) return '';
  return isWindowsStylePath(normalized) ? normalized.toLowerCase() : normalized;
}

/**
 * Check if `childPath` is equal to or nested inside `parentPath`.
 */
export function isPathInside(parentPath: string, childPath: string): boolean {
  const p = canonicalWorkspaceKey(parentPath);
  const c = canonicalWorkspaceKey(childPath);
  if (!p || !c) return false;
  if (p === c) return true;
  const sep = isWindowsStylePath(p) ? '\\' : '/';
  const prefix = p.endsWith(sep) ? p : p + sep;
  return c.startsWith(prefix);
}

export function workspaceDisplayName(rawPath: string): string {
  const normalized = normalizeWorkspacePath(rawPath);
  if (!normalized) return 'workspace';
  const base = isWindowsStylePath(normalized)
    ? path.win32.basename(normalized)
    : path.posix.basename(normalized);
  if (base) return base;
  return normalized.replace(/[\\/:]+$/, '') || 'workspace';
}

/**
 * Clean, human-readable, collision-free workspace folder slug:
 * `<safeDirName>--<8charSha256>`
 */
export function computeWorkspaceSlug(workspacePath: string): string {
  const normalized = normalizeWorkspacePath(workspacePath);
  const key = canonicalWorkspaceKey(normalized);
  const base = workspaceDisplayName(normalized);

  let safe = base
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 36);

  if (isWindowsStylePath(normalized)) {
    safe = safe.toLowerCase();
  }
  if (!safe) safe = 'workspace';
  if (WIN_RESERVED_NAMES.has(safe.toUpperCase())) {
    safe = `ws-${safe}`;
  }

  const hash8 = crypto.createHash('sha256').update(key || 'workspace').digest('hex').slice(0, 8);
  return `${safe}--${hash8}`;
}

export function isValidDateString(date: string): boolean {
  const m = DATE_RE.exec(String(date ?? '').trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(year, month - 1, day);
  return dt.getFullYear() === year && dt.getMonth() === month - 1 && dt.getDate() === day;
}

export function splitDateParts(date: string): { year: string; month: string; day: string } {
  const trimmed = String(date ?? '').trim();
  if (!isValidDateString(trimmed)) {
    throw new Error(`Invalid date string: "${date}"`);
  }
  const [year, mm, dd] = trimmed.split('-');
  return { year, month: `${year}-${mm}`, day: dd };
}

function toDateObj(input?: Date | number | string): Date {
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? new Date() : input;
  if (typeof input === 'number' || typeof input === 'string') {
    const d = new Date(input);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatLocalDate(input?: Date | number | string): string {
  const d = toDateObj(input);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function formatLocalMonth(input?: Date | number | string): string {
  const d = toDateObj(input);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

export function formatLocalYear(input?: Date | number | string): string {
  const d = toDateObj(input);
  return String(d.getFullYear());
}

export function formatLocalTime(input?: Date | number | string): string {
  const d = toDateObj(input);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function generateEntryId(): string {
  return `wl_${crypto.randomBytes(4).toString('hex')}`;
}

// ============================================================================
// Daily Markdown Parser & Serializer
// ============================================================================

export interface ParsedWorklogFrontmatter {
  workspace?: string;
  workspacePath?: string;
  date?: string;
  updatedAt?: string;
  modules?: string[];
  entries?: number;
}

export type WorklogSectionBlock =
  | { kind: 'entry'; entry: WorklogEntry }
  | { kind: 'raw'; text: string };

export interface ParsedWorklogSection {
  heading: string;
  blocks: WorklogSectionBlock[];
}

export interface ParsedDailyMarkdown {
  frontmatter: ParsedWorklogFrontmatter;
  headingLine: string;
  preamble: string;
  sections: ParsedWorklogSection[];
  entries: WorklogEntry[];
  modules: string[];
  bodyMarkdown: string;
}

export interface DailyDocMeta {
  workspaceName: string;
  workspacePath: string;
  date: string;
  updatedAt?: string;
}

function encodeCommentVal(val: string): string {
  return String(val)
    .replace(/%/g, '%25')
    .replace(/;/g, '%3B')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A')
    .replace(/>/g, '%3E')
    .replace(/--/g, '%2D%2D');
}

function decodeCommentVal(val: string): string {
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

function yamlEscapeString(val: string): string {
  return `"${String(val).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ')}"`;
}

function yamlUnescapeString(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    const inner = s.slice(1, -1);
    if (s.startsWith('"')) {
      return inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    return inner.replace(/''/g, "'");
  }
  return s;
}

function parseFrontmatterBlock(rawYaml: string): ParsedWorklogFrontmatter {
  const fm: ParsedWorklogFrontmatter = {};
  const lines = rawYaml.split('\n');
  let activeListKey: 'modules' | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (activeListKey && /^\s+-\s+/.test(line)) {
      const item = yamlUnescapeString(line.replace(/^\s+-\s+/, ''));
      if (item) {
        if (!fm.modules) fm.modules = [];
        fm.modules.push(item);
      }
      continue;
    }
    activeListKey = null;

    const kv = /^([A-Za-z0-9_]+)\s*:\s*(.*)$/.exec(trimmed);
    if (!kv) continue;
    const [, key, rest] = kv;
    const val = rest.trim();

    if (key === 'modules') {
      if (!val) {
        fm.modules = [];
        activeListKey = 'modules';
      } else if (val.startsWith('[') && val.endsWith(']')) {
        const inner = val.slice(1, -1).trim();
        fm.modules = inner
          ? inner.split(',').map((item) => yamlUnescapeString(item)).filter(Boolean)
          : [];
      } else {
        fm.modules = [yamlUnescapeString(val)].filter(Boolean);
      }
    } else if (key === 'entries') {
      const num = Number(val);
      if (Number.isFinite(num)) fm.entries = num;
    } else if (key === 'workspace') {
      fm.workspace = yamlUnescapeString(val);
    } else if (key === 'workspacePath') {
      fm.workspacePath = yamlUnescapeString(val);
    } else if (key === 'date') {
      fm.date = yamlUnescapeString(val);
    } else if (key === 'updatedAt') {
      fm.updatedAt = yamlUnescapeString(val);
    }
  }

  return fm;
}

export function extractFrontmatter(markdown: string): {
  frontmatter: ParsedWorklogFrontmatter;
  hasFrontmatter: boolean;
  bodyMarkdown: string;
} {
  const clean = String(markdown ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!clean.startsWith('---\n')) {
    return { frontmatter: {}, hasFrontmatter: false, bodyMarkdown: clean };
  }
  const endIdx = clean.indexOf('\n---', 4);
  if (endIdx < 0) {
    return { frontmatter: {}, hasFrontmatter: false, bodyMarkdown: clean };
  }
  const afterClose = clean.slice(endIdx + 4);
  if (afterClose.length > 0 && !afterClose.startsWith('\n')) {
    return { frontmatter: {}, hasFrontmatter: false, bodyMarkdown: clean };
  }
  const yamlText = clean.slice(4, endIdx);
  const body = afterClose.replace(/^\n+/, '');
  return {
    frontmatter: parseFrontmatterBlock(yamlText),
    hasFrontmatter: true,
    bodyMarkdown: body,
  };
}

function parseEntryHeaderLine(line: string, sectionModule: string): WorklogEntry | null {
  const commentMatch = /<!--\s*wl:([^>]+?)\s*-->\s*$/.exec(line);
  if (!commentMatch) return null;

  const beforeComment = line.slice(0, commentMatch.index).trimEnd();
  const titleMatch = /^-\s+\*\*(.+?)\*\*(.*)$/.exec(beforeComment);
  if (!titleMatch) return null;

  const title = titleMatch[1].trim();
  const tail = titleMatch[2] || '';

  const backticks: string[] = [];
  const btRe = /`([^`]+)`/g;
  let m: RegExpExecArray | null;
  while ((m = btRe.exec(tail)) !== null) {
    backticks.push(m[1].trim());
  }

  let time = '';
  for (const token of backticks) {
    if (/^\d{2}:\d{2}$/.test(token)) {
      time = token;
      break;
    }
  }

  const metaMap = new Map<string, string>();
  for (const part of commentMatch[1].split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = decodeCommentVal(part.slice(eq + 1).trim());
    if (k && v) metaMap.set(k, v);
  }

  const sourceRaw = metaMap.get('source');
  const source: WorklogEntry['source'] =
    sourceRaw === 'ai' || sourceRaw === 'direct' || sourceRaw === 'manual' || sourceRaw === 'rule-fallback'
      ? sourceRaw
      : 'ai';

  const entry: WorklogEntry = {
    id: metaMap.get('id') || generateEntryId(),
    module: sectionModule,
    title,
    time,
    bullets: [],
    files: [],
    source,
  };

  if (metaMap.get('agent')) entry.agentId = metaMap.get('agent');
  if (metaMap.get('model')) entry.modelId = metaMap.get('model');
  if (metaMap.get('session')) entry.sessionKey = metaMap.get('session');
  if (metaMap.get('sessionTitle')) entry.sessionTitle = metaMap.get('sessionTitle');
  if (metaMap.get('createdAt')) entry.createdAt = metaMap.get('createdAt');

  return entry;
}

function parseFilesLine(content: string): string[] {
  const out: string[] = [];
  const btRe = /`([^`]+)`/g;
  let m: RegExpExecArray | null;
  while ((m = btRe.exec(content)) !== null) {
    const v = m[1].trim();
    if (v && !out.includes(v)) out.push(v);
  }
  if (out.length > 0) return out;
  for (const part of content.split(/[,，、]/)) {
    const v = part.trim().replace(/^`+|`+$/g, '');
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

export function parseDailyMarkdown(markdown: string): ParsedDailyMarkdown {
  const { frontmatter, bodyMarkdown } = extractFrontmatter(markdown);
  const lines = bodyMarkdown ? bodyMarkdown.split('\n') : [];

  let headingLine = '';
  const preambleLines: string[] = [];
  const sections: ParsedWorklogSection[] = [];
  let currentSection: ParsedWorklogSection | null = null;
  let rawBuf: string[] = [];

  const flushRaw = () => {
    if (!currentSection || rawBuf.length === 0) {
      rawBuf = [];
      return;
    }
    const text = rawBuf.join('\n').replace(/^\n+|\n+$/g, '');
    if (text) {
      currentSection.blocks.push({ kind: 'raw', text });
    }
    rawBuf = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Section heading: ## <Heading>
    const h2 = /^##\s+(.+?)\s*$/.exec(line);
    if (h2) {
      flushRaw();
      const heading = h2[1].trim();
      const existing = sections.find((s) => s.heading === heading);
      if (existing) {
        currentSection = existing;
      } else {
        currentSection = { heading, blocks: [] };
        sections.push(currentSection);
      }
      i += 1;
      continue;
    }

    // Before first ## heading
    if (!currentSection) {
      if (!headingLine && /^#\s+/.test(line)) {
        headingLine = line.trim();
      } else {
        preambleLines.push(line);
      }
      i += 1;
      continue;
    }

    // Inside a section: check for managed entry
    const parsedEntry = parseEntryHeaderLine(line, currentSection.heading);
    if (parsedEntry) {
      flushRaw();
      i += 1;
      while (i < lines.length) {
        const sub = lines[i];
        if (/^(?:\s{2,}|\t)-\s+/.test(sub)) {
          const item = sub.replace(/^(?:\s{2,}|\t)-\s+/, '').trim();
          const filesMatch = /^涉及[:：]\s*(.+)$/.exec(item);
          if (filesMatch) {
            for (const f of parseFilesLine(filesMatch[1])) {
              if (!parsedEntry.files.includes(f)) parsedEntry.files.push(f);
            }
          } else if (item) {
            parsedEntry.bullets.push(item);
          }
          i += 1;
          continue;
        }
        // Indented continuation of previous bullet
        if (/^(?:\s{4,}|\t\s+)\S/.test(sub) && parsedEntry.bullets.length > 0) {
          parsedEntry.bullets[parsedEntry.bullets.length - 1] += ' ' + sub.trim();
          i += 1;
          continue;
        }
        break;
      }
      currentSection.blocks.push({ kind: 'entry', entry: parsedEntry });
      continue;
    }

    rawBuf.push(line);
    i += 1;
  }
  flushRaw();

  const entries: WorklogEntry[] = [];
  const modules: string[] = [];
  for (const sec of sections) {
    if (sec.blocks.length > 0 && !modules.includes(sec.heading)) {
      modules.push(sec.heading);
    }
    for (const blk of sec.blocks) {
      if (blk.kind === 'entry') {
        entries.push(blk.entry);
      }
    }
  }

  return {
    frontmatter,
    headingLine,
    preamble: preambleLines.join('\n').replace(/^\n+|\n+$/g, ''),
    sections,
    entries,
    modules,
    bodyMarkdown: bodyMarkdown.trimEnd(),
  };
}

function formatEntryBadge(entry: WorklogEntry): string {
  if (entry.agentId && entry.modelId) return `${entry.agentId} / ${entry.modelId}`;
  if (entry.agentId) return entry.agentId;
  if (entry.source === 'manual') return 'manual';
  if (entry.source === 'direct') return 'direct';
  if (entry.source === 'rule-fallback') return 'rule-fallback';
  return entry.source || 'ai';
}

export function serializeWorklogEntry(entry: WorklogEntry): string {
  const safeTitle = entry.title.replace(/\*\*/g, '').replace(/\r?\n/g, ' ').trim();
  const timeToken = entry.time ? ` \`${entry.time}\`` : '';
  const badge = formatEntryBadge(entry).replace(/`/g, '');
  const badgeToken = badge ? ` \`${badge}\`` : '';

  const metaParts: string[] = [`id=${encodeCommentVal(entry.id || generateEntryId())}`];
  if (entry.sessionKey) metaParts.push(`session=${encodeCommentVal(entry.sessionKey)}`);
  metaParts.push(`source=${encodeCommentVal(entry.source || 'ai')}`);
  if (entry.agentId) metaParts.push(`agent=${encodeCommentVal(entry.agentId)}`);
  if (entry.modelId) metaParts.push(`model=${encodeCommentVal(entry.modelId)}`);

  const lines: string[] = [
    `- **${safeTitle}**${timeToken}${badgeToken} <!-- wl:${metaParts.join(';')} -->`,
  ];

  for (const b of entry.bullets || []) {
    const clean = String(b).replace(/\r?\n/g, ' ').trim();
    if (clean) lines.push(`  - ${clean}`);
  }

  const cleanFiles = (entry.files || [])
    .map((f) => String(f).replace(/`/g, '').trim())
    .filter(Boolean);
  if (cleanFiles.length > 0) {
    lines.push(`  - 涉及：${cleanFiles.map((f) => `\`${f}\``).join(', ')}`);
  }

  return lines.join('\n');
}

export function serializeFrontmatter(params: {
  workspaceName: string;
  workspacePath: string;
  date: string;
  updatedAt: string;
  modules: string[];
  entriesCount: number;
}): string {
  const lines: string[] = [
    '---',
    `workspace: ${yamlEscapeString(params.workspaceName)}`,
    `workspacePath: ${yamlEscapeString(params.workspacePath)}`,
    `date: ${yamlEscapeString(params.date)}`,
    `updatedAt: ${yamlEscapeString(params.updatedAt)}`,
  ];
  if (params.modules.length === 0) {
    lines.push('modules: []');
  } else {
    lines.push('modules:');
    for (const m of params.modules) {
      lines.push(`  - ${yamlEscapeString(m)}`);
    }
  }
  lines.push(`entries: ${params.entriesCount}`);
  lines.push('---');
  return lines.join('\n');
}

function orderSections(
  sections: ParsedWorklogSection[],
  modules: WorklogModuleRule[],
): ParsedWorklogSection[] {
  const nonEmpty = sections.filter((s) => s.blocks.length > 0);
  const rank = new Map<string, number>();
  modules.forEach((m, idx) => {
    if (!rank.has(m.name)) rank.set(m.name, idx);
  });

  const configured: Array<{ sec: ParsedWorklogSection; order: number }> = [];
  const custom: ParsedWorklogSection[] = [];

  for (const sec of nonEmpty) {
    const order = rank.get(sec.heading);
    if (order !== undefined) {
      configured.push({ sec, order });
    } else {
      custom.push(sec);
    }
  }

  configured.sort((a, b) => a.order - b.order);
  return [...configured.map((x) => x.sec), ...custom];
}

export function serializeDailyDocument(
  parsed: Pick<ParsedDailyMarkdown, 'headingLine' | 'preamble' | 'sections'>,
  meta: DailyDocMeta,
  modules: WorklogModuleRule[] = DEFAULT_WORKLOG_MODULES,
): {
  markdown: string;
  bodyMarkdown: string;
  entries: WorklogEntry[];
  modules: string[];
  updatedAt: string;
} {
  const updatedAt = meta.updatedAt || new Date().toISOString();
  const orderedSections = orderSections(parsed.sections, modules);
  const headingLine = parsed.headingLine || `# ${meta.date} 工作日志 · ${meta.workspaceName}`;

  const bodyParts: string[] = [headingLine];
  if (parsed.preamble && parsed.preamble.trim()) {
    bodyParts.push(parsed.preamble.trim());
  }

  const allEntries: WorklogEntry[] = [];
  const activeModules: string[] = [];

  for (const sec of orderedSections) {
    activeModules.push(sec.heading);
    const blockStrings: string[] = [];
    for (const blk of sec.blocks) {
      if (blk.kind === 'entry') {
        const entryWithModule: WorklogEntry = { ...blk.entry, module: sec.heading };
        allEntries.push(entryWithModule);
        blockStrings.push(serializeWorklogEntry(entryWithModule));
      } else if (blk.text.trim()) {
        blockStrings.push(blk.text.trim());
      }
    }
    if (blockStrings.length > 0) {
      bodyParts.push(`## ${sec.heading}\n\n${blockStrings.join('\n\n')}`);
    }
  }

  const bodyMarkdown = bodyParts.join('\n\n') + '\n';
  const fm = serializeFrontmatter({
    workspaceName: meta.workspaceName,
    workspacePath: meta.workspacePath,
    date: meta.date,
    updatedAt,
    modules: activeModules,
    entriesCount: allEntries.length,
  });

  return {
    markdown: `${fm}\n\n${bodyMarkdown}`,
    bodyMarkdown: bodyMarkdown.trimEnd(),
    entries: allEntries,
    modules: activeModules,
    updatedAt,
  };
}

/**
 * Insert or update an entry in an existing daily Markdown document.
 * Preserves all custom user-created `## <Heading>` sections and unmanaged lines.
 */
export function upsertWorklogEntry(
  existingMarkdown: string,
  incomingEntry: Omit<WorklogEntry, 'id' | 'time'> & { id?: string; time?: string },
  meta: DailyDocMeta,
  modules: WorklogModuleRule[] = DEFAULT_WORKLOG_MODULES,
  dedupeMode: WorklogDedupeMode = 'update',
): {
  markdown: string;
  bodyMarkdown: string;
  entries: WorklogEntry[];
  modules: string[];
  entry: WorklogEntry;
  updatedAt: string;
} {
  const parsed = existingMarkdown.trim()
    ? parseDailyMarkdown(existingMarkdown)
    : {
        frontmatter: {},
        headingLine: `# ${meta.date} 工作日志 · ${meta.workspaceName}`,
        preamble: '',
        sections: [] as ParsedWorklogSection[],
        entries: [] as WorklogEntry[],
        modules: [] as string[],
        bodyMarkdown: '',
      };

  const fallbackModule =
    modules.find((m) => m.id === 'other' || m.name.includes('其他'))?.name ||
    modules[modules.length - 1]?.name ||
    '其他变更';

  const targetModule = (incomingEntry.module || '').trim() || fallbackModule;
  let finalEntry: WorklogEntry = {
    ...incomingEntry,
    id: incomingEntry.id || generateEntryId(),
    module: targetModule,
    time: incomingEntry.time || formatLocalTime(),
    title: (incomingEntry.title || '').trim(),
    bullets: (incomingEntry.bullets || []).map((b) => b.trim()).filter(Boolean),
    files: Array.from(new Set((incomingEntry.files || []).map((f) => f.trim()).filter(Boolean))),
  };

  let existingSectionIdx = -1;
  let existingBlockIdx = -1;

  // Match by explicit id first, or by sessionKey when dedupeMode === 'update'
  for (let sIdx = 0; sIdx < parsed.sections.length; sIdx += 1) {
    const sec = parsed.sections[sIdx];
    for (let bIdx = 0; bIdx < sec.blocks.length; bIdx += 1) {
      const blk = sec.blocks[bIdx];
      if (blk.kind !== 'entry') continue;
      const byId = incomingEntry.id && blk.entry.id === incomingEntry.id;
      const bySession =
        dedupeMode === 'update' &&
        finalEntry.sessionKey &&
        blk.entry.sessionKey &&
        blk.entry.sessionKey === finalEntry.sessionKey;
      if (byId || bySession) {
        existingSectionIdx = sIdx;
        existingBlockIdx = bIdx;
        finalEntry = { ...finalEntry, id: blk.entry.id };
        break;
      }
    }
    if (existingSectionIdx >= 0) break;
  }

  if (existingSectionIdx >= 0) {
    const oldSec = parsed.sections[existingSectionIdx];
    if (oldSec.heading === targetModule) {
      oldSec.blocks[existingBlockIdx] = { kind: 'entry', entry: finalEntry };
    } else {
      oldSec.blocks.splice(existingBlockIdx, 1);
      let destSec = parsed.sections.find((s) => s.heading === targetModule);
      if (!destSec) {
        destSec = { heading: targetModule, blocks: [] };
        parsed.sections.push(destSec);
      }
      destSec.blocks.push({ kind: 'entry', entry: finalEntry });
    }
  } else {
    let destSec = parsed.sections.find((s) => s.heading === targetModule);
    if (!destSec) {
      destSec = { heading: targetModule, blocks: [] };
      parsed.sections.push(destSec);
    }
    destSec.blocks.push({ kind: 'entry', entry: finalEntry });
  }

  const serialized = serializeDailyDocument(parsed, meta, modules);
  return { ...serialized, entry: finalEntry };
}

/**
 * Remove a managed entry by ID and prune any empty section headings.
 */
export function deleteWorklogEntry(
  existingMarkdown: string,
  entryId: string,
  meta: DailyDocMeta,
  modules: WorklogModuleRule[] = DEFAULT_WORKLOG_MODULES,
): {
  markdown: string;
  bodyMarkdown: string;
  entries: WorklogEntry[];
  modules: string[];
  deleted: boolean;
  isEmptyBody: boolean;
  updatedAt: string;
} {
  const parsed = parseDailyMarkdown(existingMarkdown);
  let deleted = false;

  for (const sec of parsed.sections) {
    const before = sec.blocks.length;
    sec.blocks = sec.blocks.filter((blk) => !(blk.kind === 'entry' && blk.entry.id === entryId));
    if (sec.blocks.length < before) {
      deleted = true;
    }
  }

  const remainingSections = parsed.sections.filter((s) => s.blocks.length > 0);
  const isEmptyBody = remainingSections.length === 0 && !parsed.preamble.trim();
  const serialized = serializeDailyDocument(
    { headingLine: parsed.headingLine, preamble: parsed.preamble, sections: remainingSections },
    meta,
    modules,
  );

  return { ...serialized, deleted, isEmptyBody };
}

/**
 * Normalize manually edited Markdown from Source Edit mode:
 * preserves user's Markdown body verbatim while keeping YAML frontmatter accurate.
 */
export function normalizeSavedMarkdown(
  rawMarkdown: string,
  meta: DailyDocMeta,
): {
  markdown: string;
  bodyMarkdown: string;
  entries: WorklogEntry[];
  modules: string[];
  updatedAt: string;
} {
  const updatedAt = meta.updatedAt || new Date().toISOString();
  const parsed = parseDailyMarkdown(rawMarkdown);
  const cleanBody = parsed.bodyMarkdown.trimEnd();
  const fm = serializeFrontmatter({
    workspaceName: meta.workspaceName,
    workspacePath: meta.workspacePath,
    date: meta.date,
    updatedAt,
    modules: parsed.modules,
    entriesCount: parsed.entries.length,
  });
  const bodyWithNewline = cleanBody ? `${cleanBody}\n` : `# ${meta.date} 工作日志 · ${meta.workspaceName}\n`;
  return {
    markdown: `${fm}\n\n${bodyWithNewline}`,
    bodyMarkdown: bodyWithNewline.trimEnd(),
    entries: parsed.entries,
    modules: parsed.modules,
    updatedAt,
  };
}

// ============================================================================
// Noise Filter, Direct Result Extraction & Module Classification
// ============================================================================

export interface SessionToolCallLike {
  name?: string;
  tool?: string;
  title?: string;
  kind?: string;
  input?: unknown;
  args?: unknown;
  arguments?: unknown;
  command?: string;
  path?: string;
  filePath?: string;
  status?: string;
  output?: unknown;
  result?: unknown;
}

export interface SessionTurnLike {
  phase?: string;
  taskId?: string;
  agent?: string;
  sessionId?: string;
  prompt?: string;
  text?: string;
  reasoning?: string;
  toolCalls?: SessionToolCallLike[];
  artifacts?: Array<{ path?: string; filePath?: string; title?: string; kind?: string; name?: string }>;
  model?: string;
  effort?: string;
  startedAt?: string;
  updatedAt?: string;
  error?: string;
  incomplete?: boolean;
}

export interface AnalyzeSessionInput {
  sessionKey?: string;
  sessionTitle?: string;
  workspacePath?: string;
  turns: SessionTurnLike[];
  filterNoise: boolean;
  preferFinalResult: boolean;
  ignoreKeywords?: string[];
}

export interface SessionWorklogAnalysis {
  shouldConsider: boolean;
  skipReason?: string;
  userPrompt: string;
  allUserPrompts: string[];
  finalAssistantText: string;
  finalResultText: string;
  mutatingToolCount: number;
  readonlyToolCount: number;
  mutatingTools: string[];
  touchedFiles: string[];
  hasConcreteChangeSignal: boolean;
  sessionTitle: string;
  turnCount: number;
  latestUpdatedAt?: string;
}

export interface DirectExtractResult {
  shouldLog: boolean;
  module?: string;
  title?: string;
  bullets?: string[];
  files?: string[];
  reason?: string;
}

const MUTATING_TOOL_RE =
  /(write|edit|patch|apply_patch|create|delete|remove|unlink|rename|move|mkdir|replace_file|multi_replace|notebook_edit|str_replace|insert_text|append_file|update_file|save_file)/i;

const READONLY_TOOL_RE =
  /(^|_|\b)(read|view|open|cat|grep|ripgrep|rg|search|find|glob|ls|list|dir|inspect|outline|symbol|definition|reference|diagnostic|fetch|web_search|search_web|status|info|get_)(_|\b|$)/i;

const SHELL_TOOL_RE = /(bash|shell|run_command|exec|execute|terminal|powershell|pwsh|cmd|command)/i;

const READONLY_CMD_RE =
  /^\s*(git\s+(status|log|diff|show|rev-parse|describe|remote|tag\s+-l|branch(\s+-[arlv]+)?\s*$)|ls\b|dir\b|pwd\b|whoami\b|which\b|where\b|cat\b|type\b|head\b|tail\b|wc\b|rg\b|grep\b|findstr\b|find\b(?!.*-delete)(?!.*-exec)|echo\b(?!.*>)|get-childitem\b|get-content\b|select-string\b|get-location\b|node\s+-v|npm\s+-v|python\s+--version)/i;

const MUTATING_CMD_RE =
  /(>>?|Set-Content|Out-File|Add-Content|\b(rm|del|mv|cp|mkdir|rmdir|touch|chmod|chown|sed\s+-i|perl\s+-i|tee)\b|git\s+(commit|merge|rebase|cherry-pick|apply|am|revert|reset|checkout\s+-b|switch\s+-c|push)|npm\s+(install|i|uninstall|update|run\s+(build|purify|patch|migrate|generate))|pnpm\s+(add|remove|build)|yarn\s+(add|remove|build)|pip\s+install|dbt\s+(run|build)|psql\b|mysql\b|spark-submit\b|docker\s+(build|compose|run)|kubectl\s+(apply|patch|delete))/i;

const GREETING_CHITCHAT_RE =
  /^(你好|您好|哈喽|嗨|hi|hello|hey|早上好|中午好|下午好|晚上好|早安|晚安|谢谢|感谢|多谢|thanks|thank you|thx|ok|okay|好的|收到|明白|了解|测试|test|ping|在吗|在不在|你是谁|介绍一下你自己|你好呀)[!！。.,，?？\s]*$/i;

const QUERY_PROMPT_RE =
  /(解释一下|解释下|什么意思|是什么|为什么|怎么用|如何理解|帮我查|查一下|查下|看一下|看下|看看|读一下|读下|分析一下|分析下|有没有|在哪里|在哪|区别是什么|有什么区别|对比一下|原理是什么|流程是什么|翻译一下|翻译成|给我讲讲|列出所有|有多少个|帮我找|帮我看看|\b(explain|what\s+is|what\s+does|why\s+does|why\s+is|how\s+does|how\s+do|how\s+to|where\s+is|where\s+are|find\s+where|show\s+me|tell\s+me|can\s+you\s+explain|difference\s+between|compare|list\s+all|check\s+if|does\s+this|summarize\s+this)\b)/i;

const CONCRETE_CHANGE_RE =
  /(已修改|已更新|已新增|已添加|已修复|已创建|已删除|已重构|已实现|已部署|已迁移|已接入|已替换|已优化|已补齐|已完善|已完成.{0,20}(修改|更新|修复|实现|开发|重构|迁移|替换|接入|构建|配置|同步|清洗|优化|改造)|修改了|新增了|修复了|更新了|实现了|重构了|创建了|删除了|完成了.{0,12}(改造|升级|修复|实现)|\b(implemented|fixed|updated|refactored|created|deleted|removed|migrated|deployed|added\s+support|added\s+new|replaced|wired|integrated|resolved\s+the\s+bug)\b)/i;

const ACTION_PROMPT_RE =
  /(修改|修复|新增|添加|实现|重构|优化|删除|移除|替换|升级|改造|迁移|编写|开发|搭建|配置|部署|接入|封装|拆分|合并|同步|清洗|生成.*(文件|代码|脚本|表|页面|组件|接口)|\b(fix|implement|add|create|update|refactor|optimize|delete|remove|replace|migrate|build|write|configure|wire|integrate|patch)\b)/i;

const FILE_EXT_RE =
  /\.(ts|tsx|js|jsx|mjs|cjs|css|scss|less|html|vue|svelte|py|go|rs|java|kt|cs|cpp|c|h|sql|json|yaml|yml|toml|xml|md|sh|ps1|bat|dockerfile|env|ini|conf|prisma|graphql)$/i;

export function stripThinkTags(text: string): string {
  return String(text ?? '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .trim();
}

function extractCommandString(tc: SessionToolCallLike): string {
  if (typeof tc.command === 'string' && tc.command.trim()) return tc.command.trim();
  for (const bag of [tc.input, tc.args, tc.arguments]) {
    if (!bag) continue;
    if (typeof bag === 'string') {
      try {
        const parsed = JSON.parse(bag);
        if (parsed && typeof parsed === 'object') {
          const cmd =
            (parsed as Record<string, unknown>).command ??
            (parsed as Record<string, unknown>).CommandLine ??
            (parsed as Record<string, unknown>).cmd ??
            (parsed as Record<string, unknown>).script;
          if (typeof cmd === 'string') return cmd.trim();
        }
      } catch {
        return bag.trim();
      }
    } else if (typeof bag === 'object') {
      const obj = bag as Record<string, unknown>;
      const cmd = obj.command ?? obj.CommandLine ?? obj.cmd ?? obj.script;
      if (typeof cmd === 'string') return cmd.trim();
    }
  }
  return typeof tc.title === 'string' ? tc.title.trim() : '';
}

function classifyToolCall(tc: SessionToolCallLike): 'mutating' | 'readonly' | 'neutral' {
  const name = String(tc.name || tc.tool || tc.kind || '').trim();
  const lower = name.toLowerCase();

  if (MUTATING_TOOL_RE.test(lower)) return 'mutating';

  if (SHELL_TOOL_RE.test(lower)) {
    const cmd = extractCommandString(tc);
    if (!cmd) return 'neutral';
    if (MUTATING_CMD_RE.test(cmd)) return 'mutating';
    if (READONLY_CMD_RE.test(cmd)) return 'readonly';
    return 'neutral';
  }

  if (READONLY_TOOL_RE.test(lower)) return 'readonly';
  return 'neutral';
}

function formatTouchedFile(raw: string, workspacePath?: string): string | null {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/#L\d+(?:-L?\d+)?$/i, '')
    .replace(/:\d+(?::\d+)?$/, '');

  if (!cleaned || cleaned.length > 220 || /\s{2,}/.test(cleaned) || /^https?:\/\//i.test(cleaned)) {
    return null;
  }

  // Convert absolute path inside workspace to clean relative path
  if (workspacePath && (isWindowsStylePath(cleaned) || cleaned.startsWith('/'))) {
    const normWs = normalizeWorkspacePath(workspacePath);
    const normFile = normalizeWorkspacePath(cleaned);
    if (isPathInside(normWs, normFile) && canonicalWorkspaceKey(normWs) !== canonicalWorkspaceKey(normFile)) {
      const rel = isWindowsStylePath(normWs)
        ? path.win32.relative(normWs, normFile)
        : path.posix.relative(normWs, normFile);
      return rel.replace(/\\/g, '/');
    }
  }

  const normalized = cleaned.replace(/\\/g, '/').replace(/^\.\//, '');
  if (normalized.includes('/') || FILE_EXT_RE.test(normalized)) {
    return normalized;
  }
  return null;
}

function extractPathsFromObject(obj: unknown, out: Set<string>, workspacePath?: string, depth = 0): void {
  if (!obj || depth > 3) return;
  if (typeof obj === 'string') {
    // Check apply_patch headers like "*** Update File: src/foo.ts" or "+++ b/src/foo.ts"
    const patchRe = /(?:\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*|\+\+\+\s+b\/)([^\r\n]+)/g;
    let m: RegExpExecArray | null;
    while ((m = patchRe.exec(obj)) !== null) {
      const f = formatTouchedFile(m[1], workspacePath);
      if (f) out.add(f);
    }
    try {
      const parsed = JSON.parse(obj);
      if (parsed && typeof parsed === 'object') {
        extractPathsFromObject(parsed, out, workspacePath, depth + 1);
      }
    } catch {
      // plain string, ignore
    }
    return;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (typeof item === 'string') {
        const f = formatTouchedFile(item, workspacePath);
        if (f) out.add(f);
      } else {
        extractPathsFromObject(item, out, workspacePath, depth + 1);
      }
    }
    return;
  }
  if (typeof obj === 'object') {
    const rec = obj as Record<string, unknown>;
    for (const key of [
      'path',
      'Path',
      'filePath',
      'file_path',
      'target_file',
      'TargetFile',
      'filename',
      'file',
      'old_path',
      'new_path',
      'destination',
      'files',
      'paths',
    ]) {
      const val = rec[key];
      if (typeof val === 'string') {
        const f = formatTouchedFile(val, workspacePath);
        if (f) out.add(f);
      } else if (Array.isArray(val)) {
        extractPathsFromObject(val, out, workspacePath, depth + 1);
      }
    }
    if (typeof rec.patch === 'string') {
      extractPathsFromObject(rec.patch, out, workspacePath, depth + 1);
    }
  }
}

function extractFileMentionsFromText(text: string, workspacePath?: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const btRe = /`([^`\r\n]{2,160})`/g;
  let m: RegExpExecArray | null;
  while ((m = btRe.exec(text)) !== null) {
    const token = m[1].trim();
    if (!token || /\s/.test(token) || token.startsWith('/api/')) continue;
    if (!FILE_EXT_RE.test(token)) continue;
    const formatted = formatTouchedFile(token, workspacePath);
    if (formatted && !seen.has(formatted)) {
      seen.add(formatted);
      out.push(formatted);
    }
  }
  return out;
}

export function extractFinalResultSlice(assistantText: string, preferFinalResult: boolean): string {
  const clean = stripThinkTags(assistantText);
  if (!clean) return '';
  if (!preferFinalResult) {
    return clean.length > 4500 ? clean.slice(0, 4500) : clean;
  }

  // Look for an explicit final summary / changelog section heading
  const summaryHeadingRe =
    /(?:^|\n)(?:#{1,4}\s*|\*\*)(总结|完成内容|改动说明|修改汇总|修改内容|变更内容|变更摘要|最终结果|完成总结|交付结果|Summary|What Changed|Changes|Completed|Final Result|Done)(?:\*\*)?[:：]?\s*\n([\s\S]+)$/i;
  const headingMatch = summaryHeadingRe.exec(clean);
  if (headingMatch && headingMatch[2] && headingMatch[2].trim().length >= 20) {
    const slice = headingMatch[2].trim();
    return slice.length > 3000 ? slice.slice(0, 3000) : slice;
  }

  if (clean.length <= 2200) return clean;

  // Otherwise keep the opening conclusion + closing conclusion
  const head = clean.slice(0, 600).trim();
  const tail = clean.slice(-1500).trim();
  return `${head}\n...\n${tail}`;
}

function countMeaningfulChars(text: string): number {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`*_#>\-\[\]()!]/g, ' ')
    .replace(/\s+/g, '')
    .length;
}

/**
 * The `/kswarm` command expands its playbook into the submitted prompt. Work log
 * titles/summaries only need the user's goal, never the injected English
 * coordinator instructions.
 */
function normalizeWorklogUserPrompt(raw: string): string {
  if (!/^<kswarm-session(?:\s|>)/.test(raw)) return raw;
  const goalMatch = /<kswarm-goal>([\s\S]*?)<\/kswarm-goal>/.exec(raw);
  const goal = goalMatch && goalMatch[1] ? goalMatch[1].trim() : '';
  return goal ? `/kswarm ${goal}` : '/kswarm';
}

export function analyzeSessionForWorklog(input: AnalyzeSessionInput): SessionWorklogAnalysis {
  const turns = Array.isArray(input.turns) ? input.turns : [];
  const validTurns = turns.filter((t) => !t?.error && !t?.incomplete);
  const workingTurns = validTurns.length > 0 ? validTurns : turns;

  const allUserPrompts = workingTurns
    .map((t) => normalizeWorklogUserPrompt(String(t?.prompt ?? '').trim()))
    .filter(Boolean);
  const userPrompt = allUserPrompts[allUserPrompts.length - 1] || '';

  const latestTurnWithText = [...workingTurns]
    .reverse()
    .find((t) => stripThinkTags(String(t?.text ?? '')).length > 0);
  const finalAssistantText = stripThinkTags(String(latestTurnWithText?.text ?? ''));
  const finalResultText = extractFinalResultSlice(finalAssistantText, input.preferFinalResult);

  let mutatingToolCount = 0;
  let readonlyToolCount = 0;
  const mutatingTools: string[] = [];
  const mutatingFileSet = new Set<string>();
  const artifactFileSet = new Set<string>();

  for (const turn of workingTurns) {
    for (const tc of turn?.toolCalls || []) {
      const kind = classifyToolCall(tc);
      const label = String(tc.name || tc.tool || tc.kind || 'tool').trim();
      if (kind === 'mutating') {
        mutatingToolCount += 1;
        if (label && !mutatingTools.includes(label)) mutatingTools.push(label);
        extractPathsFromObject(tc, mutatingFileSet, input.workspacePath);
        extractPathsFromObject(tc.input, mutatingFileSet, input.workspacePath);
        extractPathsFromObject(tc.args, mutatingFileSet, input.workspacePath);
        extractPathsFromObject(tc.arguments, mutatingFileSet, input.workspacePath);
      } else if (kind === 'readonly') {
        readonlyToolCount += 1;
      }
    }
    for (const art of turn?.artifacts || []) {
      const raw = art?.path || art?.filePath || art?.name;
      if (raw) {
        const f = formatTouchedFile(raw, input.workspacePath);
        if (f) artifactFileSet.add(f);
      }
    }
  }

  const mentionedFiles = extractFileMentionsFromText(finalResultText || finalAssistantText, input.workspacePath);
  const touchedFiles = Array.from(
    new Set([...mutatingFileSet, ...artifactFileSet, ...mentionedFiles]),
  ).slice(0, 12);

  const hasConcreteChangeSignal =
    mutatingToolCount > 0 ||
    artifactFileSet.size > 0 ||
    CONCRETE_CHANGE_RE.test(finalResultText || finalAssistantText);

  const latestUpdatedAt = [...workingTurns]
    .reverse()
    .map((t) => t?.updatedAt || t?.startedAt)
    .find((v): v is string => typeof v === 'string' && v.trim().length > 0);

  const sessionTitle = String(input.sessionTitle || '').trim();
  const baseAnalysis: SessionWorklogAnalysis = {
    shouldConsider: true,
    userPrompt,
    allUserPrompts,
    finalAssistantText,
    finalResultText,
    mutatingToolCount,
    readonlyToolCount,
    mutatingTools,
    touchedFiles,
    hasConcreteChangeSignal,
    sessionTitle,
    turnCount: workingTurns.length,
    latestUpdatedAt,
  };

  // Even when filterNoise is false, skip genuinely empty sessions
  const meaningfulLen = countMeaningfulChars(finalAssistantText);
  if (meaningfulLen === 0 && mutatingToolCount === 0) {
    return { ...baseAnalysis, shouldConsider: false, skipReason: '会话无有效输出结果' };
  }

  if (!input.filterNoise) {
    return baseAnalysis;
  }

  // Stage-1 Gate 1: Empty / trivial output with zero mutating tools
  if (meaningfulLen < 18 && mutatingToolCount === 0) {
    return { ...baseAnalysis, shouldConsider: false, skipReason: '输出内容过短且无实质改动' };
  }

  // Stage-1 Gate 2: User ignoreKeywords
  const ignoreList = (input.ignoreKeywords || []).map((k) => k.trim()).filter(Boolean);
  if (ignoreList.length > 0) {
    const haystack = `${sessionTitle}\n${allUserPrompts.join('\n')}`.toLowerCase();
    for (const kw of ignoreList) {
      if (haystack.includes(kw.toLowerCase())) {
        return {
          ...baseAnalysis,
          shouldConsider: false,
          skipReason: `命中忽略关键词: ${kw}`,
        };
      }
    }
  }

  // Stage-1 Gate 3: Greeting / chitchat / ping with zero mutating tools
  if (mutatingToolCount === 0 && userPrompt && GREETING_CHITCHAT_RE.test(userPrompt)) {
    return { ...baseAnalysis, shouldConsider: false, skipReason: '纯寒暄或连通性测试对话' };
  }

  // Stage-1 Gate 4: Pure Q&A / explanation / lookup with zero mutating tools
  if (mutatingToolCount === 0) {
    const combinedPrompts = allUserPrompts.join('\n');
    const looksLikeQuery = QUERY_PROMPT_RE.test(combinedPrompts);
    const looksLikeAction = ACTION_PROMPT_RE.test(combinedPrompts);

    if (looksLikeQuery && !looksLikeAction && !hasConcreteChangeSignal) {
      return { ...baseAnalysis, shouldConsider: false, skipReason: '纯问答/查询/代码解释，无实质项目变更' };
    }

    // Pure read-only exploration (only read/search tools, no concrete change reported)
    if (readonlyToolCount > 0 && !hasConcreteChangeSignal) {
      return { ...baseAnalysis, shouldConsider: false, skipReason: '仅执行只读查询分析，未产生代码或配置改动' };
    }

    // General off-topic / chitchat conversation with zero files and zero concrete change signals
    if (!hasConcreteChangeSignal && touchedFiles.length === 0 && !looksLikeAction) {
      return { ...baseAnalysis, shouldConsider: false, skipReason: '未检测到项目文件改动或明确变更结果' };
    }
  }

  return baseAnalysis;
}

export function classifyModule(
  text: string,
  files: string[],
  modules: WorklogModuleRule[] = DEFAULT_WORKLOG_MODULES,
): string {
  const list = modules.length > 0 ? modules : DEFAULT_WORKLOG_MODULES;
  const fallback =
    list.find((m) => m.id === 'other' || m.name.includes('其他') || m.name.toLowerCase() === 'other')?.name ||
    list[list.length - 1].name;

  const lowerText = String(text ?? '').toLowerCase();
  const lowerFiles = files.map((f) => f.toLowerCase()).join('\n');

  let bestName = fallback;
  let bestScore = 0;

  for (const mod of list) {
    const isFallback = mod.id === 'other' || mod.name.includes('其他');
    let score = 0;

    if (mod.name && lowerText.includes(mod.name.toLowerCase())) {
      score += 6;
    }

    for (const rawKw of mod.keywords || []) {
      const kw = rawKw.trim().toLowerCase();
      if (!kw) continue;

      if (lowerFiles.includes(kw)) {
        score += 4;
      }

      if (kw.length <= 3 && /^[a-z0-9]+$/.test(kw)) {
        // Short ASCII keywords like "ui", "db", "ci", "cd", "sql", "etl", "api", "fix", "bug": require word boundary
        const boundaryRe = new RegExp(`(^|[^a-z0-9])${kw}([^a-z0-9]|$)`, 'i');
        if (boundaryRe.test(lowerText)) score += 2.5;
        if (boundaryRe.test(lowerFiles)) score += 3;
      } else if (lowerText.includes(kw)) {
        score += 2;
      }
    }

    if (isFallback) {
      score *= 0.4;
    }

    if (score > bestScore) {
      bestScore = score;
      bestName = mod.name;
    }
  }

  return bestScore > 0 ? bestName : fallback;
}

function cleanSentence(raw: string, maxLen: number): string {
  let s = String(raw ?? '')
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/, '')
    .replace(/^#+\s*/, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^(好的[，,。！!]?|已经?为您|我已(经)?|总结[:：]?|完成内容[:：]?|Here(?:'s| is)\s+(?:a\s+)?summary[:：]?\s*)/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (s.length > maxLen) {
    s = s.slice(0, maxLen - 1).trimEnd() + '…';
  }
  return s;
}

/**
 * Deterministic direct changelog extraction from final assistant result + touched files.
 */
export function directExtractEntry(
  analysis: SessionWorklogAnalysis,
  modules: WorklogModuleRule[] = DEFAULT_WORKLOG_MODULES,
  detailStyle: WorklogDetailStyle = 'concise',
): DirectExtractResult {
  if (!analysis.shouldConsider) {
    return {
      shouldLog: false,
      reason: analysis.skipReason || '未检测到实质变更',
    };
  }

  const sourceText = analysis.finalResultText || analysis.finalAssistantText;
  const rawLines = sourceText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('```') && !/^[-=]{3,}$/.test(l));

  const bulletCandidates: string[] = [];
  for (const line of rawLines) {
    if (/^(?:[-*+]|\d+\.)\s+/.test(line)) {
      const cleaned = cleanSentence(line, detailStyle === 'concise' ? 110 : 160);
      if (cleaned.length >= 6 && !bulletCandidates.includes(cleaned)) {
        bulletCandidates.push(cleaned);
      }
    }
  }

  // Pick a concise title
  let title = '';
  const firstMeaningfulLine = rawLines.find((l) => !/^#{1,4}\s*(总结|完成内容|改动说明|Summary|Changes|Done)/i.test(l));
  if (firstMeaningfulLine) {
    const firstSentence = firstMeaningfulLine.split(/[。！？!?\n]/)[0] || firstMeaningfulLine;
    title = cleanSentence(firstSentence, 54);
  }
  if (!title || title.length < 4) {
    title = cleanSentence(analysis.sessionTitle || analysis.userPrompt || '项目变更记录', 54);
  }

  // Extract bullets
  const maxBullets = detailStyle === 'concise' ? 2 : 4;
  const bullets: string[] = [];
  for (const cand of bulletCandidates) {
    if (bullets.length >= maxBullets) break;
    if (cand === title || title.includes(cand)) continue;
    bullets.push(cand);
  }

  if (bullets.length === 0) {
    const sentences = sourceText
      .replace(/```[\s\S]*?```/g, ' ')
      .split(/[。！？\n]+/)
      .map((s) => cleanSentence(s, detailStyle === 'concise' ? 110 : 160))
      .filter((s) => s.length >= 8 && s !== title && !title.includes(s));
    for (const s of sentences.slice(0, maxBullets)) {
      bullets.push(s);
    }
  }

  const files = analysis.touchedFiles.slice(0, detailStyle === 'concise' ? 5 : 8);
  const classifyInput = `${title}\n${analysis.userPrompt}\n${bullets.join('\n')}\n${sourceText.slice(0, 1200)}`;
  const moduleName = classifyModule(classifyInput, files, modules);

  return {
    shouldLog: true,
    module: moduleName,
    title,
    bullets,
    files,
  };
}

// ============================================================================
// AI Summarizer Prompt Builder & Strict JSON Parser
// ============================================================================

export const WORKLOG_READONLY_SYSTEM_PREFIX =
  'Answer directly from the text below. Do not run any tools, read or change any files, or run commands.';

export function buildSummarizerPrompt(
  analysis: SessionWorklogAnalysis,
  settings: WorklogSettingsBase,
  workspaceName: string,
): string {
  const moduleList = (settings.modules?.length ? settings.modules : DEFAULT_WORKLOG_MODULES)
    .map((m) => {
      const desc = m.description ? `（${m.description}）` : '';
      const kws = m.keywords?.length ? ` [关键词: ${m.keywords.slice(0, 8).join(', ')}]` : '';
      return `- ${m.name}${desc}${kws}`;
    })
    .join('\n');

  const styleGuide =
    settings.detailStyle === 'standard'
      ? '标准模式：1 条清晰 title（<=32字），2~4 条简洁 bullets（概括具体改动、影响与验证结果），以及关键涉及文件 files。'
      : '极简模式：1 条精炼 title（<=26字），1~2 条核心要点 bullets（去掉过程细节），以及关键涉及文件 files（<=5个）。';

  const filterGuide = settings.filterNoise
    ? '严格降噪规则：如果本次对话只是代码查询、原理解释、状态检查、日常问答、寒暄或与当前工作区实质变更无关的对话，且未产生代码/页面/工作流/ETL/配置/文档的实际改动或明确成果，必须返回 {"shouldLog": false, "reason": "简短原因"}。'
    : '宽松模式：只要会话有有价值的输出即可提炼为一条工作日志。';

  const resultFocusGuide = settings.preferFinalResult
    ? '结果优先：直接基于会话的“最终结论/成果”提炼日志，忽略中间排查、试错与冗长解释。'
    : '结合用户需求与会话结果提炼日志。';

  const customRule = settings.customPrompt?.trim()
    ? `\n附加要求：\n${settings.customPrompt.trim()}\n`
    : '';

  const promptSlice = analysis.allUserPrompts.slice(-3).join('\n---\n').slice(0, 1200);
  const resultSlice = (analysis.finalResultText || analysis.finalAssistantText).slice(0, 4200);
  const filesSummary = analysis.touchedFiles.length > 0 ? analysis.touchedFiles.join(', ') : '（未自动捕获）';

  return [
    WORKLOG_READONLY_SYSTEM_PREFIX,
    '',
    `你是项目「${workspaceName}」的工作日志整理助手。请根据下方会话内容，提炼结构化、精简的工作日志条目。`,
    '',
    '### 可选功能模块（module 字段必须严格使用以下名称之一）：',
    moduleList,
    '',
    '### 提炼规则：',
    `1. ${filterGuide}`,
    `2. ${resultFocusGuide}`,
    `3. ${styleGuide}`,
    '4. 仅输出一个合法的 JSON 对象，不要包含 Markdown 代码块、解释文字或多余前后缀。',
    '   - 需要记录时：{"shouldLog": true, "module": "<上述模块名称之一>", "title": "<精简标题>", "bullets": ["<要点1>"], "files": ["path/to/file"]}',
    '   - 无需记录时：{"shouldLog": false, "reason": "<跳过原因>"}',
    customRule,
    '### 会话数据：',
    `- 工作区：${workspaceName}`,
    `- 改动类工具调用数：${analysis.mutatingToolCount}（工具：${analysis.mutatingTools.join(', ') || '无'}）`,
    `- 涉及文件线索：${filesSummary}`,
    '',
    '#### 用户需求：',
    promptSlice || '（无）',
    '',
    '#### 会话最终结果：',
    resultSlice || '（无）',
  ].join('\n');
}

export type ParsedSummarizerResponse =
  | {
      ok: true;
      shouldLog: false;
      reason: string;
    }
  | {
      ok: true;
      shouldLog: true;
      module: string;
      title: string;
      bullets: string[];
      files: string[];
    }
  | {
      ok: false;
      error: string;
    };

function extractFirstJsonObject(text: string): string | null {
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start >= 0) {
          return text.slice(start, i + 1);
        }
      }
    }
  }
  return null;
}

function matchConfiguredModule(
  rawModule: string,
  fallbackText: string,
  files: string[],
  modules: WorklogModuleRule[],
): string {
  const list = modules.length > 0 ? modules : DEFAULT_WORKLOG_MODULES;
  const trimmed = String(rawModule ?? '').trim();
  if (trimmed) {
    const exact = list.find((m) => m.name === trimmed);
    if (exact) return exact.name;

    const lower = trimmed.toLowerCase();
    const ciMatch = list.find((m) => m.name.toLowerCase() === lower || m.id.toLowerCase() === lower);
    if (ciMatch) return ciMatch.name;

    const fuzzy = list.find(
      (m) => m.name.toLowerCase().includes(lower) || lower.includes(m.name.toLowerCase()),
    );
    if (fuzzy) return fuzzy.name;
  }

  return classifyModule(`${trimmed}\n${fallbackText}`, files, list);
}

export function parseSummarizerResponse(
  rawText: string,
  modules: WorklogModuleRule[] = DEFAULT_WORKLOG_MODULES,
): ParsedSummarizerResponse {
  const cleaned = stripThinkTags(rawText)
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!cleaned) {
    return { ok: false, error: '模型返回为空' };
  }

  const jsonCandidate = extractFirstJsonObject(cleaned);
  if (!jsonCandidate) {
    return { ok: false, error: '模型返回中未找到合法 JSON 对象' };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(jsonCandidate) as Record<string, unknown>;
  } catch (err) {
    return {
      ok: false,
      error: `JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (parsed.shouldLog === false) {
    const reason =
      typeof parsed.reason === 'string' && parsed.reason.trim()
        ? parsed.reason.trim().slice(0, 160)
        : 'AI 判定为非实质变更对话，已自动过滤';
    return { ok: true, shouldLog: false, reason };
  }

  const title = typeof parsed.title === 'string' ? parsed.title.replace(/\r?\n/g, ' ').trim().slice(0, 100) : '';
  if (!title) {
    return { ok: false, error: '模型返回缺少 title 字段' };
  }

  const bullets = Array.isArray(parsed.bullets)
    ? parsed.bullets
        .map((b) => String(b ?? '').replace(/\r?\n/g, ' ').trim())
        .filter(Boolean)
        .slice(0, 6)
        .map((b) => b.slice(0, 220))
    : [];

  const files = Array.isArray(parsed.files)
    ? Array.from(
        new Set(
          parsed.files
            .map((f) => String(f ?? '').trim().replace(/^`+|`+$/g, ''))
            .filter(Boolean),
        ),
      ).slice(0, 12)
    : [];

  const moduleName = matchConfiguredModule(
    typeof parsed.module === 'string' ? parsed.module : '',
    `${title}\n${bullets.join('\n')}`,
    files,
    modules,
  );

  return {
    ok: true,
    shouldLog: true,
    module: moduleName,
    title,
    bullets,
    files,
  };
}

// ============================================================================
// Digest / Period Summary Report Generator
// ============================================================================

export function buildDigestMarkdown(params: {
  workspacePath: string;
  displayName: string;
  fromDate: string;
  toDate: string;
  docs: WorklogDocument[];
  modules?: WorklogModuleRule[];
}): WorklogDigestResult {
  const configuredModules = params.modules?.length ? params.modules : DEFAULT_WORKLOG_MODULES;
  const filteredDocs = [...params.docs]
    .filter((d) => d.exists && d.date >= params.fromDate && d.date <= params.toDate)
    .sort((a, b) => a.date.localeCompare(b.date));

  const grouped = new Map<string, Array<{ date: string; entry: WorklogEntry }>>();
  let daysCount = 0;
  let entriesCount = 0;

  for (const doc of filteredDocs) {
    if (doc.entries.length > 0) daysCount += 1;
    for (const entry of doc.entries) {
      entriesCount += 1;
      const mod = entry.module || '其他变更';
      const arr = grouped.get(mod) || [];
      arr.push({ date: doc.date, entry });
      grouped.set(mod, arr);
    }
  }

  // Order module names by configured order first, then custom modules
  const rank = new Map<string, number>();
  configuredModules.forEach((m, idx) => rank.set(m.name, idx));
  const orderedNames = [...grouped.keys()].sort((a, b) => {
    const ra = rank.get(a);
    const rb = rank.get(b);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return a.localeCompare(b);
  });

  const moduleStats = orderedNames.map((name) => ({
    name,
    count: grouped.get(name)?.length || 0,
  }));

  const lines: string[] = [
    `# 工作日志汇总 · ${params.displayName}（${params.fromDate} ~ ${params.toDate}）`,
    '',
    `> 统计区间：${params.fromDate} 至 ${params.toDate} · 活跃天数：${daysCount} 天 · 变更条目：${entriesCount} 条`,
    '',
  ];

  if (entriesCount === 0) {
    lines.push('_该时间区间内暂无已记录的工作日志条目。_');
  } else {
    lines.push('## 模块分布', '');
    for (const st of moduleStats) {
      lines.push(`- **${st.name}**：${st.count} 条`);
    }
    lines.push('');

    for (const name of orderedNames) {
      const items = grouped.get(name) || [];
      lines.push(`## ${name}`, '');
      for (const { date, entry } of items) {
        const summaryBullet = entry.bullets[0] ? ` — ${entry.bullets[0]}` : '';
        const filesSuffix =
          entry.files.length > 0
            ? `（涉及 ${entry.files.slice(0, 4).map((f) => `\`${f}\``).join(', ')}）`
            : '';
        lines.push(`- **[${date}] ${entry.title}**${summaryBullet}${filesSuffix}`);
      }
      lines.push('');
    }
  }

  return {
    workspacePath: params.workspacePath,
    displayName: params.displayName,
    fromDate: params.fromDate,
    toDate: params.toDate,
    daysCount,
    entriesCount,
    modules: moduleStats,
    markdown: lines.join('\n').trimEnd() + '\n',
  };
}

export function buildDigestPolishPrompt(digest: WorklogDigestResult, customPrompt?: string): string {
  return [
    WORKLOG_READONLY_SYSTEM_PREFIX,
    '',
    `请基于下方「${digest.displayName}」在 ${digest.fromDate} ~ ${digest.toDate} 期间的工作日志汇总，润色为一份可直接用于周报/月报汇报的精简 Markdown 总结。`,
    '要求：',
    '1. 保留原有的功能模块分组结构，不编造不存在的变更。',
    '2. 顶部增加 2~3 条“核心进展亮点”总结，其余按模块合并同类改动并去重。',
    '3. 直接输出最终 Markdown 内容，不要包含解释性前后缀。',
    customPrompt?.trim() ? `4. 附加要求：${customPrompt.trim()}` : '',
    '',
    '### 原始汇总：',
    digest.markdown,
  ]
    .filter(Boolean)
    .join('\n');
}
