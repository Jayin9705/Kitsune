import { Menu, nativeImage, Tray, type BrowserWindow, type NativeImage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { CloseAction, CloseActionState, TrayIconPreference, TrayIconState } from '../shared/types';
import { appRoot, resourcesRoot } from './paths';
import { writeSettings, type ResolvedPortalSettings } from './settings';

export interface TrayControllerDeps {
  getWindow: () => BrowserWindow | null;
  ensureWindow: () => BrowserWindow;
  onQuitRequested: () => void;
  roots?: string[];
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

/**
 * Returns whether the current platform/session offers a system tray / menu bar host.
 */
export function isTraySupportedOnPlatform(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (platform === 'win32' || platform === 'darwin') return true;
  if (platform === 'linux') {
    return Boolean(
      env.DISPLAY?.trim() ||
        env.WAYLAND_DISPLAY?.trim() ||
        env.XDG_CURRENT_DESKTOP?.trim() ||
        env.DESKTOP_SESSION?.trim(),
    );
  }
  return false;
}

/**
 * Determines whether the tray icon should currently be created and visible.
 * - `'show'`  -> always visible when a tray host is available
 * - `'hide'`  -> never visible
 * - `'auto'`  -> visible on Windows/macOS and supported desktop Linux sessions
 */
export function shouldShowTrayIcon(
  preference: TrayIconPreference,
  _closeAction: CloseAction,
  available: boolean,
  _platform: NodeJS.Platform = process.platform,
): boolean {
  if (!available) return false;
  if (preference === 'show') return true;
  if (preference === 'hide') return false;
  return true;
}

export function computeTrayIconState(
  preference: TrayIconPreference,
  closeAction: CloseAction,
  available: boolean,
  actuallyVisible: boolean,
): TrayIconState {
  return {
    preference,
    visible: available && actuallyVisible,
    available,
    closeToTray: closeAction === 'tray',
  };
}

export function computeCloseActionState(
  action: CloseAction,
  trayAvailable: boolean,
  trayVisible: boolean,
): CloseActionState {
  return {
    action,
    trayAvailable,
    trayHidden: trayAvailable && !trayVisible,
  };
}

/**
 * Formats the tray hover tooltip safely (single-line, bounded length).
 */
export function formatTrayTooltip(label: string | null | undefined): string {
  if (typeof label !== 'string') return 'Kitsune';
  const cleaned = label.replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Kitsune';
  const clipped = cleaned.length > 120 ? cleaned.slice(0, 119) + '…' : cleaned;
  return `Kitsune — ${clipped}`;
}

function firstExistingFile(roots: string[], relCandidates: string[]): string | null {
  const seen = new Set<string>();
  for (const root of roots) {
    if (!root) continue;
    const resolvedRoot = path.resolve(root);
    if (seen.has(resolvedRoot)) continue;
    seen.add(resolvedRoot);
    for (const rel of relCandidates) {
      const candidate = path.join(resolvedRoot, rel);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        /* candidate absent */
      }
    }
  }
  return null;
}

/**
 * Resolves the BrowserWindow icon path (`assets/icon.ico` on Windows, `assets/icon.png` on others)
 * across both dev (`appRoot`) and packaged portable (`resources/app` / `resources`) layouts.
 */
export function resolveAppIconPath(
  roots: string[] = [appRoot, resourcesRoot],
  platform: NodeJS.Platform = process.platform,
): string | null {
  const candidates =
    platform === 'win32'
      ? [
          path.join('assets', 'icon.ico'),
          path.join('assets', 'icon.png'),
          path.join('assets', 'tray-icon.png'),
        ]
      : [
          path.join('assets', 'icon.png'),
          path.join('assets', 'tray-icon.png'),
          path.join('assets', 'icon.ico'),
        ];
  return firstExistingFile(roots, candidates);
}

/**
 * Resolves the system tray icon path across dev and packaged portable layouts.
 */
export function resolveTrayIconPath(
  roots: string[] = [appRoot, resourcesRoot],
  platform: NodeJS.Platform = process.platform,
): string | null {
  const candidates =
    platform === 'win32'
      ? [
          path.join('assets', 'icon.ico'),
          path.join('assets', 'tray-icon.png'),
          path.join('assets', 'icon.png'),
        ]
      : [
          path.join('assets', 'tray-icon.png'),
          path.join('assets', 'icon.png'),
          path.join('assets', 'icon.ico'),
        ];
  return firstExistingFile(roots, candidates);
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

/**
 * Synthesizes a minimal 16x16 Kitsune-amber badge PNG used only when asset files are absent
 * (e.g. during unit tests or before icon assets are generated).
 */
function createFallbackTrayPng(): Buffer {
  const size = 16;
  const rows = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (1 + size * 4);
    rows[rowStart] = 0; // filter: None
    for (let x = 0; x < size; x += 1) {
      const dx = x - 7.5;
      const dy = y - 7.5;
      const dist = Math.hypot(dx, dy);
      const px = rowStart + 1 + x * 4;
      if (dist <= 6.8) {
        rows[px] = 245; // R (#f59e0b)
        rows[px + 1] = 158; // G
        rows[px + 2] = 11; // B
        rows[px + 3] = 255; // A
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(rows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function loadTrayImage(roots: string[], platform: NodeJS.Platform): NativeImage {
  const iconPath = resolveTrayIconPath(roots, platform);
  if (iconPath) {
    try {
      let img = nativeImage.createFromPath(iconPath);
      if (!img.isEmpty()) {
        if (platform === 'darwin') {
          const { width, height } = img.getSize();
          if (width > 22 || height > 22) {
            img = img.resize({ width: 18, height: 18 });
          }
        }
        return img;
      }
    } catch {
      /* fall through to fallback icon */
    }
  }
  return nativeImage.createFromBuffer(createFallbackTrayPng());
}

/**
 * Manages the OS system tray / menu bar icon, tooltip usage status, context menu,
 * and close-to-tray coordination with `BrowserWindow`.
 */
export class TrayController {
  private readonly deps: TrayControllerDeps;
  private readonly platform: NodeJS.Platform;
  private readonly roots: string[];
  private tray: Tray | null = null;
  private preference: TrayIconPreference = 'auto';
  private closeAction: CloseAction = 'quit';
  private available: boolean;
  private usageLabel: string | null = null;

  constructor(deps: TrayControllerDeps) {
    this.deps = deps;
    this.platform = deps.platform ?? process.platform;
    this.roots = deps.roots ?? [appRoot, resourcesRoot];
    this.available = isTraySupportedOnPlatform(this.platform, deps.env ?? process.env);
  }

  init(settings: Pick<ResolvedPortalSettings, 'trayIcon' | 'closeAction'>): void {
    this.preference = settings.trayIcon;
    this.closeAction = settings.closeAction;
    this.syncTray();
  }

  isAvailable(): boolean {
    return this.available;
  }

  isVisible(): boolean {
    return Boolean(this.tray && !this.tray.isDestroyed());
  }

  shouldMinimizeOnClose(): boolean {
    return this.closeAction === 'tray' && this.isVisible();
  }

  showWindow(): void {
    const win = this.deps.getWindow();
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      return;
    }
    const created = this.deps.ensureWindow();
    if (!created.isDestroyed()) {
      created.show();
      created.focus();
    }
  }

  /**
   * Surfaces a window hidden in the tray whenever the tray icon is hidden or close-to-tray
   * is disabled so the user can never be stranded with an unreachable hidden window.
   */
  revealIfHidden(): void {
    const win = this.deps.getWindow();
    if (!win || win.isDestroyed()) return;
    if (!win.isVisible() || win.isMinimized()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  }

  getIconState(): TrayIconState {
    return computeTrayIconState(this.preference, this.closeAction, this.available, this.isVisible());
  }

  setIconPreference(rawPreference: unknown): TrayIconState {
    if (rawPreference !== 'auto' && rawPreference !== 'show' && rawPreference !== 'hide') {
      return this.getIconState();
    }
    this.preference = rawPreference;
    writeSettings({ trayIcon: rawPreference });
    this.syncTray();
    if (!this.isVisible()) {
      this.revealIfHidden();
    }
    return this.getIconState();
  }

  getCloseActionState(): CloseActionState {
    return computeCloseActionState(this.closeAction, this.available, this.isVisible());
  }

  setCloseAction(rawAction: unknown): CloseActionState {
    if (rawAction !== 'quit' && rawAction !== 'tray') {
      return this.getCloseActionState();
    }
    this.closeAction = rawAction;
    writeSettings({ closeAction: rawAction });
    this.syncTray();
    if (rawAction === 'quit') {
      this.revealIfHidden();
    }
    return this.getCloseActionState();
  }

  setUsage(payload: unknown): void {
    let label: string | null = null;
    if (typeof payload === 'string') {
      label = payload;
    } else if (payload && typeof payload === 'object' && 'label' in payload) {
      const candidate = (payload as { label?: unknown }).label;
      if (typeof candidate === 'string') label = candidate;
    }
    this.usageLabel = label;
    if (this.tray && !this.tray.isDestroyed()) {
      this.tray.setToolTip(formatTrayTooltip(this.usageLabel));
    }
  }

  destroy(): void {
    if (!this.tray) return;
    try {
      if (!this.tray.isDestroyed()) {
        this.tray.destroy();
      }
    } catch {
      /* ignore teardown errors */
    } finally {
      this.tray = null;
    }
  }

  private syncTray(): void {
    const wantVisible = shouldShowTrayIcon(this.preference, this.closeAction, this.available, this.platform);
    if (wantVisible) {
      if (this.tray && !this.tray.isDestroyed()) return;
      try {
        const icon = loadTrayImage(this.roots, this.platform);
        const tray = new Tray(icon);
        tray.setToolTip(formatTrayTooltip(this.usageLabel));
        tray.setContextMenu(
          Menu.buildFromTemplate([
            {
              label: '显示 Kitsune',
              click: () => this.showWindow(),
            },
            { type: 'separator' },
            {
              label: '退出',
              click: () => this.deps.onQuitRequested(),
            },
          ]),
        );
        if (this.platform !== 'darwin') {
          tray.on('click', () => this.showWindow());
        }
        tray.on('double-click', () => this.showWindow());
        this.tray = tray;
      } catch (err) {
        console.error('[tray] failed to create system tray icon', err);
        this.available = false;
        this.tray = null;
      }
      return;
    }

    this.destroy();
  }
}
