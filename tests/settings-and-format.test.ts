import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('electron', async () => {
  const nodeOs = await import('node:os');
  return {
    app: {
      isPackaged: false,
      getAppPath: () => nodeOs.tmpdir(),
      getPath: () => nodeOs.tmpdir(),
    },
  };
});

import {
  DEFAULT_SETTINGS,
  invalidateSettingsCache,
  readSettings,
  sanitizeSettings,
  writeSettings,
} from '../electron/settings';
import { shellSettingsFile } from '../electron/paths';
import { dash, fmtBytes, fmtUptime, maskToken, phaseLabel, shortHash } from '../src/lib/format';
import { errText, isReady } from '../src/lib/bridge';

let prevStateRoot: string | undefined;
let stateDir: string;

beforeEach(() => {
  prevStateRoot = process.env.KITSUNE_STATE_ROOT;
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-settings-state-'));
  process.env.KITSUNE_STATE_ROOT = stateDir;
  invalidateSettingsCache();
});

afterEach(() => {
  invalidateSettingsCache();
  if (prevStateRoot === undefined) delete process.env.KITSUNE_STATE_ROOT;
  else process.env.KITSUNE_STATE_ROOT = prevStateRoot;
  fs.rmSync(stateDir, { recursive: true, force: true });
});

describe('settings persistence & sanitization (electron/settings.ts)', () => {
  it('returns defaults when shell.json is absent and sanitizes invalid theme/ui/port fields', () => {
    expect(readSettings()).toEqual({
      theme: 'dark',
      ui: 'original',
      port: 4970,
      keepBackendOnQuit: false,
    });

    // Poison attempts via writeSettings must never corrupt shell.json
    const written = writeSettings({
      theme: 'neon-pink',
      ui: '../../etc/passwd',
      port: 80,
      keepBackendOnQuit: 'yes',
      extraInjected: true,
    });
    expect(written).toEqual(DEFAULT_SETTINGS);

    const disk = JSON.parse(fs.readFileSync(shellSettingsFile(), 'utf8')) as Record<string, unknown>;
    expect(disk).toEqual(DEFAULT_SETTINGS);
    expect('extraInjected' in disk).toBe(false);

    // Edge port values
    for (const badPort of [0, -1, 1023, 65536, 4970.5, Number.NaN, Number.POSITIVE_INFINITY, '4970']) {
      expect(sanitizeSettings({ port: badPort }).port, String(badPort)).toBe(4970);
    }
    expect(sanitizeSettings({ port: 1024 }).port).toBe(1024);
    expect(sanitizeSettings({ port: 65535 }).port).toBe(65535);

    // Corrupted on-disk shell.json falls back cleanly per invalid field
    fs.writeFileSync(
      shellSettingsFile(),
      JSON.stringify({ theme: 'light', ui: 'broken', port: 99999, keepBackendOnQuit: true, foo: 'bar' }),
      'utf8',
    );
    invalidateSettingsCache();
    expect(readSettings()).toEqual({
      theme: 'light',
      ui: 'original',
      port: 4970,
      keepBackendOnQuit: true,
    });
  });

  it('uses write-through cache, invalidates on writeSettings(), and writes atomically', () => {
    const first = writeSettings({ theme: 'light', ui: 'rebuilt', port: 5123, keepBackendOnQuit: true });
    expect(first).toEqual({ theme: 'light', ui: 'rebuilt', port: 5123, keepBackendOnQuit: true });

    // No temp files left next to shell.json
    const dir = path.dirname(shellSettingsFile());
    const leftovers = fs.readdirSync(dir).filter((f) => f.includes('.tmp'));
    expect(leftovers).toEqual([]);

    // Cache hit avoids disk read
    const readSpy = vi.spyOn(fs, 'readFileSync');
    const cached = readSettings();
    expect(cached).toEqual(first);
    expect(readSpy).not.toHaveBeenCalled();

    // Mutating returned object does not mutate cache
    cached.port = 1111;
    expect(readSettings().port).toBe(5123);

    // Partial write updates both cache and disk atomically
    const updated = writeSettings({ port: 5200 });
    expect(updated).toEqual({ theme: 'light', ui: 'rebuilt', port: 5200, keepBackendOnQuit: true });
    expect(readSettings()).toEqual(updated);
    expect(readSpy).not.toHaveBeenCalled();

    // Fresh disk read after explicit cache invalidation matches persisted state
    invalidateSettingsCache();
    const fromDisk = readSettings();
    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(fromDisk).toEqual(updated);
    readSpy.mockRestore();
  });
});

describe('format & bridge helpers (src/lib/format.ts, src/lib/bridge.ts)', () => {
  it('handles negative, non-finite, and valid byte sizes in fmtBytes()', () => {
    expect(fmtBytes(-1)).toBe('—');
    expect(fmtBytes(-1024)).toBe('—');
    expect(fmtBytes(Number.NaN)).toBe('—');
    expect(fmtBytes(Number.POSITIVE_INFINITY)).toBe('—');
    expect(fmtBytes(null)).toBe('—');
    expect(fmtBytes(undefined)).toBe('—');
    expect(fmtBytes(0)).toBe('0 B');
    expect(fmtBytes(512)).toBe('512 B');
    expect(fmtBytes(1536)).toBe('1.5 KB');
    expect(fmtBytes(1024 * 1024)).toBe('1.0 MB');
  });

  it('formats uptime, tokens, hashes, and labels safely', () => {
    expect(fmtUptime(null)).toBe('—');
    expect(fmtUptime(2000, 1000)).toBe('—');
    expect(fmtUptime(0, 3661_000)).toBe('—');
    expect(fmtUptime(1000, 3662_000)).toBe('01:01:01');
    expect(maskToken('')).toBe('—');
    expect(maskToken('abcd')).toBe('••••••');
    expect(maskToken('1234567890abcdef')).toBe('1234…cdef (16)');
    expect(dash('')).toBe('—');
    expect(phaseLabel('ready')).toBe('就绪');
    expect(shortHash('0123456789abcdef', 8)).toBe('01234567…');
  });

  it('stringifies errors safely in errText() including undefined and circular objects', () => {
    expect(errText(undefined)).toBe('undefined');
    expect(errText(null)).toBe('null');
    expect(errText('boom')).toBe('boom');
    expect(errText(new Error('failed'))).toBe('failed');
    expect(errText({ code: 500 })).toBe('{"code":500}');

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(errText(circular)).toBe('[object Object]');

    expect(isReady(null)).toBe(false);
    expect(
      isReady({
        phase: 'ready',
        port: 4970,
        url: 'http://127.0.0.1:4970',
        wsUrl: 'ws://127.0.0.1:4970/ws',
        token: 'tok',
        pid: 123,
        version: '0.0.867',
        startedAt: Date.now(),
        error: undefined,
      }),
    ).toBe(true);
  });
});
