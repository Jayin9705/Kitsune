// Bundles the Kitsune v1.2.2 Extras UI (`src/extras/index.tsx`: Fox-top RailUpdateBadge +
// Settings -> System Version/Auto-Update & Session Auto-Title cards) into the purified
// workbench renderer (`vendor/renderer/assets/kitsune-extras-ui.js`), deduplicating
// React 19 against Kitsune's existing `react-vendor-NrB_b0s1.js` chunk so hooks, portals,
// and Suspense share a single React runtime.
//
// Also exports deterministic CSS splice helpers (`/*kitsune-extras-css-start*/ ...`)
// and vendorDir-aware manifest refresh helpers for `integrity.json` and `manifest.json`.
import { build, transformSync } from 'esbuild';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const thisFile = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(thisFile), '..');
const defaultVendorDir = path.join(root, 'vendor');
const defaultRendererDir = path.join(defaultVendorDir, 'renderer');

export const EXTRAS_ENTRY = path.join(root, 'src', 'extras', 'index.tsx');
export const EXTRAS_CSS_SRC = path.join(root, 'src', 'extras', 'extras.css');
export const EXTRAS_UI_REL = 'assets/kitsune-extras-ui.js';
export const EXTRAS_UI_OUT = path.join(defaultRendererDir, EXTRAS_UI_REL);
export const INDEX_CSS_REL = 'assets/index-Y0VoBNNF.css';
export const INDEX_CSS_PATH = path.join(defaultRendererDir, INDEX_CSS_REL);
export const EXTRAS_CSS_START = '/*kitsune-extras-css-start*/';
export const EXTRAS_CSS_END = '/*kitsune-extras-css-end*/';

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
        throw new Error(`[build-extras-ui] unsupported React vendor shim: ${args.path}`);
      }
      return { contents, loader: 'js' };
    });

    // CSS is injected cleanly into index-Y0VoBNNF.css between markers; ignore side-effect CSS imports.
    buildApi.onResolve({ filter: /\.css$/ }, (args) => ({
      path: args.path,
      namespace: 'kitsune-extras-css-noop',
    }));
    buildApi.onLoad({ filter: /.*/, namespace: 'kitsune-extras-css-noop' }, () => ({
      contents: '',
      loader: 'js',
    }));
  },
};

export function sha256Of(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function readExtrasCss() {
  if (!fs.existsSync(EXTRAS_CSS_SRC)) return null;
  const raw = fs.readFileSync(EXTRAS_CSS_SRC, 'utf8');
  if (!raw.trim()) return '';
  return transformSync(raw, { loader: 'css', minify: true, legalComments: 'none' }).code.trim();
}

export function stripExtrasCssBlock(cssText) {
  const startIdx = cssText.indexOf(EXTRAS_CSS_START);
  if (startIdx === -1) return cssText;
  const endIdx = cssText.indexOf(EXTRAS_CSS_END, startIdx + EXTRAS_CSS_START.length);
  if (endIdx === -1) {
    return cssText.slice(0, startIdx).trimEnd() + '\n';
  }
  const before = cssText.slice(0, startIdx).trimEnd();
  const after = cssText.slice(endIdx + EXTRAS_CSS_END.length).trimStart();
  return after ? `${before}\n${after}` : `${before}\n`;
}

export function spliceExtrasCss(cssText, compiledCss) {
  const cleaned = stripExtrasCssBlock(cssText).trimEnd();
  if (!compiledCss) {
    return cleaned + '\n';
  }
  return `${cleaned}\n${EXTRAS_CSS_START}\n${compiledCss}\n${EXTRAS_CSS_END}\n`;
}

export function syncExtrasCss({ vendorDir = defaultVendorDir } = {}) {
  const indexCssPath = path.join(vendorDir, 'renderer', INDEX_CSS_REL);
  if (!fs.existsSync(indexCssPath) || !fs.existsSync(EXTRAS_CSS_SRC)) {
    return { changed: false, skipped: true };
  }
  const compiledCss = readExtrasCss();
  const before = fs.readFileSync(indexCssPath, 'utf8');
  const after = spliceExtrasCss(before, compiledCss);
  if (after === before) {
    return { changed: false, skipped: false };
  }
  fs.writeFileSync(indexCssPath, after, 'utf8');
  return { changed: true, skipped: false };
}

/**
 * Refreshes `<vendorDir>/renderer/integrity.json` and `<vendorDir>/manifest.json` with
 * support for upserting newly generated renderer/vendor files (e.g. `assets/kitsune-extras-ui.js`).
 */
export function refreshRendererManifests({
  vendorDir = defaultVendorDir,
  changedRendererFiles = [],
  upsertRendererFiles = [],
  upsertVendorFiles = [],
  verifyAll = false,
} = {}) {
  const rendererDir = path.join(vendorDir, 'renderer');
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

export async function buildExtrasUi({
  syncCss = true,
  syncManifests = true,
  vendorDir = defaultVendorDir,
} = {}) {
  const rendererDir = path.join(vendorDir, 'renderer');
  const outPath = path.join(rendererDir, EXTRAS_UI_REL);
  const indexCssPath = path.join(rendererDir, INDEX_CSS_REL);

  if (!fs.existsSync(EXTRAS_ENTRY)) {
    console.log('[build-extras-ui] skipped (src/extras/index.tsx not found)');
    return { skipped: true, built: false, changed: false, cssChanged: false, size: 0 };
  }
  if (!fs.existsSync(rendererDir)) {
    console.log('[build-extras-ui] skipped (vendor/renderer not found)');
    return { skipped: true, built: false, changed: false, cssChanged: false, size: 0 };
  }

  const result = await build({
    entryPoints: [EXTRAS_ENTRY],
    outfile: outPath,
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
    throw new Error('[build-extras-ui] esbuild produced no output file');
  }
  const nextBuf = Buffer.from(outFile.contents);
  const prevBuf = fs.existsSync(outPath) ? fs.readFileSync(outPath) : null;
  const changed = !prevBuf || !prevBuf.equals(nextBuf);
  if (changed) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, nextBuf);
  }

  let cssChanged = false;
  if (syncCss) {
    const cssRes = syncExtrasCss({ vendorDir });
    cssChanged = cssRes.changed;
  }

  if (syncManifests) {
    const changedRendererFiles = [EXTRAS_UI_REL];
    if (syncCss && fs.existsSync(indexCssPath)) changedRendererFiles.push(INDEX_CSS_REL);
    const { integrityUpdated, manifestUpdated } = refreshRendererManifests({
      vendorDir,
      changedRendererFiles,
      upsertRendererFiles: [EXTRAS_UI_REL],
    });
    if (integrityUpdated > 0 || manifestUpdated > 0) {
      console.log(
        `[build-extras-ui] manifests refreshed (integrity=${integrityUpdated}, manifest=${manifestUpdated})`,
      );
    }
  }

  console.log(
    `[build-extras-ui] kitsune-extras-ui.js ${(nextBuf.length / 1024).toFixed(1)} KB` +
      `${changed ? '' : ' (up-to-date)'}${cssChanged ? ' + css updated' : ''}`,
  );
  return { skipped: false, built: true, changed, cssChanged, size: nextBuf.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(thisFile)) {
  const customVendorDir = process.env.KITSUNE_VENDOR_DIR
    ? path.resolve(process.env.KITSUNE_VENDOR_DIR)
    : defaultVendorDir;
  await buildExtrasUi({ vendorDir: customVendorDir });
}
