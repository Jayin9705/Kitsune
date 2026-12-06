import { app, BrowserWindow, Menu, nativeTheme, session, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { CH } from '../shared/channels';
import {
  canOpenExternal,
  isLocalAppRequestAllowed,
  isWebviewRequestAllowed,
} from '../shared/network-guard';
import { Backend } from './backend';
import { broadcastServerStatus, registerIpc } from './ipc';
import {
  defaultPort,
  distDir,
  distElectronDir,
  ensureStateDirs,
  ensurePortableKey,
  ensureSettingJson,
  homeDir,
  projectRoot,
  vendorDir,
} from './paths';
import { readSettings, writeSettings } from './settings';
import type { ServerInfo } from '../shared/types';

const settings = readSettings();
const UI_VARIANT: 'rebuilt' | 'original' = (process.env.KITSUNE_UI as 'rebuilt' | 'original') ?? settings.ui;
const SMOKE = process.env.KITSUNE_SMOKE === '1';
const DEV_URL = process.env.VITE_DEV_SERVER_URL ?? '';
const PRODUCT_VERSION = '0.0.867';

let mainWindow: BrowserWindow | null = null;
const backend = new Backend();
const guardedSessions = new WeakSet<Electron.Session>();

ensureStateDirs();
ensureSettingJson();
ensurePortableKey();

function installSessionAllowlist(sess: Electron.Session, allowFn: (url: string) => boolean): void {
  if (guardedSessions.has(sess)) return;
  guardedSessions.add(sess);
  sess.webRequest.onBeforeRequest((details, callback) => {
    if (!allowFn(details.url)) {
      callback({ cancel: true });
      return;
    }
    callback({});
  });
}

function installNetworkGuards(): void {
  // Strict local-only allowlist for the application renderer session.
  installSessionAllowlist(session.defaultSession, isLocalAppRequestAllowed);
  // Dedicated embedded browser partition only permits standard web schemes.
  installSessionAllowlist(session.fromPartition('persist:jay-browser'), isWebviewRequestAllowed);
  app.on('session-created', (sess) => {
    installSessionAllowlist(sess, isLocalAppRequestAllowed);
  });
}

function installWebContentsGuards(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (canOpenExternal(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    const isAllowedNav = (url: string) =>
      contents.getType() === 'webview' ? isWebviewRequestAllowed(url) : isLocalAppRequestAllowed(url);
    contents.on('will-navigate', (event, url) => {
      if (!isAllowedNav(url)) {
        event.preventDefault();
      }
    });
    contents.on('will-redirect', (event, url) => {
      if (!isAllowedNav(url)) {
        event.preventDefault();
      }
    });
  });
}

function preloadPath(): string {
  // The full workbench UI (ui === 'original') uses vendor/preload.cjs when present;
  // all workbench IPC channels are handled or safely stubbed by ipc.ts.
  if (UI_VARIANT === 'original') {
    const workbenchPreload = path.join(vendorDir, 'preload.cjs');
    if (fs.existsSync(workbenchPreload)) return workbenchPreload;
  }
  return path.join(distElectronDir, 'preload.cjs');
}

function rendererTarget(): { kind: 'url' | 'file'; value: string } {
  if (DEV_URL) return { kind: 'url', value: DEV_URL };
  if (UI_VARIANT === 'original') {
    const workbenchHtml = path.join(vendorDir, 'renderer', 'index.html');
    if (fs.existsSync(workbenchHtml)) return { kind: 'file', value: workbenchHtml };
  }
  return { kind: 'file', value: path.join(distDir, 'index.html') };
}

function isAllowedRendererUrl(url: string): boolean {
  const target = rendererTarget();
  return target.kind === 'url' ? url.startsWith(target.value) : url.startsWith('file://');
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: settings.theme === 'light' ? '#f7f7f8' : '#16161a',
    title: 'Kitsune',
    autoHideMenuBar: process.platform !== 'darwin',
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      webviewTag: true,
    },
  });

  win.once('ready-to-show', () => win.show());
  win.on('enter-full-screen', () => win.webContents.send(CH.windowFullscreenChange, true));
  win.on('leave-full-screen', () => win.webContents.send(CH.windowFullscreenChange, false));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (canOpenExternal(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedRendererUrl(url)) {
      event.preventDefault();
      if (canOpenExternal(url)) void shell.openExternal(url);
    }
  });
  win.webContents.on('will-redirect', (event, url) => {
    if (!isAllowedRendererUrl(url)) {
      event.preventDefault();
    }
  });
  win.on('closed', () => {
    mainWindow = null;
  });

  if (UI_VARIANT === 'original') installWorkbenchFallback(win);

  const target = rendererTarget();
  if (target.kind === 'url') void win.loadURL(target.value);
  else void win.loadFile(target.value);

  win.webContents.on('did-finish-load', () => {
    win.webContents.send(CH.serverStatus, backend.status());
    console.log('[main] did-finish-load', win.webContents.getURL(), JSON.stringify(backend.status().phase));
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
  const timer = setTimeout(() => {
    if (win.isDestroyed()) return;
    win.webContents
      .executeJavaScript(
        `(() => { const text = (document.body.innerText || '').trim(); return { splash: text.length < 120 && /正在启动本地服务|马上就来/.test(text), children: document.getElementById('root')?.childElementCount ?? 0 }; })()`,
        true,
      )
      .then((state: { splash: boolean; children: number }) => {
        if (!state.splash && state.children > 0) return;
        const backendUrl = JSON.stringify(backend.status().url ?? '(未就绪)');
        return win.webContents.executeJavaScript(
          `(() => {
            if (document.getElementById('jay-workbench-fallback')) return 'already';
            const d = document.createElement('div');
            d.id = 'jay-workbench-fallback';
            d.setAttribute('style', 'position:fixed;inset:0;z-index:2147483647;background:#16161a;color:#e8e6e3;' +
              'font:13px/1.7 ui-sans-serif,-apple-system,"PingFang SC",sans-serif;padding:9vh 8vw;overflow:auto');
            d.innerHTML = '<h1 style="margin:0 0 10px;font-size:20px;color:#e8b96a">工作台界面未能挂载</h1>' +
              '<p style="margin:0 0 14px;max-width:760px;color:#c9c7c2">' +
              '工作台渲染层在超时时间内未完成初始化，可能本地后端尚未就绪或存在 IPC 报错。按 Ctrl+Shift+I 可打开开发者工具查看 Console。</p>' +
              '<p style="color:#8f8d88;font-size:12px">后端状态：' + ${backendUrl} + '</p>';
            document.body.appendChild(d);
            return 'injected';
          })()`,
          true,
        );
      })
      .catch(() => undefined);
  }, 15000);
  win.on('closed', () => clearTimeout(timer));
}

function buildMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: '文件',
      submenu: [
        {
          label: '打开状态目录',
          click: () => void shell.openPath(homeDir()),
        },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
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
          label: UI_VARIANT === 'original' ? '切换到轻量控制台并重启' : '切换到完整工作台并重启',
          click: () => {
            writeSettings({ ui: UI_VARIANT === 'original' ? 'rebuilt' : 'original' });
            app.relaunch();
            app.exit(0);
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

async function boot(): Promise<void> {
  nativeTheme.themeSource = settings.theme;
  installNetworkGuards();
  installWebContentsGuards();
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  buildMenu();
  mainWindow = createWindow();
  registerIpc({
    backend,
    getWindow: () => mainWindow,
    ui: UI_VARIANT,
    productVersion: PRODUCT_VERSION,
  });
  backend.on('status', (info: ServerInfo) => broadcastServerStatus(info));

  const preferredPort = process.env.KITSUNE_PORT ? defaultPort() : (settings.port || defaultPort());
  const info = await backend.start(preferredPort);
  // The workbench renderer may subscribe to server status after mount; re-announce briefly.
  for (const delay of [600, 1600, 3200]) {
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(CH.serverStatus, backend.status());
    }, delay);
  }
  console.log(`[main] backend ${info.phase} on ${info.url} (pid ${info.pid}, version ${info.version})`);

  if (SMOKE) await runSmoke(info);
}

/** Headed smoke test: capture the window, print state, exit. Used by `npm run smoke:ui`. */
async function runSmoke(info: ServerInfo): Promise<void> {
  const win = mainWindow;
  if (!win) return;
  if (!win.isVisible()) win.show();
  await new Promise((r) => setTimeout(r, Number(process.env.KITSUNE_SMOKE_WAIT) || 3000));
  try {
    const image = await win.webContents.capturePage();
    const out = path.join(projectRoot, `smoke-window-${UI_VARIANT}.png`);
    fs.writeFileSync(out, image.toPNG());
    console.log('[smoke] screenshot', out, image.getSize());
    console.log('[smoke] title', win.getTitle(), 'url', win.webContents.getURL());
    console.log('[smoke] backend', JSON.stringify(info));
    const probe = await win.webContents.executeJavaScript(
      `({ hasJay: !!window.jay, keys: window.jay ? Object.keys(window.jay) : [], body: document.body.innerText.slice(0, 400) })`,
      true,
    );
    console.log('[smoke] renderer', JSON.stringify(probe).slice(0, 900));
  } catch (err) {
    console.error('[smoke] failed', err);
  } finally {
    await backend.stop();
    app.exit(0);
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(boot).catch((err) => {
    console.error('[main] boot failed', err);
    app.exit(1);
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', () => {
    if (!readSettings().keepBackendOnQuit) void backend.stop();
  });
}
