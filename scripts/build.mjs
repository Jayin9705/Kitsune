// Fast single-process parallel build runner:
// runs Vite renderer build, Electron main/preload bundle, and dist-server staging concurrently.
import { build as viteBuild } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { buildElectron } from './build-electron.mjs';
import { buildServer } from './build-server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const t0 = performance.now();

await Promise.all([
  viteBuild({ root, configFile: path.join(root, 'vite.config.ts') }),
  buildElectron(),
  Promise.resolve().then(() => buildServer()),
]);

const elapsedMs = (performance.now() - t0).toFixed(0);
console.log(`[build] all targets ready in ${elapsedMs}ms`);
