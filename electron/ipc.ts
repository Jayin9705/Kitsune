import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  nativeTheme,
  Notification,
  shell,
  type IpcMainInvokeEvent,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { ALL_JAY_CHANNELS } from '../shared/all-channels';
import { CH } from '../shared/channels';
import { canOpenExternal } from '../shared/network-guard';
import type {
  AccessibilityModeState,
  AppInfo,
  BackendLogDelta,
  CloseActionState,
  PortalSettings,
  RenderModeState,
  ServerInfo,
  ShortcutState,
  TrayIconState,
} from '../shared/types';
import type { UpdateStatus } from '../shared/v122-types';
import { readAgents, vendorInfo } from './agents';
import type { Backend } from './backend';
import { isValidRoomId, postMessage, readLog, readRoomsAsync } from './chat';
import { appRoot, ensureStateDirs, homeDir, portableRoot, projectRoot, resourcesRoot } from './paths';
import { isValidAccelerator, readSettings, writeSettings } from './settings';
import { resolveAppIconPath, type TrayController } from './tray';
import type { PortableUpdater } from './updater';

interface Deps {
  backend: Backend;
  getWindow: () => BrowserWindow | null;
  ensureWindow: () => BrowserWindow;
  tray: TrayController;
  updater?: PortableUpdater;
  ui: 'rebuilt' | 'original';
  productVersion: string;
  renderModeRunning: boolean;
  renderModeEnv: boolean;
  limitedAccessibilityRunning: boolean;
  onBeforeRelaunch?: () => void;
}

const DEFAULT_WINDOW_SHORTCUT = 'Alt+Shift+K';

export const WIN_TITLE_BAR_OVERLAY_HEIGHT = 36;

export function buildTitleBarOverlay(
  theme: PortalSettings['theme'],
  ui: PortalSettings['ui'],
): Electron.TitleBarOverlay {
  if (ui === 'rebuilt') {
    return theme === 'light'
      ? { color: '#00000000', symbolColor: '#1b1b21', height: WIN_TITLE_BAR_OVERLAY_HEIGHT }
      : { color: '#00000000', symbolColor: '#e7e7ea', height: WIN_TITLE_BAR_OVERLAY_HEIGHT };
  }
  return theme === 'light'
    ? { color: '#00000000', symbolColor: '#18181b', height: WIN_TITLE_BAR_OVERLAY_HEIGHT }
    : { color: '#00000000', symbolColor: '#ecebe7', height: WIN_TITLE_BAR_OVERLAY_HEIGHT };
}

let cleanupWindowShortcut: (() => void) | null = null;
const activeNotifications = new Set<Notification>();

type BackendWithDelta = Backend & {
  tailSince?: (sinceSeq?: number) => BackendLogDelta;
};

const registered = new Set<string>();
const registeredOn = new Map<string, (...args: never[]) => void>();

const UNC_PREFIX_RE = /^(\\\\|\/\/)/;

/** Executables, scripts, shortcuts, and OS handlers that `shell.openPath` must never execute. */
const BLOCKED_OPEN_EXTENSIONS = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.lnk',
  '.ps1',
  '.psm1',
  '.psd1',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.mjs',
  '.cjs',
  '.wsf',
  '.wsh',
  '.msi',
  '.msp',
  '.mst',
  '.scr',
  '.com',
  '.pif',
  '.hta',
  '.cpl',
  '.msc',
  '.jar',
  '.reg',
  '.inf',
  '.scf',
  '.url',
  '.appref-ms',
  '.sh',
  '.command',
  '.app',
  '.dmg',
  '.pkg',
  '.dll',
  '.ocx',
  '.sys',
  '.drv',
  '.vb',
  '.py',
  '.pyw',
  '.rb',
  '.pl',
]);

function isSafeLocalAbsolutePath(target: unknown): target is string {
  if (typeof target !== 'string' || target.length === 0) return false;
  if (target.includes('\0')) return false;
  if (UNC_PREFIX_RE.test(target)) return false;
  return path.isAbsolute(target);
}

function tryRealpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function isPathInsideRoot(candidateReal: string, root: string): boolean {
  const rootReal = tryRealpath(root);
  const a = process.platform === 'win32' ? candidateReal.toLowerCase() : candidateReal;
  const b = process.platform === 'win32' ? rootReal.toLowerCase() : rootReal;
  const rel = path.relative(b, a);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function resolveAllowedOpenPath(target: unknown): { ok: true; realPath: string } | { ok: false; reason: string } {
  if (!isSafeLocalAbsolutePath(target)) return { ok: false, reason: 'invalid' };
  let real: string;
  let st: fs.Stats;
  try {
    real = fs.realpathSync(target);
    if (UNC_PREFIX_RE.test(real)) return { ok: false, reason: 'blocked' };
    st = fs.statSync(real);
  } catch {
    return { ok: false, reason: 'invalid' };
  }

  if (st.isDirectory()) {
    return { ok: true, realPath: real };
  }

  if (!st.isFile()) {
    return { ok: false, reason: 'blocked' };
  }

  // Reject Windows Alternate Data Streams (e.g. `file.txt:payload.exe`).
  if (path.basename(real).includes(':')) {
    return { ok: false, reason: 'blocked' };
  }

  const ext = path.extname(real).toLowerCase();
  if (BLOCKED_OPEN_EXTENSIONS.has(ext)) {
    return { ok: false, reason: 'blocked' };
  }
  if (process.platform !== 'win32' && (st.mode & 0o111) !== 0) {
    return { ok: false, reason: 'blocked' };
  }

  const allowedRoots = [homeDir(), projectRoot, portableRoot];
  const insideAllowedRoot = allowedRoots.some((root) => isPathInsideRoot(real, root));
  if (!insideAllowedRoot) {
    return { ok: false, reason: 'blocked' };
  }

  return { ok: true, realPath: real };
}

function safeSend(win: BrowserWindow | null | undefined, channel: string, ...args: unknown[]): void {
  if (!win || win.isDestroyed()) return;
  const wc = win.webContents;
  if (!wc || wc.isDestroyed()) return;
  wc.send(channel, ...args);
}

/**
 * Safe inert return shapes for workbench IPC channels that are disabled or not backed by
 * dedicated native modules (updates, remote/cloud links, tray, screenshot, SSH, etc.).
 * Preserving valid shapes keeps the workbench renderer bootable (e.g. `pushable-auth` /
 * `delegated-auth` return `null` while `vendor/preload.cjs` + `desktop-app` still invoke them).
 */
function buildShapeDefaults(productVersion: string): Record<string, unknown> {
  const upToDate: UpdateStatus = {
    phase: 'up-to-date',
    currentVersion: productVersion,
    canAutoApply: false,
    autoCheckOnStart: true,
    mirrorPrefix: '',
  };
  return {
    'jay:explorer-menu:take-pending': [],
    'jay:explorer-menu:get': { supported: false, on: false },
    'jay:explorer-menu:set': { supported: false, on: false },
    'jay:screen:windows-get': [],
    'jay:screen:windows': [],
    'jay:screen:window-close': false,
    'jay:window:ids': [],
    'jay:window:group-targets': [],
    'jay:window:take-groups': [],
    'jay:window:take-opened-new': false,
    'jay:window:host-tokens': [],
    'jay:window:open-host': false,
    'jay:window:move-group': false,
    'jay:window:zoom-get': 1,
    'jay:window:traffic-lights-place': { zoom: 1, end: 66 },
    'jay:window:close-query': false,
    'jay:window:close-action-get': { action: 'quit', trayAvailable: false, trayHidden: false },
    'jay:window:close-action-set': { action: 'quit', trayAvailable: false, trayHidden: false },
    'jay:tray:icon-get': { preference: 'auto', visible: false, available: false, closeToTray: false },
    'jay:tray:icon-set': { preference: 'auto', visible: false, available: false, closeToTray: false },
    'jay:aux:open': false,
    'jay:window-shortcut:get': { accelerator: null, registered: false, defaultAccelerator: null },
    'jay:window-shortcut:set': { accelerator: null, registered: false, defaultAccelerator: null },
    'jay:shot:start': false,
    'jay:shot:windows': [],
    'jay:shot:shortcut-get': null,
    'jay:shot:shortcut-set': null,
    'jay:shot:finish': false,
    'jay:shot:ocr': { ok: false, reason: 'unsupported' },
    'jay:shot:qr': { ok: false, reason: 'unsupported' },
    'jay:shot:open-url': false,
    'jay:shot:scroll-mode': false,
    'jay:shot:pin-image': null,
    'jay:shot:pin-zoom': 1,
    'jay:render:get-mode': { running: false, pending: false, auto: false, env: true },
    'jay:render:set-mode': { running: false, pending: false, auto: false, env: true },
    'jay:accessibility:get': { running: false, pending: false, pinned: false },
    'jay:accessibility:set': { running: false, pending: false, pinned: false },
    'jay:updates:apply': false,
    'jay:updates:cancel': false,
    'jay:updates:check': upToDate,
    'jay:updates:get-channel': 'stable',
    'jay:updates:open-releases': false,
    'jay:updates:repair': false,
    'jay:updates:set-channel': upToDate,
    'jay:updates:set-membership': false,
    'jay:updates:status': upToDate,
    'jay:install:verify': { manifest: false, dir: '', checked: 0, damaged: [] },
    'jay:island:get': { enabled: false, turns: [] },
    'jay:island:enabled': false,
    'jay:island:state': { turns: [] },
    'jay:browser:download': [],
    'jay:browser:download-action': false,
    'jay:browser:import-sources': { error: 'unsupported' },
    'jay:browser:favicon': null,
    'jay:browser:capture-page': null,
    'jay:browser:grant-file': { error: 'unsupported' },
    'jay:channels:list': [],
    'jay:channels:open': false,
    'jay:channels:close': false,
    'jay:channels:state': {},
    'jay:chat:announce-machine': false,
    'jay:chat:feedback-link': false,
    'jay:chat:machine-link': false,
    'jay:chat:open-link': false,
    'jay:chat:open-machine': false,
    'jay:chat:screen-access': true,
    'jay:clipboard:files': { files: [], tooLarge: [] },
    'jay:clipboard:write-files': false,
    'jay:media:read': null,
    'jay:remote-ssh:list': [],
    'jay:remote-ssh:config-hosts': [],
    'jay:remote-ssh:private-keys': [],
    'jay:remote-ssh:has-public-key': false,
    'jay:remote-ssh:pushable-auth': null,
    'jay:remote-ssh:pushable-relay-mode': null,
    'jay:remote-ssh:delegated-auth': null,
    'jay:remote-ssh:status': {},
    'jay:remote-install:config-hosts': [],
    'jay:remote-install:run': { ok: false, step: 'connect', code: 'unsupported', log: [] },
    'jay:remote-install:enroll-line': { ok: false, reason: 'unsupported' },
    'jay:app-install:list': [],
    'jay:app-install:intents-take': [],
    'jay:app-install:open-window': false,
    'jay:app-install:reveal': false,
    'jay:app-install:install': { ok: false, error: 'unsupported' },
    'jay:app-install:uninstall': false,
    'jay:port-forward:open': { error: 'unsupported' },
    'jay:files:download-url': false,
    'jay:perf:ledger-sample': [],
    'jay:preview:window': false,
    'jay:notify:sound': true,
    'jay:notify:sound-changed': true,
    'jay:turn-island': null,
  };
}

function handle<T>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: never[]) => T | Promise<T>): void {
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, fn as never);
  registered.add(channel);
}

