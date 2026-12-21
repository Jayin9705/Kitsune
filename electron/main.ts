import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeTheme, powerSaveBlocker, session, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CH } from '../shared/channels';
import {
  canOpenExternal,
  isLocalAppRequestAllowed,
  isWebviewRequestAllowed,
} from '../shared/network-guard';
import { Backend, isValidPort } from './backend';
import { broadcastServerStatus, broadcastUpdateStatus, buildTitleBarOverlay, registerIpc } from './ipc';
import {
  appRoot,
  defaultPort,
  distDir,
  distElectronDir,
  ensurePortableKey,
  ensureSettingJson,
  ensureStateDirs,
  homeDir,
  projectRoot,
  resourcesRoot,
  vendorDir,
} from './paths';
import { readSettings, writeSettings, type ResolvedPortalSettings } from './settings';
import { ShellBridge } from './shell-bridge';
import { resolveAppIconPath, TrayController } from './tray';
import { PortableUpdater } from './updater';
import type { PortalSettings, ServerInfo } from '../shared/types';

const SMOKE = process.env.KITSUNE_SMOKE === '1';
const DEV_URL = process.env.VITE_DEV_SERVER_URL ?? '';
const PRODUCT_VERSION = '1.2.11';
const WEBVIEW_PARTITION = 'persist:jay-browser';

let uiVariant: 'rebuilt' | 'original' = 'original';
let mainWindow: BrowserWindow | null = null;
let rendererMounted = false;
let quitting = false;
let relaunching = false;
let fallbackTimer: NodeJS.Timeout | null = null;
let softwareRenderEnv = false;
let softwareRenderRunning = false;
let limitedAccessibilityRunning = false;
let updater: PortableUpdater | null = null;
let startupUpdateCheckScheduled = false;

const shellBridge = new ShellBridge({
  powerSaveBlocker,
  isReady: () => app.isReady(),
  openExternal: async (url) => {
    await shell.openExternal(url.trim());
  },
  getUpdateStatus: () => updater?.getStatus() ?? { phase: 'idle' },
  log: (msg) => console.warn(msg),
});

const backend = new Backend({
  getExtraEnv: () => shellBridge.getEnv(),
});
const guardedSessions = new WeakSet<Electron.Session>();
const bootBroadcastTimers = new Set<NodeJS.Timeout>();

const trayController = new TrayController({
  getWindow: () => mainWindow,
  ensureWindow: () => ensureWindow(),
  onQuitRequested: () => requestQuit(),
});

function resolveUiVariant(fallback: 'rebuilt' | 'original'): 'rebuilt' | 'original' {
  const raw = process.env.KITSUNE_UI?.trim();
  if (raw === 'rebuilt' || raw === 'original') return raw;
  return fallback;
}

function safeSend(win: BrowserWindow | null, channel: string, ...args: unknown[]): void {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  try {
    win.webContents.send(channel, ...args);
  } catch {
    /* window destroyed mid-dispatch */
  }
}

function clearBootBroadcastTimers(): void {
  for (const timer of bootBroadcastTimers) {
    clearTimeout(timer);
  }
  bootBroadcastTimers.clear();
}

function clearFallbackTimer(): void {
  if (fallbackTimer) {
    clearTimeout(fallbackTimer);
    fallbackTimer = null;
  }
}

function cleanupShellResources(): void {
  clearBootBroadcastTimers();
  clearFallbackTimer();
  updater?.dispose();
  shellBridge.dispose();
  try {
    if (app.isReady()) globalShortcut.unregisterAll();
  } catch {
    /* ignore globalShortcut cleanup failure */
  }
  trayController.destroy();
}

function requestQuit(forceStopBackend = false): void {
  if (quitting || relaunching) return;
  quitting = true;
  cleanupShellResources();
  if (!forceStopBackend && readSettings().keepBackendOnQuit) {
    app.exit(0);
    return;
  }
  void backend
    .stop()
    .catch(() => undefined)
    .finally(() => {
      app.exit(0);
    });
}

function ensureWindow(): BrowserWindow {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
  return createWindow(readSettings());
}

function installSessionGuards(sess: Electron.Session, allowFn: (url: string) => boolean): void {
  if (guardedSessions.has(sess)) return;
  guardedSessions.add(sess);
  sess.webRequest.onBeforeRequest((details, callback) => {
    if (!allowFn(details.url)) {
      callback({ cancel: true });
      return;
    }
    callback({});
  });
  sess.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  if (typeof sess.setPermissionCheckHandler === 'function') {
    sess.setPermissionCheckHandler(() => false);
  }
}

