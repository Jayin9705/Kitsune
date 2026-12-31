import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { ContentBlock, ToolDefinition, ToolResult } from './types';

export interface ToolRuntimeContext {
  cwd: string;
  workspaceRoot: string;
  setCwd?: (nextCwd: string) => void;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

const MAX_READ_BYTES = 96 * 1024;
const MAX_READ_LINES = 800;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_SHELL_OUTPUT = 32 * 1024;
const MAX_FETCH_BYTES = 64 * 1024;
const DEFAULT_SHELL_TIMEOUT_MS = 60_000;
const MAX_SHELL_TIMEOUT_MS = 300_000;
const SKIP_DIRS = new Set(['.git', 'node_modules', '.next', '.nuxt', 'dist', 'build', '.venv', '__pycache__']);

const IMAGE_EXT_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

export function resolveToolPath(inputPath: string | undefined, cwd: string): string {
  const raw = String(inputPath ?? '').trim();
  if (!raw) return path.resolve(cwd);
  return path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(cwd, raw);
}

export function extractToolPaths(
  toolName: string,
  args: Record<string, unknown>,
  cwd: string,
): string[] {
  const candidates: string[] = [];
  const pushIfStr = (v: unknown) => {
    if (typeof v === 'string' && v.trim()) {
      candidates.push(resolveToolPath(v, cwd));
    }
  };
  switch (toolName) {
    case 'read_file':
    case 'write_file':
    case 'edit_file':
      pushIfStr(args.path);
      break;
    case 'list_dir':
    case 'glob':
    case 'search':
      pushIfStr(args.path ?? cwd);
      break;
    case 'shell':
      if (typeof args.cwd === 'string' && args.cwd.trim()) {
        pushIfStr(args.cwd);
      }
      break;
    default:
      break;
  }
  return candidates;
}

function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192);
  let nonPrintable = 0;
  for (let i = 0; i < sampleLen; i++) {
    const byte = buf[i];
    if (byte === 0) return true;
    if (byte < 7 || (byte > 14 && byte < 32 && byte !== 27)) {
      nonPrintable++;
    }
  }
  return sampleLen > 0 && nonPrintable / sampleLen > 0.3;
}

function capMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.45);
  const tail = Math.floor(maxChars * 0.45);
  const omitted = text.length - head - tail;
  return `${text.slice(0, head)}\n... [${omitted} chars truncated] ...\n${text.slice(text.length - tail)}`;
}

/** Collects process output as UTF-8, keeping only the head and tail once it exceeds `maxChars`. */
function createOutputCollector(maxChars: number) {
  const decoder = new StringDecoder('utf8');
  const half = Math.floor(maxChars / 2);
  let head = '';
  let tail = '';
  let omitted = 0;
  const push = (text: string) => {
    const room = half - head.length;
    head += text.slice(0, room);
    tail += text.slice(room);
    if (tail.length > half) {
      omitted += tail.length - half;
      tail = tail.slice(-half);
    }
  };
  return {
    write: (chunk: Buffer) => push(decoder.write(chunk)),
    end: () => {
      push(decoder.end());
      return omitted > 0 ? `${head}\n... [${omitted} chars truncated] ...\n${tail}` : head + tail;
    },
  };
}

function hasUtf16Bom(buf: Buffer): boolean {
  return buf[0] === 0xff && buf[1] === 0xfe;
}

function decodeTextFile(buf: Buffer): {
  text: string;
  encoding: 'utf8' | 'utf16le' | 'gb18030' | 'unknown encoding';
} {
  if (hasUtf16Bom(buf)) {
    return { text: buf.subarray(2).toString('utf16le'), encoding: 'utf16le' };
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf);
    return { text, encoding: 'utf8' };
  } catch {
    // not UTF-8
  }
  try {
    return { text: new TextDecoder('gb18030', { fatal: true }).decode(buf), encoding: 'gb18030' };
  } catch {
    return { text: buf.toString('utf8'), encoding: 'unknown encoding' };
  }
}

function okText(text: string, metadata?: Record<string, unknown>): ToolResult {
  return { content: [{ type: 'text', text }], isError: false, metadata };
}

