import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DispatchDiffFile,
  DispatchDiffResponse,
  DispatchVerifyResult,
} from '../shared/dispatch-types';

const GIT_TIMEOUT_MS = 5_000;
const GIT_MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_PATCH_CHARS = 60_000;
const DEFAULT_VERIFY_TIMEOUT_MS = 120_000;
const MIN_VERIFY_TIMEOUT_MS = 1_000;
const MAX_VERIFY_TIMEOUT_MS = 600_000;
const MAX_VERIFY_OUTPUT_TAIL_CHARS = 2_500;
const MAX_VERIFY_CAPTURE_CHARS = 64_000;
const MAX_UNTRACKED_PREVIEW_BYTES = 128 * 1024;

export interface GitChangedFileSummary {
  path: string;
  added: number;
  removed: number;
  status: string;
}

export interface WorkerFileClaim {
  workerKey: string;
  targetAlias: string;
  files: string[];
}

export interface FileClaimConflict {
  file: string;
  workers: string[];
}

function normalizeRelPath(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/^"(.*)"$/, '$1');
  const slashed = trimmed.replace(/\\/g, '/').replace(/\/+/g, '/');
  return slashed.replace(/^\.\//, '');
}

function normalizeConflictKey(rawPath: string): string {
  const normalized = normalizeRelPath(rawPath);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function runGitSync(workdir: string, args: string[], timeoutMs = GIT_TIMEOUT_MS): string | null {
  if (!workdir || !fs.existsSync(workdir)) {
    return null;
  }
  try {
    return execFileSync('git', args, {
      cwd: workdir,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: GIT_MAX_BUFFER_BYTES,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch {
    return null;
  }
}

function mapPorcelainStatus(xy: string): string {
  if (xy === '??') return 'untracked';
  if (xy.includes('U') || xy === 'AA' || xy === 'DD') return 'unmerged';
  if (xy.includes('R')) return 'renamed';
  if (xy.includes('C')) return 'copied';
  if (xy.includes('D')) return 'deleted';
  if (xy.includes('A')) return 'added';
  if (xy.includes('M')) return 'modified';
  return 'modified';
}

function parsePorcelainLine(line: string): { status: string; filePath: string } | null {
  if (line.length < 4) return null;
  const xy = line.slice(0, 2);
  let rest = line.slice(3).trim();
  if (!rest) return null;
  const arrowIdx = rest.indexOf(' -> ');
  if (arrowIdx >= 0 && (xy.includes('R') || xy.includes('C'))) {
    rest = rest.slice(arrowIdx + 4).trim();
  }
  const filePath = normalizeRelPath(rest);
  if (!filePath) return null;
  return {
    status: mapPorcelainStatus(xy),
    filePath,
  };
}

function parseNumstatOutput(output: string | null): Map<string, { added: number; removed: number }> {
  const stats = new Map<string, { added: number; removed: number }>();
  if (!output) return stats;
  for (const rawLine of output.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    const parts = rawLine.split('\t');
    if (parts.length < 3) continue;
    const added = parts[0] === '-' ? 0 : Number.parseInt(parts[0], 10) || 0;
    const removed = parts[1] === '-' ? 0 : Number.parseInt(parts[1], 10) || 0;
    let filePath = parts.slice(2).join('\t').trim();
    const arrowIdx = filePath.indexOf(' => ');
    if (arrowIdx >= 0) {
      filePath = filePath.replace(/\{[^{}]* => ([^{}]*)\}/g, '$1');
      const simpleArrow = filePath.indexOf(' => ');
      if (simpleArrow >= 0) {
        filePath = filePath.slice(simpleArrow + 4);
      }
    }
    const normalized = normalizeRelPath(filePath);
    if (!normalized) continue;
    const existing = stats.get(normalized);
    if (existing) {
      existing.added += added;
      existing.removed += removed;
    } else {
      stats.set(normalized, { added, removed });
    }
  }
  return stats;
}

function countTextFileLines(workdir: string, relPath: string): number {
  try {
    const absPath = path.resolve(workdir, relPath);
    const stat = fs.statSync(absPath);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_UNTRACKED_PREVIEW_BYTES) {
      return 0;
    }
    const buf = fs.readFileSync(absPath);
    if (buf.includes(0)) return 0; // binary
    const text = buf.toString('utf8');
    if (!text) return 0;
    const lines = text.split(/\r?\n/);
    return lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
  } catch {
    return 0;
  }
}

/**
 * Collect git changed files (tracked + untracked) with line addition/deletion counts.
 * Safe fallback to `[]` if `workdir` is not a git repository or git fails/times out.
 */
export function collectGitChangedFiles(
  workdir: string,
  baselineFiles?: Set<string>,
): GitChangedFileSummary[] {
  const porcelain = runGitSync(workdir, ['status', '--porcelain', '-uall']);
  if (porcelain === null) {
    return [];
  }

  const normalizedBaseline =
    baselineFiles && baselineFiles.size > 0
      ? new Set(Array.from(baselineFiles, (p) => normalizeRelPath(p)))
      : null;

  // Prefer HEAD numstat so staged + unstaged are combined; fall back to plain numstat if no HEAD yet.
  const headNumstat = runGitSync(workdir, ['diff', 'HEAD', '--numstat']);
  const numstatMap =
    headNumstat !== null
      ? parseNumstatOutput(headNumstat)
      : (() => {
          const unstaged = parseNumstatOutput(runGitSync(workdir, ['diff', '--numstat']));
          const staged = parseNumstatOutput(runGitSync(workdir, ['diff', '--cached', '--numstat']));
          for (const [k, v] of staged.entries()) {
            const cur = unstaged.get(k);
            if (cur) {
              cur.added += v.added;
              cur.removed += v.removed;
            } else {
              unstaged.set(k, { ...v });
            }
          }
          return unstaged;
        })();

  const resultMap = new Map<string, GitChangedFileSummary>();

  for (const line of porcelain.split(/\r?\n/)) {
    const parsed = parsePorcelainLine(line);
    if (!parsed) continue;
    if (normalizedBaseline && normalizedBaseline.has(parsed.filePath)) {
      continue;
    }
    const counts = numstatMap.get(parsed.filePath);
    let added = counts?.added ?? 0;
    const removed = counts?.removed ?? 0;
    if (parsed.status === 'untracked' && added === 0) {
      added = countTextFileLines(workdir, parsed.filePath);
    }
    resultMap.set(parsed.filePath, {
      path: parsed.filePath,
      added,
      removed,
      status: parsed.status,
    });
  }

  return Array.from(resultMap.values()).sort((a, b) => a.path.localeCompare(b.path));
}

function splitUnifiedDiffByFile(diffText: string): Map<string, string> {
  const patches = new Map<string, string>();
  if (!diffText.trim()) return patches;

  const chunks = diffText.split(/^diff --git /m);
  for (const chunk of chunks) {
    if (!chunk.trim()) continue;
    const fullChunk = `diff --git ${chunk}`;
    const firstNewline = chunk.indexOf('\n');
    const headerLine = firstNewline >= 0 ? chunk.slice(0, firstNewline) : chunk;

    // Parse "a/<old> b/<new>" or check "+++ b/<new>"
    let filePath = '';
    const plusMatch = /^\+\+\+ b\/(.+)$/m.exec(fullChunk);
    if (plusMatch && plusMatch[1]) {
      filePath = normalizeRelPath(plusMatch[1]);
    } else {
      const bMatch = / b\/(.+)$/.exec(headerLine);
      if (bMatch && bMatch[1]) {
        filePath = normalizeRelPath(bMatch[1]);
      } else {
        const minusMatch = /^--- a\/(.+)$/m.exec(fullChunk);
        if (minusMatch && minusMatch[1]) {
          filePath = normalizeRelPath(minusMatch[1]);
        }
      }
    }

    if (filePath) {
      patches.set(filePath, fullChunk.trimEnd());
    }
  }
  return patches;
}

function buildUntrackedFilePatch(workdir: string, relPath: string): { patch: string; additions: number } {
  try {
    const absPath = path.resolve(workdir, relPath);
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) {
      return { patch: '', additions: 0 };
    }
    if (stat.size > MAX_UNTRACKED_PREVIEW_BYTES) {
      return {
        patch: `diff --git a/${relPath} b/${relPath}\nnew file\n--- /dev/null\n+++ b/${relPath}\n(file too large to preview: ${stat.size} bytes)`,
        additions: 0,
      };
    }
    const buf = fs.readFileSync(absPath);
    if (buf.includes(0)) {
      return {
        patch: `diff --git a/${relPath} b/${relPath}\nnew file\nBinary file ${relPath}`,
        additions: 0,
      };
    }
    const text = buf.toString('utf8');
    const rawLines = text.split(/\r?\n/);
    if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
      rawLines.pop();
    }
    const additions = rawLines.length;
    const header = [
      `diff --git a/${relPath} b/${relPath}`,
      'new file',
      '--- /dev/null',
      `+++ b/${relPath}`,
      `@@ -0,0 +1,${additions} @@`,
    ];
    const body = rawLines.map((line) => `+${line}`);
    return {
      patch: [...header, ...body].join('\n'),
      additions,
    };
  } catch {
    return { patch: '', additions: 0 };
  }
}

/**
 * Collect unified git diffs (including previews for untracked files) for a workspace,
 * optionally filtered to specific paths and safely capped at `maxPatchChars`.
 */
export function collectWorkerGitDiff(
  workdir: string,
  filterPaths?: string[],
  maxPatchChars: number = DEFAULT_MAX_PATCH_CHARS,
  workerSessionKey = '',
): DispatchDiffResponse {
  const budget = Math.max(1_000, Math.floor(maxPatchChars || DEFAULT_MAX_PATCH_CHARS));
  const changedFiles = collectGitChangedFiles(workdir);
  if (changedFiles.length === 0) {
    return {
      workerSessionKey,
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
      source: 'git',
      truncated: false,
    };
  }

  const filterSet =
    filterPaths && filterPaths.length > 0
      ? new Set(filterPaths.map((p) => normalizeRelPath(p)).filter(Boolean))
      : null;

  const targetFiles = filterSet
    ? changedFiles.filter((f) => filterSet.has(f.path))
    : changedFiles;

  if (targetFiles.length === 0) {
    return {
      workerSessionKey,
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
      source: 'git',
      truncated: false,
    };
  }

  const trackedPaths = targetFiles.filter((f) => f.status !== 'untracked').map((f) => f.path);
  let patchMap = new Map<string, string>();

  if (trackedPaths.length > 0) {
    const pathArgs = trackedPaths.length <= 100 ? ['--', ...trackedPaths] : [];
    const headDiff = runGitSync(workdir, ['diff', 'HEAD', '--unified=3', '--no-color', ...pathArgs]);
    if (headDiff !== null) {
      patchMap = splitUnifiedDiffByFile(headDiff);
    } else {
      const unstagedDiff = runGitSync(workdir, ['diff', '--unified=3', '--no-color', ...pathArgs]) ?? '';
      const stagedDiff = runGitSync(workdir, ['diff', '--cached', '--unified=3', '--no-color', ...pathArgs]) ?? '';
      patchMap = splitUnifiedDiffByFile(`${stagedDiff}\n${unstagedDiff}`);
    }
  }

  const files: DispatchDiffFile[] = [];
  let totalAdditions = 0;
  let totalDeletions = 0;
  let usedChars = 0;
  let truncated = false;

  for (const item of targetFiles) {
    let additions = item.added;
    const deletions = item.removed;
    let rawPatch = '';

    if (item.status === 'untracked') {
      const preview = buildUntrackedFilePatch(workdir, item.path);
      rawPatch = preview.patch;
      if (additions === 0 && preview.additions > 0) {
        additions = preview.additions;
      }
    } else {
      rawPatch = patchMap.get(item.path) ?? '';
    }

    let finalPatch = rawPatch;
    const remaining = budget - usedChars;
    if (remaining <= 0) {
      finalPatch = '';
      if (rawPatch.length > 0) {
        truncated = true;
      }
    } else if (rawPatch.length > remaining) {
      const suffix = '\n... (diff truncated)';
      const sliceLen = Math.max(0, remaining - suffix.length);
      finalPatch = `${rawPatch.slice(0, sliceLen)}${suffix}`;
      truncated = true;
    }

    usedChars += finalPatch.length;
    totalAdditions += additions;
    totalDeletions += deletions;

    files.push({
      path: item.path,
      status: item.status,
      additions,
      deletions,
      patch: finalPatch,
    });
  }

  return {
    workerSessionKey,
    files,
    totalAdditions,
    totalDeletions,
    source: 'git',
    truncated,
  };
}

/**
 * Execute a shell verification command in `workdir` with a bounded timeout and
 * return a structured `DispatchVerifyResult` with the tail of combined stdout/stderr.
 */
export function runVerificationGate(
  workdir: string,
  command: string,
  timeoutMs: number = DEFAULT_VERIFY_TIMEOUT_MS,
): Promise<DispatchVerifyResult> {
  const trimmedCommand = (command ?? '').trim();
  if (!trimmedCommand) {
    return Promise.resolve({
      status: 'skipped',
      command: '',
      durationMs: 0,
    });
  }

  const clampedTimeout = Math.max(
    MIN_VERIFY_TIMEOUT_MS,
    Math.min(MAX_VERIFY_TIMEOUT_MS, Math.floor(timeoutMs || DEFAULT_VERIFY_TIMEOUT_MS)),
  );
  const startedAt = Date.now();

  if (!workdir || !fs.existsSync(workdir)) {
    return Promise.resolve({
      status: 'failed',
      command: trimmedCommand,
      exitCode: 1,
      durationMs: Date.now() - startedAt,
      outputTail: `Verification working directory does not exist: ${workdir}`,
    });
  }

  return new Promise<DispatchVerifyResult>((resolve) => {
    const isWin = process.platform === 'win32';
    const shellBin = isWin ? 'cmd.exe' : '/bin/sh';
    const shellArgs = isWin ? ['/d', '/s', '/c', `"${trimmedCommand}"`] : ['-c', trimmedCommand];

    let output = '';
    const rawChunks: Buffer[] = [];
    let rawBytes = 0;
    let settled = false;
    let timedOut = false;

    const decodeVerifyBuffer = (buf: Buffer): string => {
      const utf8 = buf.toString('utf8');
      if (!isWin || !utf8.includes('\uFFFD')) return utf8;
      try {
        return new TextDecoder('gbk').decode(buf);
      } catch {
        return utf8;
      }
    };

    const appendOutput = (chunk: Buffer | string) => {
      if (typeof chunk === 'string') {
        if (!chunk) return;
        output += chunk;
        if (output.length > MAX_VERIFY_CAPTURE_CHARS) {
          output = output.slice(output.length - MAX_VERIFY_CAPTURE_CHARS);
        }
        return;
      }
      if (!chunk || chunk.length === 0) return;
      rawChunks.push(chunk);
      rawBytes += chunk.length;
      while (rawBytes > MAX_VERIFY_CAPTURE_CHARS * 4 && rawChunks.length > 1) {
        const dropped = rawChunks.shift()!;
        rawBytes -= dropped.length;
      }
    };

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const merged =
        rawChunks.length > 0 ? decodeVerifyBuffer(Buffer.concat(rawChunks)) + output : output;
      const tail =
        merged.length > MAX_VERIFY_OUTPUT_TAIL_CHARS
          ? merged.slice(merged.length - MAX_VERIFY_OUTPUT_TAIL_CHARS)
          : merged;
      resolve({
        status: !timedOut && exitCode === 0 ? 'passed' : 'failed',
        command: trimmedCommand,
        exitCode,
        durationMs: Date.now() - startedAt,
        outputTail: tail.trimEnd(),
      });
    };

    let child;
    try {
      child = spawn(shellBin, shellArgs, {
        cwd: workdir,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        ...(isWin ? { windowsVerbatimArguments: true } : {}),
      });
    } catch (err) {
      appendOutput(err instanceof Error ? err.message : String(err));
      finish(1);
      return;
    }

    child.stdout?.on('data', appendOutput);
    child.stderr?.on('data', appendOutput);

    const timer = setTimeout(() => {
      timedOut = true;
      appendOutput(`\n[verification gate timed out after ${clampedTimeout}ms]`);
      try {
        if (isWin && child.pid) {
          execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
            timeout: 3_000,
          });
        } else {
          child.kill('SIGKILL');
        }
      } catch {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }
      finish(124);
    }, clampedTimeout);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    child.on('error', (err) => {
      appendOutput(`\n${err.message}`);
      finish(1);
    });

    child.on('close', (code) => {
      finish(typeof code === 'number' ? code : 1);
    });
  });
}

