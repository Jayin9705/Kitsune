import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockElectron = vi.hoisted(() => {
  const handles = new Map<string, (...args: unknown[]) => unknown>();
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const openExternal = vi.fn<(url: string) => Promise<void>>(async () => undefined);
  const getAllWindows = vi.fn<() => unknown[]>(() => []);
  return {
    handles,
    listeners,
    openExternal,
    getAllWindows,
  };
});

vi.mock('electron', async () => {
  const nodeOs = await import('node:os');
  return {
    app: {
      isPackaged: false,
      getAppPath: () => nodeOs.tmpdir(),
      getPath: () => nodeOs.tmpdir(),
      relaunch: vi.fn(),
      exit: vi.fn(),
    },
    BrowserWindow: {
      fromWebContents: vi.fn(() => null),
      getAllWindows: () => mockElectron.getAllWindows(),
    },
    dialog: {
      showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    },
    globalShortcut: {
      register: vi.fn(() => true),
      unregister: vi.fn(),
    },
    ipcMain: {
      handle: (ch: string, fn: (...args: unknown[]) => unknown) => {
        mockElectron.handles.set(ch, fn);
      },
      removeHandler: (ch: string) => {
        mockElectron.handles.delete(ch);
      },
      on: (ch: string, fn: (...args: unknown[]) => void) => {
        const list = mockElectron.listeners.get(ch) ?? [];
        list.push(fn);
        mockElectron.listeners.set(ch, list);
      },
      removeListener: (ch: string, fn: (...args: unknown[]) => void) => {
        const list = mockElectron.listeners.get(ch);
        if (!list) return;
        mockElectron.listeners.set(
          ch,
          list.filter((entry) => entry !== fn),
        );
      },
    },
    Menu: {
      buildFromTemplate: vi.fn(() => ({})),
    },
    nativeImage: {
      createFromPath: vi.fn(() => ({ isEmpty: () => true })),
      createFromBuffer: vi.fn(() => ({ isEmpty: () => true })),
    },
    nativeTheme: { themeSource: 'dark' },
    Notification: {
      isSupported: () => false,
    },
    shell: {
      openExternal: (...args: unknown[]) => mockElectron.openExternal(...(args as [string])),
      openPath: vi.fn(async () => ''),
      showItemInFolder: vi.fn(),
    },
    Tray: vi.fn(),
  };
});

import { broadcastUpdateStatus, registerIpc } from '../electron/ipc';
import {
  buildDownloadUrls,
  buildWindowsApplyScript,
  compareSemver,
  computeCanAutoApply,
  GITHUB_LATEST_RELEASE_API,
  GITHUB_OWNER,
  GITHUB_REPO,
  GITHUB_RELEASES_URL,
  launchWindowsApplyScript,
  normalizeVersion,
  parseSha256FromReleaseBody,
  PortableUpdater,
  readUpdaterConfig,
  sanitizeMirrorPrefix,
  selectReleasePackage,
  validateStagedUpdate,
  validateUpdateManifest,
  writeUpdaterConfig,
  type GitHubRelease,
} from '../electron/updater';
import type { UpdateManifest, UpdateStatus } from '../shared/v122-types';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

function sha256Of(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function makeFakePortableLayout(baseDir: string): { portableDir: string; exePath: string; homeDir: string } {
  const portableDir = path.join(baseDir, 'Kitsune-win-x64-portable');
  const appMain = path.join(portableDir, 'resources', 'app', 'dist-electron', 'main.cjs');
  const homeDir = path.join(portableDir, '.kitsune-data', 'home');
  fs.mkdirSync(path.dirname(appMain), { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  fs.writeFileSync(path.join(portableDir, 'Kitsune.exe'), 'old-exe-binary', 'utf8');
  fs.writeFileSync(appMain, '// old main v1.2.1', 'utf8');
  return {
    portableDir,
    exePath: path.join(portableDir, 'Kitsune.exe'),
    homeDir,
  };
}

function makeStreamingResponse(
  chunks: Uint8Array[],
  opts?: { status?: number; contentLength?: number },
): Response {
  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      controller.close();
    },
  });
  return new Response(stream, {
    status: opts?.status ?? 200,
    headers: {
      'content-length': String(opts?.contentLength ?? total),
    },
  });
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function writeValidStagedApp(stagingDir: string, content = '// new main v1.2.2', tamperIntegrity = false): void {
  const appDir = path.join(stagingDir, 'app');
  const mainCjs = path.join(appDir, 'dist-electron', 'main.cjs');
  const rendererDir = path.join(appDir, 'vendor', 'renderer');
  const indexHtml = path.join(rendererDir, 'index.html');
  fs.mkdirSync(path.dirname(mainCjs), { recursive: true });
  fs.mkdirSync(rendererDir, { recursive: true });
  fs.writeFileSync(mainCjs, content, 'utf8');
  fs.writeFileSync(indexHtml, '<!doctype html><html></html>', 'utf8');
  const integrity = {
    version: 1,
    files: {
      'index.html': {
        size: fs.statSync(indexHtml).size,
        sha256: tamperIntegrity ? '0'.repeat(64) : sha256Of(fs.readFileSync(indexHtml)),
      },
    },
  };
  fs.writeFileSync(path.join(rendererDir, 'integrity.json'), JSON.stringify(integrity, null, 2), 'utf8');
}

function writeValidStagedPortable(stagingDir: string, exeContent = 'new-exe', mainContent = '// new main'): void {
  const pkgRoot = path.join(stagingDir, 'Kitsune-win-x64-portable');
  const mainCjs = path.join(pkgRoot, 'resources', 'app', 'dist-electron', 'main.cjs');
  fs.mkdirSync(path.dirname(mainCjs), { recursive: true });
  fs.writeFileSync(path.join(pkgRoot, 'Kitsune.exe'), exeContent, 'utf8');
  fs.writeFileSync(mainCjs, mainContent, 'utf8');
}

let tempRoot: string;
let prevStateRoot: string | undefined;

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-v122-updater-'));
  prevStateRoot = process.env.KITSUNE_STATE_ROOT;
  process.env.KITSUNE_STATE_ROOT = path.join(tempRoot, 'state');
  mockElectron.handles.clear();
  mockElectron.listeners.clear();
  mockElectron.openExternal.mockReset();
  mockElectron.openExternal.mockResolvedValue(undefined);
  mockElectron.getAllWindows.mockReset();
  mockElectron.getAllWindows.mockReturnValue([]);
});

