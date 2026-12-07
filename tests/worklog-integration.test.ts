import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendorDir = path.join(root, 'vendor');
const distServerDir = path.join(root, 'dist-server');
const rendererDir = path.join(vendorDir, 'renderer');
const assetsDir = path.join(rendererDir, 'assets');
const nodeRequire = createRequire(import.meta.url);

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function runNodeScript(scriptRelPath: string, args: string[] = []): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [path.join(root, scriptRelPath), ...args], {
    cwd: root,
    encoding: 'utf8',
  });
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

describe('Work Log backend bundle & server-main integration', () => {
  it('bundles worklog.cjs identically into vendor/ and dist-server/ and exposes mountWorklog', () => {
    const vendorWorklog = path.join(vendorDir, 'worklog.cjs');
    const distWorklog = path.join(distServerDir, 'worklog.cjs');
    expect(fs.existsSync(vendorWorklog)).toBe(true);
    expect(fs.existsSync(distWorklog)).toBe(true);
    expect(sha256File(vendorWorklog)).toBe(sha256File(distWorklog));

    const mod = nodeRequire(vendorWorklog) as Record<string, unknown>;
    expect(typeof mod.mountWorklog).toBe('function');
    expect(typeof mod.createWorklogService).toBe('function');
  });

  it('wires mountWorklog and dispose cleanly into vendor/server-main.cjs without touching server-shim.cjs', () => {
    const serverMainPath = path.join(vendorDir, 'server-main.cjs');
    const distServerMainPath = path.join(distServerDir, 'server-main.cjs');
    const serverShimPath = path.join(vendorDir, 'server-shim.cjs');

    expect(fs.existsSync(serverMainPath)).toBe(true);
    expect(fs.existsSync(distServerMainPath)).toBe(true);
    expect(sha256File(serverMainPath)).toBe(sha256File(distServerMainPath));

    const serverMainSrc = fs.readFileSync(serverMainPath, 'utf8');
    expect(serverMainSrc).toContain('require(_p)["mountWorklog"]({"app":bK,"host":ay,"router":bh,"homeDir":ie,"log":D2,"suppressTitle":Uv,"markSideQuestion":gai,"unmarkSideQuestion":yai,"atomRunner":bM?.["runner"]})');
    expect(serverMainSrc).toContain('bW?.["dispose"]?.(),bT["dispose"](),bM["dispose"](),');

    const serverShimSrc = fs.readFileSync(serverShimPath, 'utf8');
    expect(serverShimSrc).not.toContain('worklog');
  });
});

describe('Work Log UI bundle & React 19 deduplication', () => {
  it('bundles worklog-ui.js against react-vendor-NrB_b0s1.js with valid named imports and exports', () => {
    const worklogUiPath = path.join(assetsDir, 'worklog-ui.js');
    const reactVendorPath = path.join(assetsDir, 'react-vendor-NrB_b0s1.js');
    expect(fs.existsSync(worklogUiPath)).toBe(true);
    expect(fs.existsSync(reactVendorPath)).toBe(true);

    const uiSrc = fs.readFileSync(worklogUiPath, 'utf8');
    const vendorSrc = fs.readFileSync(reactVendorPath, 'utf8');

    // Must import from Kitsune's shared React 19 chunk and NOT inline a duplicate React runtime.
    const importMatch = uiSrc.match(/import\{([^}]+)\}from"\.\/react-vendor-NrB_b0s1\.js"/);
    expect(importMatch, 'worklog-ui.js must import from ./react-vendor-NrB_b0s1.js').not.toBeNull();
    expect(uiSrc).not.toContain('react.production.js');
    expect(uiSrc).not.toContain('react-dom.production.js');

    // Every imported export name from react-vendor-NrB_b0s1.js must exist in its export list.
    const vendorExportMatch = vendorSrc.match(/export\{([^}]+)\};?\s*$/);
    expect(vendorExportMatch).not.toBeNull();
    const vendorExportedNames = new Set(
      (vendorExportMatch?.[1] ?? '')
        .split(',')
        .map((part) => {
          const pieces = part.trim().split(/\s+as\s+/);
          return (pieces[1] ?? pieces[0]).trim();
        })
        .filter(Boolean),
    );
    const importedNames = (importMatch?.[1] ?? '')
      .split(',')
      .map((part) => part.trim().split(/\s+as\s+/)[0].trim())
      .filter(Boolean);
    expect(importedNames.length).toBeGreaterThan(0);
    for (const name of importedNames) {
      expect(vendorExportedNames.has(name), `react-vendor missing export: ${name}`).toBe(true);
    }

    // Must export WorklogSidebar and WorklogStage.
    const exportMatch = uiSrc.match(/export\{([^}]+)\}/);
    expect(exportMatch, 'worklog-ui.js must have ESM exports').not.toBeNull();
    const exportedNames = new Set(
      (exportMatch?.[1] ?? '')
        .split(',')
        .map((part) => {
          const pieces = part.trim().split(/\s+as\s+/);
          return (pieces[1] ?? pieces[0]).trim();
        })
        .filter(Boolean),
    );
    expect(exportedNames.has('WorklogSidebar')).toBe(true);
    expect(exportedNames.has('WorklogStage')).toBe(true);
  });
});

