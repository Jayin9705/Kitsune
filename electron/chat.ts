import crypto from 'node:crypto';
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
 * A line is complete only if it ends with "\n" (LF or CRLF) — the last line of the newest
 * segment may still be in-flight while the local backend appends to it.
 */

const ROOM_ID_RE = /^[a-z0-9][a-z0-9._+-]{0,159}$/i;
const DEFAULT_LIMIT = 200;
const MIN_LIMIT = 1;
const MAX_LIMIT = 2000;
const LOG_CHUNK_BYTES = 32 * 1024;
const ROOM_SCAN_CHUNK_BYTES = 4 * 1024;
const ROOM_META_FALLBACK_SCAN_BYTES = 64 * 1024;
const MAX_LINE_BYTES = 4 * 1024 * 1024;
const MAX_LOG_CACHE_ENTRIES = 64;

interface LogCacheEntry {
  segCount: number;
  newestName: string;
  newestMtimeMs: number;
  newestSize: number;
  events: ChatEvent[];
}

interface RoomCard {
  kind?: string;
  title?: string;
}

interface RoomCacheEntry {
  logDirMtimeMs: number;
  segments: string[];
  olderSegmentSizes: Map<string, number>;
  olderBytes: number;
  newestName: string | null;
  newestMtimeMs: number;
  newestSize: number;
  lastSeq: number;
  lastActivity: string | null;
  cardExists: boolean;
  cardMtimeMs: number;
  cardSize: number;
  card: RoomCard;
}

const logCache = new Map<string, LogCacheEntry>();
const roomCache = new Map<string, RoomCacheEntry>();

export function chatRoot(): string {
  return path.join(homeDir(), 'chat');
}

function roomsDir(): string {
  return path.join(chatRoot(), 'rooms');
}

export function isValidRoomId(room: unknown): room is string {
  if (typeof room !== 'string') return false;
  return ROOM_ID_RE.test(room) && !room.includes('..');
}

export function invalidateChatCache(room?: string): void {
  if (!room) {
    logCache.clear();
    roomCache.clear();
    return;
  }
  const dirPrefix = path.join(roomsDir(), room);
  const logPrefix = path.join(dirPrefix, 'log') + '\0';
  for (const key of logCache.keys()) {
    if (key.startsWith(logPrefix)) logCache.delete(key);
  }
  roomCache.delete(dirPrefix);
}

function clampLimit(limit: unknown): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return DEFAULT_LIMIT;
  const n = Math.trunc(limit);
  if (n < MIN_LIMIT) return MIN_LIMIT;
  if (n > MAX_LIMIT) return MAX_LIMIT;
  return n;
}

function compareSegments(a: string, b: string): number {
  const na = Number.parseInt(a, 10);
  const nb = Number.parseInt(b, 10);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) {
    return na - nb;
  }
  return a.localeCompare(b);
}

function statSafe(file: string): fs.Stats | null {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
}

async function statSafeAsync(file: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.stat(file);
  } catch {
    return null;
  }
}

