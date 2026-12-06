import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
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