describe('Renderer UI patches & legacy 事项 label removal', () => {
  it('replaces legacy items tab labels across zh, en, and ja bundles', () => {
    const readingZoom = fs.readFileSync(path.join(assetsDir, 'reading-zoom-qwdZ1T5c.js'), 'utf8');
    expect(readingZoom).toContain('"m.tab.items":"工作日志","m.tab.itemsBar":"工作日志"');
    expect(readingZoom).toContain('"m.tab.items":"Work Log","m.tab.itemsBar":"Work Log"');
    expect(readingZoom).not.toContain('"m.tab.items":"事项"');
    expect(readingZoom).not.toContain('"m.tab.itemsBar":"事项"');
    expect(readingZoom).not.toContain('"m.tab.items":"Work items"');

    const i18nJa = fs.readFileSync(path.join(assetsDir, 'i18n-ja-D3POLEzl.js'), 'utf8');
    expect(i18nJa).toContain('"m.tab.items":"作業ログ","m.tab.itemsBar":"作業ログ"');
    expect(i18nJa).not.toContain('"m.tab.items":"課題"');

    const triagePending = fs.readFileSync(path.join(assetsDir, 'triage-pending-lCQ0IVcJ.js'), 'utf8');
    expect(triagePending).toContain('"chat.tab.items":"工作日志"');
    expect(triagePending).toContain('"chat.tab.items":"Work Log"');
    expect(triagePending).not.toContain('"chat.tab.items":"事项"');
    expect(triagePending).not.toContain('"chat.tab.items":"Work items"');
    expect(triagePending).toContain('kitsune-ctx-orange');

    const indexJa = fs.readFileSync(path.join(assetsDir, 'index-BcOibvcg.js'), 'utf8');
    expect(indexJa).toContain('"chat.tab.items":"作業ログ"');
    expect(indexJa).not.toContain('"chat.tab.items":"課題"');
  });

  it('wires WorklogSidebar, WorklogStage, book-open rail icon, and marker-bounded CSS cleanly', () => {
    const readingZoom = fs.readFileSync(path.join(assetsDir, 'reading-zoom-qwdZ1T5c.js'), 'utf8');
    expect(readingZoom).toContain('{id:"items",label:n("m.tab.items"),icon:t.jsx(Vw,{...b}),calls:0,fresh:!1}');
    expect(readingZoom).toContain('/*kitsune-worklog-sidebar-v1*/');
    expect(readingZoom).toContain('import("./worklog-ui.js").then(m=>({default:m.WorklogSidebar}))');

    const desktopApp = fs.readFileSync(path.join(assetsDir, 'desktop-app-CxaLn7oG.js'), 'utf8');
    expect(desktopApp).toContain('/*kitsune-worklog-stage-v1*/');
    expect(desktopApp).toContain('import("./worklog-ui.js").then(m=>({default:m.WorklogStage}))');
    expect(desktopApp).toContain('Markdown:xh');
    expect(desktopApp).toContain('function UV(){return null}');

    const triageLiveBoard = fs.readFileSync(path.join(assetsDir, 'triage-live-board-DcMj1ZyG.js'), 'utf8');
    expect(triageLiveBoard).toContain('/*kitsune-worklog-ml-v1*/');
    expect(triageLiveBoard).toContain('"data-channels-items":0');

    const css = fs.readFileSync(path.join(assetsDir, 'index-Y0VoBNNF.css'), 'utf8');
    expect(css).toContain('/* === Kitsune Composer Footer UI (patch-ui v3) === */');
    expect(css).toContain('/*kitsune-worklog-css-start*/');
    expect(css).toContain('/*kitsune-worklog-css-end*/');
    const startIdx = css.indexOf('/*kitsune-worklog-css-start*/');
    const endIdx = css.indexOf('/*kitsune-worklog-css-end*/');
    expect(endIdx).toBeGreaterThan(startIdx);
    const wlCss = css.slice(startIdx, endIdx);
    expect(wlCss).toContain('.wl-');
    expect(wlCss).toContain(':where(.wl-sidebar,.wl-stage,.wl-overlay) :where(button)');

    const portableSrc = fs.readFileSync(path.join(root, 'scripts', 'build-portable-win.mjs'), 'utf8');
    expect(portableSrc).toContain('vendor/worklog.cjs and dist-server/worklog.cjs differ');
  });
});