function safeParse(line: string): ChatEvent | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    return parsed as ChatEvent;
  } catch {
    return null;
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

function readExactSync(fd: number, buf: Buffer, pos: number): number {
  let offset = 0;
  while (offset < buf.length) {
    const n = fs.readSync(fd, buf, offset, buf.length - offset, pos + offset);
    if (n <= 0) break;
    offset += n;
  }
  return offset;
}

async function readExactAsync(fh: fs.promises.FileHandle, buf: Buffer, pos: number): Promise<number> {
  let offset = 0;
  while (offset < buf.length) {
    const { bytesRead } = await fh.read(buf, offset, buf.length - offset, pos + offset);
    if (bytesRead <= 0) break;
    offset += bytesRead;
  }
  return offset;
}

/**
 * Stateful backward line scanner over raw UTF-8 byte chunks.
 * Splits strictly on 0x0A (`\n`) before UTF-8 decoding so multibyte CJK/emoji
 * sequences spanning chunk boundaries are never split or corrupted, handles CRLF
 * via `trimEnd()`, and drops an incomplete trailing line when EOF lacks `\n`.
 */
class ReverseLineScanner {
  private atEof = true;
  private discardIncompleteTail = false;
  private tailRemainder: Buffer = Buffer.alloc(0);

  /**
   * Feeds the next earlier byte chunk `[start, start + chunk.length)` and invokes
   * `onLine` for each complete line in reverse (newest-to-oldest) order.
   * Returning `false` from `onLine` stops scanning immediately.
   */
  feed(chunk: Buffer, start: number, onLine: (line: string) => boolean): boolean {
    const combined =
      this.tailRemainder.length > 0 ? Buffer.concat([chunk, this.tailRemainder]) : chunk;
    this.tailRemainder = Buffer.alloc(0);
    if (combined.length === 0) return true;

    let lineEnd = combined.length - 1;

    if (this.atEof) {
      this.atEof = false;
      if (combined[lineEnd] !== 0x0a) {
        this.discardIncompleteTail = true;
      }
    }

    if (this.discardIncompleteTail) {
      const lastNl = combined.lastIndexOf(0x0a);
      if (lastNl === -1) {
        return true;
      }
      this.discardIncompleteTail = false;
      lineEnd = lastNl;
    }

    // Invariant: `combined[lineEnd]` is 0x0A (the newline terminating the line ending here).
    while (lineEnd >= 0) {
      if (lineEnd === 0) {
        if (start > 0) {
          this.tailRemainder = Buffer.from(combined.subarray(0, 1));
        }
        break;
      }

      const prevNl = combined.lastIndexOf(0x0a, lineEnd - 1);
      if (prevNl === -1) {
        if (start === 0) {
          if (lineEnd > 0) {
            const line = combined.subarray(0, lineEnd).toString('utf8').trimEnd();
            if (line && !onLine(line)) return false;
          }
        } else if (lineEnd + 1 <= MAX_LINE_BYTES) {
          this.tailRemainder = Buffer.from(combined.subarray(0, lineEnd + 1));
        }
        break;
      }

      if (lineEnd > prevNl + 1) {
        const line = combined.subarray(prevNl + 1, lineEnd).toString('utf8').trimEnd();
        if (line && !onLine(line)) return false;
      }
      lineEnd = prevNl;
    }

    return true;
  }
}

/**
 * Reads up to `needed` complete ChatEvents backward from EOF of a single segment.
 * Appends discovered events in reverse (newest-first) order to `outReverse`.
 */
function readSegmentEventsReverseSync(file: string, needed: number, outReverse: ChatEvent[]): void {
  if (needed <= 0) return;
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size === 0) return;

    const scanner = new ReverseLineScanner();
    const readBuf = Buffer.allocUnsafe(Math.min(LOG_CHUNK_BYTES, st.size));
    let pos = st.size;
    let count = 0;

    while (pos > 0 && count < needed) {
      const len = Math.min(readBuf.length, pos);
      const start = pos - len;
      const slice = len === readBuf.length ? readBuf : readBuf.subarray(0, len);
      const bytesRead = readExactSync(fd, slice, start);
      pos = start;
      if (bytesRead <= 0) break;

      const keepGoing = scanner.feed(slice.subarray(0, bytesRead), start, (line) => {
        const ev = safeParse(line);
        if (!ev) return true;
        outReverse.push(ev);
        count += 1;
        return count < needed;
      });
      if (!keepGoing) break;
    }
  } catch {
    /* ignore concurrently rotated/removed segment */
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

interface SegmentMeta {
  found: boolean;
  lastSeq: number;
  lastActivity: string | null;
}

/**
 * Scans a single segment backward in 4KB chunks to extract the latest `seq` and `ts`,
 * stopping immediately on the first complete JSON event carrying both fields.
 */
function scanSegmentMetaSync(file: string): SegmentMeta {
  let fd: number | null = null;
  let found = false;
  let lastSeq = 0;
  let lastActivity: string | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size === 0) return { found, lastSeq, lastActivity };

    const scanner = new ReverseLineScanner();
    const readBuf = Buffer.allocUnsafe(Math.min(ROOM_SCAN_CHUNK_BYTES, st.size));
    let pos = st.size;
    let bytesScannedAfterFirst = 0;

    while (pos > 0) {
      const len = Math.min(readBuf.length, pos);
      const start = pos - len;
      const slice = len === readBuf.length ? readBuf : readBuf.subarray(0, len);
      const bytesRead = readExactSync(fd, slice, start);
      pos = start;
      if (bytesRead <= 0) break;

      const hadFound = found;
      const keepGoing = scanner.feed(slice.subarray(0, bytesRead), start, (line) => {
        const ev = safeParse(line);
        if (!ev) return true;
        found = true;
        if (typeof ev.seq === 'number' && ev.seq > lastSeq) lastSeq = ev.seq;
        if (typeof ev.ts === 'string' && ev.ts && (!lastActivity || ev.ts > lastActivity)) {
          lastActivity = ev.ts;
        }
        return !(lastSeq > 0 && lastActivity !== null);
      });
      if (!keepGoing) break;
      if (hadFound || found) {
        bytesScannedAfterFirst += bytesRead;
        if (bytesScannedAfterFirst >= ROOM_META_FALLBACK_SCAN_BYTES) break;
      }
    }
  } catch {
    /* ignore concurrently rotated/removed segment */
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
  return { found, lastSeq, lastActivity };
}

