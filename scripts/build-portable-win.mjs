// Packages a standalone Windows x64 portable distribution into:
//   release/Kitsune-win-x64-portable/Kitsune.exe
//   release/Kitsune-v<version>-win-x64-portable.zip
//   release/Kitsune-v<version>-app-update.zip
//   release/update-manifest.json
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
import { isAllowedVendorRelPath } from './fetch-vendor.mjs';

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
const appUpdateZipName = `Kitsune-v${version}-app-update.zip`;
const appUpdateZipPath = path.join(releaseDir, appUpdateZipName);
const updateManifestName = 'update-manifest.json';
const updateManifestPath = path.join(releaseDir, updateManifestName);
const skipZip = process.env.KITSUNE_PORTABLE_SKIP_ZIP === '1';
const ignoreSizeBudget = process.env.KITSUNE_IGNORE_SIZE_BUDGET === '1';

// Keep only the Chromium UI locale packs that Kitsune actually uses (+ en-US fallback).
// Dropping the remaining ~50 unused language packs trims ~45 MB uncompressed (~11.4 MB zipped).
const KEEP_ELECTRON_LOCALES = new Set([
  'en-us.pak',
  'en-gb.pak',
  'zh-cn.pak',
  'zh-tw.pak',
  'ja.pak',
]);

// WebGPU D3D12 HLSL compiler (24.6 MB uncompressed / ~9.7 MB zipped): neither statically
// nor delay-imported by Electron; Kitsune uses DOM/Canvas2D/WebGL2, not WebGPU.
const SKIP_ELECTRON_RUNTIME_FILES = new Set([
  'resources/default_app.asar',
  'dxcompiler.dll',
  'dxil.dll',
]);

// Regression budgets so future releases never silently bloat by tens of MB.
const SIZE_BUDGET_BYTES = {
  appUncompressed: 75 * 1024 * 1024,
  appUpdateZip: 28 * 1024 * 1024,
  portableZip: 160 * 1024 * 1024,
};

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