function errText(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

export function resolveRipgrepBinary(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = String(env.JAY_RG_BIN ?? '').trim();
  if (explicit && fs.existsSync(explicit)) return explicit;

  const rgName = process.platform === 'win32' ? 'rg.exe' : 'rg';
  const candidateRoots = [
    path.dirname(process.argv[1] || process.cwd()),
    path.resolve(path.dirname(process.argv[1] || process.cwd()), '..'),
    process.cwd(),
  ];
  for (const root of candidateRoots) {
    for (const rel of [
      ['native', rgName],
      ['vendor', 'native', rgName],
      ['dist-server', 'native', rgName],
    ]) {
      const candidate = path.join(root, ...rel);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Converts a glob pattern (`*`, `**`, `?`, `{a,b}`) into a RegExp over POSIX `/` paths.
 */
export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  let regex = '^';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regex += '(?:.*/)?';
          i += 3;
        } else {
          regex += '.*';
          i += 2;
        }
      } else {
        regex += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      regex += '[^/]';
      i += 1;
    } else if (ch === '{') {
      const close = normalized.indexOf('}', i);
      if (close !== -1) {
        const inner = normalized
          .slice(i + 1, close)
          .split(',')
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('|');
        regex += `(?:${inner})`;
        i = close + 1;
      } else {
        regex += '\\{';
        i += 1;
      }
    } else if (/[.+^$()|[\]\\]/.test(ch)) {
      regex += '\\' + ch;
      i += 1;
    } else {
      regex += ch;
      i += 1;
    }
  }
  regex += '$';
  return new RegExp(regex, process.platform === 'win32' ? 'i' : '');
}

async function execReadFile(
  args: Record<string, unknown>,
  ctx: ToolRuntimeContext,
): Promise<ToolResult> {
  const filePath = resolveToolPath(String(args.path ?? ''), ctx.cwd);
  if (!args.path) return errText('Missing required argument: path');
  if (!fs.existsSync(filePath)) return errText(`File not found: ${filePath}`);

  const stat = fs.statSync(filePath);
  if (stat.isDirectory()) {
    return errText(`Path is a directory (use list_dir instead): ${filePath}`);
  }

  const ext = path.extname(filePath).toLowerCase();
  if (IMAGE_EXT_MIME[ext]) {
    if (stat.size > MAX_IMAGE_BYTES) {
      return errText(`Image file exceeds ${MAX_IMAGE_BYTES / 1024 / 1024}MB limit: ${filePath}`);
    }
    const buf = fs.readFileSync(filePath);
    const blocks: ContentBlock[] = [
      { type: 'text', text: `Loaded image ${filePath} (${stat.size} bytes)` },
      { type: 'image', mimeType: IMAGE_EXT_MIME[ext], data: buf.toString('base64') },
    ];
    return { content: blocks, isError: false };
  }

  const buf = fs.readFileSync(filePath);
  if (!hasUtf16Bom(buf) && isBinaryBuffer(buf)) {
    return errText(`Binary file detected (${stat.size} bytes) — cannot display as text: ${filePath}`);
  }

  const { text: rawText, encoding } = decodeTextFile(buf);
  const allLines = rawText.split(/\r?\n/);
  const totalLines = allLines.length;
  const startLine = Math.max(1, Math.floor(Number(args.start_line ?? 1) || 1));
  if (startLine > totalLines) {
    return errText(`start_line ${startLine} is past the end of ${filePath} (${totalLines} lines).`);
  }
  const requestedEnd =
    args.end_line !== undefined && Number(args.end_line) > 0
      ? Math.floor(Number(args.end_line))
      : startLine + MAX_READ_LINES - 1;
  const endLine = Math.min(totalLines, Math.max(startLine, requestedEnd));

  const linesOut: string[] = [];
  let chars = 0;
  let truncatedByBytes = false;
  let actualEnd = startLine - 1;

  for (let ln = startLine; ln <= endLine; ln++) {
    const formatted = `${ln} | ${allLines[ln - 1] ?? ''}`;
    if (chars + formatted.length + 1 > MAX_READ_BYTES && linesOut.length > 0) {
      truncatedByBytes = true;
      break;
    }
    linesOut.push(formatted);
    chars += formatted.length + 1;
    actualEnd = ln;
  }

  const encodingNote = encoding === 'utf8' ? '' : `, ${encoding}`;
  const header = `File: ${filePath} (lines ${startLine}-${actualEnd} of ${totalLines}${encodingNote})`;
  const footer =
    actualEnd < totalLines
      ? `\n[... ${totalLines - actualEnd} more lines${truncatedByBytes ? ' (byte limit reached)' : ''}; pass start_line=${actualEnd + 1} to continue]`
      : '';

  return okText(`${header}\n${linesOut.join('\n')}${footer}`);
}

