import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { ChatEvent, ChatRoom } from '@shared/types';
import { jay, safe, useBridgeData } from '@/lib/bridge';
import { fmtBytes, fmtNum, fmtRelative, fmtTime } from '@/lib/format';
import { Badge, Card, Empty, ErrorNote, Hint } from '@/components/Card';

const MAX_MESSAGE_LEN = 8000;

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

interface RoomListCardProps {
  rooms: ChatRoom[];
  selectedRoom: string;
  loading: boolean;
  error: string | null;
  onSelectRoom: (id: string) => void;
  onReload: () => void;
}

const RoomListCard = memo(function RoomListCard({
  rooms,
  selectedRoom,
  loading,
  error,
  onSelectRoom,
  onReload,
}: RoomListCardProps) {
  return (
    <Card
      title="房间"
      subtitle="chat/rooms/*/log/*.jsonl"
      flush
      actions={
        <>
          <Badge tone="muted">{rooms.length}</Badge>
          <button type="button" className="btn btn--ghost" onClick={onReload} disabled={loading}>
            刷新
          </button>
        </>
      }
    >
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {rooms.length === 0 ? (
        <Empty>没有房间（后端未就绪或 chat 目录还是空的）。仍可向 {selectedRoom} 投递消息。</Empty>
      ) : (
        <ul className="roomlist">
          {rooms.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className={item.id === selectedRoom ? 'room room--active' : 'room'}
                onClick={() => onSelectRoom(item.id)}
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
  );
});

const EventItem = memo(function EventItem({ ev }: { ev: ChatEvent }) {
  const mentions = Array.isArray(ev.mentions) && ev.mentions.length > 0 ? ev.mentions : null;
  return (
    <article className={`ev ev--${kindClass(ev.kind)}`}>
      <header className="ev__meta">
        <span className="ev__seq mono">#{ev.seq ?? '—'}</span>
        <span className="mono">{fmtTime(ev.ts)}</span>
        <span className="ev__by">{ev.by ?? '匿名'}</span>
        <span className="chip chip--dim">{ev.kind ?? 'event'}</span>
        {ev.card?.type ? <span className="chip chip--gold">card:{ev.card.type}</span> : null}
        {typeof ev.thread === 'number' ? <span className="chip chip--dim">thread {ev.thread}</span> : null}
        {typeof ev.reply === 'number' ? <span className="chip chip--dim">reply {ev.reply}</span> : null}
        {mentions ? <span className="chip chip--dim">@{mentions.join(' @')}</span> : null}
      </header>
      {ev.text ? <p className="ev__text">{ev.text}</p> : <p className="ev__text ev__text--dim">（无 text）</p>}
    </article>
  );
});

interface EventStreamProps {
  events: ChatEvent[];
  room: string;
  loading: boolean;
  error: string | null;
}

const EventStream = memo(function EventStream({ events, room, loading, error }: EventStreamProps) {
  const streamRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = streamRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [events, room]);

  return (
    <>
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      <div className="stream" ref={streamRef}>
        {events.length === 0 ? (
          <Empty>{loading ? '读取中…' : `房间 ${room} 还没有完整事件行。`}</Empty>
        ) : (
          events.map((ev, i) => <EventItem ev={ev} key={`${ev.seq ?? i}-${i}`} />)
        )}
      </div>
    </>
  );
});

interface ChatComposerProps {
  room: string;
  onPosted: () => void;
}

/** 独立输入框组件：键入时仅重渲染自身，O(1) 开销，不触发房间列表与 200 条事件流重渲染。 */
const ChatComposer = memo(function ChatComposer({ room, onPosted }: ChatComposerProps) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const roomRef = useRef(room);
  roomRef.current = room;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setFlash(null);
  }, [room]);

  const post = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    const target = room;
    setSending(true);
    setFlash(null);
    const result = await safe(
      'chat.post',
      () => jay.chat.post({ room: target, text }),
      null as { id: string; room: string; path: string } | null,
    );
    if (!mountedRef.current) return;
    if (result.error || !result.data) {
      setFlash(`投递失败：${result.error ?? '未知错误'}`);
    } else {
      if (roomRef.current === target) {
        setDraft('');
      }
      setFlash(`已投递到 ${result.data.room}：${result.data.path}（本地后端消费 spool/new 后会写入事件日志）`);
      onPosted();
    }
    setSending(false);
  };

  return (
    <div className="composer">
      {flash ? <Hint>{flash}</Hint> : null}
      <textarea
        className="composer__input"
        value={draft}
        maxLength={MAX_MESSAGE_LEN}
        placeholder={`写入 ${room} 房间（走 spool/tmp → spool/new 的原子改名协议）`}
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
        <span className="composer__hint">
          Ctrl/⌘ + Enter 发送 · 目标房间 {room} · 最长 {MAX_MESSAGE_LEN} 字
        </span>
        <button type="button" className="btn" onClick={() => void post()} disabled={sending || !draft.trim()}>
          {sending ? '发送中…' : '发送'}
        </button>
      </div>
    </div>
  );
});

export function Chat() {
  const rooms = useBridgeData(() => jay.chat.rooms(), [] as ChatRoom[]);
  const [room, setRoom] = useState('general');
  const events = useBridgeData(() => jay.chat.log(room, 200), [] as ChatEvent[], [room]);

  const handlePosted = useCallback(() => {
    rooms.reload();
    events.reload();
  }, [rooms.reload, events.reload]);

  return (
    <div className="chat">
      <RoomListCard
        rooms={rooms.data}
        selectedRoom={room}
        loading={rooms.loading}
        error={rooms.error}
        onSelectRoom={setRoom}
        onReload={rooms.reload}
      />

      <Card
        title={`事件流 · ${room}`}
        subtitle="ChatEvent：seq / ts / by / kind / text / card.type"
        flush
        actions={
          <>
            <Badge tone="muted">{fmtNum(events.data.length)} 条</Badge>
            <button type="button" className="btn btn--ghost" onClick={events.reload} disabled={events.loading}>
              {events.loading ? '读取中…' : '刷新'}
            </button>
          </>
        }
      >
        <EventStream events={events.data} room={room} loading={events.loading} error={events.error} />
        <ChatComposer room={room} onPosted={handlePosted} />
      </Card>
    </div>
  );
}