describe('Manifest & integrity hash verification and script idempotency', () => {
  it('keeps vendor/renderer/integrity.json and vendor/manifest.json hashes 100% in sync', () => {
    const integrityPath = path.join(rendererDir, 'integrity.json');
    const manifestPath = path.join(vendorDir, 'manifest.json');
    expect(fs.existsSync(integrityPath)).toBe(true);
    expect(fs.existsSync(manifestPath)).toBe(true);

    const integrity = JSON.parse(fs.readFileSync(integrityPath, 'utf8')) as {
      files: Record<string, { size: number; sha256: string }>;
    };
    expect(integrity.files['assets/worklog-ui.js']).toBeDefined();

    for (const [rel, meta] of Object.entries(integrity.files)) {
      const target = path.join(rendererDir, rel);
      expect(fs.existsSync(target), `missing renderer file in integrity.json: ${rel}`).toBe(true);
      const buf = fs.readFileSync(target);
      expect(buf.length, `size mismatch for ${rel}`).toBe(meta.size);
      expect(crypto.createHash('sha256').update(buf).digest('hex'), `sha256 mismatch for ${rel}`).toBe(meta.sha256);
    }

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      files: Array<{ file: string; bytes: number; sha256: string }>;
    };
    const byFile = new Map(manifest.files.map((e) => [e.file, e]));
    const requiredManifestFiles = [
      'worklog.cjs',
      'server-main.cjs',
      'renderer/integrity.json',
      'renderer/assets/worklog-ui.js',
      'renderer/assets/reading-zoom-qwdZ1T5c.js',
      'renderer/assets/desktop-app-CxaLn7oG.js',
      'renderer/assets/i18n-ja-D3POLEzl.js',
      'renderer/assets/triage-pending-lCQ0IVcJ.js',
      'renderer/assets/index-BcOibvcg.js',
      'renderer/assets/triage-live-board-DcMj1ZyG.js',
      'renderer/assets/index-Y0VoBNNF.css',
    ];
    for (const rel of requiredManifestFiles) {
      const entry = byFile.get(rel);
      expect(entry, `missing entry in vendor/manifest.json: ${rel}`).toBeDefined();
      const target = path.join(vendorDir, rel);
      const buf = fs.readFileSync(target);
      expect(buf.length, `manifest bytes mismatch for ${rel}`).toBe(entry?.bytes);
      expect(crypto.createHash('sha256').update(buf).digest('hex'), `manifest sha256 mismatch for ${rel}`).toBe(
        entry?.sha256,
      );
    }
  });

  it('re-runs purify-server.mjs and patch-ui.mjs (--verify) idempotently with zero changes', () => {
    const purifyRes = runNodeScript('scripts/purify-server.mjs');
    expect(purifyRes.status, purifyRes.stderr || purifyRes.stdout).toBe(0);
    expect(purifyRes.stdout).toContain('vendor/server-main.cjs: already clean');
    expect(purifyRes.stdout).toContain('"worklogMount":"already-patched"');
    expect(purifyRes.stdout).toContain('"worklogDispose":"already-patched"');

    const patchRes = runNodeScript('scripts/patch-ui.mjs');
    expect(patchRes.status, patchRes.stderr || patchRes.stdout).toBe(0);
    expect(patchRes.stdout).toContain('filesChanged=0, applied=0');

    const verifyRes = runNodeScript('scripts/patch-ui.mjs', ['--verify']);
    expect(verifyRes.status, verifyRes.stderr || verifyRes.stdout).toBe(0);
    expect(verifyRes.stdout).toContain('filesChanged=0, applied=0');
  });
});
