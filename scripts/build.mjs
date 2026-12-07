// Fast single-process parallel build runner:
// runs Vite renderer build, Electron main/preload bundle, dist-server staging
// (including server/worklog.ts -> worklog.cjs), and Worklog renderer UI bundle concurrently.
import { build as viteBuild } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { buildElectron } from './build-electron.mjs';
import { buildServer } from './build-server.mjs';
import {
  buildWorklogUi,
  INDEX_CSS_PATH,
  INDEX_CSS_REL,
  refreshWorklogManifests,
  WORKLOG_UI_REL,
} from './build-worklog-ui.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const t0 = performance.now();

const [, , serverRes, uiRes] = await Promise.all([
  viteBuild({ root, configFile: path.join(root, 'vite.config.ts') }),
  buildElectron(),
  buildServer({ syncManifests: false }),
  buildWorklogUi({ syncCss: true, syncManifests: false }),
]);

// Refresh vendor/renderer/integrity.json and vendor/manifest.json once after parallel builds
// to avoid concurrent manifest writes.
const upsertVendorFiles = [];
const upsertRendererFiles = [];
const changedRendererFiles = [];
if (serverRes?.worklogBuilt) {
  upsertVendorFiles.push('worklog.cjs');
}
if (uiRes?.built) {
  upsertRendererFiles.push(WORKLOG_UI_REL);
  changedRendererFiles.push(WORKLOG_UI_REL);
  if (fs.existsSync(INDEX_CSS_PATH)) {
    changedRendererFiles.push(INDEX_CSS_REL);
  }
}
if (upsertVendorFiles.length > 0 || upsertRendererFiles.length > 0) {
  const { integrityUpdated, manifestUpdated } = refreshWorklogManifests({
    changedRendererFiles,
    upsertRendererFiles,
    upsertVendorFiles,
  });
  if (integrityUpdated > 0 || manifestUpdated > 0) {
    console.log(`[build] synced manifests (integrity=${integrityUpdated}, manifest=${manifestUpdated})`);
  }
}

const elapsedMs = (performance.now() - t0).toFixed(0);
console.log(`[build] all targets ready in ${elapsedMs}ms`);
