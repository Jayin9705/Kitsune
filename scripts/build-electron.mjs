// Bundles the Electron main process and the preload bridge concurrently.
//   electron/main.ts    -> dist-electron/main.cjs     (CJS, electron external)
//   electron/preload.ts -> dist-electron/preload.cjs  (CJS, sandbox-safe: only `electron` is imported)
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const thisFile = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(thisFile), '..');
const outdir = path.join(root, 'dist-electron');

const common = {
  bundle: true,
  sourcemap: true,
  logLevel: 'info',
  legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"' },
  external: ['electron'],
};

export async function buildElectron() {
  fs.mkdirSync(outdir, { recursive: true });
  await Promise.all([
    build({
      ...common,
      entryPoints: [path.join(root, 'electron', 'main.ts')],
      outfile: path.join(outdir, 'main.cjs'),
      platform: 'node',
      format: 'cjs',
      target: 'node22',
    }),
    build({
      ...common,
      entryPoints: [path.join(root, 'electron', 'preload.ts')],
      outfile: path.join(outdir, 'preload.cjs'),
      platform: 'browser',
      format: 'cjs',
      target: 'chrome130',
    }),
  ]);

  for (const f of ['main.cjs', 'preload.cjs']) {
    const p = path.join(outdir, f);
    console.log(`[build-electron] ${f} ${(fs.statSync(p).size / 1024).toFixed(1)} KB`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(thisFile)) {
  await buildElectron();
}
