import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockElectron = vi.hoisted(() => {
  const handles = new Map<string, (...args: unknown[]) => unknown>();
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const nativeTheme = { themeSource: 'system' as 'system' | 'light' | 'dark' };
  const fromWebContents = vi.fn();
  const getAllWindows = vi.fn(() => []);
  return {
    handles,
    listeners,
    nativeTheme,
    fromWebContents,
    getAllWindows,
  };
});

vi.mock('electron', async () => {
  const nodeOs = await import('node:os');
  return {
    app: {
      isPackaged: false,
      getAppPath: () => nodeOs.tmpdir(),
      getPath: () => nodeOs.tmpdir(),
      relaunch: vi.fn(),
      exit: vi.fn(),
    },
    BrowserWindow: {
      fromWebContents: (...args: unknown[]) => mockElectron.fromWebContents(...args),
      getAllWindows: () => mockElectron.getAllWindows(),
    },
    dialog: {
      showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    },
    globalShortcut: {
      register: vi.fn(() => true),
      unregister: vi.fn(),
    },
    ipcMain: {
      handle: (ch: string, fn: (...args: unknown[]) => unknown) => {
        mockElectron.handles.set(ch, fn);
      },
      removeHandler: (ch: string) => {
        mockElectron.handles.delete(ch);
      },
      on: (ch: string, fn: (...args: unknown[]) => void) => {
        const list = mockElectron.listeners.get(ch) ?? [];
        list.push(fn);
        mockElectron.listeners.set(ch, list);
      },
      removeListener: (ch: string, fn: (...args: unknown[]) => void) => {
        const list = mockElectron.listeners.get(ch);
        if (!list) return;
        mockElectron.listeners.set(
          ch,
          list.filter((entry) => entry !== fn),
        );
      },
    },
    Menu: {
      buildFromTemplate: vi.fn(() => ({})),
    },
    nativeImage: {
      createFromPath: vi.fn(() => ({ isEmpty: () => true })),
      createFromBuffer: vi.fn(() => ({ isEmpty: () => true })),
    },
    nativeTheme: mockElectron.nativeTheme,
    Notification: {
      isSupported: () => false,
    },
    shell: {
      openExternal: vi.fn(async () => undefined),
      openPath: vi.fn(async () => ''),
      showItemInFolder: vi.fn(),
    },
    Tray: vi.fn(),
  };
});

import {
  buildTitleBarOverlay,
  registerIpc,
  WIN_TITLE_BAR_OVERLAY_HEIGHT,
} from '../electron/ipc';
import { invalidateSettingsCache } from '../electron/settings';
import { CH } from '../shared/channels';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let prevStateRoot: string | undefined;
let stateDir: string;

beforeEach(() => {
  prevStateRoot = process.env.KITSUNE_STATE_ROOT;
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-v121-chrome-'));
  process.env.KITSUNE_STATE_ROOT = stateDir;
  invalidateSettingsCache();
  mockElectron.handles.clear();
  mockElectron.listeners.clear();
  mockElectron.fromWebContents.mockReset();
  mockElectron.getAllWindows.mockReset();
  mockElectron.getAllWindows.mockReturnValue([]);
  mockElectron.nativeTheme.themeSource = 'system';
});