afterEach(() => {
  if (prevStateRoot === undefined) delete process.env.KITSUNE_STATE_ROOT;
  else process.env.KITSUNE_STATE_ROOT = prevStateRoot;
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('v1.2.2 updater pure helpers', () => {
  it('exposes the expected GitHub repository constants', () => {
    expect(GITHUB_OWNER).toBe('Jayin9705');
    expect(GITHUB_REPO).toBe('Kitsune');
    expect(GITHUB_RELEASES_URL).toBe('https://github.com/Jayin9705/Kitsune/releases');
    expect(GITHUB_LATEST_RELEASE_API).toBe('https://api.github.com/repos/Jayin9705/Kitsune/releases/latest');
  });

  it('compares SemVer versions accurately including v-prefixes, prereleases, and build metadata', () => {
    expect(normalizeVersion(' v1.2.2 ')).toBe('1.2.2');
    expect(compareSemver('v1.2.2', '1.2.1')).toBe(1);
    expect(compareSemver('1.2.1', 'v1.2.2')).toBe(-1);
    expect(compareSemver('v1.2.2', '1.2.2')).toBe(0);
    expect(compareSemver('v1.10.0', 'v1.2.9')).toBe(1);
    expect(compareSemver('v2.0.0', 'v1.99.99')).toBe(1);
    expect(compareSemver('1.2', '1.2.0')).toBe(0);

    // Prerelease ordering per SemVer 2.0.0
    expect(compareSemver('1.2.2-rc.1', '1.2.2')).toBe(-1);
    expect(compareSemver('1.2.2', '1.2.2-rc.1')).toBe(1);
    expect(compareSemver('1.2.2-alpha.2', '1.2.2-alpha.10')).toBe(-1);
    expect(compareSemver('1.2.2-1', '1.2.2-alpha')).toBe(-1);
    expect(compareSemver('1.2.2-alpha', '1.2.2-alpha.1')).toBe(-1);
    expect(compareSemver('1.2.2-beta.1', '1.2.2-beta.1')).toBe(0);

    // Build metadata ignored in precedence
    expect(compareSemver('1.2.2+build.1', '1.2.2+build.99')).toBe(0);
  });

  it('extracts SHA-256 hashes from single-asset and multi-asset GitHub Release markdown notes', () => {
    const singleBody = [
      '## Kitsune v1.2.2',
      '- Package: `Kitsune-v1.2.2-win-x64-portable.zip`',
      `- SHA-256: \`${HASH_A.toUpperCase()}\``,
    ].join('\n');
    expect(parseSha256FromReleaseBody(singleBody, 'Kitsune-v1.2.2-win-x64-portable.zip')).toBe(HASH_A);
    expect(parseSha256FromReleaseBody(singleBody)).toBe(HASH_A);

    const multiBody = [
      '### Release Assets',
      '- `Kitsune-v1.2.2-win-x64-portable.zip`',
      `  - SHA-256: \`${HASH_A}\``,
      '- `Kitsune-v1.2.2-app-update.zip`',
      `  - SHA-256: \`${HASH_B}\``,
    ].join('\n');
    expect(parseSha256FromReleaseBody(multiBody, 'Kitsune-v1.2.2-win-x64-portable.zip')).toBe(HASH_A);
    expect(parseSha256FromReleaseBody(multiBody, 'Kitsune-v1.2.2-app-update.zip')).toBe(HASH_B);
    // Unmatched asset must NOT silently inherit another asset's checksum.
    expect(parseSha256FromReleaseBody(multiBody, 'Kitsune-v1.2.2-other.zip')).toBeUndefined();

    const sha256sumBody = `\`${HASH_B}\`  Kitsune-v1.2.2-win-x64-portable.zip`;
    expect(parseSha256FromReleaseBody(sha256sumBody, 'Kitsune-v1.2.2-win-x64-portable.zip')).toBe(HASH_B);

    // Rejects invalid lengths (63 or 65 hex chars)
    expect(parseSha256FromReleaseBody(`- SHA-256: \`${'a'.repeat(63)}\``)).toBeUndefined();
    expect(parseSha256FromReleaseBody(`- SHA-256: \`${'a'.repeat(65)}\``)).toBeUndefined();
    expect(parseSha256FromReleaseBody('')).toBeUndefined();
  });

  it('sanitizes mirror prefixes and builds mirror-first fallback download URL lists', () => {
    const raw = 'https://github.com/Jayin9705/Kitsune/releases/download/v1.2.2/Kitsune-v1.2.2-app-update.zip';

    expect(sanitizeMirrorPrefix('')).toBe('');
    expect(sanitizeMirrorPrefix('   ')).toBe('');
    expect(sanitizeMirrorPrefix('https://gh-proxy.com')).toBe('https://gh-proxy.com/');
    expect(sanitizeMirrorPrefix('https://gh-proxy.com/')).toBe('https://gh-proxy.com/');
    expect(sanitizeMirrorPrefix('http://127.0.0.1:8080/dl?url=')).toBe('http://127.0.0.1:8080/dl?url=');
    expect(sanitizeMirrorPrefix('javascript:alert(1)')).toBeNull();
    expect(sanitizeMirrorPrefix('file:///C:/Windows')).toBeNull();
    expect(sanitizeMirrorPrefix('not-a-url')).toBeNull();
    expect(sanitizeMirrorPrefix('https://gh-proxy.com/\nfoo')).toBeNull();

    expect(buildDownloadUrls(raw, '')).toEqual([raw]);
    expect(buildDownloadUrls(raw, 'https://gh-proxy.com')).toEqual([`https://gh-proxy.com/${raw}`, raw]);
    expect(buildDownloadUrls(raw, 'https://gh-proxy.com/')).toEqual([`https://gh-proxy.com/${raw}`, raw]);
    expect(buildDownloadUrls(raw, 'javascript:alert(1)')).toEqual([raw]);
    expect(buildDownloadUrls('file:///C:/bad.zip', 'https://gh-proxy.com/')).toEqual([]);
  });

  it('persists and sanitizes updater.json configuration safely', () => {
    const home = path.join(tempRoot, 'home');
    expect(readUpdaterConfig(home)).toEqual({ autoCheckOnStart: true, mirrorPrefix: '' });

    const saved = writeUpdaterConfig(home, {
      autoCheckOnStart: false,
      mirrorPrefix: 'https://gh-proxy.com',
    });
    expect(saved).toEqual({ autoCheckOnStart: false, mirrorPrefix: 'https://gh-proxy.com/' });
    expect(readUpdaterConfig(home)).toEqual(saved);

    // Invalid mirror prefix leaves previous valid mirror intact, empty string clears it.
    expect(writeUpdaterConfig(home, { mirrorPrefix: 'ftp://invalid.example' }).mirrorPrefix).toBe(
      'https://gh-proxy.com/',
    );
    expect(writeUpdaterConfig(home, { mirrorPrefix: '' }).mirrorPrefix).toBe('');

    // Corrupt file falls back cleanly to defaults.
    fs.writeFileSync(path.join(home, 'updater.json'), '{not-valid-json', 'utf8');
    expect(readUpdaterConfig(home)).toEqual({ autoCheckOnStart: true, mirrorPrefix: '' });
  });

  it('selects fast app-update package when Electron versions match and falls back to portable ZIP otherwise', () => {
    const release: GitHubRelease = {
      tag_name: 'v1.2.2',
      body: `- SHA-256: \`${HASH_A}\``,
      assets: [
        {
          name: 'Kitsune-v1.2.2-win-x64-portable.zip',
          size: 173_000_000,
          browser_download_url:
            'https://github.com/Jayin9705/Kitsune/releases/download/v1.2.2/Kitsune-v1.2.2-win-x64-portable.zip',
        },
        {
          name: 'Kitsune-v1.2.2-app-update.zip',
          size: 25_000_000,
          browser_download_url:
            'https://github.com/Jayin9705/Kitsune/releases/download/v1.2.2/Kitsune-v1.2.2-app-update.zip',
        },
      ],
    };

    const manifest: UpdateManifest = {
      schemaVersion: 1,
      version: '1.2.2',
      electronVersion: '45.4.1',
      portableZip: {
        name: 'Kitsune-v1.2.2-win-x64-portable.zip',
        size: 173_000_000,
        sha256: HASH_A,
      },
      appUpdate: {
        name: 'Kitsune-v1.2.2-app-update.zip',
        size: 25_000_000,
        sha256: HASH_B,
      },
    };
    expect(validateUpdateManifest(manifest)).toEqual(manifest);
    expect(validateUpdateManifest({ schemaVersion: 2 })).toBeNull();

    // Matching Electron version + canUseAppUpdate -> appUpdate (~25 MB)
    const fast = selectReleasePackage(release, manifest, '45.4.1', true);
    expect(fast).toEqual({
      packageKind: 'app',
      assetName: 'Kitsune-v1.2.2-app-update.zip',
      downloadUrl: release.assets![1].browser_download_url,
      size: 25_000_000,
      sha256: HASH_B,
    });

    // Different Electron version -> falls back to full portable ZIP
    const electronUpgrade = selectReleasePackage(release, manifest, '44.0.0', true);
    expect(electronUpgrade?.packageKind).toBe('portable');
    expect(electronUpgrade?.assetName).toBe('Kitsune-v1.2.2-win-x64-portable.zip');
    expect(electronUpgrade?.sha256).toBe(HASH_A);

    // canUseAppUpdate === false -> portable ZIP
    const noAppUpdate = selectReleasePackage(release, manifest, '45.4.1', false);
    expect(noAppUpdate?.packageKind).toBe('portable');

    // Missing manifest -> portable ZIP with SHA-256 parsed from release body
    const noManifest = selectReleasePackage(release, null, '45.4.1', true);
    expect(noManifest?.packageKind).toBe('portable');
    expect(noManifest?.sha256).toBe(HASH_A);

    // Release without Windows ZIP assets -> null
    expect(
      selectReleasePackage({ tag_name: 'v1.2.2', assets: [] }, manifest, '45.4.1', true),
    ).toBeNull();
  });

  it('computes canAutoApply strictly for packaged win32 portable builds outside node_modules', () => {
    const { exePath } = makeFakePortableLayout(tempRoot);
    expect(computeCanAutoApply('win32', true, exePath)).toBe(true);
    expect(computeCanAutoApply('win32', false, exePath)).toBe(false);
    expect(computeCanAutoApply('linux', true, exePath)).toBe(false);
    expect(computeCanAutoApply('darwin', true, exePath)).toBe(false);
    expect(
      computeCanAutoApply('win32', true, path.join(tempRoot, 'node_modules', 'electron', 'dist', 'electron.exe')),
    ).toBe(false);
    expect(computeCanAutoApply('win32', true, path.join(tempRoot, 'missing-dir', 'Kitsune.exe'))).toBe(false);
  });
});

describe('v1.2.2 Windows PowerShell 5.1 apply script', () => {
  it('generates pure ASCII CRLF PowerShell 5.1 scripts (with Unicode path Base64 safety) that parse with zero errors', () => {
    const appScript = buildWindowsApplyScript({
      oldPid: 12345,
      portableDir: 'D:\\Tools\\Kitsune-win-x64-portable',
      stagingDir: 'D:\\Tools\\Kitsune-win-x64-portable\\.kitsune-data\\home\\updates\\1.2.2\\staging',
      updatesVersionDir: 'D:\\Tools\\Kitsune-win-x64-portable\\.kitsune-data\\home\\updates\\1.2.2',
      packageKind: 'app',
      exePath: 'D:\\Tools\\Kitsune-win-x64-portable\\Kitsune.exe',
    });

    // CRLF line endings, pure ASCII (UTF-8 without BOM safe on all Windows codepages)
    expect(appScript.includes('\r\n')).toBe(true);
    expect(appScript.replace(/\r\n/g, '')).not.toContain('\n');
    expect(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(appScript)).toBe(true);
    expect(appScript).toContain("'.kitsune-data', 'accounts', 'cli-tools'");
    expect(appScript).toContain('AddSeconds(25)');
    expect(appScript).toContain('AddSeconds(5)');
    expect(appScript).toContain('Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue');
    expect(appScript).toContain("Join-Path $rootDir 'cli-tools'");
    expect(appScript).toContain('[int]$attempts = 15, [int]$delayMs = 400');
    expect(appScript).toContain('Invoke-WithRetry { Move-OrCopyTree');
    expect(appScript).toContain('Copy-Item -LiteralPath $src -Destination $dst -Recurse -Force');
    expect(appScript).toContain("Rename-Item -LiteralPath $targetAppDir -NewName 'app.bak' -Force");
    expect(appScript).toContain("dist-electron\\main.cjs");
    expect(appScript).toContain('Start-Process -FilePath $exePath');
    expect(appScript).toContain('$PSCommandPath');

    // Non-ASCII (Chinese) Windows path stays pure ASCII via UTF-8 Base64 decoding!
    const unicodeScript = buildWindowsApplyScript({
      oldPid: 54321,
      portableDir: 'D:\\工具\\Kitsune便携版',
      stagingDir: 'D:\\工具\\Kitsune便携版\\.kitsune-data\\home\\updates\\1.2.2\\staging',
      updatesVersionDir: 'D:\\工具\\Kitsune便携版\\.kitsune-data\\home\\updates\\1.2.2',
      packageKind: 'portable',
      exePath: 'D:\\工具\\Kitsune便携版\\Kitsune.exe',
    });
    expect(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(unicodeScript)).toBe(true);
    expect(unicodeScript).toContain('FromBase64String(');

    if (process.platform === 'win32') {
      for (const [label, script] of [
        ['app', appScript],
        ['portable-unicode', unicodeScript],
      ] as const) {
        const psPath = path.join(tempRoot, `syntax-${label}.ps1`);
        fs.writeFileSync(psPath, script, 'utf8');
        const checkCmd = [
          '$errors = $null',
          `$null = [System.Management.Automation.Language.Parser]::ParseFile('${psPath.replace(/'/g, "''")}', [ref]$null, [ref]$errors)`,
          'if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 }',
        ].join('; ');
        const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', checkCmd], {
          encoding: 'utf8',
        });
        expect(res.status, `PowerShell parse errors in ${label}: ${res.stderr}`).toBe(0);
      }
    }
  });

  it('executes real app swap, portable swap, data preservation, and rollback in a Windows sandbox', () => {
    if (process.platform !== 'win32') return;

    // 1. App-only swap preserves .kitsune-data, accounts, cli-tools and self-cleans
    const appBox = path.join(tempRoot, 'sandbox-app');
    const { portableDir: appPortableDir } = makeFakePortableLayout(appBox);
    fs.mkdirSync(path.join(appPortableDir, 'accounts'), { recursive: true });
    fs.mkdirSync(path.join(appPortableDir, 'cli-tools'), { recursive: true });
    fs.writeFileSync(path.join(appPortableDir, '.kitsune-data', 'home', 'setting.json'), '{"keep":true}', 'utf8');
    fs.writeFileSync(path.join(appPortableDir, 'accounts', 'user.json'), '{"acct":1}', 'utf8');
    fs.writeFileSync(path.join(appPortableDir, 'cli-tools', 'cli.bin'), 'binary-tool', 'utf8');

    const appUpdatesDir = path.join(appBox, 'updates', '1.2.2');
    const appStagingDir = path.join(appUpdatesDir, 'staging');
    writeValidStagedApp(appStagingDir, '// upgraded app main 1.2.2');

    const appPsPath = path.join(appBox, 'kitsune-apply-update-app.ps1');
    fs.writeFileSync(
      appPsPath,
      buildWindowsApplyScript({
        oldPid: 0,
        portableDir: appPortableDir,
        stagingDir: appStagingDir,
        updatesVersionDir: appUpdatesDir,
        packageKind: 'app',
        // Non-existent noop launcher skips GUI spawn during unit test while exercising all swap/cleanup logic.
        exePath: path.join(appPortableDir, 'Noop-Skip-Launch.exe'),
        logPath: path.join(appBox, 'apply-app.log'),
      }),
      'utf8',
    );
    const appRun = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', appPsPath],
      { encoding: 'utf8' },
    );
    expect(appRun.status, `app apply failed: ${appRun.stderr}`).toBe(0);
    expect(
      fs.readFileSync(path.join(appPortableDir, 'resources', 'app', 'dist-electron', 'main.cjs'), 'utf8'),
    ).toBe('// upgraded app main 1.2.2');
    expect(fs.readFileSync(path.join(appPortableDir, '.kitsune-data', 'home', 'setting.json'), 'utf8')).toBe(
      '{"keep":true}',
    );
    expect(fs.readFileSync(path.join(appPortableDir, 'accounts', 'user.json'), 'utf8')).toBe('{"acct":1}');
    expect(fs.readFileSync(path.join(appPortableDir, 'cli-tools', 'cli.bin'), 'utf8')).toBe('binary-tool');
    expect(fs.existsSync(path.join(appPortableDir, 'resources', 'app.bak'))).toBe(false);
    expect(fs.existsSync(appUpdatesDir)).toBe(false);
    expect(fs.existsSync(appPsPath)).toBe(false);

    // 2. Portable swap preserves protected dirs even if staging unexpectedly contains them
    const portBox = path.join(tempRoot, 'sandbox-portable');
    const { portableDir: portDir } = makeFakePortableLayout(portBox);
    fs.mkdirSync(path.join(portDir, 'accounts'), { recursive: true });
    fs.mkdirSync(path.join(portDir, 'cli-tools'), { recursive: true });
    fs.writeFileSync(path.join(portDir, '.kitsune-data', 'home', 'setting.json'), '{"userData":42}', 'utf8');
    fs.writeFileSync(path.join(portDir, 'accounts', 'token.json'), '{"secret":"keep"}', 'utf8');
    fs.writeFileSync(path.join(portDir, 'cli-tools', 'rg.exe'), 'keep-tool', 'utf8');

    const portUpdatesDir = path.join(portBox, 'updates', '1.2.2');
    const portStagingDir = path.join(portUpdatesDir, 'staging');
    writeValidStagedPortable(portStagingDir, 'new-kitsune-exe-v122', '// new portable main v122');
    // Inject a rogue .kitsune-data inside staging to confirm script NEVER overwrites user data.
    fs.mkdirSync(path.join(portStagingDir, 'Kitsune-win-x64-portable', '.kitsune-data'), { recursive: true });
    fs.writeFileSync(
      path.join(portStagingDir, 'Kitsune-win-x64-portable', '.kitsune-data', 'rogue.txt'),
      'should-not-copy',
      'utf8',
    );

    const portPsPath = path.join(portBox, 'kitsune-apply-update-portable.ps1');
    fs.writeFileSync(
      portPsPath,
      buildWindowsApplyScript({
        oldPid: 0,
        portableDir: portDir,
        stagingDir: portStagingDir,
        updatesVersionDir: portUpdatesDir,
        packageKind: 'portable',
        exePath: path.join(portDir, 'Noop-Skip-Launch.exe'),
        logPath: path.join(portBox, 'apply-portable.log'),
      }),
      'utf8',
    );
    const portRun = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', portPsPath],
      { encoding: 'utf8' },
    );
    expect(portRun.status, `portable apply failed: ${portRun.stderr}`).toBe(0);
    expect(fs.readFileSync(path.join(portDir, 'Kitsune.exe'), 'utf8')).toBe('new-kitsune-exe-v122');
    expect(fs.readFileSync(path.join(portDir, 'resources', 'app', 'dist-electron', 'main.cjs'), 'utf8')).toBe(
      '// new portable main v122',
    );
    expect(fs.readFileSync(path.join(portDir, '.kitsune-data', 'home', 'setting.json'), 'utf8')).toBe(
      '{"userData":42}',
    );
    expect(fs.existsSync(path.join(portDir, '.kitsune-data', 'rogue.txt'))).toBe(false);
    expect(fs.readFileSync(path.join(portDir, 'accounts', 'token.json'), 'utf8')).toBe('{"secret":"keep"}');
    expect(fs.readFileSync(path.join(portDir, 'cli-tools', 'rg.exe'), 'utf8')).toBe('keep-tool');
    expect(fs.existsSync(portUpdatesDir)).toBe(false);
    expect(fs.existsSync(portPsPath)).toBe(false);

    // 3. Portable rollback when post-swap verification fails (staged package missing resources/app/dist-electron/main.cjs)
    const rbBox = path.join(tempRoot, 'sandbox-rollback');
    const { portableDir: rbDir } = makeFakePortableLayout(rbBox);
    fs.writeFileSync(path.join(rbDir, '.kitsune-data', 'home', 'setting.json'), '{"safe":1}', 'utf8');
    const rbUpdatesDir = path.join(rbBox, 'updates', '1.2.2');
    const rbStagingDir = path.join(rbUpdatesDir, 'staging');
    const brokenRoot = path.join(rbStagingDir, 'Kitsune-win-x64-portable');
    fs.mkdirSync(brokenRoot, { recursive: true });
    fs.writeFileSync(path.join(brokenRoot, 'Kitsune.exe'), 'broken-new-exe', 'utf8');

    const rbPsPath = path.join(rbBox, 'kitsune-apply-update-rollback.ps1');
    fs.writeFileSync(
      rbPsPath,
      buildWindowsApplyScript({
        oldPid: 0,
        portableDir: rbDir,
        stagingDir: rbStagingDir,
        updatesVersionDir: rbUpdatesDir,
        packageKind: 'portable',
        exePath: path.join(rbDir, 'Noop-Skip-Launch.exe'),
        logPath: path.join(rbBox, 'apply-rollback.log'),
      }),
      'utf8',
    );
    const rbRun = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', rbPsPath],
      { encoding: 'utf8' },
    );
    expect(rbRun.status).toBe(1);
    expect(fs.readFileSync(path.join(rbDir, 'Kitsune.exe'), 'utf8')).toBe('old-exe-binary');
    expect(fs.readFileSync(path.join(rbDir, 'resources', 'app', 'dist-electron', 'main.cjs'), 'utf8')).toBe(
      '// old main v1.2.1',
    );
    expect(fs.readFileSync(path.join(rbDir, '.kitsune-data', 'home', 'setting.json'), 'utf8')).toBe('{"safe":1}');
  });

  it('survives immediate parent process.exit(0) via launchWindowsApplyScript, swaps resources/app, writes updater-apply.log, and self-deletes', async () => {
    expect(launchWindowsApplyScript).toBeTypeOf('function');
    if (process.platform !== 'win32') return;

    // Bundle live electron/updater.ts into a standalone CJS helper so a real child Node process
    // calls the exact launchWindowsApplyScript implementation and immediately exits (0ms).
    const bundledUpdaterPath = path.join(tempRoot, 'updater-bundle.cjs');
    await build({
      entryPoints: [path.join(root, 'electron', 'updater.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: bundledUpdaterPath,
      plugins: [
        {
          name: 'mock-electron-for-child',
          setup(build) {
            build.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'mock-electron' }));
            build.onLoad({ filter: /.*/, namespace: 'mock-electron' }, () => ({
              contents: 'module.exports = { shell: { openExternal: async () => undefined } };',
              loader: 'js',
            }));
          },
        },
      ],
    });

    const box = path.join(tempRoot, 'detached survival box');
    const { portableDir } = makeFakePortableLayout(box);
    fs.mkdirSync(path.join(portableDir, 'accounts'), { recursive: true });
    fs.mkdirSync(path.join(portableDir, 'cli-tools'), { recursive: true });
    fs.writeFileSync(path.join(portableDir, '.kitsune-data', 'home', 'setting.json'), '{"detached":true}', 'utf8');
    fs.writeFileSync(path.join(portableDir, 'accounts', 'user.json'), '{"acct":"keep"}', 'utf8');
    fs.writeFileSync(path.join(portableDir, 'cli-tools', 'agy.exe'), 'keep-cli', 'utf8');

    const updatesDir = path.join(portableDir, '.kitsune-data', 'home', 'updates', '1.2.4');
    const stagingDir = path.join(updatesDir, 'staging');
    const upgradedMarker = '// detached-parent-exited-swap-v1.2.4';
    writeValidStagedApp(stagingDir, upgradedMarker);

    const logPath = path.join(portableDir, '.kitsune-data', 'home', 'logs', 'updater-apply.log');
    const scriptPath = path.join(box, 'kitsune-apply-update-detached.ps1');
    const childRunnerPath = path.join(box, 'parent-exits-immediately.cjs');

    fs.writeFileSync(
      childRunnerPath,
      [
        "const fs = require('node:fs');",
        `const { buildWindowsApplyScript, launchWindowsApplyScript } = require(${JSON.stringify(bundledUpdaterPath)});`,
        'const cfg = JSON.parse(process.argv[2]);',
        'const script = buildWindowsApplyScript({',
        '  oldPid: process.pid,',
        '  portableDir: cfg.portableDir,',
        '  stagingDir: cfg.stagingDir,',
        '  updatesVersionDir: cfg.updatesVersionDir,',
        "  packageKind: 'app',",
        '  exePath: cfg.exePath,',
        '  logPath: cfg.logPath,',
        '});',
        "fs.writeFileSync(cfg.scriptPath, script, 'utf8');",
        'launchWindowsApplyScript(cfg.scriptPath);',
        'process.exit(0);',
      ].join('\n'),
      'utf8',
    );

    const cfgPayload = JSON.stringify({
      portableDir,
      stagingDir,
      updatesVersionDir: updatesDir,
      exePath: path.join(portableDir, 'Noop-Skip-Launch.exe'),
      logPath,
      scriptPath,
    });

    const childRes = spawnSync(process.execPath, [childRunnerPath, cfgPayload], {
      encoding: 'utf8',
      timeout: 15_000,
    });
    expect(childRes.error).toBeUndefined();
    expect(childRes.status, `child launcher failed: ${childRes.stderr}`).toBe(0);

    const mainCjsPath = path.join(portableDir, 'resources', 'app', 'dist-electron', 'main.cjs');
    const deadline = Date.now() + 20_000;
    let swapped = false;
    let scriptDeleted = false;
    let logContent = '';

    while (Date.now() < deadline) {
      if (fs.existsSync(mainCjsPath)) {
        try {
          swapped = fs.readFileSync(mainCjsPath, 'utf8') === upgradedMarker;
        } catch {
          swapped = false;
        }
      }
      if (fs.existsSync(logPath)) {
        try {
          logContent = fs.readFileSync(logPath, 'utf8');
        } catch {
          /* wait for flush */
        }
      }
      scriptDeleted = !fs.existsSync(scriptPath);
      if (swapped && scriptDeleted && logContent.includes('Updater apply completed successfully')) {
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    // Give PowerShell a moment to close handles cleanly before afterEach removes tempRoot.
    await new Promise((r) => setTimeout(r, 250));

    expect(swapped, `resources/app was not swapped after parent exited; log:\n${logContent}`).toBe(true);
    expect(fs.existsSync(logPath), 'updater-apply.log was not created').toBe(true);
    expect(logContent).toContain('Updater apply started');
    expect(logContent).toContain('Updater apply completed successfully');
    expect(scriptDeleted, 'apply .ps1 script did not self-delete').toBe(true);
    expect(fs.existsSync(path.join(portableDir, 'resources', 'app.bak'))).toBe(false);
    expect(fs.existsSync(updatesDir)).toBe(false);
    expect(fs.readFileSync(path.join(portableDir, '.kitsune-data', 'home', 'setting.json'), 'utf8')).toBe(
      '{"detached":true}',
    );
    expect(fs.readFileSync(path.join(portableDir, 'accounts', 'user.json'), 'utf8')).toBe('{"acct":"keep"}');
    expect(fs.readFileSync(path.join(portableDir, 'cli-tools', 'agy.exe'), 'utf8')).toBe('keep-cli');
  }, 25_000);
});

