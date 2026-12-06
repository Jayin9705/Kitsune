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
const vendor = path.join(root, 'vendor');
const backendEntry = path.join(vendor, 'server-main.cjs');
const home = path.join(root, '.kitsune-data', 'home');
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
  new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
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
    JAY_ANALYTICS: '0',
    JAY_SPACE_API_PORT: '0',
    JAYCHANNEL_REMOTE: '0',
    NO_COLOR: '1',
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

const tokenFile = fs.existsSync(runDir)
  ? fs.readdirSync(runDir).find((f) => f.startsWith(`local-${port}.token`))
  : null;
const token = tokenFile ? fs.readFileSync(path.join(runDir, tokenFile), 'utf8').trim() : '';

let state = null;
if (health) {
  const r = await get('/api/state', token ? { 'x-jay-token': token } : {});
  state = { status: r.status, body: r.body };
}

const ok = Boolean(health) && state?.status === 200;
console.log(JSON.stringify({ ok, port, health, token: token ? `${token.slice(0, 10)}…` : null, state }, null, 2));
if (!ok) console.log('[smoke] backend banner tail:\n' + banner.split('\n').slice(-12).join('\n'));

child.kill();
await sleep(400);
process.exit(ok ? 0 : 1);
