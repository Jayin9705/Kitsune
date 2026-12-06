import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { CH } from '../shared/channels';
import type {
  AgentEntry,
  AppInfo,
  ChatEvent,
  ChatRoom,
  PortalSettings,
  ServerInfo,
  VendorInfo,
} from '../shared/types';

/**
 * `window.jay` — sandboxed preload bridge exposing local backend control, window controls,
 * file dialogs, local file-based chat readers/writer, agent catalog, and shell settings.
 */

export interface BackendLogDelta {
  seq: number;
  lines: string[];
  changed: boolean;
}

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: unknown, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener as never);
  return () => ipcRenderer.removeListener(channel, listener as never);
}

const IS_PACKAGED: boolean = (() => {
  try {
    return ipcRenderer.sendSync('jay:internal:is-packaged') === true;
  } catch {
    return false;
  }
})();

const api = {
  platform: process.platform,
  isPackaged: IS_PACKAGED,

  // ---------------------------------------------------------------- app / backend
  app: {
    info: (): Promise<AppInfo> => ipcRenderer.invoke(CH.appInfo),
    relaunch: (): Promise<void> => ipcRenderer.invoke(CH.appRelaunch),
  },
  getServerInfo: (): Promise<ServerInfo> => ipcRenderer.invoke(CH.serverGetInfo),
  onServerStatus: (cb: (info: ServerInfo) => void) => subscribe<ServerInfo>(CH.serverStatus, cb),
  restartServer: (): Promise<ServerInfo> => ipcRenderer.invoke(CH.serverRestart),
  getBackendLog: (): Promise<string[]> => ipcRenderer.invoke('jay:internal:backend-log'),
  getBackendLogDelta: (sinceSeq: number): Promise<BackendLogDelta> =>
    ipcRenderer.invoke('jay:internal:backend-log', sinceSeq),

  // ---------------------------------------------------------------- window
  window: {
    minimize: (): Promise<void> => ipcRenderer.invoke(CH.windowMinimize),
    close: (): Promise<void> => ipcRenderer.invoke(CH.windowClose),
    toggleFullScreen: (): Promise<boolean> => ipcRenderer.invoke(CH.windowFullscreenToggle),
    isFullScreen: (): Promise<boolean> => ipcRenderer.invoke(CH.windowFullscreenGet),
    onFullScreenChange: (cb: (on: boolean) => void) => subscribe<boolean>(CH.windowFullscreenChange, cb),
    setZoom: (factor: number): Promise<number> => ipcRenderer.invoke(CH.windowZoomSet, factor),
    getZoom: async (): Promise<number> => {
      const v = (await ipcRenderer.invoke(CH.windowZoomGet)) as number | { zoom?: number } | null;
      return typeof v === 'number' ? v : (v?.zoom ?? 1);
    },
  },

  // ---------------------------------------------------------------- shell / dialogs
  shell: {
    openExternal: (url: string): Promise<boolean> => ipcRenderer.invoke(CH.shellOpenExternal, url),
    openPath: (p: string): Promise<string> => ipcRenderer.invoke(CH.shellOpenDroppedPath, p),
  },
  dialog: {
    pickFolder: (): Promise<string | null> => ipcRenderer.invoke(CH.dialogPickFolder),
    pickFolders: (): Promise<string[]> => ipcRenderer.invoke(CH.dialogPickFolders),
  },
  files: {
    reveal: (p: string): Promise<boolean> => ipcRenderer.invoke(CH.filesReveal, p),
    pathForFile: (file: File): string => {
      try {
        return webUtils.getPathForFile(file);
      } catch {
        return '';
      }
    },
  },
  clipboard: {
    filePaths: (): Promise<string[]> => ipcRenderer.invoke(CH.clipboardFilePaths),
  },

  // ---------------------------------------------------------------- collaboration layer
  chat: {
    rooms: (): Promise<ChatRoom[]> => ipcRenderer.invoke(CH.chatRooms),
    log: (room: string, limit?: number): Promise<ChatEvent[]> => ipcRenderer.invoke(CH.chatLog, room, limit),
    post: (input: { room: string; text: string }): Promise<{ id: string; room: string; path: string }> =>
      ipcRenderer.invoke(CH.chatWrite, input),
  },

  // ---------------------------------------------------------------- catalogs / settings
  agents: {
    list: (): Promise<AgentEntry[]> => ipcRenderer.invoke(CH.agentsList),
  },
  vendor: {
    info: (): Promise<VendorInfo> => ipcRenderer.invoke(CH.vendorInfo),
  },
  settings: {
    get: (): Promise<PortalSettings> => ipcRenderer.invoke(CH.settingsGet),
    set: (patch: Partial<PortalSettings>): Promise<PortalSettings> => ipcRenderer.invoke(CH.settingsSet, patch),
  },
};

contextBridge.exposeInMainWorld('jay', api);

export type JayApi = typeof api;
