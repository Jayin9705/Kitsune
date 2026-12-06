import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
// @ts-expect-error asar-lib is dependency-free ESM JavaScript, shipped as-is
import { open } from '../scripts/asar-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const candidates = [
  path.join(root, '..', 'Kitsune-Portable', 'Kitsune-Portable', 'resources', 'app.asar'),
  path.join(root, '..', 'Kitsune-Portable', 'resources', 'app.asar'),
];
const asarPath = candidates.find((p) => fs.existsSync(p));

const align4 = (n: number): number => Math.ceil(n / 4) * 4;

/** Build a valid Chromium-pickle ASAR buffer in memory for deterministic unit testing. */
function buildSyntheticAsar(
  headerObj: Record<string, unknown>,
  blobs: Buffer[],
): Buffer {
  const jsonBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
  const jsonPadded = align4(jsonBuf.length);
  const innerSize = 4 + jsonPadded; // [jsonLen:u32][json padded]
  const outerPayload = 4 + innerSize; // [innerSize:u32][inner...]
  const headerBuf = Buffer.alloc(8 + outerPayload);
  headerBuf.writeUInt32LE(4, 0);
  headerBuf.writeUInt32LE(outerPayload, 4);
  headerBuf.writeUInt32LE(innerSize, 8);
  headerBuf.writeUInt32LE(jsonBuf.length, 12);
  jsonBuf.copy(headerBuf, 16);
  return Buffer.concat([headerBuf, ...blobs]);
}

describe.skipIf(!asarPath)('asar reader', () => {
  it('reads the shipped archive without dependencies', () => {
    const archive = open(asarPath!);
    const entries = archive.walk() as Array<[string, never]>;
    expect(entries.length).toBe(453);
    const index = entries.find(([name]) => name === '/dist/renderer/index.html');
    expect(index).toBeTruthy();
    const data = archive.read(index![1])!;
    expect(data.subarray(0, 15).toString('utf8')).toBe('<!doctype html>');
    archive.close();
  });

  it('reproduces the known main.cjs digest', () => {
    const archive = open(asarPath!);
    const entry = (archive.walk() as Array<[string, never]>).find(([name]) => name === '/dist/main.cjs')!;
    const data = archive.read(entry[1])!;
    expect(data.length).toBe(895646);
    expect(createHash('sha256').update(data).digest('hex').slice(0, 8)).toBe('5e34bb19');
    archive.close();
  });
});

