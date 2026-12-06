import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

interface MockTrayInstance {
  icon: unknown;
  tooltip: string;
  menuTemplate: Array<{ label?: string; type?: string; click?: () => void }>;
  listeners: Map<string, Array<() => void>>;
  destroyed: boolean;
  setToolTip: (text: string) => void;
  setContextMenu: (menu: { template: Array<{ label?: string; type?: string; click?: () => void }> }) => void;
  on: (event: string, cb: () => void) => void;
  isDestroyed: () => boolean;
  destroy: () => void;
  emit: (event: string) => void;
}

const mockState = vi.hoisted(() => ({
  trays: [] as MockTrayInstance[],
  throwOnCreate: false,
}));

vi.mock('electron', async () => {
  const nodeOs = await import('node:os');

  class FakeTray implements MockTrayInstance {
    icon: unknown;
    tooltip = '';
    menuTemplate: Array<{ label?: string; type?: string; click?: () => void }> = [];
    listeners = new Map<string, Array<() => void>>();
    destroyed = false;

    constructor(icon: unknown) {
      if (mockState.throwOnCreate) {
        throw new Error('no system tray daemon');
      }
      this.icon = icon;
      mockState.trays.push(this);
    }

    setToolTip(text: string): void {
      this.tooltip = text;
    }

    setContextMenu(menu: { template: Array<{ label?: string; type?: string; click?: () => void }> }): void {
      this.menuTemplate = menu.template;
    }

    on(event: string, cb: () => void): void {
      const list = this.listeners.get(event) ?? [];
      list.push(cb);
      this.listeners.set(event, list);
    }

    isDestroyed(): boolean {
      return this.destroyed;
    }

    destroy(): void {
      this.destroyed = true;
    }

    emit(event: string): void {
      for (const cb of this.listeners.get(event) ?? []) cb();
    }
  }

  return {
    app: {
      isPackaged: false,
      getAppPath: () => nodeOs.tmpdir(),
      getPath: () => nodeOs.tmpdir(),
    },
    Menu: {
      buildFromTemplate: (template: Array<{ label?: string; type?: string; click?: () => void }>) => ({
        template,
      }),
    },
    nativeImage: {
      createFromPath: (p: string) => ({
        sourcePath: p,
        isEmpty: () => false,
        getSize: () => ({ width: 32, height: 32 }),
        resize: () => ({ sourcePath: p, resized: true, isEmpty: () => false }),
      }),
      createFromBuffer: (buf: Buffer) => ({
        bufferLength: buf.length,
        isEmpty: () => buf.length === 0,
      }),
    },
    Tray: FakeTray,
  };
});

import {
  computeCloseActionState,
  computeTrayIconState,
  formatTrayTooltip,
  isTraySupportedOnPlatform,
  resolveAppIconPath,
  resolveTrayIconPath,
  shouldShowTrayIcon,
  TrayController,
} from '../electron/tray';
import { invalidateSettingsCache, readSettings } from '../electron/settings';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let prevStateRoot: string | undefined;
let stateDir: string;

beforeEach(() => {
  mockState.trays = [];
  mockState.throwOnCreate = false;
  prevStateRoot = process.env.KITSUNE_STATE_ROOT;
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-tray-state-'));
  process.env.KITSUNE_STATE_ROOT = stateDir;
  invalidateSettingsCache();
});

afterEach(() => {
  invalidateSettingsCache();
  if (prevStateRoot === undefined) delete process.env.KITSUNE_STATE_ROOT;
  else process.env.KITSUNE_STATE_ROOT = prevStateRoot;
  fs.rmSync(stateDir, { recursive: true, force: true });
});

