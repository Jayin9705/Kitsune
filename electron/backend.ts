import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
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
  resourcesRoot,
  runDir,
  vendorDir,
} from './paths';
import { buildNativeRuntimeEnv } from './native-env';
import type { ServerInfo } from '../shared/types';

export interface BackendOpcodes {
  /** Extra env for the backend child. */
  extraEnv?: Record<string, string>;
  /** Dynamic extra env evaluated on every backend spawn (e.g. ShellBridge endpoint). */
  getExtraEnv?: () => Record<string, string>;
  /** Called for every stdout/stderr line. */
  onLog?: (line: string, stream: 'out' | 'err') => void;
}

export interface BackendLogTailDelta {
  seq: number;
  lines: string[];
  changed: boolean;
}

const LOG_CAPACITY = 2000;
const LOG_FLUSH_DEBOUNCE_MS = 500;
const MAX_LINE_BUFFER_CHARS = 65_536;
const HEALTH_TIMEOUT_MS = 40_000;
const BACKOFF_STEPS_MS = [20, 40, 80, 150] as const;

export function isValidPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535;
}

interface LineReader {
  push: (buf: Buffer) => void;
  flush: () => void;
}

function createLineReader(onLine: (line: string) => void): LineReader {
  const decoder = new StringDecoder('utf8');
  let remainder = '';

  const processText = (chunk: string) => {
    remainder += chunk;
    let start = 0;
    for (let i = 0; i < remainder.length; i += 1) {
      if (remainder.charCodeAt(i) === 10 /* \n */) {
        let line = remainder.slice(start, i);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line.trim()) onLine(line);
        start = i + 1;
      }
    }
    if (start > 0) remainder = remainder.slice(start);
    if (remainder.length > MAX_LINE_BUFFER_CHARS) {
      const flushed = remainder.trim();
      if (flushed) onLine(flushed);
      remainder = '';
    }
  };

  return {
    push(buf: Buffer) {
      processText(decoder.write(buf));
    },
    flush() {
      const tail = remainder + decoder.end();
      remainder = '';
      const line = tail.replace(/\r$/, '');
      if (line.trim()) onLine(line);
    },
  };
}