async function scanSegmentMetaAsync(file: string): Promise<SegmentMeta> {
  let fh: fs.promises.FileHandle | null = null;
  let found = false;
  let lastSeq = 0;
  let lastActivity: string | null = null;
  try {
    fh = await fs.promises.open(file, 'r');
    const st = await fh.stat();
    if (!st.isFile() || st.size === 0) return { found, lastSeq, lastActivity };

    const scanner = new ReverseLineScanner();
    const readBuf = Buffer.allocUnsafe(Math.min(ROOM_SCAN_CHUNK_BYTES, st.size));
    let pos = st.size;
    let bytesScannedAfterFirst = 0;

    while (pos > 0) {
      const len = Math.min(readBuf.length, pos);
      const start = pos - len;
      const slice = len === readBuf.length ? readBuf : readBuf.subarray(0, len);
      const bytesRead = await readExactAsync(fh, slice, start);
      pos = start;
      if (bytesRead <= 0) break;

      const hadFound = found;
      const keepGoing = scanner.feed(slice.subarray(0, bytesRead), start, (line) => {
        const ev = safeParse(line);
        if (!ev) return true;
        found = true;
        if (typeof ev.seq === 'number' && ev.seq > lastSeq) lastSeq = ev.seq;
        if (typeof ev.ts === 'string' && ev.ts && (!lastActivity || ev.ts > lastActivity)) {
          lastActivity = ev.ts;
        }
        return !(lastSeq > 0 && lastActivity !== null);
      });
      if (!keepGoing) break;
      if (hadFound || found) {
        bytesScannedAfterFirst += bytesRead;
        if (bytesScannedAfterFirst >= ROOM_META_FALLBACK_SCAN_BYTES) break;
      }
    }
  } catch {
    /* ignore concurrently rotated/removed segment */
  } finally {
    if (fh !== null) {
      try {
        await fh.close();
      } catch {
        /* ignore */
      }
    }
  }
  return { found, lastSeq, lastActivity };
}

function parseRoomCardText(text: string): RoomCard {
  try {
    const j = JSON.parse(text) as { roomKind?: unknown; title?: unknown };
    return {
      kind: typeof j?.roomKind === 'string' ? j.roomKind : undefined,
      title: typeof j?.title === 'string' ? j.title : undefined,
    };
  } catch {
    return {};
  }
}

