import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
import { ALL_JAY_CHANNELS } from '../shared/all-channels';
import { CH } from '../shared/channels';
import { canOpenExternal } from '../shared/network-guard';
import type { AppInfo, ServerInfo } from '../shared/types';
import { readAgents, vendorInfo } from './agents';
import type { Backend } from './backend';
import { postMessage, readLog, readRooms } from './chat';
import { homeDir, projectRoot, ensureStateDirs } from './paths';
import { readSettings, writeSettings } from './settings';

interface Deps {
  backend: Backend;
  getWindow: () => BrowserWindow | null;
  ui: 'rebuilt' | 'original';
  productVersion: string;
}

const registered = new Set<string>();
const registeredOn = new Set<string>();

/**
 * Safe inert return shapes for workbench IPC channels that are disabled or not backed by
 * dedicated native modules (updates, remote/cloud links, tray, screenshot, SSH, etc.).
 * Preserving valid shapes keeps the workbench renderer bootable while cloud/update/rental
 * features remain completely inert.
 */
function buildShapeDefaults(productVersion: string): Record<string, unknown> {
  const upToDate = { phase: 'up-to-date', currentVersion: productVersion };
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
    'jay:shot:shortcut-get': { accelerator: null, registered: false, defaultAccelerator: null },
    'jay:shot:shortcut-set': { accelerator: null, registered: false, defaultAccelerator: null },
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
    'jay:browser:grant-file': null,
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
  ipcMain.removeAllListeners(channel);
  ipcMain.on(channel, fn as never);
  registered.add(channel);
  registeredOn.add(channel);
}

/**
 * Registers the shell's IPC handlers and populates remaining workbench channels with
 * inert safe stubs so invoke()/sendSync() calls always resolve cleanly.
 */
export function registerIpc({ backend, getWindow, ui, productVersion }: Deps): void {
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
  const doRelaunch = () => {
    app.relaunch();
    app.exit(0);
  };
  handle(CH.appRelaunch, doRelaunch);
  on(CH.appRelaunch, doRelaunch as never);

  // ------------------------------------------------------------------ backend
  handle<ServerInfo>(CH.serverGetInfo, () => backend.status());
  handle<ServerInfo>(CH.serverRestart, () => backend.restart());
  handle<ServerInfo>('jay:server:restart-on-port', (_e, port: number) => {
    if (typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535) {
      return backend.restart(port);
    }
    return backend.status();
  });
  handle<string[]>('jay:internal:backend-log', () => backend.tail(400));

  // ------------------------------------------------------------------ window
  const senderWin = (sender?: Electron.WebContents) =>
    (sender ? BrowserWindow.fromWebContents(sender) : null) ?? getWindow();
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
    if (!win || typeof factor !== 'number' || !Number.isFinite(factor)) return 1;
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
  handle(CH.windowZoomGet, (e) => e.sender.getZoomFactor());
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
      try {
        if (typeof win.setTitleBarOverlay === 'function') {
          win.setTitleBarOverlay({
            ...(typeof opts.color === 'string' ? { color: opts.color } : {}),
            ...(typeof opts.symbolColor === 'string' ? { symbolColor: opts.symbolColor } : {}),
            ...(typeof opts.height === 'number' && Number.isFinite(opts.height)
              ? { height: Math.round(opts.height) }
              : {}),
          });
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
  let notifySound = true;
  handle('jay:notify:sound', () => notifySound);
  on('jay:notify:sound-set', ((_e: Electron.IpcMainEvent, enabled: unknown) => {
    if (typeof enabled !== 'boolean') return;
    notifySound = enabled;
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('jay:notify:sound-changed', notifySound);
    }
  }) as never);

  // ------------------------------------------------------------------ shell / dialogs
  const doOpenExternal = async (_e: Electron.IpcMainEvent | IpcMainInvokeEvent, url: string) => {
    if (!canOpenExternal(url)) return false;
    await shell.openExternal(url);
    return true;
  };
  handle(CH.shellOpenExternal, doOpenExternal);
  on(CH.shellOpenExternal, doOpenExternal as never);
  handle(CH.shellOpenDroppedPath, async (_e, target: string) => {
    if (typeof target !== 'string' || !target) return 'invalid';
    return await shell.openPath(target);
  });
  handle(CH.dialogPickFolder, async (e, defaultPath?: string) => {
    const win = senderWin(e.sender);
    const opts: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory'],
      ...(typeof defaultPath === 'string' && defaultPath ? { defaultPath } : {}),
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });
  handle(CH.dialogPickFolders, async (e, defaultPath?: string) => {
    const win = senderWin(e.sender);
    const opts: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory', 'multiSelections'],
      ...(typeof defaultPath === 'string' && defaultPath ? { defaultPath } : {}),
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return res.canceled ? [] : res.filePaths;
  });
  handle(CH.filesReveal, (_e, target: string) => {
    if (typeof target !== 'string' || !fs.existsSync(target)) return false;
    shell.showItemInFolder(target);
    return true;
  });
  handle(CH.clipboardFilePaths, () => []);

  // ------------------------------------------------------------------ local collaboration layer
  ensureStateDirs();
  handle(CH.chatRooms, () => readRooms());
  handle(CH.chatLog, (_e, room: string, limit?: number) => readLog(String(room ?? ''), Number(limit) || 200));
  handle(CH.chatWrite, (_e, input: { room: string; text: string }) => {
    const room = String(input?.room ?? 'general');
    const text = String(input?.text ?? '').slice(0, 8000);
    if (!text.trim()) throw new Error('empty message');
    const id = postMessage({ room, text });
    return { id, room, path: `spool/new/${id}.json` };
  });

  // ------------------------------------------------------------------ catalogs / settings
  handle(CH.agentsList, () => readAgents());
  handle(CH.vendorInfo, () => vendorInfo());
  handle(CH.settingsGet, () => readSettings());
  handle(CH.settingsSet, (_e, patch: Record<string, unknown>) => {
    const next = writeSettings(patch ?? {});
    if (next.theme) nativeTheme.themeSource = next.theme;
    return next;
  });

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
    ipcMain.on(channel, (event) => {
      if (event.returnValue === undefined) event.returnValue = null;
    });
  }
  console.log(`[ipc] ${registered.size - stubbed} active handlers, ${stubbed} inert stubs (of ${ALL_JAY_CHANNELS.length} channels)`);
}

export function broadcastServerStatus(info: ServerInfo): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(CH.serverStatus, info);
  }
}
