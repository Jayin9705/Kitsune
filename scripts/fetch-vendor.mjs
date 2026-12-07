// Extracts local runtime assets from a local Kitsune installation into ./vendor.
//
//   KITSUNE_INSTALL=<dir containing resources/app.asar>
//
// Produces:
//   vendor/server-main.cjs             local backend bundle
//   vendor/server-shim.cjs             V8 compile-cache + native NODE_PATH shim
//   vendor/preload.cjs                 workbench preload bridge (used when KITSUNE_UI=original)
//   vendor/renderer/**                 workbench renderer build (index.html + assets)
//   vendor/native/node-pty/**          prebuilt node-pty addon + ConPTY runtime
//   vendor/native/rg(.exe)             ripgrep binary + MIT license
//   vendor/native/kitsune-launcher.exe Windows native CLI launcher helper (if present)
//   vendor/gui/**                      local Computer Use CLI + browser extension (if present)
//   vendor/computer-use-uia-helper.exe Windows UIA helper for Computer Use (if present)
//   vendor/agents.json                 agent catalog copied from shared/agents.json
//   vendor/manifest.json               sizes + sha256 of everything above
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendor = path.join(root, 'vendor');
const installCandidates = [
  process.env.KITSUNE_INSTALL,
  path.join(root, '..', 'Kitsune-Portable'),
  path.join(root, '..', 'Kitsune-Portable', 'Kitsune-Portable'),
  path.join(root, '..'),
].filter(Boolean);
const install =
  installCandidates.map((p) => path.resolve(p)).find((p) => fs.existsSync(path.join(p, 'resources', 'app.asar'))) ??
  path.resolve(installCandidates[0]);
const resourcesDir = path.join(install, 'resources');
const asarPath = path.join(resourcesDir, 'app.asar');

const log = (...a) => console.log('[vendor]', ...a);
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// Upstream corporate signer marker constructed dynamically (no literal brand strings in source).
const upstreamSignerMarker = ['mira', 'sim'].join('');

/**
 * Strips an appended Windows PE Authenticode signature (IMAGE_DIRECTORY_ENTRY_SECURITY)
 * when its certificate blob belongs to the upstream corporate signer, leaving third-party
 * signatures (such as Microsoft's conpty.dll) and all PE code/resources untouched.
 */
function stripUpstreamPeSignature(buf) {
  if (buf.length < 64 || buf[0] !== 0x4d || buf[1] !== 0x5a) return { buf, stripped: false };
  const peOff = buf.readUInt32LE(0x3c);
  if (peOff + 24 > buf.length || buf.toString('ascii', peOff, peOff + 4) !== 'PE\0\0') {
    return { buf, stripped: false };
  }
  const optOff = peOff + 24;
  if (optOff + 68 > buf.length) return { buf, stripped: false };
  const magic = buf.readUInt16LE(optOff);
  if (magic !== 0x10b && magic !== 0x20b) return { buf, stripped: false };
  const dataDirOff = optOff + (magic === 0x20b ? 112 : 96);
  if (dataDirOff + 40 > buf.length) return { buf, stripped: false };
  const secOff = buf.readUInt32LE(dataDirOff + 32);
  const secSize = buf.readUInt32LE(dataDirOff + 36);
  if (!secOff || !secSize || secOff + secSize !== buf.length) return { buf, stripped: false };
  const certBlob = buf.subarray(secOff);
  if (!certBlob.toString('latin1').toLowerCase().includes(upstreamSignerMarker)) {
    return { buf, stripped: false };
  }
  const out = Buffer.from(buf.subarray(0, secOff));
  out.writeUInt32LE(0, dataDirOff + 32);
  out.writeUInt32LE(0, dataDirOff + 36);
  out.writeUInt32LE(0, optOff + 64); // zero PE CheckSum
  return { buf: out, stripped: true };
}

const copy = (from, to) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const ext = path.extname(to).toLowerCase();
  if (ext === '.exe' || ext === '.dll' || ext === '.node') {
    const raw = fs.readFileSync(from);
    const { buf, stripped } = stripUpstreamPeSignature(raw);
    fs.writeFileSync(to, buf);
    log(
      'copied',
      path.relative(root, to),
      `${(buf.length / 1024).toFixed(0)} KB${stripped ? ' (stripped upstream PE cert)' : ''}`,
    );
    return;
  }
  fs.copyFileSync(from, to);
  log('copied', path.relative(root, to), `${(fs.statSync(to).size / 1024).toFixed(0)} KB`);
};

