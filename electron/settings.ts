import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { shellSettingsFile } from './paths';
import type { PortalSettings } from '../shared/types';

const DEFAULTS: PortalSettings = {
  theme: 'dark',
  ui: 'original',
  port: 4970,
  keepBackendOnQuit: false,
};

let cachedFile: string | null = null;
let cachedSettings: PortalSettings | null = null;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates and whitelists every `PortalSettings` field against `base`, ignoring
 * unknown keys, prototype properties, and invalid types/ranges.
 */
export function sanitizeSettings(raw: unknown, base: PortalSettings = DEFAULTS): PortalSettings {
  const src = isPlainObject(raw) ? raw : {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(src, k);

  const rawTheme = has('theme') ? src.theme : undefined;
  const theme: PortalSettings['theme'] =
    rawTheme === 'dark' || rawTheme === 'light' ? rawTheme : base.theme;

  const rawUi = has('ui') ? src.ui : undefined;
  const ui: PortalSettings['ui'] =
    rawUi === 'original' || rawUi === 'rebuilt' ? rawUi : base.ui;

  const rawPort = has('port') ? src.port : undefined;
  const port: number =
    typeof rawPort === 'number' && Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535
      ? rawPort
      : base.port;

  const rawKeep = has('keepBackendOnQuit') ? src.keepBackendOnQuit : undefined;
  const keepBackendOnQuit: boolean =
    typeof rawKeep === 'boolean' ? rawKeep : base.keepBackendOnQuit;

  return { theme, ui, port, keepBackendOnQuit };
}

/** Clears the in-memory settings cache (useful in tests when modifying disk state directly). */
export function invalidateSettingsCache(): void {
  cachedFile = null;
  cachedSettings = null;
}

/** Shell preferences live next to the backend's state but in their own file. */
export function readSettings(): PortalSettings {
  const file = shellSettingsFile();
  if (cachedFile === file && cachedSettings !== null) {
    return { ...cachedSettings };
  }
  let parsed: PortalSettings;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    parsed = sanitizeSettings(raw, DEFAULTS);
  } catch {
    parsed = { ...DEFAULTS };
  }
  cachedFile = file;
  cachedSettings = parsed;
  return { ...parsed };
}

export function writeSettings(patch: Partial<PortalSettings> | unknown): PortalSettings {
  const file = shellSettingsFile();
  const next = sanitizeSettings(patch, readSettings());
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.shell.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore cleanup error */
    }
    invalidateSettingsCache();
    throw err;
  }
  cachedFile = file;
  cachedSettings = next;
  return { ...next };
}

export { DEFAULTS as DEFAULT_SETTINGS };
