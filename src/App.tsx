import { useCallback, useEffect, useState } from 'react';
import type { PortalSettings } from '@shared/types';
import { bridgeReason, hasBridge, jay, safe, useBridgeData, useServerInfo } from '@/lib/bridge';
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
  const { server, error } = useServerInfo();
  const settings = useBridgeData(() => jay.settings.get(), DEFAULT_SETTINGS);
  const app = useBridgeData(() => jay.app.info(), null);

  const [restarting, setRestarting] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [logLoading, setLogLoading] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);

  // 主题：写 <html data-theme>，styles.css 里 [data-theme='light'] 负责覆盖变量。
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    setTheme(settings.data.theme);
  }, [settings.data.theme]);

  const loadLog = useCallback(async () => {
    setLogLoading(true);
    const result = await safe('getBackendLog', () => jay.getBackendLog(), [] as string[]);
    setLogLines(result.data);
    setLogError(result.error);
    setLogLoading(false);
  }, []);

  const openLogs = useCallback(() => {
    setLogOpen(true);
    void loadLog();
  }, [loadLog]);

  // 日志弹窗打开时每 4s 追一次尾部。
  useEffect(() => {
    if (!logOpen) return;
    const timer = window.setInterval(() => void loadLog(), 4000);
    return () => window.clearInterval(timer);
  }, [logOpen, loadLog]);

  const restart = useCallback(async () => {
    setRestarting(true);
    await safe('restartServer', () => jay.restartServer(), null);
    setRestarting(false);
  }, []);

  const ui = app.data?.ui ?? settings.data.ui ?? 'rebuilt';
  const version = server?.version ?? app.data?.productVersion ?? '0.0.867';
  const notReady = !server || server.phase !== 'ready';

  return (
    <div className="app">
      <StatusBar
        server={server}
        error={error}
        version={version}
        onOpenLogs={openLogs}
        onRestart={() => void restart()}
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

          {page === 'overview' ? <Overview /> : null}
          {page === 'chat' ? <Chat /> : null}
          {page === 'agents' ? <Agents /> : null}
          {page === 'original' ? <OriginalUI /> : null}
          {page === 'settings' ? (
            <Settings
              onSettingsChanged={(next) => {
                setTheme(next.theme);
              }}
            />
          ) : null}
          {page === 'about' ? <About /> : null}
        </main>
      </div>

      <LogViewer
        open={logOpen}
        lines={logLines}
        loading={logLoading}
        error={logError}
        onRefresh={() => void loadLog()}
        onClose={() => setLogOpen(false)}
      />
    </div>
  );
}
