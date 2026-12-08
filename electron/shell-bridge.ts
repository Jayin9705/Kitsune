import crypto from 'node:crypto';
import http from 'node:http';
import { canOpenExternal } from '../shared/network-guard';

export type PowerBlockerMode = 'prevent-display-sleep' | 'prevent-app-suspension';

export interface PowerSaveBlockerLike {
  start(type: PowerBlockerMode): number;
  stop(id: number): void;
  isStarted?(id: number): boolean;
}

export interface PowerRequestState {
  preventDisplaySleep: boolean;
  keepSystemAwake: boolean;
}

export interface ShellBridgePowerSnapshot extends PowerRequestState {
  activeMode: PowerBlockerMode | null;
  blockerId: number | null;
}

export interface ShellBridgeOptions {
  powerSaveBlocker: PowerSaveBlockerLike;
  isReady?: () => boolean;
  openExternal?: (url: string) => Promise<void> | void;
  getUpdateStatus?: () => unknown;
  log?: (msg: string) => void;
}

const MAX_BODY_BYTES = 64 * 1024;

function safeTokenEquals(provided: string | undefined, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        fail(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new Error('request body must be a JSON object'));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new Error('invalid JSON body'));
      }
    });

    req.on('error', (err) => fail(err));
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown, closeConnection = false): void {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body, 'utf8'),
    'cache-control': 'no-store',
    ...(closeConnection ? { connection: 'close' } : {}),
  });
  res.end(body);
}

/**
 * Local 127.0.0.1 control endpoint exposed to the supervised backend via
 * `JAY_SHELL_ENDPOINT` and `JAY_SHELL_TOKEN`.
 *
 * Primarily bridges the backend's native power-management settings
 * (`preventDisplaySleep` / `keepSystemAwake`) to Electron's `powerSaveBlocker`
 * so Kitsune can prevent display sleep and system suspension on Windows/macOS.
 */
export class ShellBridge {
  private readonly token = crypto.randomBytes(32).toString('hex');
  private server: http.Server | null = null;
  private endpoint: string | null = null;
  private startPromise: Promise<{ endpoint: string; token: string }> | null = null;
  private disposed = false;

  private desired: PowerRequestState = {
    preventDisplaySleep: false,
    keepSystemAwake: false,
  };
  private hasDesiredUpdate = false;
  private activeMode: PowerBlockerMode | null = null;
  private blockerId: number | null = null;

  constructor(private readonly opts: ShellBridgeOptions) {}

  getEnv(): Record<string, string> {
    if (!this.endpoint || this.disposed) return {};
    return {
      JAY_SHELL_ENDPOINT: this.endpoint,
      JAY_SHELL_TOKEN: this.token,
    };
  }

  getPowerState(): ShellBridgePowerSnapshot {
    return {
      preventDisplaySleep: this.desired.preventDisplaySleep,
      keepSystemAwake: this.desired.keepSystemAwake,
      activeMode: this.activeMode,
      blockerId: this.blockerId,
    };
  }