function installNetworkGuards(): void {
  // Strict local-only allowlist + permission denial for the main application session.
  installSessionGuards(session.defaultSession, isLocalAppRequestAllowed);
  // Dedicated embedded browser partition only permits safe non-loopback web requests and denies permissions.
  installSessionGuards(session.fromPartition(WEBVIEW_PARTITION), isWebviewRequestAllowed);
  // Any dynamically created session defaults to local-only + permission denial.
  app.on('session-created', (sess) => {
    installSessionGuards(sess, isLocalAppRequestAllowed);
  });
}

function isPathInside(rootDir: string, candidatePath: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  if (process.platform === 'win32') {
    const rootLower = resolvedRoot.toLowerCase();
    const candLower = resolvedCandidate.toLowerCase();
    if (candLower === rootLower) return true;
    const prefix = rootLower.endsWith(path.sep) ? rootLower : rootLower + path.sep;
    return candLower.startsWith(prefix);
  }
  const rel = path.relative(resolvedRoot, resolvedCandidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function preloadPath(): string {
  // The full workbench UI (ui === 'original') uses vendor/preload.cjs when present;
  // all workbench IPC channels are handled or safely stubbed by ipc.ts.
  if (uiVariant === 'original') {
    const workbenchPreload = path.join(vendorDir, 'preload.cjs');
    if (fs.existsSync(workbenchPreload)) return workbenchPreload;
  }
  return path.join(distElectronDir, 'preload.cjs');
}

function rendererTarget(): { kind: 'url' | 'file'; value: string } {
  if (DEV_URL) return { kind: 'url', value: DEV_URL };
  if (uiVariant === 'original') {
    const workbenchHtml = path.join(vendorDir, 'renderer', 'index.html');
    if (fs.existsSync(workbenchHtml)) return { kind: 'file', value: workbenchHtml };
  }
  return { kind: 'file', value: path.join(distDir, 'index.html') };
}

function isAllowedRendererUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  const target = rendererTarget();
  if (target.kind === 'url') {
    try {
      const expected = new URL(target.value);
      return parsed.origin === expected.origin;
    } catch {
      return false;
    }
  }
  if (parsed.protocol !== 'file:') return false;
  const host = parsed.hostname.toLowerCase();
  if (host !== '' && host !== 'localhost') return false;
  let filePath: string;
  try {
    filePath = fileURLToPath(parsed);
  } catch {
    return false;
  }
  const allowedRoots = [distDir, path.join(vendorDir, 'renderer')];
  return allowedRoots.some((root) => isPathInside(root, filePath));
}

function isAllowedSubframeUrl(rawUrl: string): boolean {
  if (rawUrl === 'about:blank' || rawUrl === 'about:srcdoc') return true;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

function installWebContentsGuards(): void {
  app.on('web-contents-created', (_event, contents) => {
    const isMainContents = () =>
      Boolean(mainWindow && !mainWindow.isDestroyed() && contents === mainWindow.webContents);

    // Harden any attached <webview>: strip preload, force sandbox/isolation, pin partition.
    contents.on('will-attach-webview', (event, webPreferences, params) => {
      delete webPreferences.preload;
      webPreferences.nodeIntegration = false;
      webPreferences.nodeIntegrationInSubFrames = false;
      webPreferences.contextIsolation = true;
      webPreferences.sandbox = true;
      webPreferences.webSecurity = true;
      webPreferences.allowRunningInsecureContent = false;
      params.partition = WEBVIEW_PARTITION;

      const src = typeof params.src === 'string' ? params.src.trim() : '';
      if (src && src !== 'about:blank' && !isWebviewRequestAllowed(src)) {
        event.preventDefault();
      }
    });

    // Only allow external link opening from the main application window, never untrusted <webview>s.
    contents.setWindowOpenHandler(({ url }) => {
      if (isMainContents() && canOpenExternal(url)) {
        void shell.openExternal(url.trim()).catch((err) => {
          console.warn('[main] openExternal failed:', err instanceof Error ? err.message : String(err));
        });
      }
      return { action: 'deny' };
    });

    contents.on('will-navigate', (event, url) => {
      if (contents.getType() === 'webview') {
        if (!isWebviewRequestAllowed(url)) event.preventDefault();
        return;
      }
      if (isMainContents()) {
        if (!isAllowedRendererUrl(url)) {
          event.preventDefault();
          if (canOpenExternal(url)) {
            void shell.openExternal(url.trim()).catch((err) => {
              console.warn('[main] openExternal failed:', err instanceof Error ? err.message : String(err));
            });
          }
        }
        return;
      }
      if (!isLocalAppRequestAllowed(url)) {
        event.preventDefault();
      }
    });

    contents.on('will-frame-navigate', (event) => {
      if (contents.getType() === 'webview') return;
      if (!isMainContents() || event.isMainFrame) return;
      const targetUrl = typeof event.url === 'string' ? event.url : '';
      if (!isAllowedSubframeUrl(targetUrl)) {
        event.preventDefault();
      }
    });

    contents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
      const targetUrl = typeof url === 'string' && url ? url : event.url;
      const mainFrame = typeof isMainFrame === 'boolean' ? isMainFrame : event.isMainFrame;
      if (contents.getType() === 'webview') {
        if (!isWebviewRequestAllowed(targetUrl)) event.preventDefault();
        return;
      }
      if (isMainContents()) {
        if (!mainFrame) {
          if (!isAllowedSubframeUrl(targetUrl)) event.preventDefault();
          return;
        }
        if (!isAllowedRendererUrl(targetUrl)) event.preventDefault();
        return;
      }
      if (!isLocalAppRequestAllowed(targetUrl)) {
        event.preventDefault();
      }
    });
  });
}

