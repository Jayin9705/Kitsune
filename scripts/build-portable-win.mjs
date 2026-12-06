// Packages a standalone Windows x64 portable distribution into:
//   release/Kitsune-win-x64-portable/Kitsune.exe
//   release/Kitsune-v<version>-win-x64-portable.zip
//
// Layout inside release/Kitsune-win-x64-portable/:
//   Kitsune.exe                     Electron runtime renamed from electron.exe, with Kitsune icon & PE metadata
//   *.dll, *.pak, *.dat, locales/   Chromium + Electron runtime files
//   LICENSE, LICENSE.electron.txt   MIT licenses
//   resources/app/
//     package.json                  minimal runtime manifest
//     assets/                       Kitsune icon.ico, icon.png, tray-icon.png, icon.svg
//     dist/                         lightweight dashboard build (without *.map)
//     dist-electron/                main.cjs + preload.cjs (without *.map)
//     shared/agents.json            agent catalog
//     vendor/                       single deduplicated backend (server-main.cjs + server-shim.cjs),
//                                   native/ (node-pty + ConPTY + ripgrep + launcher), optional gui/
//                                   and UIA helper, purified workbench renderer/, preload.cjs, manifests
//
// User state (.kitsune-data/, accounts/, cli-tools/) is created beside Kitsune.exe on first run
// and is NEVER included in the portable package.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rcedit } from 'rcedit';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgPath = path.join(root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

const version = String(pkg.version || '0.0.0');
const stageName = 'Kitsune-win-x64-portable';
const releaseDir = process.env.KITSUNE_PORTABLE_OUT_DIR
  ? path.resolve(process.env.KITSUNE_PORTABLE_OUT_DIR)
  : path.join(root, 'release');
const stageDir = path.join(releaseDir, stageName);
const appDir = path.join(stageDir, 'resources', 'app');
const zipName = `Kitsune-v${version}-win-x64-portable.zip`;
const zipPath = path.join(releaseDir, zipName);
const skipZip = process.env.KITSUNE_PORTABLE_SKIP_ZIP === '1';

const electronDistDir = path.join(root, 'node_modules', 'electron', 'dist');
const assetsDir = path.join(root, 'assets');
const distDir = path.join(root, 'dist');
const distElectronDir = path.join(root, 'dist-electron');
const distServerDir = path.join(root, 'dist-server');
const vendorDir = path.join(root, 'vendor');

