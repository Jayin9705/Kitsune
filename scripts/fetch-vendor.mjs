// Extracts local runtime assets from a local Kitsune installation into ./vendor.
//
//   KITSUNE_INSTALL=<dir containing resources/app.asar>
//
// Produces:
//   vendor/server-main.cjs   local backend bundle
//   vendor/server-shim.cjs   V8 compile-cache shim
//   vendor/preload.cjs       workbench preload bridge (used when KITSUNE_UI=original)
//   vendor/renderer/**       workbench renderer build (index.html + assets)
//   vendor/agents.json       agent catalog copied from shared/agents.json
//   vendor/manifest.json     sizes + sha256 of everything above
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
const asarPath = path.join(install, 'resources', 'app.asar');

const log = (...a) => console.log('[vendor]', ...a);
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const copy = (from, to) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  log('copied', path.relative(root, to), `${(fs.statSync(to).size / 1024).toFixed(0)} KB`);
};

if (!fs.existsSync(asarPath)) {
  console.error(`[vendor] app.asar not found at ${asarPath}`);
  console.error('[vendor] set KITSUNE_INSTALL to the Kitsune install directory');
  process.exit(1);
}
fs.mkdirSync(vendor, { recursive: true });

// 1) backend bundle + compile-cache shim
const serverMain = path.join(install, 'resources', 'server-main.cjs');
if (fs.existsSync(serverMain)) copy(serverMain, path.join(vendor, 'server-main.cjs'));
else log('WARN: resources/server-main.cjs missing');

fs.writeFileSync(
  path.join(vendor, 'server-shim.cjs'),
  `'use strict';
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
module.exports = require('./server-main.cjs');
`,
  'utf8',
);
log('wrote server-shim.cjs');

// 2) asar extraction (renderer + preload)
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

// 3) agent catalog
const catalogSrc = path.join(root, 'shared', 'agents.json');
if (fs.existsSync(catalogSrc)) {
  copy(catalogSrc, path.join(vendor, 'agents.json'));
}

// 4) manifest
const files = [];
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (path.basename(p) !== 'manifest.json') files.push(p);
  }
};
walk(vendor);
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
fs.writeFileSync(path.join(vendor, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
log(`manifest: ${manifest.files.length} files, ${(manifest.files.reduce((a, b) => a + b.bytes, 0) / 1024 / 1024).toFixed(1)} MB`);
