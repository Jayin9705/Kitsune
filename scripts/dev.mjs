// Dev loop: build the Electron side once, start Vite, then launch Electron at the dev server.
//   npm run dev
import { createServer } from 'vite';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';
import { buildElectron } from './build-electron.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// main/preload must exist before Electron boots; rebuild on every dev start.
await buildElectron();

const server = await createServer({ root, configFile: path.join(root, 'vite.config.ts') });
await server.listen();
const url = server.resolvedUrls?.local?.[0] ?? `http://127.0.0.1:${server.config.server.port}/`;
console.log(`[dev] vite ready at ${url}`);

const child = spawn(electronPath, ['.'], {
  cwd: root,
  env: { ...process.env, VITE_DEV_SERVER_URL: url, KITSUNE_DEV: '1' },
  stdio: 'inherit',
});

let shuttingDown = false;
const childExited = new Promise((resolve) => {
  child.once('exit', (code, signal) => resolve({ code, signal }));
  child.once('error', () => resolve({ code: 1, signal: null }));
});

const shutdown = async (code = 0, killChild = false) => {
  if (shuttingDown) return;
  shuttingDown = true;
  if (killChild && child.exitCode === null && child.signalCode === null) {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    await Promise.race([
      childExited,
      new Promise((resolve) => setTimeout(resolve, 4000)),
    ]);
  }
  try {
    await server.close();
  } catch {
    /* ignore */
  }
  process.exit(code);
};

childExited.then(({ code }) => void shutdown(code ?? 0, false));
process.on('SIGINT', () => {
  void shutdown(0, true);
});
process.on('SIGTERM', () => {
  void shutdown(0, true);
});
