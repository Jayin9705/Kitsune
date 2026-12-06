import { useEffect, useRef, useState } from 'react';
import type { ChatEvent, ChatRoom } from '@shared/types';
import { jay, safe, useBridgeData } from '@/lib/bridge';
import { fmtBytes, fmtNum, fmtRelative, fmtTime } from '@/lib/format';
import { Badge, Card, Empty, ErrorNote, Hint } from '@/components/Card';

/** 事件 kind → 配色类。 */
function kindClass(kind: string | undefined): string {
  const k = (kind ?? '').toLowerCase();
  if (k.includes('card')) return 'card';
  if (k.includes('err') || k.includes('fail')) return 'err';
  if (k.includes('tool') || k.includes('call')) return 'tool';
  if (k.includes('system') || k.includes('join') || k.includes('leave') || k.includes('presence')) return 'sys';
  if (k.includes('msg') || k.includes('message') || k.includes('text') || k.includes('chat')) return 'msg';
  return 'other';
}

export function Chat() {
  const rooms = useBridgeData(() => jay.chat.rooms(), [] as ChatRoom[]);
  const [room, setRoom] = useState('general');
  const events = useBridgeData(() => jay.chat.log(room, 200), [] as ChatEvent[], [room]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const streamRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = streamRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [events.data, room]);

  const post = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setFlash(null);
    const result = await safe(
      'chat.post',
      () => jay.chat.post({ room: 'general', text }),
      null as { id: string; room: string; path: string } | null,
    );
    if (result.error || !result.data) {
      setFlash(`投递失败：${result.error ?? '未知错误'}`);
    } else {
      setDraft('');
      setFlash(`已投递到 ${result.data.room}：${result.data.path}（本地后端消费 spool/new 后会写入事件日志）`);
      rooms.reload();
    }
    setSending(false);
  };

  const list = rooms.data;

  return (
    <div className="chat">
      <Card
        title="房间"
        subtitle="chat/rooms/*/log/*.jsonl"
        flush
        actions={
          <>
            <Badge tone="muted">{list.length}</Badge>
            <button type="button" className="btn btn--ghost" onClick={() => rooms.reload()} disabled={rooms.loading}>
              刷新
            </button>
          </>
        }
      >
        {rooms.error ? <ErrorNote>{rooms.error}</ErrorNote> : null}
        {list.length === 0 ? (
          <Empty>没有房间（后端未就绪或 chat 目录还是空的）。仍可向 general 投递消息。</Empty>
        ) : (
          <ul className="roomlist">
            {list.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className={item.id === room ? 'room room--active' : 'room'}
                  onClick={() => setRoom(item.id)}
                >
                  <span className="room__top">
                    <span className="room__title">{item.title || item.id}</span>
                    <span className="chip chip--dim">{item.kind}</span>
                  </span>
                  <span className="room__meta mono">
                    #{item.lastSeq} · {item.segments} seg · {fmtBytes(item.bytes)}
                  </span>
                  <span className="room__meta">{fmtRelative(item.lastActivity)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card
        title={`事件流 · ${room}`}
        subtitle="ChatEvent：seq / ts / by / kind / text / card.type"
        flush
        actions={
          <>
            <Badge tone="muted">{fmtNum(events.data.length)} 条</Badge>
            <button type="button" className="btn btn--ghost" onClick={() => events.reload()} disabled={events.loading}>
              {events.loading ? '读取中…' : '刷新'}
            </button>
          </>
        }
      >
        {events.error ? <ErrorNote>{events.error}</ErrorNote> : null}
        <div className="stream" ref={streamRef}>
          {events.data.length === 0 ? (
            <Empty>{events.loading ? '读取中…' : `房间 ${room} 还没有完整事件行。`}</Empty>
          ) : (
            events.data.map((ev, i) => (
              <article className={`ev ev--${kindClass(ev.kind)}`} key={`${ev.seq ?? i}-${i}`}>
                <header className="ev__meta">
                  <span className="ev__seq mono">#{ev.seq ?? '—'}</span>
                  <span className="mono">{fmtTime(ev.ts)}</span>
                  <span className="ev__by">{ev.by ?? '匿名'}</span>
                  <span className="chip chip--dim">{ev.kind ?? 'event'}</span>
                  {ev.card?.type ? <span className="chip chip--gold">card:{ev.card.type}</span> : null}
                  {typeof ev.thread === 'number' ? <span className="chip chip--dim">thread {ev.thread}</span> : null}
                  {typeof ev.reply === 'number' ? <span className="chip chip--dim">reply {ev.reply}</span> : null}
                  {ev.mentions && ev.mentions.length > 0 ? (
                    <span className="chip chip--dim">@{ev.mentions.join(' @')}</span>
                  ) : null}
                </header>
                {ev.text ? <p className="ev__text">{ev.text}</p> : <p className="ev__text ev__text--dim">（无 text）</p>}
              </article>
            ))
          )}
        </div>

        <div className="composer">
          {flash ? <Hint>{flash}</Hint> : null}
          <textarea
            className="composer__input"
            value={draft}
            placeholder="写入 general 房间（走 spool/tmp → spool/new 的原子改名协议）"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void post();
              }
            }}
            rows={3}
          />
          <div className="composer__row">
            <span className="composer__hint">Ctrl/⌘ + Enter 发送 · 目标房间 general · 最长 8000 字</span>
            <button type="button" className="btn" onClick={() => void post()} disabled={sending || !draft.trim()}>
              {sending ? '发送中…' : '发送'}
            </button>
          </div>
        </div>
      </Card>
    </div>
  );
}