describe('tray pure helpers (electron/tray.ts)', () => {
  it('detects platform tray support accurately', () => {
    expect(isTraySupportedOnPlatform('win32', {})).toBe(true);
    expect(isTraySupportedOnPlatform('darwin', {})).toBe(true);
    expect(isTraySupportedOnPlatform('linux', { DISPLAY: ':0' })).toBe(true);
    expect(isTraySupportedOnPlatform('linux', { WAYLAND_DISPLAY: 'wayland-0' })).toBe(true);
    expect(isTraySupportedOnPlatform('linux', {})).toBe(false);
    expect(isTraySupportedOnPlatform('freebsd', {})).toBe(false);
  });

  it('computes tray visibility and close-action states cleanly', () => {
    expect(shouldShowTrayIcon('auto', 'quit', true, 'win32')).toBe(true);
    expect(shouldShowTrayIcon('show', 'quit', true, 'win32')).toBe(true);
    expect(shouldShowTrayIcon('hide', 'tray', true, 'win32')).toBe(false);
    expect(shouldShowTrayIcon('show', 'tray', false, 'win32')).toBe(false);

    expect(computeTrayIconState('auto', 'quit', true, true)).toEqual({
      preference: 'auto',
      visible: true,
      available: true,
      closeToTray: false,
    });
    expect(computeTrayIconState('hide', 'tray', true, false)).toEqual({
      preference: 'hide',
      visible: false,
      available: true,
      closeToTray: true,
    });

    expect(computeCloseActionState('tray', true, true)).toEqual({
      action: 'tray',
      trayAvailable: true,
      trayHidden: false,
    });
    expect(computeCloseActionState('tray', true, false)).toEqual({
      action: 'tray',
      trayAvailable: true,
      trayHidden: true,
    });
    expect(computeCloseActionState('quit', false, false)).toEqual({
      action: 'quit',
      trayAvailable: false,
      trayHidden: false,
    });
  });

  it('formats tooltips safely and strips control characters', () => {
    expect(formatTrayTooltip(null)).toBe('Kitsune');
    expect(formatTrayTooltip('   ')).toBe('Kitsune');
    expect(formatTrayTooltip('2 个任务\n运行中')).toBe('Kitsune — 2 个任务 运行中');
    const veryLong = 'a'.repeat(200);
    expect(formatTrayTooltip(veryLong).length).toBeLessThanOrEqual(135);
    expect(formatTrayTooltip(veryLong).endsWith('…')).toBe(true);
  });

  it('resolves window and tray icons from assets/ with safe fallback when absent', () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-no-assets-'));
    try {
      expect(resolveAppIconPath([emptyDir], 'win32')).toBeNull();
      expect(resolveTrayIconPath([emptyDir], 'win32')).toBeNull();

      expect(resolveAppIconPath([repoRoot], 'win32')).toBe(path.join(repoRoot, 'assets', 'icon.ico'));
      expect(resolveAppIconPath([repoRoot], 'darwin')).toBe(path.join(repoRoot, 'assets', 'icon.png'));
      expect(resolveTrayIconPath([repoRoot], 'win32')).toBe(path.join(repoRoot, 'assets', 'icon.ico'));
      expect(resolveTrayIconPath([repoRoot], 'darwin')).toBe(path.join(repoRoot, 'assets', 'tray-icon.png'));
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});

describe('TrayController lifecycle & close-to-tray behavior', () => {
  function createMockWindow() {
    let visible = true;
    let minimized = false;
    let focused = false;
    const win = {
      isDestroyed: () => false,
      isVisible: () => visible,
      isMinimized: () => minimized,
      isFocused: () => focused,
      show: vi.fn(() => {
        visible = true;
      }),
      hide: vi.fn(() => {
        visible = false;
        focused = false;
      }),
      restore: vi.fn(() => {
        minimized = false;
      }),
      focus: vi.fn(() => {
        focused = true;
      }),
      setHiddenForTest: () => {
        visible = false;
        minimized = true;
      },
    };
    return win;
  }

  it('creates tray icon on init, updates tooltip, handles click/menu actions, and persists toggles', () => {
    const win = createMockWindow();
    const onQuit = vi.fn();
    const ctrl = new TrayController({
      getWindow: () => win as never,
      ensureWindow: () => win as never,
      onQuitRequested: onQuit,
      roots: [repoRoot],
      platform: 'win32',
    });

    ctrl.init({ trayIcon: 'auto', closeAction: 'quit' });
    expect(mockState.trays.length).toBe(1);
    expect(ctrl.getIconState()).toEqual({
      preference: 'auto',
      visible: true,
      available: true,
      closeToTray: false,
    });
    expect(ctrl.getCloseActionState()).toEqual({
      action: 'quit',
      trayAvailable: true,
      trayHidden: false,
    });
    expect(ctrl.shouldMinimizeOnClose()).toBe(false);

    // Usage updates tooltip cleanly
    ctrl.setUsage({ label: '3 个活跃会话' });
    expect(mockState.trays[0].tooltip).toBe('Kitsune — 3 个活跃会话');
    ctrl.setUsage({ label: null });
    expect(mockState.trays[0].tooltip).toBe('Kitsune');

    // Enable close-to-tray -> persists and activates close interception
    expect(ctrl.setCloseAction('tray')).toEqual({
      action: 'tray',
      trayAvailable: true,
      trayHidden: false,
    });
    expect(ctrl.shouldMinimizeOnClose()).toBe(true);
    expect(readSettings().closeAction).toBe('tray');

    // Click tray icon restores/shows/focuses hidden window
    win.setHiddenForTest();
    mockState.trays[0].emit('click');
    expect(win.restore).toHaveBeenCalledTimes(1);
    expect(win.show).toHaveBeenCalledTimes(1);
    expect(win.focus).toHaveBeenCalledTimes(1);

    // Hiding tray icon destroys tray, reveals hidden window, disables close-to-tray trapping
    win.setHiddenForTest();
    expect(ctrl.setIconPreference('hide')).toEqual({
      preference: 'hide',
      visible: false,
      available: true,
      closeToTray: true,
    });
    expect(mockState.trays[0].destroyed).toBe(true);
    expect(ctrl.shouldMinimizeOnClose()).toBe(false);
    expect(ctrl.getCloseActionState()).toEqual({
      action: 'tray',
      trayAvailable: true,
      trayHidden: true,
    });
    expect(win.show).toHaveBeenCalledTimes(2);
    expect(readSettings().trayIcon).toBe('hide');

    // Re-showing tray icon recreates tray cleanly
    expect(ctrl.setIconPreference('show')).toEqual({
      preference: 'show',
      visible: true,
      available: true,
      closeToTray: true,
    });
    expect(mockState.trays.length).toBe(2);
    expect(ctrl.shouldMinimizeOnClose()).toBe(true);

    // Context menu "退出" invokes onQuitRequested
    const quitItem = mockState.trays[1].menuTemplate.find((m) => m.label === '退出');
    expect(quitItem).toBeDefined();
    quitItem?.click?.();
    expect(onQuit).toHaveBeenCalledTimes(1);

    // Switching closeAction back to 'quit' reveals any hidden window
    win.setHiddenForTest();
    expect(ctrl.setCloseAction('quit')).toEqual({
      action: 'quit',
      trayAvailable: true,
      trayHidden: false,
    });
    expect(win.show).toHaveBeenCalledTimes(3);

    // Invalid inputs are ignored safely
    expect(ctrl.setIconPreference('invalid')).toEqual(ctrl.getIconState());
    expect(ctrl.setCloseAction('invalid')).toEqual(ctrl.getCloseActionState());

    ctrl.destroy();
    expect(mockState.trays[1].destroyed).toBe(true);
  });

  it('degrades gracefully to available=false if OS Tray constructor throws', () => {
    mockState.throwOnCreate = true;
    const win = createMockWindow();
    const ctrl = new TrayController({
      getWindow: () => win as never,
      ensureWindow: () => win as never,
      onQuitRequested: vi.fn(),
      roots: [],
      platform: 'win32',
    });

    ctrl.init({ trayIcon: 'auto', closeAction: 'quit' });
    expect(ctrl.getIconState()).toEqual({
      preference: 'auto',
      visible: false,
      available: false,
      closeToTray: false,
    });
    expect(ctrl.getCloseActionState()).toEqual({
      action: 'quit',
      trayAvailable: false,
      trayHidden: false,
    });
    expect(ctrl.shouldMinimizeOnClose()).toBe(false);
  });
});
