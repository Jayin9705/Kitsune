import { useEffect, useRef, useState } from 'react';
import type { AppInfo, ServerInfo } from '@shared/types';
import { jay, safe, useBridgeData, type SafeResult } from '@/lib/bridge';
import { dash, fmtBytes, fmtTime, maskToken, phaseLabel, shortHash } from '@/lib/format';
import { Badge, Card, Empty, ErrorNote, Hint, KV, type BadgeTone } from '@/components/Card';
import { Uptime } from '@/components/Uptime';

const EMPTY_SERVER: ServerInfo = {
  phase: 'stopped',
  port: null,
  url: null,
  wsUrl: null,
  token: null,
  pid: null,
  version: null,
  startedAt: null,
};

function tone(phase: string): BadgeTone {
  if (phase === 'ready') return 'ok';
  if (phase === 'starting' || phase === 'restarting') return 'warn';
  if (phase === 'error') return 'err';
  return 'muted';
}

export interface OverviewProps {
  server: ServerInfo | null;
  serverError: string | null;
  offline: boolean;
  appInfo: AppInfo | null;
  appLoading: boolean;
  appError: string | null;
  restarting: boolean;
  onRestart: () => Promise<SafeResult<ServerInfo | null>>;
  onReloadApp: () => void;
}

export function Overview({
  server,
  serverError,
  offline,
  appInfo,
  appLoading,
  appError,
  restarting,
  onRestart,
  onReloadApp,
}: OverviewProps) {
  const vendor = useBridgeData(() => jay.vendor.info(), null);
  const [flash, setFlash] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const current = server ?? EMPTY_SERVER;

  const restart = async () => {
    if (restarting) return;
    setFlash(null);
    const result = await onRestart();
    if (!mountedRef.current) return;
    if (result.error) {
      setFlash(`重启失败：${result.error}`);
    } else if (result.data) {
      setFlash(`已请求重启，phase = ${phaseLabel(result.data.phase)}`);
    }
  };

  const openPath = async (target: string | undefined) => {
    if (!target || target === '—') return;
    const result = await safe('shell.openPath', () => jay.shell.openPath(target), '');
    if (!mountedRef.current) return;
    setFlash(result.error ? `打开失败：${result.error}` : result.data ? `打开返回：${result.data}` : `已打开 ${target}`);
  };

  return (
    <div className="stack">
      <Card
        title="后端健康"
        subtitle="ServerInfo 来自 jay.getServerInfo()，并由 jay.onServerStatus 实时推送覆盖"
        actions={
          <>
            <Badge tone={tone(current.phase)}>🚦 {phaseLabel(current.phase)}</Badge>
            <button type="button" className="btn btn--ghost" onClick={() => void restart()} disabled={restarting}>
              {restarting ? '重启中…' : '重启后端'}
            </button>
          </>
        }
      >
        {offline ? <Hint>no bridge：当前在浏览器里运行，展示的是 mock 数据，界面功能保持可用。</Hint> : null}
        {serverError ? <ErrorNote>{serverError}</ErrorNote> : null}
        {current.error ? <ErrorNote>{current.error}</ErrorNote> : null}
        {flash ? <Hint>{flash}</Hint> : null}
        <KV
          columns={2}
          rows={[
            { k: 'phase', v: <span className="mono">{current.phase}</span> },
            { k: '端口', v: <span className="mono">{dash(current.port)}</span>, mono: false },
            { k: 'HTTP', v: <span className="mono break">{dash(current.url)}</span> },
            { k: 'WS', v: <span className="mono break">{dash(current.wsUrl)}</span> },
            { k: 'pid', v: <span className="mono">{dash(current.pid)}</span> },
            { k: '版本', v: <span className="mono">{dash(current.version)}</span> },
            { k: '启动时间', v: fmtTime(current.startedAt) },
            {
              k: 'uptime',
              v: (
                <span className="mono">
                  <Uptime startedAt={current.startedAt} active={current.phase === 'ready'} />
                </span>
              ),
            },
            {
              k: 'token',
              v: (
                <span className="mono" title="本地 API token，保存在 <home>/run/local-<port>.token (0600)">
                  {maskToken(current.token)}
                </span>
              ),
            },
            { k: '就绪', v: current.phase === 'ready' && current.port ? '是' : '否' },
          ]}
        />
      </Card>

      <Card
        title="应用信息"
        subtitle="jay.app.info() — AppInfo"
        actions={
          <button
            type="button"
            className="btn btn--ghost"
            onClick={onReloadApp}
            disabled={appLoading}
          >
            刷新
          </button>
        }
      >
        {appError ? <ErrorNote>{appError}</ErrorNote> : null}
        {appInfo ? (
          <KV
            columns={2}
            rows={[
              { k: 'name', v: dash(appInfo.name) },
              { k: 'productVersion', v: <span className="mono">{dash(appInfo.productVersion)}</span> },
              { k: 'electron', v: <span className="mono">{dash(appInfo.electron)}</span> },
              { k: 'chrome', v: <span className="mono">{dash(appInfo.chrome)}</span> },
              { k: 'node', v: <span className="mono">{dash(appInfo.node)}</span> },
              { k: 'v8', v: <span className="mono">{dash(appInfo.v8)}</span> },
              { k: 'platform', v: <span className="mono">{dash(appInfo.platform)}</span> },
              { k: 'arch', v: <span className="mono">{dash(appInfo.arch)}</span> },
              { k: 'ui', v: <Badge tone={appInfo.ui === 'rebuilt' ? 'gold' : 'warn'}>{appInfo.ui}</Badge> },
              { k: 'isPackaged', v: <span className="mono">{String(appInfo.isPackaged ?? jay.isPackaged)}</span> },
            ]}
          />
        ) : (
          <Empty>读取中…</Empty>
        )}
      </Card>

      <Card
        title="运行时资源状态"
        subtitle="jay.vendor.info() — 本地后端与工作台资源检测"
        actions={
          <Badge tone={vendor.data?.present ? 'ok' : 'warn'}>
            {vendor.data?.present ? 'present' : 'missing'}
          </Badge>
        }
      >
        {vendor.error ? <ErrorNote>{vendor.error}</ErrorNote> : null}
        {vendor.data ? (
          <KV
            rows={[
              { k: 'vendorDir', v: <span className="mono break">{dash(vendor.data.vendorDir)}</span> },
              {
                k: 'backend',
                v: vendor.data.backend ? (
                  <span className="mono break">
                    {vendor.data.backend.file} · {fmtBytes(vendor.data.backend.bytes)}
                    {vendor.data.backend.sha256 ? ` · sha256 ${shortHash(vendor.data.backend.sha256)}` : ''}
                  </span>
                ) : (
                  <Badge tone="warn">未就位</Badge>
                ),
              },
              {
                k: 'renderer',
                v: vendor.data.renderer ? (
                  <span className="mono break">
                    {vendor.data.renderer.file} · {fmtBytes(vendor.data.renderer.bytes)}
                  </span>
                ) : (
                  <Badge tone="warn">未就位</Badge>
                ),
              },
              {
                k: 'originalPreload',
                v: vendor.data.originalPreload ? (
                  <span className="mono break">
                    {vendor.data.originalPreload.file} · {fmtBytes(vendor.data.originalPreload.bytes)}
                  </span>
                ) : (
                  <Badge tone="warn">未就位</Badge>
                ),
              },
              { k: 'agents', v: <span className="mono">{vendor.data.agents}</span> },
            ]}
          />
        ) : (
          <Empty>读取中…</Empty>
        )}
      </Card>

      <Card title="目录路径" subtitle="点右侧按钮用 shell.openPath 在系统文件管理器里打开">
        <div className="pathlist">
          {[
            { k: 'appPath', v: appInfo?.appPath },
            { k: 'home', v: appInfo?.home },
            { k: 'vendorDir', v: vendor.data?.vendorDir },
          ].map((row) => (
            <div className="pathlist__row" key={row.k}>
              <span className="pathlist__k">{row.k}</span>
              <code className="pathlist__v mono break">{dash(row.v)}</code>
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => void openPath(row.v)}
                disabled={!row.v || row.v === '—'}
              >
                打开
              </button>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
