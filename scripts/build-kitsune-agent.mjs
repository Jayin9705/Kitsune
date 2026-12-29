// Bundles the built-in minimalist `kitsune` agent into a single standalone CJS runtime:
//   kitsune-agent/cli.ts -> vendor/kitsune-agent/cli.cjs
// Runnable under both standard `node` (>= 20) and Electron (`ELECTRON_RUN_AS_NODE=1`).
// Uses byte-equality skip so unchanged rebuilds preserve mtime for incremental staging.
import { build as esbuild } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const thisFile = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(thisFile), '..');
export const KITSUNE_AGENT_ENTRY = path.join(root, 'kitsune-agent', 'cli.ts');
export const KITSUNE_AGENT_OUTFILE = path.join(root, 'vendor', 'kitsune-agent', 'cli.cjs');

export async function buildKitsuneAgent({
  outfile = KITSUNE_AGENT_OUTFILE,
  minify = false,
} = {}) {
  if (!fs.existsSync(KITSUNE_AGENT_ENTRY)) {
    throw new Error(`[build-kitsune-agent] missing entry: ${KITSUNE_AGENT_ENTRY}`);
  }

  const result = await esbuild({
    entryPoints: [KITSUNE_AGENT_ENTRY],
    outfile,
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    minify,
    legalComments: 'none',
    logLevel: 'silent',
    banner: {
      js: '#!/usr/bin/env node\n"use strict";',
    },
  });

  const outFile = result.outputFiles?.[0];
  if (!outFile) {
    throw new Error('[build-kitsune-agent] esbuild produced no output');
  }

  const nextBuf = Buffer.from(outFile.contents);
  const prevBuf = fs.existsSync(outfile) ? fs.readFileSync(outfile) : null;
  const changed = !prevBuf || !prevBuf.equals(nextBuf);

  if (changed) {
    fs.mkdirSync(path.dirname(outfile), { recursive: true });
    fs.writeFileSync(outfile, nextBuf);
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(outfile, 0o755);
      } catch {
        /* ignore chmod failure */
      }
    }
  }

  console.log(
    `[build-kitsune-agent] ${path.relative(root, outfile)} ${(nextBuf.length / 1024).toFixed(1)} KB${changed ? '' : ' (up-to-date)'}`,
  );
  return { built: true, changed, size: nextBuf.length, outfile };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(thisFile)) {
  await buildKitsuneAgent();
}
