// Stages the backend bundle and local native runtime helpers into dist-server/
// so dev builds are self-contained and match packaged runtime behavior:
//   server/worklog.ts                  -> vendor/worklog.cjs -> dist-server/worklog.cjs
//   vendor/server-main.cjs             -> dist-server/server-main.cjs
//   vendor/server-shim.cjs             -> dist-server/server-shim.cjs
//   vendor/native/**                   -> dist-server/native/** (node-pty, rg.exe, launcher)
//   vendor/gui/**                      -> dist-server/gui/** (optional Computer Use CLI/ext)
//   vendor/kitsune-agent/**            -> dist-server/kitsune-agent/** (built-in Kitsune agent)
//   vendor/computer-use-uia-helper.exe -> dist-server/computer-use-uia-helper.exe (optional)
// electron/backend.ts prefers dist-server/ and falls back to vendor/.
// Uses mtimeMs + size skip + utimesSync for fast incremental builds.
import { build as esbuild } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { refreshWorklogManifests } from './build-worklog-ui.mjs';

const thisFile = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(thisFile), '..');
const vendor = path.join(root, 'vendor');
const out = path.join(root, 'dist-server');
const worklogEntry = path.join(root, 'server', 'worklog.ts');

const FILE_PAIRS = [
  ['server-main.cjs', true],
  ['server-shim.cjs', false],
  ['worklog.cjs', false],
  ['computer-use-uia-helper.exe', false],
];

const DIR_TREES = [
  ['native', true],
  ['gui', false],
  ['kitsune-agent', false],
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

async function buildWorklogServerBundle() {
  if (!fs.existsSync(worklogEntry)) {
    return { built: false, changed: false, size: 0 };
  }
  const result = await esbuild({
    entryPoints: [worklogEntry],
    outfile: path.join(vendor, 'worklog.cjs'),
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    legalComments: 'none',
    logLevel: 'silent',
  });
  const outFile = result.outputFiles?.[0];
  if (!outFile) {
    throw new Error('[build-server] esbuild produced no output for server/worklog.ts');
  }
  const nextBuf = Buffer.from(outFile.contents);
  const vendorOut = path.join(vendor, 'worklog.cjs');
  const prevBuf = fs.existsSync(vendorOut) ? fs.readFileSync(vendorOut) : null;
  const changed = !prevBuf || !prevBuf.equals(nextBuf);
  if (changed) {
    fs.mkdirSync(vendor, { recursive: true });
    fs.writeFileSync(vendorOut, nextBuf);
  }
  return { built: true, changed, size: nextBuf.length };
}

export async function buildServer({ syncManifests = true } = {}) {
  fs.mkdirSync(out, { recursive: true });
  let total = 0;
  let copied = 0;

  const worklogRes = await buildWorklogServerBundle();
  if (worklogRes.built) {
    console.log(
      `[build-server] bundled worklog.cjs ${(worklogRes.size / 1024).toFixed(1)} KB${worklogRes.changed ? '' : ' (up-to-date)'}`,
    );
  }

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

  if (syncManifests && worklogRes.built) {
    const { manifestUpdated } = refreshWorklogManifests({
      upsertVendorFiles: ['worklog.cjs'],
    });
    if (manifestUpdated > 0) {
      console.log(`[build-server] refreshed vendor/manifest.json (${manifestUpdated} entries)`);
    }
  }

  console.log(
    `[build-server] dist-server ready (${(total / 1024 / 1024).toFixed(1)} MB, copied=${copied})`,
  );
  return { total, copied, worklogBuilt: worklogRes.built };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(thisFile)) {
  await buildServer();
}
