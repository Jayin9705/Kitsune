// Bundles the Kitsune Work Log (工作日志) UI (`src/worklog/index.tsx`) into the
// purified workbench renderer (`vendor/renderer/assets/worklog-ui.js`), deduplicating
// React 19 against Kitsune's existing `react-vendor-NrB_b0s1.js` chunk so hooks and
// native Kitsune components (`Markdown`, portals, Suspense) share a single React instance.
//
// Also exports deterministic CSS splice helpers (`/*kitsune-worklog-css-start*/ ...`)
// and manifest upsert/refresh helpers for `vendor/renderer/integrity.json` and
// `vendor/manifest.json`.
import { build, transformSync } from 'esbuild';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const thisFile = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(thisFile), '..');
const vendorDir = path.join(root, 'vendor');
const rendererDir = path.join(vendorDir, 'renderer');

export const WORKLOG_ENTRY = path.join(root, 'src', 'worklog', 'index.tsx');
export const WORKLOG_CSS_SRC = path.join(root, 'src', 'worklog', 'worklog.css');
export const WORKLOG_UI_REL = 'assets/worklog-ui.js';
export const WORKLOG_UI_OUT = path.join(rendererDir, WORKLOG_UI_REL);
export const INDEX_CSS_REL = 'assets/index-Y0VoBNNF.css';
export const INDEX_CSS_PATH = path.join(rendererDir, INDEX_CSS_REL);
export const WORKLOG_CSS_START = '/*kitsune-worklog-css-start*/';
export const WORKLOG_CSS_END = '/*kitsune-worklog-css-end*/';

const REACT_VENDOR_REL = './react-vendor-NrB_b0s1.js';

// Verified named exports of vendor/renderer/assets/react-vendor-NrB_b0s1.js (React 19.2.8):
//   R (Sm) = default React export
//   r (Sn) = React namespace object (useState, useEffect, Suspense, memo, ...)
//   j (Wd) = react/jsx-runtime ({ jsx, jsxs, Fragment })
//   a (Tm) = react-dom ({ createPortal, flushSync, ... })
//   b (kd) = react-dom/client ({ createRoot, hydrateRoot, ... })
const VIRTUAL_SHIMS = {
  react: [
    `import { R, r } from ${JSON.stringify(REACT_VENDOR_REL)};`,
    'export default R;',
    'export const {',
    '  Activity,',
    '  Children,',
    '  Component,',
    '  Fragment,',
    '  Profiler,',
    '  PureComponent,',
    '  StrictMode,',
    '  Suspense,',
    '  cache,',
    '  cacheSignal,',
    '  cloneElement,',
    '  createContext,',
    '  createElement,',
    '  createRef,',
    '  forwardRef,',
    '  isValidElement,',
    '  lazy,',
    '  memo,',
    '  startTransition,',
    '  unstable_useCacheRefresh,',
    '  use,',
    '  useActionState,',
    '  useCallback,',
    '  useContext,',
    '  useDebugValue,',
    '  useDeferredValue,',
    '  useEffect,',
    '  useEffectEvent,',
    '  useId,',
    '  useImperativeHandle,',
    '  useInsertionEffect,',
    '  useLayoutEffect,',
    '  useMemo,',
    '  useOptimistic,',
    '  useReducer,',
    '  useRef,',
    '  useState,',
    '  useSyncExternalStore,',
    '  useTransition,',
    '  version,',
    '} = r;',
  ].join('\n'),
  'react/jsx-runtime': [
    `import { j } from ${JSON.stringify(REACT_VENDOR_REL)};`,
    'export default j;',
    'export const jsx = j.jsx;',
    'export const jsxs = j.jsxs;',
    'export const jsxDEV = j.jsx;',
    'export const Fragment = j.Fragment;',
  ].join('\n'),
  'react/jsx-dev-runtime': [
    `import { j } from ${JSON.stringify(REACT_VENDOR_REL)};`,
    'export default j;',
    'export const jsx = j.jsx;',
    'export const jsxs = j.jsxs;',
    'export const jsxDEV = j.jsx;',
    'export const Fragment = j.Fragment;',
  ].join('\n'),
  'react-dom': [
    `import { a } from ${JSON.stringify(REACT_VENDOR_REL)};`,
    'export default a;',
    'export const {',
    '  createPortal,',
    '  flushSync,',
    '  preconnect,',
    '  prefetchDNS,',
    '  preinit,',
    '  preinitModule,',
    '  preload,',
    '  preloadModule,',
    '  requestFormReset,',
    '  unstable_batchedUpdates,',
    '  useFormState,',
    '  useFormStatus,',
    '  version,',
    '} = a;',
  ].join('\n'),
  'react-dom/client': [
    `import { b } from ${JSON.stringify(REACT_VENDOR_REL)};`,
    'export default b;',
    'export const { createRoot, hydrateRoot, version } = b;',
  ].join('\n'),
};