afterEach(() => {
  invalidateSettingsCache();
  if (prevStateRoot === undefined) delete process.env.KITSUNE_STATE_ROOT;
  else process.env.KITSUNE_STATE_ROOT = prevStateRoot;
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function createFakeWindow() {
  const setTitleBarOverlay = vi.fn();
  const win = {
    id: 1,
    destroyed: false,
    isDestroyed() {
      return this.destroyed;
    },
    webContents: {
      isDestroyed: () => false,
      send: vi.fn(),
    },
    setTitleBarOverlay,
  };
  return { win, setTitleBarOverlay };
}

function registerTestIpc(ui: 'original' | 'rebuilt', fakeWin: ReturnType<typeof createFakeWindow>['win']) {
  const backend = {
    status: () => ({
      phase: 'ready',
      port: 4970,
      url: 'http://127.0.0.1:4970',
      wsUrl: 'ws://127.0.0.1:4970/ws',
      token: null,
      pid: 100,
      version: '1.2.11',
      startedAt: 1,
    }),
    restart: vi.fn(),
    stop: vi.fn(async () => undefined),
    tail: () => [],
  };
  const tray = {
    getIconState: () => ({ preference: 'auto', visible: false, available: false, closeToTray: false }),
    setIconPreference: vi.fn(),
    setUsage: vi.fn(),
    getCloseActionState: () => ({ action: 'quit', trayAvailable: false, trayHidden: false }),
    setCloseAction: vi.fn(),
    isVisible: () => false,
    showWindow: vi.fn(),
  };

  registerIpc({
    backend: backend as never,
    getWindow: () => fakeWin as never,
    ensureWindow: () => fakeWin as never,
    tray: tray as never,
    ui,
    productVersion: '1.2.11',
    renderModeRunning: false,
    renderModeEnv: false,
    limitedAccessibilityRunning: false,
  });
}

describe('v1.2.1 Windows hidden titlebar & Window Controls Overlay', () => {
  it('configures hidden titleBarStyle + titleBarOverlay on win32 in electron/main.ts while preserving icon and title', () => {
    const mainSrc = fs.readFileSync(path.join(root, 'electron', 'main.ts'), 'utf8');

    expect(mainSrc).toContain("const PRODUCT_VERSION = '1.2.11';");
    expect(mainSrc).toContain("process.platform === 'win32'");
    expect(mainSrc).toContain("titleBarStyle: 'hidden' as const");
    expect(mainSrc).toContain('titleBarOverlay: buildTitleBarOverlay(settings.theme, uiVariant)');
    // Taskbar, Alt+Tab, and System Tray icon + title must remain intact.
    expect(mainSrc).toContain("title: 'Kitsune'");
    expect(mainSrc).toContain('...(windowIcon ? { icon: windowIcon } : {})');
    expect(mainSrc).toContain("autoHideMenuBar: process.platform !== 'darwin'");
  });

  it('builds consistent 36px dark/light titleBarOverlay presets for both original and rebuilt UIs', () => {
    expect(WIN_TITLE_BAR_OVERLAY_HEIGHT).toBe(36);
    expect(buildTitleBarOverlay('dark', 'original')).toEqual({
      color: '#212121',
      symbolColor: '#ecebe7',
      height: 36,
    });
    expect(buildTitleBarOverlay('light', 'original')).toEqual({
      color: '#f7f7f8',
      symbolColor: '#18181b',
      height: 36,
    });
    expect(buildTitleBarOverlay('dark', 'rebuilt')).toEqual({
      color: '#1a1b20',
      symbolColor: '#e7e7ea',
      height: 36,
    });
    expect(buildTitleBarOverlay('light', 'rebuilt')).toEqual({
      color: '#f1f1f4',
      symbolColor: '#1b1b21',
      height: 36,
    });
  });

  it('handles jay:window:title-bar-overlay-set cleanly for rgb/hex colors, valid height, invalid input, and destroyed windows', () => {
    const { win, setTitleBarOverlay } = createFakeWindow();
    mockElectron.fromWebContents.mockReturnValue(win);
    registerTestIpc('original', win);

    const listeners = mockElectron.listeners.get('jay:window:title-bar-overlay-set') ?? [];
    expect(listeners.length).toBeGreaterThan(0);
    const emitOverlay = (payload: unknown) => {
      for (const fn of listeners) {
        fn({ sender: win.webContents }, payload);
      }
    };

    // Vendor renderer sends computed rgb(...) strings without height.
    emitOverlay({ color: 'rgb(38, 38, 38)', symbolColor: 'rgb(236, 235, 231)' });
    expect(setTitleBarOverlay).toHaveBeenCalledTimes(1);
    expect(setTitleBarOverlay).toHaveBeenLastCalledWith({
      color: 'rgb(38, 38, 38)',
      symbolColor: 'rgb(236, 235, 231)',
    });

    // Hex colors + decimal height get trimmed/rounded.
    emitOverlay({ color: ' #f7f7f8 ', symbolColor: ' #18181b ', height: 35.6 });
    expect(setTitleBarOverlay).toHaveBeenCalledTimes(2);
    expect(setTitleBarOverlay).toHaveBeenLastCalledWith({
      color: '#f7f7f8',
      symbolColor: '#18181b',
      height: 36,
    });

    // Out-of-range height is omitted while valid color still applies.
    emitOverlay({ color: '#212121', height: 4 });
    expect(setTitleBarOverlay).toHaveBeenCalledTimes(3);
    expect(setTitleBarOverlay).toHaveBeenLastCalledWith({ color: '#212121' });

    // Empty / invalid payloads are ignored without calling setTitleBarOverlay.
    emitOverlay({});
    emitOverlay({ color: '   ', symbolColor: '', height: Number.NaN });
    emitOverlay(null);
    expect(setTitleBarOverlay).toHaveBeenCalledTimes(3);

    // Destroyed windows are skipped safely.
    win.destroyed = true;
    emitOverlay({ color: '#000000', symbolColor: '#ffffff' });
    expect(setTitleBarOverlay).toHaveBeenCalledTimes(3);
  });

  it('syncs nativeTheme and Windows titleBarOverlay on portal:settings:set theme switches without clobbering on port-only edits', () => {
    const { win, setTitleBarOverlay } = createFakeWindow();
    mockElectron.fromWebContents.mockReturnValue(win);
    registerTestIpc('rebuilt', win);

    const setHandler = mockElectron.handles.get(CH.settingsSet);
    expect(setHandler).toBeTypeOf('function');

    // Non-theme patch must not overwrite overlay colors.
    setHandler?.({ sender: win.webContents }, { port: 5050 });
    expect(setTitleBarOverlay).not.toHaveBeenCalled();

    // Theme switch updates nativeTheme and syncs Windows overlay.
    setHandler?.({ sender: win.webContents }, { theme: 'light' });
    expect(mockElectron.nativeTheme.themeSource).toBe('light');
    if (process.platform === 'win32') {
      expect(setTitleBarOverlay).toHaveBeenCalledTimes(1);
      expect(setTitleBarOverlay).toHaveBeenLastCalledWith(buildTitleBarOverlay('light', 'rebuilt'));
    }

    setHandler?.({ sender: win.webContents }, { theme: 'dark' });
    expect(mockElectron.nativeTheme.themeSource).toBe('dark');
    if (process.platform === 'win32') {
      expect(setTitleBarOverlay).toHaveBeenCalledTimes(2);
      expect(setTitleBarOverlay).toHaveBeenLastCalledWith(buildTitleBarOverlay('dark', 'rebuilt'));
    }
  });

  it('provides a WCO-aware top drag strip in rebuilt UI (src/App.tsx & src/styles.css)', () => {
    const appSrc = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(root, 'src', 'styles.css'), 'utf8');

    expect(appSrc).toContain('className="titlebar-drag"');
    expect(cssSrc).toContain('.titlebar-drag');
    expect(cssSrc).toContain('env(titlebar-area-height, 0px)');
    expect(cssSrc).toContain('-webkit-app-region: drag');
  });

  it('keeps tracked product version synced to 1.2.11 across manifest, lockfile, main, and rebuilt UI', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version?: string };
    const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')) as {
      version?: string;
      packages?: Record<string, { version?: string }>;
    };
    expect(pkg.version).toBe('1.2.11');
    expect(lock.version).toBe('1.2.11');
    expect(lock.packages?.['']?.version).toBe('1.2.11');

    expect(fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8')).toContain("?? '1.2.11'");
    expect(fs.readFileSync(path.join(root, 'src', 'lib', 'bridge.ts'), 'utf8')).toContain(
      "productVersion: '1.2.11'",
    );
    expect(fs.readFileSync(path.join(root, 'src', 'pages', 'About.tsx'), 'utf8')).toContain(
      '<span className="mono">1.2.11</span>',
    );
  });
});
