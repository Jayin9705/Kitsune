// Minimal ASAR reader (chromium pickle layout) — no dependencies.
//
//   [4][N][N-4][jsonLen][header JSON, 4-byte aligned] <file blobs>
//   data starts at align4(8 + N); each entry has {size, offset, executable?, unpacked?, link?}
import fs from 'node:fs';

const align4 = (n) => Math.ceil(n / 4) * 4;

function readExact(fd, buf, pos) {
  let offset = 0;
  while (offset < buf.length) {
    const bytesRead = fs.readSync(fd, buf, offset, buf.length - offset, pos + offset);
    if (bytesRead === 0) {
      throw new Error(`unexpected EOF while reading asar at offset ${pos + offset}`);
    }
    offset += bytesRead;
  }
  return buf;
}

export function open(archivePath) {
  const fd = fs.openSync(archivePath, 'r');
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    fs.closeSync(fd);
  };

  try {
    const fileSize = fs.fstatSync(fd).size;
    if (fileSize < 16) throw new Error('not an asar archive');

    const head = readExact(fd, Buffer.alloc(16), 0);
    if (head.readUInt32LE(0) !== 4) throw new Error('not an asar archive');
    const headerPayload = head.readUInt32LE(4);
    const baseOffset = align4(8 + headerPayload);
    const jsonLen = head.readUInt32LE(12);

    if (baseOffset < 16 || baseOffset > fileSize) {
      throw new Error('invalid asar header size');
    }
    if (jsonLen === 0 || 16 + jsonLen > baseOffset) {
      throw new Error('invalid asar header JSON length');
    }

    const jsonBuf = readExact(fd, Buffer.alloc(jsonLen), 16);
    const header = JSON.parse(jsonBuf.toString('utf8'));
    if (!header || typeof header !== 'object' || !header.files || typeof header.files !== 'object') {
      throw new Error('invalid asar header JSON');
    }

    function walk(node = header, prefix = '') {
      const out = [];
      for (const [name, meta] of Object.entries(node.files ?? {})) {
        const p = `${prefix}/${name}`;
        if (meta && typeof meta === 'object' && meta.files) out.push(...walk(meta, p));
        else out.push([p, meta]);
      }
      return out;
    }

    function read(meta) {
      if (!meta || meta.unpacked || meta.link !== undefined) return null;
      const size = Number(meta.size);
      const offset = Number(meta.offset);
      if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(offset) || offset < 0) {
        throw new Error('invalid asar entry metadata');
      }
      if (baseOffset + offset + size > fileSize) {
        throw new Error('asar entry exceeds archive bounds');
      }
      if (size === 0) return Buffer.alloc(0);
      return readExact(fd, Buffer.alloc(size), baseOffset + offset);
    }

    return { header, baseOffset, walk, read, close };
  } catch (err) {
    try {
      close();
    } catch {
      /* ignore close error */
    }
    throw err;
  }
}
