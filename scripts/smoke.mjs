// Headless backend smoke test — no Electron involved.
//   npm run smoke
// Spawns vendor/server-main.cjs the same way electron/backend.ts does, waits for
// /api/health, reads the local token, calls /api/state, then shuts it down.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distShimEntry = path.join(root, 'dist-server', 'server-shim.cjs');
const distServerEntry = path.join(root, 'dist-server', 'server-main.cjs');
const vendorShimEntry = path.join(root, 'vendor', 'server-shim.cjs');
const vendorServerEntry = path.join(root, 'vendor', 'server-main.cjs');
const backendEntry =
  [distShimEntry, distServerEntry, vendorShimEntry, vendorServerEntry].find((p) => fs.existsSync(p)) ??
  vendorServerEntry;
const nativeDir = path.join(path.dirname(backendEntry), 'native');
const nodePath = fs.existsSync(nativeDir)
  ? [nativeDir, process.env.NODE_PATH].filter(Boolean).join(path.delimiter)
  : process.env.NODE_PATH;
const stateRoot = process.env.KITSUNE_STATE_ROOT?.trim();
const home = path.join(stateRoot ? path.resolve(stateRoot) : path.join(root, '.kitsune-data'), 'home');
const runDir = path.join(home, 'run');

if (!fs.existsSync(backendEntry)) {
  console.error(`[smoke] missing ${backendEntry} — run "npm run fetch:vendor" first`);
  process.exit(1);
}
for (const d of [home, runDir, path.join(home, 'internal-ports'), path.join(home, 'logs')]) {
  fs.mkdirSync(d, { recursive: true });
}
const cfg = path.join(home, 'setting.json');
if (!fs.existsSync(cfg)) fs.writeFileSync(cfg, JSON.stringify({ version: 1, record: { enabled: true } }), 'utf8');
const keyFile = path.join(home, 'portable.key');
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('hex') + '\n', 'utf8');
const key = fs.readFileSync(keyFile, 'utf8').trim();

const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const p = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(p)));
    });
  });
const port = Number(process.env.KITSUNE_PORT) || (await freePort());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(process.execPath, [backendEntry, 'serve', '--port', String(port), '--no-open'], {
  cwd: root,
  env: {
    ...process.env,
    JAY_HOME: home,
    JAY_CONFIG: cfg,
    JAY_SECRET_KEY: key,
    JAY_APP_SECRET_KEY: key,
    JAY_LITE_PORTABLE: '1',
    JAY_NO_AGENT_EGRESS: process.env.JAY_NO_AGENT_EGRESS ?? '1',
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE ?? '1',
    JAY_ANALYTICS: '0',
    JAY_SPACE_API_PORT: '0',
    JAYCHANNEL_REMOTE: '0',
    NO_COLOR: '1',
    ...(nodePath ? { NODE_PATH: nodePath } : {}),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
let banner = '';
child.stdout.on('data', (d) => {
  banner += d;
});
child.stderr.on('data', (d) => {
  if (process.env.SMOKE_VERBOSE) process.stderr.write(d);
});

const get = async (p, headers = {}) => {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { headers, signal: AbortSignal.timeout(3000) });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text.slice(0, 200);
  }
  return { status: res.status, body };
};

let health = null;
for (let i = 0; i < 80; i++) {
  await sleep(500);
  try {
    const r = await get('/api/health');
    if (r.status === 200) {
      health = r.body;
      break;
    }
  } catch {
    /* not ready */
  }
}

const tokenPath = path.join(runDir, `local-${port}.token`);
const token = fs.existsSync(tokenPath) ? fs.readFileSync(tokenPath, 'utf8').trim() : '';

let state = null;
if (health) {
  const r = await get('/api/state', token ? { 'x-jay-token': token } : {});
  state = { status: r.status, body: r.body };
}

const ok = Boolean(health) && state?.status === 200;
console.log(JSON.stringify({ ok, port, health, token: token ? `${token.slice(0, 10)}…` : null, state }, null, 2));
if (!ok) console.log('[smoke] backend banner tail:\n' + banner.split('\n').slice(-12).join('\n'));

const exited = new Promise((resolve) => child.once('exit', resolve));
child.kill();
await Promise.race([exited, sleep(5000)]);
fs.rmSync(tokenPath, { force: true });
fs.rmSync(path.join(home, 'internal-ports', `${child.pid}.json`), { force: true });
process.exit(ok ? 0 : 1);
