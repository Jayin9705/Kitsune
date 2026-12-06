import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

/**
 * Local path layout:
 *
 *   <appRoot>/dist                React dashboard build
 *   <appRoot>/dist-electron       Electron main.cjs + preload.cjs
 *   <appRoot>/vendor              local runtime assets (gitignored)
 *   <portableRoot>/.kitsune-data  local runtime state (beside Kitsune.exe when packaged)
 */

/** Directory containing bundled code & assets (`resources/app` when packaged, repo root in dev). */
export const appRoot = app.getAppPath();

/** Alias for `appRoot` kept for callers locating bundled code & assets (`dist-server/`, `shared/`, `dist/`, `vendor/`). */
export const projectRoot = appRoot;

/** Root directory for portable user state (`path.dirname(process.execPath)` when packaged, repo root in dev). */
export const portableRoot = app.isPackaged ? path.dirname(process.execPath) : app.getAppPath();

export const distDir = path.join(appRoot, 'dist');
export const distElectronDir = path.join(appRoot, 'dist-electron');
export const vendorDir = path.join(appRoot, 'vendor');

/** Resolve state root directory, overridable via `KITSUNE_STATE_ROOT`. */
export function stateRoot(): string {
  const fromEnv = process.env.KITSUNE_STATE_ROOT?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(portableRoot, '.kitsune-data');
}

export function homeDir(): string {
  return path.join(stateRoot(), 'home');
}

export function runDir(): string {
  return path.join(homeDir(), 'run');
}

export function portsDir(): string {
  return path.join(homeDir(), 'internal-ports');
}

export function logsDir(): string {
  return path.join(homeDir(), 'logs');
}

export function configFile(): string {
  return path.join(homeDir(), 'setting.json');
}

export function portableKeyFile(): string {
  return path.join(homeDir(), 'portable.key');
}

/** Shell UI preferences file (separate from the backend's setting.json). */
export function shellSettingsFile(): string {
  return path.join(homeDir(), 'shell.json');
}

export function ensureStateDirs(): void {
  for (const d of [homeDir(), runDir(), portsDir(), logsDir(), path.join(homeDir(), 'chat')]) {
    fs.mkdirSync(d, { recursive: true });
  }
}

/**
 * Loads or generates a local 32-byte master key in `portable.key` (64 hex chars),
 * exported to the local backend via JAY_SECRET_KEY / JAY_APP_SECRET_KEY.
 */
export function ensurePortableKey(): string {
  const file = portableKeyFile();
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(raw)) return raw.toLowerCase();
  } catch {
    /* missing: create below */
  }
  const key = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, key + '\n', { mode: 0o600 });
  return key;
}

export function ensureSettingJson(): void {
  const file = configFile();
  if (fs.existsSync(file)) return;
  fs.writeFileSync(file, JSON.stringify({ version: 1, record: { enabled: true } }, null, 2), 'utf8');
}

export function defaultPort(): number {
  const env = Number(process.env.KITSUNE_PORT);
  if (Number.isInteger(env) && env > 0 && env < 65536) return env;
  return 4970;
}