const kitsuneReactVendorPlugin = {
  name: 'kitsune-react19-vendor-dedup',
  setup(buildApi) {
    buildApi.onResolve({ filter: /^\.\/react-vendor-NrB_b0s1\.js$/ }, (args) => ({
      path: args.path,
      external: true,
    }));

    buildApi.onResolve({ filter: /^react(?:\/jsx-(?:dev-)?runtime)?$|^react-dom(?:\/client)?$/ }, (args) => ({
      path: args.path,
      namespace: 'kitsune-react-vendor',
    }));

    buildApi.onLoad({ filter: /.*/, namespace: 'kitsune-react-vendor' }, (args) => {
      const contents = VIRTUAL_SHIMS[args.path];
      if (!contents) {
        throw new Error(`[build-worklog-ui] unsupported React vendor shim: ${args.path}`);
      }
      return { contents, loader: 'js' };
    });

    // CSS is injected cleanly into index-Y0VoBNNF.css between markers; ignore any side-effect CSS imports.
    buildApi.onResolve({ filter: /\.css$/ }, (args) => ({
      path: args.path,
      namespace: 'kitsune-worklog-css-noop',
    }));
    buildApi.onLoad({ filter: /.*/, namespace: 'kitsune-worklog-css-noop' }, () => ({
      contents: '',
      loader: 'js',
    }));
  },
};