function readRoomCardCachedSync(
  dir: string,
  prev: RoomCacheEntry | undefined,
): { cardExists: boolean; cardMtimeMs: number; cardSize: number; card: RoomCard } {
  const file = path.join(dir, 'room.json');
  const st = statSafe(file);
  if (!st || !st.isFile()) {
    return { cardExists: false, cardMtimeMs: 0, cardSize: 0, card: {} };
  }
  if (prev && prev.cardExists && prev.cardMtimeMs === st.mtimeMs && prev.cardSize === st.size) {
    return { cardExists: true, cardMtimeMs: st.mtimeMs, cardSize: st.size, card: prev.card };
  }
  try {
    const card = parseRoomCardText(fs.readFileSync(file, 'utf8'));
    return { cardExists: true, cardMtimeMs: st.mtimeMs, cardSize: st.size, card };
  } catch {
    return { cardExists: false, cardMtimeMs: 0, cardSize: 0, card: {} };
  }
}

async function readRoomCardCachedAsync(
  dir: string,
  prev: RoomCacheEntry | undefined,
): Promise<{ cardExists: boolean; cardMtimeMs: number; cardSize: number; card: RoomCard }> {
  const file = path.join(dir, 'room.json');
  const st = await statSafeAsync(file);
  if (!st || !st.isFile()) {
    return { cardExists: false, cardMtimeMs: 0, cardSize: 0, card: {} };
  }
  if (prev && prev.cardExists && prev.cardMtimeMs === st.mtimeMs && prev.cardSize === st.size) {
    return { cardExists: true, cardMtimeMs: st.mtimeMs, cardSize: st.size, card: prev.card };
  }
  try {
    const card = parseRoomCardText(await fs.promises.readFile(file, 'utf8'));
    return { cardExists: true, cardMtimeMs: st.mtimeMs, cardSize: st.size, card };
  } catch {
    return { cardExists: false, cardMtimeMs: 0, cardSize: 0, card: {} };
  }
}