function createWindow(settings: PortalSettings): BrowserWindow {
  const windowIcon = resolveAppIconPath([appRoot, resourcesRoot]);
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: settings.theme === 'light' ? '#f7f7f8' : '#16161a',
    title: 'Kitsune',
    ...(windowIcon ? { icon: windowIcon } : {}),
    autoHideMenuBar: process.platform !== 'darwin',
    ...(process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: buildTitleBarOverlay(settings.theme, uiVariant),
        }
      : {}),
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      webviewTag: true,
    },
  });

  // Bind mainWindow before loadURL/loadFile so web-contents-created navigation guards recognize it.
  mainWindow = win;
  rendererMounted = false;

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
    if (!SMOKE && !startupUpdateCheckScheduled) {
      startupUpdateCheckScheduled = true;
      updater?.scheduleStartupCheck();
    }
  });
  win.on('enter-full-screen', () => safeSend(win, CH.windowFullscreenChange, true));
  win.on('leave-full-screen', () => safeSend(win, CH.windowFullscreenChange, false));
  win.on('close', (event) => {
    if (!quitting && !relaunching && trayController.shouldMinimizeOnClose()) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => {
    clearBootBroadcastTimers();
    clearFallbackTimer();
    if (mainWindow === win) mainWindow = null;
  });

  if (uiVariant === 'original') installWorkbenchFallback(win);

  const target = rendererTarget();
  if (target.kind === 'url') void win.loadURL(target.value);
  else void win.loadFile(target.value);

  win.webContents.on('did-finish-load', () => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    const status = backend.status();
    safeSend(win, CH.serverStatus, status);
    if (updater) safeSend(win, 'jay:updates:status', updater.getStatus());
    if (uiVariant === 'rebuilt' && status.phase === 'ready') {
      rendererMounted = true;
      clearBootBroadcastTimers();
    }
    console.log('[main] did-finish-load', win.webContents.getURL(), JSON.stringify(status.phase));
  });

  if (SMOKE || DEV_URL) {
    win.webContents.on('console-message', (...args: unknown[]) => {
      console.log('[renderer]', JSON.stringify(args.slice(1)).slice(0, 600));
    });
    win.webContents.on('render-process-gone', (_e, details) => console.log('[renderer] gone', JSON.stringify(details)));
    win.webContents.on('preload-error', (_e, preloadPathValue, error) =>
      console.log('[preload] error', preloadPathValue, error?.message),
    );
    win.webContents.on('page-title-updated', (_e, title) => console.log('[main] title →', title));
  }
  return win;
}

/**
 * Safety notice if the workbench renderer stays unmounted past 15s (e.g., backend failed to boot).
 */
