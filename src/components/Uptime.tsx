import { memo, useEffect, useState } from 'react';
import { fmtUptime } from '@/lib/format';

export interface UptimeProps {
  startedAt: number | null | undefined;
  active: boolean;
}

/** 独立叶子组件：仅在 active（phase === 'ready'）且有 startedAt 时每秒刷新，避免触发父组件重渲染。 */
export const Uptime = memo(function Uptime({ startedAt, active }: UptimeProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active || !startedAt) return;
    setNow(Date.now());
    const id = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [active, startedAt]);

  if (!startedAt) return <>—</>;
  const refNow = active && now < startedAt ? Date.now() : now;
  return <>{fmtUptime(startedAt, refNow)}</>;
});