/**
 * Normalize claimed file paths across workers and report any file claimed by
 * two or more distinct workers.
 */
export function detectFileClaimConflicts(claims: WorkerFileClaim[]): FileClaimConflict[] {
  const byFile = new Map<string, { displayPath: string; workersByKey: Map<string, string> }>();

  for (const claim of claims) {
    if (!claim || !Array.isArray(claim.files)) continue;
    const workerKey = (claim.workerKey ?? '').trim();
    const label = (claim.targetAlias ?? '').trim() || workerKey;
    if (!workerKey && !label) continue;
    const dedupKey = workerKey || label;

    for (const rawFile of claim.files) {
      if (typeof rawFile !== 'string') continue;
      const displayPath = normalizeRelPath(rawFile);
      if (!displayPath) continue;
      const key = normalizeConflictKey(displayPath);
      let entry = byFile.get(key);
      if (!entry) {
        entry = { displayPath, workersByKey: new Map<string, string>() };
        byFile.set(key, entry);
      }
      if (!entry.workersByKey.has(dedupKey)) {
        entry.workersByKey.set(dedupKey, label);
      }
    }
  }

  const conflicts: FileClaimConflict[] = [];
  for (const entry of byFile.values()) {
    if (entry.workersByKey.size < 2) continue;
    // Disambiguate if two different workerKeys share the same alias
    const aliasCounts = new Map<string, number>();
    for (const alias of entry.workersByKey.values()) {
      aliasCounts.set(alias, (aliasCounts.get(alias) ?? 0) + 1);
    }
    const workers: string[] = [];
    for (const [workerKey, alias] of entry.workersByKey.entries()) {
      workers.push((aliasCounts.get(alias) ?? 0) > 1 ? `${alias} (${workerKey})` : alias);
    }
    conflicts.push({
      file: entry.displayPath,
      workers,
    });
  }

  return conflicts.sort((a, b) => a.file.localeCompare(b.file));
}