/**
 * Supervises the local backend worker (`dist-server/server-shim.cjs`, `vendor/server-shim.cjs`,
 * or `vendor/server-main.cjs`):
 *
 *   ELECTRON_RUN_AS_NODE=1 <electron.exe> <entry> serve --port N --no-open
 *
 * Uses `JAY_PRINT_READY=1` + pre-generated `JAY_LOCAL_TOKEN` + a single `node:http`
 * `/api/health` verification with fast exponential backoff fallback, serialized lifecycle
 * transitions guarded by a monotonic generation counter, and a fixed 2000-slot ring buffer.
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
  private generation = 0;
  private opChain: Promise<unknown> = Promise.resolve();
  private activeAbort: AbortController | null = null;

  private readonly logRing: Array<string | undefined> = new Array(LOG_CAPACITY);
  private logHead = 0;
  private logCount = 0;
  private logSeq = 0;
  private logFlushTimer: NodeJS.Timeout | null = null;
  private logFlushInFlight = false;
  private logDirty = false;

  constructor(private readonly opts: BackendOpcodes = {}) {
    super();
  }

  status(): ServerInfo {
    return { ...this.info };
  }

  tail(n = 200): string[] {
    if (!Number.isFinite(n) || n <= 0 || this.logCount === 0) return [];
    const take = Math.min(Math.floor(n), this.logCount);
    const out = new Array<string>(take);
    const start = (this.logHead - take + LOG_CAPACITY) % LOG_CAPACITY;
    for (let i = 0; i < take; i += 1) {
      out[i] = this.logRing[(start + i) % LOG_CAPACITY] as string;
    }
    return out;
  }

  tailSince(sinceSeq?: number, maxLines = 400): BackendLogTailDelta {
    if (typeof sinceSeq === 'number' && Number.isFinite(sinceSeq) && sinceSeq === this.logSeq) {
      return { seq: this.logSeq, lines: [], changed: false };
    }
    return { seq: this.logSeq, lines: this.tail(maxLines), changed: true };
  }

  private update(patch: Partial<ServerInfo>): void {
    this.info = { ...this.info, ...patch };
    this.emit('status', this.status());
  }

  private log(line: string, stream: 'out' | 'err' = 'out'): void {
    this.logRing[this.logHead] = line;
    this.logHead = (this.logHead + 1) % LOG_CAPACITY;
    if (this.logCount < LOG_CAPACITY) this.logCount += 1;
    this.logSeq += 1;
    this.logDirty = true;
    this.opts.onLog?.(line, stream);
    this.scheduleLogFlush(false);
  }

  private scheduleLogFlush(immediate: boolean): void {
    if (!this.logDirty && !immediate) return;
    if (immediate) {
      if (this.logFlushTimer) {
        clearTimeout(this.logFlushTimer);
        this.logFlushTimer = null;
      }
      void this.flushLogToDisk();
      return;
    }
    if (this.logFlushTimer || this.logFlushInFlight) return;
    this.logFlushTimer = setTimeout(() => {
      this.logFlushTimer = null;
      void this.flushLogToDisk();
    }, LOG_FLUSH_DEBOUNCE_MS);
    if (this.logFlushTimer.unref) this.logFlushTimer.unref();
  }

  private async flushLogToDisk(): Promise<void> {
    if (this.logFlushInFlight || !this.logDirty) return;
    this.logFlushInFlight = true;
    try {
      while (this.logDirty) {
        this.logDirty = false;
        const snapshot = this.tail(LOG_CAPACITY).join('\n');
        const content = snapshot ? `${snapshot}\n` : '';
        try {
          await fs.promises.writeFile(path.join(logsDir(), 'rebuilt-backend.log'), content, 'utf8');
        } catch {
          /* ignore transient log write failures (locked file, disk full, etc.) */
          break;
        }
      }
    } finally {
      this.logFlushInFlight = false;
    }
  }

  backendEntry(): string {
    const candidates = [
      path.join(projectRoot, 'dist-server', 'server-shim.cjs'),
      ...(resourcesRoot !== projectRoot ? [path.join(resourcesRoot, 'dist-server', 'server-shim.cjs')] : []),
      path.join(vendorDir, 'server-shim.cjs'),
      path.join(vendorDir, 'server-main.cjs'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return path.join(vendorDir, 'server-main.cjs');
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(fn, fn);
    this.opChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  start(portIn?: number): Promise<ServerInfo> {
    const gen = ++this.generation;
    this.activeAbort?.abort();
    return this.enqueue(() => this.startInner(portIn, gen));
  }

  restart(portOverride?: number): Promise<ServerInfo> {
    const gen = ++this.generation;
    this.activeAbort?.abort();
    return this.enqueue(async () => {
      if (this.generation !== gen) return this.status();
      const targetPort = isValidPort(portOverride) ? portOverride : (this.info.port ?? defaultPort());
      this.update({ phase: 'restarting', error: undefined });
      await this.stopInner(gen, true);
      if (this.generation !== gen) return this.status();
      return this.startInner(targetPort, gen);
    });
  }

  stop(): Promise<void> {
    const gen = ++this.generation;
    this.activeAbort?.abort();
    return this.enqueue(() => this.stopInner(gen, false));
  }

  private async startInner(portIn: number | undefined, gen: number): Promise<ServerInfo> {
    if (this.generation !== gen) return this.status();
    if (this.child) {
      await this.stopChild(this.child);
      if (this.generation !== gen) return this.status();
    }

    ensureStateDirs();
    ensureSettingJson();
    const key = ensurePortableKey();
    const entry = this.backendEntry();
    if (!fs.existsSync(entry)) {
      this.update({ phase: 'error', pid: null, token: null, error: `backend bundle not found: ${entry}` });
      return this.status();
    }

    const preferredPort = isValidPort(portIn) ? portIn : defaultPort();

    // Retry once on EADDRINUSE (TOCTOU race between pickPort and child bind).
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (this.generation !== gen) return this.status();

      let port: number;
      try {
        port = attempt === 0 ? await pickPort(preferredPort) : await pickEphemeralPort();
      } catch (err) {
        this.update({
          phase: 'error',
          pid: null,
          token: null,
          error: `failed to select port: ${err instanceof Error ? err.message : String(err)}`,
        });
        return this.status();
      }
      if (this.generation !== gen) return this.status();

      const preToken = crypto.randomBytes(32).toString('base64url');
      this.stopping = false;
      this.update({
        phase: 'starting',
        port,
        url: `http://127.0.0.1:${port}`,
        wsUrl: `ws://127.0.0.1:${port}/ws`,
        token: null,
        pid: null,
        version: null,
        startedAt: Date.now(),
        defaultPort: defaultPort(),
        error: undefined,
      });

      const localWebDist = path.join(projectRoot, 'resources', 'web');
      const webDist = process.env.JAY_WEB_DIST?.trim() || (fs.existsSync(localWebDist) ? localWebDist : '');
      const nativeEnv = buildNativeRuntimeEnv({
        entry,
        searchRoots: [vendorDir, resourcesRoot],
        runDir: runDir(),
        execPath: process.execPath,
        baseEnv: process.env,
      });
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        ...nativeEnv,
        ELECTRON_RUN_AS_NODE: '1',
        JAY_HOME: homeDir(),
        JAY_CONFIG: configFile(),
        JAY_SECRET_KEY: key,
        JAY_APP_SECRET_KEY: key,
        JAY_LOCAL_TOKEN: preToken,
        JAY_PRINT_READY: '1',
        JAY_WEB_DIST: webDist,
        JAY_LITE_PORTABLE: '1',
        JAY_NO_AGENT_EGRESS: process.env.JAY_NO_AGENT_EGRESS ?? '1',
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE ?? '1',
        JAY_ANALYTICS: '0',
        JAY_SPACE_API_PORT: '0',
        JAYCHANNEL_REMOTE: '0',
        JAY_INSTANCE_KEY: 'kitsune-rebuilt',
        NO_COLOR: '1',
        ...(this.opts.extraEnv ?? {}),
        ...(this.opts.getExtraEnv ? this.opts.getExtraEnv() : {}),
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

      const abortController = new AbortController();
      this.activeAbort = abortController;

      let sawAddrInUse = false;
      let bootExitError: string | null = null;
      let versionHint: string | null = null;
      let notifyReady: (() => void) | null = null;
      let readySignaled = false;

      const triggerReady = () => {
        if (readySignaled) return;
        readySignaled = true;
        notifyReady?.();
      };

      const inspectLine = (line: string, stream: 'out' | 'err') => {
        this.log(line, stream);
        if (stream === 'out' && line.startsWith('JAY_SERVER_READY')) {
          triggerReady();
        }
        if (!versionHint) {
          const verMatch = /\bjay server v([0-9]+\.[0-9]+\.[0-9]+[^\s:]*)/i.exec(line);
          if (verMatch?.[1]) versionHint = verMatch[1];
        }
        if (/EADDRINUSE|address already in use/i.test(line)) {
          sawAddrInUse = true;
        }
      };

      const stdoutReader = createLineReader((line) => inspectLine(line, 'out'));
      const stderrReader = createLineReader((line) => inspectLine(line, 'err'));

      child.stdout?.on('data', (buf: Buffer) => stdoutReader.push(buf));
      child.stdout?.on('end', () => stdoutReader.flush());
      child.stderr?.on('data', (buf: Buffer) => stderrReader.push(buf));
      child.stderr?.on('end', () => stderrReader.flush());

      child.on('error', (err) => {
        if (this.child !== child) return;
        this.child = null;
        bootExitError = `backend spawn error: ${err.message}`;
        abortController.abort();
        if (this.stopping || this.generation !== gen) return;
        this.update({ phase: 'error', pid: null, token: null, error: bootExitError });
        this.scheduleLogFlush(true);
      });

      child.on('exit', (code, signal) => {
        stdoutReader.flush();
        stderrReader.flush();
        if (this.child !== child) return;
        this.child = null;
        bootExitError = `backend exited (code=${code} signal=${signal})`;
        abortController.abort();
        if (this.stopping || this.generation !== gen) return;
        // During attempt 0 EADDRINUSE retry, avoid flashing an intermediate error phase.
        if (attempt === 0 && sawAddrInUse && this.info.phase === 'starting') return;
        // When the backend exits cleanly (code 0) after reaching ready — e.g., user clicked
        // "Restart Service" in Settings while JAY_SHELL_ENDPOINT is attached — respawn it cleanly.
        if (code === 0 && !signal && this.info.phase === 'ready') {
          this.update({ phase: 'restarting', pid: null, token: null, error: undefined });
          this.scheduleLogFlush(true);
          void this.restart(port);
          return;
        }
        this.update({ phase: 'error', pid: null, token: null, error: bootExitError });
        this.scheduleLogFlush(true);
      });

      const health = await this.waitForHealth(
        child,
        port,
        preToken,
        HEALTH_TIMEOUT_MS,
        abortController.signal,
        (cb) => {
          notifyReady = cb;
          if (readySignaled) cb();
        },
      );

      if (this.activeAbort === abortController) {
        this.activeAbort = null;
      }

      if (this.generation !== gen) {
        await this.stopChild(child);
        return this.status();
      }

      if (!health.ok) {
        // Ensure hung child is terminated before reporting error or retrying.
        await this.stopChild(child);
        if (this.generation !== gen) return this.status();

        if (attempt === 0 && sawAddrInUse) {
          this.log(`[backend] port ${port} busy (EADDRINUSE), retrying on ephemeral port`, 'err');
          continue;
        }
        const errMsg = bootExitError ?? this.info.error ?? 'backend did not answer /api/health';
        this.update({ phase: 'error', pid: null, token: null, error: errMsg });
        this.scheduleLogFlush(true);
        return this.status();
      }

      const token = readToken(port) ?? preToken;
      const version = health.version ?? versionHint;
      const wsUrl = token
        ? `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`
        : `ws://127.0.0.1:${port}/ws`;
      this.update({
        phase: 'ready',
        port,
        url: `http://127.0.0.1:${port}`,
        wsUrl,
        token,
        pid: child.pid ?? null,
        version,
        defaultPort: defaultPort(),
        error: undefined,
      });
      this.scheduleLogFlush(true);
      return this.status();
    }

    return this.status();
  }

  private async waitForHealth(
    child: ChildProcess,
    port: number,
    token: string,
    timeoutMs: number,
    signal: AbortSignal,
    onReadySignal: (cb: () => void) => void,
  ): Promise<{ ok: boolean; version: string | null }> {
    const deadline = Date.now() + timeoutMs;
    let step = 0;
    let wakeSleep: (() => void) | null = null;
    let preReadyProbeAbort: AbortController | null = null;
    let readyTriggered = false;
    let readyJustFired = false;

    onReadySignal(() => {
      if (readyTriggered) return;
      readyTriggered = true;
      readyJustFired = true;
      preReadyProbeAbort?.abort();
      wakeSleep?.();
    });

    while (Date.now() < deadline) {
      if (signal.aborted || this.child !== child) return { ok: false, version: null };

      const remaining = deadline - Date.now();
      let probeSignal: AbortSignal = signal;
      let localAbort: AbortController | null = null;
      let onOuterAbort: (() => void) | null = null;

      if (!readyTriggered) {
        localAbort = new AbortController();
        preReadyProbeAbort = localAbort;
        onOuterAbort = () => localAbort?.abort();
        signal.addEventListener('abort', onOuterAbort, { once: true });
        probeSignal = localAbort.signal;
      } else {
        readyJustFired = false;
      }

      const probeTimeout = readyTriggered
        ? Math.min(1500, Math.max(200, remaining))
        : Math.min(400, Math.max(150, remaining));
      const probe = await probeHealth(port, token, probeTimeout, probeSignal);

      if (onOuterAbort) signal.removeEventListener('abort', onOuterAbort);
      if (preReadyProbeAbort === localAbort) preReadyProbeAbort = null;

      if (probe.ok) return probe;
      if (signal.aborted || this.child !== child) return { ok: false, version: null };

      // If JAY_SERVER_READY arrived while a pre-ready probe was in flight, probe immediately.
      if (readyJustFired) continue;

      const delay = readyTriggered
        ? 25
        : BACKOFF_STEPS_MS[Math.min(step, BACKOFF_STEPS_MS.length - 1)];
      step += 1;

      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal.removeEventListener('abort', finish);
          if (wakeSleep === finish) wakeSleep = null;
          resolve();
        };
        wakeSleep = finish;
        const timer = setTimeout(finish, delay);
        if (timer.unref) timer.unref();
        signal.addEventListener('abort', finish, { once: true });
      });
    }
    return { ok: false, version: null };
  }

  private async stopInner(gen: number, keepRestartingPhase: boolean): Promise<void> {
    if (this.logFlushTimer) {
      clearTimeout(this.logFlushTimer);
      this.logFlushTimer = null;
    }
    const child = this.child;
    if (child) {
      await this.stopChild(child);
    }
    await this.flushLogToDisk();
    if (!keepRestartingPhase && this.generation === gen) {
      this.update({ phase: 'stopped', pid: null, token: null });
    }
  }

  private async stopChild(child: ChildProcess): Promise<void> {
    const pid = child.pid;
    if (child.exitCode !== null || child.signalCode !== null) {
      if (this.child === child) this.child = null;
      return;
    }
    this.stopping = true;
    await new Promise<void>((resolve) => {
      let settled = false;
      let killTimer: NodeJS.Timeout | null = null;
      let hardTimer: NodeJS.Timeout | null = null;

      const finish = () => {
        if (settled) return;
        settled = true;
        if (killTimer) clearTimeout(killTimer);
        if (hardTimer) clearTimeout(hardTimer);
        child.removeListener('exit', finish);
        child.removeListener('close', finish);
        resolve();
      };

      child.once('exit', finish);
      child.once('close', finish);

      try {
        child.kill();
      } catch {
        finish();
        return;
      }

      killTimer = setTimeout(() => {
        if (settled) return;
        if (process.platform === 'win32' && pid) {
          try {
            const tk = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
              stdio: 'ignore',
              windowsHide: true,
            });
            tk.on('error', () => {
              try {
                child.kill('SIGKILL');
              } catch {
                /* already gone */
              }
            });
            tk.once('exit', () => {
              if (settled) return;
              if (hardTimer) clearTimeout(hardTimer);
              hardTimer = setTimeout(finish, 400);
              if (hardTimer.unref) hardTimer.unref();
            });
            hardTimer = setTimeout(finish, 2500);
            if (hardTimer.unref) hardTimer.unref();
            return;
          } catch {
            /* fall through to SIGKILL */
          }
        }
        try {
          child.kill('SIGKILL');
        } catch {
          /* already gone */
        }
        hardTimer = setTimeout(finish, 500);
        if (hardTimer.unref) hardTimer.unref();
      }, 3000);
      if (killTimer.unref) killTimer.unref();
    });
    if (this.child === child) this.child = null;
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

