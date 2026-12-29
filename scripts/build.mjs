// Fast single-process parallel build runner:
// runs Vite renderer build, Electron main/preload bundle, dist-server staging
// (including server/worklog.ts -> worklog.cjs), Worklog renderer UI bundle,
// and v1.2.2 Extras renderer UI bundle concurrently.
import { build as viteBuild } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { buildElectron } from './build-electron.mjs';
import { buildKitsuneAgent } from './build-kitsune-agent.mjs';
import { buildServer } from './build-server.mjs';
import {
  buildWorklogUi,
  INDEX_CSS_PATH,
  INDEX_CSS_REL,
  refreshWorklogManifests,
  syncWorklogCss,
  WORKLOG_UI_REL,
} from './build-worklog-ui.mjs';
import {
  buildExtrasUi,
  EXTRAS_UI_REL,
  syncExtrasCss,
} from './build-extras-ui.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const t0 = performance.now();

const [, , { kitsuneAgentRes, serverRes }, uiRes, extrasRes] = await Promise.all([
  viteBuild({ root, configFile: path.join(root, 'vite.config.ts') }),
  buildElectron(),
  (async () => {
    const kitsuneAgentRes = await buildKitsuneAgent();
    const serverRes = await buildServer({ syncManifests: false });
    return { kitsuneAgentRes, serverRes };
  })(),
  buildWorklogUi({ syncCss: false, syncManifests: false }),
  buildExtrasUi({ syncCss: false, syncManifests: false }),
]);

// Sync marker-bounded CSS blocks sequentially to avoid concurrent writes to index-Y0VoBNNF.css.
let cssSynced = false;
if (uiRes?.built) {
  syncWorklogCss();
  cssSynced = true;
}
if (extrasRes?.built) {
  syncExtrasCss();
  cssSynced = true;
}

// Refresh vendor/renderer/integrity.json and vendor/manifest.json once after parallel builds
// to avoid concurrent manifest writes.
const upsertVendorFiles = [];
const upsertRendererFiles = [];
const changedRendererFiles = [];
if (serverRes?.worklogBuilt) {
  upsertVendorFiles.push('worklog.cjs');
}
if (kitsuneAgentRes?.built) {
  upsertVendorFiles.push('kitsune-agent/cli.cjs');
}
if (uiRes?.built) {
  upsertRendererFiles.push(WORKLOG_UI_REL);
  changedRendererFiles.push(WORKLOG_UI_REL);
}
if (extrasRes?.built) {
  upsertRendererFiles.push(EXTRAS_UI_REL);
  changedRendererFiles.push(EXTRAS_UI_REL);
}
if (cssSynced && fs.existsSync(INDEX_CSS_PATH)) {
  changedRendererFiles.push(INDEX_CSS_REL);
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
