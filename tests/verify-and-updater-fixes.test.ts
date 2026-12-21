import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PortableUpdater, type GitHubRelease } from '../electron/updater';
import { runVerificationGate } from '../server/agent-dispatch-verify';

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function makeFakeRelease(version: string, zipBytes: Buffer): GitHubRelease {
  const assetName = `Kitsune-v${version}-win-x64-portable.zip`;
  return {
    tag_name: `v${version}`,
    name: `Kitsune v${version}`,
    body: [
      `## Kitsune v${version}`,
      `- Package: \`${assetName}\``,
      `- SHA-256: \`${sha256Hex(zipBytes)}\``,
    ].join('\n'),
    html_url: `https://github.com/Jayin9705/Kitsune/releases/tag/v${version}`,
    published_at: '2026-12-20T00:00:00Z',
    assets: [
      {
        name: assetName,
        size: zipBytes.byteLength,
        browser_download_url: `https://github.com/Jayin9705/Kitsune/releases/download/v${version}/${assetName}`,
      },
    ],
  };
}

function makeValidStagedPortable(stagingDir: string): void {
  const pkgRoot = path.join(stagingDir, 'Kitsune-win-x64-portable');
  const mainCjs = path.join(pkgRoot, 'resources', 'app', 'dist-electron', 'main.cjs');
  fs.mkdirSync(path.dirname(mainCjs), { recursive: true });
  fs.writeFileSync(path.join(pkgRoot, 'Kitsune.exe'), 'updated-exe', 'utf8');
  fs.writeFileSync(mainCjs, '// updated main', 'utf8');
}

let tempRoot: string;
let prevStateRoot: string | undefined;

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-verify-updater-'));
  prevStateRoot = process.env.KITSUNE_STATE_ROOT;
  process.env.KITSUNE_STATE_ROOT = path.join(tempRoot, 'state');
});

