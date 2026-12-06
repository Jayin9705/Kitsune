import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import {
  configFile,
  defaultPort,
  ensurePortableKey,
  ensureSettingJson,
  ensureStateDirs,
  homeDir,
  logsDir,
  portsDir,
  projectRoot,
  runDir,
  vendorDir,
} from './paths';
import type { ServerInfo } from '../shared/types';

export interface BackendOpcodes {
  /** Extra env for the backend child. */
  extraEnv?: Record<string, string>;
  /** Called for every stdout/stderr line. */
  onLog?: (line: string, stream: 'out' | 'err') => void;
}

/**
 * Supervises the local backend worker (`dist-server/server-shim.cjs` or `vendor/server-main.cjs`):
 *
 *   ELECTRON_RUN_AS_NODE=1 <electron.exe> <entry> serve --port N --no-open
 *
 * Waits for `/api/health` on `127.0.0.1` and reads the local session token from
 * `<home>/run/local-<port>.token`.
 */
export class Backend extends EventEmitter {
  private child: ChildProcess | null = null;
  private info: ServerInfo = {
    phase: 'stopped',
    port: null,
    url: null,
    wsUrl: null,
    token: null,
    pid: null,
    version: null,
    startedAt: null,
  };
  private stopping = false;
  private readonly logTail: string[] = [];

  constructor(private readonly opts: BackendOpcodes = {}) {
    super();
  }

  status(): ServerInfo {
    return { ...this.info };
  }

  tail(n = 200): string[] {
    return this.logTail.slice(-n);
  }

  private update(patch: Partial<ServerInfo>): void {
    this.info = { ...this.info, ...patch };
    this.emit('status', this.status());
  }

  private log(line: string, stream: 'out' | 'err' = 'out'): void {
    this.logTail.push(line);
    if (this.logTail.length > 2000) this.logTail.splice(0, 500);
    this.opts.onLog?.(line, stream);
  }

  backendEntry(): string {
    const staged = path.join(projectRoot, 'dist-server', 'server-shim.cjs');
    if (fs.existsSync(staged)) return staged;
    const shim = path.join(vendorDir, 'server-shim.cjs');
    if (fs.existsSync(shim)) return shim;
    return path.join(vendorDir, 'server-main.cjs');
  }

  async start(portIn?: number): Promise<ServerInfo> {
    if (this.child) await this.stop();
    ensureStateDirs();
    ensureSettingJson();
    const key = ensurePortableKey();
    const port = await pickPort(portIn ?? defaultPort());
    const entry = this.backendEntry();
    if (!fs.existsSync(entry)) {
      this.update({ phase: 'error', error: `backend bundle not found: ${entry}` });
      return this.status();
    }

    this.stopping = false;
    this.update({
      phase: 'starting',
      port,
      url: `http://127.0.0.1:${port}`,
      wsUrl: `ws://127.0.0.1:${port}/ws`,
      token: null,
      version: null,
      startedAt: Date.now(),
      defaultPort: defaultPort(),
      error: undefined,
    });

    const localWebDist = path.join(projectRoot, 'resources', 'web');
    const webDist = process.env.JAY_WEB_DIST?.trim() || (fs.existsSync(localWebDist) ? localWebDist : '');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      JAY_HOME: homeDir(),
      JAY_CONFIG: configFile(),
      JAY_SECRET_KEY: key,
      JAY_APP_SECRET_KEY: key,
      JAY_WEB_DIST: webDist,
      JAY_LITE_PORTABLE: '1',
      JAY_ANALYTICS: '0',
      JAY_SPACE_API_PORT: '0',
      JAYCHANNEL_REMOTE: '0',
      JAY_INSTANCE_KEY: 'kitsune-rebuilt',
      NO_COLOR: '1',
      ...(this.opts.extraEnv ?? {}),
    };

    const args = [entry, 'serve', '--port', String(port), '--no-open'];
    const child = spawn(process.execPath, args, {
      cwd: projectRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    this.update({ pid: child.pid ?? null });

    const pipe = (stream: 'out' | 'err') => (buf: Buffer) => {
      for (const line of buf.toString('utf8').split(/\r?\n/)) if (line.trim()) this.log(line, stream);
    };
    child.stdout?.on('data', pipe('out'));
    child.stderr?.on('data', pipe('err'));
    child.on('exit', (code, signal) => {
      this.child = null;
      if (this.stopping) return;
      this.update({ phase: 'error', error: `backend exited (code=${code} signal=${signal})` });
    });

    const ok = await this.waitForHealth(port, 40_000);
    if (!ok) {
      this.update({ phase: 'error', error: this.info.error ?? 'backend did not answer /api/health' });
      return this.status();
    }

    let token = readToken(port);
    for (let i = 0; i < 10 && !token; i += 1) {
      await sleep(100);
      token = readToken(port);
    }
    const version = await readVersion(port, token);
    const wsUrl = token
      ? `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`
      : `ws://127.0.0.1:${port}/ws`;
    this.update({ phase: 'ready', port, url: `http://127.0.0.1:${port}`, wsUrl, token, version, defaultPort: defaultPort() });
    fs.writeFileSync(
      path.join(logsDir(), 'rebuilt-backend.log'),
      this.logTail.join('\n'),
      'utf8',
    );
    return this.status();
  }

  private async waitForHealth(port: number, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!this.child) return false;
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
          signal: AbortSignal.timeout(1500),
        });
        if (res.ok) return true;
      } catch {
        /* not up yet */
      }
      await sleep(400);
    }
    return false;
  }

  async restart(portOverride?: number): Promise<ServerInfo> {
    const port = portOverride ?? this.info.port ?? defaultPort();
    this.update({ phase: 'restarting' });
    await this.stop();
    return this.start(port);
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) {
      this.update({ phase: 'stopped' });
      return;
    }
    this.stopping = true;
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      child.once('exit', done);
      try {
        child.kill();
      } catch {
        done();
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* already gone */
        }
        done();
      }, 4000);
    });
    this.child = null;
    this.update({ phase: 'stopped', pid: null, token: null });
  }

  dirs() {
    return { home: homeDir(), run: runDir(), ports: portsDir(), logs: logsDir() };
  }
}

export function readToken(port: number): string | null {
  try {
    const file = path.join(runDir(), `local-${port}.token`);
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim() || null;
  } catch {
    /* ignore */
  }
  return null;
}

async function readVersion(port: number, token: string | null): Promise<string | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
      headers: token ? { 'x-jay-token': token } : {},
      signal: AbortSignal.timeout(2000),
    });
    const body = (await res.json()) as { version?: string };
    return body.version ?? null;
  } catch {
    return null;
  }
}

/** Pick the requested port if free, otherwise let the OS choose. */
export async function pickPort(preferred: number): Promise<number> {
  if (await isFree(preferred)) return preferred;
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : preferred;
      srv.close(() => resolve(port));
    });
  });
}

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
