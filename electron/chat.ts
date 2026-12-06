import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from './paths';
import type { ChatEvent, ChatRoom } from '../shared/types';

/**
 * Reader/writer for the local file-based chat storage layer.
 *
 * Layout:
 *   chat/rooms/<room>/log/<firstSeq>.jsonl    append-only event log, one JSON object per line
 *   chat/rooms/<room>/room.json               derived snapshot
 *   chat/spool/{tmp,new,bad}/                 atomic write spool (write tmp, rename into new)
 *
 * A line is complete only if it ends with "\n" — the last line of the newest segment may still
 * be in-flight while the local backend appends to it.
 */
export function chatRoot(): string {
  return path.join(homeDir(), 'chat');
}

function roomsDir(): string {
  return path.join(chatRoot(), 'rooms');
}

export function readRooms(): ChatRoom[] {
  const base = roomsDir();
  if (!fs.existsSync(base)) return [];
  const rooms: ChatRoom[] = [];
  for (const id of fs.readdirSync(base)) {
    const dir = path.join(base, id);
    if (!fs.statSync(dir).isDirectory()) continue;
    const logDir = path.join(dir, 'log');
    const segments = fs.existsSync(logDir) ? fs.readdirSync(logDir).filter((f) => f.endsWith('.jsonl')) : [];
    let lastSeq = 0;
    let lastActivity: string | null = null;
    let bytes = 0;
    for (const seg of segments) {
      const file = path.join(logDir, seg);
      const stat = fs.statSync(file);
      bytes += stat.size;
      const tail = readTail(file, 64 * 1024);
      for (const line of tail.split('\n')) {
        const ev = safeParse(line);
        if (!ev) continue;
        if (typeof ev.seq === 'number' && ev.seq > lastSeq) lastSeq = ev.seq;
        if (ev.ts && (!lastActivity || ev.ts > lastActivity)) lastActivity = ev.ts;
      }
    }
    const card = readRoomCard(dir);
    rooms.push({
      id,
      kind: card.kind ?? guessKind(id),
      title: card.title ?? '',
      lastSeq,
      lastActivity,
      segments: segments.length,
      bytes,
    });
  }
  return rooms.sort((a, b) => (b.lastActivity ?? '').localeCompare(a.lastActivity ?? ''));
}

function readRoomCard(dir: string): { kind?: string; title?: string } {
  const file = path.join(dir, 'room.json');
  if (!fs.existsSync(file)) return {};
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { roomKind?: string; title?: string };
    return { kind: j.roomKind, title: j.title };
  } catch {
    return {};
  }
}

function guessKind(id: string): string {
  if (id === 'general') return 'general';
  if (id === 'items') return 'items';
  if (id.startsWith('g-')) return 'group';
  if (id.startsWith('dm-')) return 'dm';
  if (id.startsWith('s-')) return 'session';
  return 'room';
}

export function readLog(room: string, limit = 200): ChatEvent[] {
  const safe = room.replace(/[^A-Za-z0-9_+.\-]/g, '');
  const logDir = path.join(roomsDir(), safe, 'log');
  if (!fs.existsSync(logDir)) return [];
  const segments = fs
    .readdirSync(logDir)
    .filter((f) => f.endsWith('.jsonl'))
    .sort();
  const events: ChatEvent[] = [];
  for (const seg of segments) {
    const text = fs.readFileSync(path.join(logDir, seg), 'utf8');
    for (const line of text.split('\n')) {
      if (!line.endsWith('}')) continue; // still being written
      const ev = safeParse(line);
      if (ev) events.push(ev);
    }
  }
  return events.slice(-limit);
}

/** Write a drop the way the spec demands: tmp file, then an atomic rename into spool/new. */
export function postMessage(input: { room: string; text: string; by?: string; thread?: number }): string {
  const spool = path.join(chatRoot(), 'spool');
  fs.mkdirSync(path.join(spool, 'tmp'), { recursive: true });
  fs.mkdirSync(path.join(spool, 'new'), { recursive: true });
  const id = `${String(Date.now()).padStart(14, '0')}-${process.pid}-${Math.floor(Math.random() * 100000)}`;
  const drop = {
    room: input.room,
    by: input.by ?? 'host',
    text: input.text,
    thread: input.thread,
    cid: `rebuilt-${id}`,
  };
  const tmp = path.join(spool, 'tmp', `${id}.json`);
  fs.writeFileSync(tmp, JSON.stringify(drop), 'utf8');
  fs.renameSync(tmp, path.join(spool, 'new', `${id}.json`));
  return id;
}

function readTail(file: string, maxBytes: number): string {
  const stat = fs.statSync(file);
  const start = Math.max(0, stat.size - maxBytes);
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(stat.size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function safeParse(line: string): ChatEvent | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    return JSON.parse(trimmed) as ChatEvent;
  } catch {
    return null;
  }
}