export function sha256Of(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function readWorklogCss() {
  if (!fs.existsSync(WORKLOG_CSS_SRC)) return null;
  const raw = fs.readFileSync(WORKLOG_CSS_SRC, 'utf8');
  if (!raw.trim()) return '';
  const compiled = transformSync(raw, { loader: 'css', minify: true, legalComments: 'none' }).code.trim();
  return compiled;
}

export function stripWorklogCssBlock(cssText) {
  const startIdx = cssText.indexOf(WORKLOG_CSS_START);
  if (startIdx === -1) return cssText;
  const endIdx = cssText.indexOf(WORKLOG_CSS_END, startIdx + WORKLOG_CSS_START.length);
  if (endIdx === -1) {
    return cssText.slice(0, startIdx).trimEnd() + '\n';
  }
  const before = cssText.slice(0, startIdx).trimEnd();
  const after = cssText.slice(endIdx + WORKLOG_CSS_END.length).trimStart();
  return after ? `${before}\n${after}` : `${before}\n`;
}

export function spliceWorklogCss(cssText, compiledCss) {
  const cleaned = stripWorklogCssBlock(cssText).trimEnd();
  if (!compiledCss) {
    return cleaned + '\n';
  }
  return `${cleaned}\n${WORKLOG_CSS_START}\n${compiledCss}\n${WORKLOG_CSS_END}\n`;
}

export function syncWorklogCss() {
  if (!fs.existsSync(INDEX_CSS_PATH) || !fs.existsSync(WORKLOG_CSS_SRC)) {
    return { changed: false, skipped: true };
  }
  const compiledCss = readWorklogCss();
  const before = fs.readFileSync(INDEX_CSS_PATH, 'utf8');
  const after = spliceWorklogCss(before, compiledCss);
  if (after === before) {
    return { changed: false, skipped: false };
  }
  fs.writeFileSync(INDEX_CSS_PATH, after, 'utf8');
  return { changed: true, skipped: false };
}

/**
 * Refreshes `vendor/renderer/integrity.json` and `vendor/manifest.json` with
 * support for upserting newly generated files (such as `assets/worklog-ui.js`
 * and `worklog.cjs`).
 */
export function refreshWorklogManifests({
  changedRendererFiles = [],
  upsertRendererFiles = [],
  upsertVendorFiles = [],
  verifyAll = false,
} = {}) {
  let integrityUpdated = 0;
  let manifestUpdated = 0;

  const integrityPath = path.join(rendererDir, 'integrity.json');
  const upsertRendererSet = new Set(upsertRendererFiles);
  const changedRendererSet = new Set([...changedRendererFiles, ...upsertRendererFiles]);

  if (fs.existsSync(integrityPath) && (verifyAll || changedRendererSet.size > 0)) {
    const prevJson = fs.readFileSync(integrityPath, 'utf8');
    const integrity = JSON.parse(prevJson);
    if (integrity && typeof integrity.files === 'object' && integrity.files) {
      const targets = verifyAll
        ? new Set([...Object.keys(integrity.files), ...upsertRendererSet])
        : new Set(
            [...changedRendererSet].filter(
              (rel) => upsertRendererSet.has(rel) || Object.prototype.hasOwnProperty.call(integrity.files, rel),
            ),
          );
      for (const rel of targets) {
        const target = path.join(rendererDir, rel);
        if (!fs.existsSync(target)) continue;
        const buf = fs.readFileSync(target);
        const size = buf.length;
        const sha256 = sha256Of(buf);
        const meta = integrity.files[rel];
        if (!meta || meta.size !== size || meta.sha256 !== sha256) {
          integrity.files[rel] = { size, sha256 };
          integrityUpdated += 1;
        }
      }
    }
    if (integrityUpdated > 0) {
      const nextJson = JSON.stringify(integrity, null, 2) + '\n';
      if (nextJson !== prevJson) {
        fs.writeFileSync(integrityPath, nextJson, 'utf8');
      }
    }
  }

  const manifestPath = path.join(vendorDir, 'manifest.json');
  const manifestUpserts = new Set([
    ...upsertVendorFiles,
    ...upsertRendererFiles.map((rel) => `renderer/${rel}`),
  ]);
  const manifestChanged = new Set([
    ...manifestUpserts,
    ...changedRendererFiles.map((rel) => `renderer/${rel}`),
  ]);
  if (changedRendererSet.size > 0 || integrityUpdated > 0) {
    manifestChanged.add('renderer/integrity.json');
  }

  if (fs.existsSync(manifestPath) && (verifyAll || manifestChanged.size > 0)) {
    const prevJson = fs.readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(prevJson);
    if (manifest && Array.isArray(manifest.files)) {
      const byFile = new Map();
      for (const entry of manifest.files) {
        if (entry && typeof entry.file === 'string') {
          byFile.set(entry.file, entry);
        }
      }

      const targets = verifyAll ? new Set([...byFile.keys(), ...manifestUpserts]) : manifestChanged;
      let inserted = false;

      for (const rel of targets) {
        const target = path.join(vendorDir, rel);
        if (!fs.existsSync(target)) continue;
        const buf = fs.readFileSync(target);
        const bytes = buf.length;
        const sha256 = sha256Of(buf);
        const existing = byFile.get(rel);
        if (existing) {
          if (existing.bytes !== bytes || existing.sha256 !== sha256) {
            existing.bytes = bytes;
            existing.sha256 = sha256;
            manifestUpdated += 1;
          }
        } else if (manifestUpserts.has(rel)) {
          const entry = { file: rel, bytes, sha256 };
          manifest.files.push(entry);
          byFile.set(rel, entry);
          inserted = true;
          manifestUpdated += 1;
        }
      }

      if (inserted) {
        manifest.files.sort((a, b) => String(a?.file ?? '').localeCompare(String(b?.file ?? '')));
      }
    }

    if (manifestUpdated > 0) {
      const nextJson = JSON.stringify(manifest, null, 2) + '\n';
      if (nextJson !== prevJson) {
        fs.writeFileSync(manifestPath, nextJson, 'utf8');
      }
    }
  }

  return { integrityUpdated, manifestUpdated };
}

export async function buildWorklogUi({ syncCss = true, syncManifests = true } = {}) {
  if (!fs.existsSync(WORKLOG_ENTRY)) {
    console.log('[build-worklog-ui] skipped (src/worklog/index.tsx not found)');
    return { skipped: true, built: false, changed: false, cssChanged: false, size: 0 };
  }
  if (!fs.existsSync(rendererDir)) {
    console.log('[build-worklog-ui] skipped (vendor/renderer not found)');
    return { skipped: true, built: false, changed: false, cssChanged: false, size: 0 };
  }

  const result = await build({
    entryPoints: [WORKLOG_ENTRY],
    outfile: WORKLOG_UI_OUT,
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: 'chrome130',
    minify: true,
    jsx: 'automatic',
    legalComments: 'none',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [kitsuneReactVendorPlugin],
    logLevel: 'silent',
  });

  const outFile = result.outputFiles?.[0];
  if (!outFile) {
    throw new Error('[build-worklog-ui] esbuild produced no output file');
  }
  const nextBuf = Buffer.from(outFile.contents);
  const prevBuf = fs.existsSync(WORKLOG_UI_OUT) ? fs.readFileSync(WORKLOG_UI_OUT) : null;
  const changed = !prevBuf || !prevBuf.equals(nextBuf);
  if (changed) {
    fs.mkdirSync(path.dirname(WORKLOG_UI_OUT), { recursive: true });
    fs.writeFileSync(WORKLOG_UI_OUT, nextBuf);
  }

  let cssChanged = false;
  if (syncCss) {
    const cssRes = syncWorklogCss();
    cssChanged = cssRes.changed;
  }

  if (syncManifests) {
    const changedRendererFiles = [WORKLOG_UI_REL];
    if (syncCss && fs.existsSync(INDEX_CSS_PATH)) changedRendererFiles.push(INDEX_CSS_REL);
    const { integrityUpdated, manifestUpdated } = refreshWorklogManifests({
      changedRendererFiles,
      upsertRendererFiles: [WORKLOG_UI_REL],
    });
    if (integrityUpdated > 0 || manifestUpdated > 0) {
      console.log(
        `[build-worklog-ui] manifests refreshed (integrity=${integrityUpdated}, manifest=${manifestUpdated})`,
      );
    }
  }

  console.log(
    `[build-worklog-ui] worklog-ui.js ${(nextBuf.length / 1024).toFixed(1)} KB` +
      `${changed ? '' : ' (up-to-date)'}${cssChanged ? ' + css updated' : ''}`,
  );
  return { skipped: false, built: true, changed, cssChanged, size: nextBuf.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(thisFile)) {
  await buildWorklogUi();
}