async function execWriteFile(
  args: Record<string, unknown>,
  ctx: ToolRuntimeContext,
): Promise<ToolResult> {
  if (!args.path) return errText('Missing required argument: path');
  if (typeof args.content !== 'string') return errText('Missing required string argument: content');

  const filePath = resolveToolPath(String(args.path), ctx.cwd);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, args.content, 'utf8');
  const lines = args.content.split(/\r?\n/).length;
  const bytes = Buffer.byteLength(args.content, 'utf8');
  return okText(`Wrote ${filePath} (${lines} lines, ${bytes} bytes).`);
}

async function execEditFile(
  args: Record<string, unknown>,
  ctx: ToolRuntimeContext,
): Promise<ToolResult> {
  const filePath = resolveToolPath(String(args.path ?? ''), ctx.cwd);
  if (!args.path) return errText('Missing required argument: path');
  if (!fs.existsSync(filePath)) return errText(`File not found: ${filePath}`);

  const { text: original, encoding } = decodeTextFile(fs.readFileSync(filePath));
  if (encoding !== 'utf8' && encoding !== 'utf16le') {
    return errText(
      `${filePath} is not UTF-8, so editing it here would corrupt it. Convert it to UTF-8 first or edit it with a shell script that keeps its encoding.`,
    );
  }

  // Normalize both call forms into an ordered list of edits: `edits[]` (atomic multi-block)
  // or the legacy single {target, replacement, replace_all}.
  const blocks: Array<{ target: string; replacement: string; replaceAll: boolean }> = [];
  if (args.edits !== undefined) {
    if (!Array.isArray(args.edits)) {
      return errText('Invalid argument: edits must be an array of {target, replacement, replace_all?} objects.');
    }
    if (args.edits.length === 0) {
      return errText('Invalid argument: edits must be a non-empty array of {target, replacement, replace_all?} objects.');
    }
    for (let i = 0; i < args.edits.length; i++) {
      const raw = args.edits[i];
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return errText(`edits[${i}] must be an object with target and replacement strings.`);
      }
      const e = raw as Record<string, unknown>;
      if (typeof e.target !== 'string' || e.target.length === 0) {
        return errText(`edits[${i}]: missing required non-empty string argument: target`);
      }
      if (typeof e.replacement !== 'string') {
        return errText(`edits[${i}]: missing required string argument: replacement`);
      }
      blocks.push({ target: e.target, replacement: e.replacement, replaceAll: Boolean(e.replace_all) });
    }
  } else {
    if (typeof args.target !== 'string' || args.target.length === 0) {
      return errText('Missing required non-empty string argument: target');
    }
    if (typeof args.replacement !== 'string') {
      return errText('Missing required string argument: replacement');
    }
    blocks.push({ target: args.target, replacement: args.replacement, replaceAll: Boolean(args.replace_all) });
  }

  const hasCrlf = original.includes('\r\n');
  const onlyCrlf = hasCrlf && !/(?:^|[^\r])\n/.test(original);

  // Apply every block to the in-memory text; nothing is written unless all blocks succeed.
  let updated = original;
  let totalReplaced = 0;
  for (let i = 0; i < blocks.length; i++) {
    let target = blocks[i].target;
    let replacement = blocks[i].replacement;
    const replaceAll = blocks[i].replaceAll;
    const prefix = args.edits !== undefined ? `edits[${i}] ` : '';

    // Models send \n; follow the file's own line endings when it uses CRLF
    if (onlyCrlf || (hasCrlf && !updated.includes(target))) {
      target = target.replace(/\r?\n/g, '\r\n');
      replacement = replacement.replace(/\r?\n/g, '\r\n');
    }

    const parts = updated.split(target);
    const count = parts.length - 1;
    if (count === 0) {
      return errText(`${prefix}target not found in ${filePath}. Ensure exact whitespace and indentation.`);
    }
    if (count > 1 && !replaceAll) {
      return errText(
        `${prefix}target matched ${count} times in ${filePath}. Provide more surrounding lines for a unique match or set replace_all=true.`,
      );
    }
    updated = parts.join(replacement);
    totalReplaced += count;
  }

  fs.writeFileSync(filePath, encoding === 'utf16le' ? `\uFEFF${updated}` : updated, encoding);
  if (args.edits !== undefined) {
    return okText(`Edited ${filePath} (${totalReplaced} replacements)`);
  }
  return okText(`Edited ${filePath} (replaced ${totalReplaced} occurrence${totalReplaced === 1 ? '' : 's'}).`);
}

