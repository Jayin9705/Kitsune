/** Shared types between the Electron main process, the preload bridge and the renderer. */

export type BackendPhase = 'starting' | 'ready' | 'error' | 'stopped' | 'restarting';

export interface ServerInfo {
  phase: BackendPhase;
  port: number | null;
  url: string | null;
  wsUrl: string | null;
  /** Local API token stored in `<home>/run/local-<port>.token` (mode 0600). */
  token: string | null;
  pid: number | null;
  version: string | null;
  startedAt: number | null;
  defaultPort?: number;
  error?: string;
}

export interface AppInfo {
  name: string;
  version?: string;
  isPackaged?: boolean;
  productVersion: string;
  electron: string;
  chrome: string;
  node: string;
  v8: string;
  platform: NodeJS.Platform | string;
  arch: string;
  appPath: string;
  home: string;
  /** 'rebuilt' = lightweight React dashboard UI, 'original' = full workbench UI. */
  ui: 'rebuilt' | 'original';
}

export interface ChatRoom {
  id: string;
  kind: string;
  title: string;
  lastSeq: number;
  lastActivity: string | null;
  segments: number;
  bytes: number;
}

/** One line of `rooms/<room>/log/<seq>.jsonl` (append-only local event log). */
export interface ChatEvent {
  v?: number;
  seq?: number;
  ts?: string;
  by?: string;
  name?: string;
  via?: string;
  kind?: string;
  text?: string;
  thread?: number;
  reply?: number;
  mentions?: string[];
  card?: { type?: string; [k: string]: unknown };
  [k: string]: unknown;
}

export interface AgentEntry {
  id: string;
  label: string;
  kind?: string;
  bin?: string;
  binEnv?: string;
  npmPackage?: string;
  upstreamBaseURL?: string;
  baseUrlEnv?: string;
  authTokenEnv?: string;
  protocol?: string;
  install?: Record<string, unknown>;
  [k: string]: unknown;
}

export interface VendorInfo {
  present: boolean;
  vendorDir: string;
  backend: { file: string; bytes: number; sha256?: string } | null;
  renderer: { file: string; bytes: number } | null;
  originalPreload: { file: string; bytes: number } | null;
  agents: number;
}

export type TrayIconPreference = 'auto' | 'show' | 'hide';
export type CloseAction = 'quit' | 'tray';

export interface TrayIconState {
  preference: TrayIconPreference;
  visible: boolean;
  available: boolean;
  closeToTray: boolean;
}

export interface CloseActionState {
  action: CloseAction;
  trayAvailable: boolean;
  trayHidden: boolean;
}

export interface ShortcutState {
  accelerator: string | null;
  registered: boolean;
  defaultAccelerator: string | null;
}

export interface RenderModeState {
  running: boolean;
  pending: boolean;
  auto: boolean;
  env: boolean;
}

export interface AccessibilityModeState {
  running: boolean;
  pending: boolean;
  pinned: boolean;
}

export interface PortalSettings {
  theme: 'dark' | 'light';
  ui: 'rebuilt' | 'original';
  port: number;
  keepBackendOnQuit: boolean;
  trayIcon?: TrayIconPreference;
  closeAction?: CloseAction;
  windowShortcut?: string | null;
  softwareRender?: boolean;
  limitedAccessibility?: boolean;
  notifySound?: boolean;
}

/** Cursor-based backend log snapshot returned when `sinceSeq` is supplied. */
export interface BackendLogDelta {
  seq: number;
  lines: string[];
  changed: boolean;
}
