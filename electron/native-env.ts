import fs from 'node:fs';
import path from 'node:path';

export interface NativeRuntimeEnvOptions {
  /** Path to the backend entry file (`server-shim.cjs` or `server-main.cjs`). */
  entry: string;
  /** Additional base directories to search after `path.dirname(entry)` (e.g., `vendorDir`, `resourcesRoot`). */
  searchRoots: string[];
  /** Writable runtime directory where a small launcher wrapper (e.g. `gui-launcher.cmd`) may be written. */
  runDir: string;
  /** Electron executable path (`process.execPath`). */
  execPath: string;
  /** Base environment (used to preserve existing `NODE_PATH` / explicit overrides). */
  baseEnv?: NodeJS.ProcessEnv;
  /** Target platform override for testing (defaults to `process.platform`). */
  platform?: NodeJS.Platform;
}

function isExistingDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isExistingFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function uniqueCandidateRoots(entry: string, searchRoots: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of [path.dirname(entry), ...searchRoots]) {
    if (!candidate) continue;
    const resolved = path.resolve(candidate);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(resolved);
  }
  return out;
}

/**
 * Prepends `nativeDir` onto an existing `NODE_PATH` value without duplicates.
 */
export function mergeNodePath(
  nativeDir: string | null,
  existing: string | undefined,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const delimiter = platform === 'win32' ? ';' : ':';
  const parts = String(existing ?? '')
    .split(delimiter)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!nativeDir) return parts.length ? parts.join(delimiter) : undefined;
  const norm = (p: string) => (platform === 'win32' ? p.toLowerCase() : p);
  const targetKey = norm(nativeDir);
  const filtered = parts.filter((p) => norm(p) !== targetKey);
  return [nativeDir, ...filtered].join(delimiter);
}

/**
 * Locates the `native/` directory containing `node-pty` and `rg(.exe)`.
 * Prefers a directory that actually contains `node-pty`, falling back to any existing `native/` dir.
 */
export function resolveNativeDir(entry: string, searchRoots: string[]): string | null {
  const roots = uniqueCandidateRoots(entry, searchRoots);
  let fallback: string | null = null;
  for (const base of roots) {
    const nativeDir = path.join(base, 'native');
    if (!isExistingDir(nativeDir)) continue;
    if (isExistingFile(path.join(nativeDir, 'node-pty', 'package.json'))) {
      return nativeDir;
    }
    if (!fallback) fallback = nativeDir;
  }
  return fallback;
}

function findHelperFile(roots: string[], relParts: string[]): string | null {
  for (const base of roots) {
    const candidate = path.join(base, ...relParts);
    if (isExistingFile(candidate)) return candidate;
  }
  return null;
}

function escapePosixArg(arg: string): string {
  return `"${arg.replace(/(["\\$`])/g, '\\$1')}"`;
}

function escapeWinCmdPath(p: string): string {
  return p.replace(/%/g, '%%');
}

function writeNodeScriptLauncher(
  runDir: string,
  baseName: string,
  execPath: string,
  cliEntry: string,
  platform: NodeJS.Platform,
): string | null {
  try {
    fs.mkdirSync(runDir, { recursive: true });
    const file = path.join(runDir, platform === 'win32' ? `${baseName}.cmd` : `${baseName}.sh`);
    const content =
      platform === 'win32'
        ? `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${escapeWinCmdPath(execPath)}" "${escapeWinCmdPath(cliEntry)}" %*\r\n`
        : `#!/bin/sh\nexec env ELECTRON_RUN_AS_NODE=1 ${escapePosixArg(execPath)} ${escapePosixArg(cliEntry)} "$@"\n`;
    const prev = isExistingFile(file) ? fs.readFileSync(file, 'utf8') : null;
    if (prev !== content) {
      fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o700 });
      if (platform !== 'win32') {
        try {
          fs.chmodSync(file, 0o700);
        } catch {
          /* ignore chmod failure */
        }
      }
    }
    return file;
  } catch {
    return null;
  }
}

function appendBundledAgent(
  current: string | undefined,
  agentId: string,
): string {
  const list = String(current ?? '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!list.includes(agentId)) list.push(agentId);
  return list.join(',');
}

/**
 * Builds the environment overrides needed by `server-main.cjs` to resolve native addons
 * (`node-pty` via `NODE_PATH`) and local runtime helpers (`rg.exe`, `kitsune-launcher.exe`,
 * Computer Use `gui` CLI launcher, and Windows UIA helper) identically in dev and packaged builds.
 */
export function buildNativeRuntimeEnv(opts: NativeRuntimeEnvOptions): Record<string, string> {
  const platform = opts.platform ?? process.platform;
  const baseEnv = opts.baseEnv ?? process.env;
  const roots = uniqueCandidateRoots(opts.entry, opts.searchRoots);
  const out: Record<string, string> = {};

  const nativeDir = resolveNativeDir(opts.entry, opts.searchRoots);
  const mergedNodePath = mergeNodePath(nativeDir, baseEnv.NODE_PATH, platform);
  if (mergedNodePath) {
    out.NODE_PATH = mergedNodePath;
  }

  if (nativeDir) {
    if (!baseEnv.JAY_RG_BIN?.trim()) {
      const rgName = platform === 'win32' ? 'rg.exe' : 'rg';
      const rgBin = path.join(nativeDir, rgName);
      if (isExistingFile(rgBin)) out.JAY_RG_BIN = rgBin;
    }
    if (platform === 'win32' && !baseEnv.JAY_WIN_LAUNCHER_BIN?.trim()) {
      const launcherBin = path.join(nativeDir, 'kitsune-launcher.exe');
      if (isExistingFile(launcherBin)) out.JAY_WIN_LAUNCHER_BIN = launcherBin;
    }
  }

  if (platform === 'win32' && !baseEnv.COMPUTER_USE_WINDOWS_UIA_BIN?.trim()) {
    const uiaBin = findHelperFile(roots, ['computer-use-uia-helper.exe']);
    if (uiaBin) out.COMPUTER_USE_WINDOWS_UIA_BIN = uiaBin;
  }

  let bundledAgents = baseEnv.JAY_BUNDLED_AGENTS;

  if (!baseEnv.JAY_GUI_BIN?.trim()) {
    const guiCli = findHelperFile(roots, ['gui', 'dist', 'entries', 'cli.cjs']);
    if (guiCli) {
      const launcher = writeNodeScriptLauncher(opts.runDir, 'gui-launcher', opts.execPath, guiCli, platform);
      if (launcher) {
        out.JAY_GUI_BIN = launcher;
        bundledAgents = appendBundledAgent(bundledAgents, 'gui');
        out.JAY_BUNDLED_AGENTS = bundledAgents;
      }
    }
  }

  if (!baseEnv.JAY_KITSUNE_BIN?.trim()) {
    const kitsuneCli = findHelperFile(roots, ['kitsune-agent', 'cli.cjs']);
    if (kitsuneCli) {
      const launcher = writeNodeScriptLauncher(opts.runDir, 'kitsune-launcher', opts.execPath, kitsuneCli, platform);
      if (launcher) {
        out.JAY_KITSUNE_BIN = launcher;
        bundledAgents = appendBundledAgent(bundledAgents, 'kitsune');
        out.JAY_BUNDLED_AGENTS = bundledAgents;
      }
    }
  }

  return out;
}
