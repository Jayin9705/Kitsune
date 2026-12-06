/**
 * Core IPC channel constants shared between the Electron main process,
 * preload bridge, and renderer.
 */

export const CH = {
  // app
  appInfo: 'jay:app:info',
  appRelaunch: 'jay:app:relaunch',

  // local backend worker
  serverGetInfo: 'jay:server:get-info',
  serverStatus: 'jay:server:status',
  serverRestart: 'jay:server:restart',

  // window
  windowMinimize: 'jay:window:minimize',
  windowClose: 'jay:window:close',
  windowFullscreenToggle: 'jay:window:fullscreen-toggle',
  windowFullscreenGet: 'jay:window:fullscreen-get',
  windowFullscreenChange: 'jay:window:fullscreen-change',
  windowZoom: 'jay:window:zoom',
  windowZoomGet: 'jay:window:zoom-get',
  windowZoomSet: 'jay:window:zoom-set',

  // shell / dialogs / clipboard
  shellOpenExternal: 'jay:shell:open-external',
  shellOpenDroppedPath: 'jay:shell:open-dropped-path',
  dialogPickFolder: 'jay:dialog:pick-folder',
  dialogPickFolders: 'jay:dialog:pick-folders',
  filesReveal: 'jay:files:reveal',
  filesDownloadUrl: 'jay:files:download-url',
  clipboardFilePaths: 'jay:clipboard:file-paths',

  // local shell & file-based collaboration layer
  chatRooms: 'jay:chat:read-rooms',
  chatLog: 'jay:chat:read-log',
  chatWrite: 'jay:chat:write', // atomic spool write: spool/tmp -> spool/new
  agentsList: 'jay:agents:list',
  vendorInfo: 'jay:vendor:info',
  settingsGet: 'jay:settings:get',
  settingsSet: 'jay:settings:set',
} as const;

export type ChannelName = (typeof CH)[keyof typeof CH];
