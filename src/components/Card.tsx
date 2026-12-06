import type { ReactNode } from 'react';

export type BadgeTone = 'ok' | 'warn' | 'err' | 'muted' | 'gold';

export function Badge({ tone = 'muted', children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={`badge badge--${tone}`}>{children}</span>;
}

export interface CardProps {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  /** 去掉 body 的内边距（表格/日志用）。 */
  flush?: boolean;
  children: ReactNode;
}

export function Card({ title, subtitle, actions, flush = false, children }: CardProps) {
  return (
    <section className="card">
      <header className="card__head">
        <div className="card__heading">
          <h2 className="card__title">{title}</h2>
          {subtitle ? <p className="card__sub">{subtitle}</p> : null}
        </div>
        {actions ? <div className="card__actions">{actions}</div> : null}
      </header>
      <div className={flush ? 'card__body card__body--flush' : 'card__body'}>{children}</div>
    </section>
  );
}

export interface KVRow {
  k: ReactNode;
  v: ReactNode;
  /** 等宽字体（id / 端口 / token / 路径）。 */
  mono?: boolean;
}

export function KV({ rows, columns = 1 }: { rows: KVRow[]; columns?: 1 | 2 }) {
  return (
    <dl className={columns === 2 ? 'kv kv--two' : 'kv'}>
      {rows.map((row, i) => (
        <div className="kv__row" key={i}>
          <dt className="kv__k">{row.k}</dt>
          <dd className={row.mono ? 'kv__v mono' : 'kv__v'}>{row.v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return <p className="note note--err">⚠ {children}</p>;
}

export function Hint({ children }: { children: ReactNode }) {
  return <p className="note">{children}</p>;
}