function readSingleRoomSync(dir: string, id: string): ChatRoom {
  const prev = roomCache.get(dir);
  const cardInfo = readRoomCardCachedSync(dir, prev);
  const logDir = path.join(dir, 'log');
  const logDirStat = statSafe(logDir);

  if (!logDirStat || !logDirStat.isDirectory()) {
    roomCache.delete(dir);
    return {
      id,
      kind: cardInfo.card.kind ?? guessKind(id),
      title: cardInfo.card.title ?? '',
      lastSeq: 0,
      lastActivity: null,
      segments: 0,
      bytes: 0,
    };
  }

  let segments: string[];
  let olderSegmentSizes: Map<string, number>;
  let olderBytes: number;
  let newestName: string | null;
  let newestStat: fs.Stats | null = null;
  let logDirUnchanged = false;

  if (prev && prev.logDirMtimeMs === logDirStat.mtimeMs) {
    logDirUnchanged = true;
    segments = prev.segments;
    olderSegmentSizes = prev.olderSegmentSizes;
    olderBytes = prev.olderBytes;
    newestName = prev.newestName;
    if (newestName) {
      newestStat = statSafe(path.join(logDir, newestName));
      if (!newestStat || !newestStat.isFile()) {
        // Segment disappeared despite directory mtime match — rescan directory.
        logDirUnchanged = false;
      }
    }
  } else {
    segments = [];
    olderSegmentSizes = new Map<string, number>();
    olderBytes = 0;
    newestName = null;
  }

  if (!logDirUnchanged) {
    try {
      segments = fs
        .readdirSync(logDir)
        .filter((f) => f.endsWith('.jsonl'))
        .sort(compareSegments);
    } catch {
      segments = [];
    }
    olderSegmentSizes = new Map<string, number>();
    olderBytes = 0;
    const prevSizes = prev?.olderSegmentSizes;
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i];
      const cachedSz = prevSizes?.get(seg);
      if (cachedSz !== undefined) {
        olderSegmentSizes.set(seg, cachedSz);
        olderBytes += cachedSz;
      } else {
        const st = statSafe(path.join(logDir, seg));
        if (st && st.isFile()) {
          olderSegmentSizes.set(seg, st.size);
          olderBytes += st.size;
        }
      }
    }
    newestName = segments.length > 0 ? segments[segments.length - 1] : null;
    newestStat = newestName ? statSafe(path.join(logDir, newestName)) : null;
  }

  const newestMtimeMs = newestStat?.isFile() ? newestStat.mtimeMs : 0;
  const newestSize = newestStat?.isFile() ? newestStat.size : 0;
  const bytes = olderBytes + newestSize;

  let lastSeq = 0;
  let lastActivity: string | null = null;

  if (
    logDirUnchanged &&
    prev &&
    prev.newestName === newestName &&
    prev.newestMtimeMs === newestMtimeMs &&
    prev.newestSize === newestSize
  ) {
    lastSeq = prev.lastSeq;
    lastActivity = prev.lastActivity;
  } else {
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      const meta = scanSegmentMetaSync(path.join(logDir, segments[i]));
      if (meta.lastSeq > lastSeq) lastSeq = meta.lastSeq;
      if (meta.lastActivity && (!lastActivity || meta.lastActivity > lastActivity)) {
        lastActivity = meta.lastActivity;
      }
      if (meta.found) break;
    }
  }

  roomCache.set(dir, {
    logDirMtimeMs: logDirStat.mtimeMs,
    segments,
    olderSegmentSizes,
    olderBytes,
    newestName,
    newestMtimeMs,
    newestSize,
    lastSeq,
    lastActivity,
    ...cardInfo,
  });

  return {
    id,
    kind: cardInfo.card.kind ?? guessKind(id),
    title: cardInfo.card.title ?? '',
    lastSeq,
    lastActivity,
    segments: segments.length,
    bytes,
  };
}