afterEach(() => {
  vi.restoreAllMocks();
  if (prevStateRoot === undefined) delete process.env.KITSUNE_STATE_ROOT;
  else process.env.KITSUNE_STATE_ROOT = prevStateRoot;
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('runVerificationGate shell quoting', () => {
  it('propagates non-zero exit code for quoted node -e command', async () => {
    const res = await runVerificationGate(tempRoot, 'node -e "process.exit(3)"');
    expect(res.status).toBe('failed');
    expect(res.exitCode).toBe(3);
  });

  it('passes exit code 0 and preserves quoted stdout', async () => {
    const res0 = await runVerificationGate(tempRoot, 'node -e "process.exit(0)"');
    expect(res0.status).toBe('passed');
    expect(res0.exitCode).toBe(0);

    const resOut = await runVerificationGate(tempRoot, 'node -e "console.log(\'VERIFY_OK_123\')"');
    expect(resOut.status).toBe('passed');
    expect(resOut.exitCode).toBe(0);
    expect(resOut.outputTail).toContain('VERIFY_OK_123');
  });

  it('preserves spaces inside quoted arguments and captures stderr + exit code', async () => {
    const res = await runVerificationGate(
      tempRoot,
      'node -e "console.log(\'a b c\'); console.error(\'ERR_TAG\'); process.exit(7)"',
    );
    expect(res.status).toBe('failed');
    expect(res.exitCode).toBe(7);
    expect(res.outputTail).toContain('a b c');
    expect(res.outputTail).toContain('ERR_TAG');
  });

  it('handles chained commands accurately', async () => {
    const res = await runVerificationGate(
      tempRoot,
      'node -e "console.log(\'STEP1\')" && node -e "process.exit(4)"',
    );
    expect(res.status).toBe('failed');
    expect(res.exitCode).toBe(4);
    expect(res.outputTail).toContain('STEP1');
  });

  it('handles quoted executable paths containing spaces', async () => {
    const spacedDir = path.join(tempRoot, 'bin with spaces');
    fs.mkdirSync(spacedDir, { recursive: true });
    const exeName = process.platform === 'win32' ? 'node-copy.exe' : 'node-copy';
    const exeCopy = path.join(spacedDir, exeName);
    fs.copyFileSync(process.execPath, exeCopy);
    if (process.platform !== 'win32') {
      fs.chmodSync(exeCopy, 0o755);
    }
    const res = await runVerificationGate(
      tempRoot,
      `"${exeCopy}" -e "console.log('SPACED_OK'); process.exit(5)"`,
    );
    expect(res.status).toBe('failed');
    expect(res.exitCode).toBe(5);
    expect(res.outputTail).toContain('SPACED_OK');
  });
});

describe('PortableUpdater write-stream error handling', () => {
  function createUpdater(homeDir: string, fetchImpl: typeof fetch, extractZip?: (zipPath: string, destDir: string) => Promise<void>) {
    return new PortableUpdater({
      currentVersion: '1.2.10',
      homeDir,
      isPackaged: true,
      exePath: path.join(tempRoot, 'Kitsune.exe'),
      platform: 'win32',
      electronVersion: '35.0.0',
      fetchImpl,
      extractZip,
      tempDir: path.join(tempRoot, 'tmp'),
    });
  }

  it('handles async write-stream error while response read is pending without crashing', async () => {
    const homeDir = path.join(tempRoot, 'home-enospc');
    const payload = Buffer.from('fake-zip-payload');
    const release = makeFakeRelease('1.2.11', payload);

    let readerCancelled = false;
    let fakeStreamRef: (EventEmitter & {
      destroyed: boolean;
      closed: boolean;
      write: () => boolean;
      end: () => void;
      destroy: () => void;
    }) | null = null;
    let createdDestPath = '';
    let destroyCalls = 0;

    const origCreateWriteStream = fs.createWriteStream.bind(fs);
    vi.spyOn(fs, 'createWriteStream').mockImplementation((filePath: fs.PathLike, ...args: unknown[]) => {
      if (String(filePath).endsWith('package.zip.tmp')) {
        createdDestPath = String(filePath);
        fs.writeFileSync(createdDestPath, 'partial-bytes');
        const emitter = new EventEmitter() as EventEmitter & {
          destroyed: boolean;
          closed: boolean;
          write: () => boolean;
          end: () => void;
          destroy: () => void;
        };
        emitter.destroyed = false;
        emitter.closed = false;
        emitter.write = () => true;
        emitter.end = () => undefined;
        emitter.destroy = () => {
          destroyCalls += 1;
          emitter.destroyed = true;
          // Emit a second error during destroy to verify persistent listener + no double-settle.
          queueMicrotask(() => {
            emitter.emit('error', new Error('EBADF: secondary destroy error'));
            emitter.closed = true;
            emitter.emit('close');
          });
        };
        fakeStreamRef = emitter;
        return emitter as unknown as fs.WriteStream;
      }
      return origCreateWriteStream(filePath, ...(args as [never]));
    });

    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown) => uncaught.push(err);
    process.on('uncaughtException', onUncaught);

    try {
      const fetchImpl: typeof fetch = async (input) => {
        const url = String(input);
        if (url.includes('/releases/latest')) {
          return new Response(JSON.stringify(release), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        const hangingStream = new ReadableStream<Uint8Array>({
          start() {
            setTimeout(() => {
              fakeStreamRef?.emit('error', Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }));
            }, 20);
          },
          cancel() {
            readerCancelled = true;
          },
        });
        return new Response(hangingStream, {
          status: 200,
          headers: { 'content-length': String(payload.byteLength) },
        });
      };

      const updater = createUpdater(homeDir, fetchImpl);
      const status = await updater.downloadUpdate();

      expect(status.phase).toBe('error');
      expect(status.error).toContain('ENOSPC');
      expect(destroyCalls).toBe(1);
      expect(readerCancelled).toBe(true);
      expect(createdDestPath).toBeTruthy();
      expect(fs.existsSync(createdDestPath)).toBe(false);
      expect(uncaught).toEqual([]);
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });

  it('handles write-stream error during backpressure drain wait', async () => {
    const homeDir = path.join(tempRoot, 'home-drain');
    const payload = Buffer.from('chunk-backpressure-data');
    const release = makeFakeRelease('1.2.12', payload);
    let destroyCalls = 0;

    const origCreateWriteStream = fs.createWriteStream.bind(fs);
    vi.spyOn(fs, 'createWriteStream').mockImplementation((filePath: fs.PathLike, ...args: unknown[]) => {
      if (String(filePath).endsWith('package.zip.tmp')) {
        const emitter = new EventEmitter() as EventEmitter & {
          destroyed: boolean;
          closed: boolean;
          write: () => boolean;
          end: () => void;
          destroy: () => void;
        };
        emitter.destroyed = false;
        emitter.closed = false;
        emitter.write = () => {
          setTimeout(() => {
            emitter.emit('error', Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }));
          }, 15);
          return false; // force drain wait
        };
        emitter.end = () => undefined;
        emitter.destroy = () => {
          destroyCalls += 1;
          emitter.destroyed = true;
          emitter.closed = true;
          queueMicrotask(() => emitter.emit('close'));
        };
        return emitter as unknown as fs.WriteStream;
      }
      return origCreateWriteStream(filePath, ...(args as [never]));
    });

    const fetchImpl: typeof fetch = async (input) => {
      if (String(input).includes('/releases/latest')) {
        return new Response(JSON.stringify(release), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(payload);
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-length': String(payload.byteLength) },
      });
    };

    const updater = createUpdater(homeDir, fetchImpl);
    const status = await updater.downloadUpdate();
    expect(status.phase).toBe('error');
    expect(status.error).toContain('EBUSY');
    expect(destroyCalls).toBe(1);
  });

  it('handles real fs.WriteStream open error (ENOENT) while response read hangs', async () => {
    const homeDir = path.join(tempRoot, 'home-enoent');
    const payload = Buffer.from('never-written');
    const release = makeFakeRelease('1.2.13', payload);
    let readerCancelled = false;

    const origCreateWriteStream = fs.createWriteStream.bind(fs);
    vi.spyOn(fs, 'createWriteStream').mockImplementation((filePath: fs.PathLike, ...args: unknown[]) => {
      if (String(filePath).endsWith('package.zip.tmp')) {
        const missingPath = path.join(tempRoot, 'does-not-exist-dir', 'package.zip.tmp');
        return origCreateWriteStream(missingPath, ...(args as [never]));
      }
      return origCreateWriteStream(filePath, ...(args as [never]));
    });

    const fetchImpl: typeof fetch = async (input) => {
      if (String(input).includes('/releases/latest')) {
        return new Response(JSON.stringify(release), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const hangingStream = new ReadableStream<Uint8Array>({
        cancel() {
          readerCancelled = true;
        },
      });
      return new Response(hangingStream, {
        status: 200,
        headers: { 'content-length': String(payload.byteLength) },
      });
    };

    const updater = createUpdater(homeDir, fetchImpl);
    const status = await updater.downloadUpdate();
    expect(status.phase).toBe('error');
    expect(status.error).toContain('ENOENT');
    expect(readerCancelled).toBe(true);
  });

  it('still completes normal streaming download to ready state', async () => {
    const homeDir = path.join(tempRoot, 'home-ok');
    const payload = Buffer.from('hello-kitsune-update-zip');
    const release = makeFakeRelease('1.2.14', payload);

    const fetchImpl: typeof fetch = async (input) => {
      if (String(input).includes('/releases/latest')) {
        return new Response(JSON.stringify(release), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const mid = Math.floor(payload.byteLength / 2);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(payload.subarray(0, mid));
          controller.enqueue(payload.subarray(mid));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-length': String(payload.byteLength) },
      });
    };

    const updater = createUpdater(homeDir, fetchImpl, async (_zipPath, destDir) => {
      makeValidStagedPortable(destDir);
    });
    const status = await updater.downloadUpdate();
    expect(status.phase).toBe('ready');
    expect(status.latestVersion).toBe('1.2.14');
    expect(status.downloadedBytes).toBe(payload.byteLength);
  });
});
