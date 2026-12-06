import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react';
import type { JayApi } from '../../electron/preload';
import type {
  AgentEntry,
  AppInfo,
  ChatEvent,
  ChatRoom,
  PortalSettings,
  ServerInfo,
  VendorInfo,
} from '@shared/types';

/**
 * `window.jay` 的安全包装层。
 *
 * - Electron 里：直接转发给 preload 暴露的真实 bridge。
 * - 浏览器里（`vite dev`，没有 preload）：所有调用落到 mock，返回空数据 + `error` 文案，
 *   页面照常渲染并在 UI 上标注 `no bridge`。永不抛出未捕获异常。
 */

const NO_BRIDGE_REASON =
  'window.jay 不可用：当前不是 Electron 环境（vite dev 直连浏览器），已切换为 mock 数据。';

const MOCK_SERVER: ServerInfo = {
  phase: 'stopped',
  port: null,
  url: null,
  wsUrl: null,
  token: null,
  pid: null,
  version: null,
  startedAt: null,
  error: NO_BRIDGE_REASON,
};

const MOCK_APP: AppInfo = {
  name: 'Kitsune · mock',
  isPackaged: false,
  productVersion: '0.0.867',
  electron: '—',
  chrome: '—',
  node: '—',
  v8: '—',
  platform: 'browser',
  arch: '—',
  appPath: '—',
  home: '—',
  ui: 'rebuilt',
};

const MOCK_SETTINGS: PortalSettings = { theme: 'dark', ui: 'rebuilt', port: 4970, keepBackendOnQuit: false };
const MOCK_LOG_LINES = ['[mock] 没有后端日志：window.jay 未注入。'];
const MOCK_VENDOR: VendorInfo = {
  present: false,
  vendorDir: '—',
  backend: null,
  renderer: null,
  originalPreload: null,
  agents: 0,
};

const ok = <T,>(value: T): Promise<T> => Promise.resolve(value);
const unsubscribe = (): void => {};

function mockApi(): JayApi {
  let mockSettings: PortalSettings = { ...MOCK_SETTINGS };
  return {
    platform: 'browser' as unknown as JayApi['platform'],
    isPackaged: false,
    app: {
      info: () => ok<AppInfo>({ ...MOCK_APP }),
      relaunch: () => ok<void>(undefined),
    },
    getServerInfo: () => ok<ServerInfo>({ ...MOCK_SERVER }),
    onServerStatus: () => unsubscribe,
    restartServer: () => ok<ServerInfo>({ ...MOCK_SERVER }),
    getBackendLog: () => ok<string[]>([...MOCK_LOG_LINES]),
    getBackendLogDelta: (sinceSeq: number) =>
      ok({ seq: 0, lines: sinceSeq < 0 ? [...MOCK_LOG_LINES] : [], changed: sinceSeq < 0 }),
    window: {
      minimize: () => ok<void>(undefined),
      close: () => ok<void>(undefined),
      toggleFullScreen: () => ok<boolean>(false),
      isFullScreen: () => ok<boolean>(false),
      onFullScreenChange: () => unsubscribe,
      setZoom: (factor: number) => ok<number>(factor),
      getZoom: () => ok<number>(1),
    },
    shell: {
      openExternal: () => ok<boolean>(false),
      openPath: () => ok<string>('no bridge'),
    },
    dialog: {
      pickFolder: () => ok<string | null>(null),
      pickFolders: () => ok<string[]>([]),
    },
    files: {
      reveal: () => ok<boolean>(false),
      pathForFile: () => '',
    },
    clipboard: { filePaths: () => ok<string[]>([]) },
    chat: {
      rooms: () => ok<ChatRoom[]>([]),
      log: () => ok<ChatEvent[]>([]),
      post: () => Promise.reject(new Error(NO_BRIDGE_REASON)),
    },
    agents: { list: () => ok<AgentEntry[]>([]) },
    vendor: { info: () => ok<VendorInfo>({ ...MOCK_VENDOR }) },
    settings: {
      get: () => ok<PortalSettings>({ ...mockSettings }),
      set: (patch) => {
        mockSettings = { ...mockSettings, ...patch };
        return ok<PortalSettings>({ ...mockSettings });
      },
    },
  };
}

function detectBridge(): JayApi | null {
  if (typeof window === 'undefined') return null;
  const candidate = (window as Window & { jay?: JayApi }).jay;
  if (!candidate || typeof candidate.getServerInfo !== 'function') return null;
  return candidate;
}

const realBridge = detectBridge();

/** 是否真的跑在 Electron 里（preload 注入了 window.jay）。 */
export const hasBridge: boolean = realBridge !== null;
/** 没有 bridge 时的原因文案；有 bridge 时为 null。 */
export const bridgeReason: string | null = hasBridge ? null : NO_BRIDGE_REASON;
/** UI 唯一的数据入口。 */
export const jay: JayApi = realBridge ?? mockApi();

export function errText(err: unknown): string {
  if (err instanceof Error) return err.message || err.name || 'Error';
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err) ?? String(err);
  } catch {
    return String(err);
  }
}

export interface SafeResult<T> {
  data: T;
  error: string | null;
}

/** 所有 `jay.*` 调用的统一入口：永不抛出，失败时返回 fallback + 错误文案。 */
export async function safe<T>(label: string, run: () => Promise<T>, fallback: T): Promise<SafeResult<T>> {
  try {
    return { data: await run(), error: null };
  } catch (err) {
    const message = errText(err);
    console.warn(`[jay] ${label} 失败：${message}`);
    return { data: fallback, error: message };
  }
}

/** 后端是否已经给出可用端口/URL。 */
export function isReady(server: ServerInfo | null): boolean {
  return Boolean(server && server.phase === 'ready' && server.port);
}

// ---------------------------------------------------------------- React glue

export interface AsyncState<T> {
  data: T;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/** 一次性 + 可手动 reload 的 bridge 读取。`deps` 变化时会重跑（例如切房间）。 */
export function useBridgeData<T>(
  loader: () => Promise<T>,
  fallback: T,
  deps: DependencyList = [],
): AsyncState<T> {
  const [data, setData] = useState<T>(fallback);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  // fallback 可能是新建的数组字面量，只做值引用，不能进 effect 依赖（否则死循环）。
  const fallbackRef = useRef(fallback);
  fallbackRef.current = fallback;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void safe('useBridgeData', () => loaderRef.current(), fallbackRef.current).then((result) => {
      if (!alive) return;
      setData(result.data);
      setError(result.error);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
    // deps 由调用方声明（房间 id 等），tick 用于手动刷新。
  }, [...deps, tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { data, loading, error, reload };
}

export interface ServerState {
  server: ServerInfo | null;
  error: string | null;
  /** bridge 缺失（浏览器里跑 vite dev）。 */
  offline: boolean;
}

/** `getServerInfo` + `onServerStatus` 订阅 + 卸载时取消订阅。 */
export function useServerInfo(): ServerState {
  const [server, setServer] = useState<ServerInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let pushed = false;
    let off: (() => void) | null = null;
    try {
      off = jay.onServerStatus((info) => {
        if (!alive) return;
        pushed = true;
        setServer(info);
        setError(null);
      });
    } catch (err) {
      setError(errText(err));
    }
    void safe('getServerInfo', () => jay.getServerInfo(), MOCK_SERVER).then((result) => {
      if (!alive || pushed) return;
      setServer(result.data);
      setError(result.error);
    });
    return () => {
      alive = false;
      if (off) off();
    };
  }, []);

  return { server, error, offline: !hasBridge };
}
