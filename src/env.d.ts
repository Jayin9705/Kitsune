import type { JayApi } from '../electron/preload';

/**
 * `window.jay` is injected by `electron/preload.ts` (`contextBridge.exposeInMainWorld('jay', api)`).
 * The type is taken straight from the preload module — `export type JayApi = typeof api` — so the
 * renderer can never drift from the real bridge. `import type` is erased at build time, so no
 * electron code ends up in the renderer bundle.
 */
declare global {
  interface Window {
    jay: JayApi;
  }
}

export {};