describe('v1.2.2 PortableUpdater lifecycle & IPC wiring', () => {
  it('checks GitHub Releases, handles up-to-date, silent offline suppression, and manual error reporting', async () => {
    const { exePath, homeDir } = makeFakePortableLayout(tempRoot);
    const statuses: UpdateStatus[] = [];

    // 1. Up-to-date release
    const updaterUpToDate = new PortableUpdater({
      currentVersion: '1.2.2',
      homeDir,
      isPackaged: true,
      exePath,
      platform: 'win32',
      electronVersion: '45.4.1',
      onStatus: (s) => statuses.push(s),
      fetchImpl: (async () =>
        makeJsonResponse({
          tag_name: 'v1.2.2',
          name: 'Kitsune v1.2.2',
          html_url: 'https://github.com/Jayin9705/Kitsune/releases/tag/v1.2.2',
          body: 'Current release',
          assets: [],
        })) as typeof fetch,
    });
    const up = await updaterUpToDate.checkForUpdates({ silent: false });
    expect(up.phase).toBe('up-to-date');
    expect(up.latestVersion).toBe('1.2.2');
    expect(up.canAutoApply).toBe(true);
    expect(statuses.map((s) => s.phase)).toEqual(['checking', 'up-to-date']);

    // 2. Offline / network error: silent check stays idle quietly; manual check reports error.
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const updaterOffline = new PortableUpdater({
        currentVersion: '1.2.2',
        homeDir,
        isPackaged: true,
        exePath,
        platform: 'win32',
        fetchImpl: (async () => {
          throw new Error('network unreachable');
        }) as typeof fetch,
      });

      const silentRes = await updaterOffline.checkForUpdates({ silent: true });
      expect(silentRes.phase).toBe('idle');
      expect(silentRes.error).toBeUndefined();

      const manualRes = await updaterOffline.checkForUpdates({ silent: false });
      expect(manualRes.phase).toBe('error');
      expect(manualRes.error).toContain('network unreachable');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('downloads via mirror with direct GitHub fallback, verifies SHA-256, extracts, stages, detects cached ready state, and applies update', async () => {
    const { exePath, homeDir } = makeFakePortableLayout(tempRoot);
    const payload = Buffer.from('fake-app-update-zip-content-v123', 'utf8');
    const payloadSha = sha256Of(payload);

    const manifestUrl = 'https://github.com/Jayin9705/Kitsune/releases/download/v1.2.3/update-manifest.json';
    const appZipUrl = 'https://github.com/Jayin9705/Kitsune/releases/download/v1.2.3/Kitsune-v1.2.3-app-update.zip';
    const portableZipUrl =
      'https://github.com/Jayin9705/Kitsune/releases/download/v1.2.3/Kitsune-v1.2.3-win-x64-portable.zip';

    const release: GitHubRelease = {
      tag_name: 'v1.2.3',
      name: 'Kitsune v1.2.3',
      body: '## Highlights\n- Fast hot update',
      html_url: 'https://github.com/Jayin9705/Kitsune/releases/tag/v1.2.3',
      published_at: '2026-12-08T00:00:00Z',
      assets: [
        { name: 'update-manifest.json', size: 320, browser_download_url: manifestUrl },
        { name: 'Kitsune-v1.2.3-app-update.zip', size: payload.byteLength, browser_download_url: appZipUrl },
        { name: 'Kitsune-v1.2.3-win-x64-portable.zip', size: 173_000_000, browser_download_url: portableZipUrl },
      ],
    };

    const manifest: UpdateManifest = {
      schemaVersion: 1,
      version: '1.2.3',
      electronVersion: '45.4.1',
      portableZip: {
        name: 'Kitsune-v1.2.3-win-x64-portable.zip',
        size: 173_000_000,
        sha256: HASH_A,
      },
      appUpdate: {
        name: 'Kitsune-v1.2.3-app-update.zip',
        size: payload.byteLength,
        sha256: payloadSha,
      },
    };

    const requestedUrls: string[] = [];
    const fetchMock = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url === GITHUB_LATEST_RELEASE_API) return makeJsonResponse(release);
      if (url.startsWith('https://mirror.example/')) {
        // Mirror fails -> updater must fall back cleanly to direct GitHub!
        return new Response('mirror down', { status: 502 });
      }
      if (url === manifestUrl) return makeJsonResponse(manifest);
      if (url === appZipUrl) {
        const half = Math.floor(payload.byteLength / 2);
        return makeStreamingResponse([payload.subarray(0, half), payload.subarray(half)]);
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const spawnedScripts: string[] = [];
    const onPrepareQuit = vi.fn();
    const emitted: UpdateStatus[] = [];
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const updater = new PortableUpdater({
        currentVersion: '1.2.2',
        homeDir,
        isPackaged: true,
        exePath,
        platform: 'win32',
        electronVersion: '45.4.1',
        tempDir: path.join(tempRoot, 'tmp'),
        pid: 4242,
        fetchImpl: fetchMock,
        extractZip: async (_zipPath, destDir) => {
          writeValidStagedApp(destDir, '// new v1.2.3');
        },
        spawnApplyScript: (scriptPath) => {
          spawnedScripts.push(scriptPath);
        },
        onStatus: (s) => emitted.push(s),
        onPrepareQuit,
      });

      updater.setConfig({ mirrorPrefix: 'https://mirror.example' });
      expect(updater.getConfig().mirrorPrefix).toBe('https://mirror.example/');

      const avail = await updater.checkForUpdates({ silent: false });
      expect(avail.phase).toBe('available');
      expect(avail.latestVersion).toBe('1.2.3');
      expect(avail.packageKind).toBe('app');
      expect(avail.assetName).toBe('Kitsune-v1.2.3-app-update.zip');

      // Calling applyUpdate() while in 'available' delegates to downloadUpdate().
      const ready = await updater.applyUpdate();
      expect(ready.phase).toBe('ready');
      expect(ready.progress).toBe(100);
      expect(requestedUrls).toContain(`https://mirror.example/${appZipUrl}`);
      expect(requestedUrls).toContain(appZipUrl);
      expect(emitted.some((s) => s.phase === 'downloading')).toBe(true);
      expect(emitted.some((s) => s.phase === 'verifying')).toBe(true);
      expect(fs.existsSync(path.join(homeDir, 'updates', '1.2.3', 'ready.json'))).toBe(true);
      // Archive removed after verified staging to keep disk lean.
      expect(fs.existsSync(path.join(homeDir, 'updates', '1.2.3', 'package.zip'))).toBe(false);

      // Fresh PortableUpdater instance immediately recognizes staged 1.2.3 as 'ready' on check!
      const secondInstance = new PortableUpdater({
        currentVersion: '1.2.2',
        homeDir,
        isPackaged: true,
        exePath,
        platform: 'win32',
        electronVersion: '45.4.1',
        fetchImpl: fetchMock,
      });
      const cachedReady = await secondInstance.checkForUpdates({ silent: false });
      expect(cachedReady.phase).toBe('ready');
      expect(cachedReady.latestVersion).toBe('1.2.3');

      // Calling applyUpdate() while 'ready' writes apply script, spawns it, emits installing, and triggers quit!
      const installing = await updater.applyUpdate();
      expect(installing.phase).toBe('installing');
      expect(spawnedScripts).toHaveLength(1);
      expect(spawnedScripts[0]).toMatch(/kitsune-apply-update-4242\.ps1$/);
      expect(fs.existsSync(spawnedScripts[0])).toBe(true);
      expect(onPrepareQuit).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('refuses install on SHA-256 mismatch, integrity failure, supports cancellation, and guards non-packaged dev mode', async () => {
    const { exePath, homeDir } = makeFakePortableLayout(tempRoot);
    const badPayload = Buffer.from('corrupted-zip-bytes', 'utf8');
    const zipUrl = 'https://github.com/Jayin9705/Kitsune/releases/download/v1.2.3/Kitsune-v1.2.3-win-x64-portable.zip';
    const release: GitHubRelease = {
      tag_name: 'v1.2.3',
      body: `- SHA-256: \`${HASH_A}\``,
      html_url: 'https://github.com/Jayin9705/Kitsune/releases/tag/v1.2.3',
      assets: [{ name: 'Kitsune-v1.2.3-win-x64-portable.zip', size: badPayload.byteLength, browser_download_url: zipUrl }],
    };

    // 1. SHA-256 mismatch rejected strictly
    const updaterMismatch = new PortableUpdater({
      currentVersion: '1.2.2',
      homeDir,
      isPackaged: true,
      exePath,
      platform: 'win32',
      fetchImpl: (async (input: string | URL | Request) => {
        const url = String(input);
        if (url === GITHUB_LATEST_RELEASE_API) return makeJsonResponse(release);
        return makeStreamingResponse([badPayload]);
      }) as typeof fetch,
      extractZip: async () => {
        throw new Error('extractZip must not be called on SHA-256 mismatch');
      },
    });
    await updaterMismatch.checkForUpdates({ silent: false });
    const badRes = await updaterMismatch.downloadUpdate();
    expect(badRes.phase).toBe('error');
    expect(badRes.error).toContain('SHA-256 verification failed');
    expect(fs.existsSync(path.join(homeDir, 'updates', '1.2.3', 'ready.json'))).toBe(false);

    // 2. Renderer integrity.json mismatch fails staged validation
    const tamperedStaging = path.join(tempRoot, 'tampered-stage');
    writeValidStagedApp(tamperedStaging, '// main', true);
    const tamperedCheck = validateStagedUpdate(tamperedStaging, 'app');
    expect(tamperedCheck.ok).toBe(false);

    // 3. Cancel mid-download resets cleanly to 'available'
    const validSha = sha256Of(badPayload);
    const releaseMatch: GitHubRelease = {
      ...release,
      body: `- SHA-256: \`${validSha}\``,
    };
    const updaterCancel = new PortableUpdater({
      currentVersion: '1.2.2',
      homeDir,
      isPackaged: true,
      exePath,
      platform: 'win32',
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url === GITHUB_LATEST_RELEASE_API) return makeJsonResponse(releaseMatch);
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }) as typeof fetch,
    });
    await updaterCancel.checkForUpdates({ silent: false });
    const dlPromise = updaterCancel.downloadUpdate();
    await new Promise((r) => setTimeout(r, 15));
    const afterCancel = updaterCancel.cancelUpdate();
    expect(afterCancel.phase).toBe('available');
    const dlDone = await dlPromise;
    expect(dlDone.phase).toBe('available');

    // 4. Non-packaged (!canAutoApply) dev mode opens GitHub Releases instead of spawning installer
    const openedUrls: string[] = [];
    const devUpdater = new PortableUpdater({
      currentVersion: '1.2.2',
      homeDir,
      isPackaged: false,
      exePath,
      platform: 'win32',
      fetchImpl: (async (input: string | URL | Request) => {
        const url = String(input);
        if (url === GITHUB_LATEST_RELEASE_API) return makeJsonResponse(releaseMatch);
        return makeStreamingResponse([badPayload]);
      }) as typeof fetch,
      extractZip: async (_zipPath, destDir) => {
        writeValidStagedPortable(destDir);
      },
      openExternal: async (url) => {
        openedUrls.push(url);
      },
    });
    await devUpdater.checkForUpdates({ silent: false });
    const devReady = await devUpdater.downloadUpdate();
    expect(devReady.phase).toBe('ready');
    expect(devReady.canAutoApply).toBe(false);
    const devApply = await devUpdater.applyUpdate();
    expect(devApply.phase).toBe('error');
    expect(openedUrls).toEqual(['https://github.com/Jayin9705/Kitsune/releases/tag/v1.2.3']);
  });

  it('honors autoCheckOnStart in scheduleStartupCheck()', async () => {
    const { exePath, homeDir } = makeFakePortableLayout(tempRoot);
    let calls = 0;
    const fetchMock = (async () => {
      calls += 1;
      return makeJsonResponse({ tag_name: 'v1.2.2', assets: [] });
    }) as typeof fetch;

    const u1 = new PortableUpdater({
      currentVersion: '1.2.2',
      homeDir,
      isPackaged: true,
      exePath,
      platform: 'win32',
      startupCheckDelayMs: 20,
      fetchImpl: fetchMock,
    });
    u1.scheduleStartupCheck();
    await new Promise((r) => setTimeout(r, 60));
    expect(calls).toBe(1);
    u1.dispose();

    // Disable autoCheckOnStart -> scheduleStartupCheck must not fire.
    u1.setConfig({ autoCheckOnStart: false });
    u1.scheduleStartupCheck();
    await new Promise((r) => setTimeout(r, 60));
    expect(calls).toBe(1);
    u1.dispose();
  });

  it('wires all jay:updates:* IPC handlers, RPC dispatcher, and status broadcasts cleanly', async () => {
    const { exePath, homeDir } = makeFakePortableLayout(tempRoot);
    const sent: Array<{ ch: string; payload: unknown }> = [];
    const fakeWin = {
      id: 1,
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: (ch: string, payload: unknown) => {
          sent.push({ ch, payload });
        },
      },
    };
    mockElectron.getAllWindows.mockReturnValue([fakeWin]);

    const updater = new PortableUpdater({
      currentVersion: '1.2.2',
      homeDir,
      isPackaged: true,
      exePath,
      platform: 'win32',
      fetchImpl: (async () =>
        makeJsonResponse({
          tag_name: 'v1.2.2',
          html_url: 'https://github.com/Jayin9705/Kitsune/releases/tag/v1.2.2',
          assets: [],
        })) as typeof fetch,
      onStatus: (status) => broadcastUpdateStatus(status),
    });

    const backend = {
      status: () => ({
        phase: 'ready',
        port: 4970,
        url: 'http://127.0.0.1:4970',
        wsUrl: 'ws://127.0.0.1:4970/ws',
        token: null,
        pid: 100,
        version: '1.2.2',
        startedAt: 1,
      }),
      restart: vi.fn(),
      stop: vi.fn(async () => undefined),
      tail: () => [],
    };
    const tray = {
      getIconState: () => ({ preference: 'auto', visible: false, available: false, closeToTray: false }),
      setIconPreference: vi.fn(),
      setUsage: vi.fn(),
      getCloseActionState: () => ({ action: 'quit', trayAvailable: false, trayHidden: false }),
      setCloseAction: vi.fn(),
      isVisible: () => false,
      showWindow: vi.fn(),
    };

    registerIpc({
      backend: backend as never,
      getWindow: () => fakeWin as never,
      ensureWindow: () => fakeWin as never,
      tray: tray as never,
      updater,
      ui: 'original',
      productVersion: '1.2.2',
      renderModeRunning: false,
      renderModeEnv: false,
      limitedAccessibilityRunning: false,
    });

    const statusHandler = mockElectron.handles.get('jay:updates:status');
    const checkHandler = mockElectron.handles.get('jay:updates:check');
    const rpcHandler = mockElectron.handles.get('jay:updates:set-membership');
    const openListeners = mockElectron.listeners.get('jay:updates:open-releases') ?? [];
    const applyListeners = mockElectron.listeners.get('jay:updates:apply') ?? [];
    const cancelListeners = mockElectron.listeners.get('jay:updates:cancel') ?? [];

    expect(statusHandler).toBeTypeOf('function');
    expect(checkHandler).toBeTypeOf('function');
    expect(rpcHandler).toBeTypeOf('function');
    expect(openListeners.length).toBeGreaterThan(0);
    expect(applyListeners.length).toBeGreaterThan(0);
    expect(cancelListeners.length).toBeGreaterThan(0);

    const initial = statusHandler?.({}) as UpdateStatus;
    expect(initial.phase).toBe('idle');
    expect(initial.currentVersion).toBe('1.2.2');

    // RPC setConfig persists & broadcasts updated status
    const afterConfig = (await rpcHandler?.({}, {
      action: 'setConfig',
      autoCheckOnStart: false,
      mirrorPrefix: 'https://gh-proxy.com',
    })) as UpdateStatus;
    expect(afterConfig.autoCheckOnStart).toBe(false);
    expect(afterConfig.mirrorPrefix).toBe('https://gh-proxy.com/');
    expect(sent.some((e) => e.ch === 'jay:updates:status')).toBe(true);

    // RPC getConfig & status return consistent UpdateStatus
    const gotConfig = (await rpcHandler?.({}, { action: 'getConfig' })) as UpdateStatus;
    expect(gotConfig.autoCheckOnStart).toBe(false);
    expect(gotConfig.mirrorPrefix).toBe('https://gh-proxy.com/');

    // jay:updates:check executes live check and pushes status update
    const checked = (await checkHandler?.({})) as UpdateStatus;
    expect(checked.phase).toBe('up-to-date');

    // jay:updates:open-releases opens the release URL via shell.openExternal
    for (const fn of openListeners) fn({});
    await new Promise((r) => setTimeout(r, 15));
    expect(mockElectron.openExternal).toHaveBeenCalledWith(
      'https://github.com/Jayin9705/Kitsune/releases/tag/v1.2.2',
    );
  });

  it('wires PortableUpdater in electron/main.ts and emits app-update.zip + update-manifest.json in build-portable-win.mjs', () => {
    const mainSrc = fs.readFileSync(path.join(root, 'electron', 'main.ts'), 'utf8');
    expect(mainSrc).toContain("const PRODUCT_VERSION = '1.2.10';");
    expect(mainSrc).toContain('new PortableUpdater(');
    expect(mainSrc).toContain('onPrepareQuit: () => requestQuit(true)');
    expect(mainSrc).toContain('updater?.scheduleStartupCheck()');

    const buildScriptPath = path.join(root, 'scripts', 'build-portable-win.mjs');
    const buildSrc = fs.readFileSync(buildScriptPath, 'utf8');
    expect(buildSrc).toContain('Kitsune-v${version}-app-update.zip');
    expect(buildSrc).toContain("const updateManifestName = 'update-manifest.json'");
    expect(buildSrc).toContain('compressPortableZip(appDir, appUpdateZipPath)');
    expect(buildSrc).toContain('schemaVersion: 1');
    expect(buildSrc).toContain('electronVersion');
    expect(buildSrc).toContain('appUpdate:');
    expect(buildSrc).toContain('KEEP_ELECTRON_LOCALES');
    expect(buildSrc).toContain("'zh-cn.pak'");
    expect(buildSrc).toContain("'dxcompiler.dll'");
    expect(buildSrc).toContain('SIZE_BUDGET_BYTES');

    const syntaxCheck = spawnSync(process.execPath, ['--check', buildScriptPath], { encoding: 'utf8' });
    expect(syntaxCheck.status, `node --check failed: ${syntaxCheck.stderr}`).toBe(0);
  });
});
