// Stages the backend bundle into dist-server/ so a build is self-contained:
//   vendor/server-main.cjs -> dist-server/server-main.cjs
//   vendor/server-shim.cjs -> dist-server/server-shim.cjs
// electron/backend.ts prefers dist-server/ and falls back to vendor/.
// Uses mtimeMs + size skip + utimesSync for fast incremental builds.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const thisFile = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(thisFile), '..');
const vendor = path.join(root, 'vendor');
const out = path.join(root, 'dist-server');

const PAIRS = [
  ['server-main.cjs', true],
  ['server-shim.cjs', false],
];

function safeStat(p) {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

export function buildServer() {
  fs.mkdirSync(out, { recursive: true });
  let total = 0;
  let copied = 0;
  for (const [name, required] of PAIRS) {
    const from = path.join(vendor, name);
    const srcStat = safeStat(from);
    if (!srcStat) {
      if (required) {
        console.error(`[build-server] missing ${from} — run "npm run fetch:vendor" first`);
        process.exit(1);
      }
      continue;
    }
    const to = path.join(out, name);
    const dstStat = safeStat(to);
    const upToDate =
      dstStat !== null &&
      dstStat.size === srcStat.size &&
      Math.abs(dstStat.mtimeMs - srcStat.mtimeMs) < 1;
    if (!upToDate) {
      fs.copyFileSync(from, to);
      fs.utimesSync(to, srcStat.atime, srcStat.mtime);
      copied += 1;
    }
    total += srcStat.size;
    console.log(
      `[build-server] ${name} ${(srcStat.size / 1024 / 1024).toFixed(1)} MB${upToDate ? ' (up-to-date)' : ''}`,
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
