import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('electron', async () => {
  const nodeOs = await import('node:os');
  return {
    app: {
      isPackaged: false,
      getAppPath: () => nodeOs.tmpdir(),
      getPath: () => nodeOs.tmpdir(),
    },
  };
});

import {
  chatRoot,
  invalidateChatCache,
  isValidRoomId,
  postMessage,
  readLog,
  readRooms,
  readRoomsAsync,
} from '../electron/chat';
import type { ChatEvent } from '../shared/types';

let prevStateRoot: string | undefined;
let stateDir: string;

function writeSegment(room: string, name: string, raw: string | Buffer): string {
  const dir = path.join(chatRoot(), 'rooms', room, 'log');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, raw);
  return file;
}

function makeEvent(seq: number, text: string, ts?: string): ChatEvent {
  return {
    seq,
    ts: ts ?? `2026-12-06T00:${String(Math.floor(seq / 60) % 60).padStart(2, '0')}:${String(seq % 60).padStart(2, '0')}Z`,
    kind: 'msg',
    by: 'jay',
    text,
  };
}

beforeEach(() => {
  prevStateRoot = process.env.KITSUNE_STATE_ROOT;
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-chat-state-'));
  process.env.KITSUNE_STATE_ROOT = stateDir;
  invalidateChatCache();
});

afterEach(() => {
  invalidateChatCache();
  if (prevStateRoot === undefined) delete process.env.KITSUNE_STATE_ROOT;
  else process.env.KITSUNE_STATE_ROOT = prevStateRoot;
  fs.rmSync(stateDir, { recursive: true, force: true });
});

