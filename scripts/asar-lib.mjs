// Minimal ASAR reader (chromium pickle layout) — no dependencies.
//
//   [4][N][N-4][jsonLen][header JSON, 4-byte aligned] <file blobs>
//   data starts at align4(8 + N); each entry has {size, offset, executable?, unpacked?}
import fs from 'node:fs';

const align4 = (n) => Math.ceil(n / 4) * 4;

export function open(archivePath) {
  const fd = fs.openSync(archivePath, 'r');
  const head = Buffer.alloc(16);
  fs.readSync(fd, head, 0, 16, 0);
  if (head.readUInt32LE(0) !== 4) throw new Error('not an asar archive');
  const headerPayload = head.readUInt32LE(4);
  const baseOffset = align4(8 + headerPayload);

  // find the JSON: it starts with {"files"
  const probe = Buffer.alloc(Math.min(baseOffset, 4 * 1024 * 1024));
  fs.readSync(fd, probe, 0, probe.length, 0);
  const start = probe.indexOf('{"files"');
  if (start < 0) throw new Error('asar header JSON not found');
  const header = JSON.parse(probe.subarray(start).toString('utf8').replace(/\0+$/, '').trimEnd());

  function walk(node = header, prefix = '') {
    const out = [];
    for (const [name, meta] of Object.entries(node.files ?? {})) {
      const p = `${prefix}/${name}`;
      if (meta.files) out.push(...walk(meta, p));
      else out.push([p, meta]);
    }
    return out;
  }

  function read(meta) {
    if (meta.unpacked) return null;
    const buf = Buffer.alloc(Number(meta.size));
    fs.readSync(fd, buf, 0, buf.length, baseOffset + Number(meta.offset));
    return buf;
  }

  return { header, baseOffset, walk, read, close: () => fs.closeSync(fd) };
}
