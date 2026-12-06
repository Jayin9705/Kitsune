import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

/**
 * Local path layout:
 *
 *   <appRoot>/dist                React dashboard build
 *   <appRoot>/dist-electron       Electron main.cjs + preload.cjs
 *   <appRoot>/vendor              local runtime assets (gitignored; or <resourcesRoot>/vendor)
 *   <portableRoot>/.kitsune-data  local runtime state (beside Kitsune.exe when packaged;
 *                                 falls back to app.getPath('userData') if unwritable)
 */

/** Directory containing bundled code & assets (`resources/app` when packaged, repo root in dev). */
export const appRoot = app.getAppPath();

/** Alias for `appRoot` kept for callers locating bundled code & assets (`dist-server/`, `shared/`, `dist/`, `vendor/`). */
export const projectRoot = appRoot;

/** Resources directory (`process.resourcesPath` when packaged, `appRoot` in dev). */
export const resourcesRoot = app.isPackaged ? process.resourcesPath : appRoot;

/** Root directory for portable user state (`path.dirname(process.execPath)` when packaged, repo root in dev). */
export const portableRoot = app.isPackaged ? path.dirname(process.execPath) : app.getAppPath();

export const distDir = path.join(appRoot, 'dist');
export const distElectronDir = path.join(appRoot, 'dist-electron');

const appVendorDir = path.join(appRoot, 'vendor');
const resourcesVendorDir = path.join(resourcesRoot, 'vendor');
export const vendorDir =
  app.isPackaged && !fs.existsSync(appVendorDir) && fs.existsSync(resourcesVendorDir)
    ? resourcesVendorDir
    : appVendorDir;

let cachedDefaultStateRoot: string | null = null;
const ensuredDirRoots = new Set<string>();
const ensuredSettingRoots = new Set<string>();
const ensuredKeyByRoot = new Map<string, string>();

function isDirWritable(targetDir: string): boolean {
  let probeDir = targetDir;
  while (!fs.existsSync(probeDir)) {
    const parent = path.dirname(probeDir);
    if (parent === probeDir) return false;
    probeDir = parent;
  }
  const probeFile = path.join(
    probeDir,
    `.kitsune-write-probe-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
  );
  try {
    const fd = fs.openSync(probeFile, 'wx');
    fs.closeSync(fd);
    try {
      fs.unlinkSync(probeFile);
    } catch {
      /* ignore cleanup error */
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve state root directory, overridable via `KITSUNE_STATE_ROOT`.
 * Falls back to `app.getPath('userData')/.kitsune-data` if the portable directory is unwritable.
 */
export function stateRoot(): string {
  const fromEnv = process.env.KITSUNE_STATE_ROOT?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  if (cachedDefaultStateRoot) return cachedDefaultStateRoot;

  const portableCandidate = path.join(portableRoot, '.kitsune-data');
  if (isDirWritable(portableCandidate)) {
    cachedDefaultStateRoot = portableCandidate;
    return cachedDefaultStateRoot;
  }
  try {
    cachedDefaultStateRoot = path.join(app.getPath('userData'), '.kitsune-data');
  } catch {
    cachedDefaultStateRoot = portableCandidate;
  }
  return cachedDefaultStateRoot;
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
  const root = stateRoot();
  if (ensuredDirRoots.has(root)) return;
  for (const d of [homeDir(), runDir(), portsDir(), logsDir(), path.join(homeDir(), 'chat')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  ensuredDirRoots.add(root);
}

/**
 * Loads or generates a local 32-byte master key in `portable.key` (64 hex chars),
 * exported to the local backend via JAY_SECRET_KEY / JAY_APP_SECRET_KEY.
 * Written atomically (`flag: 'wx'` with temp+rename recovery) and memoized per `stateRoot()`.
 */
export function ensurePortableKey(): string {
  const root = stateRoot();
  const cached = ensuredKeyByRoot.get(root);
  if (cached) return cached;

  const file = portableKeyFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });

  const readValid = (): string | null => {
    try {
      const raw = fs.readFileSync(file, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(raw)) return raw.toLowerCase();
    } catch {
      /* missing or unreadable */
    }
    return null;
  };

  const existing = readValid();
  if (existing) {
    ensuredKeyByRoot.set(root, existing);
    return existing;
  }

  const key = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(file, key + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    ensuredKeyByRoot.set(root, key);
    return key;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
      const winner = readValid();
      if (winner) {
        ensuredKeyByRoot.set(root, winner);
        return winner;
      }
      const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
      try {
        fs.writeFileSync(tmp, key + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        fs.renameSync(tmp, file);
        ensuredKeyByRoot.set(root, key);
        return key;
      } catch (replaceErr) {
        try {
          fs.unlinkSync(tmp);
        } catch {
          /* ignore cleanup failure */
        }
        const retry = readValid();
        if (retry) {
          ensuredKeyByRoot.set(root, retry);
          return retry;
        }
        throw replaceErr;
      }
    }
    throw err;
  }
}

export function ensureSettingJson(): void {
  const root = stateRoot();
  if (ensuredSettingRoots.has(root)) return;
  const file = configFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(
      file,
      JSON.stringify({ version: 1, record: { enabled: true } }, null, 2) + '\n',
      { encoding: 'utf8', flag: 'wx' },
    );
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err;
  }
  ensuredSettingRoots.add(root);
}

export function defaultPort(): number {
  const env = Number(process.env.KITSUNE_PORT);
  if (Number.isInteger(env) && env >= 1024 && env <= 65535) return env;
  return 4970;
}