function fail(msg) {
  console.error(`[build-portable] ERROR: ${msg}`);
  process.exit(1);
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function fmtBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function copyTree(src, dst, filterFn = () => true) {
  let files = 0;
  let bytes = 0;
  const walk = (from, to) => {
    const stat = fs.lstatSync(from);
    if (stat.isDirectory()) {
      fs.mkdirSync(to, { recursive: true });
      for (const entry of fs.readdirSync(from)) {
        const nextFrom = path.join(from, entry);
        const rel = path.relative(src, nextFrom).replace(/\\/g, '/');
        if (!filterFn(rel, nextFrom)) continue;
        walk(nextFrom, path.join(to, entry));
      }
      return;
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    files += 1;
    bytes += stat.size;
  };
  walk(src, dst);
  return { files, bytes };
}

function verifyInputs() {
  const requiredFiles = [
    [path.join(electronDistDir, 'electron.exe'), 'Run "npm install" to restore Electron runtime.'],
    [path.join(distDir, 'index.html'), 'Run "npm run build:renderer" first.'],
    [path.join(distElectronDir, 'main.cjs'), 'Run "npm run build:electron" first.'],
    [path.join(distElectronDir, 'preload.cjs'), 'Run "npm run build:electron" first.'],
    [path.join(vendorDir, 'server-main.cjs'), 'Run "npm run fetch:vendor && npm run purify:vendor" first.'],
    [path.join(vendorDir, 'server-shim.cjs'), 'Run "npm run fetch:vendor" first.'],
    [path.join(vendorDir, 'preload.cjs'), 'Run "npm run fetch:vendor" first.'],
    [path.join(vendorDir, 'agents.json'), 'Run "npm run fetch:vendor" first.'],
    [path.join(vendorDir, 'package.json'), 'Run "npm run fetch:vendor" first.'],
    [path.join(vendorDir, 'renderer', 'index.html'), 'Run "npm run fetch:vendor && npm run purify:vendor" first.'],
    [path.join(vendorDir, 'native', 'node-pty', 'package.json'), 'Run "npm run fetch:vendor" to bundle native PTY support.'],
    [path.join(vendorDir, 'native', 'node-pty', 'lib', 'index.js'), 'Run "npm run fetch:vendor" to bundle native PTY support.'],
    [path.join(vendorDir, 'native', 'node-pty', 'prebuilds', 'win32-x64', 'conpty.node'), 'Run "npm run fetch:vendor" to bundle Windows ConPTY addon.'],
    [path.join(vendorDir, 'native', 'node-pty', 'prebuilds', 'win32-x64', 'conpty_console_list.node'), 'Run "npm run fetch:vendor" to bundle Windows ConPTY console list addon.'],
    [path.join(vendorDir, 'native', 'node-pty', 'prebuilds', 'win32-x64', 'conpty', 'conpty.dll'), 'Run "npm run fetch:vendor" to bundle conpty.dll.'],
    [path.join(vendorDir, 'native', 'node-pty', 'prebuilds', 'win32-x64', 'conpty', 'OpenConsole.exe'), 'Run "npm run fetch:vendor" to bundle OpenConsole.exe.'],
    [path.join(vendorDir, 'native', 'rg.exe'), 'Run "npm run fetch:vendor" to bundle ripgrep (rg.exe).'],
    [path.join(root, 'shared', 'agents.json'), 'Missing shared/agents.json.'],
    [path.join(assetsDir, 'icon.ico'), 'Missing assets/icon.ico.'],
    [path.join(assetsDir, 'icon.png'), 'Missing assets/icon.png.'],
    [path.join(assetsDir, 'tray-icon.png'), 'Missing assets/tray-icon.png.'],
    [path.join(root, 'LICENSE'), 'Missing LICENSE.'],
  ];
  for (const [file, hint] of requiredFiles) {
    if (!fs.existsSync(file)) fail(`missing ${path.relative(root, file)} — ${hint}`);
  }

  // Ensure vendor/server-main.cjs and dist-server/server-main.cjs (if built) are in sync.
  const distServerMain = path.join(distServerDir, 'server-main.cjs');
  if (fs.existsSync(distServerMain)) {
    const a = sha256File(path.join(vendorDir, 'server-main.cjs'));
    const b = sha256File(distServerMain);
    if (a !== b) {
      fail('vendor/server-main.cjs and dist-server/server-main.cjs differ — run "npm run build:server" first.');
    }
  }

  // Verify purified renderer integrity manifest before packaging.
  const integrityPath = path.join(vendorDir, 'renderer', 'integrity.json');
  if (fs.existsSync(integrityPath)) {
    const manifest = JSON.parse(fs.readFileSync(integrityPath, 'utf8'));
    const entries = manifest.files && typeof manifest.files === 'object' ? manifest.files : manifest;
    let checked = 0;
    let mismatches = 0;
    for (const [rel, meta] of Object.entries(entries)) {
      if (!meta || typeof meta !== 'object' || typeof meta.sha256 !== 'string') continue;
      const target = path.join(vendorDir, 'renderer', rel);
      if (!fs.existsSync(target) || sha256File(target) !== meta.sha256) {
        console.error(`[build-portable] integrity mismatch: vendor/renderer/${rel}`);
        mismatches += 1;
      }
      checked += 1;
    }
    if (mismatches > 0) fail(`vendor/renderer/integrity.json has ${mismatches} mismatches.`);
    console.log(`[build-portable] verified renderer integrity (${checked} files)`);
  }

  // Verify purified Windows OAuth external URL opener invariants before packaging.
  const vendorServerSrc = fs.readFileSync(path.join(vendorDir, 'server-main.cjs'), 'utf8');
  if (
    vendorServerSrc.includes('["cmd",["/c","start","",a10]]') ||
    !vendorServerSrc.includes('Start-Process -FilePath $u')
  ) {
    fail('vendor/server-main.cjs is missing safe Windows URL opener patches — run "npm run purify:vendor && npm run build:server" first.');
  }
  const desktopAppBundle = path.join(vendorDir, 'renderer', 'assets', 'desktop-app-CxaLn7oG.js');
  if (fs.existsSync(desktopAppBundle)) {
    const desktopAppSrc = fs.readFileSync(desktopAppBundle, 'utf8');
    if (
      desktopAppSrc.includes('uz(r,n.mode==="remote",') ||
      !desktopAppSrc.includes('uz(r,!0,u.useMemo(()=>pz(')
    ) {
      fail('vendor/renderer desktop-app bundle is missing local desktop shellRegister patch — run "npm run purify:vendor" first.');
    }
  }
}

function verifyStageClean(dir) {
  const forbiddenDirs = new Set([
    '.kitsune-data',
    'accounts',
    'cli-tools',
    'node_modules',
    'tests',
    '.git',
  ]);
  const forbiddenNames = new Set([
    'default_app.asar',
    'electron.exe',
    '.env',
  ]);
  const leaks = [];
  let totalFiles = 0;
  let totalBytes = 0;

  const walk = (curr) => {
    for (const entry of fs.readdirSync(curr, { withFileTypes: true })) {
      const full = path.join(curr, entry.name);
      const rel = path.relative(dir, full).replace(/\\/g, '/');
      const lower = entry.name.toLowerCase();
      if (entry.isDirectory()) {
        if (forbiddenDirs.has(lower)) {
          leaks.push(rel);
          continue;
        }
        walk(full);
        continue;
      }
      totalFiles += 1;
      totalBytes += fs.statSync(full).size;
      if (
        forbiddenNames.has(lower) ||
        lower.startsWith('.env.') ||
        lower.startsWith('smoke-window') ||
        lower.endsWith('.key') ||
        lower.endsWith('.token') ||
        lower.endsWith('.log')
      ) {
        leaks.push(rel);
      }
    }
  };
  walk(dir);

  if (leaks.length > 0) {
    fail(`forbidden files found in staged package:\n  ${leaks.join('\n  ')}`);
  }
  return { totalFiles, totalBytes };
}

function compressPortableZip(sourceDir, destinationZip) {
  if (process.platform !== 'win32') {
    fail('build-portable-win.mjs must be run on Windows to create the Windows portable ZIP.');
  }
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    `if (Test-Path -LiteralPath '${destinationZip.replace(/'/g, "''")}') { Remove-Item -LiteralPath '${destinationZip.replace(/'/g, "''")}' -Force }`,
    `[System.IO.Compression.ZipFile]::CreateFromDirectory('${sourceDir.replace(/'/g, "''")}', '${destinationZip.replace(/'/g, "''")}', [System.IO.Compression.CompressionLevel]::Optimal, $true)`,
  ].join('; ');

  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
    stdio: 'inherit',
  });
  if (res.status !== 0) {
    fail(`ZIP compression failed with exit code ${res.status}`);
  }
}

