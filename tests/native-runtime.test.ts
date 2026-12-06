import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildNativeRuntimeEnv, mergeNodePath, resolveNativeDir } from '../electron/native-env';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('native runtime env resolution', () => {
  it('merges NODE_PATH cleanly without duplicates', () => {
    expect(mergeNodePath('C:\\app\\native', undefined, 'win32')).toBe('C:\\app\\native');
    expect(mergeNodePath('C:\\app\\native', 'C:\\other;C:\\APP\\NATIVE', 'win32')).toBe(
      'C:\\app\\native;C:\\other',
    );
    expect(mergeNodePath('/opt/native', '/usr/lib:/opt/native', 'linux')).toBe(
      '/opt/native:/usr/lib',
    );
    expect(mergeNodePath(null, '', 'win32')).toBeUndefined();
  });

  it('prefers the native directory containing node-pty/package.json', () => {
    const root = makeTempDir('kitsune-native-resolve-');
    const distServer = path.join(root, 'dist-server');
    const vendor = path.join(root, 'vendor');
    fs.mkdirSync(path.join(distServer, 'native'), { recursive: true });
    fs.mkdirSync(path.join(vendor, 'native', 'node-pty'), { recursive: true });
    fs.writeFileSync(path.join(vendor, 'native', 'node-pty', 'package.json'), '{"name":"node-pty"}');

    const resolved = resolveNativeDir(path.join(distServer, 'server-shim.cjs'), [vendor]);
    expect(resolved).toBe(path.join(vendor, 'native'));
  });

  it('populates NODE_PATH, ripgrep, launcher, UIA helper, and GUI launcher env on Windows', () => {
    const root = makeTempDir('kitsune-native-env-');
    const bundleDir = path.join(root, 'vendor');
    const nativeDir = path.join(bundleDir, 'native');
    const guiEntries = path.join(bundleDir, 'gui', 'dist', 'entries');
    const runDir = path.join(root, 'run');

    fs.mkdirSync(path.join(nativeDir, 'node-pty'), { recursive: true });
    fs.mkdirSync(guiEntries, { recursive: true });
    fs.writeFileSync(path.join(nativeDir, 'node-pty', 'package.json'), '{"name":"node-pty"}');
    fs.writeFileSync(path.join(nativeDir, 'rg.exe'), 'stub');
    fs.writeFileSync(path.join(nativeDir, 'kitsune-launcher.exe'), 'stub');
    fs.writeFileSync(path.join(bundleDir, 'computer-use-uia-helper.exe'), 'stub');
    const guiCli = path.join(guiEntries, 'cli.cjs');
    fs.writeFileSync(guiCli, 'module.exports = {};');

    const env = buildNativeRuntimeEnv({
      entry: path.join(bundleDir, 'server-shim.cjs'),
      searchRoots: [],
      runDir,
      execPath: 'C:\\Portable\\Kitsune.exe',
      baseEnv: { NODE_PATH: 'C:\\extra' },
      platform: 'win32',
    });

    expect(env.NODE_PATH).toBe(`${nativeDir};C:\\extra`);
    expect(env.JAY_RG_BIN).toBe(path.join(nativeDir, 'rg.exe'));
    expect(env.JAY_WIN_LAUNCHER_BIN).toBe(path.join(nativeDir, 'kitsune-launcher.exe'));
    expect(env.COMPUTER_USE_WINDOWS_UIA_BIN).toBe(path.join(bundleDir, 'computer-use-uia-helper.exe'));
    expect(env.JAY_BUNDLED_AGENTS).toBe('gui');
    expect(env.JAY_GUI_BIN).toBe(path.join(runDir, 'gui-launcher.cmd'));

    const launcherBody = fs.readFileSync(env.JAY_GUI_BIN, 'utf8');
    expect(launcherBody).toContain('ELECTRON_RUN_AS_NODE=1');
    expect(launcherBody).toContain('"C:\\Portable\\Kitsune.exe"');
    expect(launcherBody).toContain(`"${guiCli}"`);
  });

  it('respects explicit user env overrides without overwriting them', () => {
    const root = makeTempDir('kitsune-native-override-');
    const bundleDir = path.join(root, 'vendor');
    const nativeDir = path.join(bundleDir, 'native');
    fs.mkdirSync(path.join(nativeDir, 'node-pty'), { recursive: true });
    fs.writeFileSync(path.join(nativeDir, 'node-pty', 'package.json'), '{"name":"node-pty"}');
    fs.writeFileSync(path.join(nativeDir, 'rg.exe'), 'stub');
    fs.writeFileSync(path.join(bundleDir, 'computer-use-uia-helper.exe'), 'stub');

    const env = buildNativeRuntimeEnv({
      entry: path.join(bundleDir, 'server-shim.cjs'),
      searchRoots: [],
      runDir: path.join(root, 'run'),
      execPath: 'C:\\Portable\\Kitsune.exe',
      baseEnv: {
        JAY_RG_BIN: 'C:\\custom\\rg.exe',
        COMPUTER_USE_WINDOWS_UIA_BIN: 'C:\\custom\\uia.exe',
        JAY_GUI_BIN: 'C:\\custom\\gui.cmd',
      },
      platform: 'win32',
    });

    expect(env.NODE_PATH).toBe(nativeDir);
    expect(env.JAY_RG_BIN).toBeUndefined();
    expect(env.COMPUTER_USE_WINDOWS_UIA_BIN).toBeUndefined();
    expect(env.JAY_GUI_BIN).toBeUndefined();
  });
});