function probeHealth(
  port: number,
  token: string | null,
  timeoutMs = 1500,
  signal?: AbortSignal,
): Promise<{ ok: boolean; version: string | null }> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, version: null });
      return;
    }
    let done = false;
    const finish = (ok: boolean, version: string | null = null) => {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', onAbort);
      resolve({ ok, version });
    };
    const req = http.get(
      {
        hostname: '127.0.0.1',
        port,
        path: '/api/health',
        headers: token ? { 'x-jay-token': token } : undefined,
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          if (body.length < 16_384) body += chunk;
        });
        res.on('end', () => {
          if (status >= 200 && status < 300) {
            let version: string | null = null;
            try {
              const parsed = JSON.parse(body) as { version?: unknown };
              if (typeof parsed.version === 'string' && parsed.version) version = parsed.version;
            } catch {
              /* non-JSON body still ok */
            }
            finish(true, version);
          } else {
            finish(false, null);
          }
        });
        res.on('error', () => finish(false, null));
      },
    );
    const onAbort = () => {
      req.destroy();
      finish(false, null);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    req.on('timeout', () => {
      req.destroy();
      finish(false, null);
    });
    req.on('error', () => finish(false, null));
  });
}

function pickEphemeralPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : defaultPort();
      srv.close(() => resolve(port));
    });
  });
}

/** Pick the requested port if valid and free, otherwise let the OS choose. */
export async function pickPort(preferred: number): Promise<number> {
  if (isValidPort(preferred) && (await isFree(preferred))) return preferred;
  return pickEphemeralPort();
}

function isFree(port: number): Promise<boolean> {
  if (!isValidPort(port)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    try {
      srv.listen(port, '127.0.0.1');
    } catch {
      resolve(false);
    }
  });
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