function toWinFileVersion(ver) {
  const m = String(ver || '').match(/^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return '0.0.0.0';
  return `${m[1]}.${m[2]}.${m[3]}.${m[4] ?? '0'}`;
}

async function embedExecutableResources(exePath) {
  const author = String(pkg.author || 'jay');
  const iconPath = path.join(assetsDir, 'icon.ico');
  const fileVersion = toWinFileVersion(version);
  await rcedit(exePath, {
    icon: iconPath,
    'file-version': fileVersion,
    'product-version': version,
    'version-string': {
      ProductName: 'Kitsune',
      FileDescription: 'Kitsune',
      CompanyName: author,
      LegalCopyright: `Copyright (c) 2026 ${author}`,
      OriginalFilename: 'Kitsune.exe',
      InternalName: 'Kitsune',
    },
  });
  console.log(
    `[build-portable] embedded Kitsune icon & PE metadata into Kitsune.exe (FileVersion=${fileVersion}, ProductVersion=${version})`,
  );
}

function cleanStageDir(dir) {
  if (!fs.existsSync(dir)) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
    return;
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
    if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES' && code !== 'ENOTEMPTY') {
      throw err;
    }
  }

  // Fallback: remove every file and empty subdirectory inside `dir`. If any file (such as a running
  // Kitsune.exe) is locked, fail clearly; if only an empty directory has a CWD handle, reuse it.
  const lockedFiles = [];
  const purge = (curr) => {
    for (const entry of fs.readdirSync(curr, { withFileTypes: true })) {
      const full = path.join(curr, entry.name);
      if (entry.isDirectory()) {
        purge(full);
        try {
          fs.rmdirSync(full);
        } catch (err) {
          const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
          if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'ENOTEMPTY') throw err;
        }
      } else {
        try {
          fs.unlinkSync(full);
        } catch (err) {
          const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : String(err);
          lockedFiles.push(`${path.relative(dir, full)} (${code})`);
        }
      }
    }
  };
  purge(dir);
  if (lockedFiles.length > 0) {
    fail(
      `cannot replace locked file(s) in ${dir}:\n  ${lockedFiles.slice(0, 8).join('\n  ')}\nClose any running Kitsune.exe in that folder before running build:portable so the unpacked directory stays in sync with the ZIP.`,
    );
  }
  try {
    fs.rmdirSync(dir);
  } catch {
    /* empty directory shell held as CWD; safe to repopulate cleanly */
  }
}

