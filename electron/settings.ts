import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { shellSettingsFile } from './paths';
import type { CloseAction, PortalSettings, TrayIconPreference } from '../shared/types';

export type ResolvedPortalSettings = Required<PortalSettings>;

const DEFAULTS: ResolvedPortalSettings = {
  theme: 'dark',
  ui: 'original',
  port: 4970,
  keepBackendOnQuit: false,
  trayIcon: 'auto',
  closeAction: 'quit',
  windowShortcut: null,
  softwareRender: false,
  limitedAccessibility: false,
  notifySound: true,
};

const VALID_MODIFIERS = new Set([
  'control',
  'ctrl',
  'alt',
  'option',
  'shift',
  'command',
  'cmd',
  'super',
  'meta',
  'commandorcontrol',
  'cmdorctrl',
]);

const VALID_NAMED_KEYS = new Set([
  'space',
  'return',
  'enter',
  'tab',
  'up',
  'down',
  'left',
  'right',
  'escape',
  'esc',
  'backspace',
  'delete',
  'insert',
  'home',
  'end',
  'pageup',
  'pagedown',
  'plus',
]);

const VALID_SINGLE_KEY_RE = /^[A-Za-z0-9\-=\[\]\\;',./`]$/;
const VALID_FKEY_RE = /^F([1-9]|1[0-9]|2[0-4])$/i;

/**
 * Strictly validates an Electron globalShortcut accelerator string (e.g. `Alt+Shift+K`).
 */
export function isValidAccelerator(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (/[\x00-\x1f\x7f]/.test(value)) return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return false;
  if (/\s/.test(trimmed)) return false;

  const parts = trimmed.split('+');
  if (parts.length < 1 || parts.length > 5) return false;
  if (parts.some((p) => p.length === 0)) return false;

  const key = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1);

  const isFKey = VALID_FKEY_RE.test(key);
  const isValidKey = isFKey || VALID_SINGLE_KEY_RE.test(key) || VALID_NAMED_KEYS.has(key.toLowerCase());
  if (!isValidKey) return false;

  const seenMods = new Set<string>();
  for (const mod of modifiers) {
    const lower = mod.toLowerCase();
    if (!VALID_MODIFIERS.has(lower) || seenMods.has(lower)) return false;
    seenMods.add(lower);
  }

  // Require at least one non-Shift modifier for non-function keys so normal typing is never captured.
  if (!isFKey) {
    if (modifiers.length === 0) return false;
    if (modifiers.length === 1 && modifiers[0].toLowerCase() === 'shift') return false;
  }
  return true;
}

let cachedFile: string | null = null;
let cachedSettings: ResolvedPortalSettings | null = null;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates and whitelists every `PortalSettings` field against `base`, ignoring
 * unknown keys, prototype properties, and invalid types/ranges.
 */
export function sanitizeSettings(raw: unknown, base: ResolvedPortalSettings = DEFAULTS): ResolvedPortalSettings {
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

  const rawTrayIcon = has('trayIcon') ? src.trayIcon : undefined;
  const trayIcon: TrayIconPreference =
    rawTrayIcon === 'auto' || rawTrayIcon === 'show' || rawTrayIcon === 'hide'
      ? rawTrayIcon
      : base.trayIcon;

  const rawCloseAction = has('closeAction') ? src.closeAction : undefined;
  const closeAction: CloseAction =
    rawCloseAction === 'quit' || rawCloseAction === 'tray' ? rawCloseAction : base.closeAction;

  const rawWindowShortcut = has('windowShortcut') ? src.windowShortcut : undefined;
  let windowShortcut: string | null = base.windowShortcut;
  if (rawWindowShortcut === null) {
    windowShortcut = null;
  } else if (isValidAccelerator(rawWindowShortcut)) {
    windowShortcut = rawWindowShortcut.trim();
  }

  const rawSoftwareRender = has('softwareRender') ? src.softwareRender : undefined;
  const softwareRender: boolean =
    typeof rawSoftwareRender === 'boolean' ? rawSoftwareRender : base.softwareRender;

  const rawLimitedAccessibility = has('limitedAccessibility') ? src.limitedAccessibility : undefined;
  const limitedAccessibility: boolean =
    typeof rawLimitedAccessibility === 'boolean'
      ? rawLimitedAccessibility
      : base.limitedAccessibility;

  const rawNotifySound = has('notifySound') ? src.notifySound : undefined;
  const notifySound: boolean =
    typeof rawNotifySound === 'boolean' ? rawNotifySound : base.notifySound;

  return {
    theme,
    ui,
    port,
    keepBackendOnQuit,
    trayIcon,
    closeAction,
    windowShortcut,
    softwareRender,
    limitedAccessibility,
    notifySound,
  };
}

/** Clears the in-memory settings cache (useful in tests when modifying disk state directly). */
export function invalidateSettingsCache(): void {
  cachedFile = null;
  cachedSettings = null;
}

/** Shell preferences live next to the backend's state but in their own file. */
export function readSettings(): ResolvedPortalSettings {
  const file = shellSettingsFile();
  if (cachedFile === file && cachedSettings !== null) {
    return { ...cachedSettings };
  }
  let parsed: ResolvedPortalSettings;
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

export function writeSettings(patch: Partial<PortalSettings> | unknown): ResolvedPortalSettings {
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