function resolveElectronVersion() {
  const electronPkgPath = path.join(root, 'node_modules', 'electron', 'package.json');
  if (fs.existsSync(electronPkgPath)) {
    try {
      const electronPkg = JSON.parse(fs.readFileSync(electronPkgPath, 'utf8'));
      const ver = String(electronPkg.version || '').trim();
      if (ver) return ver;
    } catch {
      /* fall back to root package.json */
    }
  }
  const raw = String(pkg.devDependencies?.electron || pkg.dependencies?.electron || '').trim();
  const cleaned = raw.replace(/^[~^=v]+/, '').trim();
  if (!cleaned) {
    fail('cannot determine Electron version from node_modules/electron/package.json or package.json');
  }
  return cleaned;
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
    if (stat.isSymbolicLink()) fail(`refusing to package a symbolic link: ${from}`);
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
    [path.join(vendorDir, 'manifest.json'), 'Run "npm run fetch:vendor" first.'],
    [path.join(vendorDir, 'renderer', 'index.html'), 'Run "npm run fetch:vendor && npm run purify:vendor" first.'],
    [path.join(vendorDir, 'renderer', 'integrity.json'), 'Run "npm run purify:vendor" first.'],
    ...[
      'worklog-ui.js',
      'kitsune-extras-ui.js',
      'desktop-app-CxaLn7oG.js',
      'triage-pending-lCQ0IVcJ.js',
      'back-link-CjrrYOzb.js',
      'settings-modal-CejBoFnQ.js',
    ].map((name) => [path.join(vendorDir, 'renderer', 'assets', name), 'Run "npm run purify:vendor" first.']),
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

  // Ensure vendor/worklog.cjs and dist-server/worklog.cjs are present and in sync when Worklog backend exists.
  const vendorWorklog = path.join(vendorDir, 'worklog.cjs');
  const distWorklog = path.join(distServerDir, 'worklog.cjs');
  if (
    fs.existsSync(path.join(root, 'server', 'worklog.ts')) ||
    fs.existsSync(vendorWorklog) ||
    fs.existsSync(distWorklog)
  ) {
    if (!fs.existsSync(vendorWorklog)) {
      fail('missing vendor/worklog.cjs — run "npm run build:server" first.');
    }
    if (fs.existsSync(distWorklog)) {
      const a = sha256File(vendorWorklog);
      const b = sha256File(distWorklog);
      if (a !== b) {
        fail('vendor/worklog.cjs and dist-server/worklog.cjs differ — run "npm run build:server" first.');
      }
    }
  }

  // Ensure the built-in `kitsune` agent bundle is present and in sync with dist-server.
  const vendorKitsuneCli = path.join(vendorDir, 'kitsune-agent', 'cli.cjs');
  const distKitsuneCli = path.join(distServerDir, 'kitsune-agent', 'cli.cjs');
  if (!fs.existsSync(vendorKitsuneCli)) {
    fail('missing vendor/kitsune-agent/cli.cjs — run "npm run build:kitsune-agent" first.');
  }
  if (fs.existsSync(distKitsuneCli)) {
    const a = sha256File(vendorKitsuneCli);
    const b = sha256File(distKitsuneCli);
    if (a !== b) {
      fail('vendor/kitsune-agent/cli.cjs and dist-server/kitsune-agent/cli.cjs differ — run "npm run build:kitsune-agent" first.');
    }
  }

  // Verify purified renderer integrity manifest before packaging.
  const integrityPath = path.join(vendorDir, 'renderer', 'integrity.json');
  {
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

  const vendorManifest = JSON.parse(fs.readFileSync(path.join(vendorDir, 'manifest.json'), 'utf8'));
  const stale = vendorManifest.files.filter((entry) => {
    const target = path.join(vendorDir, entry.file);
    return !fs.existsSync(target) || sha256File(target) !== entry.sha256;
  });
  if (stale.length > 0) {
    fail(`vendor/manifest.json does not match: ${stale.map((entry) => entry.file).join(', ')}`);
  }

  // Verify vendor/package.json version matches root package.json.
  const vendorPkg = JSON.parse(fs.readFileSync(path.join(vendorDir, 'package.json'), 'utf8'));
  if (String(vendorPkg.version || '').trim() !== version) {
    fail(
      `vendor/package.json version (${vendorPkg.version ?? 'missing'}) does not match package.json (${version}) — run "npm run purify:vendor" first.`,
    );
  }

  // Verify vendor/server-shim.cjs sets safe portable env defaults.
  const vendorShimSrc = fs.readFileSync(path.join(vendorDir, 'server-shim.cjs'), 'utf8');
  if (
    !vendorShimSrc.includes('JAY_NO_AGENT_EGRESS') ||
    !vendorShimSrc.includes('AGY_CLI_FORCE_FILE_TOKEN_STORAGE')
  ) {
    fail(
      'vendor/server-shim.cjs is missing portable default env guards (JAY_NO_AGENT_EGRESS / AGY_CLI_FORCE_FILE_TOKEN_STORAGE) — run "npm run purify:vendor && npm run build:server" first.',
    );
  }

  // Verify purified Windows OAuth external URL opener invariants before packaging.
  const vendorServerSrc = fs.readFileSync(path.join(vendorDir, 'server-main.cjs'), 'utf8');
  if (
    vendorServerSrc.includes('["cmd",["/c","start","",a10]]') ||
    !vendorServerSrc.includes('Start-Process -FilePath $u')
  ) {
    fail('vendor/server-main.cjs is missing safe Windows URL opener patches — run "npm run purify:vendor && npm run build:server" first.');
  }

  // Verify backend proxy isolation, Antigravity multi-account, effort, account-store cache, and version patches.
  if (!vendorServerSrc.includes(`re();var H3="${version}";`)) {
    fail(
      `vendor/server-main.cjs baked version H3 does not match package.json (${version}) — run "npm run purify:vendor && npm run build:server" first.`,
    );
  }
  const requiredServerPatches = [
    [
      'portable agent-config proxy guard (vWa)',
      'function vWa(a10){if(ht("NO_AGENT_EGRESS")==="1"||(process["env"]["JAY_LITE_PORTABLE"]==="1"&&ht("NO_AGENT_EGRESS")!=="0"))return wQe;',
    ],
    [
      'PAC stale-while-revalidate cache (SCn)',
      'function SCn(a10,b10){if(ht("NO_PAC")==="1")return;let c10=a10+"|"+b10["protocol"]+"//"+b10["hostname"],d10=kCn["get"](c10);if(d10){if(Date["now"]()-d10["at"]>=NZa)jZa(a10,b10);return d10["proxy"]}jZa(a10,b10)}',
    ],
    [
      'PAC fallthrough guard (rb)',
      'if(y4["pac"]){let D2=SCn(y4["pac"],b10);if(D2!==void 0)return{"proxy":D2,"source":"pac"};return !tds(y4)?{"proxy":null,"source":"none","unusable":{"kind":"pac","value":y4["pac"]}}:{"proxy":null,"source":"none"}}',
    ],
    [
      'Windows/portable file token storage (woe)',
      'function woe(){return Dzn||process["platform"]==="win32"||process["env"]["JAY_LITE_PORTABLE"]==="1"?{...une}:{}}',
    ],
    [
      'Antigravity -xhigh suffix guard (vYa)',
      'function vYa(a10){return a10?/^gemini-/["test"](a10)&&!/-(low|medium|high|xhigh)$/["test"](a10):true}',
    ],
    [
      'Antigravity effort validation (JJs)',
      'if(a10==="antigravity"){if(!m2e["includes"](c10))return null;if(b10&&Nx()?.["length"]){let _ve=vOt(b10);return _ve["includes"](c10)?c10:null}return c10}',
    ],
    [
      'empty-catalog resilience (FAe.applySelection)',
      'Antigravity model catalog unavailable (network/proxy error while loading available models): ',
    ],
    [
      'short versionOf failure retry cooldown (FAe.versionOf)',
      '["versionOf"](a10){let b10=this["versions"]["get"](a10);if(b10&&(b10["usable"]||Date["now"]()-b10["at"]<15e3))return b10["asked"];',
    ],
    [
      'home-account model filtering (KVs)',
      'function KVs(a10,b10){if(!a10||!b10)return false;let c10=null;try{let f10=js(Zr(),a10);if(f10?.["agent"]==="antigravity")c10=f10["kind"]??null}catch{return false}if(c10!=="rental"&&c10!=="home")return false;',
    ],
    [
      'account lifecycle warm release (setAccount)',
      'this["antigravityDriver"]?.["releaseIdleWarm"]?.("account switch")',
    ],
    [
      'account lifecycle active check (addAccount)',
      'if(Qre(j10,b10)||!j10["current_agent_account"]?.[b10])j10=oH(j10,g4);',
    ],
    [
      'account lifecycle warm release (removeAccountById)',
      'this["antigravityDriver"]?.["releaseIdleWarm"]?.("account removed")',
    ],
    [
      'account lifecycle warm release (liteClearAllAccounts)',
      'host["antigravityDriver"]?.["releaseIdleWarm"]?.("accounts cleared")',
    ],
    [
      'stat-memoized account store cache (liteReadAccountsStore)',
      'if (_liteAcctCache && _liteAcctCache.file === file && _liteAcctCache.mtimeMs === st.mtimeMs && _liteAcctCache.size === st.size)',
    ],
    [
      'Mistral Vibe warm process pool & handshakeFacts (makeMistralVibeDriver)',
      'warmMax:liteVibeWarmMax,reapChildGroups:true,cancelSettleMs:5e3',
    ],
    [
      'Mistral Vibe MCP injection (BKc, includes built-in kitsune)',
      'BKc=new Set(["kitsune","grok","opencode","kimi","zcode","antigravity","codebuddy","vibe"])',
    ],
    [
      'Mistral Vibe askUsers wrapper (hqi)',
      'b10["askUsers"]["wrap"](a10["vibe"])',
    ],
    [
      'Mistral Vibe warm release & host.vibeDriver (releaseIdleWarm, includes built-in kitsune)',
      'a10==="vibe"?await this["vibeDriver"]?.["releaseIdleWarm"]("agent update"):a10==="kitsune"&&await this["kitsuneDriver"]?.["releaseIdleWarm"]("agent update")',
    ],
    [
      'Mistral Vibe config.toml inline models/auto-heal/CRLF/BOM guard (liteVibeEnsureModelInConfig)',
      'const _builtinNative = new Set(["devstral-2", "devstral-small", "devstral-medium", "mistral-vibe-cli-latest", "mistral-vibe-cli-with-tools", "mistral-large-latest", "mistral-medium-latest", "mistral-large-4-0", "mistral-medium-3.5"]);',
    ],
    [
      'Mistral Vibe openSelection & non-thinking resilience (liteVibeApplySelection)',
      'const _dispatchMode = globalThis.__kitsuneAgentDispatch?.getVibeMode?.(input?.kernelSessionId) || null;',
    ],
    [
      'Mistral Vibe usage totals & turn state capture (liteVibeUsageUpdate)',
      'state._vibeLastTotals = _cur; if (total !== null) state._vibeSessionTokenTotal = total;',
    ],
    [
      'Mistral Vibe per-turn delta turnUsage & modelMs (makeMistralVibeDriver)',
      'turnUsage(state,promptUsage){const _base=z8(state,promptUsage);const _last=state?._vibeLastTotals||null;',
    ],
    [
      'Mistral Vibe proxy-aware models fetch (liteVibeFetchMistralApiModels)',
      'const _fetch = typeof we === "function" ? we : (typeof fetch === "function" ? fetch : null);',
    ],
    [
      'agent-dispatch permission context bridge (__kitsunePermissionContext)',
      'globalThis["__kitsunePermissionContext"]=(_ag,_sid)=>({"approvalMode":typeof OS=="function"?OS(_ag):null',
    ],
    [
      'agent-dispatch driver permission hooks (vai/WWt/bai/Scr/KHt/qAe/nbe)',
      'globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("claude",f10)',
    ],
    [
      'agent-dispatch active/mid-session policy prompt hook (Hub.runNow)',
      '_dp=globalThis["__kitsuneAgentDispatch"]?.["getPolicyPrompt"]?.(q5,z6,!F10||S5["freshNative"]),_dps=typeof _dp=="string"',
    ],
    [
      'agent-dispatch Layer-2 MCP signature in Bdr & FAe.handshakeFacts & pi/dsh env',
      '_dsig=globalThis["__kitsuneAgentDispatch"]?.["getMcpSignature"]?.(g4,j10)??"0"',
    ],
    [
      'agent-dispatch Antigravity warm-process isolation (FAe.handshakeFacts)',
      '["handshakeFacts"](a10){let _sk=a10?.["kernelSessionId"]?"antigravity:"+a10["kernelSessionId"]:null,_ds=globalThis["__kitsuneAgentDispatch"]?.["getMcpSignature"]?.("antigravity",_sk)??"0";return{"dispatchSig":_ds}}',
    ],
    [
      'agent-dispatch Pi/DSH dispatch signature env (i6t)',
      '"KITSUNE_DISPATCH_SIG":globalThis["__kitsuneAgentDispatch"]?.["getMcpSignature"]?.("pi",d10??null)??"0"',
    ],
    [
      'agent-dispatch dynamic MCP tools & SSE keepalive (vYc/kYc)',
      'globalThis["__kitsuneAgentDispatch"]?.["handlesTool"]?.(af)',
    ],
    [
      'agent-dispatch host.deleteSession cleanup hook',
      'globalThis["__kitsuneAgentDispatch"]?.["onSessionDeleted"]?.(b10)',
    ],
    [
      'agent-dispatch Host.infoToRow parent backgroundJobs projection',
      'globalThis["__kitsuneAgentDispatch"]?.["getBackgroundJobsForParent"]?.(b10["sessionKey"])',
    ],
    [
      'agent-dispatch Host.stopSession parent cascade stop hook',
      'globalThis["__kitsuneAgentDispatch"]?.["onParentStopped"]?.(a10)',
    ],
    [
      'telemetry unconditional TTFT capture (Runner bB)',
      'if(this["firstByteAt"]===null&&this["snapshot"]["startedAt"]&&((a10["type"]==="text"&&a10["delta"])||(a10["type"]==="reasoning"&&a10["delta"])||a10["type"]==="tool"))',
    ],
    [
      'telemetry persisted ttfbMs & turnTotals modelMs (uve/LMi/listTrafficCalls)',
      'p10=b10["usage"]?.["modelMs"],q5=typeof p10=="number"&&Number["isFinite"](p10)&&p10>=0,_tf=typeof b10["ttfbMs"]=="number"',
    ],
    [
      'telemetry main-process listTrafficCalls TTFT fallback enrichment',
      'let _tid=_r?.["turnId"]||(typeof _r?.["id"]=="string"&&_r["id"]["includes"](":turn-")',
    ],
    [
      'telemetry Antigravity single-step lastStep & turnTotals & swarm thoughtTokens (bbt/Sne/FAe)',
      'this["lastStep"]={"input":_in,"output":_out,"cached":_ca}',
    ],
    [
      'telemetry AC() skip long-context 2x escalation on turnTotal rows',
      'let k5=yRc(j10["price"],b10["turnTotal"]?0:g4,b10["ts"]),',
    ],
    [
      'Antigravity quota reset keys & parser (h9s/Oec)',
      'h9s=["reset_time","resetTime","reset_at","resetAt","resets_at","resetsAt"],Mec=["reset_in_seconds","resetInSeconds"]',
    ],
    [
      'Antigravity quota reset parser (Oec)',
      'function Oec(a10){if(!a10||typeof a10!="object")return null;let _toIso=_ms=>{',
    ],
    [
      'Antigravity quota reset cross-derivation (Uec)',
      'D2=z8e(b10,Mec),_rs=D2!=null&&Number["isFinite"](D2)&&D2>0?D2:null,_ra=Oec(b10);',
    ],
    [
      'Mistral Vibe quota resetAt & resetAfterSeconds normalization (liteFetchVibeUsage)',
      'const resetAfterSeconds = resetAt !== null ? Math.max(0, Math.round((validResetMs - Date.now()) / 1e3)) : null;',
    ],
    [
      'CLI uninstall adopted & legacy portable .cmd shim resolution (LB)',
      'let _m=_lines[1]["match"](/^(?:call\\s+)?"%~dp0[\\\\\\/]?(\\.\\.[\\\\\\/](?:npm[\\\\\\/][^"\\r\\n]+|agents[\\\\\\/][a-zA-Z0-9._-]+[\\\\\\/][^"\\r\\n]+))"(?:\\s+%\\*)?$/i);',
    ],
    [
      'CLI uninstall shim header & self-ref guard (KB/esl)',
      'const _hdr="REM "+(typeof Ips==="string"?Ips:"jay-adopted-shim:")+" "+_target+"\\r\\n";',
    ],
    [
      'CLI uninstall portable agent ownership & npm prefix guards (YEn/y3/Tsl/rwe)',
      'if(_qa&&_eq(_dir,_qa))return _xm||null;',
    ],
    [
      'CLI uninstall case-insensitive shim cleanup & win32 r_n teardown (Ffs/r_n)',
      'locked leftover moved aside to "+_aside+',
    ],
    [
      'CLI uninstall vibeDriver warm accounting & TVi safe teardown',
      'a10==="vibe"&&typeof liteVibeInstallBusy=="boolean"&&liteVibeInstallBusy',
    ],
    [
      'CLI uninstall WS forwarding needs/reason (case "uninstallCli")',
      'case"uninstallCli":this["host"]["uninstallCli"](c10["id"],(A10,B2,D2,E5)=>b10["client"]["send"]({"type":"cliStatus","id":c10["id"],"phase":A10,"message":B2,"needs":D2,"reason":E5}));break;',
    ],
    [
      'bundled skills opt-in guard (_1n)',
      'function _1n(){return me()["bundledSkills"]===true}',
    ],
    [
      'kswarm host slash command registration (Eli)',
      'globalThis["__kitsuneAgentDispatch"]?.["getHostCommands"]?.(a10)',
    ],
    [
      'kswarm submitPrompt slash expansion & Turn-1 activation',
      'globalThis["__kitsuneAgentDispatch"]?.["expandSwarmPrompt"]?.(_ka,D2,b10["prompt"])',
    ],
    [
      'kswarm readAgySwarmBoard non-AGY unlock hook',
      'globalThis["__kitsuneAgentDispatch"]?.["readKswarmBoard"]?.(b10,c10,Math["max"](0,Number(d10)||0))',
    ],
    [
      'kswarm Host.projectShownSnapshot & pushKswarmSnapshot hook',
      'globalThis["__kitsuneAgentDispatch"]?.["getKswarmSubAgents"]?.(a10,b10)',
    ],
    [
      'kswarm Host.composeHistory decorateHistoryTurns hook',
      'globalThis["__kitsuneAgentDispatch"]?.["decorateHistoryTurns"]?.(b10,_kt)',
    ],
    [
      'kswarm Hub.dispatchTurn driver turn-hold wrapper',
      '/*kitsune-kswarm-driver-wrap-v1*/',
    ],
    [
      'kswarm Host.enqueuePrompt auto-steer unlock hook',
      '/*kitsune-kswarm-enqueue-steer-v1*/',
    ],
    [
      'kswarm QTi native wakeup history folding hook',
      '/*kitsune-kswarm-qti-fold-v1*/',
    ],
    [
      'kswarm Host.composeFrom leading agent-dispatch strip hook',
      '/*kitsune-kswarm-compose-strip-dispatch-v1*/',
    ],
    [
      'kswarm Host.projectShownSnapshot textAt/backAt preserve v2',
      '/*kitsune-kswarm-project-snap-v2*/',
    ],
    [
      'built-in kitsune default agent driver (makeKitsuneDriver)',
      'function makeKitsuneDriver(command,log){',
    ],
    [
      'built-in kitsune MCP injection (R2i skills/compact)',
      '"kitsune":new n7("kitsune",',
    ],
    [
      'built-in kitsune /compact slash command (idc)',
      'idc={"kitsune":[{"name":"compact","description":"Compact the conversation context"}],"claude":[',
    ],
    [
      'built-in kitsune auto-compaction setting (xae)',
      'xae={"kitsune":"kitsuneAutoCompactPercent",',
    ],
  ];
  for (const [label, needle] of requiredServerPatches) {
    if (!vendorServerSrc.includes(needle)) {
      fail(
        `vendor/server-main.cjs is missing ${label} patch — run "npm run purify:vendor && npm run build:server" first.`,
      );
    }
  }

  const rendererAssetsDir = path.join(vendorDir, 'renderer', 'assets');
  const desktopAppBundle = path.join(rendererAssetsDir, 'desktop-app-CxaLn7oG.js');
  {
    const desktopAppSrc = fs.readFileSync(desktopAppBundle, 'utf8');
    if (
      desktopAppSrc.includes('uz(r,n.mode==="remote",') ||
      !desktopAppSrc.includes('uz(r,!0,u.useMemo(()=>pz(')
    ) {
      fail('vendor/renderer desktop-app bundle is missing local desktop shellRegister patch — run "npm run purify:vendor" first.');
    }
  }

  const triagePendingBundle = path.join(rendererAssetsDir, 'triage-pending-lCQ0IVcJ.js');
  {
    const triagePendingSrc = fs.readFileSync(triagePendingBundle, 'utf8');
    if (
      !triagePendingSrc.includes('case"accounts":{const i=r.agent;') ||
      !triagePendingSrc.includes('e.post({type:"getCatalog",agent:i,refresh:!0})') ||
      !triagePendingSrc.includes(
        'function xHs(e,t){const r=t&&(e.models??[]).some(a=>a.id===t)?t:e.defaultModel??null,i=!!r&&!!e.effortByModel&&Object.prototype.hasOwnProperty.call(e.effortByModel,r),',
      )
    ) {
      fail(
        'vendor/renderer triage-pending bundle is missing account-switch catalog refresh or xHs effort clearing patch — run "npm run purify:vendor" first.',
      );
    }
  }

  const backLinkBundle = path.join(rendererAssetsDir, 'back-link-CjrrYOzb.js');
  {
    const backLinkSrc = fs.readFileSync(backLinkBundle, 'utf8');
    if (
      !backLinkSrc.includes(
        'function n4(e,n){if(!n||!e)return null;const s=e.models??[],r=n.model!=null&&(s.length===0||s.some(c=>c.id===n.model))?n.model:e.defaultModel??null,u=!!r&&!!e.effortByModel&&Object.prototype.hasOwnProperty.call(e.effortByModel,r),',
      ) ||
      !backLinkSrc.includes(
        'return{agent:f,agentRef:x,catalog:J,model:b,effort:_g,selectAgent:U,selectModel:B,selectEffort:_,refreshModels:G,adoptSeededSelection:P}}',
      ) ||
      !backLinkSrc.includes(
        'm=oe(k=>h===void 0&&f?k.sessions.find(y=>y.sessionKey===f)?.ownAccount:void 0),x=h??m;',
      ) ||
      !backLinkSrc.includes(
        'const g=(!a&&v?.leg==="direct"&&!v.provider?null:v?.word)??l(p?"hub.localRouteTagSpace":"hub.localRouteTag");',
      )
    ) {
      fail(
        'vendor/renderer back-link bundle is missing effort clearing (n4/cle) or xme settled-turn badge patch — run "npm run purify:vendor" first.',
      );
    }
  }

  const settingsModalBundle = path.join(rendererAssetsDir, 'settings-modal-CejBoFnQ.js');
  {
    const settingsModalSrc = fs.readFileSync(settingsModalBundle, 'utf8');
    if (!settingsModalSrc.includes(`title:"Kitsune v${version}"`)) {
      fail(
        `vendor/renderer settings-modal bundle version title does not match Kitsune v${version} — run "npm run purify:vendor" first.`,
      );
    }
  }
}

function verifyStageClean(dir) {
  const forbiddenDirs = new Set([
    '.kitsune-data',
    '.jay-data',
    '.gemini',
    '.vscode',
    '.claude',
    '.codex',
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
    'acc.json',
    'accounts.json',
    'auth.json',
    'token.json',
    'tokens.json',
    'shell.json',
    'updater.json',
    'model-share.json',
    'agent-dispatch-workers.json',
    'setting.json',
    'portable.key',
  ]);
  const forbiddenExts = new Set([
    '.key',
    '.token',
    '.log',
    '.pem',
    '.p12',
    '.pfx',
    '.crt',
    '.sqlite',
    '.sqlite3',
    '.db',
    '.bak',
    '.map',
    '.asar',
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
      const ext = path.extname(lower);
      if (
        forbiddenNames.has(lower) ||
        forbiddenExts.has(ext) ||
        lower.startsWith('.env.') ||
        lower.startsWith('smoke-window') ||
        lower.includes('credentials') ||
        lower.includes('secret') ||
        lower.includes('cookie') ||
        /(?:^|[._-])acc\.json$/i.test(lower)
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

function verifyStageContentHygiene(stagedAppDir) {
  const issues = [];

  // 1. Validate vendor/manifest.json has no install/asar keys and no absolute paths
  const manifestPath = path.join(stagedAppDir, 'vendor', 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    const raw = fs.readFileSync(manifestPath, 'utf8');
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      fail(`staged vendor/manifest.json is invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (Object.prototype.hasOwnProperty.call(parsed, 'install')) {
      issues.push('vendor/manifest.json contains forbidden "install" key');
    }
    if (Object.prototype.hasOwnProperty.call(parsed, 'asar')) {
      issues.push('vendor/manifest.json contains forbidden "asar" key');
    }
    if (/[A-Za-z]:(?:\\\\|\\|\/)|(?:^|[^A-Za-z0-9._-])\/(?:Users|home)\//.test(raw)) {
      issues.push('vendor/manifest.json contains an absolute filesystem path');
    }
  }

  // 2. Scan all staged text/JSON/JS files inside resources/app/ with generic structural patterns
  const textExts = new Set([
    '.json',
    '.js',
    '.cjs',
    '.mjs',
    '.html',
    '.css',
    '.txt',
    '.md',
    '.svg',
    '.xml',
    '.yml',
    '.yaml',
    '.toml',
    '.ini',
    '.ps1',
    '.cmd',
    '.bat',
    '.sh',
  ]);
  const contentChecks = [
    [
      'Windows user home path',
      /[A-Za-z]:(?:\\\\|\\|\/)Users(?:\\\\|\\|\/)(?!(?:runneradmin|example|user|alice|dev|test|yourname|username|name|me|you|<[^>]+>)(?:\\\\|\\|\/|["'`\s]|$))[A-Za-z0-9._-]+/i,
    ],
    [
      'macOS user home path',
      /(?:^|[^A-Za-z0-9._-])\/Users\/(?!(?:example|user|alice|dev|test|yourname|username|name|me|you|Shared|<[^>]+>)(?:\/|["'`\s]|$))[A-Za-z0-9._-]+/,
    ],
    [
      'Linux user home path',
      /(?:^|[^A-Za-z0-9._-])\/home\/(?!(?:example|user|alice|dev|test|yourname|username|name|me|you|pwuser|web_user|linuxbrew|jay|jay-guest|<[^>]+>)(?:\/|["'`\s]|$))[A-Za-z0-9._-]+/,
    ],
    ['Discord invite link', /discord\.gg\/[A-Za-z0-9_-]{4,}/i],
    [
      'Chrome Web Store listing URL',
      /chromewebstore\.google\.com\/detail\/(?!playwright-extension\/)/i,
    ],
    ['CloudFront distribution host', /\.cloudfront\.net\b/i],
    ['internal relay hostname', /jaychannel\.internal\b/i],
    ['private findings doc reference', /_re\/findings\b/i],
    ['legacy portable bundle label', /\bLocal-Workbench-v\d+\b|\bMistralVibe[-_]OneClick\b/i],
    [
      'secret key or token pattern',
      /\b(?:sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|ya29\.[0-9A-Za-z_-]{20,})\b|-----BEGIN\s+[A-Z ]*PRIVATE\s+KEY-----/,
    ],
  ];

  const walk = (curr) => {
    for (const entry of fs.readdirSync(curr, { withFileTypes: true })) {
      const full = path.join(curr, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name.toLowerCase() === 'licenses.chromium.html') continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!textExts.has(ext)) continue;

      const text = fs.readFileSync(full, 'utf8');
      const rel = path.relative(stagedAppDir, full).replace(/\\/g, '/');
      for (const [label, re] of contentChecks) {
        const m = re.exec(text);
        if (m) {
          issues.push(`${rel}: matched ${label} (${JSON.stringify(m[0].slice(0, 64))})`);
          if (issues.length >= 20) return;
        }
      }
    }
  };
  walk(stagedAppDir);

  if (issues.length > 0) {
    fail(
      `content hygiene violations found in staged resources/app/:\n  ${issues.join('\n  ')}\nRun "npm run purify:vendor && npm run build:server" to scrub vendor assets before packaging.`,
    );
  }
}

function compressPortableZip(sourceDir, destinationZip) {
  if (process.platform !== 'win32') {
    // Cross-building needs node_modules/electron/dist to hold the win32-x64 runtime, plus wine for rcedit.
    const zipRes = spawnSync('zip', ['-q', '-r', '-9', destinationZip, path.basename(sourceDir)], {
      cwd: path.dirname(sourceDir),
      stdio: 'inherit',
    });
    if (zipRes.status !== 0) {
      fail(`ZIP compression failed: ${zipRes.error?.message ?? `exit code ${zipRes.status}`}`);
    }
    return;
  }
  // CreateFromDirectory writes `\\` separators on .NET Framework, so name every entry explicitly
  const psQuote = (value) => `'${value.replace(/'/g, "''")}'`;
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.IO.Compression',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    `$base = ${psQuote(path.dirname(sourceDir) + path.sep)}`,
    `$dest = ${psQuote(destinationZip)}`,
    'if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Force }',
    "$zip = [System.IO.Compression.ZipFile]::Open($dest, 'Create')",
    'try { ' +
      `foreach ($f in Get-ChildItem -LiteralPath ${psQuote(sourceDir)} -Recurse -File -Force) { ` +
      "$name = $f.FullName.Substring($base.Length).Replace('\\', '/'); " +
      '[void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $name, [System.IO.Compression.CompressionLevel]::Optimal) ' +
      '} } finally { $zip.Dispose() }',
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
  fs.rmSync(appUpdateZipPath, { force: true });
  fs.rmSync(updateManifestPath, { force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  // 1. Copy Electron Windows runtime (excluding resources/default_app.asar, unused Chromium locales,
  //    and optional WebGPU dxcompiler.dll), rename electron.exe -> Kitsune.exe,
  //    and embed the Kitsune icon + clean PE version metadata.
  let skippedLocaleFiles = 0;
  let skippedLocaleBytes = 0;
  let skippedOptionalFiles = 0;
  let skippedOptionalBytes = 0;
  const runtimeStats = copyTree(electronDistDir, stageDir, (rel, fullPath) => {
    const lower = rel.toLowerCase();
    if (SKIP_ELECTRON_RUNTIME_FILES.has(lower)) {
      try {
        const st = fs.lstatSync(fullPath);
        if (st.isFile()) {
          skippedOptionalFiles += 1;
          skippedOptionalBytes += st.size;
        }
      } catch {
        /* ignore stat errors */
      }
      return false;
    }
    if (lower.startsWith('locales/') && lower.endsWith('.pak')) {
      const base = path.posix.basename(lower);
      if (!KEEP_ELECTRON_LOCALES.has(base)) {
        try {
          const st = fs.lstatSync(fullPath);
          if (st.isFile()) {
            skippedLocaleFiles += 1;
            skippedLocaleBytes += st.size;
          }
        } catch {
          /* ignore stat errors */
        }
        return false;
      }
    }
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
  console.log(
    `[build-portable] staged Electron runtime (${runtimeStats.files} files, ${fmtBytes(runtimeStats.bytes)}; ` +
      `trimmed ${skippedLocaleFiles} unused locales / ${fmtBytes(skippedLocaleBytes)} and ` +
      `${skippedOptionalFiles} optional runtime files / ${fmtBytes(skippedOptionalBytes)})`,
  );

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
  const vendorStats = copyTree(vendorDir, path.join(appDir, 'vendor'), (rel, fullPath) => {
    const lower = rel.toLowerCase();
    if (lower.endsWith('.map') || lower.endsWith('.log')) return false;
    if (rel === 'manifest.json' || fs.lstatSync(fullPath).isDirectory()) return true;
    if (!isAllowedVendorRelPath(rel)) fail(`unexpected file in vendor/: ${rel}`);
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

  // 3. Hygiene verification & size breakdown before archiving.
  const stageTotals = verifyStageClean(stageDir);
  verifyStageContentHygiene(appDir);
  const appUncompressedBytes =
    assetsStats.bytes + distStats.bytes + electronAppStats.bytes + vendorStats.bytes;
  console.log(
    `[build-portable] verified clean stage: ${stageTotals.totalFiles} files, ${fmtBytes(stageTotals.totalBytes)} uncompressed ` +
      `(Electron runtime: ${fmtBytes(runtimeStats.bytes)}, resources/app: ${fmtBytes(appUncompressedBytes)})`,
  );
  if (!ignoreSizeBudget && appUncompressedBytes > SIZE_BUDGET_BYTES.appUncompressed) {
    fail(
      `resources/app uncompressed size ${fmtBytes(appUncompressedBytes)} exceeds budget ${fmtBytes(SIZE_BUDGET_BYTES.appUncompressed)} ` +
        `(set KITSUNE_IGNORE_SIZE_BUDGET=1 to bypass intentionally).`,
    );
  }

  // 4. Compress release/Kitsune-v<version>-win-x64-portable.zip,
  //    release/Kitsune-v<version>-app-update.zip (resources/app only, zip root `app/...`),
  //    and write release/update-manifest.json.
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

  console.log(`[build-portable] compressing ${appUpdateZipName} ...`);
  compressPortableZip(appDir, appUpdateZipPath);

  const appZipStat = fs.statSync(appUpdateZipPath);
  const appZipHash = sha256File(appUpdateZipPath);

  if (!ignoreSizeBudget) {
    if (appZipStat.size > SIZE_BUDGET_BYTES.appUpdateZip) {
      fail(
        `${appUpdateZipName} (${fmtBytes(appZipStat.size)}) exceeds size budget ${fmtBytes(SIZE_BUDGET_BYTES.appUpdateZip)} ` +
          `(set KITSUNE_IGNORE_SIZE_BUDGET=1 to bypass intentionally).`,
      );
    }
    if (zipStat.size > SIZE_BUDGET_BYTES.portableZip) {
      fail(
        `${zipName} (${fmtBytes(zipStat.size)}) exceeds size budget ${fmtBytes(SIZE_BUDGET_BYTES.portableZip)} ` +
          `(set KITSUNE_IGNORE_SIZE_BUDGET=1 to bypass intentionally).`,
      );
    }
  }

  const electronVersion = resolveElectronVersion();
  const updateManifest = {
    schemaVersion: 1,
    version,
    electronVersion,
    publishedAt: new Date().toISOString(),
    portableZip: {
      name: zipName,
      size: zipStat.size,
      sha256: zipHash,
    },
    appUpdate: {
      name: appUpdateZipName,
      size: appZipStat.size,
      sha256: appZipHash,
    },
  };
  fs.writeFileSync(updateManifestPath, JSON.stringify(updateManifest, null, 2) + '\n', 'utf8');

  const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`[build-portable] ready: ${zipPath}`);
  console.log(`[build-portable] size: ${fmtBytes(zipStat.size)} (${zipStat.size} bytes)`);
  console.log(`[build-portable] sha256: ${zipHash}`);
  console.log(`[build-portable] app-update: ${appUpdateZipPath}`);
  console.log(`[build-portable] app-update size: ${fmtBytes(appZipStat.size)} (${appZipStat.size} bytes)`);
  console.log(`[build-portable] app-update sha256: ${appZipHash}`);
  console.log(`[build-portable] manifest: ${updateManifestPath} (electron ${electronVersion})`);
  console.log(`[build-portable] completed in ${elapsedSec}s`);
}

main().catch((err) => {
  fail(err && err.stack ? err.stack : String(err));
});