function installWorkbenchFallback(win: BrowserWindow): void {
  clearFallbackTimer();
  fallbackTimer = setTimeout(() => {
    fallbackTimer = null;
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents
      .executeJavaScript(
        `(() => {
          const text = (document.body?.innerText || '').trim();
          return {
            splash: text.length < 120 && /正在启动本地服务|马上就来/.test(text),
            children: document.getElementById('root')?.childElementCount ?? 0,
          };
        })()`,
        true,
      )
      .then((state: { splash: boolean; children: number }) => {
        if (win.isDestroyed() || win.webContents.isDestroyed()) return;
        if (!state.splash && state.children > 0) return;
        const backendUrl = JSON.stringify(backend.status().url ?? '(未就绪)');
        return win.webContents.executeJavaScript(
          `(() => {
            if (!document.body || document.getElementById('jay-workbench-fallback')) return 'already';
            const d = document.createElement('div');
            d.id = 'jay-workbench-fallback';
            d.setAttribute('style', 'position:fixed;inset:0;z-index:2147483647;background:#16161a;color:#e8e6e3;' +
              'font:13px/1.7 ui-sans-serif,-apple-system,"PingFang SC",sans-serif;padding:9vh 8vw;overflow:auto');
            const h1 = document.createElement('h1');
            h1.setAttribute('style', 'margin:0 0 10px;font-size:20px;color:#e8b96a');
            h1.textContent = '工作台界面未能挂载';
            const p1 = document.createElement('p');
            p1.setAttribute('style', 'margin:0 0 14px;max-width:760px;color:#c9c7c2');
            p1.textContent = '工作台渲染层在超时时间内未完成初始化，可能本地后端尚未就绪或存在 IPC 报错。按 Ctrl+Shift+I 可打开开发者工具查看 Console。';
            const p2 = document.createElement('p');
            p2.setAttribute('style', 'color:#8f8d88;font-size:12px');
            p2.textContent = '后端状态：' + ${backendUrl};
            d.append(h1, p1, p2);
            document.body.appendChild(d);
            return 'injected';
          })()`,
          true,
        );
      })
      .catch(() => undefined);
  }, 15_000);
}

async function switchUiAndRelaunch(nextUi: 'rebuilt' | 'original'): Promise<void> {
  if (relaunching) return;
  relaunching = true;
  cleanupShellResources();
  writeSettings({ ui: nextUi });
  delete process.env.KITSUNE_UI;
  try {
    await backend.stop();
  } catch {
    /* best-effort backend stop before relaunch */
  }
  app.relaunch();
  app.exit(0);
}

function buildMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: '文件',
      submenu: [
        {
          label: '打开状态目录',
          click: () => void shell.openPath(homeDir()).catch(() => undefined),
        },
        { type: 'separator' },
        {
          label: '退出',
          accelerator: 'CmdOrCtrl+Q',
          click: () => requestQuit(),
        },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'forceReload', label: '强制重载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        {
          label: uiVariant === 'original' ? '切换到轻量控制台并重启' : '切换到完整工作台并重启',
          click: () => {
            void switchUiAndRelaunch(uiVariant === 'original' ? 'rebuilt' : 'original');
          },
        },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '后端',
      submenu: [
        {
          label: '重启后端',
          click: () => {
            void backend.restart();
          },
        },
        {
          label: '查看后端日志',
          click: () => {
            const log = path.join(homeDir(), 'logs', 'rebuilt-backend.log');
            if (fs.existsSync(log)) shell.showItemInFolder(log);
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function scheduleBootStatusBroadcasts(): void {
  clearBootBroadcastTimers();
  if (rendererMounted) return;
  for (const delay of [600, 1600, 3200]) {
    const timer = setTimeout(() => {
      bootBroadcastTimers.delete(timer);
      if (rendererMounted) return;
      safeSend(mainWindow, CH.serverStatus, backend.status());
    }, delay);
    bootBroadcastTimers.add(timer);
  }
}

async function boot(
  settings: ResolvedPortalSettings,
  backendStartPromise: Promise<ServerInfo>,
): Promise<void> {
  shellBridge.markReady();
  nativeTheme.themeSource = settings.theme === 'light' ? 'light' : 'dark';
  installNetworkGuards();
  installWebContentsGuards();
  buildMenu();
  trayController.init(settings);

  updater = new PortableUpdater({
    currentVersion: PRODUCT_VERSION,
    homeDir: homeDir(),
    isPackaged: app.isPackaged,
    exePath: process.execPath,
    onStatus: (status) => {
      const wins = BrowserWindow.getAllWindows();
      if (wins.length > 0) {
        broadcastUpdateStatus(status);
      } else {
        safeSend(mainWindow, 'jay:updates:status', status);
      }
    },
    onPrepareQuit: () => requestQuit(true),
  });

  // Register IPC before creating BrowserWindow so preload sendSync calls never race.
  registerIpc({
    backend,
    getWindow: () => mainWindow,
    ensureWindow: () => ensureWindow(),
    tray: trayController,
    updater,
    ui: uiVariant,
    productVersion: PRODUCT_VERSION,
    renderModeRunning: softwareRenderRunning,
    renderModeEnv: softwareRenderEnv,
    limitedAccessibilityRunning,
    onBeforeRelaunch: () => {
      relaunching = true;
      cleanupShellResources();
    },
  });

  // Cancel fallback broadcasts and mount timeout as soon as the workbench renderer mounts.
  ipcMain.on('jay:window:renderer-mounted', () => {
    rendererMounted = true;
    clearBootBroadcastTimers();
    clearFallbackTimer();
    safeSend(mainWindow, CH.serverStatus, backend.status());
    if (updater) safeSend(mainWindow, 'jay:updates:status', updater.getStatus());
  });

  backend.on('status', (info: ServerInfo) => broadcastServerStatus(info));

  createWindow(settings);

  const info = await backendStartPromise;
  broadcastServerStatus(info);
  if (!rendererMounted) {
    scheduleBootStatusBroadcasts();
  }
  console.log(`[main] backend ${info.phase} on ${info.url} (pid ${info.pid}, version ${info.version})`);

  if (SMOKE) await runSmoke(info);
}

/** Headed smoke test: capture the window, print state, exit. Used by `npm run smoke:ui`. */
async function runSmoke(info: ServerInfo): Promise<void> {
  const win = mainWindow;
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  if (!win.isVisible()) win.show();
  await new Promise((r) => setTimeout(r, Number(process.env.KITSUNE_SMOKE_WAIT) || 3000));
  try {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    const image = await win.webContents.capturePage();
    const out = path.join(projectRoot, `smoke-window-${uiVariant}.png`);
    fs.writeFileSync(out, image.toPNG());
    console.log('[smoke] screenshot', out, image.getSize());
    console.log('[smoke] title', win.getTitle(), 'url', win.webContents.getURL());
    console.log('[smoke] backend', JSON.stringify(info));
    const probe = await win.webContents.executeJavaScript(
      `({ hasJay: !!window.jay, keys: window.jay ? Object.keys(window.jay) : [], body: (document.body?.innerText || '').slice(0, 400) })`,
      true,
    );
    console.log('[smoke] renderer', JSON.stringify(probe).slice(0, 900));
  } catch (err) {
    console.error('[smoke] failed', err);
  } finally {
    cleanupShellResources();
    await backend.stop();
    app.exit(0);
  }
}

// Acquire single-instance lock BEFORE any state directory, settings, or key I/O.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  ensureStateDirs();
  ensureSettingJson();
  ensurePortableKey();
  const initialSettings = readSettings();
  uiVariant = resolveUiVariant(initialSettings.ui);

  // Apply startup rendering & accessibility flags BEFORE app.whenReady().
  softwareRenderEnv = process.env.KITSUNE_SOFTWARE_RENDER === '1';
  softwareRenderRunning = softwareRenderEnv || initialSettings.softwareRender;
  if (softwareRenderRunning) {
    app.disableHardwareAcceleration();
  }
  limitedAccessibilityRunning = initialSettings.limitedAccessibility;
  if (limitedAccessibilityRunning) {
    app.commandLine.appendSwitch('force-renderer-accessibility', 'basic');
  }

  // Kick off local ShellBridge (powerSaveBlocker / openUrl) + backend boot immediately so V8 module load overlaps Chromium initialization.
  const preferredPort = process.env.KITSUNE_PORT
    ? defaultPort()
    : (isValidPort(initialSettings.port) ? initialSettings.port : defaultPort());
  const backendStartPromise = shellBridge
    .start()
    .catch((err) => {
      console.warn('[main] shellBridge failed to start:', err instanceof Error ? err.message : String(err));
    })
    .then(() => backend.start(preferredPort));

  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.focus();
    } else if (app.isReady()) {
      createWindow(readSettings());
    }
  });

  app.on('activate', () => {
    if (!app.isReady()) return;
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow(readSettings());
    } else {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady()
    .then(() => boot(initialSettings, backendStartPromise))
    .catch(async (err) => {
      console.error('[main] boot failed', err);
      cleanupShellResources();
      try {
        await backend.stop();
      } catch {
        /* ignore cleanup failure */
      }
      app.exit(1);
    });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', (event) => {
    cleanupShellResources();
    if (quitting || relaunching) return;
    quitting = true;
    if (readSettings().keepBackendOnQuit) return;
    event.preventDefault();
    void backend
      .stop()
      .catch(() => undefined)
      .finally(() => {
        app.exit(0);
      });
  });
}