describe('asar reader (synthetic)', () => {
  const tempDirs: string[] = [];

  const makeTmpFile = (name: string, content: Buffer): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-asar-test-'));
    tempDirs.push(dir);
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    return file;
  };

  afterEach(() => {
    vi.restoreAllMocks();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads multi-chunk payloads via readExact loop and skips symlinks/unpacked entries', () => {
    const hello = Buffer.from('hello kitsune 中文 🚀\n', 'utf8');
    const large = Buffer.alloc(96 * 1024);
    for (let i = 0; i < large.length; i += 1) large[i] = (i * 31) & 0xff;
    const empty = Buffer.alloc(0);

    const header = {
      files: {
        'hello.txt': { size: hello.length, offset: '0' },
        nested: {
          files: {
            'large.bin': { size: large.length, offset: String(hello.length) },
            'empty.txt': { size: 0, offset: String(hello.length + large.length) },
            'sym.txt': { link: '../hello.txt' },
            'native.node': { size: 128, unpacked: true },
          },
        },
      },
    };
    const file = makeTmpFile('ok.asar', buildSyntheticAsar(header, [hello, large, empty]));

    // Simulate short reads (max 4096 bytes per fs.readSync call) to exercise readExact loop.
    const realReadSync = fs.readSync.bind(fs);
    vi.spyOn(fs, 'readSync').mockImplementation((...args: unknown[]) => {
      const [fd, buffer, offset, length, position] = args as [
        number,
        NodeJS.ArrayBufferView,
        number,
        number,
        fs.ReadPosition | null,
      ];
      const capped = typeof length === 'number' ? Math.min(length, 4096) : length;
      return realReadSync(fd, buffer, offset, capped, position);
    });

    const archive = open(file);
    try {
      const entries = archive.walk() as Array<[string, Record<string, unknown>]>;
      const byPath = new Map(entries);
      expect([...byPath.keys()].sort()).toEqual([
        '/hello.txt',
        '/nested/empty.txt',
        '/nested/large.bin',
        '/nested/native.node',
        '/nested/sym.txt',
      ]);

      expect(archive.read(byPath.get('/hello.txt'))).toEqual(hello);
      expect(archive.read(byPath.get('/nested/large.bin'))).toEqual(large);
      expect(archive.read(byPath.get('/nested/empty.txt'))).toEqual(empty);
      // Symlinks and unpacked entries return null rather than reading out-of-bounds
      expect(archive.read(byPath.get('/nested/sym.txt'))).toBeNull();
      expect(archive.read(byPath.get('/nested/native.node'))).toBeNull();
    } finally {
      archive.close();
      // Closing twice must be idempotent
      archive.close();
    }
  });

  it('closes the file descriptor cleanly on invalid headers and rejects out-of-bounds entries', () => {
    const cases: Array<{ name: string; buf: Buffer; errRe: RegExp }> = [
      {
        name: 'too-short.asar',
        buf: Buffer.from('short'),
        errRe: /not an asar archive/,
      },
      {
        name: 'bad-magic.asar',
        buf: Buffer.alloc(32),
        errRe: /not an asar archive/,
      },
      {
        name: 'bad-header-size.asar',
        buf: (() => {
          const b = Buffer.alloc(32);
          b.writeUInt32LE(4, 0);
          b.writeUInt32LE(999999, 4);
          b.writeUInt32LE(999995, 8);
          b.writeUInt32LE(10, 12);
          return b;
        })(),
        errRe: /invalid asar header size/,
      },
      {
        name: 'bad-json-len.asar',
        buf: (() => {
          const b = Buffer.alloc(32);
          b.writeUInt32LE(4, 0);
          b.writeUInt32LE(16, 4);
          b.writeUInt32LE(12, 8);
          b.writeUInt32LE(99, 12);
          return b;
        })(),
        errRe: /invalid asar header JSON length/,
      },
      {
        name: 'corrupt-json.asar',
        buf: (() => {
          const badJson = Buffer.from('{not-json', 'utf8');
          const padded = align4(badJson.length);
          const b = Buffer.alloc(16 + padded);
          b.writeUInt32LE(4, 0);
          b.writeUInt32LE(8 + padded, 4);
          b.writeUInt32LE(4 + padded, 8);
          b.writeUInt32LE(badJson.length, 12);
          badJson.copy(b, 16);
          return b;
        })(),
        errRe: /JSON|Expected|Unexpected/i,
      },
    ];

    for (const tc of cases) {
      const file = makeTmpFile(tc.name, tc.buf);
      const closeSpy = vi.spyOn(fs, 'closeSync');
      expect(() => open(file), tc.name).toThrow(tc.errRe);
      expect(closeSpy, `FD leaked on ${tc.name}`).toHaveBeenCalledTimes(1);
      // Verify file is unlocked and immediately removable (strict on Windows)
      fs.unlinkSync(file);
      closeSpy.mockRestore();
    }

    // Valid header, but entry claims bytes beyond archive EOF
    const oobFile = makeTmpFile(
      'oob.asar',
      buildSyntheticAsar(
        { files: { 'bad.bin': { size: 1024, offset: '0' } } },
        [Buffer.from('tiny')],
      ),
    );
    const archive = open(oobFile);
    try {
      const [, meta] = (archive.walk() as Array<[string, Record<string, unknown>]>)[0];
      expect(() => archive.read(meta)).toThrow(/exceeds archive bounds/);
    } finally {
      archive.close();
    }
  });
});
