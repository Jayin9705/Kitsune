import { memo } from 'react';
import type { ServerInfo } from '@shared/types';
import { bridgeReason, hasBridge } from '@/lib/bridge';
import { maskToken, phaseLabel } from '@/lib/format';
import { Badge, type BadgeTone } from './Card';
import { Uptime } from './Uptime';

function phaseTone(phase: ServerInfo['phase'] | undefined): BadgeTone {
  if (phase === 'ready') return 'ok';
  if (phase === 'starting' || phase === 'restarting') return 'warn';
  if (phase === 'error') return 'err';
  return 'muted';
}

export interface StatusBarProps {
  server: ServerInfo | null;
  /** `getServerInfo` / 订阅失败时的文案。 */
  error: string | null;
  version: string | null;
  onOpenLogs: () => void;
  onRestart: () => void;
  restarting: boolean;
}

/** 顶部状态条：phase / 端口 / 版本 / pid / token 掩码 / 后端日志入口。 */
export const StatusBar = memo(function StatusBar({
  server,
  error,
  version,
  onOpenLogs,
  onRestart,
  restarting,
}: StatusBarProps) {
  const phase = server?.phase ?? 'stopped';
  const token = maskToken(server?.token);
  return (
    <header className="statusbar">
      <div className="statusbar__left">
        <span className="brand" title="Kitsune 本地开源工作台">
          <span className="brand__mark">🦊</span>
          <span className="brand__text">Kitsune</span>
          <span className="brand__tag">local</span>
        </span>

        <span className="statusbar__sep" />

        <Badge tone={phaseTone(phase)}>
          🚦 {phaseLabel(phase)}
          {phase === 'ready' ? '' : ' · 后端未就绪'}
        </Badge>

        <span className="kvline">
          <span className="kvline__k">端口</span>
          <span className="mono">{server?.port ?? '—'}</span>
        </span>
        <span className="kvline">
          <span className="kvline__k">版本</span>
          <span className="mono">{server?.version ?? version ?? '—'}</span>
        </span>
        <span className="kvline">
          <span className="kvline__k">pid</span>
          <span className="mono">{server?.pid ?? '—'}</span>
        </span>
        <span className="kvline kvline--wide">
          <span className="kvline__k">token</span>
          <span className="mono" title="token 只在主进程 / preload 里可见，这里永远显示掩码">
            {token}
          </span>
        </span>
        <span className="kvline kvline--wide">
          <span className="kvline__k">uptime</span>
          <span className="mono">
            <Uptime startedAt={server?.startedAt} active={phase === 'ready'} />
          </span>
        </span>
      </div>

      <div className="statusbar__right">
        {!hasBridge ? (
          <span className="chip chip--warn" title={bridgeReason ?? undefined}>
            no bridge
          </span>
        ) : null}
        {error ? (
          <span className="chip chip--err" title={error}>
            bridge error
          </span>
        ) : null}
        {server?.error ? (
          <span className="chip chip--err" title={server.error}>
            backend error
          </span>
        ) : null}
        <button type="button" className="btn btn--ghost" onClick={onRestart} disabled={restarting}>
          {restarting ? '重启中…' : '重启后端'}
        </button>
        <button type="button" className="btn" onClick={onOpenLogs}>
          🧾 后端日志
        </button>
      </div>
    </header>
  );
});