async function main() {
  const t0 = Date.now();
  verifyInputs();

  fs.mkdirSync(releaseDir, { recursive: true });
  cleanStageDir(stageDir);
  fs.rmSync(zipPath, { force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  // 1. Copy Electron Windows runtime (excluding resources/default_app.asar), rename electron.exe -> Kitsune.exe,
  //    and embed the Kitsune icon + clean PE version metadata.
  const runtimeStats = copyTree(electronDistDir, stageDir, (rel) => {
    const lower = rel.toLowerCase();
    if (lower === 'resources/default_app.asar') return false;
    return true;
  });
  const kitsuneExePath = path.join(stageDir, 'Kitsune.exe');
  fs.renameSync(path.join(stageDir, 'electron.exe'), kitsuneExePath);
  await embedExecutableResources(kitsuneExePath);

  // Preserve Electron's own license alongside Kitsune's MIT LICENSE.
  const electronLicense = path.join(stageDir, 'LICENSE');
  if (fs.existsSync(electronLicense)) {
    fs.renameSync(electronLicense, path.join(stageDir, 'LICENSE.electron.txt'));
  }
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(stageDir, 'LICENSE'));
  console.log(`[build-portable] staged Electron runtime (${runtimeStats.files} files, ${fmtBytes(runtimeStats.bytes)})`);

  // 2. Stage minimal resources/app/ payload.
  fs.mkdirSync(appDir, { recursive: true });
  const runtimePkg = {
    name: 'kitsune',
    productName: 'Kitsune',
    version,
    private: true,
    author: pkg.author || 'jay',
    description: pkg.description || 'Local-first open-source multi-agent AI desktop workbench.',
    license: pkg.license || 'MIT',
    main: 'dist-electron/main.cjs',
    type: 'module',
  };
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify(runtimePkg, null, 2) + '\n', 'utf8');

  const noMaps = (rel) => !rel.toLowerCase().endsWith('.map');
  const assetsStats = copyTree(assetsDir, path.join(appDir, 'assets'));
  const distStats = copyTree(distDir, path.join(appDir, 'dist'), noMaps);
  const electronAppStats = copyTree(distElectronDir, path.join(appDir, 'dist-electron'), noMaps);

  fs.mkdirSync(path.join(appDir, 'shared'), { recursive: true });
  fs.copyFileSync(path.join(root, 'shared', 'agents.json'), path.join(appDir, 'shared', 'agents.json'));

  // Keep a single deduplicated backend copy under resources/app/vendor/ (server-main.cjs + server-shim.cjs).
  // electron/backend.ts automatically resolves vendor/server-shim.cjs when dist-server/ is omitted,
  // while electron/agents.ts vendorInfo() and vendor/manifest.json both expect vendor/server-main.cjs.
  // This saves ~18 MB uncompressed without breaking any runtime or UI diagnostics.
  const vendorStats = copyTree(vendorDir, path.join(appDir, 'vendor'), (rel) => {
    const lower = rel.toLowerCase();
    if (lower.endsWith('.map') || lower.endsWith('.log')) return false;
    return true;
  });

  console.log(
    `[build-portable] staged resources/app/ ` +
      `(assets: ${assetsStats.files} files, dist: ${distStats.files} files, dist-electron: ${electronAppStats.files} files, vendor: ${vendorStats.files} files / ${fmtBytes(vendorStats.bytes)})`,
  );

  // Verify essential native PTY & ripgrep binaries were staged into resources/app/vendor/native/.
  const requiredStagedNative = [
    'resources/app/vendor/native/node-pty/lib/index.js',
    'resources/app/vendor/native/node-pty/prebuilds/win32-x64/conpty.node',
    'resources/app/vendor/native/node-pty/prebuilds/win32-x64/conpty_console_list.node',
    'resources/app/vendor/native/node-pty/prebuilds/win32-x64/conpty/conpty.dll',
    'resources/app/vendor/native/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe',
    'resources/app/vendor/native/rg.exe',
  ];
  for (const rel of requiredStagedNative) {
    if (!fs.existsSync(path.join(stageDir, rel))) {
      fail(`missing staged native runtime file: ${rel}`);
    }
  }

  // 3. Hygiene verification before archiving.
  const stageTotals = verifyStageClean(stageDir);
  console.log(
    `[build-portable] verified clean stage: ${stageTotals.totalFiles} files, ${fmtBytes(stageTotals.totalBytes)} uncompressed`,
  );

  // 4. Compress to release/Kitsune-v<version>-win-x64-portable.zip.
  if (skipZip) {
    const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`[build-portable] staged directory ready (zip skipped): ${stageDir}`);
    console.log(`[build-portable] completed in ${elapsedSec}s`);
    return;
  }
  console.log(`[build-portable] compressing ${zipName} ...`);
  compressPortableZip(stageDir, zipPath);

  const zipStat = fs.statSync(zipPath);
  const zipHash = sha256File(zipPath);
  const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`[build-portable] ready: ${zipPath}`);
  console.log(`[build-portable] size: ${fmtBytes(zipStat.size)} (${zipStat.size} bytes)`);
  console.log(`[build-portable] sha256: ${zipHash}`);
  console.log(`[build-portable] completed in ${elapsedSec}s`);
}

main().catch((err) => {
  fail(err && err.stack ? err.stack : String(err));
});
