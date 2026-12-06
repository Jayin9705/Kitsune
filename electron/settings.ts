import fs from 'node:fs';
import { shellSettingsFile } from './paths';
import type { PortalSettings } from '../shared/types';

const DEFAULTS: PortalSettings = {
  theme: 'dark',
  ui: 'original',
  port: 4970,
  keepBackendOnQuit: false,
};

/** Shell preferences live next to the backend's state but in their own file. */
export function readSettings(): PortalSettings {
  const file = shellSettingsFile();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<PortalSettings>;
    return { ...DEFAULTS, ...raw };
  } catch {
    return { ...DEFAULTS };
  }
}

export function writeSettings(patch: Partial<PortalSettings>): PortalSettings {
  const next = { ...readSettings(), ...patch };
  fs.writeFileSync(shellSettingsFile(), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export { DEFAULTS as DEFAULT_SETTINGS };