describe('chat storage layer (electron/chat.ts)', () => {
  it('validates room IDs strictly and rejects traversal/empty IDs across APIs', async () => {
    const valid = ['general', 'items', 'g-team_1', 'dm-jay+bot', 's-2026.12'];
    for (const id of valid) {
      expect(isValidRoomId(id), id).toBe(true);
    }

    const invalid: unknown[] = [
      '',
      '.',
      '..',
      '../escape',
      'a..b',
      'foo/bar',
      'foo\\bar',
      '-leading-dash',
      '.hidden',
      'room with spaces',
      'a'.repeat(162),
      null,
      undefined,
      123,
    ];
    for (const id of invalid) {
      expect(isValidRoomId(id), String(id)).toBe(false);
    }

    expect(readLog('..', 10)).toEqual([]);
    expect(readLog('', 10)).toEqual([]);
    expect(readLog('../secret', 10)).toEqual([]);
    expect(() => postMessage({ room: '..', text: 'bad' })).toThrow(/invalid room id/i);
    expect(() => postMessage({ room: '', text: 'bad' })).toThrow(/invalid room id/i);

    // Invalid directory names inside rooms/ must be ignored by readRooms/readRoomsAsync
    fs.mkdirSync(path.join(chatRoot(), 'rooms', '.hidden-room', 'log'), { recursive: true });
    fs.mkdirSync(path.join(chatRoot(), 'rooms', 'bad..room', 'log'), { recursive: true });
    writeSegment('general', '1.jsonl', JSON.stringify(makeEvent(1, 'ok')) + '\n');

    const syncRooms = readRooms();
    const asyncRooms = await readRoomsAsync();
    expect(syncRooms.map((r) => r.id)).toEqual(['general']);
    expect(asyncRooms).toEqual(syncRooms);
  });

  it('parses CRLF lines and drops incomplete EOF lines lacking trailing newline', async () => {
    const ev1 = makeEvent(1, 'first crlf', '2026-12-06T01:00:00Z');
    const ev2 = makeEvent(2, 'second crlf', '2026-12-06T01:01:00Z');
    const partial = JSON.stringify(makeEvent(3, 'in-flight without newline', '2026-12-06T01:02:00Z'));

    const segFile = writeSegment(
      'general',
      '1.jsonl',
      `${JSON.stringify(ev1)}\r\n${JSON.stringify(ev2)}\r\n${partial}`,
    );

    const beforeComplete = readLog('general', 10);
    expect(beforeComplete).toEqual([ev1, ev2]);

    // Rooms scan must also ignore incomplete tail and report seq 2
    const roomsBefore = readRooms();
    expect(roomsBefore[0]?.lastSeq).toBe(2);
    expect(roomsBefore[0]?.lastActivity).toBe(ev2.ts);

    // Completing the line with \r\n makes seq 3 visible after file change
    fs.appendFileSync(segFile, '\r\n', 'utf8');
    const afterComplete = readLog('general', 10);
    expect(afterComplete.map((e) => e.seq)).toEqual([1, 2, 3]);

    // When newest segment has ONLY an incomplete tail, readRooms/readRoomsAsync fall back to older segment
    writeSegment('fallback-room', '1.jsonl', JSON.stringify(makeEvent(10, 'older', '2026-12-06T02:00:00Z')) + '\n');
    writeSegment('fallback-room', '11.jsonl', '{"seq":11,"ts":"2026-12-06T02:05:00Z","text":"incomplete');

    invalidateChatCache();
    const syncRooms = readRooms();
    const asyncRooms = await readRoomsAsync();
    expect(asyncRooms).toEqual(syncRooms);
    const fb = syncRooms.find((r) => r.id === 'fallback-room');
    expect(fb?.lastSeq).toBe(10);
    expect(fb?.lastActivity).toBe('2026-12-06T02:00:00Z');
  });

  it('sorts numeric segments correctly (2.jsonl < 10.jsonl) rather than lexicographically', async () => {
    writeSegment('general', '1.jsonl', JSON.stringify(makeEvent(1, 'seg1', '2026-12-06T00:00:01Z')) + '\n');
    writeSegment('general', '2.jsonl', JSON.stringify(makeEvent(2, 'seg2', '2026-12-06T00:00:02Z')) + '\n');
    writeSegment('general', '10.jsonl', JSON.stringify(makeEvent(10, 'seg10', '2026-12-06T00:00:10Z')) + '\n');
    writeSegment('general', '11.jsonl', JSON.stringify(makeEvent(11, 'seg11', '2026-12-06T00:00:11Z')) + '\n');

    expect(readLog('general', 10).map((e) => e.seq)).toEqual([1, 2, 10, 11]);
    expect(readLog('general', 2).map((e) => e.seq)).toEqual([10, 11]);

    const roomsSync = readRooms();
    const roomsAsync = await readRoomsAsync();
    expect(roomsAsync).toEqual(roomsSync);
    expect(roomsSync[0]?.lastSeq).toBe(11);
    expect(roomsSync[0]?.segments).toBe(4);
  });

  it('preserves multibyte CJK/emoji and >32KB events across chunk boundaries with exact parity', () => {
    const expected: ChatEvent[] = [];
    // Construct events that deliberately straddle 32KB (32768-byte) reverse chunk boundaries
    // with 3-byte CJK and 4-byte emoji characters, plus a single >48KB event spanning 2 chunks.
    let seq = 1;
    for (let i = 0; i < 40; i += 1) {
      const payload = `中文测试_${i}_🦊🚀✨_${'汉'.repeat(400)}_${'🎉'.repeat(120)}`;
      expected.push(makeEvent(seq++, payload));
    }
    const hugePayload = `HUGE_START_${'狐狸🦊'.repeat(5500)}_HUGE_END`;
    expect(Buffer.byteLength(hugePayload, 'utf8')).toBeGreaterThan(48 * 1024);
    expected.push(makeEvent(seq++, hugePayload));
    for (let i = 0; i < 30; i += 1) {
      const payload = `尾部_${i}_🐱_${'字'.repeat(350)}`;
      expected.push(makeEvent(seq++, payload));
    }

    // Split across 3 segments to test cross-segment + cross-chunk reverse reading
    const seg1 = expected.slice(0, 25);
    const seg2 = expected.slice(25, 50);
    const seg3 = expected.slice(50);

    writeSegment('general', '1.jsonl', seg1.map((e) => JSON.stringify(e)).join('\n') + '\n');
    writeSegment('general', '26.jsonl', seg2.map((e) => JSON.stringify(e)).join('\n') + '\n');
    writeSegment('general', '51.jsonl', seg3.map((e) => JSON.stringify(e)).join('\n') + '\n');

    // Verify exact parity for several tail sizes including across the >48KB event
    for (const limit of [1, 10, 35, 50, 200]) {
      const got = readLog('general', limit);
      const want = expected.slice(-limit);
      expect(got, `parity mismatch for limit=${limit}`).toEqual(want);
    }
  });

  it('clamps limit to [1, 2000] and defaults invalid limits to 200', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 2050; i += 1) {
      lines.push(JSON.stringify(makeEvent(i, `m${i}`)));
    }
    writeSegment('general', '1.jsonl', lines.join('\n') + '\n');

    expect(readLog('general', 0)).toHaveLength(1);
    expect(readLog('general', -50)).toHaveLength(1);
    expect(readLog('general', 0)[0]?.seq).toBe(2050);
    expect(readLog('general', 5000)).toHaveLength(2000);
    expect(readLog('general', 5000)[0]?.seq).toBe(51);
    expect(readLog('general', Number.NaN)).toHaveLength(200);
    expect(readLog('general', Number.POSITIVE_INFINITY)).toHaveLength(200);
  });

  it('caches readLog results, invalidates cache on postMessage(), and writes atomic spool drops', async () => {
    const ev1 = makeEvent(1, 'initial', '2026-12-06T03:00:00Z');
    const seg = writeSegment('general', '1.jsonl', JSON.stringify(ev1) + '\n');

    const first = readLog('general', 50);
    expect(first).toEqual([ev1]);
    // Returned array must be a defensive copy so caller mutation doesn't poison cache
    first.push(makeEvent(999, 'mutated'));
    expect(readLog('general', 50)).toEqual([ev1]);

    // Spy on fs.openSync to prove warm read hits cache (0 segment opens)
    const openSpy = vi.spyOn(fs, 'openSync');
    expect(readLog('general', 50)).toEqual([ev1]);
    expect(openSpy).not.toHaveBeenCalled();

    // Post message -> atomic spool write + cache invalidation for 'general'
    const dropId = postMessage({ room: 'general', text: 'hello spool', by: 'jay', thread: 1 });
    expect(dropId).toMatch(/^\d{14}-\d+-[0-9a-f]{12}$/);

    const spoolNew = path.join(chatRoot(), 'spool', 'new', `${dropId}.json`);
    const spoolTmpDir = path.join(chatRoot(), 'spool', 'tmp');
    expect(fs.existsSync(spoolNew)).toBe(true);
    expect(fs.readdirSync(spoolTmpDir)).toEqual([]);
    const parsedDrop = JSON.parse(fs.readFileSync(spoolNew, 'utf8')) as Record<string, unknown>;
    expect(parsedDrop).toMatchObject({
      room: 'general',
      by: 'jay',
      text: 'hello spool',
      thread: 1,
      cid: `rebuilt-${dropId}`,
    });

    // Immediately after postMessage() — even before the segment file changes on disk —
    // the cache for 'general' must already be invalidated so readLog re-opens the segment.
    expect(readLog('general', 50)).toEqual([ev1]);
    expect(openSpy).toHaveBeenCalledTimes(1);

    // Subsequent append is also picked up cleanly
    const ev2 = makeEvent(2, 'after post', '2026-12-06T03:01:00Z');
    fs.appendFileSync(seg, JSON.stringify(ev2) + '\n', 'utf8');
    const afterPost = readLog('general', 50);
    expect(afterPost).toEqual([ev1, ev2]);
    openSpy.mockRestore();

    // Verify readRooms & readRoomsAsync parity with room.json metadata
    fs.writeFileSync(
      path.join(chatRoot(), 'rooms', 'general', 'room.json'),
      JSON.stringify({ roomKind: 'general', title: 'Main Room' }),
      'utf8',
    );
    writeSegment('dm-bot', '1.jsonl', JSON.stringify(makeEvent(5, 'ping', '2026-12-06T04:00:00Z')) + '\n');

    invalidateChatCache();
    const syncRooms = readRooms();
    invalidateChatCache();
    const asyncRooms = await readRoomsAsync();
    expect(asyncRooms).toEqual(syncRooms);
    expect(syncRooms.map((r) => r.id)).toEqual(['dm-bot', 'general']);
    expect(syncRooms[1]).toMatchObject({
      id: 'general',
      kind: 'general',
      title: 'Main Room',
      lastSeq: 2,
      lastActivity: '2026-12-06T03:01:00Z',
      segments: 1,
    });
  });
});