  start(): Promise<{ endpoint: string; token: string }> {
    if (this.disposed) {
      return Promise.reject(new Error('ShellBridge already disposed'));
    }
    if (this.endpoint) {
      return Promise.resolve({ endpoint: this.endpoint, token: this.token });
    }
    if (this.startPromise) return this.startPromise;

    this.startPromise = new Promise<{ endpoint: string; token: string }>((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handleRequest(req, res);
      });
      server.once('error', (err) => {
        this.startPromise = null;
        reject(err);
      });
      server.listen(0, '127.0.0.1', () => {
        if (this.disposed) {
          server.close();
          reject(new Error('ShellBridge disposed during startup'));
          return;
        }
        const addr = server.address();
        if (!addr || typeof addr === 'string') {
          server.close();
          this.startPromise = null;
          reject(new Error('failed to bind ShellBridge loopback address'));
          return;
        }
        server.unref();
        this.server = server;
        this.endpoint = `http://127.0.0.1:${addr.port}`;
        resolve({ endpoint: this.endpoint, token: this.token });
      });
    });

    return this.startPromise;
  }

  /**
   * Called once Electron's `app.whenReady()` resolves so any power state received
   * while Electron was still initializing is applied immediately.
   */
  markReady(): void {
    if (this.disposed || !this.hasDesiredUpdate) return;
    this.syncPowerBlocker();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.releaseBlocker();
    const srv = this.server;
    this.server = null;
    this.endpoint = null;
    this.startPromise = null;
    if (srv) {
      try {
        srv.close();
      } catch {
        /* ignore close failure on shutdown */
      }
    }
  }

  private desiredMode(): PowerBlockerMode | null {
    if (this.desired.preventDisplaySleep) return 'prevent-display-sleep';
    if (this.desired.keepSystemAwake) return 'prevent-app-suspension';
    return null;
  }

  private releaseBlocker(): void {
    const id = this.blockerId;
    this.blockerId = null;
    this.activeMode = null;
    if (id === null) return;
    try {
      const stillStarted =
        typeof this.opts.powerSaveBlocker.isStarted === 'function'
          ? this.opts.powerSaveBlocker.isStarted(id)
          : true;
      if (stillStarted) {
        this.opts.powerSaveBlocker.stop(id);
      }
    } catch (err) {
      this.opts.log?.(
        `[shell-bridge] failed to stop powerSaveBlocker(${id}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private syncPowerBlocker(): void {
    if (this.disposed) return;
    if (this.opts.isReady && !this.opts.isReady()) return;

    const nextMode = this.desiredMode();
    if (nextMode === this.activeMode) {
      if (nextMode === null) return;
      const stillActive =
        typeof this.opts.powerSaveBlocker.isStarted === 'function'
          ? this.opts.powerSaveBlocker.isStarted(this.blockerId ?? -1)
          : true;
      if (this.blockerId !== null && stillActive) {
        return;
      }
    }

    const prevId = this.blockerId;
    if (nextMode === null) {
      this.releaseBlocker();
      return;
    }

    try {
      // Start the new blocker BEFORE stopping the previous one so there is zero gap
      // when transitioning between prevent-display-sleep and prevent-app-suspension.
      const nextId = this.opts.powerSaveBlocker.start(nextMode);
      this.blockerId = nextId;
      this.activeMode = nextMode;
      if (prevId !== null && prevId !== nextId) {
        try {
          const stillStarted =
            typeof this.opts.powerSaveBlocker.isStarted === 'function'
              ? this.opts.powerSaveBlocker.isStarted(prevId)
              : true;
          if (stillStarted) {
            this.opts.powerSaveBlocker.stop(prevId);
          }
        } catch {
          /* best-effort cleanup of replaced blocker */
        }
      }
    } catch (err) {
      this.opts.log?.(
        `[shell-bridge] powerSaveBlocker.start(${nextMode}) failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        req.resume();
        sendJson(res, 403, { ok: false, error: 'loopback only' }, true);
        return;
      }

      const rawToken = req.headers['x-jay-shell-token'];
      const headerToken = Array.isArray(rawToken) ? rawToken[0] : rawToken;
      if (!safeTokenEquals(headerToken, this.token)) {
        req.resume();
        sendJson(res, 401, { ok: false, error: 'unauthorized' }, true);
        return;
      }

      const method = (req.method || 'GET').toUpperCase();
      const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;

      if (method === 'POST' && pathname === '/power') {
        const body = await readJsonBody(req);
        this.desired = {
          preventDisplaySleep: body.preventDisplaySleep === true,
          keepSystemAwake: body.keepSystemAwake === true,
        };
        this.hasDesiredUpdate = true;
        this.syncPowerBlocker();
        sendJson(res, 200, {
          ok: true,
          mode: this.activeMode,
          preventDisplaySleep: this.desired.preventDisplaySleep,
          keepSystemAwake: this.desired.keepSystemAwake,
        });
        return;
      }

      if (method === 'POST' && pathname === '/openUrl') {
        const body = await readJsonBody(req);
        const url = typeof body.url === 'string' ? body.url.trim() : '';
        if (!url || !canOpenExternal(url)) {
          sendJson(res, 400, { ok: false, error: 'invalid or disallowed external url' });
          return;
        }
        if (this.opts.openExternal) {
          await this.opts.openExternal(url);
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'GET' && pathname === '/update') {
        const status = this.opts.getUpdateStatus?.() ?? { phase: 'unsupported' };
        sendJson(res, 200, status);
        return;
      }

      if ((method === 'GET' || method === 'POST') && pathname === '/permissions') {
        sendJson(res, 200, { ok: true, permissions: {} });
        return;
      }

      req.resume();
      sendJson(res, 501, { ok: false, error: `unsupported shell operation: ${method} ${pathname}` }, true);
    } catch (err) {
      req.resume();
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, 400, { ok: false, error: msg }, true);
    }
  }
}