function on(channel: string, fn: (...args: never[]) => void): void {
  const prev = registeredOn.get(channel);
  if (prev) ipcMain.removeListener(channel, prev as never);
  ipcMain.on(channel, fn as never);
  registered.add(channel);
  registeredOn.set(channel, fn);
}

/**
 * Registers the shell's IPC handlers and populates remaining workbench channels with
 * inert safe stubs so invoke()/sendSync() calls always resolve cleanly.
 */
export function registerIpc({
  backend,
  getWindow,
  ensureWindow,
  tray,
  updater,
  ui,
  productVersion,
  renderModeRunning,
  renderModeEnv,
  limitedAccessibilityRunning,
  onBeforeRelaunch,
}: Deps): void {
  // Cleanly remove any previous handlers/listeners registered by this module before re-registering.
  if (cleanupWindowShortcut) {
    cleanupWindowShortcut();
    cleanupWindowShortcut = null;
  }
  for (const ch of registered) {
    ipcMain.removeHandler(ch);
  }
  for (const [ch, listener] of registeredOn) {
    ipcMain.removeListener(ch, listener as never);
  }
  registered.clear();
  registeredOn.clear();

  const shapeDefaults = buildShapeDefaults(productVersion);

  // ------------------------------------------------------------------ app
  const appInfoPayload = (): AppInfo => ({
    name: 'Kitsune',
    version: productVersion,
    isPackaged: app.isPackaged,
    productVersion,
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node ?? '',
    v8: process.versions.v8 ?? '',
    platform: process.platform,
    arch: process.arch,
    appPath: projectRoot,
    home: homeDir(),
    ui,
  });
  handle<AppInfo>(CH.appInfo, () => appInfoPayload());
  // Workbench preload reads app info synchronously at boot.
  on(CH.appInfo, ((event: Electron.IpcMainEvent) => {
    event.returnValue = appInfoPayload();
  }) as never);
  on('jay:internal:is-packaged', ((event: Electron.IpcMainEvent) => {
    event.returnValue = app.isPackaged;
  }) as never);

  let relaunching = false;
  const doRelaunch = async (): Promise<void> => {
    if (relaunching) return;
    relaunching = true;
    try {
      onBeforeRelaunch?.();
    } catch {
      /* ignore teardown errors before relaunch */
    }
    try {
      await backend.stop();
    } catch {
      /* proceed with relaunch even if backend stop reports an error */
    }
    delete process.env.KITSUNE_UI;
    app.relaunch();
    app.exit(0);
  };
  handle(CH.appRelaunch, doRelaunch);
  on(CH.appRelaunch, (() => {
    void doRelaunch().catch(() => {});
  }) as never);

  // ------------------------------------------------------------------ backend
  handle<ServerInfo>(CH.serverGetInfo, () => backend.status());
  handle<ServerInfo>(CH.serverRestart, () => backend.restart());
  handle<ServerInfo>('jay:server:restart-on-port', (_e, port: number) => {
    if (typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535) {
      return backend.restart(port);
    }
    return backend.status();
  });
  handle<string[] | BackendLogDelta>('jay:internal:backend-log', (_e, sinceSeq?: unknown) => {
    if (typeof sinceSeq === 'number' && Number.isFinite(sinceSeq)) {
      const withDelta = backend as BackendWithDelta;
      if (typeof withDelta.tailSince === 'function') {
        return withDelta.tailSince(sinceSeq);
      }
      const lines = backend.tail(400);
      return { seq: lines.length, lines, changed: sinceSeq !== lines.length };
    }
    return backend.tail(400);
  });

  // ------------------------------------------------------------------ window
  const senderWin = (sender?: Electron.WebContents): BrowserWindow | null => {
    const win =
      (sender && !sender.isDestroyed() ? BrowserWindow.fromWebContents(sender) : null) ??
      getWindow();
    return win && !win.isDestroyed() ? win : null;
  };
  const doMinimize = (e: Electron.IpcMainEvent | IpcMainInvokeEvent) => senderWin(e.sender)?.minimize();
  const doClose = (e: Electron.IpcMainEvent | IpcMainInvokeEvent) => senderWin(e.sender)?.close();
  const doToggleFullscreen = (e: Electron.IpcMainEvent | IpcMainInvokeEvent) => {
    const win = senderWin(e.sender);
    if (!win) return false;
    const next = !win.isFullScreen();
    win.setFullScreen(next);
    return next;
  };
  const doSetZoom = (e: Electron.IpcMainEvent | IpcMainInvokeEvent, factor: number) => {
    const win = senderWin(e.sender);
    if (!win || win.webContents.isDestroyed() || typeof factor !== 'number' || !Number.isFinite(factor)) return 1;
    const clamped = Math.min(Math.max(factor, 0.5), 3);
    win.webContents.setZoomFactor(clamped);
    return clamped;
  };

  handle(CH.windowMinimize, doMinimize);
  on(CH.windowMinimize, doMinimize as never);
  handle(CH.windowClose, doClose);
  on(CH.windowClose, doClose as never);
  on(CH.windowZoom, ((e: Electron.IpcMainEvent) => {
    const win = senderWin(e.sender);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  }) as never);
  handle(CH.windowFullscreenToggle, doToggleFullscreen);
  on(CH.windowFullscreenToggle, doToggleFullscreen as never);
  handle(CH.windowFullscreenGet, (e) => senderWin(e.sender)?.isFullScreen() ?? false);
  handle(CH.windowZoomSet, doSetZoom);
  on(CH.windowZoomSet, doSetZoom as never);
  handle(CH.windowZoomGet, (e) => (e.sender && !e.sender.isDestroyed() ? e.sender.getZoomFactor() : 1));
  handle('jay:window:ids', () =>
    BrowserWindow.getAllWindows()
      .filter((w) => !w.isDestroyed())
      .map((w) => w.id),
  );
  on(
    'jay:window:title-bar-overlay-set',
    ((e: Electron.IpcMainEvent, opts: { color?: string; symbolColor?: string; height?: number }) => {
      const win = senderWin(e.sender);
      if (!win || !opts || typeof opts !== 'object') return;
      // Always use fully transparent #00000000 overlay so the actual CSS bar background
      // shows seamlessly behind the native min/max/close buttons in every theme and view.
      const color = '#00000000';
      const symbolColor = typeof opts.symbolColor === 'string' ? opts.symbolColor.trim() : '';
      const height = WIN_TITLE_BAR_OVERLAY_HEIGHT;
      const nextOverlay: Electron.TitleBarOverlayOptions = {
        ...(color ? { color } : {}),
        ...(symbolColor ? { symbolColor } : {}),
        ...(height !== undefined ? { height } : {}),
      };
      if (Object.keys(nextOverlay).length === 0) return;
      try {
        if (typeof win.setTitleBarOverlay === 'function') {
          win.setTitleBarOverlay(nextOverlay);
        }
      } catch {
        /* ignore when window uses standard native chrome */
      }
    }) as never,
  );
  on('jay:window:renderer-mounted', () => {
    console.log('[main] workbench renderer mounted');
  });
  on('jay:window:renderer-painted', () => {
    console.log('[main] workbench renderer painted');
  });
  on('jay:window:renderer-error', ((_e: Electron.IpcMainEvent, message: unknown, stack: unknown) => {
    console.error(
      '[renderer-error]',
      String(message ?? ''),
      typeof stack === 'string' ? stack.split('\n').slice(0, 4).join(' | ') : '',
    );
  }) as never);

  // ------------------------------------------------------------------ edit / notify
  handle('jay:edit:command', (e, cmd: string) => {
    const wc = e.sender;
    if (!wc || wc.isDestroyed()) return false;
    switch (cmd) {
      case 'undo':
        wc.undo();
        return true;
      case 'redo':
        wc.redo();
        return true;
      case 'cut':
        wc.cut();
        return true;
      case 'copy':
        wc.copy();
        return true;
      case 'paste':
        wc.paste();
        return true;
      case 'selectAll':
        wc.selectAll();
        return true;
      default:
        return false;
    }
  });
  handle('jay:notify:sound', () => readSettings().notifySound);
  on('jay:notify:sound-set', ((_e: Electron.IpcMainEvent, enabled: unknown) => {
    if (typeof enabled !== 'boolean') return;
    const next = writeSettings({ notifySound: enabled });
    for (const win of BrowserWindow.getAllWindows()) {
      safeSend(win, 'jay:notify:sound-changed', next.notifySound);
    }
  }) as never);

  let dispatchWorkerKeysCache: { mtimeMs: number; keys: Set<string> } | null = null;
  const isDispatchedWorkerSession = (sessionKey: string | null): boolean => {
    if (!sessionKey) return false;
    try {
      const workersPath = path.join(homeDir(), 'agent-dispatch-workers.json');
      const stat = fs.statSync(workersPath);
      if (!dispatchWorkerKeysCache || dispatchWorkerKeysCache.mtimeMs !== stat.mtimeMs) {
        const raw = JSON.parse(fs.readFileSync(workersPath, 'utf8')) as {
          knownWorkerKeys?: unknown;
          workers?: Array<{ workerSessionKey?: unknown }>;
        };
        const keys = new Set<string>();
        if (Array.isArray(raw?.knownWorkerKeys)) {
          for (const k of raw.knownWorkerKeys) {
            if (typeof k === 'string' && k.trim()) keys.add(k.trim());
          }
        }
        if (Array.isArray(raw?.workers)) {
          for (const w of raw.workers) {
            if (typeof w?.workerSessionKey === 'string' && w.workerSessionKey.trim()) {
              keys.add(w.workerSessionKey.trim());
            }
          }
        }
        dispatchWorkerKeysCache = { mtimeMs: stat.mtimeMs, keys };
      }
      return dispatchWorkerKeysCache.keys.has(sessionKey);
    } catch {
      return false;
    }
  };

  const showDesktopNotification = (payload: unknown): boolean => {
    if (!Notification.isSupported()) return false;
    const obj = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
    const rawTitle = typeof obj.title === 'string' ? obj.title.trim() : '';
    const rawBody = typeof obj.body === 'string' ? obj.body.trim() : '';
    const title = (rawTitle || 'Kitsune').slice(0, 200);
    const body = rawBody.slice(0, 500);
    const sessionKey =
      typeof obj.sessionKey === 'string' && obj.sessionKey.trim().length > 0
        ? obj.sessionKey.trim()
        : null;
    if (isDispatchedWorkerSession(sessionKey)) {
      return false;
    }
    try {
      const iconPath = resolveAppIconPath([appRoot, resourcesRoot]);
      const notification = new Notification({
        title,
        body,
        silent: !readSettings().notifySound,
        ...(iconPath ? { icon: iconPath } : {}),
      });
      activeNotifications.add(notification);
      const release = () => activeNotifications.delete(notification);
      notification.once('close', release);
      notification.once('failed', release);
      notification.once('click', () => {
        release();
        tray.showWindow();
        if (sessionKey) {
          safeSend(getWindow(), 'jay:notify:click', sessionKey);
        }
      });
      notification.show();
      return true;
    } catch {
      return false;
    }
  };
  on('jay:notify:show', ((_e: Electron.IpcMainEvent, payload: unknown) => {
    showDesktopNotification(payload);
  }) as never);
  handle('jay:notify:show', (_e, payload: unknown) => showDesktopNotification(payload));

  // ------------------------------------------------------------------ tray / close action
  handle<TrayIconState>('jay:tray:icon-get', () => tray.getIconState());
  handle<TrayIconState>('jay:tray:icon-set', (_e, pref: unknown) => tray.setIconPreference(pref));
  on('jay:tray:usage', ((_e: Electron.IpcMainEvent, payload: unknown) => {
    tray.setUsage(payload);
  }) as never);
  handle('jay:tray:usage', (_e, payload: unknown) => {
    tray.setUsage(payload);
    return true;
  });
  handle<CloseActionState>('jay:window:close-action-get', () => tray.getCloseActionState());
  handle<CloseActionState>('jay:window:close-action-set', (_e, action: unknown) =>
    tray.setCloseAction(action),
  );

  // ------------------------------------------------------------------ global window shortcut
  let activeWindowShortcut: string | null = null;
  let activeWindowShortcutRegistered = false;

  const unregisterActiveWindowShortcut = (): void => {
    if (activeWindowShortcut && activeWindowShortcutRegistered) {
      try {
        globalShortcut.unregister(activeWindowShortcut);
      } catch {
        /* ignore unregister failure */
      }
    }
    activeWindowShortcutRegistered = false;
  };
  cleanupWindowShortcut = unregisterActiveWindowShortcut;

  const toggleWindowFromShortcut = (): void => {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      if (win.isVisible() && !win.isMinimized() && win.isFocused()) {
        if (tray.isVisible()) win.hide();
        else win.minimize();
        return;
      }
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      return;
    }
    const created = ensureWindow();
    if (!created.isDestroyed()) {
      created.show();
      created.focus();
    }
  };

  const applyWindowShortcut = (rawAccelerator: unknown, persist: boolean): ShortcutState => {
    if (rawAccelerator === null || rawAccelerator === '') {
      unregisterActiveWindowShortcut();
      activeWindowShortcut = null;
      if (persist) writeSettings({ windowShortcut: null });
      return {
        accelerator: null,
        registered: false,
        defaultAccelerator: DEFAULT_WINDOW_SHORTCUT,
      };
    }
    if (!isValidAccelerator(rawAccelerator)) {
      return {
        accelerator: activeWindowShortcut,
        registered: activeWindowShortcutRegistered,
        defaultAccelerator: DEFAULT_WINDOW_SHORTCUT,
      };
    }
    const nextAcc = rawAccelerator.trim();
    unregisterActiveWindowShortcut();
    let ok = false;
    try {
      ok = globalShortcut.register(nextAcc, toggleWindowFromShortcut);
    } catch {
      ok = false;
    }
    activeWindowShortcut = nextAcc;
    activeWindowShortcutRegistered = ok;
    if (persist) writeSettings({ windowShortcut: nextAcc });
    return {
      accelerator: activeWindowShortcut,
      registered: activeWindowShortcutRegistered,
      defaultAccelerator: DEFAULT_WINDOW_SHORTCUT,
    };
  };

  const persistedShortcut = readSettings().windowShortcut;
  if (persistedShortcut) {
    applyWindowShortcut(persistedShortcut, false);
  }

  handle<ShortcutState>('jay:window-shortcut:get', () => ({
    accelerator: activeWindowShortcut,
    registered: activeWindowShortcutRegistered,
    defaultAccelerator: DEFAULT_WINDOW_SHORTCUT,
  }));
  handle<ShortcutState>('jay:window-shortcut:set', (_e, accelerator: unknown) =>
    applyWindowShortcut(accelerator, true),
  );

  // ------------------------------------------------------------------ rendering / accessibility
  handle<RenderModeState>('jay:render:get-mode', () => ({
    running: renderModeRunning,
    pending: readSettings().softwareRender,
    auto: false,
    env: renderModeEnv,
  }));
  handle<RenderModeState>('jay:render:set-mode', (_e, enabled: unknown) => {
    const next = typeof enabled === 'boolean' ? writeSettings({ softwareRender: enabled }) : readSettings();
    return {
      running: renderModeRunning,
      pending: next.softwareRender,
      auto: false,
      env: renderModeEnv,
    };
  });
  handle<AccessibilityModeState>('jay:accessibility:get', () => ({
    running: limitedAccessibilityRunning,
    pending: readSettings().limitedAccessibility,
    pinned: false,
  }));
  handle<AccessibilityModeState>('jay:accessibility:set', (_e, enabled: unknown) => {
    const next =
      typeof enabled === 'boolean' ? writeSettings({ limitedAccessibility: enabled }) : readSettings();
    return {
      running: limitedAccessibilityRunning,
      pending: next.limitedAccessibility,
      pinned: false,
    };
  });

  // ------------------------------------------------------------------ shell / dialogs
  const doOpenExternal = async (_e: Electron.IpcMainEvent | IpcMainInvokeEvent, url: string) => {
    if (!canOpenExternal(url)) return false;
    await shell.openExternal(url.trim());
    return true;
  };
  handle(CH.shellOpenExternal, doOpenExternal);
  on(CH.shellOpenExternal, ((e: Electron.IpcMainEvent, url: string) => {
    void doOpenExternal(e, url).catch((err) => {
      console.warn('[ipc] openExternal failed:', err instanceof Error ? err.message : String(err));
    });
  }) as never);
  handle(CH.shellOpenDroppedPath, async (_e, target: unknown) => {
    const resolved = resolveAllowedOpenPath(target);
    if (!resolved.ok) return resolved.reason;
    return await shell.openPath(resolved.realPath);
  });
  handle(CH.dialogPickFolder, async (e, defaultPath?: string) => {
    const win = senderWin(e.sender);
    const opts: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory'],
      ...(typeof defaultPath === 'string' && defaultPath && isSafeLocalAbsolutePath(defaultPath)
        ? { defaultPath }
        : {}),
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });
  handle(CH.dialogPickFolders, async (e, defaultPath?: string) => {
    const win = senderWin(e.sender);
    const opts: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory', 'multiSelections'],
      ...(typeof defaultPath === 'string' && defaultPath && isSafeLocalAbsolutePath(defaultPath)
        ? { defaultPath }
        : {}),
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return res.canceled ? [] : res.filePaths;
  });
  handle(CH.filesReveal, (_e, target: unknown) => {
    if (!isSafeLocalAbsolutePath(target)) return false;
    let real: string;
    try {
      real = fs.realpathSync(target);
    } catch {
      return false;
    }
    if (UNC_PREFIX_RE.test(real)) return false;
    shell.showItemInFolder(real);
    return true;
  });
  handle(CH.clipboardFilePaths, () => []);

  // ------------------------------------------------------------------ local collaboration layer
  ensureStateDirs();
  handle(CH.chatRooms, () => readRoomsAsync());
  handle(CH.chatLog, (_e, room: unknown, limit?: unknown) =>
    readLog(typeof room === 'string' ? room : '', limit === undefined ? undefined : Number(limit)),
  );
  handle(CH.chatWrite, (_e, input: { room?: unknown; text?: unknown } | null | undefined) => {
    const room = input?.room === undefined ? 'general' : typeof input.room === 'string' ? input.room : '';
    if (!isValidRoomId(room)) throw new Error('invalid room id');
    const text = typeof input?.text === 'string' ? input.text.slice(0, 8000) : '';
    if (!text.trim()) throw new Error('empty message');
    const id = postMessage({ room, text });
    return { id, room, path: `spool/new/${id}.json` };
  });

  // ------------------------------------------------------------------ catalogs / settings
  handle(CH.agentsList, () => readAgents());
  handle(CH.vendorInfo, () => vendorInfo());
  handle(CH.settingsGet, () => readSettings());
  handle(CH.settingsSet, (e, patch: unknown) => {
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
      throw new Error('invalid settings patch');
    }
    const next = writeSettings(patch);
    if (next.theme === 'dark' || next.theme === 'light') {
      nativeTheme.themeSource = next.theme;
      if (process.platform === 'win32' && 'theme' in (patch as Record<string, unknown>)) {
        const win = senderWin(e.sender);
        if (win && typeof win.setTitleBarOverlay === 'function') {
          try {
            win.setTitleBarOverlay(buildTitleBarOverlay(next.theme, ui));
          } catch {
            /* ignore when window uses standard native chrome */
          }
        }
      }
    }
    return next;
  });

  // ------------------------------------------------------------------ updates
  if (updater) {
    handle<UpdateStatus>('jay:updates:check', () => updater.checkForUpdates({ silent: false }));
    handle<UpdateStatus>('jay:updates:status', () => updater.getStatus());
    handle<UpdateStatus>('jay:updates:apply', () => updater.applyUpdate());
    on('jay:updates:apply', (() => {
      void updater.applyUpdate().catch(() => undefined);
    }) as never);
    handle<UpdateStatus>('jay:updates:cancel', () => updater.cancelUpdate());
    on('jay:updates:cancel', (() => {
      updater.cancelUpdate();
    }) as never);
    handle<boolean>('jay:updates:open-releases', () => updater.openReleasesPage());
    on('jay:updates:open-releases', (() => {
      void updater.openReleasesPage().catch(() => undefined);
    }) as never);
    handle<UpdateStatus>('jay:updates:set-membership', (_e, req: unknown) => updater.handleRpc(req));
  }

  // ------------------------------------------------------------------ inert stubs for remaining workbench channels
  let stubbed = 0;
  for (const channel of ALL_JAY_CHANNELS) {
    if (!registered.has(channel)) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => shapeDefaults[channel] ?? null);
      registered.add(channel);
      stubbed += 1;
    }
    if (registeredOn.has(channel)) continue;
    const stubListener = ((event: Electron.IpcMainEvent) => {
      if (event.returnValue === undefined) event.returnValue = null;
    }) as (...args: never[]) => void;
    ipcMain.on(channel, stubListener as never);
    registeredOn.set(channel, stubListener);
  }
  console.log(`[ipc] ${registered.size - stubbed} active handlers, ${stubbed} inert stubs (of ${ALL_JAY_CHANNELS.length} channels)`);
}

export function broadcastServerStatus(info: ServerInfo): void {
  for (const win of BrowserWindow.getAllWindows()) {
    safeSend(win, CH.serverStatus, info);
  }
}

export function broadcastUpdateStatus(status: UpdateStatus): void {
  for (const win of BrowserWindow.getAllWindows()) {
    safeSend(win, 'jay:updates:status', status);
  }
}
