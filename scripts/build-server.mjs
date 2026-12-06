// Stages the backend bundle and local native runtime helpers into dist-server/
// so dev builds are self-contained and match packaged runtime behavior:
//   vendor/server-main.cjs             -> dist-server/server-main.cjs
//   vendor/server-shim.cjs             -> dist-server/server-shim.cjs
//   vendor/native/**                   -> dist-server/native/** (node-pty, rg.exe, launcher)
//   vendor/gui/**                      -> dist-server/gui/** (optional Computer Use CLI/ext)
//   vendor/computer-use-uia-helper.exe -> dist-server/computer-use-uia-helper.exe (optional)
// electron/backend.ts prefers dist-server/ and falls back to vendor/.
// Uses mtimeMs + size skip + utimesSync for fast incremental builds.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const thisFile = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(thisFile), '..');
const vendor = path.join(root, 'vendor');
const out = path.join(root, 'dist-server');

const FILE_PAIRS = [
  ['server-main.cjs', true],
  ['server-shim.cjs', false],
  ['computer-use-uia-helper.exe', false],
];

const DIR_TREES = [
  ['native', true],
  ['gui', false],
];

function safeStat(p) {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

function syncFile(from, to) {
  const srcStat = safeStat(from);
  if (!srcStat || !srcStat.isFile()) return { size: 0, copied: false, exists: false };
  const dstStat = safeStat(to);
  const upToDate =
    dstStat !== null &&
    dstStat.isFile() &&
    dstStat.size === srcStat.size &&
    Math.abs(dstStat.mtimeMs - srcStat.mtimeMs) < 1;
  if (!upToDate) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    fs.utimesSync(to, srcStat.atime, srcStat.mtime);
  }
  return { size: srcStat.size, copied: !upToDate, exists: true };
}

function syncDir(srcDir, dstDir) {
  const expectedFiles = new Set();
  const expectedDirs = new Set();
  let files = 0;
  let copied = 0;
  let bytes = 0;

  const walkSrc = (currSrc, currDst) => {
    fs.mkdirSync(currDst, { recursive: true });
    expectedDirs.add(path.resolve(currDst));
    for (const entry of fs.readdirSync(currSrc, { withFileTypes: true })) {
      const nextSrc = path.join(currSrc, entry.name);
      const nextDst = path.join(currDst, entry.name);
      if (entry.isDirectory()) {
        walkSrc(nextSrc, nextDst);
      } else if (entry.isFile()) {
        expectedFiles.add(path.resolve(nextDst));
        const res = syncFile(nextSrc, nextDst);
        files += 1;
        bytes += res.size;
        if (res.copied) copied += 1;
      }
    }
  };
  walkSrc(srcDir, dstDir);

  // Prune stale files/dirs that no longer exist in vendor/<tree>.
  const pruneDst = (currDst) => {
    if (!fs.existsSync(currDst)) return;
    for (const entry of fs.readdirSync(currDst, { withFileTypes: true })) {
      const target = path.join(currDst, entry.name);
      const resolved = path.resolve(target);
      if (entry.isDirectory()) {
        if (!expectedDirs.has(resolved)) {
          fs.rmSync(target, { recursive: true, force: true });
        } else {
          pruneDst(target);
        }
      } else if (!expectedFiles.has(resolved)) {
        fs.rmSync(target, { force: true });
      }
    }
  };
  pruneDst(dstDir);

  return { files, copied, bytes };
}

export function buildServer() {
  fs.mkdirSync(out, { recursive: true });
  let total = 0;
  let copied = 0;

  for (const [name, required] of FILE_PAIRS) {
    const from = path.join(vendor, name);
    const to = path.join(out, name);
    const res = syncFile(from, to);
    if (!res.exists) {
      if (required) {
        console.error(`[build-server] missing ${from} — run "npm run fetch:vendor" first`);
        process.exit(1);
      }
      fs.rmSync(to, { force: true });
      continue;
    }
    total += res.size;
    if (res.copied) copied += 1;
    console.log(
      `[build-server] ${name} ${(res.size / 1024 / 1024).toFixed(1)} MB${res.copied ? '' : ' (up-to-date)'}`,
    );
  }

  for (const [name, warnIfMissing] of DIR_TREES) {
    const from = path.join(vendor, name);
    const to = path.join(out, name);
    const srcStat = safeStat(from);
    if (!srcStat || !srcStat.isDirectory()) {
      fs.rmSync(to, { recursive: true, force: true });
      if (warnIfMissing) {
        console.warn(
          `[build-server] WARN: missing ${from} — run "npm run fetch:vendor" for PTY & ripgrep support`,
        );
      }
      continue;
    }
    const stats = syncDir(from, to);
    total += stats.bytes;
    copied += stats.copied;
    console.log(
      `[build-server] ${name}/ ${stats.files} files, ${(stats.bytes / 1024 / 1024).toFixed(1)} MB` +
        `${stats.copied === 0 ? ' (up-to-date)' : ` (copied=${stats.copied})`}`,
    );
  }

  console.log(
    `[build-server] dist-server ready (${(total / 1024 / 1024).toFixed(1)} MB, copied=${copied})`,
  );
  return { total, copied };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(thisFile)) {
  buildServer();
}
