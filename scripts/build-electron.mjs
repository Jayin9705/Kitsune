// Bundles the Electron main process and the preload bridge.
//   electron/main.ts    -> dist-electron/main.cjs     (CJS, electron external)
//   electron/preload.ts -> dist-electron/preload.cjs  (CJS, sandbox-safe: only `electron` is imported)
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outdir = path.join(root, 'dist-electron');
fs.mkdirSync(outdir, { recursive: true });

const common = {
  bundle: true,
  sourcemap: true,
  logLevel: 'info',
  legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"' },
  external: ['electron'],
};

await build({
  ...common,
  entryPoints: [path.join(root, 'electron', 'main.ts')],
  outfile: path.join(outdir, 'main.cjs'),
  platform: 'node',
  format: 'cjs',
  target: 'node22',
});

await build({
  ...common,
  entryPoints: [path.join(root, 'electron', 'preload.ts')],
  outfile: path.join(outdir, 'preload.cjs'),
  platform: 'browser',
  format: 'cjs',
  target: 'chrome130',
});

for (const f of ['main.cjs', 'preload.cjs']) {
  const p = path.join(outdir, f);
  console.log(`[build-electron] ${f} ${(fs.statSync(p).size / 1024).toFixed(1)} KB`);
}