async function readSingleRoomAsync(dir: string, id: string): Promise<ChatRoom> {
  const prev = roomCache.get(dir);
  const logDir = path.join(dir, 'log');
  const [cardInfo, logDirStat] = await Promise.all([
    readRoomCardCachedAsync(dir, prev),
    statSafeAsync(logDir),
  ]);

  if (!logDirStat || !logDirStat.isDirectory()) {
    roomCache.delete(dir);
    return {
      id,
      kind: cardInfo.card.kind ?? guessKind(id),
      title: cardInfo.card.title ?? '',
      lastSeq: 0,
      lastActivity: null,
      segments: 0,
      bytes: 0,
    };
  }

  let segments: string[];
  let olderSegmentSizes: Map<string, number>;
  let olderBytes: number;
  let newestName: string | null;
  let newestStat: fs.Stats | null = null;
  let logDirUnchanged = false;

  if (prev && prev.logDirMtimeMs === logDirStat.mtimeMs) {
    logDirUnchanged = true;
    segments = prev.segments;
    olderSegmentSizes = prev.olderSegmentSizes;
    olderBytes = prev.olderBytes;
    newestName = prev.newestName;
    if (newestName) {
      newestStat = await statSafeAsync(path.join(logDir, newestName));
      if (!newestStat || !newestStat.isFile()) {
        logDirUnchanged = false;
      }
    }
  } else {
    segments = [];
    olderSegmentSizes = new Map<string, number>();
    olderBytes = 0;
    newestName = null;
  }

  if (!logDirUnchanged) {
    try {
      segments = (await fs.promises.readdir(logDir))
        .filter((f) => f.endsWith('.jsonl'))
        .sort(compareSegments);
    } catch {
      segments = [];
    }
    olderSegmentSizes = new Map<string, number>();
    olderBytes = 0;
    const prevSizes = prev?.olderSegmentSizes;
    const missingOlder: string[] = [];
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i];
      const cachedSz = prevSizes?.get(seg);
      if (cachedSz !== undefined) {
        olderSegmentSizes.set(seg, cachedSz);
        olderBytes += cachedSz;
      } else {
        missingOlder.push(seg);
      }
    }
    newestName = segments.length > 0 ? segments[segments.length - 1] : null;
    const [olderStats, newestSt] = await Promise.all([
      Promise.all(missingOlder.map((seg) => statSafeAsync(path.join(logDir, seg)))),
      newestName ? statSafeAsync(path.join(logDir, newestName)) : Promise.resolve(null),
    ]);
    for (let i = 0; i < missingOlder.length; i += 1) {
      const st = olderStats[i];
      if (st && st.isFile()) {
        olderSegmentSizes.set(missingOlder[i], st.size);
        olderBytes += st.size;
      }
    }
    newestStat = newestSt;
  }

  const newestMtimeMs = newestStat?.isFile() ? newestStat.mtimeMs : 0;
  const newestSize = newestStat?.isFile() ? newestStat.size : 0;
  const bytes = olderBytes + newestSize;

  let lastSeq = 0;
  let lastActivity: string | null = null;

  if (
    logDirUnchanged &&
    prev &&
    prev.newestName === newestName &&
    prev.newestMtimeMs === newestMtimeMs &&
    prev.newestSize === newestSize
  ) {
    lastSeq = prev.lastSeq;
    lastActivity = prev.lastActivity;
  } else {
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      const meta = await scanSegmentMetaAsync(path.join(logDir, segments[i]));
      if (meta.lastSeq > lastSeq) lastSeq = meta.lastSeq;
      if (meta.lastActivity && (!lastActivity || meta.lastActivity > lastActivity)) {
        lastActivity = meta.lastActivity;
      }
      if (meta.found) break;
    }
  }

  roomCache.set(dir, {
    logDirMtimeMs: logDirStat.mtimeMs,
    segments,
    olderSegmentSizes,
    olderBytes,
    newestName,
    newestMtimeMs,
    newestSize,
    lastSeq,
    lastActivity,
    ...cardInfo,
  });

  return {
    id,
    kind: cardInfo.card.kind ?? guessKind(id),
    title: cardInfo.card.title ?? '',
    lastSeq,
    lastActivity,
    segments: segments.length,
    bytes,
  };
}

function pruneStaleRoomCache(base: string, activeDirs: Set<string>): void {
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  for (const key of roomCache.keys()) {
    if (key.startsWith(prefix) && !activeDirs.has(key)) {
      roomCache.delete(key);
    }
  }
}

export function readRooms(): ChatRoom[] {
  const base = roomsDir();
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return [];
  }
  const rooms: ChatRoom[] = [];
  const activeDirs = new Set<string>();
  for (const ent of entries) {
    const id = ent.name;
    if (!isValidRoomId(id)) continue;
    const dir = path.join(base, id);
    if (!ent.isDirectory()) {
      if (!ent.isSymbolicLink() || !statSafe(dir)?.isDirectory()) continue;
    }
    activeDirs.add(dir);
    try {
      rooms.push(readSingleRoomSync(dir, id));
    } catch {
      /* skip room removed mid-scan */
    }
  }
  pruneStaleRoomCache(base, activeDirs);
  return rooms.sort((a, b) => (b.lastActivity ?? '').localeCompare(a.lastActivity ?? ''));
}

