import { useEffect, useState } from 'react';
import type { PortalSettings } from '@shared/types';
import { jay, safe, useBridgeData } from '@/lib/bridge';
import { Badge, Card, ErrorNote, Hint, KV } from '@/components/Card';

const DEFAULT_SETTINGS: PortalSettings = { theme: 'dark', ui: 'rebuilt', port: 4970, keepBackendOnQuit: false };

export interface SettingsProps {
  /** 设置变更后回传，App 负责把主题写到 <html data-theme>。 */
  onSettingsChanged: (next: PortalSettings) => void;
}

export function Settings({ onSettingsChanged }: SettingsProps) {
  const loaded = useBridgeData(() => jay.settings.get(), DEFAULT_SETTINGS);
  const [form, setForm] = useState<PortalSettings>(DEFAULT_SETTINGS);
  const [portText, setPortText] = useState(String(DEFAULT_SETTINGS.port));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);

  useEffect(() => {
    if (dirty) return;
    setForm(loaded.data);
    setPortText(String(loaded.data.port));
  }, [loaded.data, dirty]);

  const apply = async (patch: Partial<PortalSettings>) => {
    setBusy(true);
    setFlash(null);
    const result = await safe('settings.set', () => jay.settings.set(patch), { ...form, ...patch });
    setForm(result.data);
    // 只有真的保存了端口才覆盖输入框，避免顺手切主题时把没保存的端口输入冲掉。
    if (patch.port !== undefined) {
      setPortText(String(result.data.port));
      setDirty(false);
    }
    onSettingsChanged(result.data);
    setFlash(result.error ? `保存失败：${result.error}（界面已按本地值生效）` : '已保存');
    setBusy(false);
  };

  const savePort = () => {
    const port = Number(portText.trim());
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      setFlash('端口必须是 1024–65535 之间的整数');
      return;
    }
    void apply({ port });
  };

  const reloadUi = () => {
    try {
      window.location.reload();
    } catch (err) {
      setFlash(`重载失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className="stack">
      <Card
        title="外观"
        subtitle="jay.settings.set({ theme }) · 写入 shell 设置文件，主题由 <html data-theme> 驱动"
        actions={<Badge tone="gold">{form.theme}</Badge>}
      >
        {loaded.error ? <ErrorNote>{loaded.error}</ErrorNote> : null}
        {flash ? <Hint>{flash}</Hint> : null}
        <div className="segmented">
          <button
            type="button"
            className={form.theme === 'dark' ? 'seg seg--on' : 'seg'}
            onClick={() => void apply({ theme: 'dark' })}
            disabled={busy}
          >
            🌙 深色（#16161a / #e8b96a）
          </button>
          <button
            type="button"
            className={form.theme === 'light' ? 'seg seg--on' : 'seg'}
            onClick={() => void apply({ theme: 'light' })}
            disabled={busy}
          >
            ☀️ 浅色
          </button>
        </div>
      </Card>

      <Card
        title="后端"
        subtitle="端口变更后需要重启后端才会生效；scope 只影响本机 127.0.0.1"
        actions={<Badge tone={form.port === loaded.data.port ? 'ok' : 'warn'}>{form.port}</Badge>}
      >
        <div className="fieldrow">
          <label className="fieldrow__label" htmlFor="port">
            端口
          </label>
          <input
            id="port"
            className="input mono"
            inputMode="numeric"
            value={portText}
            onChange={(e) => {
              setPortText(e.target.value);
              setDirty(true);
            }}
          />
          <button type="button" className="btn" onClick={savePort} disabled={busy}>
            保存端口
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => {
              setDirty(false);
              setPortText(String(loaded.data.port));
              setForm(loaded.data);
            }}
            disabled={busy}
          >
            还原
          </button>
        </div>
        <Hint>token 由主进程写到 run/local-&lt;port&gt;.token（0600），前端只显示掩码。</Hint>
        <KV
          columns={2}
          rows={[
            { k: '当前生效', v: <span className="mono">{loaded.data.port}</span> },
            { k: '待保存', v: <span className="mono">{portText}</span> },
            { k: 'ui', v: <span className="mono">{form.ui}</span> },
            { k: 'keepBackendOnQuit', v: <span className="mono">{String(form.keepBackendOnQuit)}</span> },
          ]}
        />
      </Card>

      <Card title="退出行为" subtitle="关闭窗口时是否保留本地后端进程继续运行（默认 false，退出时自动停止）">
        <label className="checkrow">
          <input
            type="checkbox"
            checked={form.keepBackendOnQuit}
            disabled={busy}
            onChange={(e) => void apply({ keepBackendOnQuit: e.target.checked })}
          />
          <span>
            退出时保留后端（keepBackendOnQuit）
            <span className="dim"> · 便于用 curl / ws 手工调试残留进程</span>
          </span>
        </label>
      </Card>

      <Card title="界面" subtitle="重载当前渲染层（file:// 下等价于刷新 React 应用）">
        <div className="fieldrow">
          <button type="button" className="btn" onClick={reloadUi}>
            ⟳ 重载界面
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => void apply({ ui: form.ui === 'rebuilt' ? 'original' : 'rebuilt' })}
            disabled={busy}
          >
            切换到 {form.ui === 'rebuilt' ? 'original' : 'rebuilt'}（下次启动生效）
          </button>
        </div>
      </Card>
    </div>
  );
}