async function execListDir(
  args: Record<string, unknown>,
  ctx: ToolRuntimeContext,
): Promise<ToolResult> {
  const dirPath = resolveToolPath(args.path ? String(args.path) : undefined, ctx.cwd);
  if (!fs.existsSync(dirPath)) return errText(`Directory not found: ${dirPath}`);
  const stat = fs.statSync(dirPath);
  if (!stat.isDirectory()) return errText(`Not a directory: ${dirPath}`);

  const maxDepth = Math.min(5, Math.max(1, Math.floor(Number(args.max_depth ?? 1) || 1)));
  const maxEntries = Math.min(500, Math.max(10, Math.floor(Number(args.max_entries ?? 200) || 200)));
  const lines: string[] = [];
  let truncated = false;

  const walk = (curr: string, depth: number, prefix: string) => {
    if (lines.length >= maxEntries) {
      truncated = true;
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(curr, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    for (const entry of entries) {
      if (lines.length >= maxEntries) {
        truncated = true;
        return;
      }
      if (depth > 1 && SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(curr, entry.name);
      if (entry.isDirectory()) {
        lines.push(`${prefix}${entry.name}/`);
        if (depth < maxDepth && !SKIP_DIRS.has(entry.name)) {
          walk(full, depth + 1, `${prefix}  `);
        }
      } else {
        let sizeStr = '';
        try {
          const s = fs.statSync(full).size;
          sizeStr = s < 1024 ? ` (${s} B)` : ` (${(s / 1024).toFixed(1)} KB)`;
        } catch {
          // ignore
        }
        lines.push(`${prefix}${entry.name}${sizeStr}`);
      }
    }
  };

  walk(dirPath, 1, '');
  const body = lines.length > 0 ? lines.join('\n') : '(empty directory)';
  return okText(
    `Directory: ${dirPath}\n${body}${truncated ? `\n[... truncated at ${maxEntries} entries]` : ''}`,
  );
}

async function execGlob(
  args: Record<string, unknown>,
  ctx: ToolRuntimeContext,
): Promise<ToolResult> {
  const pattern = String(args.pattern ?? '').trim();
  if (!pattern) return errText('Missing required argument: pattern');

  const rootDir = resolveToolPath(args.path ? String(args.path) : undefined, ctx.cwd);
  if (!fs.existsSync(rootDir)) return errText(`Directory not found: ${rootDir}`);

  const maxResults = Math.min(500, Math.max(1, Math.floor(Number(args.max_results ?? 200) || 200)));
  const matcher = globToRegExp(pattern);
  const matches: string[] = [];
  let truncated = false;

  const walk = (curr: string, relBase: string) => {
    if (matches.length >= maxResults) {
      truncated = true;
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(curr, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (matches.length >= maxResults) {
        truncated = true;
        return;
      }
      if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      const full = path.join(curr, entry.name);
      if (matcher.test(rel)) {
        matches.push(entry.isDirectory() ? `${rel}/` : rel);
      }
      if (entry.isDirectory()) {
        walk(full, rel);
      }
    }
  };

  walk(rootDir, '');
  matches.sort();
  if (matches.length === 0) {
    return okText(`No files matched pattern "${pattern}" in ${rootDir}.`);
  }
  return okText(
    `${matches.join('\n')}${truncated ? `\n[... truncated at ${maxResults} matches]` : ''}`,
  );
}

function runRipgrep(
  rgBin: string,
  opts: {
    pattern: string;
    searchPath: string;
    glob?: string;
    caseSensitive: boolean;
    maxResults: number;
    signal?: AbortSignal;
  },
): Promise<{ ok: boolean; stdout: string; stderr: string; exitCode: number | null }> {
  return new Promise((resolve) => {
    const args = ['--line-number', '--no-heading', '--color', 'never', '--max-filesize', '1M'];
    if (!opts.caseSensitive) args.push('--ignore-case');
    if (opts.glob) args.push('--glob', opts.glob);
    args.push('--', opts.pattern, opts.searchPath);

    const child = spawn(rgBin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let lineCount = 0;
    let settled = false;

    const finish = (ok: boolean, exitCode: number | null) => {
      if (settled) return;
      settled = true;
      resolve({ ok, stdout, stderr, exitCode });
    };

    const onAbort = () => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      finish(false, null);
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length >= MAX_READ_BYTES) return;
      const str = chunk.toString('utf8');
      stdout += str;
      lineCount += (str.match(/\n/g) ?? []).length;
      if (lineCount >= opts.maxResults) {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString('utf8');
    });
    child.on('error', () => {
      opts.signal?.removeEventListener('abort', onAbort);
      finish(false, null);
    });
    child.on('close', (code) => {
      opts.signal?.removeEventListener('abort', onAbort);
      finish(true, code);
    });
  });
}

function pureNodeSearch(opts: {
  pattern: string;
  searchPath: string;
  glob?: string;
  caseSensitive: boolean;
  maxResults: number;
}): { matches: string[]; truncated: boolean } {
  let regex: RegExp;
  try {
    regex = new RegExp(opts.pattern, opts.caseSensitive ? '' : 'i');
  } catch {
    const escaped = opts.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    regex = new RegExp(escaped, opts.caseSensitive ? '' : 'i');
  }
  const globRegex = opts.glob ? globToRegExp(opts.glob) : null;
  const matches: string[] = [];
  let truncated = false;

  const scanFile = (filePath: string, relLabel: string) => {
    if (matches.length >= opts.maxResults) {
      truncated = true;
      return;
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      return;
    }
    if (stat.size > 1024 * 1024) return;
    let buf: Buffer;
    try {
      buf = fs.readFileSync(filePath);
    } catch {
      return;
    }
    if (isBinaryBuffer(buf)) return;
    const lines = buf.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (regex.test(lines[i])) {
        matches.push(`${relLabel}:${i + 1}:${lines[i].slice(0, 240)}`);
        if (matches.length >= opts.maxResults) {
          truncated = true;
          return;
        }
      }
    }
  };

  const stat = fs.statSync(opts.searchPath);
  if (stat.isFile()) {
    scanFile(opts.searchPath, path.basename(opts.searchPath));
    return { matches, truncated };
  }

  const walk = (curr: string, relBase: string) => {
    if (truncated) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(curr, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (truncated) return;
      if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(curr, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        if (globRegex && !globRegex.test(rel) && !globRegex.test(entry.name)) continue;
        scanFile(full, rel);
      }
    }
  };

  walk(opts.searchPath, '');
  return { matches, truncated };
}

async function execSearch(
  args: Record<string, unknown>,
  ctx: ToolRuntimeContext,
): Promise<ToolResult> {
  const pattern = String(args.pattern ?? '').trim();
  if (!pattern) return errText('Missing required argument: pattern');

  const searchPath = resolveToolPath(args.path ? String(args.path) : undefined, ctx.cwd);
  if (!fs.existsSync(searchPath)) return errText(`Search path not found: ${searchPath}`);

  const glob = typeof args.glob === 'string' && args.glob.trim() ? args.glob.trim() : undefined;
  const caseSensitive = Boolean(args.case_sensitive ?? false);
  const maxResults = Math.min(300, Math.max(1, Math.floor(Number(args.max_results ?? 100) || 100)));

  const rgBin = resolveRipgrepBinary(ctx.env);
  if (rgBin) {
    const res = await runRipgrep(rgBin, {
      pattern,
      searchPath,
      glob,
      caseSensitive,
      maxResults,
      signal: ctx.signal,
    });
    if (res.ok) {
      const rawLines = res.stdout
        .split(/\r?\n/)
        .map((l) => l.trimEnd())
        .filter(Boolean);
      if (rawLines.length === 0) {
        if (res.exitCode === 2 && res.stderr.trim()) {
          return errText(`Search error: ${res.stderr.trim()}`);
        }
        return okText(`No matches for "${pattern}" in ${searchPath}.`);
      }
      const sliced = rawLines.slice(0, maxResults);
      return okText(
        `${sliced.join('\n')}${rawLines.length > maxResults ? `\n[... truncated at ${maxResults} matches]` : ''}`,
      );
    }
  }

  // Pure-Node fallback when ripgrep binary is not present
  const fallback = pureNodeSearch({
    pattern,
    searchPath,
    glob,
    caseSensitive,
    maxResults,
  });
  if (fallback.matches.length === 0) {
    return okText(`No matches for "${pattern}" in ${searchPath}.`);
  }
  return okText(
    `${fallback.matches.join('\n')}${fallback.truncated ? `\n[... truncated at ${maxResults} matches]` : ''}`,
  );
}

async function execShell(
  args: Record<string, unknown>,
  ctx: ToolRuntimeContext,
): Promise<ToolResult> {
  const command = String(args.command ?? '').trim();
  if (!command) return errText('Missing required argument: command');

  const requestedCwd =
    typeof args.cwd === 'string' && args.cwd.trim()
      ? resolveToolPath(args.cwd, ctx.cwd)
      : ctx.cwd;
  if (!fs.existsSync(requestedCwd)) {
    return errText(`Working directory does not exist: ${requestedCwd}`);
  }

  const timeoutMs = Math.min(
    MAX_SHELL_TIMEOUT_MS,
    Math.max(1000, Math.floor(Number(args.timeout_ms ?? DEFAULT_SHELL_TIMEOUT_MS) || DEFAULT_SHELL_TIMEOUT_MS)),
  );

  // Track simple `cd <dir>` changes via a sentinel marker when running in workspace shell
  const isWin = process.platform === 'win32';
  const cwdMarker = `__KITSUNE_CWD_${Date.now()}_${Math.random().toString(36).slice(2, 8)}__`;

  const shellCmd = isWin ? 'powershell.exe' : '/bin/sh';
  const psScript = isWin
    ? [
        '[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)',
        '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
        '$OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
        "$ProgressPreference = 'SilentlyContinue'",
        '$LASTEXITCODE = 0',
        command,
        '$__ok = $?; $__kc = $LASTEXITCODE',
        `Write-Output ("${cwdMarker}:" + (Get-Location).Path)`,
        'if ($null -ne $__kc -and $__kc -ne 0) { exit $__kc } elseif (-not $__ok) { exit 1 } else { exit 0 }',
      ].join('\n')
    : '';
  const shellArgs = isWin
    ? [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        Buffer.from(psScript, 'utf16le').toString('base64'),
      ]
    : ['-c', `${command}\n__kc=$?\nprintf '\\n${cwdMarker}:%s\\n' "$PWD"\nexit $__kc`];

  // Commands never need the agent's own model credentials
  const childEnv = { ...(ctx.env ?? process.env) };
  delete childEnv.KITSUNE_API_KEY;
  delete childEnv.KITSUNE_API_HEADERS;

  return new Promise<ToolResult>((resolve) => {
    const child = spawn(shellCmd, shellArgs, {
      cwd: requestedCwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // Own process group on POSIX so a timeout can stop the whole tree
      detached: !isWin,
    });

    const stdoutCollector = createOutputCollector(MAX_SHELL_OUTPUT * 2);
    const stderrCollector = createOutputCollector(MAX_SHELL_OUTPUT * 2);
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const killChild = () => {
      if (!child.pid) return;
      if (isWin) {
        // taskkill must see the parent alive to walk its children, so only fall back to child.kill()
        const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
        killer.on('error', () => child.kill());
        killer.unref();
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // already exited
        }
      }
      // A detached grandchild can keep the pipes open; do not wait for it
      setTimeout(() => finalize(null), 2000).unref();
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, timeoutMs);

    const onAbort = () => {
      aborted = true;
      killChild();
    };
    ctx.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', stdoutCollector.write);
    child.stderr.on('data', stderrCollector.write);

    const finalize = (exitCode: number | null, errMessage?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ctx.signal?.removeEventListener('abort', onAbort);
      let stdout = stdoutCollector.end();
      const stderr = stderrCollector.end();

      // Extract tracked cwd marker from stdout
      const markerPrefix = `${cwdMarker}:`;
      const markerIdx = stdout.lastIndexOf(markerPrefix);
      let nextCwd: string | undefined;
      if (markerIdx !== -1) {
        const rest = stdout.slice(markerIdx + markerPrefix.length);
        const lineEnd = rest.search(/\r?\n/);
        const parsedCwd = (lineEnd === -1 ? rest : rest.slice(0, lineEnd)).trim();
        if (parsedCwd && fs.existsSync(parsedCwd)) {
          nextCwd = parsedCwd;
          if (!args.cwd && ctx.setCwd) {
            ctx.setCwd(parsedCwd);
          }
        }
        stdout = (
          stdout.slice(0, markerIdx) + (lineEnd === -1 ? '' : rest.slice(lineEnd))
        ).trimEnd();
      }

      const parts: string[] = [];
      if (errMessage) parts.push(`Error: ${errMessage}`);
      if (timedOut) parts.push(`Command timed out after ${timeoutMs}ms.`);
      if (aborted) parts.push('Command cancelled.');
      if (stdout.trim()) parts.push(stdout.trimEnd());
      if (stderr.trim()) parts.push(`[stderr]\n${stderr.trimEnd()}`);
      if (parts.length === 0) parts.push('(no output)');

      const combined = capMiddle(parts.join('\n'), MAX_SHELL_OUTPUT);
      const code = exitCode ?? (timedOut || aborted || errMessage ? 1 : 0);
      const output = `Exit code: ${code}${nextCwd ? ` | cwd: ${nextCwd}` : ''}\n${combined}`;
      resolve({
        content: [{ type: 'text', text: output }],
        isError: code !== 0 || timedOut || aborted || Boolean(errMessage),
        metadata: { exitCode: code, cwd: nextCwd ?? requestedCwd },
      });
    };

    child.on('error', (err) => finalize(1, err.message));
    child.on('close', (code) => finalize(code));
  });
}

function stripHtmlToText(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|tr|br|section|article)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

async function execWebFetch(
  args: Record<string, unknown>,
  ctx: ToolRuntimeContext,
): Promise<ToolResult> {
  const rawUrl = String(args.url ?? '').trim();
  if (!rawUrl) return errText('Missing required argument: url');

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return errText(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return errText(`Unsupported protocol "${parsed.protocol}" — only http and https are allowed.`);
  }

  const maxBytes = Math.min(
    256 * 1024,
    Math.max(1024, Math.floor(Number(args.max_bytes ?? MAX_FETCH_BYTES) || MAX_FETCH_BYTES)),
  );
  const timeoutMs = Math.min(
    60_000,
    Math.max(1000, Math.floor(Number(args.timeout_ms ?? 20_000) || 20_000)),
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  ctx.signal?.addEventListener('abort', onParentAbort, { once: true });

  const fetchFn = ctx.fetchImpl ?? globalThis.fetch;
  try {
    const res = await fetchFn(parsed.toString(), {
      method: 'GET',
      headers: {
        'user-agent': 'kitsune-agent/0.1',
        accept: 'text/plain, text/markdown, text/html, application/json;q=0.9, */*;q=0.5',
      },
      redirect: 'follow',
      signal: controller.signal,
    });

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.body) {
      const text = (await res.text()).slice(0, maxBytes);
      return okText(
        `HTTP ${res.status} ${res.statusText} (${contentType || 'unknown'})\n\n${contentType.includes('text/html') ? stripHtmlToText(text) : text}`,
      );
    }

    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let truncated = false;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (total + value.byteLength > maxBytes) {
        chunks.push(value.subarray(0, maxBytes - total));
        total = maxBytes;
        truncated = true;
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }

    const rawBody = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
    const bodyText = contentType.includes('text/html') ? stripHtmlToText(rawBody) : rawBody;
    return {
      content: [
        {
          type: 'text',
          text: `HTTP ${res.status} ${res.statusText} | URL: ${res.url || rawUrl} | Content-Type: ${contentType || 'unknown'}\n\n${bodyText}${truncated ? `\n\n[... response capped at ${maxBytes} bytes]` : ''}`,
        },
      ],
      isError: !res.ok,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return errText(`web_fetch failed for ${rawUrl}: ${msg}`);
  } finally {
    clearTimeout(timer);
    ctx.signal?.removeEventListener('abort', onParentAbort);
  }
}

export const BUILTIN_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'read_file',
    description:
      'Read a file with line numbers (supports start_line/end_line ranges, binary detection, and loading image files).',
    category: 'read',
    source: 'builtin',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative or absolute path to the file.' },
        start_line: { type: 'integer', description: '1-based start line (inclusive).' },
        end_line: { type: 'integer', description: '1-based end line (inclusive).' },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a text file (parent directories are created automatically).',
    category: 'write',
    source: 'builtin',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Target file path.' },
        content: { type: 'string', description: 'Full UTF-8 text content to write.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description:
      'Replace exact target snippet(s) in an existing file. Single edit: pass target + replacement (provide enough surrounding context so target matches uniquely, or set replace_all=true). Multiple edits: pass edits=[{target, replacement, replace_all?}, ...]; blocks are applied in order to the in-memory text and the file is written only if every block succeeds (atomic). Do not pass target/replacement together with edits.',
    category: 'write',
    source: 'builtin',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path to edit.' },
        target: { type: 'string', description: 'Exact existing text to replace (single-edit form; omit when using edits).' },
        replacement: { type: 'string', description: 'Replacement text (single-edit form; omit when using edits).' },
        replace_all: {
          type: 'boolean',
          description: 'Single-edit form: if true, replace all occurrences instead of requiring a unique match.',
        },
        edits: {
          type: 'array',
          description:
            'Multi-edit form: ordered list of edits applied atomically (nothing is written if any block fails).',
          items: {
            type: 'object',
            properties: {
              target: { type: 'string', description: 'Exact existing text to replace.' },
              replacement: { type: 'string', description: 'Replacement text.' },
              replace_all: {
                type: 'boolean',
                description: 'If true, replace all occurrences instead of requiring a unique match.',
              },
            },
            required: ['target', 'replacement'],
          },
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'list_dir',
    description: 'List files and subdirectories in a directory.',
    category: 'read',
    source: 'builtin',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path (defaults to current cwd).' },
        max_depth: { type: 'integer', description: 'Recursion depth (1-5, default 1).' },
        max_entries: { type: 'integer', description: 'Max entries to return (default 200).' },
      },
    },
  },
  {
    name: 'glob',
    description: 'Find files matching a glob pattern (supports *, **, ?, {a,b}).',
    category: 'read',
    source: 'builtin',
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Glob pattern, e.g. "src/**/*.ts".' },
        path: { type: 'string', description: 'Root directory to search (defaults to cwd).' },
        max_results: { type: 'integer', description: 'Max matches to return (default 200).' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'search',
    description: 'Search file contents by regex/text using ripgrep (with pure-Node fallback).',
    category: 'read',
    source: 'builtin',
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regex or literal pattern to search for.' },
        path: { type: 'string', description: 'File or directory to search (defaults to cwd).' },
        glob: { type: 'string', description: 'Optional file filter glob, e.g. "*.ts".' },
        case_sensitive: { type: 'boolean', description: 'Case-sensitive search (default false).' },
        max_results: { type: 'integer', description: 'Max matching lines (default 100).' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'shell',
    description:
      'Execute a shell command (PowerShell on Windows, /bin/sh on POSIX) with timeout, output cap, and working directory tracking.',
    category: 'shell',
    source: 'builtin',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to run.' },
        cwd: { type: 'string', description: 'Optional working directory override for this command.' },
        timeout_ms: { type: 'integer', description: 'Timeout in ms (default 60000, max 300000).' },
      },
      required: ['command'],
    },
  },
  {
    name: 'web_fetch',
    description: 'Fetch an HTTP/HTTPS URL and return clean text/JSON content (size-capped).',
    category: 'network',
    source: 'builtin',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'HTTP or HTTPS URL to fetch.' },
        max_bytes: { type: 'integer', description: 'Maximum bytes to read (default 65536).' },
        timeout_ms: { type: 'integer', description: 'Request timeout in ms (default 20000).' },
      },
      required: ['url'],
    },
  },
];

export async function executeBuiltinTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolRuntimeContext,
): Promise<ToolResult> {
  switch (name) {
    case 'read_file':
      return execReadFile(args, ctx);
    case 'write_file':
      return execWriteFile(args, ctx);
    case 'edit_file':
      return execEditFile(args, ctx);
    case 'list_dir':
      return execListDir(args, ctx);
    case 'glob':
      return execGlob(args, ctx);
    case 'search':
      return execSearch(args, ctx);
    case 'shell':
      return execShell(args, ctx);
    case 'web_fetch':
      return execWebFetch(args, ctx);
    default:
      return errText(`Unknown built-in tool: ${name}`);
  }
}
