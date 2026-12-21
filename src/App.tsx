import { useCallback, useEffect, useRef, useState } from 'react';
import type { PortalSettings, ServerInfo } from '@shared/types';
import { bridgeReason, hasBridge, jay, safe, useBridgeData, useServerInfo, type SafeResult } from '@/lib/bridge';
import { Sidebar, type PageId } from '@/components/Sidebar';
import { StatusBar } from '@/components/StatusBar';
import { LogViewer } from '@/components/LogViewer';
import { Overview } from '@/pages/Overview';
import { Chat } from '@/pages/Chat';
import { Agents } from '@/pages/Agents';
import { Settings } from '@/pages/Settings';
import { About } from '@/pages/About';
import { OriginalUI } from '@/pages/OriginalUI';

const DEFAULT_SETTINGS: PortalSettings = { theme: 'dark', ui: 'rebuilt', port: 4970, keepBackendOnQuit: false };

export default function App() {
  const [page, setPage] = useState<PageId>('overview');
  const [theme, setTheme] = useState<PortalSettings['theme']>('dark');
  const { server, error, offline } = useServerInfo();
  const settings = useBridgeData(() => jay.settings.get(), DEFAULT_SETTINGS);
  const app = useBridgeData(() => jay.app.info(), null);

  const restartingRef = useRef(false);
  const [restarting, setRestarting] = useState(false);
  const [logOpen, setLogOpen] = useState(false);

  // 主题：写 <html data-theme>，styles.css 里 [data-theme='light'] 负责覆盖变量。
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    setTheme(settings.data.theme);
  }, [settings.data.theme]);

  const openLogs = useCallback(() => setLogOpen(true), []);
  const closeLogs = useCallback(() => setLogOpen(false), []);

  const restart = useCallback(async (): Promise<SafeResult<ServerInfo | null>> => {
    if (restartingRef.current) return { data: null, error: null };
    restartingRef.current = true;
    setRestarting(true);
    try {
      return await safe('restartServer', () => jay.restartServer(), null as ServerInfo | null);
    } finally {
      restartingRef.current = false;
      setRestarting(false);
    }
  }, []);

  const handleRestartClick = useCallback(() => {
    void restart();
  }, [restart]);

  const handleSettingsChanged = useCallback((next: PortalSettings) => {
    setTheme(next.theme);
  }, []);

  const ui = app.data?.ui ?? settings.data.ui ?? 'rebuilt';
  const version = server?.version ?? app.data?.productVersion ?? '1.2.11';
  const notReady = !server || server.phase !== 'ready';

  return (
    <div className="app">
      <div className="titlebar-drag" aria-hidden="true" />
      <StatusBar
        server={server}
        error={error}
        version={version}
        onOpenLogs={openLogs}
        onRestart={handleRestartClick}
        restarting={restarting}
      />

      <div className="app__body">
        <Sidebar page={page} onNavigate={setPage} version={version} ui={ui} />

        <main className="content">
          {!hasBridge ? <p className="banner banner--warn">no bridge · {bridgeReason}</p> : null}
          {hasBridge && notReady ? (
            <p className="banner banner--warn">
              后端未就绪（phase: {server?.phase ?? '未知'}）· 界面保持可用，数据可能是空的
              {server?.error ? ` · ${server.error}` : ''}
            </p>
          ) : null}

          {page === 'overview' ? (
            <Overview
              server={server}
              serverError={error}
              offline={offline}
              appInfo={app.data}
              appLoading={app.loading}
              appError={app.error}
              restarting={restarting}
              onRestart={restart}
              onReloadApp={app.reload}
            />
          ) : null}
          {page === 'chat' ? <Chat /> : null}
          {page === 'agents' ? <Agents /> : null}
          {page === 'original' ? <OriginalUI appInfo={app.data} appError={app.error} /> : null}
          {page === 'settings' ? <Settings loaded={settings} onSettingsChanged={handleSettingsChanged} /> : null}
          {page === 'about' ? <About /> : null}
        </main>
      </div>

      <LogViewer open={logOpen} onClose={closeLogs} />
    </div>
  );
}