/** Async non-blocking room listing for IPC (`0ms` main-thread sync I/O block). */
export async function readRoomsAsync(): Promise<ChatRoom[]> {
  const base = roomsDir();
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(base, { withFileTypes: true });
  } catch {
    return [];
  }
  const candidates: Array<{ id: string; dir: string; isSymlink: boolean }> = [];
  for (const ent of entries) {
    const id = ent.name;
    if (!isValidRoomId(id)) continue;
    if (ent.isDirectory()) {
      candidates.push({ id, dir: path.join(base, id), isSymlink: false });
    } else if (ent.isSymbolicLink()) {
      candidates.push({ id, dir: path.join(base, id), isSymlink: true });
    }
  }
  const activeDirs = new Set<string>();
  const settled = await Promise.all(
    candidates.map(async ({ id, dir, isSymlink }) => {
      try {
        if (isSymlink) {
          const st = await statSafeAsync(dir);
          if (!st || !st.isDirectory()) return null;
        }
        activeDirs.add(dir);
        return await readSingleRoomAsync(dir, id);
      } catch {
        return null;
      }
    }),
  );
  pruneStaleRoomCache(base, activeDirs);
  const rooms = settled.filter((r): r is ChatRoom => r !== null);
  return rooms.sort((a, b) => (b.lastActivity ?? '').localeCompare(a.lastActivity ?? ''));
}

export function readLog(room: string, limit = DEFAULT_LIMIT): ChatEvent[] {
  if (!isValidRoomId(room)) return [];
  const clamped = clampLimit(limit);
  const logDir = path.join(roomsDir(), room, 'log');

  let segments: string[];
  try {
    segments = fs
      .readdirSync(logDir)
      .filter((f) => f.endsWith('.jsonl'))
      .sort(compareSegments);
  } catch {
    return [];
  }
  if (segments.length === 0) return [];

  const newestName = segments[segments.length - 1];
  const newestStat = statSafe(path.join(logDir, newestName));
  const newestMtimeMs = newestStat?.isFile() ? newestStat.mtimeMs : 0;
  const newestSize = newestStat?.isFile() ? newestStat.size : 0;

  const cacheKey = `${logDir}\0${clamped}`;
  const cached = logCache.get(cacheKey);
  if (
    cached &&
    cached.segCount === segments.length &&
    cached.newestName === newestName &&
    cached.newestMtimeMs === newestMtimeMs &&
    cached.newestSize === newestSize
  ) {
    return cached.events.slice();
  }

  const collectedReverse: ChatEvent[] = [];
  for (let i = segments.length - 1; i >= 0 && collectedReverse.length < clamped; i -= 1) {
    const remaining = clamped - collectedReverse.length;
    readSegmentEventsReverseSync(path.join(logDir, segments[i]), remaining, collectedReverse);
  }
  collectedReverse.reverse();

  if (logCache.size >= MAX_LOG_CACHE_ENTRIES && !logCache.has(cacheKey)) {
    const oldestKey = logCache.keys().next().value;
    if (oldestKey !== undefined) logCache.delete(oldestKey);
  }
  logCache.set(cacheKey, {
    segCount: segments.length,
    newestName,
    newestMtimeMs,
    newestSize,
    events: collectedReverse,
  });

  return collectedReverse.slice();
}

/** Write a drop the way the spec demands: exclusive tmp file, then an atomic rename into spool/new. */
export function postMessage(input: { room: string; text: string; by?: string; thread?: number }): string {
  if (!isValidRoomId(input?.room)) {
    throw new Error(`invalid room id: ${String(input?.room ?? '')}`);
  }
  const spool = path.join(chatRoot(), 'spool');
  fs.mkdirSync(path.join(spool, 'tmp'), { recursive: true });
  fs.mkdirSync(path.join(spool, 'new'), { recursive: true });
  const id = `${String(Date.now()).padStart(14, '0')}-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const drop = {
    room: input.room,
    by: input.by ?? 'host',
    text: input.text,
    thread: input.thread,
    cid: `rebuilt-${id}`,
  };
  const tmp = path.join(spool, 'tmp', `${id}.json`);
  const dest = path.join(spool, 'new', `${id}.json`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(drop), { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(tmp, dest);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore cleanup error */
    }
    throw err;
  }
  invalidateChatCache(input.room);
  return id;
}