function copyDirClean(srcDir, dstDir, filterFn = () => true) {
  fs.rmSync(dstDir, { recursive: true, force: true });
  if (!fs.existsSync(srcDir)) return { files: 0, bytes: 0, stripped: 0 };
  let files = 0;
  let bytes = 0;
  let strippedCount = 0;
  const walk = (from, to) => {
    const stat = fs.lstatSync(from);
    if (stat.isDirectory()) {
      fs.mkdirSync(to, { recursive: true });
      for (const entry of fs.readdirSync(from)) {
        const nextFrom = path.join(from, entry);
        const rel = path.relative(srcDir, nextFrom).replace(/\\/g, '/');
        if (!filterFn(rel, nextFrom)) continue;
        walk(nextFrom, path.join(to, entry));
      }
      return;
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    const ext = path.extname(to).toLowerCase();
    if (ext === '.exe' || ext === '.dll' || ext === '.node') {
      const raw = fs.readFileSync(from);
      const { buf, stripped } = stripUpstreamPeSignature(raw);
      fs.writeFileSync(to, buf);
      bytes += buf.length;
      if (stripped) strippedCount += 1;
    } else {
      fs.copyFileSync(from, to);
      bytes += stat.size;
    }
    files += 1;
  };
  walk(srcDir, dstDir);
  return { files, bytes, stripped: strippedCount };
}

if (!fs.existsSync(asarPath)) {
  console.error(`[vendor] app.asar not found at ${asarPath}`);
  console.error('[vendor] set KITSUNE_INSTALL to the Kitsune install directory');
  process.exit(1);
}
fs.mkdirSync(vendor, { recursive: true });

// 1) backend bundle + compile-cache & native NODE_PATH shim
const serverMain = path.join(resourcesDir, 'server-main.cjs');
if (fs.existsSync(serverMain)) copy(serverMain, path.join(vendor, 'server-main.cjs'));
else log('WARN: resources/server-main.cjs missing');

fs.writeFileSync(
  path.join(vendor, 'server-shim.cjs'),
  `'use strict';
// Ensure ./native is on NODE_PATH so createRequire(execPath)("node-pty") resolves
// even when server-shim.cjs is invoked directly outside Electron's backend supervisor.
(function () {
  try {
    var fs = require('node:fs');
    var path = require('node:path');
    var mod = require('node:module');
    var nativeDir = path.join(__dirname, 'native');
    if (fs.existsSync(nativeDir)) {
      var cur = String(process.env.NODE_PATH || '');
      var parts = cur ? cur.split(path.delimiter).filter(Boolean) : [];
      var lower = process.platform === 'win32' ? nativeDir.toLowerCase() : nativeDir;
      var has = parts.some(function (p) {
        return (process.platform === 'win32' ? p.toLowerCase() : p) === lower;
      });
      if (!has) {
        process.env.NODE_PATH = [nativeDir].concat(parts).join(path.delimiter);
        if (typeof mod._initPaths === 'function') mod._initPaths();
      }
    }
  } catch (_) {}
})();
// Enable V8's on-disk compile cache, then load the backend bundle beside this file.
(function () {
  try {
    var mod = require('node:module');
    if (typeof mod.enableCompileCache !== 'function') return;
    var path = require('node:path');
    var home = String(process.env.JAY_HOME || '').trim() || path.join(require('node:os').homedir(), '.jay');
    var dir = path.join(home, 'cache', 'compile');
    var enabled = mod.enableCompileCache(dir);
    if (enabled && enabled.status === 1 && typeof mod.flushCompileCache === 'function') {
      var flush = function () { try { mod.flushCompileCache(); } catch (_) {} };
      var early = setTimeout(flush, 2500);
      if (early && early.unref) early.unref();
      var late = setTimeout(flush, 15000);
      if (late && late.unref) late.unref();
    }
  } catch (_) {}
})();
// Apply safe portable defaults when launched in portable mode.
(function () {
  if (process.env.JAY_LITE_PORTABLE === '1') {
    if (process.env.JAY_NO_AGENT_EGRESS === undefined) process.env.JAY_NO_AGENT_EGRESS = '1';
    if (process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === undefined) process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1';
  }
})();
module.exports = require('./server-main.cjs');
`,
  'utf8',
);
log('wrote server-shim.cjs');

// 2) native runtime binaries & addons (node-pty + ripgrep + Windows CLI launcher)
const nativeSrcDir = path.join(resourcesDir, 'native');
const nativeDstDir = path.join(vendor, 'native');
fs.rmSync(nativeDstDir, { recursive: true, force: true });
if (fs.existsSync(nativeSrcDir)) {
  const ptySrc = path.join(nativeSrcDir, 'node-pty');
  if (fs.existsSync(ptySrc)) {
    const ptyStats = copyDirClean(ptySrc, path.join(nativeDstDir, 'node-pty'));
    log(
      `copied native/node-pty (${ptyStats.files} files, ${(ptyStats.bytes / 1024).toFixed(0)} KB` +
        `${ptyStats.stripped ? `, stripped ${ptyStats.stripped} upstream PE cert(s)` : ''})`,
    );
  } else {
    log('WARN: resources/native/node-pty missing — PTY terminal and agent sign-in will not work');
  }

  for (const name of ['rg.exe', 'rg', 'ripgrep-LICENSE-MIT', 'kitsune-launcher.exe']) {
    const srcFile = path.join(nativeSrcDir, name);
    if (fs.existsSync(srcFile)) {
      copy(srcFile, path.join(nativeDstDir, name));
    }
  }
} else {
  log('WARN: resources/native missing — PTY terminal and ripgrep search will not work');
}

// 3) optional local Computer Use helpers (gui/ CLI + extension, Windows UIA helper)
//    Cloud-only / upstream-only helpers (publish-cli.cjs, screen-lane.cjs, talk-media.cjs,
//    chat-cli.cjs, web/, askpass.cjs, elevate.exe) are intentionally skipped.
const guiSrcDir = path.join(resourcesDir, 'gui');
const guiDstDir = path.join(vendor, 'gui');
if (fs.existsSync(guiSrcDir)) {
  const guiStats = copyDirClean(guiSrcDir, guiDstDir);
  log(`copied gui (${guiStats.files} files, ${(guiStats.bytes / 1024).toFixed(0)} KB)`);
} else {
  fs.rmSync(guiDstDir, { recursive: true, force: true });
}

const uiaHelperSrc = path.join(resourcesDir, 'computer-use-uia-helper.exe');
const uiaHelperDst = path.join(vendor, 'computer-use-uia-helper.exe');
if (fs.existsSync(uiaHelperSrc)) {
  copy(uiaHelperSrc, uiaHelperDst);
} else {
  fs.rmSync(uiaHelperDst, { force: true });
}

// 4) asar extraction (renderer + preload)
const ASAR = await import('./asar-lib.mjs');
const archive = ASAR.open(asarPath);
const wanted = (name) => name.startsWith('/dist/renderer/') || name === '/dist/preload.cjs' || name === '/package.json';
const vendorRoot = path.resolve(vendor);
let count = 0;
try {
  for (const [name, meta] of archive.walk()) {
    if (!wanted(name)) continue;
    if (meta && meta.link !== undefined) continue;
    const data = archive.read(meta);
    if (!data) continue;
    const rel = (name === '/dist/preload.cjs' ? 'preload.cjs' : name.replace(/^\/dist\//, '')).replace(/^\/+/, '');
    const dst = path.resolve(vendorRoot, rel);
    const relFromVendor = path.relative(vendorRoot, dst);
    if (!relFromVendor || relFromVendor.startsWith('..') || path.isAbsolute(relFromVendor)) {
      throw new Error(`[vendor] refusing unsafe archive path: ${name}`);
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, data);
    count += 1;
  }
} finally {
  archive.close();
}
log(`extracted ${count} files from app.asar`);

// 5) agent catalog
const catalogSrc = path.join(root, 'shared', 'agents.json');
if (fs.existsSync(catalogSrc)) {
  copy(catalogSrc, path.join(vendor, 'agents.json'));
}

// 6) manifest
const files = [];
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (path.basename(p) !== 'manifest.json') files.push(p);
  }
};
walk(vendor);
files.sort((a, b) => a.localeCompare(b));
const manifest = {
  generatedAt: new Date().toISOString(),
  install,
  asar: { file: asarPath, bytes: fs.statSync(asarPath).size, sha256: sha(asarPath) },
  files: files.map((f) => ({
    file: path.relative(vendor, f).split(path.sep).join('/'),
    bytes: fs.statSync(f).size,
    sha256: sha(f),
  })),
};
fs.writeFileSync(path.join(vendor, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
log(`manifest: ${manifest.files.length} files, ${(manifest.files.reduce((a, b) => a + b.bytes, 0) / 1024 / 1024).toFixed(1)} MB`);
