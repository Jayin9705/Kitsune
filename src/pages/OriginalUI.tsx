import { useEffect, useRef, useState } from 'react';
import type { AppInfo } from '@shared/types';
import { jay, safe, useBridgeData } from '@/lib/bridge';
import { dash, fmtBytes } from '@/lib/format';
import { Badge, Card, ErrorNote, Hint, KV } from '@/components/Card';

export interface OriginalUIProps {
  appInfo: AppInfo | null;
  appError: string | null;
}

/**
 * 工作台界面切换：在轻量控制台（ui: 'rebuilt'）与完整本地工作台（ui: 'original'）之间切换。
 * 切换后需要重启应用生效（等价于设置环境变量 KITSUNE_UI=original）。
 */
export function OriginalUI({ appInfo, appError }: OriginalUIProps) {
  const vendor = useBridgeData(() => jay.vendor.info(), null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const switchTo = async (ui: 'rebuilt' | 'original') => {
    const label = ui === 'original' ? '完整工作台界面' : '轻量控制台界面';
    if (!window.confirm(`切换到${label}需要重启应用。继续？`)) return;
    setBusy(true);
    setFlash(null);
    const saved = await safe('settings.set', () => jay.settings.set({ ui }), null);
    if (!mountedRef.current) return;
    if (saved.error) {
      setFlash(`写入设置失败：${saved.error}`);
      setBusy(false);
      return;
    }
    const relaunch = await safe('app.relaunch', () => jay.app.relaunch(), undefined);
    if (!mountedRef.current) return;
    setFlash(relaunch.error ? `重启失败：${relaunch.error}（请手动重启，ui 已设为 ${ui}）` : `正在以 ui=${ui} 重启…`);
    setBusy(false);
  };

  const current = appInfo?.ui ?? 'rebuilt';

  return (
    <div className="stack">
      <Card
        title="当前渲染层"
        subtitle="AppInfo.ui 决定主进程加载哪套本地渲染界面"
        actions={<Badge tone={current === 'rebuilt' ? 'gold' : 'warn'}>{current}</Badge>}
      >
        {appError ? <ErrorNote>{appError}</ErrorNote> : null}
        {flash ? <Hint>{flash}</Hint> : null}
        <KV
          columns={2}
          rows={[
            { k: 'ui', v: <span className="mono">{dash(appInfo?.ui)}</span> },
            { k: 'appPath', v: <span className="mono break">{dash(appInfo?.appPath)}</span> },
            { k: 'vendorDir', v: <span className="mono break">{dash(vendor.data?.vendorDir)}</span> },
            {
              k: 'renderer',
              v: vendor.data?.renderer ? (
                <span className="mono break">
                  {vendor.data.renderer.file} · {fmtBytes(vendor.data.renderer.bytes)}
                </span>
              ) : (
                <Badge tone="warn">本地工作台渲染资源未就位</Badge>
              ),
            },
            {
              k: 'workbenchPreload',
              v: vendor.data?.originalPreload ? (
                <span className="mono break">
                  {vendor.data.originalPreload.file} · {fmtBytes(vendor.data.originalPreload.bytes)}
                </span>
              ) : (
                '—'
              ),
            },
          ]}
        />
      </Card>

      <Card title="切换渲染层" subtitle="settings.set({ ui }) + app.relaunch()，与 KITSUNE_UI 环境变量等效">
        <div className="fieldrow">
          <button
            type="button"
            className="btn"
            onClick={() => void switchTo('original')}
            disabled={busy || current === 'original'}
          >
            🗂️ 切到完整工作台
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => void switchTo('rebuilt')}
            disabled={busy || current === 'rebuilt'}
          >
            🦊 切回轻量控制台
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => void safe('shell.openPath', () => jay.shell.openPath(vendor.data?.vendorDir ?? ''), '')}
            disabled={!vendor.data?.vendorDir || vendor.data.vendorDir === '—'}
          >
            打开运行时资源目录
          </button>
        </div>
        <Hint>
          完整工作台通过受控预加载桥接与主进程通信，非本地功能通道均保持安全兜底并启用本地网络白名单。
        </Hint>
      </Card>
    </div>
  );
}
