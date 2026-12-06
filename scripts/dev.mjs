// Dev loop: build the Electron side once, start Vite, then launch Electron at the dev server.
//   npm run dev
import { createServer } from 'vite';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// main/preload must exist before Electron boots; rebuild on every dev start.
await import('./build-electron.mjs');

const server = await createServer({ root, configFile: path.join(root, 'vite.config.ts') });
await server.listen();
const url = server.resolvedUrls?.local?.[0] ?? `http://127.0.0.1:${server.config.server.port}/`;
console.log(`[dev] vite ready at ${url}`);

const child = spawn(electronPath, ['.'], {
  cwd: root,
  env: { ...process.env, VITE_DEV_SERVER_URL: url, KITSUNE_DEV: '1' },
  stdio: 'inherit',
});

const shutdown = async (code = 0) => {
  try {
    await server.close();
  } catch {
    /* ignore */
  }
  process.exit(code);
};
child.on('exit', (code) => void shutdown(code ?? 0));
process.on('SIGINT', () => {
  child.kill();
  void shutdown(0);
});
