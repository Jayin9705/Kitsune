// Purifies the local backend bundle and vendor package metadata for local-only
// open-source operation:
//   - vendor/package.json  (clean author/product metadata, no upstream repo URLs)
//   - vendor/server-main.cjs (keeps portable isolation L1-L72, rewrites network
//     sentinel guard to RFC 2606 .invalid, short-circuits cloud/billing/Plus/redeem
//     WS handlers, strips email-scheme linkifiers, and scrubs upstream service hosts)
//
// Idempotent: safe to run repeatedly. After running, invoke `npm run build:server`
// to stage vendor/server-main.cjs -> dist-server/server-main.cjs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { patchBotsServerMain } from './patch-bots.mjs';
import { patchUsageStatsServer } from './patch-usage-stats.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rootPkgPath = path.join(root, 'package.json');
const rootPkgVersion = String(JSON.parse(fs.readFileSync(rootPkgPath, 'utf8')).version || '').trim();
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(rootPkgVersion)) {
  throw new Error(`Invalid version in ${rootPkgPath}: ${JSON.stringify(rootPkgVersion)}`);
}
const vendorDir = process.env.KITSUNE_VENDOR_DIR
  ? path.resolve(process.env.KITSUNE_VENDOR_DIR)
  : path.join(root, 'vendor');
const vendorPkgPath = path.join(vendorDir, 'package.json');
const serverMainPath = path.join(vendorDir, 'server-main.cjs');
const serverShimPath = path.join(vendorDir, 'server-shim.cjs');
const manifestPath = path.join(vendorDir, 'manifest.json');

const log = (...args) => console.log('[purify-server]', ...args);

function replaceAnchor(src, label, pattern, replacement, alreadyPatchedCheck) {
  if (alreadyPatchedCheck && alreadyPatchedCheck(src)) {
    return { src, changed: false, status: 'already-patched' };
  }
  if (typeof pattern === 'string') {
    const idx = src.indexOf(pattern);
    if (idx === -1) throw new Error(`Anchor not found for ${label}`);
    const next = src.slice(0, idx) + replacement + src.slice(idx + pattern.length);
    return { src: next, changed: true, status: 'patched' };
  }
  const m = src.match(pattern);
  if (!m) throw new Error(`Regex anchor not found for ${label}`);
  const next = src.replace(pattern, replacement);
  return { src: next, changed: next !== src, status: 'patched' };
}

function replaceAnyAnchor(src, label, patterns, replacement, alreadyPatchedCheck) {
  if (alreadyPatchedCheck && alreadyPatchedCheck(src)) {
    return { src, changed: false, status: 'already-patched' };
  }
  for (const pattern of patterns) {
    if (typeof pattern === 'string') {
      const idx = src.indexOf(pattern);
      if (idx !== -1) {
        const next = src.slice(0, idx) + replacement + src.slice(idx + pattern.length);
        return { src: next, changed: true, status: 'patched' };
      }
    } else if (pattern.test(src)) {
      const next = src.replace(pattern, replacement);
      return { src: next, changed: next !== src, status: 'patched' };
    }
  }
  throw new Error(`Anchor not found for ${label}`);
}

function purifyVendorPackage() {
  if (!fs.existsSync(vendorPkgPath)) {
    throw new Error(`Missing ${vendorPkgPath}`);
  }
  const before = fs.readFileSync(vendorPkgPath, 'utf8');
  const pkg = JSON.parse(before);
  pkg.version = rootPkgVersion;
  pkg.author = 'jay';
  pkg.description = 'Kitsune';
  pkg.productName = 'Kitsune';
  delete pkg.repository;
  delete pkg.homepage;
  delete pkg.bugs;
  const after = JSON.stringify(pkg, null, 2) + '\n';
  const changed = after !== before;
  if (changed) fs.writeFileSync(vendorPkgPath, after, 'utf8');
  log(`vendor/package.json: ${changed ? 'updated' : 'already clean'}`);
  return { changed };
}

export function purifyServerMainContent(original, targetVersion = rootPkgVersion) {
  let src = original;
  const report = {};

  // Verify L1-L72 portable isolation header is present and untouched
  const portableMarkers = ['function liteCliRoot()', 'function liteAccountsRoot()', 'JAY_LITE_PORTABLE'];
  for (const marker of portableMarkers) {
    if (!src.includes(marker)) {
      throw new Error(`Expected portable isolation marker missing: ${marker}`);
    }
  }

  // 1) Rewrite litePlatformAddress (keep signature for L4180 caller) to block RFC 2606 .invalid hosts
  const cleanGuardFn = [
    "function litePlatformAddress(value, requestPath = '') {",
    "  if (typeof value !== 'string' || !value) return false;",
    '  try {',
    "    const url = new URL(/^[a-z][a-z0-9+.-]*:\\/\\//i.test(value) ? value : 'https://' + value);",
    "    const host = url.hostname.toLowerCase().replace(/\\.+$/, '');",
    "    return host === 'invalid' || host.endsWith('.invalid');",
    '  } catch {',
    '    return false;',
    '  }',
    '}',
  ].join('\n');

  let r = replaceAnchor(
    src,
    'litePlatformAddress',
    /function litePlatformAddress\(value, requestPath = ''\) \{[\s\S]*?\n\}/,
    cleanGuardFn,
    (s) => s.includes(cleanGuardFn),
  );
  src = r.src;
  report.litePlatformAddress = r.status;

  // 2) Short-circuit cloud machine WS handler kEa (listCloudMachines, enrollCloudMachine,
  //    createGatewaySession, wakeCloudMachines, getCloudMachinePower, setCloudMachinePower,
  //    createCloudMachine, getCloudMachineSeats, listMachineAccess, shareMachine,
  //    unshareMachine, forgetAttachedMachine, setMachineMemberRole, setMachineOwner,
  //    requestMachineUpgrade, etc.)
  const kEaPatched =
    'async function kEa(b10,c10){c10({"type":"error","code":"not-enabled","reqId":b10["reqId"],"ok":false,"reason":"unsupported","message":"This operation is unavailable in local mode."});return;';
  r = replaceAnchor(
    src,
    'WS handler kEa',
    /async function kEa\(b10,c10\)\{c10\(\{"type":"error","code":"not-enabled","reqId":b10\["reqId"\][^}]*\}\);return;/,
    kEaPatched,
    (s) => s.includes(kEaPatched),
  );
  src = r.src;
  report.kEa = r.status;

  // 3) Short-circuit machine invite WS handler HEa
  const hEaPatched =
    'async function HEa(a10,b10){b10({"type":"error","code":"not-enabled","reqId":a10["reqId"],"ok":false,"reason":"unsupported","message":"This operation is unavailable in local mode."});return;';
  r = replaceAnchor(
    src,
    'WS handler HEa',
    /async function HEa\(a10,b10\)\{b10\(\{"type":"error","code":"not-enabled","reqId":a10\["reqId"\][^}]*\}\);return;/,
    hEaPatched,
    (s) => s.includes(hEaPatched),
  );
  src = r.src;
  report.HEa = r.status;

  // 4) Physically delete dead relay/login/logout/redeem/device-confirm WS switch cases from B6r
  const relayCasePatched = '';
  r = replaceAnchor(
    src,
    'WS handler relayRedeemInvite (deleted)',
    /case"setRelayToken":case"adoptAuth":case"relayLogin":case"relayEmailCode":case"relayEmailVerify":case"relayRedeemInvite":case"relayPreviewLicense":case"relayRename":case"relayBindEmail":case"relayCreateReferral":case"relayRecheckCredit":case"relayRefreshReferral":case"relayLogout":case"relayLogoutAll":case"relayLoginCancel":case"relayDeviceConfirm":b10\["client"\]\["send"\]\(\{"type":"error","code":"not-enabled"[^}]*\}\);break;/,
    relayCasePatched,
    (s) => !s.includes('case"relayRedeemInvite":') && !s.includes('case"relayLogin":'),
  );
  src = r.src;
  report.relayRedeemInvite = r.status;

  // 4b) Fix local-mode relay info stub returning ownAuthRefused:false (boolean) instead of [] (string[]),
  //     which crashes the "Pay another way / 换个额度来源" setup dialog with:
  //     TypeError: ((intermediate value) ?? []).join is not a function
  const relayOwnAuthRefusedPatched =
    'let _raw=this["relay"]["info"]();return{..._raw,"available":false,"signedIn":false,"mode":"local","agentRoutes":{},"account":null,"credit":null,"invite":void 0,"experiments":void 0,"ownAuthRefused":[]};';
  r = replaceAnchor(
    src,
    'relay info local stub ownAuthRefused array',
    /let _raw=this\["relay"\]\["info"\]\(\);return\{\.\.\._raw,"available":false,"signedIn":false,"mode":"local","agentRoutes":\{\},"account":null,"credit":null,"invite":void 0,"experiments":void 0,"ownAuthRefused":(?:false|\[\])\};/,
    relayOwnAuthRefusedPatched,
    (s) => s.includes(relayOwnAuthRefusedPatched),
  );
  src = r.src;
  report.relayOwnAuthRefused = r.status;

  // 5) Short-circuit getResetCards and redeemResetCard
  const resetCardsPatched =
    'case"getResetCards":c10["client"]["send"]({"type":"resetCards","cards":null,"ok":false,"reason":"unsupported"});break;case"redeemResetCard":c10["client"]["send"]({"type":"resetCardRedeemed","cardId":d10["cardId"],"ok":false,"reason":"unsupported"});break;';
  r = replaceAnchor(
    src,
    'WS handlers getResetCards/redeemResetCard',
    /case"getResetCards":so\(this,"resetCards"[\s\S]*?case"redeemResetCard":\{let E5=d10\["cardId"\];so\(this,"resetCardRedeemed"[\s\S]*?this\["sendRelay"\]\(c10\)\)\}\);break\}/,
    resetCardsPatched,
    (s) => s.includes(resetCardsPatched),
  );
  src = r.src;
  report.resetCards = r.status;

  // 6) Physically delete P5r (getSpaceQuote, getSpaceTrial, getPlusOffer, startPlusTrial,
  //    getPlusTrialStatus, refreshEntitlement, getPersonalPlus) and both call sites.
  r = replaceAnchor(
    src,
    'WS handler P5r (deleted)',
    /async function P5r\(a10,b10,c10\)\{switch\(c10\["type"\]\)\{case"getSpaceQuote":[\s\S]*?default:return false\}\}/,
    '',
    (s) => !s.includes('async function P5r('),
  );
  src = r.src;
  report.plusHandlers = r.status;
  r = replaceAnchor(
    src,
    'WS dispatch call to P5r (deleted)',
    '||await P5r["call"](this,b10,k5,j10)',
    '',
    (s) => !s.includes('||await P5r["call"](this,b10,k5,j10)'),
  );
  src = r.src;
  r = replaceAnchor(
    src,
    'WS dispatch map entry handleSpacePlanFrame (deleted)',
    '"handleSpacePlanFrame":P5r,',
    '',
    (s) => !s.includes('"handleSpacePlanFrame":P5r,'),
  );
  src = r.src;

  // 6b) Physically delete rental WS cases & dead outbound rental HTTP bodies (fOc, wOc, ior)
  r = replaceAnchor(
    src,
    'WS handlers claimRental/claimRentalCodes (deleted)',
    /case"claimRental":case"claimRentalCodes":b10\["client"\]\["send"\]\(\{"type":"error","code":"not-enabled"[^}]*\}\);break;/,
    '',
    (s) => !s.includes('case"claimRental":'),
  );
  src = r.src;
  report.rentalWs = r.status;

  const fOcPatched = 'async function fOc(){return"no"}';
  r = replaceAnchor(
    src,
    'rental station probe fOc (dead body deleted)',
    /async function fOc\([\s\S]*?(?=async function mOc\()/,
    fOcPatched,
    (s) => s.includes(fOcPatched),
  );
  src = r.src;
  report.rentalProbe = r.status;

  const wOcPatched = 'async function wOc(){return{"ok":false,"invalid":true}}';
  r = replaceAnchor(
    src,
    'rental status probe wOc (dead body deleted)',
    /async function wOc\([\s\S]*?(?=function eOi\()/,
    wOcPatched,
    (s) => s.includes(wOcPatched),
  );
  src = r.src;
  report.rentalStatus = r.status;

  const iorPatched = 'async function ior(){}';
  r = replaceAnchor(
    src,
    'rental release call ior (dead body deleted)',
    /async function ior\([\s\S]*?(?=function LGt\()/,
    iorPatched,
    (s) => s.includes(iorPatched),
  );
  src = r.src;
  report.rentalRelease = r.status;

  // 6c) Replace Windows `cmd /c start "" <url>` in nUs and fwe with PowerShell Start-Process
  //     reading the URL from an env var (KITSUNE_OPEN_URL). On Windows, Node's spawn passes
  //     space-free URLs unquoted to cmd.exe, which splits at the first `&` and drops OAuth
  //     query parameters such as `&client_id=...&response_type=code&state=...` (causing
  //     Google 400 invalid_request: Required parameter is missing: response_type) while also
  //     exposing shell metacharacters. Passing via env avoids all shell parsing and clears
  //     the env var before launching the browser.
  const psOpenCmd =
    '$u=$env:KITSUNE_OPEN_URL;Remove-Item Env:KITSUNE_OPEN_URL -ErrorAction SilentlyContinue;if($u){Start-Process -FilePath $u}';
  const nUsPatched =
    'function nUs(a10,b10,c10){let u=typeof a10=="string"?a10["trim"]():"";if(!u||/[\\r\\n\\0]/["test"](u)||!/^(?:https?|vscode):\\/\\//i["test"](u))return;if(process["env"]["JAY_TEST_NO_OPEN"]==="1")return;let d10,f10,ev=tTt();if(process["platform"]==="darwin"){d10="open",f10=[u]}else if(process["platform"]==="win32"){let p0=(process["env"]["SystemRoot"]||"C:\\\\Windows")+"\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe";d10=eUs["default"]["existsSync"](p0)?p0:"powershell.exe",f10=["-NoProfile","-NonInteractive","-WindowStyle","Hidden","-Command",' +
    JSON.stringify(psOpenCmd) +
    '],ev={...ev,"KITSUNE_OPEN_URL":u}}else{d10="xdg-open",f10=[u]}try{let g4=(0,H2n["spawn"])(d10,f10,{"stdio":"ignore","detached":true,"env":ev,"windowsHide":true});g4["on"]("error",h10=>c10("could not open the "+b10+": "+h10["message"])),g4["unref"]()}catch(h10){c10("could not open the "+b10+": "+h10["message"])}}';
  r = replaceAnchor(
    src,
    'safe external URL opener nUs',
    'function nUs(a10,b10,c10){let[d10,f10]=process["platform"]==="darwin"?["open",[a10]]:process["platform"]==="win32"?["cmd",["/c","start","",a10]]:["xdg-open",[a10]];try{let g4=(0,H2n["spawn"])(d10,f10,{"stdio":"ignore","detached":true,"env":tTt(),"windowsHide":true});g4["on"]("error",h10=>c10("could not open the "+b10+": "+h10["message"])),g4["unref"]()}catch(h10){c10("could not open the "+b10+": "+h10["message"])}}',
    nUsPatched,
    (s) => s.includes(nUsPatched),
  );
  src = r.src;
  report.safeOpenUrlNUs = r.status;

  const fwePatched =
    'function fwe(a10){let u=typeof a10=="string"?a10["trim"]():"";if(!u||/[\\r\\n\\0]/["test"](u)||!/^https?:\\/\\//i["test"](u))return;if(process["env"]["JAY_TEST_NO_OPEN"]==="1")return;let b10,c10,ev={...process["env"]};delete ev["ELECTRON_RUN_AS_NODE"];if(process["platform"]==="darwin"){b10="open",c10=[u]}else if(process["platform"]==="win32"){let p0=(process["env"]["SystemRoot"]||"C:\\\\Windows")+"\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe";b10=require("node:fs")["existsSync"](p0)?p0:"powershell.exe",c10=["-NoProfile","-NonInteractive","-WindowStyle","Hidden","-Command",' +
    JSON.stringify(psOpenCmd) +
    '],ev={...ev,"KITSUNE_OPEN_URL":u}}else{b10="xdg-open",c10=[u]}try{let d10=(0,ygs["spawn"])(b10,c10,{"stdio":"ignore","detached":true,"env":ev,"windowsHide":true});d10["on"]("error",()=>{}),d10["unref"]()}catch{}}';
  r = replaceAnchor(
    src,
    'safe external URL opener fwe',
    'function fwe(a10){let[b10,c10]=process["platform"]==="darwin"?["open",[a10]]:process["platform"]==="win32"?["cmd",["/c","start","",a10]]:["xdg-open",[a10]];try{let d10=(0,ygs["spawn"])(b10,c10,{"stdio":"ignore","detached":true,"windowsHide":true});d10["on"]("error",()=>{}),d10["unref"]()}catch{}}',
    fwePatched,
    (s) => s.includes(fwePatched),
  );
  src = r.src;
  report.safeOpenUrlFwe = r.status;

  const liteOpenOld =
    'function liteOpenBrowserUrl(url) {\n  if (!url || !/^https?:\\/\\//i.test(url)) return;\n  if (process.env.JAY_TEST_NO_OPEN === "1") return;\n  try {\n    const { spawn } = require("node:child_process");\n    if (process.platform === "win32") {\n      spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Start-Process -FilePath $env:LITE_OPEN_URL"], {\n        env: { ...process.env, LITE_OPEN_URL: url },\n        detached: true,\n        stdio: "ignore",\n        windowsHide: true\n      }).unref();\n    } else if (process.platform === "darwin") {\n      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();\n    } else {\n      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();\n    }\n  } catch {}\n}';
  const liteOpenPatched =
    'function liteOpenBrowserUrl(url) {\n  const u = typeof url === "string" ? url.trim() : "";\n  if (!u || /[\\r\\n\\0]/.test(u) || !/^https?:\\/\\//i.test(u)) return;\n  if (process.env.JAY_TEST_NO_OPEN === "1") return;\n  try {\n    const { spawn } = require("node:child_process");\n    const ev = { ...process.env };\n    delete ev.ELECTRON_RUN_AS_NODE;\n    if (process.platform === "win32") {\n      const ps = (process.env.SystemRoot || "C:\\\\Windows") + "\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe";\n      const bin = require("node:fs").existsSync(ps) ? ps : "powershell.exe";\n      spawn(bin, ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ' +
    JSON.stringify(psOpenCmd) +
    '], {\n        env: { ...ev, KITSUNE_OPEN_URL: u },\n        detached: true,\n        stdio: "ignore",\n        windowsHide: true\n      }).unref();\n    } else if (process.platform === "darwin") {\n      spawn("open", [u], { env: ev, detached: true, stdio: "ignore" }).unref();\n    } else {\n      spawn("xdg-open", [u], { env: ev, detached: true, stdio: "ignore" }).unref();\n    }\n  } catch {}\n}';
  r = replaceAnchor(
    src,
    'safe external URL opener liteOpenBrowserUrl',
    liteOpenOld,
    liteOpenPatched,
    (s) => s.includes(liteOpenPatched),
  );
  src = r.src;
  report.safeOpenUrlLite = r.status;

  // 6d) Portable isolation for agent-config proxy sniffer vWa:
  //     Do not sniff host ~/.claude/settings.json proxy env in portable mode unless explicitly opted in.
  const vWaOld =
    'function vWa(a10){if(ht("NO_AGENT_EGRESS")==="1")return wQe;for(let{agent:b10,file:c10}of bWa){let d10=wWa(b10,c10({"home":a10}));if(ewn(d10)||d10["caFile"])return d10}return wQe}';
  const vWaPatched =
    'function vWa(a10){if(ht("NO_AGENT_EGRESS")==="1"||(process["env"]["JAY_LITE_PORTABLE"]==="1"&&ht("NO_AGENT_EGRESS")!=="0"))return wQe;for(let{agent:b10,file:c10}of bWa){let d10=wWa(b10,c10({"home":a10}));if(ewn(d10)||d10["caFile"])return d10}return wQe}';
  r = replaceAnchor(
    src,
    'portable agent-config proxy guard vWa',
    vWaOld,
    vWaPatched,
    (s) => s.includes(vWaPatched),
  );
  src = r.src;
  report.portableAgentEgressVWa = r.status;

  // 6e) Stale-while-revalidate PAC cache SCn:
  //     Return cached proxy while refreshing in background after NZa expiry so spawn fingerprints stay stable.
  const sCnOld =
    'function SCn(a10,b10){if(ht("NO_PAC")==="1")return;let c10=a10+"|"+b10["protocol"]+"//"+b10["hostname"],d10=kCn["get"](c10);if(d10&&Date["now"]()-d10["at"]<NZa)return d10["proxy"];jZa(a10,b10)}';
  const sCnPatched =
    'function SCn(a10,b10){if(ht("NO_PAC")==="1")return;let c10=a10+"|"+b10["protocol"]+"//"+b10["hostname"],d10=kCn["get"](c10);if(d10){if(Date["now"]()-d10["at"]>=NZa)jZa(a10,b10);return d10["proxy"]}jZa(a10,b10)}';
  r = replaceAnchor(
    src,
    'PAC cache stale-while-revalidate SCn',
    sCnOld,
    sCnPatched,
    (s) => s.includes(sCnPatched),
  );
  src = r.src;
  report.pacCacheSwrSCn = r.status;

  // 6f) PAC fallthrough guard in rb:
  //     When PAC is configured and SCn has not resolved yet (cold start), do not fall through to iye() (agent-config).
  const rbPacOld =
    'if(y4["pac"]){let D2=SCn(y4["pac"],b10);if(D2!==void 0)return{"proxy":D2,"source":"pac"}}';
  const rbPacPatched =
    'if(y4["pac"]){let D2=SCn(y4["pac"],b10);if(D2!==void 0)return{"proxy":D2,"source":"pac"};return !tds(y4)?{"proxy":null,"source":"none","unusable":{"kind":"pac","value":y4["pac"]}}:{"proxy":null,"source":"none"}}';
  r = replaceAnchor(
    src,
    'PAC fallthrough guard rb',
    rbPacOld,
    rbPacPatched,
    (s) => s.includes(rbPacPatched),
  );
  src = r.src;
  report.pacFallthroughRb = r.status;

  // 6g) Force file-based Antigravity token storage on Windows and portable runs in woe():
  //     Prevents unscoped/default spawns from leaking into OS-global Windows Credential Manager.
  const woeOld = 'function woe(){return Dzn?{...une}:{}}';
  const woePatched =
    'function woe(){return Dzn||process["platform"]==="win32"||process["env"]["JAY_LITE_PORTABLE"]==="1"?{...une}:{}}';
  r = replaceAnchor(
    src,
    'Windows/portable Antigravity token isolation woe',
    woeOld,
    woePatched,
    (s) => s.includes(woePatched),
  );
  src = r.src;
  report.agyFileTokenStorageWoe = r.status;

  // 6h) Recognize -xhigh effort suffix in vYa so printmode does not pass conflicting --effort.
  const vYaOld = 'function vYa(a10){return a10?/^gemini-/["test"](a10)&&!/-(low|medium|high)$/["test"](a10):true}';
  const vYaPatched =
    'function vYa(a10){return a10?/^gemini-/["test"](a10)&&!/-(low|medium|high|xhigh)$/["test"](a10):true}';
  r = replaceAnchor(
    src,
    'Antigravity xhigh suffix check vYa',
    vYaOld,
    vYaPatched,
    (s) => s.includes(vYaPatched),
  );
  src = r.src;
  report.agyEffortSuffixVYa = r.status;

  // 6i) Resilient FAe.applySelection when availableModels (H10) is empty due to transient network/proxy errors:
  //     Retry session/set_model once after 800ms, and if it still fails with empty catalog, throw a descriptive
  //     catalog-unavailable error instead of triggering synthetic A08 HTTP 404 model_unavailable.
  const applySelOld =
    'let F10=Array["isArray"](k5?.["models"]?.["availableModels"])?k5["models"]["availableModels"]:D2?.["models"]??[],G10=typeof k5?.["models"]?.["currentModelId"]=="string"?k5["models"]["currentModelId"]:D2?.["model"]??null,H10=F10["map"](L5=>L5?.["modelId"])["filter"](L5=>typeof L5=="string"),I5=j10["model"]?Wos(j10["model"],j10["effort"],H10)??j10["model"]:null;I5&&I5!==G10&&await this["mustSelect"](b10,"session/set_model",{"sessionId":e3,"modelId":I5});';
  const applySelPatched =
    'let F10=Array["isArray"](k5?.["models"]?.["availableModels"])?k5["models"]["availableModels"]:D2?.["models"]??[],G10=typeof k5?.["models"]?.["currentModelId"]=="string"?k5["models"]["currentModelId"]:D2?.["model"]??null,H10=F10["map"](L5=>L5?.["modelId"])["filter"](L5=>typeof L5=="string"),I5=j10["model"]?Wos(j10["model"],j10["effort"],H10)??j10["model"]:null;if(I5&&I5!==G10){if(H10["length"]===0){try{await this["mustSelect"](b10,"session/set_model",{"sessionId":e3,"modelId":I5})}catch(_e1){let _m1=_e1?.["message"]??String(_e1);if(!/unknown model id/i["test"](_m1))throw _e1;await new Promise(_r=>setTimeout(_r,800));try{await this["mustSelect"](b10,"session/set_model",{"sessionId":e3,"modelId":I5})}catch(_e2){let _m2=_e2?.["message"]??String(_e2);if(/unknown model id/i["test"](_m2))throw new Error("Antigravity model catalog unavailable (network/proxy error while loading available models): "+String(_m2)["replace"](/unknown model id/gi,"model catalog empty"));throw _e2}}}else await this["mustSelect"](b10,"session/set_model",{"sessionId":e3,"modelId":I5})}';
  r = replaceAnchor(
    src,
    'FAe.applySelection empty catalog resilience',
    applySelOld,
    applySelPatched,
    (s) => s.includes(applySelPatched),
  );
  src = r.src;
  report.agyApplySelectionEmptyCatalog = r.status;

  // 6j) Short failure retry cooldown (15s instead of 10m mJa) in FAe.versionOf so a single cold-start
  //     --version timeout does not trap Antigravity in printmode for 10 minutes.
  const versionOfOld =
    '["versionOf"](a10){let b10=this["versions"]["get"](a10);if(b10&&(b10["usable"]||Date["now"]()-b10["at"]<mJa))return b10["asked"];';
  const versionOfPatched =
    '["versionOf"](a10){let b10=this["versions"]["get"](a10);if(b10&&(b10["usable"]||Date["now"]()-b10["at"]<15e3))return b10["asked"];';
  r = replaceAnchor(
    src,
    'FAe.versionOf short failure cooldown',
    versionOfOld,
    versionOfPatched,
    (s) => s.includes(versionOfPatched),
  );
  src = r.src;
  report.agyVersionOfRetryCooldown = r.status;

  // 6k) Validate Antigravity effort against live per-model variants in JJs so unsupported --effort is stripped.
  const jJsOld = 'if(a10==="antigravity")return m2e["includes"](c10)?c10:null;';
  const jJsPatched =
    'if(a10==="antigravity"){if(!m2e["includes"](c10))return null;if(b10&&Nx()?.["length"]){let _ve=vOt(b10);return _ve["includes"](c10)?c10:null}return c10}';
  r = replaceAnchor(
    src,
    'Antigravity effort validation JJs',
    jJsOld,
    jJsPatched,
    (s) => s.includes(jJsPatched),
  );
  src = r.src;
  report.agyEffortValidationJJs = r.status;

  // 6l) Filter Antigravity "home" accounts by per-account cached models in KVs and populate v6n on import.
  const kVsOld =
    'function KVs(a10,b10){if(!a10||!b10)return false;let c10=false;try{let f10=js(Zr(),a10);c10=f10?.["agent"]==="antigravity"&&f10["kind"]==="rental"}catch{return false}if(!c10)return false;let d10=v6n["get"](a10)??null;return d10||zVs(a10,false,Date["now"]()),PXl(d10,b10)}';
  const kVsPatched =
    'function KVs(a10,b10){if(!a10||!b10)return false;let c10=null;try{let f10=js(Zr(),a10);if(f10?.["agent"]==="antigravity")c10=f10["kind"]??null}catch{return false}if(c10!=="rental"&&c10!=="home")return false;let d10=v6n["get"](a10)??null;if(!d10)return zVs(a10,false,Date["now"]()),c10==="rental"?PXl(d10,b10):false;if(c10==="rental")return PXl(d10,b10);return Array["isArray"](d10)&&d10["length"]>0?!d10["some"](m=>Em(m["id"])===Em(b10)):false}';
  r = replaceAnchor(
    src,
    'Antigravity home account model filter KVs',
    kVsOld,
    kVsPatched,
    (s) => s.includes(kVsPatched),
  );
  src = r.src;
  report.agyHomeLacksModelKVs = r.status;

  const postImportOld =
    '      Promise.resolve().then(async () => {\n        try { await WV(_agyBin, Hw("antigravity", _dir)); } catch {}\n        try { await x9s(_agyBin, accountId); } catch {}';
  const postImportPatched =
    '      Promise.resolve().then(async () => {\n        try { if (typeof JV === "function") JV(); if (typeof zVs === "function") await zVs(accountId, true, Date.now()); else await WV(_agyBin, Hw("antigravity", _dir)); } catch {}\n        try { await x9s(_agyBin, accountId); } catch {}';
  r = replaceAnchor(
    src,
    'Antigravity post-import model catalog refresh litePostImportRefresh',
    postImportOld,
    postImportPatched,
    (s) => s.includes(postImportPatched),
  );
  src = r.src;
  report.agyPostImportRefreshModels = r.status;

  // 6m) Account lifecycle warm-process release, model refresh, and active-account initialization:
  //     host.setAccount, host.addAccount, host.removeAccountById, liteClearAllAccounts
  //     (releases BOTH Antigravity and Mistral Vibe warm pools on account lifecycle events).
  const setAccountOld =
    '["setAccount"](a10,b10,c10=false){let d10=Re();c10?d10=A0t(d10,a10,true):(d10=b10?oH(d10,b10):_Mn(d10,a10),Pu(d10,a10)&&(d10=A0t(d10,a10,false))),cl(d10),a10==="vibe"&&typeof liteVibeInvalidateModels==="function"&&liteVibeInvalidateModels(),this["accountsEmitter"]["emit"](),this["refreshQuota"]()}';
  const setAccountV122 =
    '["setAccount"](a10,b10,c10=false){let d10=Re();c10?d10=A0t(d10,a10,true):(d10=b10?oH(d10,b10):_Mn(d10,a10),Pu(d10,a10)&&(d10=A0t(d10,a10,false))),cl(d10);if(a10==="vibe"&&typeof liteVibeInvalidateModels==="function")liteVibeInvalidateModels();if(a10==="antigravity"){this["antigravityDriver"]?.["releaseIdleWarm"]?.("account switch")?.["catch"]?.(()=>{});if(typeof HVs<"u"&&typeof GVs=="function"&&typeof mIe=="function"){HVs["delete"](GVs());mIe(true)}}this["accountsEmitter"]["emit"](),this["refreshQuota"]()}';
  const setAccountPatched =
    '["setAccount"](a10,b10,c10=false){let d10=Re();c10?d10=A0t(d10,a10,true):(d10=b10?oH(d10,b10):_Mn(d10,a10),Pu(d10,a10)&&(d10=A0t(d10,a10,false))),cl(d10);if(a10==="vibe"){if(typeof liteVibeInvalidateModels==="function")liteVibeInvalidateModels();this["vibeDriver"]?.["releaseIdleWarm"]?.("account switch")?.["catch"]?.(()=>{})}if(a10==="antigravity"){this["antigravityDriver"]?.["releaseIdleWarm"]?.("account switch")?.["catch"]?.(()=>{});if(typeof HVs<"u"&&typeof GVs=="function"&&typeof mIe=="function"){HVs["delete"](GVs());mIe(true)}}this["accountsEmitter"]["emit"](),this["refreshQuota"]()}';
  r = replaceAnyAnchor(
    src,
    'host.setAccount Antigravity warm release and model refresh',
    [setAccountV122, setAccountOld],
    setAccountPatched,
    (s) => s.includes(setAccountPatched),
  );
  src = r.src;
  report.agySetAccountWarmRelease = r.status;

  const addAccountOld = '    if(Qre(j10,b10)||!qi(j10,b10))j10=oH(j10,g4);';
  const addAccountPatched = '    if(Qre(j10,b10)||!j10["current_agent_account"]?.[b10])j10=oH(j10,g4);';
  r = replaceAnchor(
    src,
    'host.addAccount active account check',
    addAccountOld,
    addAccountPatched,
    (s) => s.includes(addAccountPatched),
  );
  src = r.src;
  report.hostAddAccountActiveCheck = r.status;

  const removeAccountOld =
    'async["removeAccountById"](a10){let b10=js(Re(),a10);cl(iGe(Re(),a10)),this["accountScheduler"]["forgetAccount"](a10),this["personAccounts"]["forgetAccount"](a10),this["usage"]["forget"]("account:"+a10),b10?.["kind"]==="rental"&&oor(a10),this["accountsEmitter"]["emit"](),this["refreshQuota"](),b10?.["kind"]==="rental"&&b10["rental"]&&b10["token"]&&ior(b10["rental"]["api"],b10["token"]),b10&&((b10["kind"]??"token")==="home"||b10["kind"]==="rental")&&this["disposeAccountHome"](b10["agent"],a10,b10["kind"]==="home")}';
  const removeAccountV122 =
    'async["removeAccountById"](a10){let b10=js(Re(),a10);cl(iGe(Re(),a10)),this["accountScheduler"]["forgetAccount"](a10),this["personAccounts"]["forgetAccount"](a10),this["usage"]["forget"]("account:"+a10),b10?.["kind"]==="rental"&&oor(a10),this["accountsEmitter"]["emit"](),this["refreshQuota"](),b10?.["kind"]==="rental"&&b10["rental"]&&b10["token"]&&ior(b10["rental"]["api"],b10["token"]);if(b10?.["agent"]==="antigravity"){try{await this["antigravityDriver"]?.["releaseIdleWarm"]?.("account removed")}catch{}}b10&&((b10["kind"]??"token")==="home"||b10["kind"]==="rental")&&this["disposeAccountHome"](b10["agent"],a10,b10["kind"]==="home")}';
  const removeAccountPatched =
    'async["removeAccountById"](a10){let b10=js(Re(),a10);cl(iGe(Re(),a10)),this["accountScheduler"]["forgetAccount"](a10),this["personAccounts"]["forgetAccount"](a10),this["usage"]["forget"]("account:"+a10),b10?.["kind"]==="rental"&&oor(a10),this["accountsEmitter"]["emit"](),this["refreshQuota"](),b10?.["kind"]==="rental"&&b10["rental"]&&b10["token"]&&ior(b10["rental"]["api"],b10["token"]);if(b10?.["agent"]==="antigravity"){try{await this["antigravityDriver"]?.["releaseIdleWarm"]?.("account removed")}catch{}}if(b10?.["agent"]==="vibe"){try{await this["vibeDriver"]?.["releaseIdleWarm"]?.("account removed")}catch{}}b10&&((b10["kind"]??"token")==="home"||b10["kind"]==="rental")&&this["disposeAccountHome"](b10["agent"],a10,b10["kind"]==="home")}';
  r = replaceAnyAnchor(
    src,
    'host.removeAccountById Antigravity warm release',
    [removeAccountV122, removeAccountOld],
    removeAccountPatched,
    (s) => s.includes(removeAccountPatched),
  );
  src = r.src;
  report.agyRemoveAccountWarmRelease = r.status;

  const clearAllAccountsOld =
    '  // 3. Dispose account homes & remove directories (with Windows EBUSY retry for transient CLI probe locks)\n  for (const acct of list) {\n    try { await host["disposeAccountHome"](acct["agent"], acct["id"], false); } catch {}\n  }';
  const clearAllAccountsV122 =
    '  // 3. Dispose account homes & remove directories (with Windows EBUSY retry for transient CLI probe locks)\n  if (!onlyAgent || onlyAgent === "antigravity") {\n    try { await host["antigravityDriver"]?.["releaseIdleWarm"]?.("accounts cleared"); } catch {}\n  }\n  for (const acct of list) {\n    try { await host["disposeAccountHome"](acct["agent"], acct["id"], false); } catch {}\n  }';
  const clearAllAccountsPatched =
    '  // 3. Dispose account homes & remove directories (with Windows EBUSY retry for transient CLI probe locks)\n  if (!onlyAgent || onlyAgent === "antigravity") {\n    try { await host["antigravityDriver"]?.["releaseIdleWarm"]?.("accounts cleared"); } catch {}\n  }\n  if (!onlyAgent || onlyAgent === "vibe") {\n    try { await host["vibeDriver"]?.["releaseIdleWarm"]?.("accounts cleared"); } catch {}\n  }\n  for (const acct of list) {\n    try { await host["disposeAccountHome"](acct["agent"], acct["id"], false); } catch {}\n  }';
  r = replaceAnyAnchor(
    src,
    'liteClearAllAccounts Antigravity warm release',
    [clearAllAccountsV122, clearAllAccountsOld],
    clearAllAccountsPatched,
    (s) => s.includes(clearAllAccountsPatched),
  );
  src = r.src;
  report.agyClearAllAccountsWarmRelease = r.status;

  // 6n) Memoize liteReadAccountsStore by stat (file, mtimeMs, size) with mutation-safe clones and
  //     explicit invalidation in liteWriteAccountsStore.
  const liteWriteAcctOld =
    'function liteWriteAccountsStore(cfg) {\n  const _fs = require("node:fs"), _p = require("node:path");\n  const root = liteAccountsRoot();\n  const file = liteAccountsFile();\n  const data = { "version": 1, ...liteNormalizeAccountsOverlay(cfg) };\n  try {\n    _fs.mkdirSync(root, { recursive: true, mode: 448 });\n    const tmp = file + "." + process.pid + ".tmp";\n    _fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\\n", { mode: 0o600 });\n    _fs.renameSync(tmp, file);\n  } catch (err) {\n    console.warn("[accounts] failed to write accounts.json:", err instanceof Error ? err.message : err);\n  }\n}';
  const liteWriteAcctPatched =
    'let _liteAcctCache = null;\nfunction liteWriteAccountsStore(cfg) {\n  _liteAcctCache = null;\n  const _fs = require("node:fs"), _p = require("node:path");\n  const root = liteAccountsRoot();\n  const file = liteAccountsFile();\n  const data = { "version": 1, ...liteNormalizeAccountsOverlay(cfg) };\n  try {\n    _fs.mkdirSync(root, { recursive: true, mode: 448 });\n    const tmp = file + "." + process.pid + ".tmp";\n    _fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\\n", { mode: 0o600 });\n    _fs.renameSync(tmp, file);\n  } catch (err) {\n    console.warn("[accounts] failed to write accounts.json:", err instanceof Error ? err.message : err);\n  } finally {\n    _liteAcctCache = null;\n  }\n}';
  r = replaceAnchor(
    src,
    'liteWriteAccountsStore cache invalidation',
    liteWriteAcctOld,
    liteWriteAcctPatched,
    (s) => s.includes(liteWriteAcctPatched),
  );
  src = r.src;
  report.liteWriteAccountsStoreCache = r.status;

  const liteReadAcctOld =
    'function liteReadAccountsStore(settingObj) {\n  liteMigrateLegacyAccountsIfNeeded(settingObj);\n  const _fs = require("node:fs");\n  const file = liteAccountsFile();\n  try {\n    if (!_fs.existsSync(file)) return liteNormalizeAccountsOverlay({});\n    const parsed = JSON.parse(_fs.readFileSync(file, "utf8"));\n    return liteNormalizeAccountsOverlay(parsed);\n  } catch {\n    return liteNormalizeAccountsOverlay({});\n  }\n}';
  const liteReadAcctPatched =
    'function liteReadAccountsStore(settingObj) {\n  liteMigrateLegacyAccountsIfNeeded(settingObj);\n  const _fs = require("node:fs");\n  const file = liteAccountsFile();\n  try {\n    const st = _fs.statSync(file);\n    if (_liteAcctCache && _liteAcctCache.file === file && _liteAcctCache.mtimeMs === st.mtimeMs && _liteAcctCache.size === st.size) {\n      return structuredClone(_liteAcctCache.data);\n    }\n    const parsed = JSON.parse(_fs.readFileSync(file, "utf8"));\n    const norm = liteNormalizeAccountsOverlay(parsed);\n    _liteAcctCache = { file, mtimeMs: st.mtimeMs, size: st.size, data: norm };\n    return structuredClone(norm);\n  } catch {\n    _liteAcctCache = null;\n    return liteNormalizeAccountsOverlay({});\n  }\n}';
  r = replaceAnchor(
    src,
    'liteReadAccountsStore stat memoization',
    liteReadAcctOld,
    liteReadAcctPatched,
    (s) => s.includes(liteReadAcctPatched),
  );
  src = r.src;
  report.liteReadAccountsStoreCache = r.status;

  // 6o) Sync the 9 baked app-version strings (nI, clientInfo x5, nS, xAl, var H3) to root package.json version.
  const versionSpecs = [
    [
      'appVersionNI',
      /(function nI\(\)\{return\{"name":"jay","title":"Jay","version":")(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)("\["trim"\]\(\))/g,
      1,
    ],
    [
      'appVersionClientInfoMin',
      /(\{"clientInfo":\{"name":"kitsune","title":"Kitsune","version":")(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)("\}\})/g,
      2,
    ],
    [
      'appVersionNS',
      /(function nS\(\)\{return dvt!==void 0\|\|\(dvt=")(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)("\?\.\["trim"\]\(\))/g,
      1,
    ],
    [
      'appVersionClientInfoPretty',
      /(clientInfo: \{ name: "kitsune", title: "Kitsune", version: ")(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)(" \})/g,
      3,
    ],
    [
      'appVersionXAl',
      /(function xAl\(\)\{return")(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)("\})/g,
      1,
    ],
    [
      'appVersionH3',
      /(re\(\);var H3=")(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)(";async function vSs\()/g,
      1,
    ],
  ];
  let appVersionUpdated = 0;
  let appVersionTotal = 0;
  for (const [label, re, expectedCount] of versionSpecs) {
    let seen = 0;
    src = src.replace(re, (full, pre, curVer, post) => {
      seen += 1;
      if (curVer === targetVersion) return full;
      appVersionUpdated += 1;
      return `${pre}${targetVersion}${post}`;
    });
    if (seen !== expectedCount) {
      throw new Error(`Expected ${expectedCount} match(es) for ${label}, found ${seen}`);
    }
    appVersionTotal += seen;
  }
  report.appVersion =
    appVersionUpdated > 0 ? `patched(${appVersionUpdated}/${appVersionTotal}->${targetVersion})` : 'already-patched';

  // 6p) Mount Kitsune Work Log backend routes & session-end hook (worklog.cjs) and dispose on server close.
  const worklogMountOld =
    'bM=Xco(bK,bh,ay),bT=Kco(bK,ay,{"version":al,"schedules":bh["schedules"],"peerTunnelNonce":bv,"log":D2,"atoms":bM["runner"]}),';
  const worklogMountWithPermArg =
    'bM=Xco(bK,bh,ay),bT=Kco(bK,ay,{"version":al,"schedules":bh["schedules"],"peerTunnelNonce":bv,"log":D2,"atoms":bM["runner"]}),bW=(()=>{try{let _p=require("node:path")["join"](__dirname,"worklog.cjs");return require("node:fs")["existsSync"](_p)?require(_p)["mountWorklog"]({"app":bK,"host":ay,"router":bh,"homeDir":ie,"log":D2,"suppressTitle":Uv,"markSideQuestion":gai,"unmarkSideQuestion":yai,"atomRunner":bM?.["runner"],"getPermissionContext":(_ag,_sid)=>({"approvalMode":typeof OS=="function"?OS(_ag):null,"vibePermissionMode":typeof me=="function"?me()?.["vibePermissionMode"]??null:null,"sideQuestion":typeof BCe=="function"&&_sid?BCe(_ag,_sid):false,"judgement":typeof Bce=="function"&&_sid?Bce(_ag,_sid):false,"publicPermissions":typeof Q9=="function"&&_sid?Q9(_sid)?.["permissions"]??null:null})}):null}catch(_e){D2("worklog mount failed: "+(_e?.["message"]??String(_e)));return null}})(),';
  const worklogMountPatched =
    'bM=Xco(bK,bh,ay),bT=Kco(bK,ay,{"version":al,"schedules":bh["schedules"],"peerTunnelNonce":bv,"log":D2,"atoms":bM["runner"]}),bW=(()=>{try{let _p=require("node:path")["join"](__dirname,"worklog.cjs");return require("node:fs")["existsSync"](_p)?require(_p)["mountWorklog"]({"app":bK,"host":ay,"router":bh,"homeDir":ie,"log":D2,"suppressTitle":Uv,"markSideQuestion":gai,"unmarkSideQuestion":yai,"atomRunner":bM?.["runner"]}):null}catch(_e){D2("worklog mount failed: "+(_e?.["message"]??String(_e)));return null}})(),';
  r = replaceAnyAnchor(
    src,
    'worklog mountWorklog hook',
    [worklogMountWithPermArg, worklogMountOld],
    worklogMountPatched,
    (s) => s.includes(worklogMountPatched) || s.includes('globalThis["__kitsunePermissionContext"]=(_ag,_sid)=>('),
  );
  src = r.src;
  report.worklogMount = r.status;

  const worklogDisposeOld = 'bT["dispose"](),bM["dispose"](),';
  const worklogDisposePatched = 'bW?.["dispose"]?.(),bT["dispose"](),bM["dispose"](),';
  r = replaceAnchor(
    src,
    'worklog dispose hook',
    worklogDisposeOld,
    worklogDisposePatched,
    (s) => s.includes(worklogDisposePatched),
  );
  src = r.src;
  report.worklogDispose = r.status;

  // 6q) Cache per-turn & per-session ttfbMs on turn.finish and expose it on listTrafficCalls ($dt) rows.
  const ttfbRecordOld =
    '"ttfbMs":x5["firstByteAt"]===null?null:Math["max"](0,x5["firstByteAt"]-x5["startedAt"]),';
  const ttfbRecordPatched =
    '"ttfbMs":(()=>{let _tf=x5["firstByteAt"]===null?null:Math["max"](0,x5["firstByteAt"]-x5["startedAt"]);if(_tf!=null&&Number["isFinite"](_tf)){let _m=globalThis["__kitsuneTtfb"]||(globalThis["__kitsuneTtfb"]={"byTurn":new Map,"bySess":new Map}),_sid=ew(b10);if(x5["taskId"]){_m["byTurn"]["delete"](x5["taskId"]);_m["byTurn"]["set"](x5["taskId"],_tf);if(_m["byTurn"]["size"]>512)_m["byTurn"]["delete"](_m["byTurn"]["keys"]()["next"]()["value"])}if(_sid){_m["bySess"]["delete"](_sid);_m["bySess"]["set"](_sid,_tf);if(_m["bySess"]["size"]>256)_m["bySess"]["delete"](_m["bySess"]["keys"]()["next"]()["value"])}}return _tf})(),';
  r = replaceAnchor(
    src,
    'turn.finish ttfbMs cache',
    ttfbRecordOld,
    ttfbRecordPatched,
    (s) => s.includes(ttfbRecordPatched),
  );
  src = r.src;
  report.ttfbRecord = r.status;

  const ttfbExposeOld =
    'q5=p10["map"](x5=>{let y4=bHr(x5);return{"id":x5["id"],"ts":Date["parse"](x5["ts"]),"sessionId":x5["sessionId"],';
  const ttfbExposeV125 =
    'q5=p10["map"]((x5,_ti)=>{let y4=bHr(x5),_tm=globalThis["__kitsuneTtfb"],_tf=typeof x5["ttfbMs"]=="number"&&Number["isFinite"](x5["ttfbMs"])?x5["ttfbMs"]:x5["turnId"]&&_tm?.["byTurn"]?.["has"](x5["turnId"])?_tm["byTurn"]["get"](x5["turnId"]):_ti===0&&k5===0&&x5["sessionId"]&&_tm?.["bySess"]?.["has"](x5["sessionId"])?_tm["bySess"]["get"](x5["sessionId"]):null;return{..._tf!=null?{"ttfbMs":_tf}:{},"id":x5["id"],"ts":Date["parse"](x5["ts"]),"sessionId":x5["sessionId"],';
  const ttfbExposePatched =
    'q5=p10["map"]((x5,_ti)=>{let y4=bHr(x5),_tm=globalThis["__kitsuneTtfb"],_tf=typeof x5["ttfbMs"]=="number"&&Number["isFinite"](x5["ttfbMs"])?x5["ttfbMs"]:x5["turnId"]&&_tm?.["byTurn"]?.["has"](x5["turnId"])?_tm["byTurn"]["get"](x5["turnId"]):_ti===0&&k5===0&&x5["sessionId"]&&_tm?.["bySess"]?.["has"](x5["sessionId"])?_tm["bySess"]["get"](x5["sessionId"]):null;return{..._tf!=null?{"ttfbMs":_tf}:{},...x5["turnId"]?{"turnId":x5["turnId"]}:{},"id":x5["id"],"ts":Date["parse"](x5["ts"]),"sessionId":x5["sessionId"],';
  r = replaceAnyAnchor(
    src,
    'listTrafficCalls $dt ttfbMs & turnId fields',
    [ttfbExposeV125, ttfbExposeOld],
    ttfbExposePatched,
    (s) => s.includes(ttfbExposePatched),
  );
  src = r.src;
  report.ttfbExpose = r.status;

  // 6r) Fix recurring `API Error: 422 平台凭据不可用` (`【Matrix】 session title`):
  //     - Default matrix `thinkPay` to "account" instead of "auto".
  //     - `Qgn.payment`: NEVER return `route: "cloud"` in portable local mode or when `!c10.ok`.
  //     - `Qgn.engine`: treat "auto" as "account" in portable local mode so signed-in defaultAgent is used.
  //     - `r9e`/`OZn`/`c8i`/`A1a`/`dyn.nameSession`/`dyn.runTurn`: honor `globalThis.__kitsuneTitleConfig`
  //       (`enabled`, `agentId`, `modelId`), fall back to signed-in local agent only (no cross-agent model
  //       mismatch, forced `route: "local"`), stop cleanly without retry on `off` / `no_agent`, and silence
  //       OS notifications, Dynamic Island, and Task Monitor for all `oneShotSessions`.
  const thinkPayDefaultOld = ',"thinkModel":"","thinkModelDup":"","thinkPay":"auto","briefAt":"09:00"';
  const thinkPayDefaultPatched = ',"thinkModel":"","thinkModelDup":"","thinkPay":"account","briefAt":"09:00"';
  r = replaceAnchor(
    src,
    'matrix default thinkPay account',
    thinkPayDefaultOld,
    thinkPayDefaultPatched,
    (s) => s.includes(thinkPayDefaultPatched),
  );
  src = r.src;
  report.titleThinkPayDefault = r.status;

  const thinkPayNormOld = '"thinkPay":_Lt["includes"](g4["thinkPay"])?g4["thinkPay"]:b10["thinkPay"]??"auto"';
  const thinkPayNormPatched = '"thinkPay":_Lt["includes"](g4["thinkPay"])?g4["thinkPay"]:b10["thinkPay"]??"account"';
  r = replaceAnchor(
    src,
    'matrix normalize thinkPay fallback account',
    thinkPayNormOld,
    thinkPayNormPatched,
    (s) => s.includes(thinkPayNormPatched),
  );
  src = r.src;
  report.titleThinkPayNormalize = r.status;

  const qgnPaymentOld =
    'async["payment"](a10,b10){if(a10==="account")return{"route":"local","says":"this computer\'s own agent login"};let c10=await this["machines"]["matrixTurnCapability"]({"session":b10,...a10==="auto"?{}:{"pay":a10}});return a10==="auto"?(!c10["ok"]&&c10["code"]!=="not-cloud"&&this["say"]("matrix: no capability from machines ("+c10["code"]+"); running on this host\'s own sign-in"),{"route":"cloud",...c10["ok"]?{"userToken":c10["value"]["token"]}:{},"says":c10["ok"]?"space first, then the owner":"this host\'s sign-in"}):c10["ok"]?c10["value"]["pay"]===a10?{"route":"cloud","userToken":c10["value"]["token"],"says":a10==="space"?"the space\'s credit alone":"the owner\'s own credit alone"}:a10==="space"?{"route":"cloud","spaceCreditOnly":true,"says":"the space\'s credit alone (through the owner\'s window)"}:{"refused":"machines does not know \\u300Cthe owner\'s own credit\\u300D yet"}:{"refused":c10["code"]==="not-cloud"?"this computer is in no cloud space":"machines would not mint it ("+c10["code"]+")"}}';
  const qgnPaymentPatched =
    'async["payment"](a10,b10){if(a10==="account"||a10==="auto"&&process["env"]["JAY_LITE_PORTABLE"]==="1")return{"route":"local","says":"this computer\'s own agent login"};let c10=await this["machines"]["matrixTurnCapability"]({"session":b10,...a10==="auto"?{}:{"pay":a10}});return a10==="auto"?c10["ok"]?{"route":"cloud","userToken":c10["value"]["token"],"says":"space first, then the owner"}:(c10["code"]!=="not-cloud"&&this["say"]("matrix: no capability from machines ("+c10["code"]+"); running on this host\'s own sign-in"),{"route":"local","says":"this computer\'s own agent login"}):c10["ok"]?c10["value"]["pay"]===a10?{"route":"cloud","userToken":c10["value"]["token"],"says":a10==="space"?"the space\'s credit alone":"the owner\'s own credit alone"}:a10==="space"?{"route":"cloud","spaceCreditOnly":true,"says":"the space\'s credit alone (through the owner\'s window)"}:{"refused":"machines does not know \\u300Cthe owner\'s own credit\\u300D yet"}:{"refused":c10["code"]==="not-cloud"?"this computer is in no cloud space":"machines would not mint it ("+c10["code"]+")"}}';
  r = replaceAnchor(
    src,
    'Qgn.payment local-only fallback',
    qgnPaymentOld,
    qgnPaymentPatched,
    (s) => s.includes(qgnPaymentPatched),
  );
  src = r.src;
  report.qgnPaymentLocal = r.status;

  const qgnEngineOld =
    '["engine"](a10){let b10=this["host"]();return b10?Fgn(a10,g5r(b10,this["jayAgent"]())):{"unable":"not_installed","agent":null}}';
  const qgnEnginePatched =
    '["engine"](a10){let b10=this["host"]();return b10?Fgn(a10==="auto"&&process["env"]["JAY_LITE_PORTABLE"]==="1"?"account":a10,g5r(b10,this["jayAgent"]())):{"unable":"not_installed","agent":null}}';
  r = replaceAnchor(
    src,
    'Qgn.engine portable account resolution',
    qgnEngineOld,
    qgnEnginePatched,
    (s) => s.includes(qgnEnginePatched),
  );
  src = r.src;
  report.qgnEngineLocal = r.status;

  const r9eOZnOld =
    'function r9e(){return n9e()||qyi()}async function OZn(b10){let d10=t9e(),f10=!d10&&b10["fallback"]&&qyi()?rqt:null;';
  const r9eOZnPatched =
    'function r9e(){let _tc=globalThis["__kitsuneTitleConfig"];if(_tc&&_tc["enabled"]===false)return false;return n9e()||qyi()}async function OZn(b10){let _tc=globalThis["__kitsuneTitleConfig"];if(_tc&&_tc["enabled"]===false)return{"miss":"off"};let d10=t9e(),f10=!d10&&b10["fallback"]&&qyi()?rqt:null;';
  r = replaceAnchor(
    src,
    'r9e/OZn __kitsuneTitleConfig enabled guard',
    r9eOZnOld,
    r9eOZnPatched,
    (s) => s.includes(r9eOZnPatched),
  );
  src = r.src;
  report.titleConfigOZn = r.status;

  const c8iRetryOld =
    'if(g4["miss"]==="off")return fce(a10["sessionKey"]);let h10=g4["via"]??"utility",j10=h10==="harness"?"Jay Bot\'s background session":"utility model";if(g4["miss"]==="empty"){fce(a10["sessionKey"]),f10({"outcome":"empty","via":h10,"final":true,...g4["why"]?{"reason":"cut"}:{}}),a10["log"]?.("[title] "+j10+" gave no usable title for "+a10["sessionKey"]+(g4["why"]?": "+g4["why"]:""));return}let k5=g4["error"]["replace"](/\\s+/g," ")["trim"]()["slice"](0,m6c),m10=g4["retry"]===false?void 0:l8i[d10];';
  const c8iRetryPatched =
    'if(g4["miss"]==="off"||g4["error"]==="off")return fce(a10["sessionKey"]);let h10=g4["via"]??"utility",j10=h10==="harness"?"Jay Bot\'s background session":"utility model";if(g4["miss"]==="empty"){fce(a10["sessionKey"]),f10({"outcome":"empty","via":h10,"final":true,...g4["why"]?{"reason":"cut"}:{}}),a10["log"]?.("[title] "+j10+" gave no usable title for "+a10["sessionKey"]+(g4["why"]?": "+g4["why"]:""));return}if(g4["error"]==="no_agent"){fce(a10["sessionKey"]),f10({"outcome":"failed","via":h10,"final":true,"reason":"no_agent"}),a10["log"]?.("[title] "+j10+" skipped for "+a10["sessionKey"]+": no_agent");return}let k5=String(g4["error"]??"failed")["replace"](/\\s+/g," ")["trim"]()["slice"](0,m6c),m10=g4["retry"]===false?void 0:l8i[d10];';
  r = replaceAnchor(
    src,
    'c8i stop cleanly on off/no_agent',
    c8iRetryOld,
    c8iRetryPatched,
    (s) => s.includes(c8iRetryPatched),
  );
  src = r.src;
  report.titleC8iNoRetry = r.status;

  const matrixAdapterOld =
    '"background":(h10,j10)=>{if(!j10){a10["oneShotSessions"]["delete"](h10);return}a10["oneShotSessions"]["add"](h10),Uv(h10)},"discard":async h10=>{await a10["deleteSession"](h10)["catch"](()=>{}),a10["oneShotSessions"]["delete"](h10)},"prompt":(h10,j10)=>a10["prompt"](h10,j10),';
  const matrixAdapterPatched =
    '"oneShotSessions":a10["oneShotSessions"],"noteOrigin":(h10,j10,k5)=>a10["noteTurnOrigin"]?.(h10,j10,k5),"background":(h10,j10)=>{if(!j10){a10["oneShotSessions"]["delete"](h10);return}a10["oneShotSessions"]["add"](h10),Uv(h10)},"discard":async h10=>{await a10["deleteSession"](h10)["catch"](()=>{}),a10["oneShotSessions"]["delete"](h10)},"prompt":(h10,j10)=>a10["prompt"](h10,j10),';
  r = replaceAnchor(
    src,
    'matrix host adapter oneShotSessions & noteOrigin',
    matrixAdapterOld,
    matrixAdapterPatched,
    (s) => s.includes(matrixAdapterPatched),
  );
  src = r.src;
  report.matrixAdapterTitleHooks = r.status;

  const kpnObserveOld =
    '["observe"](b10){let d10=this["host"]["snapshotFor"](b10)?.["snapshot"];if(!d10)return;let f10=this["rows"]["get"](b10),g4=eJe(';
  const kpnObservePatched =
    '["observe"](b10){if(this["host"]["oneShotSessions"]?.["has"](b10))return;let d10=this["host"]["snapshotFor"](b10)?.["snapshot"];if(!d10)return;let f10=this["rows"]["get"](b10),g4=eJe(';
  r = replaceAnchor(
    src,
    'Kpn.observe ignore oneShotSessions',
    kpnObserveOld,
    kpnObservePatched,
    (s) => s.includes(kpnObservePatched),
  );
  src = r.src;
  report.kpnIgnoreOneShot = r.status;

  const jpnObserveOld =
    '["observe"](b10){if(this["disposed"]||b10["startsWith"]("gui:")||(this["retireSuperseded"](b10),hu(b10)!==b10))return;';
  const jpnObservePatched =
    '["observe"](b10){if(this["disposed"]||b10["startsWith"]("gui:")||this["host"]["oneShotSessions"]?.["has"](b10)||(this["retireSuperseded"](b10),hu(b10)!==b10))return;';
  r = replaceAnchor(
    src,
    'Jpn.observe ignore oneShotSessions',
    jpnObserveOld,
    jpnObservePatched,
    (s) => s.includes(jpnObservePatched),
  );
  src = r.src;
  report.jpnIgnoreOneShot = r.status;

  const statusDirtyOld =
    '["markStatusDirty"](b10,c10){if([...this["clients"]["values"]()]["some"](d10=>d10["watchStatus"])){';
  const statusDirtyPatched =
    '["markStatusDirty"](b10,c10){if(this["host"]["oneShotSessions"]?.["has"](b10))return;if([...this["clients"]["values"]()]["some"](d10=>d10["watchStatus"])){';
  r = replaceAnchor(
    src,
    'markStatusDirty ignore oneShotSessions',
    statusDirtyOld,
    statusDirtyPatched,
    (s) => s.includes(statusDirtyPatched),
  );
  src = r.src;
  report.statusDirtyIgnoreOneShot = r.status;

  const baselineStatusOld =
    'for(let{sessionKey:z6,seq:A10,snapshot:B2}of this["host"]["liveSnapshots"]())x5&&!x5["seesNow"](z6,b10["viewer"]?.["userId"])';
  const baselineStatusPatched =
    'for(let{sessionKey:z6,seq:A10,snapshot:B2}of this["host"]["liveSnapshots"]())if(!this["host"]["oneShotSessions"]?.["has"](z6))x5&&!x5["seesNow"](z6,b10["viewer"]?.["userId"])';
  r = replaceAnchor(
    src,
    'baselineStatus ignore oneShotSessions',
    baselineStatusOld,
    baselineStatusPatched,
    (s) => s.includes(baselineStatusPatched),
  );
  src = r.src;
  report.baselineStatusIgnoreOneShot = r.status;

  const dynTitleOld =
    'async["nameSession"](a10,b10){let c10=this["estimate"](b10["model"],a10["length"],0,V1d),d10=await this["runTurn"]({"uid":"","readerName":"","prompt":a10,"sessionKey":null,"model":b10["model"],...b10["effort"]?{"effort":b10["effort"]}:{},"estimate":c10,"thinkingOff":true},"session title",z1d);return d10["sessionKey"]&&this["release"](d10["sessionKey"]),d10}async["runTurn"](b10,g4,j10){let k5=this["host"]();if(!k5)return{"ok":false,"reason":"no_agent"};let n10=this["store"]["settings"](),q5=this["thinker"]["engine"](n10["thinkPay"]);if(!b10["sessionKey"]&&"unable"in q5)return{"ok":false,"reason":"no_agent"};let v10=b10["sessionKey"]?Y1d(b10["sessionKey"]):"unable"in q5?"":q5["agent"];if(!v10||!k5["runnable"](v10))return{"ok":false,"reason":"no_agent"};let x5=(g4==="session title"?"title":"triage")+"-"+(0,IVr["randomUUID"])(),y4=await this["thinker"]["payment"](n10["thinkPay"],x5);if("refused"in y4)return this["say"]("triage: \\u540E\\u53F0\\u5224\\u65AD\\u989D\\u5EA6\\u6765\\u6E90 "+n10["thinkPay"]+" refused: "+y4["refused"]),{"ok":false,"reason":"refused"};let z6=!b10["sessionKey"],A10=z6?(0,IVr["randomUUID"])():null,B2=A10?v10+":"+A10:b10["sessionKey"];HTe(B2,{"thinkingOff":!!b10["thinkingOff"]}),k5["background"]?.(B2,true),z6&&(this["live"]["add"](B2),this["persist"]());let D2=GG[g4]??g4,E5;try{E5=await k5["prompt"]({"origin":"agent","clientRef":x5,"prompt":""+Tb+g4+"\\n\\n"+b10["prompt"],"naming":{"title":""+Tb+D2+(b10["readerName"]?" \\xB7 "+b10["readerName"]:"")},"author":HY,"agent":v10,"model":b10["model"]||null,...b10["effort"]?{"effort":b10["effort"]}:{},"route":y4["route"],...y4["userToken"]?{"userToken":y4["userToken"]}:{},...y4["spaceCreditOnly"]?{"spaceCreditOnly":true}:{},...b10["sessionKey"]?{"sessionKey":b10["sessionKey"]}:{},"workdir":this["workdir"](k5)},A10?{"presetSessionId":A10}:void 0)}catch(F10){return this["say"]("triage: could not start a turn: "+F10["message"]),{"ok":false,"reason":"failed",...b10["sessionKey"]?{"sessionKey":b10["sessionKey"]}:{}}}return HTe(E5["sessionKey"],{"thinkingOff":!!b10["thinkingOff"]}),E5["sessionKey"]!==B2&&(k5["background"]?.(E5["sessionKey"],true),this["live"]["add"](E5["sessionKey"]),this["persist"]()),this["thinker"]["own"]["add"](E5["sessionKey"]),this["thinker"]["noteSpend"](E5["sessionKey"],b10["estimate"]),await new Promise(G10=>{let H10=setTimeout(()=>{this["waits"]["delete"](E5["sessionKey"]),k5["stop"]?.(E5["sessionKey"]),G10({"ok":false,"reason":"timeout","sessionKey":E5["sessionKey"]})},j10);H10["unref"]?.(),this["waits"]["set"](E5["sessionKey"],{"taskId":E5["taskId"],"resolve":G10,"timer":H10,"model":b10["model"],"pay":n10["thinkPay"]})})}["release"](a10){Q7e(a10),this["thinker"]["own"]["delete"](a10),this["live"]["delete"](a10);let b10=this["host"]();(b10?.["discard"]?.(a10)??Promise["resolve"]())["then"](()=>(b10?.["background"]?.(a10,false),this["persist"]()))}';
  const dynTitlePatched =
    'async["nameSession"](a10,b10={}){let _tc=globalThis["__kitsuneTitleConfig"];if(_tc&&_tc["enabled"]===false)return{"ok":false,"reason":"off","retry":false};let c10=this["estimate"](b10["model"]||"",a10["length"],0,V1d),d10=await this["runTurn"]({"uid":"","readerName":"","prompt":a10,"sessionKey":null,...b10["agent"]?{"agent":b10["agent"]}:{},"model":b10["model"]||"",...b10["effort"]?{"effort":b10["effort"]}:{},"estimate":c10,"thinkingOff":true},"session title",z1d);return d10["sessionKey"]&&this["release"](d10["sessionKey"]),d10}async["runTurn"](b10,g4,j10){let _isT=g4==="session title",_tc=_isT?globalThis["__kitsuneTitleConfig"]:null;if(_isT&&_tc&&_tc["enabled"]===false)return{"ok":false,"reason":"off","retry":false};let k5=this["host"]();if(!k5)return{"ok":false,"reason":"no_agent",..._isT?{"retry":false}:{}};let n10=this["store"]["settings"](),v10="",_m=b10["model"]||null,_ef=b10["effort"]||null,_pay=n10["thinkPay"],y4;if(_isT){let _ca=typeof _tc?.["agentId"]=="string"?_tc["agentId"]["trim"]():"",_cm=typeof _tc?.["modelId"]=="string"?_tc["modelId"]["trim"]():"";if(b10["sessionKey"])v10=Y1d(b10["sessionKey"]);else if(_ca&&k5["runnable"](_ca))v10=_ca;else{let _q=this["thinker"]["engine"]("account");v10="unable"in _q?"":_q["agent"]}if(!v10||!k5["runnable"](v10))return{"ok":false,"reason":"no_agent","retry":false};if(_cm&&_ca&&_ca===v10){_m=_cm,_ef=b10["agent"]===v10&&b10["model"]===_cm?b10["effort"]||null:null}else{let _okM=false;if(_m){if(b10["agent"])_okM=b10["agent"]===v10;else{let _kn=typeof y5r=="function"?y5r(v10):[];_okM=_kn["length"]>0?_kn["includes"](_m):!(v10!=="claude"&&/^claude-/i["test"](_m))&&!(v10==="claude"&&/^gemini-/i["test"](_m))}}if(!_okM){if(v10==="antigravity"&&typeof Nx=="function"&&!Nx()&&typeof cU=="function"){try{await cU(v10)}catch{}}_m=typeof CUe=="function"&&CUe(v10,"account")?null:(typeof EUe=="function"?EUe(v10,"light"):null)||null,_ef=null}}_pay="account",y4={"route":"local","says":"this computer\'s own agent login"}}else{let q5=this["thinker"]["engine"](n10["thinkPay"]);if(!b10["sessionKey"]&&"unable"in q5)return{"ok":false,"reason":"no_agent"};v10=b10["sessionKey"]?Y1d(b10["sessionKey"]):"unable"in q5?"":q5["agent"];if(!v10||!k5["runnable"](v10))return{"ok":false,"reason":"no_agent"}}let x5=(_isT?"title":"triage")+"-"+(0,IVr["randomUUID"])();if(!_isT){y4=await this["thinker"]["payment"](n10["thinkPay"],x5);if("refused"in y4)return this["say"]("triage: \\u540E\\u53F0\\u5224\\u65AD\\u989D\\u5EA6\\u6765\\u6E90 "+n10["thinkPay"]+" refused: "+y4["refused"]),{"ok":false,"reason":"refused"}}let z6=!b10["sessionKey"],A10=z6?(0,IVr["randomUUID"])():null,B2=A10?v10+":"+A10:b10["sessionKey"];HTe(B2,{"thinkingOff":!!b10["thinkingOff"]}),k5["background"]?.(B2,true),_isT&&k5["oneShotSessions"]?.["add"]?.(B2),z6&&(this["live"]["add"](B2),this["persist"]());let D2=GG[g4]??g4,E5;try{E5=await k5["prompt"]({"origin":"agent","clientRef":x5,"prompt":""+Tb+g4+"\\n\\n"+b10["prompt"],"naming":{"title":""+Tb+D2+(b10["readerName"]?" \\xB7 "+b10["readerName"]:"")},..._isT?{}:{"author":HY},"agent":v10,"model":_m||null,..._ef?{"effort":_ef}:{},"route":y4["route"],...y4["userToken"]?{"userToken":y4["userToken"]}:{},...y4["spaceCreditOnly"]?{"spaceCreditOnly":true}:{},...b10["sessionKey"]?{"sessionKey":b10["sessionKey"]}:{},"workdir":this["workdir"](k5)},A10?{"presetSessionId":A10}:void 0)}catch(F10){return z6&&(this["live"]["delete"](B2),this["persist"](),k5["background"]?.(B2,false),_isT&&k5["oneShotSessions"]?.["delete"]?.(B2)),this["say"]("triage: could not start a turn: "+F10["message"]),{"ok":false,"reason":"failed",...b10["sessionKey"]?{"sessionKey":b10["sessionKey"]}:{}}}return HTe(E5["sessionKey"],{"thinkingOff":!!b10["thinkingOff"]}),E5["sessionKey"]!==B2&&(k5["background"]?.(E5["sessionKey"],true),_isT&&(k5["oneShotSessions"]?.["add"]?.(E5["sessionKey"]),k5["oneShotSessions"]?.["delete"]?.(B2)),this["live"]["add"](E5["sessionKey"]),this["persist"]()),_isT&&E5["taskId"]&&k5["noteOrigin"]?.(E5["sessionKey"],E5["taskId"],{"kind":"title","authorRole":"system"}),this["thinker"]["own"]["add"](E5["sessionKey"]),this["thinker"]["noteSpend"](E5["sessionKey"],b10["estimate"]),await new Promise(G10=>{let H10=setTimeout(()=>{this["waits"]["delete"](E5["sessionKey"]),k5["stop"]?.(E5["sessionKey"]),G10({"ok":false,"reason":"timeout","sessionKey":E5["sessionKey"]})},j10);H10["unref"]?.(),this["waits"]["set"](E5["sessionKey"],{"taskId":E5["taskId"],"resolve":G10,"timer":H10,"model":_m||"","pay":_pay})})}["release"](a10){Q7e(a10),this["thinker"]["own"]["delete"](a10),this["live"]["delete"](a10);let b10=this["host"]();(b10?.["discard"]?.(a10)??Promise["resolve"]())["then"](()=>(b10?.["background"]?.(a10,false),b10?.["oneShotSessions"]?.["delete"]?.(a10),this["persist"]()))}';
  r = replaceAnchor(
    src,
    'dyn.nameSession/runTurn/release local-only title config & silent execution',
    dynTitleOld,
    dynTitlePatched,
    (s) => s.includes(dynTitlePatched),
  );
  src = r.src;
  report.dynTitleLocalSilent = r.status;

  const a1aOld =
    'function A1a(b10,c10={}){let d10=c10["settleMs"]??5e3,f10=0,g4=[],h10=async()=>(f10>=2&&await new Promise(k5=>g4["push"](k5)),f10+=1,()=>{f10-=1,g4["shift"]()?.()}),j10=()=>!b10["overSpaceBudget"]();return{"ready":()=>j10()&&"model"in b10["pick"](),"complete":async k5=>{let m10=await h10();try{if(!j10())return{"ok":false,"reason":"refused","retry":false};let p10=b10["pick"]();if(!("model"in p10))return{"ok":false,"reason":p10["unable"]==="refused"?"refused":"no_agent","retry":false};if(p10["agent"]!=="claude"&&d10>0&&(await new Promise(v10=>setTimeout(v10,d10)["unref"]?.()),p10=b10["pick"](),!("model"in p10)))return{"ok":false,"reason":p10["unable"]==="refused"?"refused":"no_agent","retry":false};let q5=await b10["nameSession"](k5,p10);return q5["ok"]?{"ok":true,"reply":q5["text"]}:{"ok":false,"reason":q5["reason"],"retry":q5["reason"]==="timeout"||q5["reason"]==="failed"}}finally{m10()}}}}';
  const a1aPatched =
    'function A1a(b10,c10={}){let d10=c10["settleMs"]??5e3,f10=0,g4=[],h10=async()=>(f10>=2&&await new Promise(k5=>g4["push"](k5)),f10+=1,()=>{f10-=1,g4["shift"]()?.()}),j10=()=>!b10["overSpaceBudget"](),_pt=()=>{let _tc=globalThis["__kitsuneTitleConfig"];if(_tc&&_tc["enabled"]===false)return{"unable":"off"};let _h=b10["host"]?.();if(!_h)return{"unable":"no_agent"};let _ca=typeof _tc?.["agentId"]=="string"?_tc["agentId"]["trim"]():"",_cm=typeof _tc?.["modelId"]=="string"?_tc["modelId"]["trim"]():"";if(_ca&&_h["runnable"]?.(_ca)){let _m=_cm;if(!_m){if(_ca==="antigravity"&&typeof Nx=="function"&&!Nx()){typeof cU=="function"&&cU(_ca);_m=""}else if(typeof CUe=="function"&&CUe(_ca,"account"))_m="";else _m=(typeof EUe=="function"?EUe(_ca,"light"):null)??""}let _ef=_m&&typeof LBa=="function"?LBa(_ca,_m):[],_eq=_ef["includes"]("low")?"low":_ef[0]??null;return{"agent":_ca,"model":_m,..._eq?{"effort":_eq}:{}}}let _e=b10["thinker"]?.["engine"]?.("account");if(!_e||"unable"in _e||!_e["agent"]||!_h["runnable"]?.(_e["agent"]))return{"unable":"no_agent"};let _ag=_e["agent"];b10["agent"]=_ag;if(_ag==="antigravity"&&typeof Nx=="function"&&!Nx()){typeof cU=="function"&&cU(_ag);return{"agent":_ag,"model":""}}if(typeof CUe=="function"&&CUe(_ag,"account"))return{"agent":_ag,"model":""};let _n=(typeof EUe=="function"?EUe(_ag,"light"):null)??"",_p=_n&&typeof LBa=="function"?LBa(_ag,_n):[],_q=_p["includes"]("low")?"low":_p[0]??null;return{"agent":_ag,"model":_n,..._q?{"effort":_q}:{}}};return{"ready":()=>{let _tc=globalThis["__kitsuneTitleConfig"];if(_tc&&_tc["enabled"]===false)return false;return j10()&&"model"in _pt()},"complete":async k5=>{let _tc0=globalThis["__kitsuneTitleConfig"];if(_tc0&&_tc0["enabled"]===false)return{"ok":false,"reason":"off","retry":false};let m10=await h10();try{let _tc1=globalThis["__kitsuneTitleConfig"];if(_tc1&&_tc1["enabled"]===false)return{"ok":false,"reason":"off","retry":false};if(!j10())return{"ok":false,"reason":"refused","retry":false};let p10=_pt();if(!("model"in p10))return{"ok":false,"reason":p10["unable"]==="off"?"off":p10["unable"]==="refused"?"refused":"no_agent","retry":false};if(p10["agent"]==="antigravity"&&!p10["model"]&&d10>0&&(await new Promise(v10=>setTimeout(v10,d10)["unref"]?.()),p10=_pt(),!("model"in p10)))return{"ok":false,"reason":p10["unable"]==="off"?"off":p10["unable"]==="refused"?"refused":"no_agent","retry":false};let q5=await b10["nameSession"](k5,p10);return q5["ok"]?{"ok":true,"reply":q5["text"]}:{"ok":false,"reason":q5["reason"],"retry":q5["retry"]===false?false:q5["reason"]==="timeout"||q5["reason"]==="failed"}}finally{m10()}}}}';
  r = replaceAnchor(
    src,
    'A1a rqt title harness local config & picker',
    a1aOld,
    a1aPatched,
    (s) => s.includes(a1aPatched),
  );
  src = r.src;
  report.a1aTitleHarness = r.status;

  // 6s) Fix Vibe install Windows EPERM/EBUSY rename error in liteInstallVibe:
  //     Windows Defender transiently locks freshly extracted runtime/ immediately after
  //     vibe-acp.exe --version probe. Retry rename with backoff (up to 12 tries) and fall
  //     back to recursive cpSync if rename still throws EPERM/EBUSY/EACCES.
  const vibeRenameOld = '    _fs.renameSync(expanded, destination);\n    KB("vibe-acp", destination);';
  const vibeRenamePatched = [
    '    {',
    '      let _moved = false, _lastErr = null;',
    '      for (let _try = 0; _try < 12; _try++) {',
    '        try {',
    '          if (_fs.existsSync(destination)) _fs.rmSync(destination, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });',
    '          _fs.renameSync(expanded, destination);',
    '          _moved = true;',
    '          break;',
    '        } catch (_e) {',
    '          _lastErr = _e;',
    '          if (signal?.aborted) throw new Error("cancelled");',
    '          const _code = _e && _e.code;',
    '          if (_code !== "EPERM" && _code !== "EBUSY" && _code !== "EACCES") throw _e;',
    '          await new Promise(_r => setTimeout(_r, 250 + _try * 100));',
    '        }',
    '      }',
    '      if (!_moved) {',
    '        try {',
    '          if (_fs.existsSync(destination)) _fs.rmSync(destination, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });',
    '          _fs.cpSync(expanded, destination, { recursive: true, force: true });',
    '          _moved = true;',
    '        } catch (_cpErr) {',
    '          throw _lastErr || _cpErr;',
    '        }',
    '      }',
    '    }',
    '    KB("vibe-acp", destination);',
  ].join('\n');
  r = replaceAnchor(
    src,
    'liteInstallVibe Windows EPERM resilient rename',
    vibeRenameOld,
    vibeRenamePatched,
    (s) => s.includes(vibeRenamePatched),
  );
  src = r.src;
  report.vibeInstallEpermRename = r.status;

  // 6t) Fix Vibe missing models (`deepseek-v4-1-flash-1017`, `zai-glm-5-4`, `zai-glm-5-3`,
  //     `zai-glm-5-3-flash`, `codestral-2508`, `mistral-small-2603`, etc.) by merging
  //     canonical `completion_chat: true` non-voxtral models from Mistral `/v1/models`
  //     into `liteVibeQueryModels`, and ensuring non-native selected models are registered
  //     in `VIBE_HOME/config.toml` cleanly before `makeMistralVibeDriver` spawns `vibe-acp`.
  const vibeHelpersOld =
    'function liteVibeModelError(status) { return { status, models: [], current: null }; }\nasync function liteVibeQueryModels(binary, selectedModel) {';
  const vibeHelpersInjected = [
    'function liteVibeModelError(status) { return { status, models: [], current: null }; }',
    'function liteVibeFormatModelLabel(id) {',
    '  const k = String(id || "").trim();',
    '  const low = k.toLowerCase();',
    '  const map = {',
    '    "mistral-large-4": "Mistral Large 4",',
    '    "mistral-large-4-0": "Mistral Large 4",',
    '    "mistral-large-2512": "Mistral Large 2512",',
    '    "mistral-medium-3.5": "Mistral Medium 3.5",',
    '    "mistral-medium-3-5": "Mistral Medium 3.5",',
    '    "mistral-medium-2604": "Mistral Medium 3.5",',
    '    "mistral-medium-latest": "Mistral Medium 3.5",',
    '    "mistral-small-2603": "Mistral Small 2603",',
    '    "mistral-small-latest": "Mistral Small",',
    '    "codestral-2508": "Codestral 2508",',
    '    "deepseek-v4-1-flash-1017": "DeepSeek V4.1 Flash",',
    '    "zai-glm-5-4": "GLM-5.4",',
    '    "zai-glm-5-3": "GLM-5.3",',
    '    "zai-glm-5-3-flash": "GLM-5.3 Flash",',
    '    "zai-glm-5-3-flash-vibe-free": "GLM-5.3 Flash (Free)"',
    '  };',
    '  if (map[low]) return map[low];',
    '  if (/^zai-glm-/i.test(k)) {',
    '    const parts = k.slice(8).split("-");',
    '    if (parts.length >= 2 && /^\\d+$/.test(parts[0]) && /^\\d+$/.test(parts[1])) {',
    '      const tail = parts.slice(2).map(p => p ? p[0].toUpperCase() + p.slice(1) : "").join(" ");',
    '      return "GLM-" + parts[0] + "." + parts[1] + (tail ? " " + tail : "");',
    '    }',
    '  }',
    '  const ds = /^deepseek-v(\\d+)-(\\d+)(?:-([a-z]+))?/i.exec(k);',
    '  if (ds) return "DeepSeek V" + ds[1] + "." + ds[2] + (ds[3] ? " " + ds[3][0].toUpperCase() + ds[3].slice(1) : "");',
    '  if (/^(?:mistral|codestral|devstral|magistral|ministral|pixtral)/i.test(k)) {',
    '    return k.split("-").map(p => /^\\d/.test(p) ? p : (p ? p[0].toUpperCase() + p.slice(1) : "")).join(" ");',
    '  }',
    '  return k;',
    '}',
    'function liteVibeReadKeyAndBaseFromEnv(env) {',
    '  const _fs = require("node:fs"), _p = require("node:path");',
    '  const rawHome = typeof env?.VIBE_HOME === "string" ? env.VIBE_HOME : "";',
    '  const vibeDir = typeof liteStripWinLongPath === "function" ? liteStripWinLongPath(rawHome) : rawHome;',
    '  let apiKey = typeof env?.MISTRAL_API_KEY === "string" && env.MISTRAL_API_KEY.trim() ? env.MISTRAL_API_KEY.trim() : "";',
    '  if (!apiKey && vibeDir) {',
    '    try {',
    '      const txt = _fs.readFileSync(_p.join(vibeDir, ".env"), "utf8");',
    '      const m = /^\\s*(?:export\\s+)?MISTRAL_API_KEY\\s*=\\s*(.+?)\\s*$/m.exec(txt);',
    '      if (m) apiKey = m[1].replace(/^["\']|["\']$/g, "").trim();',
    '    } catch {}',
    '  }',
    '  let apiBase = "https://api.mistral.ai";',
    '  if (vibeDir) {',
    '    try {',
    '      const raw = JSON.parse(_fs.readFileSync(_p.join(vibeDir, "whoami_cache.json"), "utf8"));',
    '      let bestStamp = -1;',
    '      for (const entry of Object.values(raw || {})) {',
    '        const b = typeof entry?.payload?.api_base === "string" ? entry.payload.api_base.trim().replace(/\\/+$/, "") : "";',
    '        const st = Number(entry?.stored_at_timestamp) || 0;',
    '        if (/^https?:\\/\\/[^/\\s]+/i.test(b) && st >= bestStamp) {',
    '          bestStamp = st;',
    '          apiBase = b.replace(/\\/v1$/i, "");',
    '        }',
    '      }',
    '    } catch {}',
    '  }',
    '  return { apiKey, apiBase, vibeDir };',
    '}',
    'function liteVibeParseMistralModelsPayload(payload) {',
    '  const nonChat = /^(?:voxtral|mistral-embed|codestral-embed|mistral-moderation|mistral-ocr|mistral-tts|mistral-transcribe)/i;',
    '  const list = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload) ? payload : [];',
    '  const byCanon = new Map();',
    '  let order = 0;',
    '  for (const item of list) {',
    '    if (!item || typeof item !== "object") continue;',
    '    const id = typeof item.id === "string" ? item.id.trim() : "";',
    '    if (!id || /[\\x00-\\x1f]/.test(id) || nonChat.test(id)) continue;',
    '    const caps = item.capabilities && typeof item.capabilities === "object" ? item.capabilities : null;',
    '    if (caps ? caps.completion_chat !== true : /embed|moderation|ocr|transcribe|tts|whisper|audio/i.test(id)) continue;',
    '    const rawName = typeof item.name === "string" ? item.name.trim() : "";',
    '    const canon = rawName && !nonChat.test(rawName) ? rawName : id;',
    '    const isCanon = id === canon;',
    '    const prev = byCanon.get(canon);',
    '    if (!prev) byCanon.set(canon, { item, isCanon, order: order++ });',
    '    else if (isCanon && !prev.isCanon) byCanon.set(canon, { item, isCanon: true, order: prev.order });',
    '  }',
    '  const out = [];',
    '  for (const [canon, rec] of [...byCanon.entries()].sort((a, b) => a[1].order - b[1].order)) {',
    '    const id = (typeof rec.item.id === "string" && rec.item.id.trim()) || canon;',
    '    const ctx = typeof rec.item.max_context_length === "number" && rec.item.max_context_length > 0 ? Math.floor(rec.item.max_context_length) : null;',
    '    out.push({ id, label: liteVibeFormatModelLabel(id), ...(ctx ? { contextWindow: ctx } : {}) });',
    '  }',
    '  return out;',
    '}',
    'async function liteVibeFetchMistralApiModels(env) {',
    '  const { apiKey, apiBase, vibeDir } = liteVibeReadKeyAndBaseFromEnv(env);',
    '  let apiModels = [];',
    '  if (apiKey && typeof fetch === "function") {',
    '    const ctrl = new AbortController();',
    '    const timer = setTimeout(() => ctrl.abort(), 5000);',
    '    timer.unref?.();',
    '    try {',
    '      const resp = await fetch(apiBase + "/v1/models", { method: "GET", headers: { "Authorization": "Bearer " + apiKey, "Accept": "application/json" }, signal: ctrl.signal });',
    '      if (resp.ok) apiModels = liteVibeParseMistralModelsPayload(await resp.json());',
    '    } catch {} finally { clearTimeout(timer); }',
    '  }',
    '  let cachedModels = [];',
    '  if (vibeDir) {',
    '    try {',
    '      const _fs = require("node:fs"), _p = require("node:path");',
    '      const raw = JSON.parse(_fs.readFileSync(_p.join(vibeDir, "model_catalog_cache.json"), "utf8"));',
    '      let best = [], bestStamp = -1;',
    '      for (const entry of Object.values(raw || {})) {',
    '        const ms = entry?.payload?.models;',
    '        const st = Number(entry?.stored_at_timestamp) || 0;',
    '        if (Array.isArray(ms) && ms.length && st >= bestStamp) { bestStamp = st; best = ms; }',
    '      }',
    '      for (const m of best) {',
    '        const id = typeof m?.id === "string" ? m.id.trim() : "";',
    '        if (!id || /^(?:voxtral|mistral-embed)/i.test(id)) continue;',
    '        if (m.capabilities && m.capabilities.completion_chat === false) continue;',
    '        cachedModels.push({ id, label: (typeof m.label === "string" && m.label.trim()) || liteVibeFormatModelLabel(id), ...(typeof m.max_context_length === "number" && m.max_context_length > 0 ? { contextWindow: Math.floor(m.max_context_length) } : {}) });',
    '      }',
    '    } catch {}',
    '  }',
    '  return liteVibeMergeModels(apiModels, cachedModels);',
    '}',
    'function liteVibeMergeModels(baseModels, extraModels) {',
    '  const out = [];',
    '  const byId = new Map();',
    '  for (const m of Array.isArray(baseModels) ? baseModels : []) {',
    '    if (!m || typeof m.id !== "string" || !m.id.trim() || byId.has(m.id)) continue;',
    '    const copy = { ...m };',
    '    byId.set(copy.id, copy);',
    '    out.push(copy);',
    '  }',
    '  for (const m of Array.isArray(extraModels) ? extraModels : []) {',
    '    if (!m || typeof m.id !== "string" || !m.id.trim()) continue;',
    '    const prev = byId.get(m.id);',
    '    if (!prev) {',
    '      const copy = { ...m };',
    '      byId.set(copy.id, copy);',
    '      out.push(copy);',
    '    } else {',
    '      if ((!prev.label || prev.label === prev.id) && m.label && m.label !== m.id) prev.label = m.label;',
    '      if (!prev.contextWindow && m.contextWindow) prev.contextWindow = m.contextWindow;',
    '    }',
    '  }',
    '  return out;',
    '}',
    'function liteVibeEnsureModelInConfig(vibeHomeRaw, modelId) {',
    '  try {',
    '    const id = typeof modelId === "string" ? modelId.trim() : "";',
    '    if (!id || !/^[A-Za-z0-9._:-]{1,160}$/.test(id)) return false;',
    '    if (typeof liteVibeCache !== "undefined" && liteVibeCache?._nativeIds?.has?.(id)) return false;',
    '    const rawDir = typeof vibeHomeRaw === "string" ? vibeHomeRaw : "";',
    '    const dir = typeof liteStripWinLongPath === "function" ? liteStripWinLongPath(rawDir) : rawDir;',
    '    if (!dir) return false;',
    '    const _fs = require("node:fs"), _p = require("node:path");',
    '    const cfgPath = _p.join(dir, "config.toml");',
    '    let prev = "";',
    '    try { if (_fs.existsSync(cfgPath)) prev = _fs.readFileSync(cfgPath, "utf8"); } catch {}',
    '    const esc = id.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&");',
    '    if (new RegExp("^\\\\s*(?:alias|name)\\\\s*=\\\\s*[\\"\']" + esc + "[\\"\']\\\\s*$", "m").test(prev)) return false;',
    '    _fs.mkdirSync(dir, { recursive: true });',
    '    const block = "\\n[[models]]\\nname = \\"" + id + "\\"\\nprovider = \\"mistral\\"\\nalias = \\"" + id + "\\"\\n";',
    '    const next = prev ? (prev.endsWith("\\n") ? prev + block : prev + "\\n" + block) : block.trimStart();',
    '    const tmp = cfgPath + "." + process.pid + ".tmp";',
    '    _fs.writeFileSync(tmp, next, "utf8");',
    '    try { _fs.renameSync(tmp, cfgPath); } catch { _fs.copyFileSync(tmp, cfgPath); try { _fs.rmSync(tmp, { force: true }); } catch {} }',
    '    return true;',
    '  } catch { return false; }',
    '}',
    'async function liteVibeQueryModels(binary, selectedModel) {',
  ].join('\n');
  r = replaceAnchor(
    src,
    'Vibe Mistral /v1/models discovery & config.toml helpers',
    vibeHelpersOld,
    vibeHelpersInjected,
    (s) => s.includes('function liteVibeFetchMistralApiModels('),
  );
  src = r.src;
  report.vibeModelHelpers = r.status;

  const vibeQueryMergeOld =
    '    if (!menu?.models.length) return liteVibeModelError("empty");\n    return { ...menu, status: "ready", modes: mode?.models ?? [], currentMode: mode?.current ?? null, thinking: thinking?.models ?? [], currentThinking: thinking?.current ?? null };';
  const vibeQueryMergePatched = [
    '    const _baseModels = Array.isArray(menu?.models) ? menu.models : [];',
    '    const _nativeIds = new Set(_baseModels.map(m => m.id));',
    '    let _mergedModels = _baseModels;',
    '    if (!selectedModel) {',
    '      const _apiModels = await liteVibeFetchMistralApiModels(env).catch(() => []);',
    '      if (_apiModels.length) _mergedModels = liteVibeMergeModels(_baseModels, _apiModels);',
    '    }',
    '    if (!_mergedModels.length) return liteVibeModelError("empty");',
    '    const _current = menu?.current || _mergedModels[0]?.id || null;',
    '    if (liteVibeCache) liteVibeCache._nativeIds = _nativeIds;',
    '    return { configId: menu?.configId ?? "model", models: _mergedModels, current: _current, _nativeIds: [..._nativeIds], status: "ready", modes: mode?.models ?? [], currentMode: mode?.current ?? null, thinking: thinking?.models ?? [], currentThinking: thinking?.current ?? null };',
  ].join('\n');
  r = replaceAnchor(
    src,
    'liteVibeQueryModels merge Mistral /v1/models',
    vibeQueryMergeOld,
    vibeQueryMergePatched,
    (s) => s.includes(vibeQueryMergePatched) || s.includes('liteVibeLastNativeIds = _nativeIds;'),
  );
  src = r.src;
  report.vibeQueryMergeModels = r.status;

  const vibeDriverEnvOld =
    '    _vibeEnv(input){return{...(Cf("https://api.mistral.ai")?.env||{}),...liteVibeActiveEnv(),...(input?.env||{}),...(input?.model?{VIBE_ACTIVE_MODEL:input.model}:{})};}';
  const vibeDriverEnvPatched =
    '    _vibeEnv(input){const _ev={...(Cf("https://api.mistral.ai")?.env||{}),...liteVibeActiveEnv(),...(input?.env||{}),...(input?.model?{VIBE_ACTIVE_MODEL:input.model}:{})};if(input?.model&&typeof liteVibeEnsureModelInConfig==="function")liteVibeEnsureModelInConfig(_ev.VIBE_HOME,input.model);return _ev;}';
  r = replaceAnchor(
    src,
    'makeMistralVibeDriver ensure selected model in config.toml',
    vibeDriverEnvOld,
    vibeDriverEnvPatched,
    (s) => s.includes(vibeDriverEnvPatched) || s.includes('warmMax:liteVibeWarmMax'),
  );
  src = r.src;
  report.vibeDriverEnsureConfig = r.status;

  const vibeApplySelOld =
    '    if (menu && !menu.models.some(r => r.id === value)) throw new Error("Mistral Vibe no longer offers the selected " + kind + ".");';
  const vibeApplySelPatched =
    '    if (kind !== "model" && menu && !menu.models.some(r => r.id === value)) throw new Error("Mistral Vibe no longer offers the selected " + kind + ".");';
  r = replaceAnchor(
    src,
    'liteVibeApplySelection allow merged Mistral model selection',
    vibeApplySelOld,
    vibeApplySelPatched,
    (s) => s.includes(vibeApplySelPatched) || s.includes('liteVibeOpenSelection'),
  );
  src = r.src;
  report.vibeApplySelectionRelaxModel = r.status;

  // 6u) Cross-Agent Model Sharing virtual providers/profiles/credentials + Claude/DSH BYOK
  //     hardening + critical Mistral protocol fixes in NMt (Anthropic<->Chat) and F6s (Responses<->Chat):
  //     - Hook Hi(), Js(), ji(), Pl(), dc(), oTt() to serve `globalThis.__kitsuneModelShares`
  //     - Hook router onAccountsChanged & expose `globalThis.__kitsuneBroadcastCatalogs`
  //     - Clear `CLAUDE_CODE_OAUTH_TOKEN` in Claude BYOK `$8s`
  //     - Bridge `dsh` via NMt/UMt in `_Ll` and `w9l`
  //     - Extract list-shaped `delta.content` / `message.content` (`text` + `thinking`) in NMt & F6s
  //     - Strip `stream_options`/`seed`/`user`/invalid `reasoning_effort`/`reasoning_content`/`cache_control`
  //       and deterministically map `tool_call_id` <-> `[A-Za-z0-9]{9}` for `mistral.ai` upstreams
  const hiJsOld =
    'function Hi(){let a10=Dc()["providers"]||{};return Object["values"](a10)["sort"]((b10,c10)=>b10["createdAt"]["localeCompare"](c10["createdAt"]))}function Js(a10){return Dc()["providers"]?.[a10]||null}';
  const hiJsPatched =
    'function Hi(){let a10=Dc()["providers"]||{},_sp=globalThis["__kitsuneModelShares"]?.["providers"],_base=Object["values"](a10)["sort"]((b10,c10)=>b10["createdAt"]["localeCompare"](c10["createdAt"]));return Array["isArray"](_sp)&&_sp["length"]?[..._base,..._sp]:_base}function Js(a10){let _p=Dc()["providers"]?.[a10];if(_p)return _p;let _sp=globalThis["__kitsuneModelShares"]?.["providers"];return Array["isArray"](_sp)?_sp["find"](b10=>b10["id"]===a10)||null:null}';
  r = replaceAnchor(
    src,
    'virtual share providers in Hi/Js',
    hiJsOld,
    hiJsPatched,
    (s) => s.includes(hiJsPatched),
  );
  src = r.src;
  report.shareVirtualProviders = r.status;

  const jiPlOld =
    'function ji(){let a10=Dc();return[...Object["values"](a10["profiles"]||{})["sort"]((b10,c10)=>b10["createdAt"]["localeCompare"](c10["createdAt"])),...iFl(a10)]}function Pl(b10){let c10=Dc(),d10=c10["profiles"]?.[b10];if(d10)return d10;let f10=c10["liveAliases"]?.[b10]??b10,g4=pie(f10);if(g4){let k5=c10["providers"]?.[g4["providerId"]];return k5?.["live"]==="listed"?KUs(k5,g4["modelId"]):null}let h10=MSe(f10),j10=h10?rFl(c10):null;return j10&&h10?jUs(j10,h10):null}';
  const jiPlPatched =
    'function ji(){let a10=Dc(),_sp=globalThis["__kitsuneModelShares"]?.["profiles"];return[...Object["values"](a10["profiles"]||{})["sort"]((b10,c10)=>b10["createdAt"]["localeCompare"](c10["createdAt"])),...iFl(a10),...Array["isArray"](_sp)?_sp:[]]}function Pl(b10){let c10=Dc(),d10=c10["profiles"]?.[b10];if(d10)return d10;let _sp=globalThis["__kitsuneModelShares"]?.["profiles"];if(Array["isArray"](_sp)){let _hit=_sp["find"](p=>p["id"]===b10);if(_hit)return _hit}let f10=c10["liveAliases"]?.[b10]??b10,g4=pie(f10);if(g4){let k5=c10["providers"]?.[g4["providerId"]];return k5?.["live"]==="listed"?KUs(k5,g4["modelId"]):null}let h10=MSe(f10),j10=h10?rFl(c10):null;return j10&&h10?jUs(j10,h10):null}';
  r = replaceAnchor(
    src,
    'virtual share profiles in ji/Pl',
    jiPlOld,
    jiPlPatched,
    (s) => s.includes(jiPlPatched),
  );
  src = r.src;
  report.shareVirtualProfiles = r.status;

  const dcOld =
    'case"vault":throw new Error("This key is held in the space vault; it is used only through the gateway")}}';
  const dcPatched =
    'case"vault":throw new Error("This key is held in the space vault; it is used only through the gateway");case"account-share":{let _fn=globalThis["__kitsuneResolveShareCredential"],_sec=typeof _fn=="function"?_fn(b10["accountId"]):null;if(!_sec)throw new Error("Shared account credential unavailable: "+(b10["accountId"]||"unknown"));return _sec}}}';
  r = replaceAnchor(
    src,
    'live account-share credential hook in dc',
    dcOld,
    dcPatched,
    (s) => s.includes(dcPatched),
  );
  src = r.src;
  report.shareCredentialDc = r.status;

  const oTtOld = 'case"vault":return"vault:\\u2026"+a10["tail"]}}';
  const oTtPatched =
    'case"vault":return"vault:\\u2026"+a10["tail"];case"account-share":return"shared:"+(a10["accountId"]||"account")}}';
  r = replaceAnchor(
    src,
    'account-share credential summary in oTt',
    oTtOld,
    oTtPatched,
    (s) => s.includes(oTtPatched),
  );
  src = r.src;
  report.shareCredentialSummaryOTt = r.status;

  const routerBroadcastOld =
    'b10["onAccountsChanged"](()=>{try{Lre["clear"]()}catch{}try{if(typeof liteVibeInvalidateModels==="function")liteVibeInvalidateModels()}catch{}void this["fanAccounts"]();void Ika(this["host"],[...this["clients"]["values"]()],["vibe",...Object["keys"](kf)])}),xH((N2,P2)=>{(P2["includes"]("macosAllowedApps")||P2["includes"]("windowsAllowedApps"))&&this["fanComputerUse"]()}),b10["onRelay"](N2=>this["fanRelay"](N2)),Cka(this["clients"],b10),';
  const routerBroadcastPatched =
    'b10["onAccountsChanged"](()=>{try{Lre["clear"]()}catch{}try{if(typeof liteVibeInvalidateModels==="function")liteVibeInvalidateModels()}catch{}try{globalThis["__kitsuneOnAccountsChanged"]?.()}catch{}void this["fanAccounts"]();void Ika(this["host"],[...this["clients"]["values"]()],["vibe",...Object["keys"](kf)])}),xH((N2,P2)=>{(P2["includes"]("macosAllowedApps")||P2["includes"]("windowsAllowedApps"))&&this["fanComputerUse"]()}),b10["onRelay"](N2=>this["fanRelay"](N2)),Cka(this["clients"],b10),(globalThis["__kitsuneBroadcastCatalogs"]=(_ag)=>{let _ls=Array["isArray"](_ag)&&_ag["length"]?_ag:["vibe",...Object["keys"](kf)];void Ika(b10,[...this["clients"]["values"]()],_ls);this["forEachClient"](_c=>void this["sendModelLayer"](_c))}),';
  r = replaceAnchor(
    src,
    'router catalog broadcast & account-change resync',
    routerBroadcastOld,
    routerBroadcastPatched,
    (s) => s.includes(routerBroadcastPatched),
  );
  src = r.src;
  report.shareRouterBroadcast = r.status;

  const claudeAuthOld =
    'function $8s(a10,b10="unknown"){return b10==="x-api-key"?{"ANTHROPIC_API_KEY":a10,"ANTHROPIC_AUTH_TOKEN":""}:{"ANTHROPIC_AUTH_TOKEN":a10,"ANTHROPIC_API_KEY":""}}';
  const claudeAuthPatched =
    'function $8s(a10,b10="unknown"){return b10==="x-api-key"?{"ANTHROPIC_API_KEY":a10,"ANTHROPIC_AUTH_TOKEN":"","CLAUDE_CODE_OAUTH_TOKEN":""}:{"ANTHROPIC_AUTH_TOKEN":a10,"ANTHROPIC_API_KEY":"","CLAUDE_CODE_OAUTH_TOKEN":""}}';
  r = replaceAnchor(
    src,
    'Claude BYOK $8s clear CLAUDE_CODE_OAUTH_TOKEN',
    claudeAuthOld,
    claudeAuthPatched,
    (s) => s.includes(claudeAuthPatched),
  );
  src = r.src;
  report.claudeByokClearOAuth = r.status;

  const dshWireOld = '"codex":["chat-completions"],"dsh":[],';
  const dshWirePatched = '"codex":["chat-completions"],"dsh":["chat-completions","responses"],';
  r = replaceAnchor(
    src,
    'DSH BYOK bridgeable wires in _Ll',
    dshWireOld,
    dshWirePatched,
    (s) => s.includes(dshWirePatched),
  );
  src = r.src;
  report.dshBridgeWires = r.status;

  const dshAdapterOld =
    'w9l=async(a10,b10,c10)=>{if(!bb("dsh",a10))return{...Yy,"detail":"DeepSeek BYOK needs an Anthropic Messages endpoint; "+a10["name"]+" ("+a10["kind"]+") offers none."};let d10=VF(a10);return{"env":{"DEEPSEEK_BASE_URL":await c10["direct"](d10),"DEEPSEEK_API_KEY":c10["value"]},"argvAppend":[],"modelOverride":b10["modelId"],"detail":"DeepSeek BYOK \\u2192 "+a10["name"]+" / "+b10["modelId"]+" (Messages at "+d10+")"}}';
  const dshAdapterPatched =
    'w9l=async(a10,b10,c10,d10)=>{if(!bb("dsh",a10))return{...Yy,"detail":"DeepSeek BYOK needs an Anthropic Messages, chat/completions or Responses endpoint; "+a10["name"]+" ("+a10["kind"]+") offers none."};if(!oMt(a10)){let f10=aMt(a10),g4=f10==="responses"?await UMt():await NMt(),h10=d10?.["sessionId"]?"/s/"+N0e("dsh",d10["sessionId"]):"";return{"env":{"DEEPSEEK_BASE_URL":"http://127.0.0.1:"+g4+LV()+"/u/"+c10["bridgeToken"](Om(a10))+h10,"DEEPSEEK_API_KEY":c10["value"]},"argvAppend":[],"modelOverride":b10["modelId"],"detail":"DeepSeek BYOK \\u2192 "+a10["name"]+" / "+b10["modelId"]+" via Anthropic\\u2194"+(f10==="responses"?"Responses":"Chat")+" bridge"}}let f10=VF(a10);return{"env":{"DEEPSEEK_BASE_URL":await c10["direct"](f10),"DEEPSEEK_API_KEY":c10["value"]},"argvAppend":[],"modelOverride":b10["modelId"],"detail":"DeepSeek BYOK \\u2192 "+a10["name"]+" / "+b10["modelId"]+" (Messages at "+f10+")"}}';
  r = replaceAnchor(
    src,
    'DSH BYOK adapter w9l Anthropic bridge support',
    dshAdapterOld,
    dshAdapterPatched,
    (s) => s.includes(dshAdapterPatched),
  );
  src = r.src;
  report.dshBridgeAdapter = r.status;

  // Inject Mistral bridge protocol helpers right before S6s (visible to both F6s and NMt)
  const mistralHelpersV122 = [
    'function _kitsuneIsMistralUrl(u){try{let h=new URL(String(u||""))["hostname"]["toLowerCase"]();return h==="mistral.ai"||h["endsWith"](".mistral.ai")}catch{return false}}',
    'function _kitsuneExtractContentParts(c){if(typeof c=="string")return{"text":c,"reasoning":""};if(!Array["isArray"](c))return{"text":"","reasoning":""};let text="",reasoning="";for(let p of c){if(typeof p=="string"){text+=p;continue}if(!p||typeof p!="object")continue;if(p["type"]==="text"&&typeof p["text"]=="string")text+=p["text"];else if(p["type"]==="thinking"){if(typeof p["thinking"]=="string")reasoning+=p["thinking"];else if(Array["isArray"](p["thinking"])){for(let q of p["thinking"]){if(typeof q=="string")reasoning+=q;else if(q&&typeof q=="object"&&typeof q["text"]=="string")reasoning+=q["text"]}}else if(typeof p["text"]=="string")reasoning+=p["text"]}}return{"text":text,"reasoning":reasoning}}',
    'function _kitsuneMistralToolId(raw,origToShort,shortToOrig){let id=typeof raw=="string"?raw:"";if(!id)return id;if(origToShort["has"](id))return origToShort["get"](id);if(/^[A-Za-z0-9]{9}$/["test"](id)&&(!shortToOrig["has"](id)||shortToOrig["get"](id)===id))return origToShort["set"](id,id),shortToOrig["set"](id,id),id;let _al="0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",_cr=require("node:crypto");for(let s=0;s<64;s++){let d=_cr["createHash"]("sha256")["update"](s===0?id:id+"#"+s)["digest"](),o="";for(let i=0;i<9;i++)o+=_al[d[i]%62];if(!shortToOrig["has"](o)||shortToOrig["get"](o)===id)return origToShort["set"](id,o),shortToOrig["set"](o,id),o}return id["replace"](/[^A-Za-z0-9]/g,"")["slice"](0,9)["padEnd"](9,"0")}',
    'function _kitsuneSanitizeMistralBody(url,body){if(!_kitsuneIsMistralUrl(url)||!body||typeof body!="object")return null;delete body["stream_options"];delete body["seed"];delete body["user"];let _m=typeof body["model"]=="string"?body["model"]["trim"]()["toLowerCase"]():"";if("reasoning_effort"in body){let _re=typeof body["reasoning_effort"]=="string"?body["reasoning_effort"]["trim"]()["toLowerCase"]():"";if(!_re||/^(?:mistral-large-2512|codestral|mistral-small|ministral|devstral|open-mistral|pixtral)/["test"](_m))delete body["reasoning_effort"];else if(/^zai-glm-5/["test"](_m)){if(_re==="medium")_re="high";else if(_re==="xhigh")_re="max";if(_re==="low"||_re==="high"||_re==="max")body["reasoning_effort"]=_re;else delete body["reasoning_effort"]}else if(/^deepseek-v4/["test"](_m)){if(_re==="medium")_re="high";else if(_re==="xhigh")_re="max";if(_re==="none"||_re==="low"||_re==="high"||_re==="max")body["reasoning_effort"]=_re;else delete body["reasoning_effort"]}else if(/^mistral-large-4/["test"](_m)){if(_re==="xhigh"||_re==="max")_re="high";if(_re==="low"||_re==="medium"||_re==="high")body["reasoning_effort"]=_re;else delete body["reasoning_effort"]}else if(/^mistral-medium|^mistral-vibe-cli/["test"](_m)){body["reasoning_effort"]=_re==="none"||_re==="off"?"none":"high"}else if(!["none","low","medium","high","max"]["includes"](_re))delete body["reasoning_effort"];else body["reasoning_effort"]=_re}let origToShort=new Map,shortToOrig=new Map,mapId=r=>_kitsuneMistralToolId(r,origToShort,shortToOrig);if(Array["isArray"](body["messages"])){for(let msg of body["messages"]){if(!msg||typeof msg!="object")continue;if("reasoning_content"in msg)delete msg["reasoning_content"];if(Array["isArray"](msg["content"])){for(let pt of msg["content"])if(pt&&typeof pt=="object"&&"cache_control"in pt)delete pt["cache_control"]}if(Array["isArray"](msg["tool_calls"])){for(let tc of msg["tool_calls"])if(tc&&typeof tc=="object"&&typeof tc["id"]=="string"&&tc["id"])tc["id"]=mapId(tc["id"])}if(msg["role"]==="tool"&&typeof msg["tool_call_id"]=="string"&&msg["tool_call_id"])msg["tool_call_id"]=mapId(msg["tool_call_id"])}}if(Array["isArray"](body["tools"])){for(let tl of body["tools"]){if(tl&&typeof tl=="object"&&"cache_control"in tl)delete tl["cache_control"];if(tl&&typeof tl=="object"&&tl["function"]&&typeof tl["function"]=="object"&&"cache_control"in tl["function"])delete tl["function"]["cache_control"]}}return{"origToShort":origToShort,"shortToOrig":shortToOrig}}',
  ].join('');
  const mistralHelpersPatched = [
    'function _kitsuneIsMistralUrl(u){try{let h=new URL(String(u||""))["hostname"]["toLowerCase"]();return h==="mistral.ai"||h["endsWith"](".mistral.ai")}catch{return false}}',
    'function _kitsuneExtractContentParts(c){if(typeof c=="string")return{"text":c,"reasoning":""};if(!Array["isArray"](c))return{"text":"","reasoning":""};let text="",reasoning="";for(let p of c){if(typeof p=="string"){text+=p;continue}if(!p||typeof p!="object")continue;if(p["type"]==="text"&&typeof p["text"]=="string")text+=p["text"];else if(p["type"]==="thinking"){if(typeof p["thinking"]=="string")reasoning+=p["thinking"];else if(Array["isArray"](p["thinking"])){for(let q of p["thinking"]){if(typeof q=="string")reasoning+=q;else if(q&&typeof q=="object"&&typeof q["text"]=="string")reasoning+=q["text"]}}else if(typeof p["text"]=="string")reasoning+=p["text"]}}return{"text":text,"reasoning":reasoning}}',
    'function _kitsuneMistralToolId(raw,origToShort,shortToOrig){let id=typeof raw=="string"?raw:"";if(!id)return id;if(origToShort["has"](id))return origToShort["get"](id);if(/^[A-Za-z0-9]{9}$/["test"](id)&&(!shortToOrig["has"](id)||shortToOrig["get"](id)===id))return origToShort["set"](id,id),shortToOrig["set"](id,id),id;let _al="0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",_cr=require("node:crypto");for(let s=0;s<64;s++){let d=_cr["createHash"]("sha256")["update"](s===0?id:id+"#"+s)["digest"](),o="";for(let i=0;i<9;i++)o+=_al[d[i]%62];if(!shortToOrig["has"](o)||shortToOrig["get"](o)===id)return origToShort["set"](id,o),shortToOrig["set"](o,id),o}return id["replace"](/[^A-Za-z0-9]/g,"")["slice"](0,9)["padEnd"](9,"0")}',
    'function _kitsuneSanitizeMistralBody(url,body){if(!_kitsuneIsMistralUrl(url)||!body||typeof body!="object")return null;delete body["stream_options"];delete body["seed"];delete body["user"];let _m=typeof body["model"]=="string"?body["model"]["trim"]()["toLowerCase"]():"";if("reasoning_effort"in body){let _re=typeof body["reasoning_effort"]=="string"?body["reasoning_effort"]["trim"]()["toLowerCase"]():"";if(!_re||/^(?:mistral-large-2512|codestral|mistral-small|ministral|devstral|open-mistral|pixtral)/["test"](_m))delete body["reasoning_effort"];else if(/^zai-glm-5/["test"](_m)){if(_re==="medium")_re="high";else if(_re==="xhigh")_re="max";if(_re==="low"||_re==="high"||_re==="max")body["reasoning_effort"]=_re;else delete body["reasoning_effort"]}else if(/^deepseek-v4/["test"](_m)){if(_re==="medium")_re="high";else if(_re==="xhigh")_re="max";if(_re==="none"||_re==="low"||_re==="high"||_re==="max")body["reasoning_effort"]=_re;else delete body["reasoning_effort"]}else if(/^mistral-large-4/["test"](_m)){if(_re==="xhigh"||_re==="max")_re="high";if(_re==="low"||_re==="medium"||_re==="high")body["reasoning_effort"]=_re;else delete body["reasoning_effort"]}else if(/^mistral-medium|^mistral-vibe-cli/["test"](_m)){body["reasoning_effort"]=_re==="none"||_re==="off"?"none":"high"}else if(!["none","low","medium","high","max"]["includes"](_re))delete body["reasoning_effort"];else body["reasoning_effort"]=_re}if(body["response_format"]&&typeof body["response_format"]=="object"&&body["response_format"]["type"]==="json_schema"&&!body["response_format"]["json_schema"]&&body["response_format"]["schema"]){let _rf=body["response_format"];body["response_format"]={"type":"json_schema","json_schema":{"name":typeof _rf["name"]=="string"&&_rf["name"]["trim"]()?_rf["name"]["trim"]():"response","schema":_rf["schema"],...typeof _rf["strict"]=="boolean"?{"strict":_rf["strict"]}:{},...typeof _rf["description"]=="string"?{"description":_rf["description"]}:{}}}}let origToShort=new Map,shortToOrig=new Map,mapId=r=>_kitsuneMistralToolId(r,origToShort,shortToOrig);if(Array["isArray"](body["messages"])){for(let msg of body["messages"]){if(!msg||typeof msg!="object")continue;if("reasoning_content"in msg)delete msg["reasoning_content"];if("cache_control"in msg)delete msg["cache_control"];if(Array["isArray"](msg["content"])){for(let _ci=0;_ci<msg["content"]["length"];_ci++){let pt=msg["content"][_ci];if(!pt||typeof pt!="object")continue;if("cache_control"in pt)delete pt["cache_control"];if(pt["type"]==="image_url"&&pt["image_url"]&&typeof pt["image_url"]=="object"){let _iu=pt["image_url"],_rd=typeof _iu["detail"]=="string"?_iu["detail"]["trim"]()["toLowerCase"]():"",_nd=_rd==="original"?"high":_rd==="low"||_rd==="auto"||_rd==="high"?_rd:void 0;pt["image_url"]=_nd?{"url":_iu["url"],"detail":_nd}:{"url":_iu["url"]}}else if(pt["type"]==="input_audio"&&pt["input_audio"]&&typeof pt["input_audio"]=="object"){if(typeof pt["input_audio"]["data"]=="string"&&pt["input_audio"]["data"])pt["input_audio"]=pt["input_audio"]["data"];else{for(let _k of Object["keys"](pt))delete pt[_k];pt["type"]="text";pt["text"]="[audio omitted]"}}}}if(Array["isArray"](msg["tool_calls"])){if(msg["tool_calls"]["length"]===0)delete msg["tool_calls"];else{for(let tc of msg["tool_calls"])if(tc&&typeof tc=="object"&&typeof tc["id"]=="string"&&tc["id"])tc["id"]=mapId(tc["id"])}}let _hasTc=Array["isArray"](msg["tool_calls"])&&msg["tool_calls"]["length"]>0;if(Array["isArray"](msg["content"])&&msg["content"]["length"]===0)msg["content"]=msg["role"]==="assistant"&&_hasTc?null:"";if(msg["role"]==="assistant"){if(!_hasTc&&msg["content"]==null)msg["content"]="";else if(_hasTc&&msg["content"]==="")msg["content"]=null}if(msg["role"]==="tool"){if(msg["content"]==null)msg["content"]="";if(typeof msg["tool_call_id"]=="string"&&msg["tool_call_id"])msg["tool_call_id"]=mapId(msg["tool_call_id"])}}}if(Array["isArray"](body["tools"])){for(let tl of body["tools"]){if(tl&&typeof tl=="object"&&"cache_control"in tl)delete tl["cache_control"];if(tl&&typeof tl=="object"&&tl["function"]&&typeof tl["function"]=="object"&&"cache_control"in tl["function"])delete tl["function"]["cache_control"]}}return{"origToShort":origToShort,"shortToOrig":shortToOrig}}',
    'function _kitsuneCompactErrorText(raw,limit=800){let s=typeof raw=="string"?raw:raw==null?"":String(raw);if(!s)return"";s=s["replace"](/data:([a-zA-Z0-9.+-]+\\/[a-zA-Z0-9.+-]+);base64,[A-Za-z0-9+/=_-]{64,}/g,(_m,_mt)=>"data:"+_mt+";base64,<"+_m["length"]+"b>")["replace"](/[A-Za-z0-9+/=]{256,}/g,_m=>_m["slice"](0,24)+"...<"+_m["length"]+" chars>");return s["length"]>limit?s["slice"](0,limit)+"\\u2026":s}',
  ].join('');
  r = replaceAnyAnchor(
    src,
    'Mistral bridge helpers injection before S6s',
    [mistralHelpersV122 + 'function S6s(b10,j10){', 'function S6s(b10,j10){'],
    mistralHelpersPatched + 'function S6s(b10,j10){',
    (s) => s.includes(mistralHelpersPatched),
  );
  src = r.src;
  report.mistralBridgeHelpers = r.status;

  // 6u-2) Normalize image_url.detail in w6s (F6s OpenAI Responses -> Chat Completions)
  //       so Responses-only detail:"original" maps to "high" and unknown values are omitted
  //       for ALL Chat Completions upstreams (Mistral, OpenAI, DeepSeek, etc.).
  const w6sOld =
    'function w6s(a10){let b10=typeof a10["type"]=="string"?a10["type"]:"";if(b10==="input_image"||b10==="image_url"){let c10=xYl(a10);if(!c10)return"";let d10=typeof a10["detail"]=="string"?a10["detail"]:void 0;return{"type":"image_url","image_url":d10?{"url":c10,"detail":d10}:{"url":c10}}}';
  const w6sPatched =
    'function w6s(a10){let b10=typeof a10["type"]=="string"?a10["type"]:"";if(b10==="input_image"||b10==="image_url"){let c10=xYl(a10);if(!c10)return"";let _rd=typeof a10["detail"]=="string"&&a10["detail"]["trim"]()?a10["detail"]:a10["image_url"]&&typeof a10["image_url"]=="object"&&typeof a10["image_url"]["detail"]=="string"?a10["image_url"]["detail"]:void 0,_nd=_rd?_rd["trim"]()["toLowerCase"]():void 0,d10=_nd==="original"?"high":_nd==="low"||_nd==="auto"||_nd==="high"?_nd:void 0;return{"type":"image_url","image_url":d10?{"url":c10,"detail":d10}:{"url":c10}}}';
  r = replaceAnchor(
    src,
    'F6s w6s image_url detail normalization',
    w6sOld,
    w6sPatched,
    (s) => s.includes(w6sPatched),
  );
  src = r.src;
  report.f6sW6sImageDetail = r.status;

  // 6u-3) Compact base64 blobs in upstream error logging (KYl, zYl, xJl, DJl, CMt, mYl)
  //       while keeping raw response bodies intact for BKn / Q6s / QT classifiers.
  const kYlErrOld = 'loe("upstream "+K6["status"]+": "+T5["slice"](0,300)),q5&&BKn(';
  const kYlErrPatched =
    'loe("upstream "+K6["status"]+": "+(typeof _kitsuneCompactErrorText=="function"?_kitsuneCompactErrorText(T5,800):T5["slice"](0,300))),q5&&BKn(';
  r = replaceAnchor(
    src,
    'KYl compact base64 in upstream error log',
    kYlErrOld,
    kYlErrPatched,
    (s) => s.includes(kYlErrPatched),
  );
  src = r.src;
  report.bridgeCompactErrKYl = r.status;

  const zYlErrOld = 'loe("upstream "+A10["status"]+": "+F10["slice"](0,300)),k5&&BKn(';
  const zYlErrPatched =
    'loe("upstream "+A10["status"]+": "+(typeof _kitsuneCompactErrorText=="function"?_kitsuneCompactErrorText(F10,800):F10["slice"](0,300))),k5&&BKn(';
  r = replaceAnchor(
    src,
    'zYl compact base64 in upstream error log',
    zYlErrOld,
    zYlErrPatched,
    (s) => s.includes(zYlErrPatched),
  );
  src = r.src;
  report.bridgeCompactErrZYl = r.status;

  const xJlErrOld = 'R6e("upstream "+af["status"]+": "+bX["slice"](0,300)),af["status"]>=400?CMt(';
  const xJlErrPatched =
    'R6e("upstream "+af["status"]+": "+(typeof _kitsuneCompactErrorText=="function"?_kitsuneCompactErrorText(bX,800):bX["slice"](0,300))),af["status"]>=400?CMt(';
  r = replaceAnchor(
    src,
    'xJl compact base64 in upstream error log',
    xJlErrOld,
    xJlErrPatched,
    (s) => s.includes(xJlErrPatched),
  );
  src = r.src;
  report.bridgeCompactErrXJl = r.status;

  const dJlErrOld = 'j0e("upstream "+X["status"]+": "+as["slice"](0,300)),X["status"]>=400?CMt(';
  const dJlErrPatched =
    'j0e("upstream "+X["status"]+": "+(typeof _kitsuneCompactErrorText=="function"?_kitsuneCompactErrorText(as,800):as["slice"](0,300))),X["status"]>=400?CMt(';
  r = replaceAnchor(
    src,
    'DJl compact base64 in upstream error log',
    dJlErrOld,
    dJlErrPatched,
    (s) => s.includes(dJlErrPatched),
  );
  src = r.src;
  report.bridgeCompactErrDJl = r.status;

  const cMtErrOld = '"message":"upstream "+c10+": "+f10["slice"](0,500)';
  const cMtErrPatched =
    '"message":"upstream "+c10+": "+(typeof _kitsuneCompactErrorText=="function"?_kitsuneCompactErrorText(f10,500):f10["slice"](0,500))';
  r = replaceAnchor(
    src,
    'CMt compact base64 in client error message',
    cMtErrOld,
    cMtErrPatched,
    (s) => s.includes(cMtErrPatched),
  );
  src = r.src;
  report.bridgeCompactErrCMt = r.status;

  const mYlErrOld =
    'let j10=h10["replace"](/\\s+/g," ")["trim"]();return{"kind":g4,"detail":j10["length"]>o6s?j10["slice"](0,o6s)+"\\u2026":j10}}';
  const mYlErrPatched =
    'let j10=h10["replace"](/\\s+/g," ")["trim"]();return{"kind":g4,"detail":typeof _kitsuneCompactErrorText=="function"?_kitsuneCompactErrorText(j10,o6s):j10["length"]>o6s?j10["slice"](0,o6s)+"\\u2026":j10}}';
  r = replaceAnchor(
    src,
    'mYl compact base64 in classifier diagnostic detail',
    mYlErrOld,
    mYlErrPatched,
    (s) => s.includes(mYlErrPatched),
  );
  src = r.src;
  report.bridgeCompactErrMYl = r.status;

  // Wire Mistral fixes into NMt (Anthropic Messages <-> OpenAI Chat): xJl & _Jl
  const xJlReqOld = 'ad=YF(k5,i8s(v10,J9,Q5===null?void 0:(bV,bX)=>e8s(Q5,bV,bX)),U0e),ae=SJl(k5);';
  const xJlReqPatched =
    'ad=YF(k5,i8s(v10,J9,Q5===null?void 0:(bV,bX)=>e8s(Q5,bV,bX)),U0e),ae=SJl(k5);let _mMap=_kitsuneSanitizeMistralBody(ae,ad);';
  r = replaceAnchor(
    src,
    'NMt xJl Mistral request sanitize',
    xJlReqOld,
    xJlReqPatched,
    (s) => s.includes(xJlReqPatched),
  );
  src = r.src;
  report.nmtXJlSanitize = r.status;

  const xJlNonStreamOld =
    'let bZ=await af["json"]()["catch"](()=>null),ca="",ce=_Jl(bZ,ad["model"],cg=>{ca+=cg,ak?.(cg)});';
  const xJlNonStreamPatched =
    'let bZ=await af["json"]()["catch"](()=>null),ca="",ce=_Jl(bZ,ad["model"],cg=>{ca+=cg,ak?.(cg)},_mMap);';
  r = replaceAnchor(
    src,
    'NMt xJl pass Mistral tool_call_id map to _Jl',
    xJlNonStreamOld,
    xJlNonStreamPatched,
    (s) => s.includes(xJlNonStreamPatched),
  );
  src = r.src;
  report.nmtXJlNonStreamMap = r.status;

  const xJlDeltaOld =
    'let cz=cy["delta"]||{};if(bq(d8s(cz)),typeof cz["content"]=="string"&&cz["content"]){let cM=bh["push"](cz["content"]);bq(cM["reasoning"]),bu(cM["content"])}';
  const xJlDeltaPatched =
    'let cz=cy["delta"]||{};bq(d8s(cz));{let _cp=_kitsuneExtractContentParts(cz["content"]);if(_cp["reasoning"])bq(_cp["reasoning"]);if(_cp["text"]){let cM=bh["push"](_cp["text"]);bq(cM["reasoning"]),bu(cM["content"])}}';
  r = replaceAnchor(
    src,
    'NMt xJl array delta.content extraction',
    xJlDeltaOld,
    xJlDeltaPatched,
    (s) => s.includes(xJlDeltaPatched),
  );
  src = r.src;
  report.nmtXJlArrayContent = r.status;

  const xJlSlotsOld =
    'for(let di of aE["slots"])al("content_block_start",{"index":bM,"content_block":{"type":"tool_use","id":di["id"],"name":di["name"],"input":{}}}),';
  const xJlSlotsPatched =
    'for(let di of aE["slots"])al("content_block_start",{"index":bM,"content_block":{"type":"tool_use","id":_mMap?.["shortToOrig"]?.["get"](di["id"])||di["id"],"name":di["name"],"input":{}}}),';
  r = replaceAnchor(
    src,
    'NMt xJl map back Mistral tool_call_id on stream',
    xJlSlotsOld,
    xJlSlotsPatched,
    (s) => s.includes(xJlSlotsPatched),
  );
  src = r.src;
  report.nmtXJlToolIdMapBack = r.status;

  const _JlSigOld = 'function _Jl(b10,f10,g4=()=>{}){';
  const _JlSigPatched = 'function _Jl(b10,f10,g4=()=>{},_mMap=null){';
  r = replaceAnchor(
    src,
    'NMt _Jl signature accept Mistral map',
    _JlSigOld,
    _JlSigPatched,
    (s) => s.includes(_JlSigPatched),
  );
  src = r.src;
  report.nmt_JlSig = r.status;

  const _JlContentOld =
    'if(g4(d8s(k5)),typeof k5["content"]=="string"&&k5["content"]){let x5=T6s(k5["content"]);g4(x5["reasoning"]),x5["content"]&&m10["push"]({"type":"text","text":x5["content"]})}';
  const _JlContentPatched =
    'g4(d8s(k5));{let _cp=_kitsuneExtractContentParts(k5["content"]);if(_cp["reasoning"])g4(_cp["reasoning"]);if(_cp["text"]){let x5=T6s(_cp["text"]);g4(x5["reasoning"]),x5["content"]&&m10["push"]({"type":"text","text":x5["content"]})}}';
  r = replaceAnchor(
    src,
    'NMt _Jl array message.content extraction',
    _JlContentOld,
    _JlContentPatched,
    (s) => s.includes(_JlContentPatched),
  );
  src = r.src;
  report.nmt_JlArrayContent = r.status;

  const _JlToolOld =
    'm10["push"]({"type":"tool_use","id":typeof z6["id"]=="string"&&z6["id"]?z6["id"]:DMt("toolu"),"name":typeof z6["function"]?.["name"]=="string"?z6["function"]["name"]:"","input":A10})';
  const _JlToolPatched =
    'm10["push"]({"type":"tool_use","id":typeof z6["id"]=="string"&&z6["id"]?_mMap?.["shortToOrig"]?.["get"](z6["id"])||z6["id"]:DMt("toolu"),"name":typeof z6["function"]?.["name"]=="string"?z6["function"]["name"]:"","input":A10})';
  r = replaceAnchor(
    src,
    'NMt _Jl map back Mistral tool_call_id',
    _JlToolOld,
    _JlToolPatched,
    (s) => s.includes(_JlToolPatched),
  );
  src = r.src;
  report.nmt_JlToolIdMapBack = r.status;

  // Wire Mistral fixes into F6s (OpenAI Responses <-> OpenAI Chat): KYl & IMt
  const kYlReqOld =
    'let z6=k5?.["model"],B2=YF(j10,S6s(k5,{"effortLadder":RSe(typeof z6=="string"?z6:null)}),aoe),D2=E6s(k5),F10=VYl(j10);';
  const kYlReqPatched =
    'let z6=k5?.["model"],B2=YF(j10,S6s(k5,{"effortLadder":RSe(typeof z6=="string"?z6:null)}),aoe),D2=E6s(k5),F10=VYl(j10),_mMap=_kitsuneSanitizeMistralBody(F10,B2);';
  r = replaceAnchor(
    src,
    'F6s KYl Mistral request sanitize',
    kYlReqOld,
    kYlReqPatched,
    (s) => s.includes(kYlReqPatched),
  );
  src = r.src;
  report.f6sKYlSanitize = r.status;

  const kYlIMtOld = 'let M2=new IMt(B2["model"],{"id":N6s,"freeformTools":D2}),';
  const kYlIMtPatched =
    'let M2=new IMt(B2["model"],{"id":N6s,"freeformTools":D2,..._mMap?{"mapToolId":_id=>_mMap["shortToOrig"]["get"](_id)||_id}:{}}),';
  r = replaceAnchor(
    src,
    'F6s KYl pass Mistral tool_call_id mapper to IMt',
    kYlIMtOld,
    kYlIMtPatched,
    (s) => s.includes(kYlIMtPatched),
  );
  src = r.src;
  report.f6sKYlMapToolId = r.status;

  const imtConsumeOld =
    'if(this["emitReasoning"](g4,c10),typeof f10["content"]=="string"&&f10["content"]){let h10=this["inlineReasoning"]["push"](f10["content"]);this["emitReasoning"](h10["reasoning"],c10),this["emitText"](h10["content"],c10)}';
  const imtConsumePatched =
    'this["emitReasoning"](g4,c10);{let _cp=_kitsuneExtractContentParts(f10["content"]);if(_cp["reasoning"])this["emitReasoning"](_cp["reasoning"],c10);if(_cp["text"]){let h10=this["inlineReasoning"]["push"](_cp["text"]);this["emitReasoning"](h10["reasoning"],c10),this["emitText"](h10["content"],c10)}}';
  r = replaceAnchor(
    src,
    'F6s IMt.consume array delta.content extraction',
    imtConsumeOld,
    imtConsumePatched,
    (s) => s.includes(imtConsumePatched),
  );
  src = r.src;
  report.f6sIMtArrayContent = r.status;

  const imtToolResolveOld =
    'for(let j10 of f10["tool_calls"]){if(!j10||typeof j10!="object")continue;let k5=j10,m10=this["tools"]["resolve"](k5);';
  const imtToolResolvePatched =
    'for(let j10 of f10["tool_calls"]){if(!j10||typeof j10!="object")continue;let k5=this["opts"]["mapToolId"]&&typeof j10["id"]=="string"&&j10["id"]?{...j10,"id":this["opts"]["mapToolId"](j10["id"])}:j10,m10=this["tools"]["resolve"](k5);';
  r = replaceAnchor(
    src,
    'F6s IMt.consume map back Mistral tool_call_id',
    imtToolResolveOld,
    imtToolResolvePatched,
    (s) => s.includes(imtToolResolvePatched),
  );
  src = r.src;
  report.f6sIMtToolIdMapBack = r.status;

  // 6v) Fix Antigravity portable in-place upgrade (`ykt`): Google's official install.ps1 /
  //     install.sh refuses to overwrite an existing `agy.exe` (`Notice: 'agy.exe' is already
  //     installed`), exiting 0 while leaving the old version untouched. On NTFS Windows,
  //     renaming an existing (even running!) `.exe` aside succeeds; we move it to `.prev-<ts>`
  //     before invoking the installer, restore it automatically on failure, and clean up stale
  //     `.prev-*` backups best-effort after a successful upgrade.
  const agyUpgradeOld = [
    '    f10?.("installing into portable folder: "+_cliDir);',
    '    await Sf(h10?Il():"bash",h10?["-NoProfile","-ExecutionPolicy","Bypass","-File",j10]:[j10],f10,Vbe,_vEnv);',
    '    liteHarvestVendorBin(b10,_cliDir,f10,_startMs);',
  ].join('\n');
  const agyUpgradePatched = [
    '    f10?.("installing into portable folder: "+_cliDir);',
    '    const _agyBackups=[];',
    '    if(b10["id"]==="antigravity"){',
    '      const _agyCandidates=[LL["default"]["join"](_locApp,"agy","bin","agy.exe"),LL["default"]["join"](_cliDir,".local","bin","agy"),LL["default"]["join"](_cliDir,"bin","agy")];',
    '      for(const _cand of _agyCandidates){',
    '        const _dir=LL["default"]["dirname"](_cand),_base=LL["default"]["basename"](_cand);',
    '        try{if(FL["default"]["existsSync"](_dir)){for(const _ent of FL["default"]["readdirSync"](_dir)){if(_ent.startsWith(_base+".prev-")){try{FL["default"]["unlinkSync"](LL["default"]["join"](_dir,_ent))}catch{}}}}}catch{}',
    '        if(FL["default"]["existsSync"](_cand)){',
    '          const _bak=_cand+".prev-"+Date.now();',
    '          try{FL["default"]["renameSync"](_cand,_bak);_agyBackups.push([_cand,_bak]);f10?.("moved existing "+_base+" aside for clean upgrade")}catch{}',
    '        }',
    '      }',
    '    }',
    '    try{',
    '      await Sf(h10?Il():"bash",h10?["-NoProfile","-ExecutionPolicy","Bypass","-File",j10]:[j10],f10,Vbe,_vEnv);',
    '    }catch(_upErr){',
    '      for(const [_orig,_bak] of _agyBackups){if(!FL["default"]["existsSync"](_orig)&&FL["default"]["existsSync"](_bak)){try{FL["default"]["renameSync"](_bak,_orig)}catch{}}}',
    '      throw _upErr;',
    '    }',
    '    if(_agyBackups.length){',
    '      const _anyNew=_agyBackups.some(([_orig])=>FL["default"]["existsSync"](_orig));',
    '      if(!_anyNew){for(const [_orig,_bak] of _agyBackups){if(FL["default"]["existsSync"](_bak)){try{FL["default"]["renameSync"](_bak,_orig)}catch{}}}}',
    '      else{for(const [,_bak] of _agyBackups){try{FL["default"]["unlinkSync"](_bak)}catch{}}}',
    '    }',
    '    liteHarvestVendorBin(b10,_cliDir,f10,_startMs);',
  ].join('\n');
  r = replaceAnchor(
    src,
    'Antigravity portable upgrade rename-aside in ykt',
    agyUpgradeOld,
    agyUpgradePatched,
    (s) => s.includes('moved existing "+_base+" aside for clean upgrade'),
  );
  src = r.src;
  report.agyUpgradeRenameAside = r.status;

  // 6w) Complete Mistral Vibe stability & MCP fixes (all 8 bugs from audit):
  //     1. Warm process pool (`warmMax: liteVibeWarmMax`, `reapChildGroups: true`, `cancelSettleMs: 5e3`),
  //        `host.vibeDriver` ref + `releaseIdleWarm("vibe")`, fix `VIBE_ACTIVE_MODEL` fingerprint eviction,
  //        and `handshakeFacts` `config.toml` mtime invalidation.
  //     2. Add `"vibe"` to `BKc` (MCP server injection) + wrap `askUsers.wrap(a10["vibe"])` in `hqi`.
  //     3. Fix `liteVibeEnsureModelInConfig` Windows CRLF/BOM/section-scoping/native-model clobber/temp-file race.
  //     4. Fix `liteVibeApplySelection` `openSelection` WeakMap + non-thinking graceful skip +
  //        stale `vibePermissionMode` fallback + `__kitsuneAgentDispatch.getVibeMode` hook.
  //     5. Fix `liteVibeUsageUpdate` missing `cachedTokens` drop.
  //     6. Fix `liteVibeFetchMistralApiModels` proxy-aware `we(...)` fetch.
  //     7. Fix `liteVibeQueryModels` (used by `liteVibeThinkingFor`) calling `liteVibeEnsureModelInConfig`
  //        before probing non-native `/v1/models` entries + persist `liteVibeLastNativeIds`.
  //     8. Align `liteReadVibeKeyForAccount` & `liteVibeReadKeyAndBaseFromEnv` `.env` regex (export + BOM + CRLF).

  // 6w-1a) makeMistralVibeDriver warm pool + handshakeFacts + VIBE_ACTIVE_MODEL fingerprint fix
  const vibeDriverV122 = [
    'function makeMistralVibeDriver(command,log){',
    '  return new class extends Ww {',
    '    constructor(){super({id:"vibe",displayName:"Mistral Vibe",command,args:[],fsAccess:false,elicitation:true,resumeWithoutReplay:true,log,capabilities:{tui:false,interact:true,resume:true}});}',
    '    _vibeEnv(input){const _ev={...(Cf("https://api.mistral.ai")?.env||{}),...liteVibeActiveEnv(),...(input?.env||{}),...(input?.model?{VIBE_ACTIVE_MODEL:input.model}:{})};if(input?.model&&typeof liteVibeEnsureModelInConfig==="function")liteVibeEnsureModelInConfig(_ev.VIBE_HOME,input.model);return _ev;}',
    '    run(input,context){return super.run({...input,env:this._vibeEnv(input)},context);}',
    '    prewarm(input){return super.prewarm({...input,env:this._vibeEnv(input)});}',
    '    async applySelection(client,sessionId,input,session){return liteVibeApplySelection(client,sessionId,input,session);}',
    '    onNotification(method,params,state,tools,context){super.onNotification(method,params,state,tools,context);if(method==="session/update")liteVibeUsageUpdate(params?.update??params,state,context.emit);}',
    '  }();',
    '}',
  ].join('\n');
  const vibeDriverV125 = [
    'function liteVibeWarmMax(){if(process["env"]["JAY_VIBE_WARM"]==="0")return 0;let a10=Number(process["env"]["JAY_VIBE_WARM_MAX"]);return process["env"]["JAY_VIBE_WARM_MAX"]!==void 0&&Number["isFinite"](a10)&&a10>=0?Math["floor"](a10):S8()}',
    'function liteVibeConfigMtime(vibeHomeRaw){try{const rawDir=typeof vibeHomeRaw==="string"?vibeHomeRaw:"";const dir=typeof liteStripWinLongPath==="function"?liteStripWinLongPath(rawDir):rawDir;if(!dir)return null;const _fs=require("node:fs"),_p=require("node:path");const st=_fs.statSync(_p.join(dir,"config.toml"));return st.mtimeMs+":"+st.size;}catch{return null;}}',
    'const liteVibeOpenSelection=new WeakMap();',
    'let liteVibeLastNativeIds=null;',
    'function makeMistralVibeDriver(command,log){',
    '  return new class extends Ww {',
    '    constructor(){super({id:"vibe",displayName:"Mistral Vibe",command,args:[],fsAccess:false,elicitation:true,resumeWithoutReplay:true,warmMax:liteVibeWarmMax,reapChildGroups:true,cancelSettleMs:5e3,log,capabilities:{tui:false,interact:true,resume:true}});}',
    '    _vibeEnv(input){const _ev={...(Cf("https://api.mistral.ai")?.env||{}),...liteVibeActiveEnv(),...(input?.env||{})};if(input?.model&&typeof liteVibeEnsureModelInConfig==="function")liteVibeEnsureModelInConfig(_ev.VIBE_HOME,input.model);return _ev;}',
    '    handshakeFacts(input){const _h=input?.env?.VIBE_HOME||liteVibeActiveEnv()?.VIBE_HOME||"";const _mt=liteVibeConfigMtime(_h);return _mt?{vibeConfigMtime:_mt}:null;}',
    '    run(input,context){return super.run({...input,env:this._vibeEnv(input)},context);}',
    '    prewarm(input){return super.prewarm({...input,env:this._vibeEnv(input)});}',
    '    async applySelection(client,sessionId,input,session){return liteVibeApplySelection(client,sessionId,input,session);}',
    '    onNotification(method,params,state,tools,context){super.onNotification(method,params,state,tools,context);if(method==="session/update")liteVibeUsageUpdate(params?.update??params,state,context.emit);}',
    '  }();',
    '}',
  ].join('\n');
  const vibeDriverV125R2 = [
    'function liteVibeWarmMax(){if(process["env"]["JAY_VIBE_WARM"]==="0")return 0;let a10=Number(process["env"]["JAY_VIBE_WARM_MAX"]);return process["env"]["JAY_VIBE_WARM_MAX"]!==void 0&&Number["isFinite"](a10)&&a10>=0?Math["floor"](a10):S8()}',
    'function liteVibeConfigMtime(vibeHomeRaw){try{const rawDir=typeof vibeHomeRaw==="string"?vibeHomeRaw:"";const dir=typeof liteStripWinLongPath==="function"?liteStripWinLongPath(rawDir):rawDir;if(!dir)return null;const _fs=require("node:fs"),_p=require("node:path");const st=_fs.statSync(_p.join(dir,"config.toml"));return st.mtimeMs+":"+st.size;}catch{return null;}}',
    'const liteVibeOpenSelection=new WeakMap();',
    'let liteVibeLastNativeIds=null;',
    'function makeMistralVibeDriver(command,log){',
    '  return new class extends Ww {',
    '    constructor(){super({id:"vibe",displayName:"Mistral Vibe",command,args:[],fsAccess:false,elicitation:true,resumeWithoutReplay:true,warmMax:liteVibeWarmMax,reapChildGroups:true,cancelSettleMs:5e3,log,capabilities:{tui:false,interact:true,resume:true}});this._vibeTotals=new Map();}',
    '    _vibeEnv(input){const _ev={...(Cf("https://api.mistral.ai")?.env||{}),...liteVibeActiveEnv(),...(input?.env||{})};if(input?.model&&typeof liteVibeEnsureModelInConfig==="function")liteVibeEnsureModelInConfig(_ev.VIBE_HOME,input.model);return _ev;}',
    '    handshakeFacts(input){const _h=input?.env?.VIBE_HOME||liteVibeActiveEnv()?.VIBE_HOME||"";const _mt=liteVibeConfigMtime(_h);return _mt?{vibeConfigMtime:_mt}:null;}',
    '    run(input,context){return super.run({...input,env:this._vibeEnv(input)},context);}',
    '    prewarm(input){return super.prewarm({...input,env:this._vibeEnv(input)});}',
    '    async applySelection(client,sessionId,input,session,state){if(state&&typeof state==="object"){const _k=input?.kernelSessionId||sessionId||null;state._vibeSessionKey=_k;state._vibeTurnStartAt=Date.now();const _prev=_k?this._vibeTotals.get(_k):null;state._vibeTurnStartTotals=_prev?{..._prev}:null;}return liteVibeApplySelection(client,sessionId,input,session);}',
    '    onNotification(method,params,state,tools,context){if(method==="session/update"&&state&&typeof state==="object"){const _u=params?.update??params,_su=_u?.sessionUpdate;if(_su==="agent_message_chunk"||_su==="agent_thought_chunk"||_su==="tool_call"){const _now=Date.now();if(state._vibeFirstStreamAt==null)state._vibeFirstStreamAt=_now;state._vibeLastStreamAt=_now;}}super.onNotification(method,params,state,tools,context);if(method==="session/update")liteVibeUsageUpdate(params?.update??params,state,context.emit);}',
    '    turnUsage(state,promptUsage){const _base=z8(state,promptUsage);const _last=state?._vibeLastTotals||null;const _prev=state?._vibeTurnStartTotals||null;const _endAt=Date.now();const _streamMs=state?._vibeFirstStreamAt!=null&&_endAt>=state._vibeFirstStreamAt?_endAt-state._vibeFirstStreamAt:null;const _wallMs=state?._vibeTurnStartAt!=null&&_endAt>=state._vibeTurnStartAt?_endAt-state._vibeTurnStartAt:null;const _modelMs=_streamMs!=null&&_streamMs>=100?_streamMs:(_wallMs!=null&&_wallMs>0?_wallMs:(_streamMs!=null&&_streamMs>0?_streamMs:null));if(_last){if(state?._vibeSessionKey){this._vibeTotals.delete(state._vibeSessionKey);this._vibeTotals.set(state._vibeSessionKey,{input:_last.input,output:_last.output,cachedInput:_last.cachedInput});if(this._vibeTotals.size>256)this._vibeTotals.delete(this._vibeTotals.keys().next().value);}const _mono=!!(_prev&&_last.input>=_prev.input&&_last.output>=_prev.output);const _dInRaw=_mono?_last.input-_prev.input:_last.input;const _dOut=_mono?_last.output-_prev.output:_last.output;const _dCache=_mono?Math.max(0,_last.cachedInput-_prev.cachedInput):_last.cachedInput;const _dInUncached=Math.max(0,_dInRaw-_dCache);const _sessTotals={input:_last.input,output:_last.output,cachedInput:_last.cachedInput,cachedIncluded:true,...(_mono&&_prev?{turnStart:{input:_prev.input,output:_prev.output,cachedInput:_prev.cachedInput}}:{})};const _outTok=_base.outputTokens??_dOut;return{..._base,inputTokens:_base.inputTokens??_dInUncached,outputTokens:_outTok,cachedInputTokens:_base.cachedInputTokens??_dCache,cachedInputIncluded:false,turnOutputTokens:_base.turnOutputTokens??_outTok,turnTotals:{input:_dInUncached,output:_dOut,cachedInput:_dCache},sessionTotals:_sessTotals,...(state._vibeSessionTokenTotal!=null?{sessionTokenTotal:state._vibeSessionTokenTotal}:{}),...(state._vibeSessionSteps!=null?{sessionSteps:state._vibeSessionSteps}:{}),...(_modelMs!=null&&_outTok>0?{modelMs:_modelMs}:{})};}return{..._base,...(_modelMs!=null&&typeof _base.outputTokens==="number"&&_base.outputTokens>0?{modelMs:_modelMs}:{})};}',
    '  }();',
    '}',
  ].join('\n');
  const vibeDriverV127 = [
    'function liteVibeWarmMax(){if(process["env"]["JAY_VIBE_WARM"]==="0")return 0;let a10=Number(process["env"]["JAY_VIBE_WARM_MAX"]);return process["env"]["JAY_VIBE_WARM_MAX"]!==void 0&&Number["isFinite"](a10)&&a10>=0?Math["floor"](a10):S8()}',
    'function liteVibeConfigMtime(vibeHomeRaw){try{const rawDir=typeof vibeHomeRaw==="string"?vibeHomeRaw:"";const dir=typeof liteStripWinLongPath==="function"?liteStripWinLongPath(rawDir):rawDir;if(!dir)return null;const _fs=require("node:fs"),_p=require("node:path");const st=_fs.statSync(_p.join(dir,"config.toml"));return st.mtimeMs+":"+st.size;}catch{return null;}}',
    'const liteVibeOpenSelection=new WeakMap();',
    'let liteVibeLastNativeIds=null;',
    'function makeMistralVibeDriver(command,log){',
    '  return new class extends Ww {',
    '    constructor(){super({id:"vibe",displayName:"Mistral Vibe",command,args:[],fsAccess:false,elicitation:true,resumeWithoutReplay:true,warmMax:liteVibeWarmMax,reapChildGroups:true,cancelSettleMs:5e3,log,capabilities:{tui:false,interact:true,resume:true}});this._vibeTotals=new Map();}',
    '    _vibeEnv(input){const _ev={...(Cf("https://api.mistral.ai")?.env||{}),...liteVibeActiveEnv(),...(input?.env||{})};if(input?.model&&typeof liteVibeEnsureModelInConfig==="function")liteVibeEnsureModelInConfig(_ev.VIBE_HOME,input.model);return _ev;}',
    '    handshakeFacts(input){const _h=input?.env?.VIBE_HOME||liteVibeActiveEnv()?.VIBE_HOME||"";const _mt=liteVibeConfigMtime(_h);return _mt?{vibeConfigMtime:_mt}:null;}',
    '    nativeSessionExists(input){const _id=typeof input?.sessionId==="string"?input.sessionId.trim():"";if(!_id||_id==="."||_id===".."||/[\\\\\\/]/.test(_id))return false;const _raw=input?.env?.VIBE_HOME||liteVibeActiveEnv()?.VIBE_HOME||"";const _dir=typeof liteStripWinLongPath==="function"?liteStripWinLongPath(_raw):_raw;if(!_dir)return true;const _fs=require("node:fs"),_p=require("node:path");const _sess=_p.join(_dir,"logs","session"),_uni=_p.join(_sess,"unified");if(_fs.existsSync(_p.join(_uni,_id)))return true;if(_fs.existsSync(_uni)||!_fs.existsSync(_sess))return false;return true;}',
    '    run(input,context){return super.run({...input,env:this._vibeEnv(input)},context);}',
    '    prewarm(input){return super.prewarm({...input,env:this._vibeEnv(input)});}',
    '    async applySelection(client,sessionId,input,session,state){if(state&&typeof state==="object"){const _k=input?.kernelSessionId||sessionId||null;state._vibeSessionKey=_k;state._vibeTurnStartAt=Date.now();const _prev=_k?this._vibeTotals.get(_k):null;state._vibeTurnStartTotals=_prev?{..._prev}:null;}return liteVibeApplySelection(client,sessionId,input,session);}',
    '    onNotification(method,params,state,tools,context){if(method==="session/update"&&state&&typeof state==="object"){const _u=params?.update??params,_su=_u?.sessionUpdate;if(_su==="agent_message_chunk"||_su==="agent_thought_chunk"||_su==="tool_call"){const _now=Date.now();if(state._vibeFirstStreamAt==null)state._vibeFirstStreamAt=_now;state._vibeLastStreamAt=_now;}}super.onNotification(method,params,state,tools,context);if(method==="session/update")liteVibeUsageUpdate(params?.update??params,state,context.emit);}',
    '    turnUsage(state,promptUsage){const _base=z8(state,promptUsage);const _last=state?._vibeLastTotals||null;const _prev=state?._vibeTurnStartTotals||null;const _endAt=Date.now();const _streamMs=state?._vibeFirstStreamAt!=null&&_endAt>=state._vibeFirstStreamAt?_endAt-state._vibeFirstStreamAt:null;const _wallMs=state?._vibeTurnStartAt!=null&&_endAt>=state._vibeTurnStartAt?_endAt-state._vibeTurnStartAt:null;const _modelMs=_streamMs!=null&&_streamMs>=100?_streamMs:(_wallMs!=null&&_wallMs>0?_wallMs:(_streamMs!=null&&_streamMs>0?_streamMs:null));if(_last){if(state?._vibeSessionKey){this._vibeTotals.delete(state._vibeSessionKey);this._vibeTotals.set(state._vibeSessionKey,{input:_last.input,output:_last.output,cachedInput:_last.cachedInput});if(this._vibeTotals.size>256)this._vibeTotals.delete(this._vibeTotals.keys().next().value);}const _mono=!!(_prev&&_last.input>=_prev.input&&_last.output>=_prev.output);const _dInRaw=_mono?_last.input-_prev.input:_last.input;const _dOut=_mono?_last.output-_prev.output:_last.output;const _dCache=_mono?Math.max(0,_last.cachedInput-_prev.cachedInput):_last.cachedInput;const _dInUncached=Math.max(0,_dInRaw-_dCache);const _sessTotals={input:_last.input,output:_last.output,cachedInput:_last.cachedInput,cachedIncluded:true,...(_mono&&_prev?{turnStart:{input:_prev.input,output:_prev.output,cachedInput:_prev.cachedInput}}:{})};const _outTok=_base.outputTokens??_dOut;return{..._base,inputTokens:_base.inputTokens??_dInUncached,outputTokens:_outTok,cachedInputTokens:_base.cachedInputTokens??_dCache,cachedInputIncluded:false,turnOutputTokens:_base.turnOutputTokens??_outTok,turnTotals:{input:_dInUncached,output:_dOut,cachedInput:_dCache},sessionTotals:_sessTotals,...(state._vibeSessionTokenTotal!=null?{sessionTokenTotal:state._vibeSessionTokenTotal}:{}),...(state._vibeSessionSteps!=null?{sessionSteps:state._vibeSessionSteps}:{}),...(_modelMs!=null&&_outTok>0?{modelMs:_modelMs}:{})};}return{..._base,...(_modelMs!=null&&typeof _base.outputTokens==="number"&&_base.outputTokens>0?{modelMs:_modelMs}:{})};}',
    '  }();',
    '}',
  ].join('\n');
  const vibeDriverV127R2 = [
    'function liteVibeWarmMax(){if(process["env"]["JAY_VIBE_WARM"]==="0")return 0;let a10=Number(process["env"]["JAY_VIBE_WARM_MAX"]);return process["env"]["JAY_VIBE_WARM_MAX"]!==void 0&&Number["isFinite"](a10)&&a10>=0?Math["floor"](a10):S8()}',
    'function liteVibeConfigMtime(vibeHomeRaw){try{const rawDir=typeof vibeHomeRaw==="string"?vibeHomeRaw:"";const dir=typeof liteStripWinLongPath==="function"?liteStripWinLongPath(rawDir):rawDir;if(!dir)return null;const _fs=require("node:fs"),_p=require("node:path");const st=_fs.statSync(_p.join(dir,"config.toml"));return st.mtimeMs+":"+st.size;}catch{return null;}}',
    'const liteVibeOpenSelection=new WeakMap();',
    'let liteVibeLastNativeIds=null;',
    'function makeMistralVibeDriver(command,log){',
    '  return new class extends Ww {',
    '    constructor(){super({id:"vibe",displayName:"Mistral Vibe",command,args:[],fsAccess:false,elicitation:true,resumeWithoutReplay:true,warmMax:liteVibeWarmMax,reapChildGroups:true,cancelSettleMs:5e3,log,capabilities:{tui:false,interact:true,resume:true}});this._vibeTotals=new Map();}',
    '    _vibeEnv(input){const _ev={...(Cf("https://api.mistral.ai")?.env||{}),...liteVibeActiveEnv(),...(input?.env||{})};if(typeof liteVibeEnsureModelInConfig==="function")liteVibeEnsureModelInConfig(_ev.VIBE_HOME,input?.model||"");return _ev;}',
    '    handshakeFacts(input){const _h=input?.env?.VIBE_HOME||liteVibeActiveEnv()?.VIBE_HOME||"";const _mt=liteVibeConfigMtime(_h);return _mt?{vibeConfigMtime:_mt}:null;}',
    '    nativeSessionExists(input){const _id=typeof input?.sessionId==="string"?input.sessionId.trim():"";if(!_id||_id==="."||_id===".."||/[\\\\\\/]/.test(_id))return false;const _raw=input?.env?.VIBE_HOME||liteVibeActiveEnv()?.VIBE_HOME||"";const _dir=typeof liteStripWinLongPath==="function"?liteStripWinLongPath(_raw):_raw;if(!_dir)return true;const _fs=require("node:fs"),_p=require("node:path");const _sess=_p.join(_dir,"logs","session"),_uni=_p.join(_sess,"unified");if(_fs.existsSync(_p.join(_uni,_id)))return true;if(_fs.existsSync(_uni)||!_fs.existsSync(_sess))return false;return true;}',
    '    run(input,context){return super.run({...input,env:this._vibeEnv(input)},context);}',
    '    prewarm(input){return super.prewarm({...input,env:this._vibeEnv(input)});}',
    '    async applySelection(client,sessionId,input,session,state){if(state&&typeof state==="object"){const _k=input?.kernelSessionId||sessionId||null;state._vibeSessionKey=_k;state._vibeTurnStartAt=Date.now();const _prev=_k?this._vibeTotals.get(_k):null;state._vibeTurnStartTotals=_prev?{..._prev}:null;}return liteVibeApplySelection(client,sessionId,input,session);}',
    '    onNotification(method,params,state,tools,context){if(method==="session/update"&&state&&typeof state==="object"){const _u=params?.update??params,_su=_u?.sessionUpdate;if(_su==="agent_message_chunk"||_su==="agent_thought_chunk"||_su==="tool_call"){const _now=Date.now();if(state._vibeFirstStreamAt==null)state._vibeFirstStreamAt=_now;state._vibeLastStreamAt=_now;}}super.onNotification(method,params,state,tools,context);if(method==="session/update")liteVibeUsageUpdate(params?.update??params,state,context.emit);}',
    '    turnUsage(state,promptUsage){const _base=z8(state,promptUsage);const _last=state?._vibeLastTotals||null;const _prev=state?._vibeTurnStartTotals||null;const _endAt=Date.now();const _streamMs=state?._vibeFirstStreamAt!=null&&_endAt>=state._vibeFirstStreamAt?_endAt-state._vibeFirstStreamAt:null;const _wallMs=state?._vibeTurnStartAt!=null&&_endAt>=state._vibeTurnStartAt?_endAt-state._vibeTurnStartAt:null;const _modelMs=_streamMs!=null&&_streamMs>=100?_streamMs:(_wallMs!=null&&_wallMs>0?_wallMs:(_streamMs!=null&&_streamMs>0?_streamMs:null));if(_last){if(state?._vibeSessionKey){this._vibeTotals.delete(state._vibeSessionKey);this._vibeTotals.set(state._vibeSessionKey,{input:_last.input,output:_last.output,cachedInput:_last.cachedInput});if(this._vibeTotals.size>256)this._vibeTotals.delete(this._vibeTotals.keys().next().value);}const _mono=!!(_prev&&_last.input>=_prev.input&&_last.output>=_prev.output);const _dInRaw=_mono?_last.input-_prev.input:_last.input;const _dOut=_mono?_last.output-_prev.output:_last.output;const _dCache=_mono?Math.max(0,_last.cachedInput-_prev.cachedInput):_last.cachedInput;const _dInUncached=Math.max(0,_dInRaw-_dCache);const _sessTotals={input:_last.input,output:_last.output,cachedInput:_last.cachedInput,cachedIncluded:true,...(_mono&&_prev?{turnStart:{input:_prev.input,output:_prev.output,cachedInput:_prev.cachedInput}}:{})};const _outTok=_base.outputTokens??_dOut;return{..._base,inputTokens:_base.inputTokens??_dInUncached,outputTokens:_outTok,cachedInputTokens:_base.cachedInputTokens??_dCache,cachedInputIncluded:false,turnOutputTokens:_base.turnOutputTokens??_outTok,turnTotals:{input:_dInUncached,output:_dOut,cachedInput:_dCache},sessionTotals:_sessTotals,...(state._vibeSessionTokenTotal!=null?{sessionTokenTotal:state._vibeSessionTokenTotal}:{}),...(state._vibeSessionSteps!=null?{sessionSteps:state._vibeSessionSteps}:{}),...(_modelMs!=null&&_outTok>0?{modelMs:_modelMs}:{})};}return{..._base,...(_modelMs!=null&&typeof _base.outputTokens==="number"&&_base.outputTokens>0?{modelMs:_modelMs}:{})};}',
    '  }();',
    '}',
  ].join('\n');
  r = replaceAnyAnchor(
    src,
    'makeMistralVibeDriver warm pool, handshakeFacts, nativeSessionExists & per-turn delta turnUsage',
    [vibeDriverV127, vibeDriverV125R2, vibeDriverV125, vibeDriverV122],
    vibeDriverV127R2,
    (s) => s.includes(vibeDriverV127R2),
  );
  src = r.src;
  report.vibeWarmDriver = r.status;

  // 6w-1b) host.vibeDriver reference + releaseIdleWarm("vibe")
  const hostVibeRefOld =
    'this["antigravityDriver"]=j10["antigravity"],this["tuiDrivers"]=fqi(j10)';
  const hostVibeRefPatched =
    'this["antigravityDriver"]=j10["antigravity"],this["vibeDriver"]=j10["vibe"],this["tuiDrivers"]=fqi(j10)';
  r = replaceAnchor(
    src,
    'host.vibeDriver reference',
    hostVibeRefOld,
    hostVibeRefPatched,
    (s) => s.includes(hostVibeRefPatched) || s.includes('this["kitsuneDriver"]=j10["kitsune"]'),
  );
  src = r.src;
  report.vibeHostDriverRef = r.status;

  const hostReleaseIdleWarmOld =
    'async["releaseIdleWarm"](a10){a10==="claude"?await this["claudeDriver"]?.["releaseIdleWarm"]("agent update"):a10==="codex"?await this["codexDriver"]?.["releaseIdleWarm"]("agent update"):a10==="kimi"?await this["kimiDriver"]?.["releaseIdleWarm"]("agent update"):a10==="antigravity"&&await this["antigravityDriver"]?.["releaseIdleWarm"]("agent update")}';
  const hostReleaseIdleWarmPatched =
    'async["releaseIdleWarm"](a10){a10==="claude"?await this["claudeDriver"]?.["releaseIdleWarm"]("agent update"):a10==="codex"?await this["codexDriver"]?.["releaseIdleWarm"]("agent update"):a10==="kimi"?await this["kimiDriver"]?.["releaseIdleWarm"]("agent update"):a10==="antigravity"?await this["antigravityDriver"]?.["releaseIdleWarm"]("agent update"):a10==="vibe"&&await this["vibeDriver"]?.["releaseIdleWarm"]("agent update")}';
  r = replaceAnchor(
    src,
    'host.releaseIdleWarm vibe support',
    hostReleaseIdleWarmOld,
    hostReleaseIdleWarmPatched,
    (s) => s.includes(hostReleaseIdleWarmPatched) || s.includes('a10==="kitsune"&&await this["kitsuneDriver"]'),
  );
  src = r.src;
  report.vibeHostReleaseIdleWarm = r.status;

  // 6w-2) Add "vibe" to BKc (ACP MCP injection) + wrap a10["vibe"] with askUsers in hqi
  const bkcOld = 'BKc=new Set(["grok","opencode","kimi","zcode","antigravity","codebuddy"])';
  const bkcPatched = 'BKc=new Set(["grok","opencode","kimi","zcode","antigravity","codebuddy","vibe"])';
  r = replaceAnchor(
    src,
    'BKc include vibe for MCP injection',
    bkcOld,
    bkcPatched,
    (s) => s.includes(bkcPatched) || s.includes('BKc=new Set(["kitsune",'),
  );
  src = r.src;
  report.vibeMcpBkc = r.status;

  const hqiOld = 'b10["askUsers"]["wrap"](a10["codebuddy"]),a10["vibe"],a10["zcode"]';
  const hqiPatched = 'b10["askUsers"]["wrap"](a10["codebuddy"]),b10["askUsers"]["wrap"](a10["vibe"]),a10["zcode"]';
  r = replaceAnchor(
    src,
    'hqi wrap vibe driver with askUsers',
    hqiOld,
    hqiPatched,
    (s) => s.includes(hqiPatched) || s.includes('b10["askUsers"]["wrap"](a10["kitsune"])'),
  );
  src = r.src;
  report.vibeAskUsersWrap = r.status;

  // 6w-3) Harden liteVibeEnsureModelInConfig (inline models = [...] parsing, mixed models auto-heal,
  //       duplicate merging preserving thinking/custom fields, CRLF/BOM/section-scoping/native-model guard/unique tmp)
  const ensureCfgOld = [
    'function liteVibeEnsureModelInConfig(vibeHomeRaw, modelId) {',
    '  try {',
    '    const id = typeof modelId === "string" ? modelId.trim() : "";',
    '    if (!id || !/^[A-Za-z0-9._:-]{1,160}$/.test(id)) return false;',
    '    if (typeof liteVibeCache !== "undefined" && liteVibeCache?._nativeIds?.has?.(id)) return false;',
    '    const rawDir = typeof vibeHomeRaw === "string" ? vibeHomeRaw : "";',
    '    const dir = typeof liteStripWinLongPath === "function" ? liteStripWinLongPath(rawDir) : rawDir;',
    '    if (!dir) return false;',
    '    const _fs = require("node:fs"), _p = require("node:path");',
    '    const cfgPath = _p.join(dir, "config.toml");',
    '    let prev = "";',
    '    try { if (_fs.existsSync(cfgPath)) prev = _fs.readFileSync(cfgPath, "utf8"); } catch {}',
    '    const esc = id.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&");',
    '    if (new RegExp("^\\\\s*(?:alias|name)\\\\s*=\\\\s*[\\"\']" + esc + "[\\"\']\\\\s*$", "m").test(prev)) return false;',
    '    _fs.mkdirSync(dir, { recursive: true });',
    '    const block = "\\n[[models]]\\nname = \\"" + id + "\\"\\nprovider = \\"mistral\\"\\nalias = \\"" + id + "\\"\\n";',
    '    const next = prev ? (prev.endsWith("\\n") ? prev + block : prev + "\\n" + block) : block.trimStart();',
    '    const tmp = cfgPath + "." + process.pid + ".tmp";',
    '    _fs.writeFileSync(tmp, next, "utf8");',
    '    try { _fs.renameSync(tmp, cfgPath); } catch { _fs.copyFileSync(tmp, cfgPath); try { _fs.rmSync(tmp, { force: true }); } catch {} }',
    '    return true;',
    '  } catch { return false; }',
    '}',
  ].join('\n');
  const ensureCfgV125 = [
    'function liteVibeEnsureModelInConfig(vibeHomeRaw, modelId) {',
    '  try {',
    '    const id = typeof modelId === "string" ? modelId.trim() : "";',
    '    if (!id || !/^[A-Za-z0-9._:-]{1,160}$/.test(id)) return false;',
    '    const _builtinNative = new Set(["devstral-2", "devstral-small", "devstral-medium", "mistral-vibe-cli-latest", "mistral-vibe-cli-with-tools", "mistral-large-latest", "mistral-medium-latest"]);',
    '    if (_builtinNative.has(id)) return false;',
    '    if (typeof liteVibeCache !== "undefined" && liteVibeCache?._nativeIds?.has?.(id)) return false;',
    '    if (typeof liteVibeLastNativeIds !== "undefined" && liteVibeLastNativeIds?.has?.(id)) return false;',
    '    const rawDir = typeof vibeHomeRaw === "string" ? vibeHomeRaw : "";',
    '    const dir = typeof liteStripWinLongPath === "function" ? liteStripWinLongPath(rawDir) : rawDir;',
    '    if (!dir) return false;',
    '    const _fs = require("node:fs"), _p = require("node:path");',
    '    const cfgPath = _p.join(dir, "config.toml");',
    '    let prev = "";',
    '    try { if (_fs.existsSync(cfgPath)) prev = _fs.readFileSync(cfgPath, "utf8"); } catch {}',
    '    const cleanPrev = prev.replace(/^\\uFEFF/, "");',
    '    const esc = id.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&");',
    '    const keyRe = new RegExp("^\\\\s*(?:alias|name)\\\\s*=\\\\s*[\\"\']" + esc + "[\\"\']\\\\s*(?:#.*)?$");',
    '    let inModels = false;',
    '    for (const rawLine of cleanPrev.split(/\\r?\\n/)) {',
    '      const line = rawLine.trim();',
    '      if (/^\\[\\[\\s*models\\s*\\]\\]\\s*(?:#.*)?$/i.test(line)) { inModels = true; continue; }',
    '      if (/^\\[/.test(line)) { inModels = false; continue; }',
    '      if (inModels && keyRe.test(rawLine)) return false;',
    '    }',
    '    _fs.mkdirSync(dir, { recursive: true });',
    '    const block = "\\n[[models]]\\nname = \\"" + id + "\\"\\nprovider = \\"mistral\\"\\nalias = \\"" + id + "\\"\\n";',
    '    const next = cleanPrev ? (cleanPrev.endsWith("\\n") ? cleanPrev + block : cleanPrev + "\\n" + block) : block.trimStart();',
    '    const tmp = cfgPath + "." + process.pid + "." + Date.now() + "-" + Math.random().toString(36).slice(2, 6) + ".tmp";',
    '    _fs.writeFileSync(tmp, next, "utf8");',
    '    try { _fs.renameSync(tmp, cfgPath); } catch { _fs.copyFileSync(tmp, cfgPath); try { _fs.rmSync(tmp, { force: true }); } catch {} }',
    '    return true;',
    '  } catch { return false; }',
    '}',
  ].join('\n');
  const ensureCfgPatched = [
    'function liteVibeEnsureModelInConfig(vibeHomeRaw, modelId) {',
    '  try {',
    '    const rawDir = typeof vibeHomeRaw === "string" ? vibeHomeRaw : "";',
    '    const dir = typeof liteStripWinLongPath === "function" ? liteStripWinLongPath(rawDir) : rawDir;',
    '    if (!dir) return false;',
    '    const rawId = typeof modelId === "string" ? modelId.trim() : "";',
    '    const hasValidId = !!(rawId && /^[A-Za-z0-9._:-]{1,160}$/.test(rawId));',
    '    const _builtinNative = new Set(["devstral-2", "devstral-small", "devstral-medium", "mistral-vibe-cli-latest", "mistral-vibe-cli-with-tools", "mistral-large-latest", "mistral-medium-latest", "mistral-large-4-0", "mistral-medium-3.5"]);',
    '    const isNativeId = !hasValidId || _builtinNative.has(rawId) || (typeof liteVibeCache !== "undefined" && !!liteVibeCache?._nativeIds?.has?.(rawId)) || (typeof liteVibeLastNativeIds !== "undefined" && !!liteVibeLastNativeIds?.has?.(rawId));',
    '    const _fs = require("node:fs"), _p = require("node:path");',
    '    const cfgPath = _p.join(dir, "config.toml");',
    '    let prev = "";',
    '    const exists = _fs.existsSync(cfgPath);',
    '    if (exists) {',
    '      try { prev = _fs.readFileSync(cfgPath, "utf8"); } catch { return false; }',
    '    } else if (isNativeId) {',
    '      return false;',
    '    }',
    '    const cleanPrev = prev.replace(/^\\uFEFF/, "");',
    '    const skipTomlString = (s, start) => {',
    '      const q = s[start];',
    '      const triple = s.slice(start, start + 3) === q + q + q;',
    '      if (triple) {',
    '        let i = start + 3;',
    '        while (i < s.length) {',
    '          if (q === \'"\' && s[i] === "\\\\") { i += 2; continue; }',
    '          if (s.slice(i, i + 3) === q + q + q) {',
    '            i += 3;',
    '            let extra = 0;',
    '            while (extra < 2 && i < s.length && s[i] === q) { i++; extra++; }',
    '            return i;',
    '          }',
    '          i++;',
    '        }',
    '        return -1;',
    '      }',
    '      let i = start + 1;',
    '      while (i < s.length) {',
    '        const c = s[i];',
    '        if (q === \'"\' && c === "\\\\") { i += 2; continue; }',
    '        if (c === q) return i + 1;',
    '        if (c === "\\n" || c === "\\r") return -1;',
    '        i++;',
    '      }',
    '      return -1;',
    '    };',
    '    const skipBalanced = (s, start, openCh, closeCh) => {',
    '      let i = start, depth = 0;',
    '      while (i < s.length) {',
    '        const c = s[i];',
    '        if (c === \'"\' || c === "\'") {',
    '          const nxt = skipTomlString(s, i);',
    '          if (nxt < 0) return -1;',
    '          i = nxt;',
    '          continue;',
    '        }',
    '        if (c === "#") {',
    '          while (i < s.length && s[i] !== "\\n") i++;',
    '          continue;',
    '        }',
    '        if (c === openCh) depth++;',
    '        else if (c === closeCh) {',
    '          depth--;',
    '          if (depth === 0) return i + 1;',
    '        }',
    '        i++;',
    '      }',
    '      return -1;',
    '    };',
    '    const unquoteToml = (raw) => {',
    '      const t = (raw || "").trim();',
    '      if (!t) return null;',
    '      const dq3 = \'"""\', sq3 = "\'\'\'";',
    '      if (t.length >= 6 && ((t.startsWith(dq3) && t.endsWith(dq3)) || (t.startsWith(sq3) && t.endsWith(sq3)))) {',
    '        let body = t.slice(3, -3);',
    '        if (body.startsWith("\\r\\n")) body = body.slice(2);',
    '        else if (body.startsWith("\\n")) body = body.slice(1);',
    '        if (t[0] === "\'") return body;',
    '        let esc = "";',
    '        for (let i = 0; i < body.length; i++) {',
    '          const ch = body[i];',
    '          if (ch === "\\\\" && i + 1 < body.length) { esc += ch + body[i + 1]; i++; continue; }',
    '          if (ch === \'"\') esc += \'\\\\"\';',
    '          else if (ch === "\\r") esc += "\\\\r";',
    '          else if (ch === "\\n") esc += "\\\\n";',
    '          else esc += ch;',
    '        }',
    '        try { return JSON.parse(\'"\' + esc + \'"\'); } catch { return body; }',
    '      }',
    '      if (t.length >= 2 && t[0] === "\'" && t[t.length - 1] === "\'") return t.slice(1, -1);',
    '      if (t.length >= 2 && t[0] === \'"\' && t[t.length - 1] === \'"\') {',
    '        try { return JSON.parse(t); } catch { return t.slice(1, -1); }',
    '      }',
    '      return null;',
    '    };',
    '    const readKey = (s, start, stopAt) => {',
    '      let i = start;',
    '      while (i < stopAt && (s[i] === " " || s[i] === "\\t")) i++;',
    '      const keyStart = i;',
    '      while (i < stopAt) {',
    '        const c = s[i];',
    '        if (c === \'"\' || c === "\'") {',
    '          const nxt = skipTomlString(s, i);',
    '          if (nxt < 0 || nxt > stopAt) return null;',
    '          i = nxt;',
    '          continue;',
    '        }',
    '        if (c === "=" || c === "\\n" || c === "\\r" || c === "#") break;',
    '        i++;',
    '      }',
    '      if (i >= stopAt || s[i] !== "=") return null;',
    '      const rawKey = s.slice(keyStart, i).trim();',
    '      if (!rawKey) return null;',
    '      const uq = unquoteToml(rawKey);',
    '      return { rawKey, normKey: uq !== null ? uq : rawKey, eqIdx: i };',
    '    };',
    '    const readValue = (s, start, stopAt, stopAtComma) => {',
    '      let i = start;',
    '      while (i < stopAt && (s[i] === " " || s[i] === "\\t")) i++;',
    '      if (i >= stopAt) return null;',
    '      const valStart = i;',
    '      const c = s[i];',
    '      let valEnd = -1;',
    '      if (c === "[") valEnd = skipBalanced(s, i, "[", "]");',
    '      else if (c === "{") valEnd = skipBalanced(s, i, "{", "}");',
    '      else if (c === \'"\' || c === "\'") valEnd = skipTomlString(s, i);',
    '      else {',
    '        while (i < stopAt) {',
    '          const ch = s[i];',
    '          if (ch === "#" || ch === "\\n" || ch === "\\r" || (stopAtComma && ch === ",")) break;',
    '          i++;',
    '        }',
    '        valEnd = i;',
    '      }',
    '      if (valEnd < 0 || valEnd > stopAt) return null;',
    '      const rawValue = s.slice(valStart, valEnd).trim();',
    '      if (!rawValue) return null;',
    '      return { valStart, valEnd, rawValue };',
    '    };',
    '    const parseInlineTable = (inner) => {',
    '      const fields = new Map();',
    '      let i = 0;',
    '      const n = inner.length;',
    '      while (i < n) {',
    '        while (i < n && (inner[i] === " " || inner[i] === "\\t" || inner[i] === "\\r" || inner[i] === "\\n" || inner[i] === ",")) i++;',
    '        if (i >= n) break;',
    '        if (inner[i] === "#") {',
    '          while (i < n && inner[i] !== "\\n") i++;',
    '          continue;',
    '        }',
    '        const k = readKey(inner, i, n);',
    '        if (!k) return null;',
    '        const v = readValue(inner, k.eqIdx + 1, n, true);',
    '        if (!v) return null;',
    '        fields.set(k.normKey, { rawKey: k.rawKey, rawValue: v.rawValue });',
    '        i = v.valEnd;',
    '        while (i < n && (inner[i] === " " || inner[i] === "\\t" || inner[i] === "\\r" || inner[i] === "\\n")) i++;',
    '        if (i < n && inner[i] === "#") {',
    '          while (i < n && inner[i] !== "\\n") i++;',
    '          continue;',
    '        }',
    '        if (i < n && inner[i] === ",") i++;',
    '      }',
    '      return { fields, subTables: [] };',
    '    };',
    '    const parseInlineModelsArray = (arrText) => {',
    '      const entries = [];',
    '      let i = 1;',
    '      const endLim = arrText.length - 1;',
    '      while (i < endLim) {',
    '        while (i < endLim && (arrText[i] === " " || arrText[i] === "\\t" || arrText[i] === "\\r" || arrText[i] === "\\n" || arrText[i] === ",")) i++;',
    '        if (i >= endLim) break;',
    '        if (arrText[i] === "#") {',
    '          while (i < endLim && arrText[i] !== "\\n") i++;',
    '          continue;',
    '        }',
    '        if (arrText[i] !== "{") return null;',
    '        const tblEnd = skipBalanced(arrText, i, "{", "}");',
    '        if (tblEnd < 0 || tblEnd > endLim) return null;',
    '        const parsed = parseInlineTable(arrText.slice(i + 1, tblEnd - 1));',
    '        if (!parsed) return null;',
    '        entries.push(parsed);',
    '        i = tblEnd;',
    '      }',
    '      return entries;',
    '    };',
    '    const parseHeader = (line) => {',
    '      let i = 0;',
    '      while (i < line.length && (line[i] === " " || line[i] === "\\t")) i++;',
    '      if (line[i] !== "[") return null;',
    '      const isDouble = line[i + 1] === "[";',
    '      let endIdx = -1;',
    '      let j = i + (isDouble ? 2 : 1);',
    '      while (j < line.length) {',
    '        const ch = line[j];',
    '        if (ch === \'"\' || ch === "\'") {',
    '          const nxt = skipTomlString(line, j);',
    '          if (nxt < 0) return null;',
    '          j = nxt;',
    '          continue;',
    '        }',
    '        if (isDouble && ch === "]" && line[j + 1] === "]") { endIdx = j; break; }',
    '        if (!isDouble && ch === "]") { endIdx = j; break; }',
    '        j++;',
    '      }',
    '      if (endIdx < 0) return null;',
    '      const rest = line.slice(endIdx + (isDouble ? 2 : 1)).trim();',
    '      if (rest && !rest.startsWith("#")) return null;',
    '      const nameRaw = line.slice(i + (isDouble ? 2 : 1), endIdx).trim();',
    '      const uq = unquoteToml(nameRaw);',
    '      return { isDouble, name: uq !== null ? uq : nameRaw };',
    '    };',
    '    const inlineSpans = [];',
    '    const tableSpans = [];',
    '    let currentSection = "";',
    '    let activeTable = null;',
    '    let parseError = false;',
    '    const closeActiveTable = () => {',
    '      if (activeTable) {',
    '        activeTable.end = activeTable.lastEnd;',
    '        if (activeTable.subStart >= 0) {',
    '          const subChunk = cleanPrev.slice(activeTable.subStart, activeTable.lastEnd).trim();',
    '          if (subChunk) activeTable.entry.subTables.push(subChunk);',
    '          activeTable.subStart = -1;',
    '        }',
    '        tableSpans.push(activeTable);',
    '        activeTable = null;',
    '      }',
    '    };',
    '    let pos = 0;',
    '    const len = cleanPrev.length;',
    '    while (pos < len) {',
    '      const lineStart = pos;',
    '      let lineEnd = cleanPrev.indexOf("\\n", pos);',
    '      if (lineEnd < 0) lineEnd = len;',
    '      const nextLinePos = lineEnd < len ? lineEnd + 1 : len;',
    '      const lineRaw = cleanPrev.slice(lineStart, lineEnd);',
    '      const trimmed = lineRaw.trim();',
    '      if (!trimmed || trimmed.startsWith("#")) {',
    '        pos = nextLinePos;',
    '        continue;',
    '      }',
    '      if (trimmed.startsWith("[")) {',
    '        const hdr = parseHeader(lineRaw);',
    '        if (!hdr) { parseError = true; break; }',
    '        if (hdr.isDouble && hdr.name === "models") {',
    '          closeActiveTable();',
    '          currentSection = "models";',
    '          activeTable = { start: lineStart, lastEnd: nextLinePos, end: nextLinePos, subStart: -1, entry: { fields: new Map(), subTables: [] } };',
    '        } else if (activeTable && (hdr.name.startsWith("models.") || hdr.name.startsWith(\'"models".\') || hdr.name.startsWith("\'models\'."))) {',
    '          if (activeTable.subStart < 0) activeTable.subStart = lineStart;',
    '          activeTable.lastEnd = nextLinePos;',
    '          currentSection = "models_sub";',
    '        } else {',
    '          closeActiveTable();',
    '          currentSection = "other";',
    '        }',
    '        pos = nextLinePos;',
    '        continue;',
    '      }',
    '      const k = readKey(cleanPrev, lineStart, lineEnd);',
    '      if (!k) { parseError = true; break; }',
    '      const v = readValue(cleanPrev, k.eqIdx + 1, len, false);',
    '      if (!v) { parseError = true; break; }',
    '      let stmtEnd = v.valEnd;',
    '      while (stmtEnd < len && cleanPrev[stmtEnd] !== "\\n") stmtEnd++;',
    '      if (stmtEnd < len && cleanPrev[stmtEnd] === "\\n") stmtEnd++;',
    '      if (currentSection === "" && k.normKey === "models" && cleanPrev[v.valStart] === "[") {',
    '        inlineSpans.push({ start: lineStart, end: stmtEnd, arrayText: cleanPrev.slice(v.valStart, v.valEnd) });',
    '      } else if (currentSection === "models" && activeTable) {',
    '        activeTable.entry.fields.set(k.normKey, { rawKey: k.rawKey, rawValue: v.rawValue });',
    '        activeTable.lastEnd = stmtEnd;',
    '      } else if (currentSection === "models_sub" && activeTable) {',
    '        activeTable.lastEnd = stmtEnd;',
    '      }',
    '      pos = stmtEnd;',
    '    }',
    '    closeActiveTable();',
    '    if (parseError) return false;',
    '    const parsedInlineList = [];',
    '    const inlineEntries = [];',
    '    for (const sp of inlineSpans) {',
    '      const parsed = parseInlineModelsArray(sp.arrayText);',
    '      if (!parsed) return false;',
    '      parsedInlineList.push({ sp, entries: parsed });',
    '      for (const e of parsed) inlineEntries.push(e);',
    '    }',
    '    const tableEntries = tableSpans.map((t) => t.entry);',
    '    const hasInline = inlineSpans.length > 0;',
    '    const hasTable = tableSpans.length > 0;',
    '    const isCorrupted = (hasInline && hasTable) || inlineSpans.length > 1;',
    '    const entryIdOf = (entry) => {',
    '      const a = unquoteToml(entry.fields.get("alias")?.rawValue);',
    '      const n = unquoteToml(entry.fields.get("name")?.rawValue);',
    '      return { alias: a || null, name: n || null };',
    '    };',
    '    const matchesId = (entry, targetId) => {',
    '      const ids = entryIdOf(entry);',
    '      return ids.alias === targetId || ids.name === targetId;',
    '    };',
    '    const existingTableMatch = !isNativeId ? tableEntries.find((e) => matchesId(e, rawId)) : null;',
    '    const existingInlineMatch = !isNativeId ? inlineEntries.find((e) => matchesId(e, rawId)) : null;',
    '    const existingInlineComplete = !!(existingInlineMatch && entryIdOf(existingInlineMatch).name && existingInlineMatch.fields.has("provider"));',
    '    if (!isCorrupted) {',
    '      if (isNativeId) return false;',
    '      if (!hasInline && existingTableMatch) return false;',
    '      if (hasInline && existingInlineComplete) return false;',
    '    }',
    '    const writeAtomic = (nextText) => {',
    '      _fs.mkdirSync(dir, { recursive: true });',
    '      const tmp = cfgPath + "." + process.pid + "." + Date.now() + "-" + Math.random().toString(36).slice(2, 6) + ".tmp";',
    '      _fs.writeFileSync(tmp, nextText, "utf8");',
    '      try { _fs.renameSync(tmp, cfgPath); } catch { _fs.copyFileSync(tmp, cfgPath); try { _fs.rmSync(tmp, { force: true }); } catch {} }',
    '    };',
    '    if (!hasInline) {',
    '      const block = "\\n[[models]]\\nname = " + JSON.stringify(rawId) + "\\nprovider = \\"mistral\\"\\nalias = " + JSON.stringify(rawId) + "\\n";',
    '      const next = cleanPrev ? (cleanPrev.endsWith("\\n") ? cleanPrev + block : cleanPrev + "\\n" + block) : block.trimStart();',
    '      writeAtomic(next);',
    '      return true;',
    '    }',
    '    const orderedSources = [];',
    '    for (const item of parsedInlineList) orderedSources.push({ pos: item.sp.start, entries: item.entries });',
    '    for (const ts of tableSpans) orderedSources.push({ pos: ts.start, entries: [ts.entry] });',
    '    orderedSources.sort((a, b) => a.pos - b.pos);',
    '    const allEntries = [];',
    '    for (const srcItem of orderedSources) {',
    '      for (const e of srcItem.entries) {',
    '        if (e.fields.size === 0 && e.subTables.length === 0) continue;',
    '        allEntries.push(e);',
    '      }',
    '    }',
    '    const canMerge = (a, b) => {',
    '      const ia = entryIdOf(a), ib = entryIdOf(b);',
    '      if (ia.alias && ib.alias) return ia.alias === ib.alias;',
    '      if (ia.name && ib.name && ia.name === ib.name) return true;',
    '      if (ia.alias && ib.name && ia.alias === ib.name) return true;',
    '      if (ia.name && ib.alias && ia.name === ib.alias) return true;',
    '      return false;',
    '    };',
    '    const merged = [];',
    '    for (const entry of allEntries) {',
    '      const target = merged.find((m) => canMerge(m, entry));',
    '      if (!target) {',
    '        merged.push({ fields: new Map(entry.fields), subTables: [...entry.subTables] });',
    '      } else {',
    '        for (const [k, v] of entry.fields.entries()) {',
    '          if (!target.fields.has(k)) target.fields.set(k, v);',
    '        }',
    '        for (const st of entry.subTables) {',
    '          if (!target.subTables.includes(st)) target.subTables.push(st);',
    '        }',
    '      }',
    '    }',
    '    if (!isNativeId) {',
    '      let reqEntry = merged.find((e) => matchesId(e, rawId));',
    '      if (!reqEntry) {',
    '        reqEntry = { fields: new Map(), subTables: [] };',
    '        merged.push(reqEntry);',
    '      }',
    '      if (!reqEntry.fields.has("name")) reqEntry.fields.set("name", { rawKey: "name", rawValue: JSON.stringify(rawId) });',
    '      if (!reqEntry.fields.has("provider")) reqEntry.fields.set("provider", { rawKey: "provider", rawValue: \'"mistral"\' });',
    '      if (!reqEntry.fields.has("alias")) reqEntry.fields.set("alias", { rawKey: "alias", rawValue: JSON.stringify(rawId) });',
    '    }',
    '    const preferredKeys = ["name", "provider", "alias", "thinking"];',
    '    const renderEntry = (entry) => {',
    '      const lines = ["[[models]]"];',
    '      const emitted = new Set();',
    '      for (const pk of preferredKeys) {',
    '        if (entry.fields.has(pk)) {',
    '          const f = entry.fields.get(pk);',
    '          lines.push(f.rawKey + " = " + f.rawValue);',
    '          emitted.add(pk);',
    '        }',
    '      }',
    '      for (const [k, f] of entry.fields.entries()) {',
    '        if (!emitted.has(k)) lines.push(f.rawKey + " = " + f.rawValue);',
    '      }',
    '      let out = lines.join("\\n");',
    '      if (entry.subTables.length) out += "\\n\\n" + entry.subTables.join("\\n\\n");',
    '      return out;',
    '    };',
    '    const removeSpans = [',
    '      ...inlineSpans.map((s) => ({ start: s.start, end: s.end })),',
    '      ...tableSpans.map((s) => ({ start: s.start, end: s.end })),',
    '    ].sort((a, b) => a.start - b.start);',
    '    let remainder = "";',
    '    let cursor = 0;',
    '    for (const sp of removeSpans) {',
    '      if (sp.start > cursor) remainder += cleanPrev.slice(cursor, sp.start);',
    '      cursor = Math.max(cursor, sp.end);',
    '    }',
    '    if (cursor < cleanPrev.length) remainder += cleanPrev.slice(cursor);',
    '    remainder = remainder.replace(/\\r\\n/g, "\\n").replace(/\\n{3,}/g, "\\n\\n").replace(/^\\n+/, "").replace(/\\s+$/, "");',
    '    const blocks = merged.map(renderEntry).join("\\n\\n");',
    '    let next = "";',
    '    if (remainder && blocks) next = remainder + "\\n\\n" + blocks + "\\n";',
    '    else if (blocks) next = blocks + "\\n";',
    '    else if (remainder) next = remainder + "\\n";',
    '    writeAtomic(next);',
    '    return true;',
    '  } catch { return false; }',
    '}',
  ].join('\n');
  r = replaceAnyAnchor(
    src,
    'liteVibeEnsureModelInConfig inline models, auto-heal & CRLF/BOM/section/native/tmp fixes',
    [ensureCfgV125, ensureCfgOld],
    ensureCfgPatched,
    (s) => s.includes(ensureCfgPatched),
  );
  src = r.src;
  report.vibeEnsureConfigHardened = r.status;

  // 6w-4) Fix liteVibeApplySelection (openSelection WeakMap + non-thinking graceful skip +
  //       stale vibePermissionMode fallback + dispatch permission tier hook)
  const applySelV122 = [
    'async function liteVibeApplySelection(client, sessionId, input, session) {',
    '  for (const [kind, value] of [["model", input.model], ["mode", input.agentMode ?? me().vibePermissionMode], ["thinking", input.effort]]) {',
    '    if (!value) continue;',
    '    const menu = liteVibeMenu(session, kind);',
    '    if (menu?.current === value) continue;',
    '    if (kind !== "model" && menu && !menu.models.some(r => r.id === value)) throw new Error("Mistral Vibe no longer offers the selected " + kind + ".");',
    '    const reply = await client.request("session/set_config_option", { sessionId, configId: menu?.configId ?? kind, value }, 18000);',
    '    const applied = liteVibeMenu(reply.result, kind);',
    '    if (reply.error || (applied?.current && applied.current !== value)) throw new Error("Mistral Vibe could not apply the selected " + kind + ".");',
    '    if (Array.isArray(reply.result?.configOptions)) session = reply.result;',
    '  }',
    '}',
  ].join('\n');
  const applySelV125 = [
    'async function liteVibeApplySelection(client, sessionId, input, session) {',
    '  const _selMap = typeof liteVibeOpenSelection !== "undefined" ? liteVibeOpenSelection : null;',
    '  if (!session && _selMap) {',
    '    const _prev = _selMap.get(client);',
    '    if (_prev && _prev.sessionId === sessionId) session = _prev;',
    '  }',
    '  const _dispatchMode = globalThis.__kitsuneAgentDispatch?.getVibeMode?.(input?.kernelSessionId) || null;',
    '  const _requestedMode = _dispatchMode ?? input.agentMode ?? me().vibePermissionMode;',
    '  for (const [kind, value] of [["model", input.model], ["mode", _requestedMode], ["thinking", input.effort]]) {',
    '    if (!value) continue;',
    '    const menu = liteVibeMenu(session, kind);',
    '    if (menu?.current === value) continue;',
    '    if (kind === "thinking") {',
    '      if (!menu || !menu.models.some(r => r.id === value)) {',
    '        console.warn("[vibe] skipping unsupported thinking level:", value);',
    '        continue;',
    '      }',
    '    } else if (kind === "mode") {',
    '      if (menu && !menu.models.some(r => r.id === value)) {',
    '        if (!_dispatchMode && !input.agentMode) {',
    '          console.warn("[vibe] ignoring stale saved vibePermissionMode:", value);',
    '          continue;',
    '        }',
    '        throw new Error("Mistral Vibe no longer offers the selected mode.");',
    '      }',
    '    }',
    '    const reply = await client.request("session/set_config_option", { sessionId, configId: menu?.configId ?? kind, value }, 18000);',
    '    const applied = liteVibeMenu(reply.result, kind);',
    '    if (reply.error || (applied?.current && applied.current !== value)) {',
    '      if (kind === "thinking") {',
    '        console.warn("[vibe] could not apply thinking level, continuing:", value);',
    '        continue;',
    '      }',
    '      if (kind === "mode" && !_dispatchMode && !input.agentMode) {',
    '        console.warn("[vibe] could not apply saved vibePermissionMode, using session default:", value);',
    '        continue;',
    '      }',
    '      throw new Error("Mistral Vibe could not apply the selected " + kind + ".");',
    '    }',
    '    if (Array.isArray(reply.result?.configOptions)) session = reply.result;',
    '  }',
    '  if (_selMap && Array.isArray(session?.configOptions)) {',
    '    _selMap.set(client, { sessionId, configOptions: session.configOptions });',
    '  }',
    '}',
  ].join('\n');
  const applySelV1211 = [
    'async function liteVibeApplySelection(client, sessionId, input, session) {',
    '  const _selMap = typeof liteVibeOpenSelection !== "undefined" ? liteVibeOpenSelection : null;',
    '  if (!session && _selMap) {',
    '    const _prev = _selMap.get(client);',
    '    if (_prev && _prev.sessionId === sessionId) session = _prev;',
    '  }',
    '  const _dispatchMode = globalThis.__kitsuneAgentDispatch?.getVibeMode?.(input?.kernelSessionId) || null;',
    '  const _vibeFromApproval = typeof OS === "function" ? (OS("vibe") === "workspace" ? "accept-edits" : OS("vibe") === "auto" ? "default" : OS("vibe") === "bypassPermissions" ? "auto-approve" : null) : null;',
    '  const _requestedMode = _dispatchMode ?? input.agentMode ?? me().vibePermissionMode ?? _vibeFromApproval;',
    '  for (const [kind, value] of [["model", input.model], ["mode", _requestedMode], ["thinking", input.effort]]) {',
    '    if (!value) continue;',
    '    const menu = liteVibeMenu(session, kind);',
    '    if (menu?.current === value) continue;',
    '    if (kind === "thinking") {',
    '      if (!menu || !menu.models.some(r => r.id === value)) {',
    '        console.warn("[vibe] skipping unsupported thinking level:", value);',
    '        continue;',
    '      }',
    '    } else if (kind === "mode") {',
    '      if (menu && !menu.models.some(r => r.id === value)) {',
    '        if (!_dispatchMode && !input.agentMode) {',
    '          console.warn("[vibe] ignoring stale saved vibePermissionMode:", value);',
    '          continue;',
    '        }',
    '        throw new Error("Mistral Vibe no longer offers the selected mode.");',
    '      }',
    '    }',
    '    const reply = await client.request("session/set_config_option", { sessionId, configId: menu?.configId ?? kind, value }, 18000);',
    '    const applied = liteVibeMenu(reply.result, kind);',
    '    if (reply.error || (applied?.current && applied.current !== value)) {',
    '      if (kind === "thinking") {',
    '        console.warn("[vibe] could not apply thinking level, continuing:", value);',
    '        continue;',
    '      }',
    '      if (kind === "mode" && !_dispatchMode && !input.agentMode) {',
    '        console.warn("[vibe] could not apply saved vibePermissionMode, using session default:", value);',
    '        continue;',
    '      }',
    '      throw new Error("Mistral Vibe could not apply the selected " + kind + ".");',
    '    }',
    '    if (Array.isArray(reply.result?.configOptions)) session = reply.result;',
    '  }',
    '  if (_selMap && Array.isArray(session?.configOptions)) {',
    '    _selMap.set(client, { sessionId, configOptions: session.configOptions });',
    '  }',
    '}',
  ].join('\n');
  const applySelV5 = [
    'async function liteVibeApplySelection(client, sessionId, input, session) {',
    '  const _selMap = typeof liteVibeOpenSelection !== "undefined" ? liteVibeOpenSelection : null;',
    '  if (!session && _selMap) {',
    '    const _prev = _selMap.get(client);',
    '    if (_prev && _prev.sessionId === sessionId) session = _prev;',
    '  }',
    '  const _dispatchMode = globalThis.__kitsuneAgentDispatch?.getVibeMode?.(input?.kernelSessionId) || null;',
    '  const _vibeAm = typeof OS === "function" ? OS("vibe") : null;',
    '  const _vibeFromApproval = _vibeAm === "plan" ? "plan" : (_vibeAm === "workspace" || _vibeAm === "acceptEdits") ? "accept-edits" : _vibeAm === "auto" ? "default" : _vibeAm === "bypassPermissions" ? "auto-approve" : null;',
    '  const _requestedMode = _dispatchMode ?? input.agentMode ?? me().vibePermissionMode ?? _vibeFromApproval;',
    '  for (const [kind, value] of [["model", input.model], ["mode", _requestedMode], ["thinking", input.effort]]) {',
    '    if (!value) continue;',
    '    const menu = liteVibeMenu(session, kind);',
    '    if (menu?.current === value) continue;',
    '    if (kind === "thinking") {',
    '      if (!menu || !menu.models.some(r => r.id === value)) {',
    '        console.warn("[vibe] skipping unsupported thinking level:", value);',
    '        continue;',
    '      }',
    '    } else if (kind === "mode") {',
    '      if (menu && !menu.models.some(r => r.id === value)) {',
    '        if (!_dispatchMode && !input.agentMode) {',
    '          console.warn("[vibe] ignoring stale saved vibePermissionMode:", value);',
    '          continue;',
    '        }',
    '        throw new Error("Mistral Vibe no longer offers the selected mode.");',
    '      }',
    '    }',
    '    const reply = await client.request("session/set_config_option", { sessionId, configId: menu?.configId ?? kind, value }, 18000);',
    '    const applied = liteVibeMenu(reply.result, kind);',
    '    if (reply.error || (applied?.current && applied.current !== value)) {',
    '      if (kind === "thinking") {',
    '        console.warn("[vibe] could not apply thinking level, continuing:", value);',
    '        continue;',
    '      }',
    '      if (kind === "mode" && !_dispatchMode && !input.agentMode) {',
    '        console.warn("[vibe] could not apply saved vibePermissionMode, using session default:", value);',
    '        continue;',
    '      }',
    '      throw new Error("Mistral Vibe could not apply the selected " + kind + ".");',
    '    }',
    '    if (Array.isArray(reply.result?.configOptions)) session = reply.result;',
    '  }',
    '  if (_selMap && Array.isArray(session?.configOptions)) {',
    '    _selMap.set(client, { sessionId, configOptions: session.configOptions });',
    '  }',
    '}',
  ].join('\n');
  r = replaceAnyAnchor(
    src,
    'liteVibeApplySelection warm openSelection, non-thinking skip, stale mode, 5-mode approval fallback & dispatch hook',
    [applySelV1211, applySelV125, applySelV122],
    applySelV5,
    (s) => s.includes(applySelV5),
  );
  src = r.src;
  report.vibeApplySelectionHardened = r.status;

  // 6w-5) Fix liteVibeUsageUpdate missing cachedTokens drop & capture lastTotals on turn state
  const vibeUsageOld =
    'if (input !== null && output !== null && cached !== null) usage.sessionTotals = { input, output, cachedInput: cached, cachedIncluded: true };';
  const vibeUsageV125 =
    'if (input !== null && output !== null) usage.sessionTotals = { input, output, cachedInput: cached ?? 0, cachedIncluded: true };';
  const vibeUsagePatched =
    'if (input !== null && output !== null) { const _cur = { input, output, cachedInput: cached ?? 0, cachedIncluded: true, ...(state?._vibeTurnStartTotals ? { turnStart: state._vibeTurnStartTotals } : {}) }; if (state && typeof state === "object") { state._vibeLastTotals = _cur; if (total !== null) state._vibeSessionTokenTotal = total; if (steps !== null) state._vibeSessionSteps = steps; } usage.sessionTotals = _cur; }';
  r = replaceAnyAnchor(
    src,
    'liteVibeUsageUpdate preserve totals without cachedTokens & track turn state',
    [vibeUsageV125, vibeUsageOld],
    vibeUsagePatched,
    (s) => s.includes(vibeUsagePatched),
  );
  src = r.src;
  report.vibeUsageTotalsFix = r.status;

  // 6w-6) Fix liteVibeFetchMistralApiModels to use Kitsune proxy-aware `we(...)`
  const vibeFetchOld = [
    '  if (apiKey && typeof fetch === "function") {',
    '    const ctrl = new AbortController();',
    '    const timer = setTimeout(() => ctrl.abort(), 5000);',
    '    timer.unref?.();',
    '    try {',
    '      const resp = await fetch(apiBase + "/v1/models", { method: "GET", headers: { "Authorization": "Bearer " + apiKey, "Accept": "application/json" }, signal: ctrl.signal });',
  ].join('\n');
  const vibeFetchPatched = [
    '  const _fetch = typeof we === "function" ? we : (typeof fetch === "function" ? fetch : null);',
    '  if (apiKey && _fetch) {',
    '    const ctrl = new AbortController();',
    '    const timer = setTimeout(() => ctrl.abort(), 5000);',
    '    timer.unref?.();',
    '    try {',
    '      const resp = await _fetch(apiBase + "/v1/models", { method: "GET", headers: { "Authorization": "Bearer " + apiKey, "Accept": "application/json" }, signal: ctrl.signal });',
  ].join('\n');
  r = replaceAnchor(
    src,
    'liteVibeFetchMistralApiModels proxy-aware we fetch',
    vibeFetchOld,
    vibeFetchPatched,
    (s) => s.includes(vibeFetchPatched),
  );
  src = r.src;
  report.vibeProxyAwareModelsFetch = r.status;

  // 6w-7) Fix liteVibeQueryModels (and liteVibeThinkingFor) ensuring selectedModel in config.toml
  //       before spawning probe + persisting liteVibeLastNativeIds across invalidation
  const vibeQueryEnvOld =
    '  const env = { ...(Cf("https://api.mistral.ai")?.env || {}), ...liteVibeActiveEnv(), ...(selectedModel ? { VIBE_ACTIVE_MODEL: selectedModel } : {}) };\n  const client = new Hp({ command: binary, args: [], cwd: dir, env, label: "Mistral Vibe model catalog" });';
  const vibeQueryEnvV125 =
    '  const env = { ...(Cf("https://api.mistral.ai")?.env || {}), ...liteVibeActiveEnv(), ...(selectedModel ? { VIBE_ACTIVE_MODEL: selectedModel } : {}) };\n  if (selectedModel && typeof liteVibeEnsureModelInConfig === "function") liteVibeEnsureModelInConfig(env.VIBE_HOME, selectedModel);\n  const client = new Hp({ command: binary, args: [], cwd: dir, env, label: "Mistral Vibe model catalog" });';
  const vibeQueryEnvPatched =
    '  const env = { ...(Cf("https://api.mistral.ai")?.env || {}), ...liteVibeActiveEnv(), ...(selectedModel ? { VIBE_ACTIVE_MODEL: selectedModel } : {}) };\n  if (selectedModel && typeof liteVibeEnsureModelInConfig === "function") liteVibeEnsureModelInConfig(env.VIBE_HOME, selectedModel);\n  else if (typeof liteVibeEnsureModelInConfig === "function") liteVibeEnsureModelInConfig(env.VIBE_HOME, "");\n  const client = new Hp({ command: binary, args: [], cwd: dir, env, label: "Mistral Vibe model catalog" });';
  r = replaceAnyAnchor(
    src,
    'liteVibeQueryModels ensure selectedModel in config.toml before probe',
    [vibeQueryEnvV125, vibeQueryEnvOld],
    vibeQueryEnvPatched,
    (s) => s.includes(vibeQueryEnvPatched),
  );
  src = r.src;
  report.vibeThinkingProbeEnsureConfig = r.status;

  const vibePersistNativeOld = '    if (liteVibeCache) liteVibeCache._nativeIds = _nativeIds;';
  const vibePersistNativePatched =
    '    if (liteVibeCache) liteVibeCache._nativeIds = _nativeIds;\n    if (!selectedModel && _nativeIds.size && typeof liteVibeLastNativeIds !== "undefined") liteVibeLastNativeIds = _nativeIds;';
  r = replaceAnchor(
    src,
    'liteVibeQueryModels persist native model ids across cache invalidation',
    vibePersistNativeOld,
    vibePersistNativePatched,
    (s) => s.includes(vibePersistNativePatched),
  );
  src = r.src;
  report.vibePersistNativeIds = r.status;

  // 6w-8) Align liteReadVibeKeyForAccount & liteVibeReadKeyAndBaseFromEnv .env regexes (export + BOM + CRLF)
  const vibeKeyAccountOld =
    '    const txt = _fs.readFileSync(_p.join(dir, ".vibe", ".env"), "utf8");\n    const m = /^\\s*MISTRAL_API_KEY\\s*=\\s*(.+?)\\s*$/m.exec(txt);';
  const vibeKeyAccountPatched =
    '    const txt = _fs.readFileSync(_p.join(dir, ".vibe", ".env"), "utf8").replace(/^\\uFEFF/, "");\n    const m = /^\\s*(?:export\\s+)?MISTRAL_API_KEY\\s*=\\s*(.+?)\\s*\\r?$/m.exec(txt);';
  r = replaceAnchor(
    src,
    'liteReadVibeKeyForAccount .env regex alignment',
    vibeKeyAccountOld,
    vibeKeyAccountPatched,
    (s) => s.includes(vibeKeyAccountPatched),
  );
  src = r.src;
  report.vibeAccountEnvRegex = r.status;

  const vibeKeyEnvOld =
    '      const txt = _fs.readFileSync(_p.join(vibeDir, ".env"), "utf8");\n      const m = /^\\s*(?:export\\s+)?MISTRAL_API_KEY\\s*=\\s*(.+?)\\s*$/m.exec(txt);';
  const vibeKeyEnvPatched =
    '      const txt = _fs.readFileSync(_p.join(vibeDir, ".env"), "utf8").replace(/^\\uFEFF/, "");\n      const m = /^\\s*(?:export\\s+)?MISTRAL_API_KEY\\s*=\\s*(.+?)\\s*\\r?$/m.exec(txt);';
  r = replaceAnchor(
    src,
    'liteVibeReadKeyAndBaseFromEnv .env BOM/CRLF alignment',
    vibeKeyEnvOld,
    vibeKeyEnvPatched,
    (s) => s.includes(vibeKeyEnvPatched),
  );
  src = r.src;
  report.vibeModelsEnvRegex = r.status;

  // 6x) Agent Dispatch runtime hooks (`globalThis.__kitsuneAgentDispatch`):
  //     - Strict live permission enforcement across ALL runnable drivers (claude, codex, antigravity,
  //       vibe [in 6w-4], opencode, kimi, grok, zcode, qwen, codebuddy).
  //     - On-demand `<agent-dispatch>` policy prompt injection in Hub.runNow.
  //     - Dynamic MCP tools (`dispatch_agent`, `reset_dispatched_worker`) in vYc + SSE keepalive in kYc + cancellation in PXi.

  // 6x-0) Expose live permission context getter before mounting worklog/agent-dispatch (keeps mountWorklog call byte-identical)
  const dispatchPermCtxOld =
    'bW=(()=>{try{let _p=require("node:path")["join"](__dirname,"worklog.cjs");return require("node:fs")["existsSync"](_p)?require(_p)["mountWorklog"]({"app":bK,"host":ay,"router":bh,"homeDir":ie,"log":D2,"suppressTitle":Uv,"markSideQuestion":gai,"unmarkSideQuestion":yai,"atomRunner":bM?.["runner"]}):null}catch(_e){D2("worklog mount failed: "+(_e?.["message"]??String(_e)));return null}})(),';
  const dispatchPermCtxPatched =
    '_pc=(globalThis["__kitsunePermissionContext"]=(_ag,_sid)=>({"approvalMode":typeof OS=="function"?OS(_ag):null,"vibePermissionMode":typeof me=="function"?me()?.["vibePermissionMode"]??null:null,"sideQuestion":typeof BCe=="function"&&_sid?BCe(_ag,_sid):false,"judgement":typeof Bce=="function"&&_sid?Bce(_ag,_sid):false,"publicPermissions":typeof Q9=="function"&&_sid?Q9(_sid)?.["permissions"]??null:null})),' +
    dispatchPermCtxOld;
  r = replaceAnchor(
    src,
    'agent-dispatch live permission context bridge',
    dispatchPermCtxOld,
    dispatchPermCtxPatched,
    (s) => s.includes(dispatchPermCtxPatched),
  );
  src = r.src;
  report.dispatchPermContext = r.status;

  // 6x-1) Claude permission hook (vai)
  const dispatchClaudeOld =
    'if(BCe("claude",f10))return{"extraArgs":["--permission-mode","plan"]};let g4=$5e(typeof a10=="function"?a10():a10,b10);';
  const dispatchClaudePatched =
    'let _dp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("claude",f10);if(_dp?.["claudePermissionMode"]){let _g4=$5e(_dp["claudePermissionMode"],b10);return{"extraArgs":["--permission-mode",_g4["mode"]],..._g4["env"]?{"env":_g4["env"]}:{}}}if(BCe("claude",f10))return{"extraArgs":["--permission-mode","plan"]};let g4=$5e(typeof a10=="function"?a10():a10,b10);';
  r = replaceAnchor(
    src,
    'agent-dispatch Claude permission hook (vai)',
    dispatchClaudeOld,
    dispatchClaudePatched,
    (s) => s.includes(dispatchClaudePatched),
  );
  src = r.src;
  report.dispatchPermClaude = r.status;

  // 6x-2) Codex permission hooks (WWt thread params + bLi fullAccess resolver + 5-mode plan/auto/acceptEdits/workspace/bypassPermissions)
  const dispatchCodexThreadOld =
    'Object["assign"](L5,tDi(j10["kernelSessionId"])??aDi(j10["kernelSessionId"])??Aai(j10["kernelSessionId"])??sMi(j10["kernelSessionId"])??pAe(!!j10["fullAccess"]))';
  const dispatchCodexThreadV125 =
    'Object["assign"](L5,globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("codex",j10["kernelSessionId"])?.["codexParams"]??tDi(j10["kernelSessionId"])??aDi(j10["kernelSessionId"])??Aai(j10["kernelSessionId"])??sMi(j10["kernelSessionId"])??pAe(!!j10["fullAccess"]))';
  const dispatchCodexThreadV3 =
    'Object["assign"](L5,globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("codex",j10["kernelSessionId"])?.["codexParams"]??tDi(j10["kernelSessionId"])??aDi(j10["kernelSessionId"])??Aai(j10["kernelSessionId"])??sMi(j10["kernelSessionId"])??(j10["fullAccess"]===false&&typeof OS=="function"&&OS("codex")==="workspace"?{"approvalPolicy":"never","sandbox":"workspace-write"}:pAe(!!j10["fullAccess"])))';
  const dispatchCodexThreadPatched =
    'Object["assign"](L5,globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("codex",j10["kernelSessionId"])?.["codexParams"]??tDi(j10["kernelSessionId"])??aDi(j10["kernelSessionId"])??Aai(j10["kernelSessionId"])??sMi(j10["kernelSessionId"])??(j10["fullAccess"]===false&&typeof OS=="function"?(OS("codex")==="plan"?{"approvalPolicy":"never","sandbox":"read-only"}:OS("codex")==="workspace"?{"approvalPolicy":"never","sandbox":"workspace-write"}:pAe(false)):pAe(!!j10["fullAccess"])))';
  r = replaceAnyAnchor(
    src,
    'agent-dispatch + 5-mode Codex thread params hook (WWt)',
    [dispatchCodexThreadV3, dispatchCodexThreadV125, dispatchCodexThreadOld],
    dispatchCodexThreadPatched,
    (s) => s.includes(dispatchCodexThreadPatched),
  );
  src = r.src;
  report.dispatchPermCodexThread = r.status;

  const dispatchCodexFullOld =
    'function bLi(a10){return a10["runAs"]&&a10["runAs"]["refuse"]===void 0&&a10["runAs"]["wrap"]?.["length"]?{...a10,"fullAccess":true}:XHt("codex",a10["kernelSessionId"])?{...a10,"fullAccess":false}:a10["fullAccess"]===void 0?{...a10,"fullAccess":nDi(a10["kernelSessionId"])??(fXe("codex",a10["kernelSessionId"])||BCe("codex",a10["kernelSessionId"])?false:OS("codex")==="bypassPermissions")}:a10}';
  const dispatchCodexFullPatched =
    'function bLi(a10){let _dp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("codex",a10["kernelSessionId"]);if(_dp&&typeof _dp["fullAccess"]=="boolean")return{...a10,"fullAccess":_dp["fullAccess"]};return a10["runAs"]&&a10["runAs"]["refuse"]===void 0&&a10["runAs"]["wrap"]?.["length"]?{...a10,"fullAccess":true}:XHt("codex",a10["kernelSessionId"])?{...a10,"fullAccess":false}:a10["fullAccess"]===void 0?{...a10,"fullAccess":nDi(a10["kernelSessionId"])??(fXe("codex",a10["kernelSessionId"])||BCe("codex",a10["kernelSessionId"])?false:OS("codex")==="bypassPermissions")}:a10}';
  r = replaceAnchor(
    src,
    'agent-dispatch Codex fullAccess resolver hook (bLi)',
    dispatchCodexFullOld,
    dispatchCodexFullPatched,
    (s) => s.includes(dispatchCodexFullPatched),
  );
  src = r.src;
  report.dispatchPermCodexFull = r.status;

  // 6x-3) Antigravity permission hook (bai -> FAe.spawnArgs + 5-mode plan/auto/acceptEdits/workspace/bypassPermissions)
  const dispatchAgyOld =
    'function bai(){return{"id":"jay-side-question","contributeSpawn":({agent:a10,mode:b10,sessionId:c10})=>a10==="antigravity"&&b10==="run"&&BCe(a10,c10)?{"extraArgs":["--mode","plan"]}:null}}';
  const dispatchAgyV125 =
    'function bai(){return{"id":"jay-side-question","contributeSpawn":({agent:a10,mode:b10,sessionId:c10})=>{if(a10!=="antigravity"||b10!=="run")return null;let _dp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("antigravity",c10);if(_dp)return _dp["extraArgs"]?.["length"]?{"extraArgs":_dp["extraArgs"]}:null;return BCe(a10,c10)?{"extraArgs":["--mode","plan"]}:null}}}';
  const dispatchAgyV3 =
    'function bai(){return{"id":"jay-side-question","contributeSpawn":({agent:a10,mode:b10,sessionId:c10})=>{if(a10!=="antigravity"||b10!=="run")return null;let _dp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("antigravity",c10);if(_dp)return _dp["extraArgs"]?.["length"]?{"extraArgs":_dp["extraArgs"]}:null;if(BCe(a10,c10))return{"extraArgs":["--mode","plan"]};let _am=typeof OS=="function"?OS("antigravity"):"bypassPermissions";return _am==="workspace"?{"extraArgs":["--mode","accept-edits"]}:_am==="auto"?{"extraArgs":["--mode","default"]}:null}}}';
  const dispatchAgyPatched =
    'function bai(){return{"id":"jay-side-question","contributeSpawn":({agent:a10,mode:b10,sessionId:c10})=>{if(a10!=="antigravity"||b10!=="run")return null;let _dp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("antigravity",c10);if(_dp)return _dp["extraArgs"]?.["length"]?{"extraArgs":_dp["extraArgs"]}:null;if(BCe(a10,c10))return{"extraArgs":["--mode","plan"]};let _am=typeof OS=="function"?OS("antigravity"):"bypassPermissions";return _am==="plan"?{"extraArgs":["--mode","plan"]}:(_am==="workspace"||_am==="acceptEdits")?{"extraArgs":["--mode","accept-edits"]}:_am==="auto"?{"extraArgs":["--mode","default"]}:null}}}';
  r = replaceAnyAnchor(
    src,
    'agent-dispatch + 5-mode Antigravity permission hook (bai)',
    [dispatchAgyV3, dispatchAgyV125, dispatchAgyOld],
    dispatchAgyPatched,
    (s) => s.includes(dispatchAgyPatched),
  );
  src = r.src;
  report.dispatchPermAntigravity = r.status;

  // 6x-4) OpenCode / Kimi / Grok permission hook (Scr) + Kimi session/set_mode (oIn.applySelection)
  const dispatchScrOld =
    'let c10=(d10,f10)=>{if(XHt(a10,d10["kernelSessionId"])){let g4=process["env"]["OPENCODE_CONFIG_CONTENT"]??JSON["stringify"](Bne()),h10=iMi(a10,d10,g4);return h10?b10["run"](h10,f10):Promise["reject"](new Error(a10+": a background check cannot be locked to reading here (its config layer is not plain JSON)"))}return b10["run"](d10["runAs"]&&d10["runAs"]["refuse"]===void 0&&d10["runAs"]["wrap"]?.["length"]?{...d10,"fullAccess":true}:d10["fullAccess"]===void 0?{...d10,"fullAccess":OS(a10)==="bypassPermissions"}:d10,f10)};';
  const dispatchScrV125 =
    'let c10=(d10,f10)=>{let _dp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.(a10,d10["kernelSessionId"]);if(_dp){if(_dp["opencodeReadOnlyConfig"]){let _g4=process["env"]["OPENCODE_CONFIG_CONTENT"]??JSON["stringify"](Bne()),_h10=iMi(a10,d10,_g4);return _h10?b10["run"](_h10,f10):Promise["reject"](new Error(a10+": cannot enforce read-only dispatch policy (its config layer is not plain JSON)"))}return b10["run"]({...d10,"fullAccess":!!_dp["fullAccess"]},f10)}if(XHt(a10,d10["kernelSessionId"])){let g4=process["env"]["OPENCODE_CONFIG_CONTENT"]??JSON["stringify"](Bne()),h10=iMi(a10,d10,g4);return h10?b10["run"](h10,f10):Promise["reject"](new Error(a10+": a background check cannot be locked to reading here (its config layer is not plain JSON)"))}return b10["run"](d10["runAs"]&&d10["runAs"]["refuse"]===void 0&&d10["runAs"]["wrap"]?.["length"]?{...d10,"fullAccess":true}:d10["fullAccess"]===void 0?{...d10,"fullAccess":OS(a10)==="bypassPermissions"}:d10,f10)};';
  const dispatchScrPatched =
    'let c10=(d10,f10)=>{let _dp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.(a10,d10["kernelSessionId"]);if(_dp){if(_dp["opencodeReadOnlyConfig"]){let _g4=process["env"]["OPENCODE_CONFIG_CONTENT"]??JSON["stringify"](Bne()),_h10=iMi(a10,d10,_g4);return _h10?b10["run"](_h10,f10):Promise["reject"](new Error(a10+": cannot enforce read-only dispatch policy (its config layer is not plain JSON)"))}return b10["run"]({...d10,"fullAccess":!!_dp["fullAccess"]},f10)}if(XHt(a10,d10["kernelSessionId"])||(a10==="opencode"&&d10["fullAccess"]===void 0&&OS("opencode")==="plan")){let g4=process["env"]["OPENCODE_CONFIG_CONTENT"]??JSON["stringify"](Bne()),h10=iMi(a10,d10,g4);return h10?b10["run"](h10,f10):Promise["reject"](new Error(a10+": cannot lock session to read-only mode (its config layer is not plain JSON)"))}return b10["run"](d10["runAs"]&&d10["runAs"]["refuse"]===void 0&&d10["runAs"]["wrap"]?.["length"]?{...d10,"fullAccess":true}:d10["fullAccess"]===void 0?{...d10,"fullAccess":OS(a10)==="bypassPermissions"}:d10,f10)};';
  r = replaceAnyAnchor(
    src,
    'agent-dispatch + plan-mode OpenCode/Kimi/Grok permission hook (Scr)',
    [dispatchScrV125, dispatchScrOld],
    dispatchScrPatched,
    (s) => s.includes(dispatchScrPatched),
  );
  src = r.src;
  report.dispatchPermScr = r.status;

  const dispatchKimiModeOld =
    'if(d10["fullAccess"])await b10["request"]("session/set_mode",{"sessionId":c10,"modeId":"yolo"},15e3)["catch"](()=>({}));else{let k5=kj(xne(d10["env"]),c10),m10=k5?M9a(k5):null;m10&&m10["permission"]!=="manual"&&await b10["request"]("session/set_mode",{"sessionId":c10,"modeId":m10["plan"]?"plan":"default"},15e3)["catch"](()=>({}))}';
  const dispatchKimiModeV125 =
    'let _kdp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("kimi",d10["kernelSessionId"]);if(_kdp?.["mode"])await b10["request"]("session/set_mode",{"sessionId":c10,"modeId":_kdp["mode"]},15e3)["catch"](()=>({}));else if(d10["fullAccess"])await b10["request"]("session/set_mode",{"sessionId":c10,"modeId":"yolo"},15e3)["catch"](()=>({}));else{let k5=kj(xne(d10["env"]),c10),m10=k5?M9a(k5):null;m10&&m10["permission"]!=="manual"&&await b10["request"]("session/set_mode",{"sessionId":c10,"modeId":m10["plan"]?"plan":"default"},15e3)["catch"](()=>({}))}';
  const dispatchKimiModePatched =
    'let _kdp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("kimi",d10["kernelSessionId"]);if(_kdp?.["mode"])await b10["request"]("session/set_mode",{"sessionId":c10,"modeId":_kdp["mode"]},15e3)["catch"](()=>({}));else if(d10["fullAccess"])await b10["request"]("session/set_mode",{"sessionId":c10,"modeId":"yolo"},15e3)["catch"](()=>({}));else if(typeof OS=="function"&&OS("kimi")==="plan")await b10["request"]("session/set_mode",{"sessionId":c10,"modeId":"plan"},15e3)["catch"](()=>({}));else{let k5=kj(xne(d10["env"]),c10),m10=k5?M9a(k5):null;m10&&m10["permission"]!=="manual"&&await b10["request"]("session/set_mode",{"sessionId":c10,"modeId":m10["plan"]?"plan":"default"},15e3)["catch"](()=>({}))}';
  r = replaceAnyAnchor(
    src,
    'agent-dispatch + plan-mode Kimi mode hook (oIn.applySelection)',
    [dispatchKimiModeV125, dispatchKimiModeOld],
    dispatchKimiModePatched,
    (s) => s.includes(dispatchKimiModePatched),
  );
  src = r.src;
  report.dispatchPermKimiMode = r.status;

  // 6x-5) ZCode permission hook (KHt.run)
  const dispatchZcodeOld =
    'let S5=b10["fullAccess"]??OS("zcode")==="bypassPermissions",X=S5?{"toolDenylist":IMc}:{}';
  const dispatchZcodePatched =
    'let _zdp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("zcode",b10["kernelSessionId"]),S5=_zdp?!!_zdp["fullAccess"]:b10["fullAccess"]??OS("zcode")==="bypassPermissions",X=S5?{"toolDenylist":IMc}:{}';
  r = replaceAnchor(
    src,
    'agent-dispatch ZCode permission hook (KHt.run)',
    dispatchZcodeOld,
    dispatchZcodePatched,
    (s) => s.includes(dispatchZcodePatched),
  );
  src = r.src;
  report.dispatchPermZcode = r.status;

  // 6x-6) Qwen permission hook (qAe.run + 5-mode plan/auto/acceptEdits/workspace/bypassPermissions)
  const dispatchQwenOld =
    'let q5=b10["extraArgs"]||[];q5["some"](E5=>E5==="--approval-mode"||E5==="--yolo"||E5==="-y")||j10["push"]("--approval-mode","yolo"),q5["length"]&&j10["push"](...q5);';
  const dispatchQwenV125 =
    'let _qdp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("qwen",b10["kernelSessionId"]),q5=b10["extraArgs"]||[];_qdp?.["extraArgs"]?.["length"]?j10["push"](..._qdp["extraArgs"]):q5["some"](E5=>E5==="--approval-mode"||E5==="--yolo"||E5==="-y")||j10["push"]("--approval-mode","yolo"),q5["length"]&&j10["push"](...q5);';
  const dispatchQwenV3 =
    'let _qdp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("qwen",b10["kernelSessionId"]),q5=b10["extraArgs"]||[];_qdp?.["extraArgs"]?.["length"]?j10["push"](..._qdp["extraArgs"]):q5["some"](E5=>E5==="--approval-mode"||E5==="--yolo"||E5==="-y")||j10["push"]("--approval-mode",(()=>{let _qm=typeof OS=="function"?OS("qwen"):"bypassPermissions";return _qm==="workspace"?"auto-edit":_qm==="auto"?"default":"yolo"})()),q5["length"]&&j10["push"](...q5);';
  const dispatchQwenPatched =
    'let _qdp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("qwen",b10["kernelSessionId"]),q5=b10["extraArgs"]||[];_qdp?.["extraArgs"]?.["length"]?j10["push"](..._qdp["extraArgs"]):q5["some"](E5=>E5==="--approval-mode"||E5==="--yolo"||E5==="-y")||j10["push"]("--approval-mode",(()=>{let _qm=typeof OS=="function"?OS("qwen"):"bypassPermissions";return _qm==="plan"?"plan":(_qm==="workspace"||_qm==="acceptEdits")?"auto-edit":_qm==="auto"?"default":"yolo"})()),q5["length"]&&j10["push"](...q5);';
  r = replaceAnyAnchor(
    src,
    'agent-dispatch + 5-mode Qwen permission hook (qAe.run)',
    [dispatchQwenV3, dispatchQwenV125, dispatchQwenOld],
    dispatchQwenPatched,
    (s) => s.includes(dispatchQwenPatched),
  );
  src = r.src;
  report.dispatchPermQwen = r.status;

  // 6x-7) CodeBuddy permission hook (nbe.autoApprove + 3-mode workspace/auto/bypassPermissions)
  const dispatchCodebuddyOld =
    'constructor(a10="codebuddy",b10={}){super({"id":"codebuddy","command":a10,"args":["--acp"],"env":TIn(),"elicitation":true,"displayName":"CodeBuddy","log":b10["log"]}),this["onModels"]=b10["onModels"]}["updateHooks"]()';
  const dispatchCodebuddyV125 =
    'constructor(a10="codebuddy",b10={}){super({"id":"codebuddy","command":a10,"args":["--acp"],"env":TIn(),"elicitation":true,"displayName":"CodeBuddy","log":b10["log"]}),this["onModels"]=b10["onModels"]}["autoApprove"](a10,b10){let _cdp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("codebuddy",a10?.["kernelSessionId"]);if(_cdp)return _cdp["autoApprove"]===true?(Array["isArray"](b10?.["options"])?b10["options"]:[])["filter"](c10=>c10?.["kind"]==="allow_once")["length"]===1:false;return super["autoApprove"](a10,b10)}["updateHooks"]()';
  const dispatchCodebuddyPatched =
    'constructor(a10="codebuddy",b10={}){super({"id":"codebuddy","command":a10,"args":["--acp"],"env":TIn(),"elicitation":true,"displayName":"CodeBuddy","log":b10["log"]}),this["onModels"]=b10["onModels"]}["autoApprove"](a10,b10){let _cdp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("codebuddy",a10?.["kernelSessionId"]);if(_cdp)return _cdp["autoApprove"]===true?(Array["isArray"](b10?.["options"])?b10["options"]:[])["filter"](c10=>c10?.["kind"]==="allow_once")["length"]===1:false;if(typeof OS=="function"&&OS("codebuddy")==="bypassPermissions")return(Array["isArray"](b10?.["options"])?b10["options"]:[])["filter"](c10=>c10?.["kind"]==="allow_once")["length"]===1;return super["autoApprove"](a10,b10)}["updateHooks"]()';
  r = replaceAnyAnchor(
    src,
    'agent-dispatch + 3-mode CodeBuddy permission hook (nbe)',
    [dispatchCodebuddyV125, dispatchCodebuddyOld],
    dispatchCodebuddyPatched,
    (s) => s.includes(dispatchCodebuddyPatched),
  );
  src = r.src;
  report.dispatchPermCodebuddy = r.status;

  // 6x-8) Active/mid-session <agent-dispatch> policy prompt injection in Hub.runNow ({ system, prefix })
  const dispatchPromptOld =
    'T5=await Bvn(this["deps"],q5,B2,!F10||S5["freshNative"],v10),U=L5?.["label"]??null,V=L5?.["model"]?L5["providerName"]??null:null,W={"prompt":S5["seed"]?S5["seed"]+"\\n\\n"+k5["prompt"]:k5["prompt"],';
  const dispatchPromptV125 =
    '_dp=globalThis["__kitsuneAgentDispatch"]?.["getPolicyPrompt"]?.(q5,z6,!F10||S5["freshNative"])||"",_t5=await Bvn(this["deps"],q5,B2,!F10||S5["freshNative"],v10),T5=_dp&&(q5==="claude"||q5==="codex")?(_t5?_t5+"\\n\\n"+_dp:_dp):_t5,U=L5?.["label"]??null,V=L5?.["model"]?L5["providerName"]??null:null,W={"prompt":[_dp&&q5!=="claude"&&q5!=="codex"?_dp:"",S5["seed"]||"",k5["prompt"]]["filter"](Boolean)["join"]("\\n\\n"),';
  const dispatchPromptPatched =
    '_dp=globalThis["__kitsuneAgentDispatch"]?.["getPolicyPrompt"]?.(q5,z6,!F10||S5["freshNative"]),_dps=typeof _dp=="string"?(q5==="claude"?_dp:""):(_dp?.["system"]||""),_dpp=typeof _dp=="string"?(q5!=="claude"?_dp:""):(_dp?.["prefix"]||""),_t5=await Bvn(this["deps"],q5,B2,!F10||S5["freshNative"],v10),T5=_dps?(_t5?_t5+"\\n\\n"+_dps:_dps):_t5,U=L5?.["label"]??null,V=L5?.["model"]?L5["providerName"]??null:null,W={"prompt":[_dpp,S5["seed"]||"",k5["prompt"]]["filter"](Boolean)["join"]("\\n\\n"),';
  r = replaceAnyAnchor(
    src,
    'agent-dispatch active/mid-session policy prompt hook (Hub.runNow)',
    [dispatchPromptV125, dispatchPromptOld],
    dispatchPromptPatched,
    (s) => s.includes(dispatchPromptPatched),
  );
  src = r.src;
  report.dispatchPolicyPrompt = r.status;

  // 6x-9) Dynamic MCP tools in vYc (initialize, tools/list, tools/call) + kYc SSE keepalive + PXi cancel
  const dispatchMcpListOld =
    'case"initialize":{let X=V(),Y=z6["shortForms"]?sJi(TXi(z6,k5,Q5,U,S5,X),_Xi(X)):null;return Za(J9,{"protocolVersion":L5?.["protocolVersion"]||"2025-03-26","capabilities":{"tools":{}},"serverInfo":{"name":"jay","version":j10["version"]??"0.0.0"},...Y?{"instructions":Y}:{}})}case"ping":return Za(J9,{});case"tools/list":{let Z=V(),ad=TXi(z6,k5,Q5,U,S5,Z),ae=z6["shortForms"]?rJi(ad,_Xi(Z)):ad;';
  const dispatchMcpListPatched =
    'case"initialize":{let X=V(),_dt=globalThis["__kitsuneAgentDispatch"]?.["getTools"]?.(v10)??[],Y=z6["shortForms"]?sJi([...TXi(z6,k5,Q5,U,S5,X),..._dt],_Xi(X)):null;return Za(J9,{"protocolVersion":L5?.["protocolVersion"]||"2025-03-26","capabilities":{"tools":{}},"serverInfo":{"name":"jay","version":j10["version"]??"0.0.0"},...Y?{"instructions":Y}:{}})}case"ping":return Za(J9,{});case"tools/list":{let Z=V(),ad=[...TXi(z6,k5,Q5,U,S5,Z),...globalThis["__kitsuneAgentDispatch"]?.["getTools"]?.(v10)??[]],ae=z6["shortForms"]?rJi(ad,_Xi(Z)):ad;';
  r = replaceAnchor(
    src,
    'agent-dispatch MCP initialize/tools/list hook (vYc)',
    dispatchMcpListOld,
    dispatchMcpListPatched,
    (s) => s.includes(dispatchMcpListPatched),
  );
  src = r.src;
  report.dispatchMcpList = r.status;

  const dispatchMcpCallOld =
    'if(af!==Z3t["name"]&&af!==e5t["name"])return U4(J9,-32602,"unknown tool: "+af);';
  const dispatchMcpCallPatched =
    'if(globalThis["__kitsuneAgentDispatch"]?.["handlesTool"]?.(af)){let _dr=await globalThis["__kitsuneAgentDispatch"]["callTool"](af,L5?.["arguments"]??{},v10,F10);return Za(J9,bc(_dr["message"],!_dr["ok"]))}if(af!==Z3t["name"]&&af!==e5t["name"])return U4(J9,-32602,"unknown tool: "+af);';
  r = replaceAnchor(
    src,
    'agent-dispatch MCP tools/call hook (vYc)',
    dispatchMcpCallOld,
    dispatchMcpCallPatched,
    (s) => s.includes(dispatchMcpCallPatched),
  );
  src = r.src;
  report.dispatchMcpCall = r.status;

  const dispatchMcpKeepaliveOld =
    'return b10["gui"]&&mde["has"](c10)||b10["socialData"]===true&&c10===Vet["name"]||b10["messaging"]&&(SXi["has"](c10)||IXi(a10))||b10["askUser"]&&c10===BPe["name"]||c10===OPe["name"]}';
  const dispatchMcpKeepalivePatched =
    'return b10["gui"]&&mde["has"](c10)||b10["socialData"]===true&&c10===Vet["name"]||b10["messaging"]&&(SXi["has"](c10)||IXi(a10))||b10["askUser"]&&c10===BPe["name"]||c10===OPe["name"]||!!globalThis["__kitsuneAgentDispatch"]?.["isLongTool"]?.(c10)}';
  r = replaceAnchor(
    src,
    'agent-dispatch MCP SSE keepalive hook (kYc)',
    dispatchMcpKeepaliveOld,
    dispatchMcpKeepalivePatched,
    (s) => s.includes(dispatchMcpKeepalivePatched),
  );
  src = r.src;
  report.dispatchMcpKeepalive = r.status;

  const dispatchMcpCancelOld =
    'if(!x5||N2["method"]!=="tools/call"||!mde["has"](String(N2["params"]?.["name"])))return U(S5);';
  const dispatchMcpCancelPatched =
    'if(!x5||N2["method"]!=="tools/call"||(!mde["has"](String(N2["params"]?.["name"]))&&!globalThis["__kitsuneAgentDispatch"]?.["isLongTool"]?.(String(N2["params"]?.["name"]))))return U(S5);';
  r = replaceAnchor(
    src,
    'agent-dispatch MCP cancellation hook (PXi)',
    dispatchMcpCancelOld,
    dispatchMcpCancelPatched,
    (s) => s.includes(dispatchMcpCancelPatched),
  );
  src = r.src;
  report.dispatchMcpCancel = r.status;

  // 6x-10) Layer-2 mid-session MCP toolset invalidation: append &dp=<sig> to built-in `jay` MCP URL in Bdr
  const dispatchMcpBdrOld =
    'D2=Hvi(A10,XCe(B2)),E5=nPe();return[{"name":"jay","type":"http","url":Uvi(D2,E5)}]';
  const dispatchMcpBdrPatched =
    'D2=Hvi(A10,XCe(B2)),E5=nPe(),_du=Uvi(D2,E5),_dsig=globalThis["__kitsuneAgentDispatch"]?.["getMcpSignature"]?.(g4,j10)??"0";return[{"name":"jay","type":"http","url":_du+(_du["includes"]("?")?"&":"?")+"dp="+encodeURIComponent(_dsig)}]';
  r = replaceAnchor(
    src,
    'agent-dispatch Layer-2 MCP signature query param in Bdr',
    dispatchMcpBdrOld,
    dispatchMcpBdrPatched,
    (s) => s.includes(dispatchMcpBdrPatched),
  );
  src = r.src;
  report.dispatchMcpSigBdr = r.status;

  // 6x-11) Layer-2 FAe.handshakeFacts so Antigravity shareWarmProcess & spares isolate by dispatch signature
  const dispatchAgyHandshakeOld =
    '["authenticateTimeoutMs"];["onPlan"];["onToolList"];async["prewarm"](a10){';
  const dispatchAgyHandshakePatched =
    '["authenticateTimeoutMs"];["onPlan"];["onToolList"];["handshakeFacts"](a10){let _sk=a10?.["kernelSessionId"]?"antigravity:"+a10["kernelSessionId"]:null,_ds=globalThis["__kitsuneAgentDispatch"]?.["getMcpSignature"]?.("antigravity",_sk)??"0";return{"dispatchSig":_ds}}async["prewarm"](a10){';
  r = replaceAnchor(
    src,
    'agent-dispatch FAe.handshakeFacts warm process isolation',
    dispatchAgyHandshakeOld,
    dispatchAgyHandshakePatched,
    (s) => s.includes(dispatchAgyHandshakePatched),
  );
  src = r.src;
  report.dispatchAgyHandshakeFacts = r.status;

  // 6x-12) Layer-2 KITSUNE_DISPATCH_SIG env in i6t.contributeSpawn for `pi` and `dsh`
  const dispatchPiEnvOld =
    'return k5?b10==="pi"?{"env":{"JAY_PI_MCP_CONFIG":k5}}:{"extraArgs":["--mcp-config",k5],"env":{...cPi},"volatile":[HRe()]}:null';
  const dispatchPiEnvPatched =
    'return k5?b10==="pi"?{"env":{"JAY_PI_MCP_CONFIG":k5,"KITSUNE_DISPATCH_SIG":globalThis["__kitsuneAgentDispatch"]?.["getMcpSignature"]?.("pi",d10??null)??"0"}}:{"extraArgs":["--mcp-config",k5],"env":{...cPi},"volatile":[HRe()]}:null';
  r = replaceAnchor(
    src,
    'agent-dispatch KITSUNE_DISPATCH_SIG env for pi (i6t.contributeSpawn)',
    dispatchPiEnvOld,
    dispatchPiEnvPatched,
    (s) => s.includes(dispatchPiEnvPatched),
  );
  src = r.src;
  report.dispatchPiEnv = r.status;

  const dispatchDshEnvOld =
    'if(!g4)return this["clearAgentConfig"]("dsh",b10,d10),null;let h10=this["writeSpawnFile"]("dsh",b10,g4,d10);return h10?{"extraArgs":["--patch",h10]}:null';
  const dispatchDshEnvPatched =
    'if(!g4)return this["clearAgentConfig"]("dsh",b10,d10),null;let h10=this["writeSpawnFile"]("dsh",b10,g4,d10);return h10?{"extraArgs":["--patch",h10],"env":{"KITSUNE_DISPATCH_SIG":globalThis["__kitsuneAgentDispatch"]?.["getMcpSignature"]?.("dsh",d10??null)??"0"}}:null';
  r = replaceAnchor(
    src,
    'agent-dispatch KITSUNE_DISPATCH_SIG env for dsh (i6t.contributeDshSpawn)',
    dispatchDshEnvOld,
    dispatchDshEnvPatched,
    (s) => s.includes(dispatchDshEnvPatched),
  );
  src = r.src;
  report.dispatchDshEnv = r.status;

  // 6x-13) Notify agent-dispatch when any session is deleted (evicts zombie worker slots, stops orphaned workers, unblocks barrier)
  const dispatchDeleteSessionOld = 'TZs(b10),this["forgetMessagingTarget"](b10);';
  const dispatchDeleteSessionPatched =
    'TZs(b10),this["forgetMessagingTarget"](b10),globalThis["__kitsuneAgentDispatch"]?.["onSessionDeleted"]?.(b10);';
  r = replaceAnchor(
    src,
    'agent-dispatch host.deleteSession cleanup hook',
    dispatchDeleteSessionOld,
    dispatchDeleteSessionPatched,
    (s) => s.includes(dispatchDeleteSessionPatched),
  );
  src = r.src;
  report.dispatchDeleteSession = r.status;

  // 6x-14) Project active agent-dispatch workers onto the parent Brain session's native `backgroundJobs`
  //        in `Host.infoToRow` so the Brain chat stays visibly active (sidebar running dot, composer
  //        Stop button while still allowing follow-up messages, live background strip) without blocking
  //        `<dispatch-result>` wakeups.
  const dispatchParentBgOld =
    'let z6=j10["get"](b10["sessionKey"]),B2=N3s(b10,z6),D2=z6?.["backgroundJobs"]??b10["backgroundJobs"],F10=this["hookVerdictFor"](b10,z6)';
  const dispatchParentBgPatched =
    'let z6=j10["get"](b10["sessionKey"]),B2=N3s(b10,z6),D2=z6?.["backgroundJobs"]??b10["backgroundJobs"],_kdj=globalThis["__kitsuneAgentDispatch"]?.["getBackgroundJobsForParent"]?.(b10["sessionKey"]);if(Array["isArray"](_kdj)&&_kdj["length"]>0){if(Array["isArray"](D2)&&D2["length"]>0){let _ks=new Set(D2["map"](x=>x&&x["id"]));D2=[...D2,..._kdj["filter"](x=>x&&!_ks["has"](x["id"]))]}else D2=_kdj}let F10=this["hookVerdictFor"](b10,z6)';
  r = replaceAnchor(
    src,
    'agent-dispatch Host.infoToRow parent backgroundJobs projection',
    dispatchParentBgOld,
    dispatchParentBgPatched,
    (s) => s.includes(dispatchParentBgPatched),
  );
  src = r.src;
  report.dispatchParentBackgroundJobs = r.status;

  // 6x-15) Cascade user Stop on a Brain session (`Host.stopSession`) to stop active dispatched workers,
  //        cancel queued/blocked DAG tasks, drop buffered wakeups, and close the collaboration dock.
  const dispatchParentStopOld =
    '["stopSession"](a10){this["stopsOwed"]["stop"](a10),this["noteUserStoppedTurn"](a10),this["loom"]["io"]["stop"](a10),this["codexQuestions"]["clear"](a10),this["stopDetachedBackgroundWork"](a10),this["endGoalChain"](a10)}';
  const dispatchParentStopPatched =
    '["stopSession"](a10){this["stopsOwed"]["stop"](a10),this["noteUserStoppedTurn"](a10),this["loom"]["io"]["stop"](a10),this["codexQuestions"]["clear"](a10),this["stopDetachedBackgroundWork"](a10),globalThis["__kitsuneAgentDispatch"]?.["onParentStopped"]?.(a10),this["endGoalChain"](a10)}';
  r = replaceAnchor(
    src,
    'agent-dispatch Host.stopSession parent cascade stop hook',
    dispatchParentStopOld,
    dispatchParentStopPatched,
    (s) => s.includes(dispatchParentStopPatched),
  );
  src = r.src;
  report.dispatchParentStop = r.status;

  // 6y) Backend Telemetry Accuracy Fixes:
  //     1. Unconditional firstByteAt / ttfbMs capture on Runner (bB) independent of analyticsTracker,
  //        persisted into usage-YYYY-MM.ndjson via uve() and LMi(), plus main-process listTrafficCalls fallback.
  //     2. Antigravity bbt.lastStep + FAe single-step HUD cache vs whole-turn turnTotals + Sne.step thought_tokens.
  //     3. AC() skip 2x long-context escalation on turnTotal: true rows.
  //     4. Mistral Vibe turnUsage per-turn delta + sessionTotals preservation + modelMs (in 6w-1a/6w-5 above).

  // 6y-1a) Runner (bB) firstByteAt field
  const runnerTtfbFieldOld = '["snapshot"];["seq"]=0;["abort"]=new AbortController;';
  const runnerTtfbFieldPatched =
    '["snapshot"];["seq"]=0;["firstByteAt"]=null;["abort"]=new AbortController;';
  r = replaceAnchor(
    src,
    'Runner bB firstByteAt field',
    runnerTtfbFieldOld,
    runnerTtfbFieldPatched,
    (s) => s.includes(runnerTtfbFieldPatched),
  );
  src = r.src;
  report.telemetryRunnerTtfbField = r.status;

  // 6y-1b) Runner (bB.applyEvent) unconditional firstByteAt / ttfbMs on first text, reasoning, or tool event
  const runnerTtfbCaptureOld =
    '["applyEvent"](a10){if(!(this["finished"]&&a10["type"]!=="backgroundJobs"&&a10["type"]!=="promptSuggestion")){switch(a10["type"]){';
  const runnerTtfbCapturePatched =
    '["applyEvent"](a10){if(!(this["finished"]&&a10["type"]!=="backgroundJobs"&&a10["type"]!=="promptSuggestion")){if(this["firstByteAt"]===null&&this["snapshot"]["startedAt"]&&((a10["type"]==="text"&&a10["delta"])||(a10["type"]==="reasoning"&&a10["delta"])||a10["type"]==="tool")){let _now=Date["now"](),_tf=Math["max"](0,_now-this["snapshot"]["startedAt"]);this["firstByteAt"]=_now,this["snapshot"]["ttfbMs"]=_tf,this["touch"]("ttfbMs");let _m=globalThis["__kitsuneTtfb"]||(globalThis["__kitsuneTtfb"]={"byTurn":new Map,"bySess":new Map}),_ci=this["sessionKey"]["indexOf"](":"),_sid=_ci>0?this["sessionKey"]["slice"](_ci+1):this["sessionKey"];if(this["taskId"]){_m["byTurn"]["delete"](this["taskId"]);_m["byTurn"]["set"](this["taskId"],_tf);if(_m["byTurn"]["size"]>512)_m["byTurn"]["delete"](_m["byTurn"]["keys"]()["next"]()["value"])}if(_sid){_m["bySess"]["delete"](_sid);_m["bySess"]["set"](_sid,_tf);if(_m["bySess"]["size"]>256)_m["bySess"]["delete"](_m["bySess"]["keys"]()["next"]()["value"])}}switch(a10["type"]){';
  r = replaceAnchor(
    src,
    'Runner bB.applyEvent unconditional TTFT capture',
    runnerTtfbCaptureOld,
    runnerTtfbCapturePatched,
    (s) => s.includes(runnerTtfbCapturePatched),
  );
  src = r.src;
  report.telemetryRunnerTtfbCapture = r.status;

  // 6y-2) uve() persist ttfbMs & cacheWrite into usage-YYYY-MM.ndjson AND preserve modelMs alongside turnTotals
  const uveOld =
    'function uve(b10){let d10=b10["usage"]?.["turnTotals"],f10=bGe(d10?d10["input"]:b10["usage"]?.["inputTokens"]),g4=!!d10||b10["usage"]?.["cachedInputIncluded"]===false,h10=g4?bGe(d10?d10["cachedInput"]:b10["usage"]?.["cachedInputTokens"]):Math["min"](bGe(b10["usage"]?.["cachedInputTokens"]),f10),j10=g4?f10:f10-h10,k5=bGe(d10?d10["output"]:b10["usage"]?.["outputTokens"]),m10=j10+h10+k5>0,p10=d10?null:b10["usage"]?.["modelMs"],q5=typeof p10=="number"&&Number["isFinite"](p10)&&p10>=0;return{"v":1,"id":b10["sessionId"]+":turn-"+b10["turnId"],"ts":new Date(b10["startedAt"])["toISOString"](),"sessionId":b10["sessionId"],"agent":b10["agent"],"provider":b10["usage"]?.["providerName"]?.["trim"]()||b10["agent"],"viaRelay":false,"leg":"direct","model":b10["model"]??"","status":200,"durationMs":q5?Math["round"](p10):q0t,"reqBytes":0,"resBytes":0,"input":j10,"output":k5,"cacheRead":h10,"cacheWrite":0,"reasoning":bGe(b10["usage"]?.["reasoningTokens"]),...m10?{"usageSource":"agent"}:{},"turnTotal":true,"userId":b10["userId"],"accountId":b10["accountId"],"turnId":b10["turnId"],...b10["by"]?{"by":b10["by"]}:{},"repo":null,"workspace":b10["workspace"]}}';
  const uveV1 =
    'function uve(b10){let d10=b10["usage"]?.["turnTotals"],f10=bGe(d10?d10["input"]:b10["usage"]?.["inputTokens"]),g4=!!d10||b10["usage"]?.["cachedInputIncluded"]===false,h10=g4?bGe(d10?d10["cachedInput"]:b10["usage"]?.["cachedInputTokens"]):Math["min"](bGe(b10["usage"]?.["cachedInputTokens"]),f10),j10=g4?f10:f10-h10,k5=bGe(d10?d10["output"]:b10["usage"]?.["outputTokens"]),m10=j10+h10+k5>0,p10=b10["usage"]?.["modelMs"],q5=typeof p10=="number"&&Number["isFinite"](p10)&&p10>=0,_tf=typeof b10["ttfbMs"]=="number"&&Number["isFinite"](b10["ttfbMs"])&&b10["ttfbMs"]>=0?Math["round"](b10["ttfbMs"]):typeof b10["usage"]?.["ttfbMs"]=="number"&&Number["isFinite"](b10["usage"]["ttfbMs"])&&b10["usage"]["ttfbMs"]>=0?Math["round"](b10["usage"]["ttfbMs"]):null;return{"v":1,"id":b10["sessionId"]+":turn-"+b10["turnId"],"ts":new Date(b10["startedAt"])["toISOString"](),"sessionId":b10["sessionId"],"agent":b10["agent"],"provider":b10["usage"]?.["providerName"]?.["trim"]()||b10["agent"],"viaRelay":false,"leg":"direct","model":b10["model"]??"","status":200,"durationMs":q5?Math["round"](p10):q0t,..._tf!=null?{"ttfbMs":_tf}:{},"reqBytes":0,"resBytes":0,"input":j10,"output":k5,"cacheRead":h10,"cacheWrite":0,"reasoning":bGe(b10["usage"]?.["reasoningTokens"]),...m10?{"usageSource":"agent"}:{},"turnTotal":true,"userId":b10["userId"],"accountId":b10["accountId"],"turnId":b10["turnId"],...b10["by"]?{"by":b10["by"]}:{},"repo":null,"workspace":b10["workspace"]}}';
  const uveV2 =
    'function uve(b10){let d10=b10["usage"]?.["turnTotals"],f10=bGe(d10?d10["input"]:b10["usage"]?.["inputTokens"]),g4=!!d10||b10["usage"]?.["cachedInputIncluded"]===false,h10=g4?bGe(d10?d10["cachedInput"]:b10["usage"]?.["cachedInputTokens"]):Math["min"](bGe(b10["usage"]?.["cachedInputTokens"]),f10),j10=g4?f10:f10-h10,k5=bGe(d10?d10["output"]:b10["usage"]?.["outputTokens"]),m10=j10+h10+k5>0,p10=b10["usage"]?.["modelMs"],q5=typeof p10=="number"&&Number["isFinite"](p10)&&p10>=0,_tf=typeof b10["ttfbMs"]=="number"&&Number["isFinite"](b10["ttfbMs"])&&b10["ttfbMs"]>=0?Math["round"](b10["ttfbMs"]):typeof b10["usage"]?.["ttfbMs"]=="number"&&Number["isFinite"](b10["usage"]["ttfbMs"])&&b10["usage"]["ttfbMs"]>=0?Math["round"](b10["usage"]["ttfbMs"]):null;return{"v":1,"id":b10["sessionId"]+":turn-"+b10["turnId"],"ts":new Date(b10["startedAt"])["toISOString"](),"sessionId":b10["sessionId"],"agent":b10["agent"],"provider":b10["usage"]?.["providerName"]?.["trim"]()||b10["agent"],"viaRelay":false,"leg":"direct","model":b10["model"]??"","status":200,"durationMs":q5?Math["round"](p10):q0t,..._tf!=null?{"ttfbMs":_tf}:{},"reqBytes":0,"resBytes":0,"input":j10,"output":k5,"cacheRead":h10,"cacheWrite":bGe(d10?.["cacheWrite"]??b10["usage"]?.["cacheWriteTokens"]),"reasoning":bGe(b10["usage"]?.["reasoningTokens"]),...m10?{"usageSource":"agent"}:{},"turnTotal":true,"userId":b10["userId"],"accountId":b10["accountId"],"turnId":b10["turnId"],...b10["by"]?{"by":b10["by"]}:{},"repo":null,"workspace":b10["workspace"]}}';
  // An input count that already includes the cache also includes cache writes; count them once
  const uvePatched = uveV2
    .replace(
      'j10=g4?f10:f10-h10,',
      '_cw=bGe(d10?.["cacheWrite"]??b10["usage"]?.["cacheWriteTokens"]),j10=g4?f10:Math["max"](0,f10-h10-_cw),',
    )
    .replace('m10=j10+h10+k5>0', 'm10=j10+h10+_cw+k5>0')
    .replace('"cacheWrite":bGe(d10?.["cacheWrite"]??b10["usage"]?.["cacheWriteTokens"])', '"cacheWrite":_cw');
  r = replaceAnyAnchor(
    src,
    'uve() persist ttfbMs, cacheWrite & preserve modelMs with turnTotals',
    [uveV2, uveV1, uveOld],
    uvePatched,
    (s) => s.includes(uvePatched),
  );
  src = r.src;
  report.telemetryUveTtfbAndModelMs = r.status;

  // 6y-2b) mTi pricing table: match deepseek-v4.<n>-flash variants (e.g. deepseek-v4.1-flash-1214)
  const mTiDeepseekFlashOld = '{"pattern":/deepseek-flash|deepseek-v4-flash/i,"price":sd(.3,1.2,.006)}';
  const mTiDeepseekFlashPatched =
    '{"pattern":/deepseek-flash|deepseek-v4(?:\\.\\d+)?-flash/i,"price":sd(.3,1.2,.006)}';
  r = replaceAnchor(
    src,
    'mTi pricing regex match deepseek-v4.<n>-flash',
    mTiDeepseekFlashOld,
    mTiDeepseekFlashPatched,
    (s) => s.includes(mTiDeepseekFlashPatched),
  );
  src = r.src;
  report.pricingDeepseekV4Flash = r.status;

  // 6y-2c) mTi: Kimi K3 rates from https://platform.kimi.ai/docs/pricing/chat (K3.2 Flash was billed as K3)
  const mTiKimiOld =
    '{"pattern":/kimi-k3\\.1/i,"price":{"input":2,"output":10,"cacheRead":.2,"cacheWrite5m":2,"cacheWrite1h":2}},{"pattern":/kimi-k3|kimi-code\\/k3|moonshot.*k3/i,"price":{"input":3,"output":15,"cacheRead":.3,"cacheWrite5m":.3,"cacheWrite1h":.3}}';
  const mTiKimiPatched =
    '{"pattern":/k3\\.2[- ]?flash/i,"price":{"input":.3,"output":1.2,"cacheRead":.006,"cacheWrite5m":.3,"cacheWrite1h":.6}},{"pattern":/kimi-k3\\.1.*highspeed/i,"price":{"input":4,"output":20,"cacheRead":.2,"cacheWrite5m":4,"cacheWrite1h":8}},{"pattern":/kimi-k3\\.1/i,"price":{"input":2,"output":10,"cacheRead":.2,"cacheWrite5m":2,"cacheWrite1h":4}},{"pattern":/kimi-k3|kimi-code\\/k3|moonshot.*k3/i,"price":{"input":3,"output":15,"cacheRead":.3,"cacheWrite5m":3,"cacheWrite1h":6}}';
  r = replaceAnchor(src, 'mTi Kimi K3 series rates', mTiKimiOld, mTiKimiPatched, (s) =>
    s.includes(mTiKimiPatched),
  );
  src = r.src;
  report.pricingKimiK3 = r.status;

  // 6y-2d) ACP agents (OpenCode, Grok, CodeBuddy, Hermes, Kimi fallback) don't say whether inputTokens
  //        includes the cache or outputTokens includes thinking. Derive both from totalTokens.
  const acpTurnUsageOld = '["turnUsage"](a10,b10){return z8(a10,b10)}';
  const acpTurnUsagePatched =
    '["turnUsage"](a10,b10){let _b=z8(a10,b10);if(!b10||typeof b10!="object")return _b;let _n=(..._v)=>_v["find"](_x=>typeof _x=="number"&&Number["isFinite"](_x)&&_x>=0)??null,_in=_b["inputTokens"],_out=_b["outputTokens"],_cr=_b["cachedInputTokens"]??0,_cw=_n(b10["cacheWriteTokens"],b10["cachedWriteTokens"],b10["cached_write_tokens"]),_th=_n(b10["reasoningTokens"],b10["thoughtTokens"],b10["thought_tokens"]),_tot=_n(b10["totalTokens"],b10["total_tokens"]),_ca=_cr+(_cw??0),_ex=_tot!=null&&_in!=null&&_out!=null?_tot-_in-_out:null,_inc=typeof b10["cachedInputIncluded"]=="boolean"?b10["cachedInputIncluded"]:_in==null?null:!(_ca>_in||_ca>0&&_ex!=null&&(_ex===_ca||_ex===_ca+(_th??0)));if(_th&&_ex!=null&&_ex===(_inc===false?_ca:0)+_th)_out+=_th;return{..._b,"outputTokens":_out,"turnOutputTokens":_out,..._inc!=null?{"cachedInputTokens":_cr,"cachedInputIncluded":_inc}:{},..._cw!=null?{"cacheWriteTokens":_cw}:{},..._th!=null?{"reasoningTokens":_th}:{}}}';
  r = replaceAnchor(src, 'ACP base turnUsage cache & thinking accounting', acpTurnUsageOld, acpTurnUsagePatched, (s) =>
    s.includes(acpTurnUsagePatched),
  );
  src = r.src;
  report.telemetryAcpTurnUsage = r.status;

  // 6y-2e) Kimi promptUsage: keep fresh input, cache reads and cache writes apart
  const kimiUsageOld =
    '{"inputTokens":c10["inputOther"]+c10["inputCacheRead"]+c10["inputCacheCreation"],"outputTokens":c10["output"],"cachedReadTokens":c10["inputCacheRead"]}';
  const kimiUsagePatched =
    '{"inputTokens":c10["inputOther"],"outputTokens":c10["output"],"cachedReadTokens":c10["inputCacheRead"],"cacheWriteTokens":c10["inputCacheCreation"],"cachedInputIncluded":false}';
  r = replaceAnchor(src, 'Kimi promptUsage cache split', kimiUsageOld, kimiUsagePatched, (s) =>
    s.includes(kimiUsagePatched),
  );
  src = r.src;
  report.telemetryKimiUsage = r.status;

  // 6y-2f) Pi M2c: cache writes were added to fresh input
  const piUsageOld =
    'c10["input"]=(c10["input"]??0)+(f10??0)+(b10["cacheWrite"]??0),c10["cached"]=(c10["cached"]??0)+(h10??0),j10>0?{"inputTokens":f10,"outputTokens":g4,"cachedInputTokens":h10,"cachedInputIncluded":false,"turnTotals":{"input":c10["input"],"output":c10["turnOutput"],"cachedInput":c10["cached"]},';
  const piUsagePatched =
    'c10["input"]=(c10["input"]??0)+(f10??0),c10["cacheWrite"]=(c10["cacheWrite"]??0)+(b10["cacheWrite"]??0),c10["cached"]=(c10["cached"]??0)+(h10??0),j10>0?{"inputTokens":f10,"outputTokens":g4,"cachedInputTokens":h10,"cacheWriteTokens":b10["cacheWrite"]??0,"cachedInputIncluded":false,"turnTotals":{"input":c10["input"],"output":c10["turnOutput"],"cachedInput":c10["cached"],"cacheWrite":c10["cacheWrite"]},';
  r = replaceAnchor(src, 'Pi turnTotals cache write split', piUsageOld, piUsagePatched, (s) =>
    s.includes(piUsagePatched),
  );
  src = r.src;
  report.telemetryPiUsage = r.status;

  // 6y-3) OMi/DMi/LMi persist ttfbMs for direct turns & first Claude/Codex call of turn
  const omiLmiOld =
    'function OMi(b10,c10,d10,f10){try{if(!d10||!Tkt()||!c10["startedAt"])return;let g4=b10["indexOf"](":");if(g4<0)return;let h10=b10["slice"](0,g4),j10=b10["slice"](g4+1);if(h10==="claude"||h10==="codex"){LMi(b10,c10["startedAt"],FMi(h10,j10,c10,d10,f10));return}ABn({"ledgerDir":ki(),"sessionId":j10,"agent":h10,"turnId":c10["taskId"]||String(c10["startedAt"]),"startedAt":c10["startedAt"],"model":c10["model"]??null,"usage":c10["usage"]??null,"workspace":d10["workdir"],"userId":ds(),"accountId":d10["accountId"],"by":f10["by"]})}finally{G7e["delete"](b10)}}function DMi(a10,b10,c10,d10){try{if(!c10||!Tkt()||!b10["startedAt"])return 0;let f10=a10["indexOf"](":"),g4=f10<0?"":a10["slice"](0,f10);return g4!=="claude"&&g4!=="codex"?0:LMi(a10,b10["startedAt"],FMi(g4,a10["slice"](f10+1),b10,c10,d10))}catch{return 0}}function NMi(a10){for(let b10 of G7e["keys"]())a10["has"](b10)||G7e["delete"](b10)}function LMi(b10,c10,d10){let f10=G7e["get"](b10);(!f10||f10["startedAt"]!==c10)&&(f10={"startedAt":c10,"said":new Map},G7e["set"](b10,f10));let g4=0;for(let h10 of d10){let j10=h10["model"]+"|"+h10["input"]+"|"+h10["output"]+"|"+h10["cacheRead"]+"|"+h10["cacheWrite"]+"|"+h10["durationMs"]+"|"+(h10["by"]??"");f10["said"]["get"](h10["id"])!==j10&&mGe(ki(),[h10])===1&&(f10["said"]["set"](h10["id"],j10),g4++)}return g4}';
  const omiLmiPatched =
    'function OMi(b10,c10,d10,f10){try{if(!d10||!Tkt()||!c10["startedAt"])return;let g4=b10["indexOf"](":");if(g4<0)return;let h10=b10["slice"](0,g4),j10=b10["slice"](g4+1);if(h10==="claude"||h10==="codex"){LMi(b10,c10["startedAt"],FMi(h10,j10,c10,d10,f10),c10["ttfbMs"]);return}ABn({"ledgerDir":ki(),"sessionId":j10,"agent":h10,"turnId":c10["taskId"]||String(c10["startedAt"]),"startedAt":c10["startedAt"],"model":c10["model"]??null,"usage":c10["usage"]??null,"ttfbMs":c10["ttfbMs"]??null,"workspace":d10["workdir"],"userId":ds(),"accountId":d10["accountId"],"by":f10["by"]})}finally{G7e["delete"](b10)}}function DMi(a10,b10,c10,d10){try{if(!c10||!Tkt()||!b10["startedAt"])return 0;let f10=a10["indexOf"](":"),g4=f10<0?"":a10["slice"](0,f10);return g4!=="claude"&&g4!=="codex"?0:LMi(a10,b10["startedAt"],FMi(g4,a10["slice"](f10+1),b10,c10,d10),b10["ttfbMs"])}catch{return 0}}function NMi(a10){for(let b10 of G7e["keys"]())a10["has"](b10)||G7e["delete"](b10)}function LMi(b10,c10,d10,_tf){let f10=G7e["get"](b10);(!f10||f10["startedAt"]!==c10)&&(f10={"startedAt":c10,"said":new Map},G7e["set"](b10,f10));let g4=0,_hasTf=typeof _tf=="number"&&Number["isFinite"](_tf)&&_tf>=0;for(let _idx=0;_idx<d10["length"];_idx++){let h10=d10[_idx],_row=_idx===0&&_hasTf&&typeof h10["ttfbMs"]!="number"?{...h10,"ttfbMs":Math["round"](_tf)}:h10,j10=_row["model"]+"|"+_row["input"]+"|"+_row["output"]+"|"+_row["cacheRead"]+"|"+_row["cacheWrite"]+"|"+_row["durationMs"]+"|"+(_row["by"]??"")+"|"+(_row["ttfbMs"]??"");f10["said"]["get"](_row["id"])!==j10&&mGe(ki(),[_row])===1&&(f10["said"]["set"](_row["id"],j10),g4++)}return g4}';
  r = replaceAnchor(
    src,
    'OMi/DMi/LMi persist ttfbMs to usage ledger',
    omiLmiOld,
    omiLmiPatched,
    (s) => s.includes(omiLmiPatched),
  );
  src = r.src;
  report.telemetryOmiLmiTtfb = r.status;

  // 6y-4) Main-process listTrafficCalls fallback enrichment from globalThis.__kitsuneTtfb across traffic-lane IPC
  const listCallsTtfbOld =
    'v10=await Iee()["calls"]({...u10,"cursor":q5,"limit":d10["limit"]});c10["client"]["send"]({"type":"trafficCalls","fromMs":d10["fromMs"],"toMs":d10["toMs"],"cursor":q5,"rows":v10["rows"],';
  const listCallsTtfbPatched =
    'v10=await Iee()["calls"]({...u10,"cursor":q5,"limit":d10["limit"]});{let _tm=globalThis["__kitsuneTtfb"];if(_tm&&Array["isArray"](v10?.["rows"]))v10={...v10,"rows":v10["rows"]["map"]((_r,_ri)=>{if(typeof _r?.["ttfbMs"]=="number"&&Number["isFinite"](_r["ttfbMs"]))return _r;let _tid=_r?.["turnId"]||(typeof _r?.["id"]=="string"&&_r["id"]["includes"](":turn-")?_r["id"]["slice"](_r["id"]["indexOf"](":turn-")+6):null),_tf=_tid&&_tm["byTurn"]?.["has"](_tid)?_tm["byTurn"]["get"](_tid):_ri===0&&q5===0&&_r?.["sessionId"]&&_tm["bySess"]?.["has"](_r["sessionId"])?_tm["bySess"]["get"](_r["sessionId"]):null;return _tf!=null?{..._r,"ttfbMs":_tf}:_r})}}c10["client"]["send"]({"type":"trafficCalls","fromMs":d10["fromMs"],"toMs":d10["toMs"],"cursor":q5,"rows":v10["rows"],';
  r = replaceAnchor(
    src,
    'listTrafficCalls main-process __kitsuneTtfb fallback enrichment',
    listCallsTtfbOld,
    listCallsTtfbPatched,
    (s) => s.includes(listCallsTtfbPatched),
  );
  src = r.src;
  report.telemetryListCallsMainTtfb = r.status;

  // 6y-5) bbt track lastStep single-step prompt usage from latest PLANNER_RESPONSE
  const bbtOld =
    'bbt=class{["tail"];["input"]=0;["output"]=0;["cached"]=0;["context"]=null;["checkpoints"]=[];["steps"]=[];constructor(a10,b10=null){this["tail"]=new Kw(a10),b10==null?this["tail"]["skipToEnd"]():this["tail"]["startAt"](b10)}["read"](){let a10=c10=>typeof c10=="number"&&Number["isFinite"](c10)&&c10>=0?c10:0,b10=false;for(let c10 of this["tail"]["read"]())c10["type"]==="CHECKPOINT"&&this["checkpoints"]["push"]({"atTokens":this["context"]}),c10["type"]==="PLANNER_RESPONSE"&&(this["input"]+=a10(c10["input_tokens"]),this["output"]+=a10(c10["output_tokens"]),this["cached"]+=a10(c10["cache_read_tokens"]),this["context"]=Nos(c10)??this["context"],this["steps"]["push"](typeof c10["step_index"]=="number"?c10["step_index"]:null),b10=true);return b10}';
  const bbtPatched =
    'bbt=class{["tail"];["input"]=0;["output"]=0;["cached"]=0;["lastStep"]=null;["context"]=null;["checkpoints"]=[];["steps"]=[];constructor(a10,b10=null){this["tail"]=new Kw(a10),b10==null?this["tail"]["skipToEnd"]():this["tail"]["startAt"](b10)}["read"](){let a10=c10=>typeof c10=="number"&&Number["isFinite"](c10)&&c10>=0?c10:0,b10=false;for(let c10 of this["tail"]["read"]())c10["type"]==="CHECKPOINT"&&this["checkpoints"]["push"]({"atTokens":this["context"]}),c10["type"]==="PLANNER_RESPONSE"&&((()=>{let _in=a10(c10["input_tokens"]),_out=a10(c10["output_tokens"]),_ca=a10(c10["cache_read_tokens"]);this["input"]+=_in,this["output"]+=_out,this["cached"]+=_ca,this["lastStep"]={"input":_in,"output":_out,"cached":_ca}})(),this["context"]=Nos(c10)??this["context"],this["steps"]["push"](typeof c10["step_index"]=="number"?c10["step_index"]:null),b10=true);return b10}';
  r = replaceAnchor(
    src,
    'bbt record lastStep single-step PLANNER_RESPONSE tokens',
    bbtOld,
    bbtPatched,
    (s) => s.includes(bbtPatched),
  );
  src = r.src;
  report.telemetryBbtLastStep = r.status;

  // 6y-6) Sne.step & Nbt.usage() accumulate swarm thought_tokens / thinking_tokens
  const sneSpentOld = '["spent"]={"input":0,"output":0,"cached":0};["outputSum"]=0;';
  const sneSpentPatched = '["spent"]={"input":0,"output":0,"cached":0,"thought":0};["outputSum"]=0;';
  r = replaceAnchor(
    src,
    'Sne.spent add thought field',
    sneSpentOld,
    sneSpentPatched,
    (s) => s.includes(sneSpentPatched),
  );
  src = r.src;
  report.telemetrySneSpent = r.status;

  const sneStepOld =
    'this["spent"]["input"]+=f10(b10["input_tokens"]),this["spent"]["output"]+=f10(b10["output_tokens"]),this["spent"]["cached"]+=f10(b10["cache_read_tokens"]),this["outputSum"]+=f10(b10["output_tokens"]),';
  const sneStepPatched =
    'this["spent"]["input"]+=f10(b10["input_tokens"]),this["spent"]["output"]+=f10(b10["output_tokens"]),this["spent"]["cached"]+=f10(b10["cache_read_tokens"]),this["spent"]["thought"]+=f10(b10["thought_tokens"]??b10["thinking_tokens"]),this["outputSum"]+=f10(b10["output_tokens"]),';
  r = replaceAnchor(
    src,
    'Sne.step sum thought_tokens / thinking_tokens',
    sneStepOld,
    sneStepPatched,
    (s) => s.includes(sneStepPatched),
  );
  src = r.src;
  report.telemetrySneStepThought = r.status;

  const nbtUsageOld =
    '["usage"](){let a10={"input":0,"output":0,"cached":0};for(let b10 of this["members"]["values"]())a10["input"]+=b10["fold"]["spent"]["input"],a10["output"]+=b10["fold"]["spent"]["output"],a10["cached"]+=b10["fold"]["spent"]["cached"];return a10}';
  const nbtUsagePatched =
    '["usage"](){let a10={"input":0,"output":0,"cached":0,"thought":0};for(let b10 of this["members"]["values"]())a10["input"]+=b10["fold"]["spent"]["input"],a10["output"]+=b10["fold"]["spent"]["output"],a10["cached"]+=b10["fold"]["spent"]["cached"],a10["thought"]+=b10["fold"]["spent"]["thought"]??0;return a10}';
  r = replaceAnchor(
    src,
    'Nbt.usage() include swarm thought tokens',
    nbtUsageOld,
    nbtUsagePatched,
    (s) => s.includes(nbtUsagePatched),
  );
  src = r.src;
  report.telemetryNbtUsageThought = r.status;

  // 6y-7) FAe.reportCalls + FAe.ownRoundUsage + FAe.turnUsage: single-step HUD cache vs turnTotals + clean modelMs
  const faeReportCallsOld =
    'let j10=d10["swarm"]["usage"]();e3["emit"]({"type":"usage","usage":{...z8(b10,{"inputTokens":g4["input"]+j10["input"],"outputTokens":g4["output"]+j10["output"],"cachedReadTokens":g4["cached"]+j10["cached"]}),"cachedInputIncluded":false,"usageDeltaTokens":g4["input"]+g4["output"]+g4["cached"]+j10["input"]+j10["output"]+j10["cached"]}})';
  const faeReportCallsPatched =
    'let j10=d10["swarm"]["usage"](),_ls=g4["lastStep"],_tIn=g4["input"]+j10["input"],_tOut=g4["output"]+j10["output"],_tCa=g4["cached"]+j10["cached"];e3["emit"]({"type":"usage","usage":{...z8(b10,{"inputTokens":_ls?_ls["input"]:_tIn,"outputTokens":_tOut,"cachedReadTokens":_ls?_ls["cached"]:_tCa}),"cachedInputIncluded":false,"turnTotals":{"input":_tIn,"output":_tOut,"cachedInput":_tCa},"usageDeltaTokens":_tIn+_tOut+_tCa,...(j10["thought"]??0)>0?{"reasoningTokens":j10["thought"]}:{}}})';
  r = replaceAnchor(
    src,
    'FAe.reportCalls single-step HUD cache vs turnTotals',
    faeReportCallsOld,
    faeReportCallsPatched,
    (s) => s.includes(faeReportCallsPatched),
  );
  src = r.src;
  report.telemetryFaeReportCalls = r.status;

  const faeTurnUsageOld =
    '["ownRoundUsage"](b10){let d10=this["records"]["get"](b10);if(!d10)return super["ownRoundUsage"](b10);let{calls:e3}=d10,f10=d10["swarm"]["usage"](),[g4,h10,j10]=[e3["input"]+f10["input"],e3["output"]+f10["output"],e3["cached"]+f10["cached"]],k5=this["modelMs"](d10,h10);return{...z8(b10,{"inputTokens":g4,"outputTokens":h10,"cachedReadTokens":j10}),"cachedInputIncluded":false,"usageDeltaTokens":g4+h10+j10,...k5!=null?{"modelMs":k5}:{}}}["modelMs"](a10,b10){if(b10==null||b10!==a10["calls"]["output"])return null;try{return a10["calls"]["modelMs"](c10=>a10["callTimes"](a10["conversation"],c10))}catch{return null}}["turnUsage"](b10,e3){let j10=G10=>typeof G10=="number"?G10:null,k5=j10(e3?.["inputTokens"]),n10=j10(e3?.["outputTokens"]),q5=j10(e3?.["cachedReadTokens"]),v10=this["records"]["get"](b10),x5=v10?.["heldUsage"],y4=v10?.["swarm"]["usage"]()??{"input":0,"output":0,"cached":0},z6=y4["input"]+y4["output"]+y4["cached"],A10=k5!=null&&n10!=null?k5+n10+(q5??0)+(x5?x5["input"]+x5["output"]+x5["cached"]:0)+z6:null;z6&&e3&&typeof e3=="object"&&(e3={...e3,"inputTokens":(k5??0)+y4["input"],"outputTokens":(n10??0)+y4["output"],"cachedReadTokens":(q5??0)+y4["cached"]});let B2=v10&&!v10["agyUsed"]?Los(v10["brain"]+"/logs/transcript.jsonl"):null;v10?.["agyUsed"]||(B2!=null?b10["contextUsed"]=B2:A10!=null&&!b10["steered"]&&!b10["toolIdentity"]?.["size"]&&(b10["contextUsed"]=A10));let D2=j10(e3?.["thoughtTokens"]),E5=z8(b10,e3),F10=v10?this["modelMs"](v10,E5["outputTokens"]):null;return{...E5,"cachedInputIncluded":false,...A10!=null?{"usageDeltaTokens":A10}:{},...D2!=null?{"reasoningTokens":D2}:{},...F10!=null?{"modelMs":F10}:{}}}';
  const faeTurnUsagePatched =
    '["ownRoundUsage"](b10){let d10=this["records"]["get"](b10);if(!d10)return super["ownRoundUsage"](b10);let{calls:e3}=d10,f10=d10["swarm"]["usage"](),[g4,h10,j10]=[e3["input"]+f10["input"],e3["output"]+f10["output"],e3["cached"]+f10["cached"]],k5=f10["output"]?null:this["modelMs"](d10,e3["output"]),_ls=e3["lastStep"];return{...z8(b10,{"inputTokens":_ls?_ls["input"]:g4,"outputTokens":h10,"cachedReadTokens":_ls?_ls["cached"]:j10}),"cachedInputIncluded":false,"turnTotals":{"input":g4,"output":h10,"cachedInput":j10},"usageDeltaTokens":g4+h10+j10,...(f10["thought"]??0)>0?{"reasoningTokens":f10["thought"]}:{},...k5!=null?{"modelMs":k5}:{}}}["modelMs"](a10,b10){if(b10==null||b10!==a10["calls"]["output"])return null;try{return a10["calls"]["modelMs"](c10=>a10["callTimes"](a10["conversation"],c10))}catch{return null}}["turnUsage"](b10,e3){let j10=G10=>typeof G10=="number"?G10:null,v10=this["records"]["get"](b10);v10?.["calls"]?.["read"]?.();let _hasC=!!v10?.["calls"]?.["steps"]?.["length"],k5=j10(e3?.["inputTokens"])??(_hasC?v10["calls"]["input"]:null),n10=j10(e3?.["outputTokens"])??(_hasC?v10["calls"]["output"]:null),q5=j10(e3?.["cachedReadTokens"])??(_hasC?v10["calls"]["cached"]:null),x5=v10?.["heldUsage"],y4=v10?.["swarm"]["usage"]()??{"input":0,"output":0,"cached":0,"thought":0},z6=y4["input"]+y4["output"]+y4["cached"],A10=k5!=null&&n10!=null?k5+n10+(q5??0)+(x5?x5["input"]+x5["output"]+x5["cached"]:0)+z6:null,_totIn=k5!=null||z6?(k5??0)+y4["input"]:null,_totOut=n10!=null||z6?(n10??0)+y4["output"]:null,_totCa=q5!=null||z6?(q5??0)+y4["cached"]:null,_ls=v10?.["calls"]?.["lastStep"]??null,_stepU=_totIn!=null||_totOut!=null||_totCa!=null?{...(e3&&typeof e3=="object"?e3:{}),"inputTokens":_ls?_ls["input"]:_totIn,"outputTokens":_totOut,"cachedReadTokens":_ls?_ls["cached"]:_totCa}:e3;let B2=v10&&!v10["agyUsed"]?Los(v10["brain"]+"/logs/transcript.jsonl"):null;v10?.["agyUsed"]||(B2!=null?b10["contextUsed"]=B2:A10!=null&&!b10["steered"]&&!b10["toolIdentity"]?.["size"]&&(b10["contextUsed"]=A10));let _ct=j10(e3?.["thoughtTokens"]),_st=y4["thought"]??0,D2=_ct!=null||_st>0?(_ct??0)+_st:null,E5=z8(b10,_stepU),F10=v10&&!y4["output"]?this["modelMs"](v10,n10):null,_tt=_totIn!=null||_totOut!=null||_totCa!=null?{"input":_totIn??0,"output":_totOut??0,"cachedInput":_totCa??0}:null;return{...E5,"cachedInputIncluded":false,..._tt?{"turnTotals":_tt}:{},...A10!=null?{"usageDeltaTokens":A10}:{},...D2!=null?{"reasoningTokens":D2}:{},...F10!=null?{"modelMs":F10}:{}}}';
  r = replaceAnchor(
    src,
    'FAe.ownRoundUsage/turnUsage single-step HUD cache vs turnTotals + clean modelMs + swarm thoughtTokens',
    faeTurnUsageOld,
    faeTurnUsagePatched,
    (s) => s.includes(faeTurnUsagePatched),
  );
  src = r.src;
  report.telemetryFaeTurnUsage = r.status;

  // 6y-8) AC() skip 2x long-context tier escalation on multi-step turnTotal: true ledger rows
  const acLongOld =
    'let j10=f10["find"](z6=>z6["pattern"]["test"](b10["model"]));if(!j10)return null;let k5=yRc(j10["price"],g4,b10["ts"]),';
  const acLongPatched =
    'let j10=f10["find"](z6=>z6["pattern"]["test"](b10["model"]));if(!j10)return null;let k5=yRc(j10["price"],b10["turnTotal"]?0:g4,b10["ts"]),';
  r = replaceAnchor(
    src,
    'AC() skip long-context escalation on turnTotal: true rows',
    acLongOld,
    acLongPatched,
    (s) => s.includes(acLongPatched),
  );
  src = r.src;
  report.telemetryAcLongTurnTotal = r.status;

  // 6z) Account-Rotation Conversation Context Carryover Fixes:
  //     1. Implement FAe.nativeSessionExists (Antigravity) & makeMistralVibeDriver.nativeSessionExists (Vibe, in 6w-1a)
  //        and fix ebe.nativeSessionExists (OpenCode XDG_DATA_HOME check) so Hub MZr detects missing native sessions
  //        on switched accounts and seeds the transcript cleanly.
  //     2. Universal ACP Nis + Ww.runTurn defense-in-depth fallback: when session/load is refused and falls back
  //        to session/new, flag freshFallback: true and seed the prompt from continuation.history() (updating aM.opening).
  //     3. Harden tvn(), nvn(), and WXr() in KXr: preserve non-"continue" failed unanswered turns (step-0 quota/auth/
  //        gateway errors), skip bare failed "continue" retries, include steers & interrupted/textless toolCalls,
  //        append an interrupted-turn resumption note, and clamp oversized single entries (head + tail).

  // 6z-1) Antigravity FAe.nativeSessionExists
  const faeNativeOld = '["tui"](a10){return this["print"]["tui"](a10)}}});';
  const faeNativePatched =
    '["tui"](a10){return this["print"]["tui"](a10)}["nativeSessionExists"](a10){let b10=typeof a10?.["sessionId"]=="string"?a10["sessionId"]["trim"]():"";if(!b10||b10==="."||b10===".."||/[\\\\\\/]/["test"](b10))return false;let c10=BB(a10||{})||G0n["default"]["homedir"]();return Ubt["default"]["existsSync"](Pos(b10,c10))}}});';
  r = replaceAnchor(
    src,
    'FAe.nativeSessionExists Antigravity account home check',
    faeNativeOld,
    faeNativePatched,
    (s) => s.includes(faeNativePatched),
  );
  src = r.src;
  report.rotationAgyNativeSessionExists = r.status;

  // 6z-2) OpenCode ebe.nativeSessionExists XDG_DATA_HOME awareness
  const ebeNativeOld =
    '["nativeSessionExists"](a10){return Xls(a10["sessionId"],a10["env"]?.["JAY_SANDBOX_HOME"]||void 0)}';
  const ebeNativePatched =
    '["nativeSessionExists"](a10){let _id=typeof a10?.["sessionId"]=="string"?a10["sessionId"]["trim"]():"";if(!_id)return false;let _xdg=typeof a10?.["env"]?.["XDG_DATA_HOME"]=="string"?a10["env"]["XDG_DATA_HOME"]["trim"]():"";if(_xdg){try{let _p=require("node:path"),_fs=require("node:fs"),_dir=_p["join"](_xdg,"opencode"),_db=_p["join"](_dir,"opencode.db"),_cat=JAe(_db);if(_cat?.["has"](_id))return true;try{for(let _f of _fs["readdirSync"](_dir)["sort"]())if(/^opencode-[A-Za-z0-9._-]+\\.db$/["test"](_f)&&JAe(_p["join"](_dir,_f))?.["has"](_id))return true}catch{}return false}catch{return true}}return Xls(_id,a10?.["env"]?.["JAY_SANDBOX_HOME"]||void 0)}';
  r = replaceAnchor(
    src,
    'ebe.nativeSessionExists OpenCode XDG_DATA_HOME check',
    ebeNativeOld,
    ebeNativePatched,
    (s) => s.includes(ebeNativePatched),
  );
  src = r.src;
  report.rotationOpencodeNativeSessionExists = r.status;

  // 6z-3) ACP Nis mark freshFallback: true when session/load refusal falls back to session/new
  const nisOld =
    'let d10=async()=>{let g4=await c10(b10["request"]("session/new",a10["newParams"]()));if(g4["error"])return a10["reusableIdle"]&&!iI(g4["error"])&&!b10["isAlive"]()?{"kind":"warm-lost"}:{"kind":"error","error":sI(g4["error"],"session/new failed")};let h10=g4["result"]?.["sessionId"]??g4["result"]?.["session_id"]??null;return h10?(a10["emitSession"](h10),{"kind":"ok","sessionId":h10,"session":g4["result"]??null}):{"kind":"error","error":a10["id"]+" returned no session id"}};if(!a10["sessionId"])return d10();a10["setReplaying"](!a10["resumes"]);let f10;try{f10=await c10(b10["request"](a10["resumes"]?"session/resume":"session/load",a10["loadParams"](a10["sessionId"]),3e4)["catch"](()=>({})))}finally{a10["setReplaying"](false)}return a10["reusableIdle"]&&!iI(f10?.["error"])&&!b10["isAlive"]()?{"kind":"warm-lost"}:iI(f10?.["error"])?(a10["log"]?.("["+a10["id"]+"] session/load refused "+a10["sessionId"]+" ("+sI(f10["error"],"session/load failed")+"); opening a fresh session"),d10()):(a10["emitSession"](a10["sessionId"]),{"kind":"ok","sessionId":a10["sessionId"],"session":f10?.["result"]??null})}';
  const nisPatched =
    'let d10=async(_fb=false)=>{let g4=await c10(b10["request"]("session/new",a10["newParams"]()));if(g4["error"])return a10["reusableIdle"]&&!iI(g4["error"])&&!b10["isAlive"]()?{"kind":"warm-lost"}:{"kind":"error","error":sI(g4["error"],"session/new failed")};let h10=g4["result"]?.["sessionId"]??g4["result"]?.["session_id"]??null;return h10?(a10["emitSession"](h10),{"kind":"ok","sessionId":h10,"session":g4["result"]??null,..._fb?{"freshFallback":true}:{}}):{"kind":"error","error":a10["id"]+" returned no session id"}};if(!a10["sessionId"])return d10();a10["setReplaying"](!a10["resumes"]);let f10;try{f10=await c10(b10["request"](a10["resumes"]?"session/resume":"session/load",a10["loadParams"](a10["sessionId"]),3e4)["catch"](()=>({})))}finally{a10["setReplaying"](false)}return a10["reusableIdle"]&&!iI(f10?.["error"])&&!b10["isAlive"]()?{"kind":"warm-lost"}:iI(f10?.["error"])?(a10["log"]?.("["+a10["id"]+"] session/load refused "+a10["sessionId"]+" ("+sI(f10["error"],"session/load failed")+"); opening a fresh session"),d10(true)):(a10["emitSession"](a10["sessionId"]),{"kind":"ok","sessionId":a10["sessionId"],"session":f10?.["result"]??null})}';
  r = replaceAnchor(
    src,
    'ACP Nis freshFallback flag on session/load refusal',
    nisOld,
    nisPatched,
    (s) => s.includes(nisPatched),
  );
  src = r.src;
  report.rotationAcpNisFreshFallback = r.status;

  // 6z-4) Ww.runTurn defense-in-depth transcript seeding on bT.freshFallback
  const wwRunTurnOld =
    'ae=bT["sessionId"];let bV=bT["session"];try{await bo(this["applySelection"](as,ae,b10,bV,at,k5))}catch(ct){if(ct===b0n)throw ct;return ar&&!as["isAlive"]()?PAe:{"ok":false,"text":"","error":ct instanceof Error?ct["message"]:String(ct),"stopReason":"error","sessionId":ae}}if(ag&&(await bo(this["awaitAgentIdle"](b10,ae,ag["parkedAt"],k5["signal"])),!k5["signal"]["aborted"]&&!as["isAlive"]()))return ag["idle"]?PAe:{"ok":false,"text":"","error":this["id"]+" exited while it was holding the session\'s background work","stopReason":"error","sessionId":ae};bz=Date["now"]();let bX=(cy,cz)=>{let cE=as["request"]("session/prompt",{"sessionId":ae,"prompt":Yis(cy,cz)},{"idleMs":this["cfg"]["promptTimeoutMs"]});aX["add"](cE);let cG=()=>{aX["delete"](cE)};return cE["then"](cG,cG),cE},bZ=b10["attachments"]||[],ca=cy=>(bv["since"]=Date["now"](),this["holdTurn"](b10,ae,at,k5,()=>cy()||!as["isAlive"]())["finally"](()=>{bv["ms"]+=Date["now"]()-(bv["since"]??Date["now"]()),bv["since"]=null})),ce=await bo(aM?aM["run"](bX,bZ,k5,at,()=>as["isAlive"](),cy=>(bv["ran"]=true,ca(cy))):bX(b10["prompt"],bZ));';
  const wwRunTurnPatched =
    'ae=bT["sessionId"];let _prompt=b10["prompt"];if(bT["freshFallback"]&&b10["continuation"]?.["history"]&&typeof tvn=="function"){try{let _hist=await bo(b10["continuation"]["history"]()),_seed=Array["isArray"](_hist)?tvn(_hist,void 0,_prompt):null;if(_seed&&!_prompt["startsWith"]("<prior-conversation ")&&!_prompt["startsWith"]("<fork-context ")){_prompt=_seed+"\\n\\n"+_prompt;if(aM&&typeof aM=="object")aM["opening"]=_prompt;this["cfg"]["log"]?.("["+this["id"]+"] session/load fell back to fresh session; seeded prompt from transcript")}}catch(_se){if(_se===b0n)throw _se}}let bV=bT["session"];try{await bo(this["applySelection"](as,ae,b10,bV,at,k5))}catch(ct){if(ct===b0n)throw ct;return ar&&!as["isAlive"]()?PAe:{"ok":false,"text":"","error":ct instanceof Error?ct["message"]:String(ct),"stopReason":"error","sessionId":ae}}if(ag&&(await bo(this["awaitAgentIdle"](b10,ae,ag["parkedAt"],k5["signal"])),!k5["signal"]["aborted"]&&!as["isAlive"]()))return ag["idle"]?PAe:{"ok":false,"text":"","error":this["id"]+" exited while it was holding the session\'s background work","stopReason":"error","sessionId":ae};bz=Date["now"]();let bX=(cy,cz)=>{let cE=as["request"]("session/prompt",{"sessionId":ae,"prompt":Yis(cy,cz)},{"idleMs":this["cfg"]["promptTimeoutMs"]});aX["add"](cE);let cG=()=>{aX["delete"](cE)};return cE["then"](cG,cG),cE},bZ=b10["attachments"]||[],ca=cy=>(bv["since"]=Date["now"](),this["holdTurn"](b10,ae,at,k5,()=>cy()||!as["isAlive"]())["finally"](()=>{bv["ms"]+=Date["now"]()-(bv["since"]??Date["now"]()),bv["since"]=null})),ce=await bo(aM?aM["run"](bX,bZ,k5,at,()=>as["isAlive"](),cy=>(bv["ran"]=true,ca(cy))):bX(_prompt,bZ));';
  r = replaceAnchor(
    src,
    'Ww.runTurn freshFallback transcript seeding',
    wwRunTurnOld,
    wwRunTurnPatched,
    (s) => s.includes(wwRunTurnPatched),
  );
  src = r.src;
  report.rotationAcpRunTurnFallbackSeed = r.status;

  // 6z-5) Harden tvn(), nvn(), and WXr() in KXr (keep HQe and GXr untouched)
  const kxrOld =
    'function tvn(b10,c10=evn,d10){let f10=b10["filter"](k5=>HT(k5)||HQe(k5)),g4=-1;f10["forEach"]((k5,m10)=>{HT(k5)&&(g4=m10)});let h10=WXr(f10["slice"](0,g4+1),gKa,c10),j10=nvn(f10["slice"](g4+1),d10,c10);return[h10,j10]["filter"](Boolean)["join"]("\\n\\n")||null}function nvn(a10,b10,c10=evn){let d10=(b10||"")["trim"](),f10=a10["filter"](HQe)["map"](g4=>({"who":g4["speaker"]?.["trim"]()||"User","text":(g4["prompt"]||"")["trim"]()}))["filter"](g4=>g4["text"]&&g4["text"]!==d10);return f10["length"]?["<"+Zwn["tag"]+" turns="+f10["length"]+">",Zwn["note"],...f10["map"](g4=>g4["who"]+": "+g4["text"]["slice"](0,c10)),"</"+Zwn["tag"]+">"]["join"]("\\n"):null}function GXr(a10){let b10=a10["length"];for(;b10>0&&HQe(a10[b10-1])&&!a10[b10-1]["sessionId"];)b10--;return a10["slice"](b10)}function HQe(a10){return a10["error"]===fKa&&!HT(a10)&&!!a10["prompt"]?.["trim"]()}function WXr(b10,c10,d10){let f10=[];for(let j10 of b10){let k5=(j10["prompt"]||"")["trim"](),m10=(j10["text"]||"")["trim"]();k5&&f10["push"]((j10["speaker"]?.["trim"]()||"User")+": "+k5),m10&&f10["push"]("Assistant: "+m10)}if(!f10["length"])return null;let g4=[],h10=0;for(let p10=f10["length"]-1;p10>=0;p10--){let q5=f10[p10]["length"]+1;if(h10+q5>d10&&g4["length"])break;g4["unshift"](f10[p10]),h10+=q5}return["<"+c10["tag"]+" turns="+b10["length"]+">",c10["note"],...g4,"</"+c10["tag"]+">"]["join"]("\\n")}';
  const kxrPatched = [
    'function tvn(b10,c10=evn,d10){let _isBfc=k5=>!!k5["error"]&&/^continue$/i["test"]((k5["prompt"]||"")["trim"]())&&!(k5["text"]||"")["trim"]()&&!(k5["toolCalls"]?.["length"])&&!(k5["steers"]?.["length"]),_isFu=k5=>!!k5["error"]&&k5["error"]!==fKa&&!HT(k5)&&!!k5["prompt"]?.["trim"]()&&!/^continue$/i["test"]((k5["prompt"]||"")["trim"]()),f10=b10["filter"](k5=>!_isBfc(k5)&&(HT(k5)||HQe(k5)||_isFu(k5))),g4=-1;f10["forEach"]((k5,m10)=>{HT(k5)&&(g4=m10)});let h10=WXr(f10["slice"](0,g4+1),gKa,c10),j10=nvn(f10["slice"](g4+1),d10,c10);return[h10,j10]["filter"](Boolean)["join"]("\\n\\n")||null}',
    'function nvn(a10,b10,c10=evn){let d10=(b10||"")["trim"](),_isFu=g4=>!!g4["error"]&&g4["error"]!==fKa&&!HT(g4)&&!!g4["prompt"]?.["trim"]()&&!/^continue$/i["test"]((g4["prompt"]||"")["trim"]()),f10=a10["filter"](g4=>HQe(g4)||_isFu(g4))["map"](g4=>({"who":g4["speaker"]?.["trim"]()||"User","text":(g4["prompt"]||"")["trim"](),"fu":_isFu(g4),"stop":HQe(g4)}))["filter"](g4=>g4["text"]&&g4["text"]!==d10);if(!f10["length"])return null;let _hasFu=f10["some"](g4=>g4["fu"]),_hasStop=f10["some"](g4=>g4["stop"]),_note=!_hasFu?Zwn["note"]:_hasStop?"[The user sent these earlier, but they were stopped or failed before you could answer; you have not seen them until now. Read them together with the user message that follows the closing tag and fulfill the pending request.]":"[The user sent these earlier, but the previous turn failed before you could answer; you have not seen them until now. Read them together with the user message that follows the closing tag and fulfill the pending request.]";return["<"+Zwn["tag"]+" turns="+f10["length"]+">",_note,...f10["map"](g4=>g4["who"]+": "+g4["text"]["slice"](0,c10)),"</"+Zwn["tag"]+">"]["join"]("\\n")}',
    'function GXr(a10){let b10=a10["length"];for(;b10>0&&HQe(a10[b10-1])&&!a10[b10-1]["sessionId"];)b10--;return a10["slice"](b10)}',
    'function HQe(a10){return a10["error"]===fKa&&!HT(a10)&&!!a10["prompt"]?.["trim"]()}',
    'function WXr(b10,c10,d10){let f10=[];for(let j10 of b10){let k5=(j10["prompt"]||"")["trim"](),m10=(j10["text"]||"")["trim"]();k5&&f10["push"]((j10["speaker"]?.["trim"]()||"User")+": "+k5);if(Array["isArray"](j10["steers"])&&j10["steers"]["length"]){for(let _s of j10["steers"]){let _st=typeof _s=="string"?_s["trim"]():typeof _s?.["text"]=="string"?_s["text"]["trim"]():"";_st&&f10["push"]("User (steer): "+_st)}}m10&&f10["push"]("Assistant: "+m10);if(Array["isArray"](j10["toolCalls"])&&j10["toolCalls"]["length"]&&(!m10||!!j10["error"])){let _tcs=j10["toolCalls"]["slice"](-8),_tl=[];for(let _tc of _tcs){if(!_tc||typeof _tc!="object")continue;let _tn=typeof _tc["name"]=="string"?_tc["name"]["trim"]():"",_ts=typeof _tc["summary"]=="string"?_tc["summary"]["replace"](/\\s+/g," ")["trim"]()["slice"](0,140):"",_tst=typeof _tc["status"]=="string"?_tc["status"]["trim"]():"",_tr=typeof _tc["result"]=="string"?_tc["result"]["replace"](/\\s+/g," ")["trim"]()["slice"](0,100):"",_hd=_tn&&_ts&&!_ts["toLowerCase"]()["startsWith"](_tn["toLowerCase"]())?_tn+": "+_ts:(_ts||_tn||"tool");if(_tst)_hd+=" ["+_tst+"]";if(_tr)_hd+=" -> "+_tr;_tl["push"]("- "+_hd)}if(_tl["length"]){let _tp=j10["toolCalls"]["length"]>8?"Assistant (last 8 of "+j10["toolCalls"]["length"]+" tool calls):\\n":"Assistant (tool calls):\\n",_tb=_tp+_tl["join"]("\\n");if(_tb["length"]>1500)_tb=_tb["slice"](0,1499)+"\\u2026";f10["push"](_tb)}}}if(!f10["length"])return null;let _clamp=(_s,_mx)=>{if(_s["length"]<=_mx)return _s;if(_mx<80)return _s["slice"](0,Math["max"](0,_mx));let _sp="\\n...[truncated "+(_s["length"]-_mx)+" chars]...\\n",_av=Math["max"](20,_mx-_sp["length"]),_hd=Math["ceil"](_av*0.6),_tl=Math["max"](0,_av-_hd);return _s["slice"](0,_hd)+_sp+(_tl?_s["slice"](-_tl):"")};let g4=[],h10=0;for(let p10=f10["length"]-1;p10>=0;p10--){let _cap=f10["length"]>1?Math["min"](d10,Math["max"](80,Math["floor"](d10*(p10===f10["length"]-1?0.6:0.45)))):d10,_ent=_clamp(f10[p10],_cap),q5=_ent["length"]+1;if(h10+q5>d10&&g4["length"]){let _rem=d10-h10-1;if(_rem>=Math["min"](200,Math["floor"](d10*0.2))){let _fit=_clamp(f10[p10],_rem);g4["unshift"](_fit),h10+=_fit["length"]+1}break}g4["unshift"](_ent),h10+=q5}let _last=b10[b10["length"]-1],_intr=!!_last&&(!!_last["error"]||!(_last["text"]||"")["trim"]());if(_intr){let _err=typeof _last["error"]=="string"&&_last["error"]["trim"]()?_last["error"]["replace"](/\\s+/g," ")["trim"]()["slice"](0,160):"no final assistant reply";g4["push"]("[Note: The previous turn was interrupted before completion ("+_err+"); resume and finish the pending task.]")}return["<"+c10["tag"]+" turns="+b10["length"]+">",c10["note"],...g4,"</"+c10["tag"]+">"]["join"]("\\n")}',
  ].join('');
  r = replaceAnchor(
    src,
    'KXr tvn/nvn/WXr rotation transcript carryover hardening',
    kxrOld,
    kxrPatched,
    (s) => s.includes(kxrPatched),
  );
  src = r.src;
  report.rotationTranscriptCarryoverKXr = r.status;

  // 6aa) Quota Reset Timestamp Normalization (Antigravity h9s/Oec/Uec + Mistral Vibe liteFetchVibeUsage):
  //      1. Extend Antigravity h9s keys with resets_at/resetsAt and harden Oec() to parse ISO strings,
  //         numeric strings (seconds < 1e12, ms >= 1e12), finite numbers, Date instances, and protobuf
  //         { seconds, nanos } objects with clean fallthrough if an earlier key fails to parse.
  //      2. Cross-derive resetAt <-> resetAfterSeconds in Antigravity Uec() so both fields stay populated
  //         matching Claude/Codex/Kimi/Zcode/Grok and satisfying accountScheduler/tIa.
  //      3. Emit normalized resetAt (ISO) and resetAfterSeconds alongside resetsAt in Vibe liteFetchVibeUsage().

  // 6aa-1) Antigravity h9s reset timestamp aliases
  const agyResetKeysOld =
    'h9s=["reset_time","resetTime","reset_at","resetAt"],Mec=["reset_in_seconds","resetInSeconds"]';
  const agyResetKeysPatched =
    'h9s=["reset_time","resetTime","reset_at","resetAt","resets_at","resetsAt"],Mec=["reset_in_seconds","resetInSeconds"]';
  r = replaceAnchor(
    src,
    'Antigravity quota reset keys h9s',
    agyResetKeysOld,
    agyResetKeysPatched,
    (s) => s.includes(agyResetKeysPatched),
  );
  src = r.src;
  report.quotaAgyResetKeysH9s = r.status;

  // 6aa-2) Antigravity Oec flexible reset timestamp parser
  const agyOecOld =
    'function Oec(a10){let b10=BIe(a10,h9s);if(b10){let d10=Date["parse"](b10);return Number["isFinite"](d10)&&d10>0?new Date(d10)["toISOString"]():null}let c10=z8e(a10,h9s);return c10==null||c10<=0?null:new Date(c10>1e11?c10:c10*1e3)["toISOString"]()}';
  const agyOecPatched =
    'function Oec(a10){if(!a10||typeof a10!="object")return null;let _toIso=_ms=>{if(!Number["isFinite"](_ms)||_ms<=0)return null;let _t=new Date(_ms)["getTime"]();return Number["isFinite"](_t)&&_t>0?new Date(_t)["toISOString"]():null};for(let _k of h9s){let _v=a10[_k];if(_v==null)continue;if(typeof _v=="number"){let _r=_toIso(_v<1e12?_v*1e3:_v);if(_r)return _r;continue}if(typeof _v=="string"){let _s=_v["trim"]();if(!_s)continue;if(/^\\d+(?:\\.\\d+)?$/["test"](_s)){let _n=Number(_s),_r=_toIso(_n<1e12?_n*1e3:_n);if(_r)return _r;continue}let _r=_toIso(Date["parse"](_s));if(_r)return _r;continue}if(typeof _v=="object"){if(_v instanceof Date){let _r=_toIso(_v["getTime"]());if(_r)return _r;continue}let _rs=_v["seconds"];if(typeof _rs=="number"||(typeof _rs=="string"&&_rs["trim"]()!=="")){let _sec=Number(_rs);if(Number["isFinite"](_sec)&&_sec>0){let _rn=_v["nanos"],_nan=typeof _rn=="number"||(typeof _rn=="string"&&_rn["trim"]()!=="")?Number(_rn):0,_ms=(_sec<1e12?_sec*1e3:_sec)+(Number["isFinite"](_nan)&&_nan>0&&_nan<1e9?Math["floor"](_nan/1e6):0),_r=_toIso(_ms);if(_r)return _r}}}}return null}';
  r = replaceAnchor(
    src,
    'Antigravity quota reset timestamp parser Oec',
    agyOecOld,
    agyOecPatched,
    (s) => s.includes(agyOecPatched),
  );
  src = r.src;
  report.quotaAgyResetParserOec = r.status;

  // 6aa-3) Antigravity Uec cross-derivation of resetAt <-> resetAfterSeconds
  const agyUecOld =
    'D2=z8e(b10,Mec);return{"family":Lec(y4)??g4,"groupName":g4,"window":{"label":A10,"usedPercent":q5==null?null:100-q5,"remainingPercent":q5,"resetAt":Oec(b10),"resetAfterSeconds":D2!=null&&D2>0?D2:null,"status":v10?"disabled":q5===0?"limit_reached":null,"detail":B2["length"]?B2["join"](" \\xB7 "):null,"modelScoped":true}}}';
  const agyUecPatched =
    'D2=z8e(b10,Mec),_rs=D2!=null&&Number["isFinite"](D2)&&D2>0?D2:null,_ra=Oec(b10);if(_ra==null&&_rs!=null){let _tms=Date["now"]()+_rs*1e3,_tt=new Date(_tms)["getTime"]();if(Number["isFinite"](_tt)&&_tt>0)_ra=new Date(_tt)["toISOString"]()}else if(_rs==null&&_ra!=null){let _rms=Date["parse"](_ra);if(Number["isFinite"](_rms))_rs=Math["max"](0,Math["round"]((_rms-Date["now"]())/1e3))}return{"family":Lec(y4)??g4,"groupName":g4,"window":{"label":A10,"usedPercent":q5==null?null:100-q5,"remainingPercent":q5,"resetAt":_ra,"resetAfterSeconds":_rs,"status":v10?"disabled":q5===0?"limit_reached":null,"detail":B2["length"]?B2["join"](" \\xB7 "):null,"modelScoped":true}}}';
  r = replaceAnchor(
    src,
    'Antigravity quota reset cross-derivation Uec',
    agyUecOld,
    agyUecPatched,
    (s) => s.includes(agyUecPatched),
  );
  src = r.src;
  report.quotaAgyResetCrossDeriveUec = r.status;

  // 6aa-4) Mistral Vibe liteFetchVibeUsage resetAt & resetAfterSeconds normalization
  const vibeUsageResetOld = [
    '    windows.push({',
    '      label,',
    '      detail,',
    '      usedPercent: Math.round(pct * 10) / 10,',
    '      resetsAt: typeof b.reset_at === "string" ? b.reset_at : null',
    '    });',
  ].join('\n');
  const vibeUsageResetPatched = [
    '    const resetsAt = typeof b.reset_at === "string" ? b.reset_at : null;',
    '    let resetMs = NaN;',
    '    if (typeof b.reset_at === "number" && Number.isFinite(b.reset_at) && b.reset_at > 0) {',
    '      resetMs = b.reset_at < 1e12 ? b.reset_at * 1e3 : b.reset_at;',
    '    } else if (resetsAt) {',
    '      const trimmedReset = resetsAt.trim();',
    '      if (/^\\d+(?:\\.\\d+)?$/.test(trimmedReset)) {',
    '        const n = Number(trimmedReset);',
    '        if (Number.isFinite(n) && n > 0) resetMs = n < 1e12 ? n * 1e3 : n;',
    '      } else if (trimmedReset) {',
    '        resetMs = Date.parse(trimmedReset);',
    '      }',
    '    }',
    '    const validResetMs = Number.isFinite(resetMs) && resetMs > 0 ? new Date(resetMs).getTime() : NaN;',
    '    const resetAt = Number.isFinite(validResetMs) && validResetMs > 0 ? new Date(validResetMs).toISOString() : null;',
    '    const resetAfterSeconds = resetAt !== null ? Math.max(0, Math.round((validResetMs - Date.now()) / 1e3)) : null;',
    '    windows.push({',
    '      label,',
    '      detail,',
    '      usedPercent: Math.round(pct * 10) / 10,',
    '      resetsAt,',
    '      resetAt,',
    '      resetAfterSeconds',
    '    });',
  ].join('\n');
  r = replaceAnchor(
    src,
    'Vibe liteFetchVibeUsage resetAt & resetAfterSeconds normalization',
    vibeUsageResetOld,
    vibeUsageResetPatched,
    (s) => s.includes(vibeUsageResetPatched),
  );
  src = r.src;
  report.quotaVibeResetNormalization = r.status;

  // 6ab) Windows non-elevated/non-Developer-Mode plugin-pack projection fixes (Zac + rlc):
  //      1. Zac (plugin-pack skill projection): use "junction" with resolved absolute target on win32
  //         instead of "dir" (which throws EPERM without Developer Mode / Admin), normalize Windows
  //         \\?\ verbatim readlink prefixes & case-insensitive path comparisons, and safely remove
  //         stale junctions (unlinkSync with win32 rmdirSync fallback, never touching target contents).
  //      2. rlc (Claude shadow plugin directory projection): use "junction" for directories on win32
  //         with resolved/normalized readlink comparison (avoiding trailing-slash churn), and for
  //         files on win32 fall back to copyFileSync when symlinkSync(..., "file") throws EPERM/EACCES.

  // 6ab-1) Zac plugin-pack skill projection Windows junction support
  const zacOld =
    'for(let P2 of q5["values"]()){let Q5=$c["default"]["basename"](P2["link"]),R2=$c["default"]["dirname"](P2["link"]);try{if(gp["default"]["lstatSync"](P2["link"])["isSymbolicLink"]()){let S5=CCe($c["default"]["resolve"](R2,gp["default"]["readlinkSync"](P2["link"])));if(S5===CCe(P2["target"])){Tii(k5,P2);continue}if(!uVn(S5)){SNt(k5["errors"],P2["id"],"skill \'"+Q5+"\' is already provided by "+S5+" in "+R2);continue}gp["default"]["unlinkSync"](P2["link"])}else{SNt(k5["errors"],P2["id"],"skill \'"+Q5+"\' already exists in "+R2+" (not a link)");continue}}catch{}try{gp["default"]["mkdirSync"](R2,{"recursive":true}),gp["default"]["symlinkSync"](P2["target"],P2["link"],"dir"),Tii(k5,P2)}catch(T5){SNt(k5["errors"],P2["id"],"could not link skill \'"+Q5+"\' into "+R2+": "+T5["message"])}}for(let U of v10){let V;try{V=gp["default"]["readdirSync"](U)}catch{continue}for(let W of V){let X=$c["default"]["join"](U,W);if(!q5["has"](X))try{if(!gp["default"]["lstatSync"](X)["isSymbolicLink"]())continue;let Y=CCe($c["default"]["resolve"](U,gp["default"]["readlinkSync"](X)));uVn(Y)&&gp["default"]["unlinkSync"](X)}catch{}}}';
  const zacPatched =
    'let _w=process["platform"]==="win32",_rl=a=>_w?a["replace"](/^\\\\\\\\\\?\\\\(?=[A-Za-z]:)/,""):a,_eq=(a,b)=>_w?a["toLowerCase"]()===b["toLowerCase"]():a===b,_rm=a=>{try{gp["default"]["unlinkSync"](a)}catch(_e){if(!_w)throw _e;gp["default"]["rmdirSync"](a)}};for(let P2 of q5["values"]()){let Q5=$c["default"]["basename"](P2["link"]),R2=$c["default"]["dirname"](P2["link"]);try{if(gp["default"]["lstatSync"](P2["link"])["isSymbolicLink"]()){let S5=CCe($c["default"]["resolve"](R2,_rl(gp["default"]["readlinkSync"](P2["link"]))));if(_eq(S5,CCe(P2["target"]))){Tii(k5,P2);continue}if(!uVn(S5)){SNt(k5["errors"],P2["id"],"skill \'"+Q5+"\' is already provided by "+S5+" in "+R2);continue}_rm(P2["link"])}else{SNt(k5["errors"],P2["id"],"skill \'"+Q5+"\' already exists in "+R2+" (not a link)");continue}}catch{}try{gp["default"]["mkdirSync"](R2,{"recursive":true}),gp["default"]["symlinkSync"](_w?$c["default"]["resolve"](P2["target"]):P2["target"],P2["link"],_w?"junction":"dir"),Tii(k5,P2)}catch(T5){SNt(k5["errors"],P2["id"],"could not link skill \'"+Q5+"\' into "+R2+": "+T5["message"])}}let _q5k=_w?new Set([...q5["keys"]()]["map"](a=>a["toLowerCase"]())):null;for(let U of v10){let V;try{V=gp["default"]["readdirSync"](U)}catch{continue}for(let W of V){let X=$c["default"]["join"](U,W);if(!(_w?_q5k["has"](X["toLowerCase"]()):q5["has"](X)))try{if(!gp["default"]["lstatSync"](X)["isSymbolicLink"]())continue;let Y=CCe($c["default"]["resolve"](U,_rl(gp["default"]["readlinkSync"](X))));uVn(Y)&&_rm(X)}catch{}}}';
  r = replaceAnchor(
    src,
    'plugin-pack skill projection Zac Windows junction support',
    zacOld,
    zacPatched,
    (s) => s.includes(zacPatched),
  );
  src = r.src;
  report.pluginSkillsWinJunctionZac = r.status;

  // 6ab-2) rlc Claude shadow projection Windows junction + file copy fallback
  const rlcOld =
    'function rlc(a10,b10){try{if(gp["default"]["lstatSync"](a10)["isSymbolicLink"]()&&gp["default"]["readlinkSync"](a10)===b10)return;gp["default"]["rmSync"](a10,{"recursive":true,"force":true})}catch{}gp["default"]["symlinkSync"](b10,a10,Ib(b10)?"dir":"file")}';
  const rlcPatched =
    'function rlc(a10,b10){let _w=process["platform"]==="win32",_d=Ib(b10),_tr=$c["default"]["resolve"](b10),_t=_w?_tr:b10;try{if(gp["default"]["lstatSync"](a10)["isSymbolicLink"]()){let _r=gp["default"]["readlinkSync"](a10),_rr=$c["default"]["resolve"]($c["default"]["dirname"](a10),_w?_r["replace"](/^\\\\\\\\\\?\\\\(?=[A-Za-z]:)/,""):_r);if(_w?_rr["toLowerCase"]()===_tr["toLowerCase"]():(_r===b10||_rr===_tr))return}gp["default"]["rmSync"](a10,{"recursive":true,"force":true})}catch{}if(_d){gp["default"]["symlinkSync"](_t,a10,_w?"junction":"dir");return}try{gp["default"]["symlinkSync"](_t,a10,"file")}catch(_e){if(_w&&(_e?.["code"]==="EPERM"||_e?.["code"]==="EACCES"))gp["default"]["copyFileSync"](b10,a10);else throw _e}}';
  r = replaceAnchor(
    src,
    'plugin-pack Claude shadow projection rlc Windows junction and file fallback',
    rlcOld,
    rlcPatched,
    (s) => s.includes(rlcPatched),
  );
  src = r.src;
  report.pluginClaudeShadowWinFallbackRlc = r.status;

  // 6ac) Portable CLI uninstall fixes (Windows shim attribution, ownership, lock-resilient teardown,
  //      complete leftover cleanup, warm-process accounting, and WS needs/reason forwarding):
  //      - KB() emits `REM jay-adopted-shim: <target>` (keeping %~dp0 portability) and refuses
  //        self-referential shims inside cli-tools\bin.
  //      - esl() skips qa (cli-tools\bin) when linking npm shims.
  //      - LB() parses both `REM jay-adopted-shim:` (expanding %~dp0) and legacy headerless
  //        portable shims inside cli-tools\bin pointing to ..\npm\* or ..\agents\<id>\*,
  //        without ever falsely adopting third-party .cmd wrappers outside cli-tools\bin.
  //      - Wp() compares resolved targets case-insensitively on win32.
  //      - Tsl() matches /node_modules/<pkg>/ case-insensitively on win32.
  //      - y3() never returns cli-tools\bin (qa) or cli-tools\agents\* as an npm --prefix;
  //        maps cli-tools\bin .cmd/.ps1 shims to cli-tools\npm (xm).
  //      - YEn() & rwe() recognize litePortableCliDir(id) (including vibe) as Kitsune-owned
  //        mode:"run" directory removals, avoid misclassifying vendor .cmd files as npm,
  //        report channel:"npm" with --prefix xm for portable npm shims, and match Windows
  //        companion extensions (.exe/.cmd/.bat).
  //      - Ffs() matches shim names case-insensitively on win32 (cleaning legacy shims via LB()).
  //      - r_n() passes npm_config_prefix/npm_config_cache, falls back to bundled Node/npm (K2e),
  //        uses retry + rename-aside on Windows EBUSY/EPERM/ENOTEMPTY/EACCES, removes leftover
  //        cli-tools\npm\<bin>{,.cmd,.ps1} wrappers when the package is gone, prunes empty
  //        @scope dirs in node_modules, removes sibling <id>.prev-* backup dirs for portable
  //        agent dir removals, and cleans orphaned kept-agents\<id> on regular uninstall.
  //      - host.liveAgentIds()/host.warmAgentSessionCount() include vibeDriver.
  //      - host.uninstallCli() passes terminalKeys/releaseIdleWarm/busyAgentIds into TVi().
  //      - TVi() checks GE()/liteVibeInstallBusy/liveTurns/terminalKeys/busyAgentIds, releases
  //        idle warm processes before deletion, and logs real KE path instead of ~/.jay/kept-agents.
  //      - case "uninstallCli" forwards (phase, message, needs, reason).

  // 6ac-1) LB(): parse REM jay-adopted-shim (with %~dp0 expansion) + legacy headerless portable shims
  const lbOld =
    'function LB(a10){if(!Cps(a10))return null;let b10;try{b10=b2e["default"]["openSync"](a10,"r");let c10=Buffer["alloc"](Sps),d10=b2e["default"]["readSync"](b10,c10,0,Sps,0),f10=c10["subarray"](0,d10)["toString"]("utf8")["match"](new RegExp("^REM "+Ips+" (.+)$","m"))?.[1]["trim"]();return f10||null}catch{return null}finally{if(b10!==void 0)try{b2e["default"]["closeSync"](b10)}catch{}}}';
  const lbPatched =
    'function LB(a10){if(!Cps(a10))return null;let b10;try{b10=b2e["default"]["openSync"](a10,"r");let c10=Buffer["alloc"](Math["max"](Sps,2048)),d10=b2e["default"]["readSync"](b10,c10,0,c10["length"],0),_txt=c10["subarray"](0,d10)["toString"]("utf8")["replace"](/^\\uFEFF/,""),_self=Rvt["default"]["resolve"](a10),_dir=Rvt["default"]["dirname"](_self),_w=process["platform"]==="win32",_eq=(x,y)=>_w?x["toLowerCase"]()===y["toLowerCase"]():x===y,_under=(p,root)=>{let _rel=Rvt["default"]["relative"](_w?Rvt["default"]["resolve"](root)["toLowerCase"]():Rvt["default"]["resolve"](root),_w?Rvt["default"]["resolve"](p)["toLowerCase"]():Rvt["default"]["resolve"](p));return!!_rel&&!_rel["startsWith"]("..")&&!Rvt["default"]["isAbsolute"](_rel)},_expand=v=>{let _t=v["trim"]()["replace"](/^"(.*)"$/,"$1");if(!_t)return null;if(/%~dp0/i["test"](_t)){let _base=_dir["endsWith"](Rvt["default"]["sep"])?_dir:_dir+Rvt["default"]["sep"];_t=_t["replace"](/%~dp0[\\\\\\/]?/gi,_base)}return Rvt["default"]["resolve"](_dir,_t)},_hdr=_txt["match"](new RegExp("^REM\\\\s+"+Ips+"\\\\s*(.+)$","im"))?.[1]?.["trim"]();if(_hdr){let _res=_expand(_hdr);return _res&&!_eq(_res,_self)?_res:null}let _cliRoot=typeof liteCliRoot=="function"?liteCliRoot():null,_binDir=typeof qa=="string"&&qa?qa:_cliRoot?Rvt["default"]["join"](_cliRoot,"bin"):null;if(!_binDir||!_eq(_dir,Rvt["default"]["resolve"](_binDir)))return null;let _lines=_txt["split"](/\\r?\\n/)["map"](l=>l["trim"]())["filter"](l=>l&&!/^REM(?:\\s|$)/i["test"](l));if(_lines["length"]!==2||!/^@echo\\s+off$/i["test"](_lines[0]))return null;let _m=_lines[1]["match"](/^(?:call\\s+)?"%~dp0[\\\\\\/]?(\\.\\.[\\\\\\/](?:npm[\\\\\\/][^"\\r\\n]+|agents[\\\\\\/][a-zA-Z0-9._-]+[\\\\\\/][^"\\r\\n]+))"(?:\\s+%\\*)?$/i);if(!_m)return null;let _res=Rvt["default"]["resolve"](_dir,_m[1]),_root=_cliRoot||Rvt["default"]["dirname"](Rvt["default"]["resolve"](_binDir)),_npmRoot=Rvt["default"]["join"](_root,"npm"),_agRoot=Rvt["default"]["join"](_root,"agents");if(!_under(_res,_npmRoot)&&!_under(_res,_agRoot))return null;return _eq(_res,_self)?null:_res}catch{return null}finally{if(b10!==void 0)try{b2e["default"]["closeSync"](b10)}catch{}}}';
  r = replaceAnchor(
    src,
    'LB() adopted and legacy portable .cmd shim resolution',
    lbOld,
    lbPatched,
    (s) => s.includes(lbPatched),
  );
  src = r.src;
  report.cliUninstallLB = r.status;

  // 6ac-2) KB(): emit REM jay-adopted-shim header with %~dp0 portability & prevent self-ref shims
  const kbOld = [
    '      const _dst=_kp.join(_binDir,_stem+".cmd");',
    '      if(_kp.resolve(c10).toLowerCase()===_kp.resolve(_dst).toLowerCase())return _dst;',
    '      const _rel=_kp.relative(_binDir,c10);',
    '      const _relRoot=_kp.relative(liteCliRoot(),c10);',
    '      const _inCliRoot=!!_relRoot&&!_relRoot.startsWith("..")&&!_kp.isAbsolute(_relRoot);',
    '      const _isBatch=_ext===".cmd"||_ext===".bat";',
    '      const _target=_inCliRoot?("%~dp0"+_rel):c10;',
    '      const _body="@echo off\\r\\n"+(_isBatch?"call ":"")+"\\""+_target+"\\" %*\\r\\n";',
  ].join('\n');
  const kbPatched = [
    '      const _dst=_kp.join(_binDir,_stem+".cmd");',
    '      const _c10Res=_kp.resolve(c10),_dstRes=_kp.resolve(_dst),_binRes=_kp.resolve(_binDir);',
    '      if(_c10Res.toLowerCase()===_dstRes.toLowerCase()||_kp.dirname(_c10Res).toLowerCase()===_binRes.toLowerCase())return c10;',
    '      const _rel=_kp.relative(_binDir,c10);',
    '      const _relRoot=_kp.relative(liteCliRoot(),c10);',
    '      const _inCliRoot=!!_relRoot&&!_relRoot.startsWith("..")&&!_kp.isAbsolute(_relRoot);',
    '      const _isBatch=_ext===".cmd"||_ext===".bat";',
    '      const _target=_inCliRoot?("%~dp0"+_rel):c10;',
    '      const _hdr="REM "+(typeof Ips==="string"?Ips:"jay-adopted-shim:")+" "+_target+"\\r\\n";',
    '      const _body="@echo off\\r\\n"+_hdr+(_isBatch?"call ":"")+"\\""+_target+"\\" %*\\r\\n";',
  ].join('\n');
  r = replaceAnchor(
    src,
    'KB() emit REM jay-adopted-shim header and guard self-referential shims',
    kbOld,
    kbPatched,
    (s) => s.includes(kbPatched),
  );
  src = r.src;
  report.cliUninstallKB = r.status;

  // 6ac-3) esl(): skip qa (cli-tools\bin) so KB() is never asked to self-link
  const eslOld =
    'for(let A10 of[...z6,await ire(y4,b10["bin"]??b10["id"],j2e)]){if(!A10)continue;x5["push"](A10);let B2=KB(b10["bin"]??b10["id"],A10);';
  const eslPatched =
    'for(let A10 of[...z6,await ire(y4,b10["bin"]??b10["id"],j2e)]){if(!A10)continue;let _aR=LL["default"]["resolve"](A10),_qR=LL["default"]["resolve"](qa);if(process["platform"]==="win32"?_aR["toLowerCase"]()===_qR["toLowerCase"]():_aR===_qR)continue;x5["push"](A10);let B2=KB(b10["bin"]??b10["id"],A10);';
  r = replaceAnchor(
    src,
    'esl() skip self-link from cli-tools/bin',
    eslOld,
    eslPatched,
    (s) => s.includes(eslPatched),
  );
  src = r.src;
  report.cliUninstallEsl = r.status;

  // 6ac-4) YEn(): recognize litePortableCliDir(id) and vibe root case-insensitively on win32
  const yenOld =
    'function YEn(a10,b10){let c10=Ube(a10),d10=[c10];try{d10["push"](vo["default"]["realpathSync"]["native"](c10))}catch{}let f10=ul["default"]["resolve"](b10);return d10["some"](g4=>f10["startsWith"](g4+ul["default"]["sep"]))}';
  const yenPatched =
    'function YEn(a10,b10){let _w=process["platform"]==="win32",_roots=[Ube(a10)];if(typeof litePortableCliDir=="function")_roots["push"](litePortableCliDir(a10));if(a10==="vibe"&&typeof liteCliRoot=="function")_roots["push"](ul["default"]["join"](liteCliRoot(),"agents","vibe"));let d10=[];for(let _r of _roots){if(!_r)continue;d10["push"](ul["default"]["resolve"](_r));try{d10["push"](ul["default"]["realpathSync"]["native"](_r))}catch{}}let f10=ul["default"]["resolve"](b10),_fn=_w?f10["toLowerCase"]():f10;return d10["some"](g4=>{let _gn=_w?g4["toLowerCase"]():g4;return _fn["startsWith"](_gn+ul["default"]["sep"])})}';
  r = replaceAnchor(
    src,
    'YEn() recognize portable agent and vibe directories',
    yenOld,
    yenPatched,
    (s) => s.includes(yenPatched),
  );
  src = r.src;
  report.cliUninstallYEn = r.status;

  // 6ac-5) y3(): map cli-tools\bin shims to cli-tools\npm (xm), never return qa or cli-tools\agents\*
  const y3Old =
    'function y3(a10){let b10=a10["replace"](/\\\\/g,"/");if(jxn["test"](b10))return null;let c10=d10=>{let f10=b10["indexOf"](d10);return f10>0?UL["default"]["normalize"](b10["slice"](0,f10)):null};return c10("/lib/node_modules/")??(process["platform"]==="win32"?c10("/node_modules/"):null)??asl(a10)}';
  const y3Patched =
    'function y3(a10){let _w=process["platform"]==="win32",_eq=(x,y)=>{let _x=UL["default"]["resolve"](x),_y=UL["default"]["resolve"](y);return _w?_x["toLowerCase"]()===_y["toLowerCase"]():_x===_y},_under=(x,y)=>{let _rel=UL["default"]["relative"](_w?UL["default"]["resolve"](y)["toLowerCase"]():UL["default"]["resolve"](y),_w?UL["default"]["resolve"](x)["toLowerCase"]():UL["default"]["resolve"](x));return!!_rel&&!_rel["startsWith"]("..")&&!UL["default"]["isAbsolute"](_rel)},b10=a10["replace"](/\\\\/g,"/");if(jxn["test"](b10))return null;let _bl=_w?b10["toLowerCase"]():b10,c10=d10=>{let f10=_bl["indexOf"](d10["toLowerCase"]());return f10>0?UL["default"]["normalize"](b10["slice"](0,f10)):null},_nm=c10("/lib/node_modules/")??(_w?c10("/node_modules/"):null);if(_nm)return _nm;let _cliRoot=typeof liteCliRoot=="function"?liteCliRoot():null,_agRoot=_cliRoot?UL["default"]["join"](_cliRoot,"agents"):null;if(_agRoot&&_under(a10,_agRoot))return null;let _dir=asl(a10);if(!_dir)return null;let _qa=typeof qa=="string"&&qa?qa:_cliRoot?UL["default"]["join"](_cliRoot,"bin"):null,_xm=typeof xm=="string"&&xm?xm:_cliRoot?UL["default"]["join"](_cliRoot,"npm"):null;if(_qa&&_eq(_dir,_qa))return _xm||null;return _dir}';
  r = replaceAnchor(
    src,
    'y3() never return cli-tools/bin or cli-tools/agents as npm prefix',
    y3Old,
    y3Patched,
    (s) => s.includes(y3Patched),
  );
  src = r.src;
  report.cliUninstallY3 = r.status;

  // 6ac-6) Wp(): case-insensitive loop termination on win32
  const wpOld =
    'function Wp(a10){for(let b10=0;b10<8;b10++){let c10=LB(a10);if(!c10||UL["default"]["resolve"](c10)===UL["default"]["resolve"](a10))break;a10=c10}';
  const wpPatched =
    'function Wp(a10){let _w=process["platform"]==="win32";for(let b10=0;b10<8;b10++){let c10=LB(a10);if(!c10)break;let _r1=UL["default"]["resolve"](c10),_r2=UL["default"]["resolve"](a10);if(_w?_r1["toLowerCase"]()===_r2["toLowerCase"]():_r1===_r2)break;a10=c10}';
  r = replaceAnchor(
    src,
    'Wp() case-insensitive shim cycle guard on win32',
    wpOld,
    wpPatched,
    (s) => s.includes(wpPatched),
  );
  src = r.src;
  report.cliUninstallWp = r.status;

  // 6ac-7) Tsl(): case-insensitive /node_modules/<pkg>/ matching on win32
  const tslOld =
    'function Tsl(a10,b10){return a10["replace"](/\\\\/g,"/")["includes"]("/node_modules/"+b10+"/")}';
  const tslPatched =
    'function Tsl(a10,b10,c10=process["platform"]){let _p=a10["replace"](/\\\\/g,"/"),_n="/node_modules/"+b10+"/";return c10==="win32"?_p["toLowerCase"]()["includes"](_n["toLowerCase"]()):_p["includes"](_n)}';
  r = replaceAnchor(
    src,
    'Tsl() case-insensitive win32 node_modules package check',
    tslOld,
    tslPatched,
    (s) => s.includes(tslPatched),
  );
  src = r.src;
  report.cliUninstallTsl = r.status;

  // 6ac-8) rwe(): portable agent/vibe directory removal before npm fallback, channel:"npm" + --prefix xm, win32 companions
  const rweOld =
    'function rwe(b10,f10,j10={}){let k5=j10["platform"]??process["platform"],q5=Wp(f10),v10=zB(q5),x5=v10["channel"],y4=b10["npmPackage"],z6={"channel":x5,"bin":f10},A10=(G10,H10)=>({...z6,"mode":"run","cmd":G10,"args":H10,"human":G10+" "+H10["join"](" ")}),B2=!!y4&&Tsl(q5,y4);if(j10["pinned"])return{...z6,"mode":"pinned","human":f10};let D2=v10["brewToken"]??"",E5=!!D2&&[b10["id"],b10["bin"]??b10["id"]]["some"](G10=>D2["includes"](G10));if(x5==="brew-cask"&&E5)return A10("brew",["uninstall","--cask",D2]);if(x5==="brew-formula"&&E5)return A10("brew",["uninstall",D2]);if(x5==="mise"&&y4)return A10("mise",["unuse","-g","npm:"+y4]);if(B2&&x5==="pnpm")return A10("pnpm",["remove","-g",y4]);if(B2&&x5==="yarn")return A10("yarn",["global","remove",y4]);if(B2&&x5==="bun")return A10("bun",["remove","-g",y4]);if(B2&&(x5==="npm"||x5==="brew-formula"||x5==="brew-cask")){let G10=rje(q5,y4);if(G10)return{...z6,"mode":"manual","owner":"project","human":"npm uninstall --prefix "+cje(G10)+" "+y4};let H10=y3(q5);return A10("npm",H10?["uninstall","-g","--prefix",H10,y4]:["uninstall","-g",y4])}let F10=x5==="native"&&y4?y3(q5):null;if(F10)return A10("npm",["uninstall","-g","--prefix",F10,y4]);if(YEn(b10["id"],q5)){let I5=Ube(b10["id"]);return{...z6,"mode":"run","files":[I5],"human":k5==="win32"?"rmdir /s /q "+cje(I5):"rm -rf "+cje(I5)}}if(uje["default"]["dirname"](q5)===qa){let J9=Object["keys"](b10["install"]?.["releaseCompanions"]??{})["map"](L5=>uje["default"]["join"](qa,L5))["filter"](L5=>Rsl(L5)),K6=[q5,...J9];return{...z6,"mode":"run","files":K6,"human":Lfs(K6,k5)}}return{...z6,"mode":"manual","owner":"installer","human":Lfs(q5!==f10?[f10,q5]:[f10],k5)}}';
  const rwePatched =
    'function rwe(b10,f10,j10={}){let k5=j10["platform"]??process["platform"],_w=k5==="win32",_eq=(x,y)=>{let _x=uje["default"]["resolve"](x),_y=uje["default"]["resolve"](y);return _w?_x["toLowerCase"]()===_y["toLowerCase"]():_x===_y},_under=(x,y)=>{let _rel=uje["default"]["relative"](_w?uje["default"]["resolve"](y)["toLowerCase"]():uje["default"]["resolve"](y),_w?uje["default"]["resolve"](x)["toLowerCase"]():uje["default"]["resolve"](x));return!!_rel&&!_rel["startsWith"]("..")&&!uje["default"]["isAbsolute"](_rel)},q5=Wp(f10),v10=zB(q5),x5=v10["channel"],y4=b10["npmPackage"],z6={"channel":x5,"bin":f10},A10=(G10,H10,_ch)=>({...z6,..._ch?{"channel":_ch}:{},"mode":"run","cmd":G10,"args":H10,"human":G10+" "+H10["join"](" ")}),B2=!!y4&&Tsl(q5,y4,k5);if(j10["pinned"])return{...z6,"mode":"pinned","human":f10};let D2=v10["brewToken"]??"",E5=!!D2&&[b10["id"],b10["bin"]??b10["id"]]["some"](G10=>D2["includes"](G10));if(x5==="brew-cask"&&E5)return A10("brew",["uninstall","--cask",D2]);if(x5==="brew-formula"&&E5)return A10("brew",["uninstall",D2]);if(x5==="mise"&&y4)return A10("mise",["unuse","-g","npm:"+y4]);if(B2&&x5==="pnpm")return A10("pnpm",["remove","-g",y4]);if(B2&&x5==="yarn")return A10("yarn",["global","remove",y4]);if(B2&&x5==="bun")return A10("bun",["remove","-g",y4]);if(B2&&(x5==="npm"||x5==="brew-formula"||x5==="brew-cask")){let G10=rje(q5,y4);if(G10)return{...z6,"mode":"manual","owner":"project","human":"npm uninstall --prefix "+cje(G10)+" "+y4};let H10=y3(q5);return A10("npm",H10?["uninstall","-g","--prefix",H10,y4]:["uninstall","-g",y4],"npm")}if(YEn(b10["id"],q5)){let _cands=[Ube(b10["id"])];if(typeof litePortableCliDir=="function")_cands["unshift"](litePortableCliDir(b10["id"]));if(b10["id"]==="vibe"&&typeof liteCliRoot=="function")_cands["unshift"](uje["default"]["join"](liteCliRoot(),"agents","vibe"));let I5=null;for(let _c of _cands){if(!_c)continue;let _cr=uje["default"]["resolve"](_c);if(_under(q5,_cr)){I5=_cr;break}try{let _cn=b3["default"]["realpathSync"]["native"](_cr);if(_under(q5,_cn)){I5=_cr;break}}catch{}}I5=I5||Ube(b10["id"]);return{...z6,"mode":"run","files":[I5],"human":_w?"rmdir /s /q "+cje(I5):"rm -rf "+cje(I5)}}let _inQa=_eq(uje["default"]["dirname"](q5),qa),_inXm=typeof xm=="string"&&xm?_under(q5,xm):false,F10=x5==="native"&&y4?y3(q5):null;if(F10){let _xmOk=typeof xm=="string"&&xm&&_eq(F10,xm);if(_xmOk&&_inQa&&!_inXm){let _nmBase=typeof oxn=="function"?oxn(xm):uje["default"]["join"](xm,_w?"node_modules":"lib/node_modules"),_pkgDir=uje["default"]["join"](_nmBase,...y4["split"]("/"));if(!b3["default"]["existsSync"](_pkgDir))F10=null}if(F10)return A10("npm",["uninstall","-g","--prefix",F10,y4],"npm")}if(_inQa){let _cKeys=Object["keys"](b10["install"]?.["releaseCompanions"]??{}),J9=[];if(_cKeys["length"]){let _ents=[];try{_ents=b3["default"]["readdirSync"](qa)}catch{}for(let _ck of _cKeys){let _want=new Set(_w?[_ck,_ck+".exe",_ck+".cmd",_ck+".bat"]["map"](s=>s["toLowerCase"]()):[_ck]);for(let _e of _ents){if(_want["has"](_w?_e["toLowerCase"]():_e)){let _full=uje["default"]["join"](qa,_e);Rsl(_full)&&!J9["includes"](_full)&&J9["push"](_full)}}}}let K6=[q5,...J9];return{...z6,"mode":"run","files":K6,"human":Lfs(K6,k5)}}return{...z6,"mode":"manual","owner":"installer","human":Lfs(q5!==f10?[f10,q5]:[f10],k5)}}';
  r = replaceAnchor(
    src,
    'rwe() portable agent/vibe ownership, npm --prefix xm, win32 companions',
    rweOld,
    rwePatched,
    (s) => s.includes(rwePatched),
  );
  src = r.src;
  report.cliUninstallRwe = r.status;

  // 6ac-9) Ffs(): case-insensitive shim cleanup on win32
  const ffsOld =
    'function Ffs(a10){let b10;try{b10=b3["default"]["readdirSync"](qa)}catch{return}for(let c10 of b10){if(c10!==a10&&!c10["toLowerCase"]()["startsWith"](a10["toLowerCase"]()+"."))continue;let d10=uje["default"]["join"](qa,c10);try{let f10=b3["default"]["lstatSync"](d10),g4=f10["isSymbolicLink"]()?null:LB(d10);if(!f10["isSymbolicLink"]()&&!g4||(f10["isSymbolicLink"]()?b3["default"]["existsSync"](d10):b3["default"]["existsSync"](g4)))continue;b3["default"]["unlinkSync"](d10)}catch{}}}';
  const ffsPatched =
    'function Ffs(a10){let b10,_w=process["platform"]==="win32",_al=a10["toLowerCase"]();try{b10=b3["default"]["readdirSync"](qa)}catch{return}for(let c10 of b10){let _cl=c10["toLowerCase"]();if((_w?_cl!==_al:c10!==a10)&&!_cl["startsWith"](_al+"."))continue;let d10=uje["default"]["join"](qa,c10);try{let f10=b3["default"]["lstatSync"](d10),g4=f10["isSymbolicLink"]()?null:LB(d10);if(!f10["isSymbolicLink"]()&&!g4||(f10["isSymbolicLink"]()?b3["default"]["existsSync"](d10):b3["default"]["existsSync"](g4)))continue;b3["default"]["unlinkSync"](d10)}catch{}}}';
  r = replaceAnchor(
    src,
    'Ffs() case-insensitive shim cleanup on win32',
    ffsOld,
    ffsPatched,
    (s) => s.includes(ffsPatched),
  );
  src = r.src;
  report.cliUninstallFfs = r.status;

  // 6ac-10) r_n(): bundled Node fallback, npm_config_prefix/cache, retry + rename-aside, full leftover cleanup
  const rnOld =
    'async function r_n(b10,g4,j10={}){let k5=b10["bin"]??b10["id"],m10=j10["pinnedBy"]??"`"+b10["binEnv"]+"`";if(!Er(b10))return b10["bin"]&&Ffs(b10["bin"]),{"ok":true,"output":k5+" is not installed."};let q5=HB(b10["id"]);if(!q5)return{"ok":false,"output":Uj(b10["id"])};let v10=[];try{for(let y4=0;y4<Msl;y4++){let z6=Ufs(b10);if(!z6)break;if(z6["mode"]!=="run")return{"ok":false,"output":(v10["length"]?"Removed "+v10["join"](", ")+"; another copy is still installed. ":"")+Osl(b10,z6,m10)};let A10=Wp(z6["bin"]);g4?.("$ "+z6["human"]["split"]("\\n")["join"](" && "));try{if(z6["files"]){for(let D2 of z6["files"])b3["default"]["rmSync"](D2,{"force":true,"recursive":true}),g4?.("removed "+D2)}else await Sf(z6["cmd"],z6["args"],g4,Psl)}catch(E5){let F10=E5,G10=F10["code"]==="ENOENT"&&z6["cmd"]?"`"+z6["cmd"]+"` is not on this machine":F10["message"]["split"]("\\n")[0]??"failed";return{"ok":false,"output":"`"+z6["human"]+"` failed: "+G10+"\\n\\n"+F10["message"]}}finally{b10["bin"]&&Ffs(b10["bin"]),GB()}let B2=Er(b10);if(B2&&Wp(B2)===A10)return{"ok":false,"output":"`"+z6["human"]+"` ran, but "+k5+" is still at "+z6["bin"]+"."};v10["push"](A10)}}finally{q5()}let x5=Er(b10);return x5?{"ok":false,"output":"Removed "+v10["join"](", ")+", but "+k5+" still resolves to "+x5+"."}:{"ok":true,"output":"removed "+k5+" ("+v10["join"](", ")+")"}}';
  const rnPatched =
    'async function r_n(b10,g4,j10={}){let _w=process["platform"]==="win32",_eq=(a,b)=>{let _a=uje["default"]["resolve"](a),_b=uje["default"]["resolve"](b);return _w?_a["toLowerCase"]()===_b["toLowerCase"]():_a===_b},_rmSafe=p=>{if(!p)return;try{b3["default"]["rmSync"](p,{"force":true,"recursive":true,"maxRetries":5,"retryDelay":200});return}catch(_e){let _c=_e?.["code"];if(_c!=="EBUSY"&&_c!=="EPERM"&&_c!=="ENOTEMPTY"&&_c!=="EACCES")throw _e;let _aside=p+".removing-"+process["pid"]+"-"+Date["now"]();try{b3["default"]["renameSync"](p,_aside)}catch(_re){throw new Error("locked leftover at "+p+" ("+(_c||_re?.["code"]||"locked")+"); close running processes and remove it manually")}try{b3["default"]["rmSync"](_aside,{"force":true,"recursive":true,"maxRetries":3,"retryDelay":150})}catch{g4?.("locked leftover moved aside to "+_aside+"; restart or remove it manually if it remains")}}},_cleanNpmLeftovers=()=>{if(!b10["npmPackage"]||typeof xm!="string"||!xm)return;let _nm=typeof oxn=="function"?oxn(xm):uje["default"]["join"](xm,_w?"node_modules":"lib/node_modules"),_pkg=uje["default"]["join"](_nm,...b10["npmPackage"]["split"]("/"));if(!b3["default"]["existsSync"](_pkg)){let _wdir=typeof WB=="function"?WB(xm):(_w?xm:uje["default"]["join"](xm,"bin")),_bn=b10["bin"];if(_bn){let _want=new Set(_w?[_bn,_bn+".cmd",_bn+".ps1"]["map"](s=>s["toLowerCase"]()):[_bn]);try{for(let _ent of b3["default"]["readdirSync"](_wdir)){if(_want["has"](_w?_ent["toLowerCase"]():_ent)){let _wf=uje["default"]["join"](_wdir,_ent);try{b3["default"]["unlinkSync"](_wf);g4?.("removed leftover npm wrapper "+_wf)}catch{}}}}catch{}}}try{for(let _ent of b3["default"]["readdirSync"](_nm,{"withFileTypes":true})){if(_ent["isDirectory"]()&&_ent["name"]["startsWith"]("@")){let _sd=uje["default"]["join"](_nm,_ent["name"]);try{if(b3["default"]["readdirSync"](_sd)["length"]===0)b3["default"]["rmdirSync"](_sd),g4?.("pruned empty scope dir "+_sd)}catch{}}}}catch{}},_cleanPrevSiblings=p=>{let _ag=typeof litePortableCliDir=="function"?litePortableCliDir(b10["id"]):null;if(!_ag||!_eq(p,_ag))return;let _par=uje["default"]["dirname"](_ag),_pfx=(uje["default"]["basename"](_ag)+".prev-")["toLowerCase"]();try{for(let _ent of b3["default"]["readdirSync"](_par)){if(_ent["toLowerCase"]()["startsWith"](_pfx)){let _full=uje["default"]["join"](_par,_ent);_rmSafe(_full),g4?.("removed "+_full)}}}catch{}},_cleanOrphanKept=()=>{if(typeof KE!="string"||!KE||(typeof cR=="function"&&cR(b10)))return;let _kd=uje["default"]["join"](KE,b10["id"]);if(b3["default"]["existsSync"](_kd))try{_rmSafe(_kd),g4?.("removed orphaned kept-agent "+_kd)}catch(_ke){g4?.("could not remove orphaned kept-agent "+_kd+": "+(_ke?.["message"]||_ke))}},k5=b10["bin"]??b10["id"],m10=j10["pinnedBy"]??"`"+b10["binEnv"]+"`";if(!Er(b10))return _cleanNpmLeftovers(),b10["bin"]&&Ffs(b10["bin"]),_cleanOrphanKept(),GB(),{"ok":true,"output":k5+" is not installed."};let q5=HB(b10["id"]);if(!q5)return{"ok":false,"output":Uj(b10["id"])};let v10=[];try{for(let y4=0;y4<Msl;y4++){let z6=Ufs(b10);if(!z6)break;if(z6["mode"]!=="run")return{"ok":false,"output":(v10["length"]?"Removed "+v10["join"](", ")+"; another copy is still installed. ":"")+Osl(b10,z6,m10)};let A10=Wp(z6["bin"]);g4?.("$ "+z6["human"]["split"]("\\n")["join"](" && "));try{if(z6["files"]){for(let D2 of z6["files"])_rmSafe(D2),_cleanPrevSiblings(D2),g4?.("removed "+D2)}else{let _ev={},_pi=z6["cmd"]==="npm"?z6["args"]["indexOf"]("--prefix"):-1,_pfx=_pi>=0?z6["args"][_pi+1]:null;if(_pfx){_ev["npm_config_prefix"]=_pfx,_ev["NPM_CONFIG_PREFIX"]=_pfx;if(typeof xm=="string"&&xm&&_eq(_pfx,xm)&&typeof liteCliRoot=="function"){let _nc=uje["default"]["join"](liteCliRoot(),"npm-cache");try{b3["default"]["mkdirSync"](_nc,{"recursive":true})}catch{}_ev["npm_config_cache"]=_nc,_ev["NPM_CONFIG_CACHE"]=_nc}}if(z6["cmd"]==="npm"&&typeof Ad=="function"&&!Ad("npm")&&typeof g3=="function"&&g3()&&typeof K2e=="function"){let _node=await K2e(g4);await Sf(_node["node"],[_node["npmCli"],...z6["args"]],g4,Psl,_ev)}else await Sf(z6["cmd"],z6["args"],g4,Psl,_ev)}}catch(E5){let F10=E5,G10=F10["code"]==="ENOENT"&&z6["cmd"]?"`"+z6["cmd"]+"` is not on this machine":F10["message"]["split"]("\\n")[0]??"failed";return{"ok":false,"output":"`"+z6["human"]+"` failed: "+G10+"\\n\\n"+F10["message"]}}finally{_cleanNpmLeftovers(),b10["bin"]&&Ffs(b10["bin"]),GB()}let B2=Er(b10);if(B2&&_eq(Wp(B2),A10))return{"ok":false,"output":"`"+z6["human"]+"` ran, but "+k5+" is still at "+z6["bin"]+"."};v10["push"](A10)}}finally{q5()}let x5=Er(b10);if(!x5)_cleanNpmLeftovers(),b10["bin"]&&Ffs(b10["bin"]),_cleanOrphanKept(),GB();return x5?{"ok":false,"output":"Removed "+v10["join"](", ")+", but "+k5+" still resolves to "+x5+"."}:{"ok":true,"output":"removed "+k5+" ("+v10["join"](", ")+")"}}';
  r = replaceAnchor(
    src,
    'r_n() resilient Windows uninstall, bundled Node fallback, complete leftover cleanup',
    rnOld,
    rnPatched,
    (s) => s.includes(rnPatched),
  );
  src = r.src;
  report.cliUninstallRn = r.status;

  // 6ac-11) liveAgentIds() and warmAgentSessionCount(): include vibeDriver
  const liveAgentIdsOld =
    '(this["antigravityDriver"]?.["parkedProcessCount"]()??0)>0&&a10["add"]("antigravity");for(let c10 of this["terminals"]["liveAgentKeys"]())';
  const liveAgentIdsPatched =
    '(this["antigravityDriver"]?.["parkedProcessCount"]()??0)>0&&a10["add"]("antigravity"),(this["vibeDriver"]?.["parkedProcessCount"]()??0)>0&&a10["add"]("vibe");for(let c10 of this["terminals"]["liveAgentKeys"]())';
  r = replaceAnchor(
    src,
    'host.liveAgentIds() include vibeDriver',
    liveAgentIdsOld,
    liveAgentIdsPatched,
    (s) => s.includes(liveAgentIdsPatched) || s.includes('(this["kitsuneDriver"]?.["parkedProcessCount"]()??0)>0&&a10["add"]("kitsune")'),
  );
  src = r.src;
  report.cliUninstallLiveAgentIdsVibe = r.status;

  const warmCountOld =
    '["warmAgentSessionCount"](){return(this["claudeDriver"]?.["warmPoolSize"]()??0)+(this["codexDriver"]?.["warmSessionCount"]()??0)+(this["kimiDriver"]?.["parkedProcessCount"]()??0)+(this["antigravityDriver"]?.["parkedProcessCount"]()??0)}';
  const warmCountPatched =
    '["warmAgentSessionCount"](){return(this["claudeDriver"]?.["warmPoolSize"]()??0)+(this["codexDriver"]?.["warmSessionCount"]()??0)+(this["kimiDriver"]?.["parkedProcessCount"]()??0)+(this["antigravityDriver"]?.["parkedProcessCount"]()??0)+(this["vibeDriver"]?.["parkedProcessCount"]()??0)}';
  r = replaceAnchor(
    src,
    'host.warmAgentSessionCount() include vibeDriver',
    warmCountOld,
    warmCountPatched,
    (s) => s.includes(warmCountPatched) || s.includes('+(this["kitsuneDriver"]?.["parkedProcessCount"]()??0)}'),
  );
  src = r.src;
  report.cliUninstallWarmCountVibe = r.status;

  // 6ac-12) host.uninstallCli() & TVi(): safe teardown mirroring Q5c() + real KE path
  const hostUninstallOld =
    '["uninstallCli"](a10,b10){return TVi(a10,b10,{"liveTurns":()=>this["liveTurns"](),"republish":()=>this["republishAgentInventory"](),"keptDropped":c10=>this["turnTelemetry"]["observeKeptDrop"](c10,"uninstall")})}';
  const hostUninstallPatched =
    '["uninstallCli"](a10,b10){return TVi(a10,b10,{"liveTurns":()=>this["liveTurns"](),"terminalKeys":()=>this["terminals"]["liveAgentKeys"](),"releaseIdleWarm":c10=>this["releaseIdleWarm"](c10),"busyAgentIds":()=>this["busyAgentIds"](),"republish":()=>this["republishAgentInventory"](),"keptDropped":c10=>this["turnTelemetry"]["observeKeptDrop"](c10,"uninstall")})}';
  r = replaceAnchor(
    src,
    'host.uninstallCli() forward terminalKeys/releaseIdleWarm/busyAgentIds',
    hostUninstallOld,
    hostUninstallPatched,
    (s) => s.includes(hostUninstallPatched),
  );
  src = r.src;
  report.cliUninstallHostDeps = r.status;

  const tviOld =
    'async function TVi(a10,b10,c10){let d10=TPe("uninstall",a10,b10),f10=ln(a10);if(!f10){d10("error","unknown agent: "+a10);return}if(zV(a10,Er(f10))){d10("error",f10["label"]+" ships with Jay and cannot be uninstalled.");return}if(c10["liveTurns"]()["some"](h10=>ot(h10["sessionKey"])["agent"]===a10)){d10("error",f10["label"]+" is running a turn right now. Stop it (or let it finish), then uninstall.");return}if(d10("updating"),cR(f10)&&(mje(f10),await f_n(f10),c10["keptDropped"]?.(a10),d10("progress","removed the copy Jay kept under ~/.jay/kept-agents/"+a10),!Er(f10))){try{await c10["republish"]()}finally{d10("done")}return}let g4=await r_n(f10,h10=>d10("progress",h10),{"pinnedBy":sTt(f10)});jB(a10);try{await c10["republish"]()}finally{d10(g4["ok"]?"done":"error",g4["ok"]?void 0:g4["output"])}}';
  const tviPatched =
    'async function TVi(a10,b10,c10){let d10=TPe("uninstall",a10,b10),f10=ln(a10);if(!f10){d10("error","unknown agent: "+a10);return}if(zV(a10,Er(f10))){d10("error",f10["label"]+" ships with Jay and cannot be uninstalled.");return}if(GE(a10)||(a10==="vibe"&&typeof liteVibeInstallBusy=="boolean"&&liteVibeInstallBusy)){d10("error",Uj(a10),void 0,"busy");return}let _cnt=k5=>k5["filter"](m10=>ot(m10)["agent"]===a10)["length"],_turns=_cnt(c10["liveTurns"]()["map"](k5=>k5["sessionKey"])),_terms=c10["terminalKeys"]?_cnt(c10["terminalKeys"]()):0;if(!_turns&&!_terms){await c10["releaseIdleWarm"]?.(a10)?.["catch"]?.(()=>{})}let _busy=!_turns&&!_terms&&c10["busyAgentIds"]?(await c10["busyAgentIds"]())["has"](a10):false;if(_turns||_terms||_busy){let _why=[];_turns&&_why["push"](_turns+" turn"+(_turns===1?" is":"s are")+" running");_terms&&_why["push"](_terms+" terminal pane"+(_terms===1?" has":"s have")+" it open");_why["length"]||_why["push"]("background work, or a turn in another Jay window, is still running");d10("error",f10["label"]+" is in use: "+_why["join"](" and ")+". Stop it (or let it finish), then uninstall.",void 0,"in-use");return}if(d10("updating"),cR(f10)&&(mje(f10),await f_n(f10),c10["keptDropped"]?.(a10),d10("progress","removed the copy Jay kept under "+(typeof KE=="string"&&KE?require("node:path")["join"](KE,a10):"~/.jay/kept-agents/"+a10)),!Er(f10))){try{await c10["republish"]()}finally{d10("done")}return}let g4=await r_n(f10,h10=>d10("progress",h10),{"pinnedBy":sTt(f10)});jB(a10);try{await c10["republish"]()}finally{d10(g4["ok"]?"done":"error",g4["ok"]?void 0:g4["output"])}}';
  r = replaceAnchor(
    src,
    'TVi() safe teardown mirroring Q5c() and real kept-agents path',
    tviOld,
    tviPatched,
    (s) => s.includes(tviPatched),
  );
  src = r.src;
  report.cliUninstallTVi = r.status;

  // 6ac-13) case "uninstallCli": forward (phase, message, needs, reason)
  const wsUninstallOld =
    'case"uninstallCli":this["host"]["uninstallCli"](c10["id"],(A10,B2)=>b10["client"]["send"]({"type":"cliStatus","id":c10["id"],"phase":A10,"message":B2}));break;';
  const wsUninstallPatched =
    'case"uninstallCli":this["host"]["uninstallCli"](c10["id"],(A10,B2,D2,E5)=>b10["client"]["send"]({"type":"cliStatus","id":c10["id"],"phase":A10,"message":B2,"needs":D2,"reason":E5}));break;';
  r = replaceAnchor(
    src,
    'WS case uninstallCli forward needs and reason',
    wsUninstallOld,
    wsUninstallPatched,
    (s) => s.includes(wsUninstallPatched),
  );
  src = r.src;
  report.cliUninstallWsForward = r.status;

  // 6ad) Make upstream bundled skills opt-in (default off) so Kitsune does not auto-seed
  //      eval / jay-* skills into ~/.jay/skills on startup. When _1n() returns false,
  //      eii(dir, { install: false }) calls Jsi() to remove unmodified .jay-skill.json-stamped
  //      bundled skill directories while leaving user-modified or custom skills untouched.
  const bundledSkillsOld = 'function _1n(){return me()["bundledSkills"]!==false}';
  const bundledSkillsPatched = 'function _1n(){return me()["bundledSkills"]===true}';
  r = replaceAnchor(
    src,
    'bundled skills opt-in guard _1n',
    bundledSkillsOld,
    bundledSkillsPatched,
    (s) => s.includes(bundledSkillsPatched),
  );
  src = r.src;
  report.bundledSkillsOptIn = r.status;

  // 6ae) Global /kswarm host slash command hooks (coexists with AGY native /swarm,
  //      zero startup overhead, zero async overhead for normal prompts, leaves X3n/Z3n/xli/YDt
  //      untouched, and guarantees Turn-1 sessionKey creation + activation before MCP/driver launch).
  const kswarmEliOld =
    'function Eli(a10){return X3n["filter"](b10=>!b10["agents"]||b10["agents"]["includes"](a10))["map"](b10=>({"name":b10["name"],"description":b10["description"],"source":"host"}))}';
  const kswarmEliPatched =
    'function Eli(a10){let _b=X3n["filter"](b10=>!b10["agents"]||b10["agents"]["includes"](a10))["map"](b10=>({"name":b10["name"],"description":b10["description"],"source":"host"})),_e;try{_e=globalThis["__kitsuneAgentDispatch"]?.["getHostCommands"]?.(a10)}catch{}if(!Array["isArray"](_e)||!_e["length"])return _b;let _s=new Set(_b["map"](c10=>c10?.["name"]));for(let c10 of _e)c10&&c10["name"]&&!_s["has"](c10["name"])&&(_s["add"](c10["name"]),_b["push"](c10));return _b}';
  r = replaceAnchor(
    src,
    'kswarm host slash command registration Eli',
    kswarmEliOld,
    kswarmEliPatched,
    (s) => s.includes(kswarmEliPatched),
  );
  src = r.src;
  report.kswarmHostCommandsEli = r.status;

  const kswarmSubmitOld =
    'let H10=Z3n(b10);if(H10)return await xli(H10,D2,{"fork":ci=>this["forkSession"]({...ci,"by":b10["author"]??null}),"ask":ci=>this["loom"]["io"]["sideQuestion"](ci),"askByFork":ci=>pDi(this,{...ci,"by":b10["author"]??null,...b10["author"]?{"author":b10["author"]}:{},"log":this["opts"]["log"]})});';
  const kswarmSubmitPatched =
    kswarmSubmitOld +
    'let _ksAct=false;if(!b10["noQueue"]&&!b10["controlPrompt"]&&typeof b10["prompt"]=="string"&&/^\\/kswarm(?:\\s|$)/i["test"](b10["prompt"])){let _ka=b10["agent"]?String(b10["agent"]):D2?String(D2)["split"](":")[0]:String(this["defaultAgentId"]||""),_kr=await globalThis["__kitsuneAgentDispatch"]?.["expandSwarmPrompt"]?.(_ka,D2,b10["prompt"]);if(_kr?.["error"])throw new ks(_kr["error"]);_kr?.["handled"]&&_kr?.["prompt"]&&(b10={...b10,"prompt":_kr["prompt"]}),_kr?.["activate"]&&(_ksAct=true)}';
  r = replaceAnchor(
    src,
    'kswarm submitPrompt expansion hook',
    kswarmSubmitOld,
    kswarmSubmitPatched,
    (s) => s.includes(kswarmSubmitPatched),
  );
  src = r.src;
  report.kswarmSubmitPromptHook = r.status;

  const kswarmNewSessionIdOld =
    'let aG=!az&&!aE&&!al?this["prewarms"]["claim"](b10["prewarmId"],X,ak):null,aM=!az&&!aE?k5?.["presetSessionId"]??aG??(XIe(b10["prompt"])["length"]||b10["route"]!==void 0||b10["ephemeralRoute"]||b10["userToken"]||b10["gitToken"]||zD(b10)?(0,ipr["randomUUID"])():null):null,aN=az??(aM?an(X,aM):null);';
  const kswarmNewSessionIdPatched =
    'let aG=!az&&!aE&&!al?this["prewarms"]["claim"](b10["prewarmId"],X,ak):null,aM=!az&&!aE?k5?.["presetSessionId"]??aG??(_ksAct||XIe(b10["prompt"])["length"]||b10["route"]!==void 0||b10["ephemeralRoute"]||b10["userToken"]||b10["gitToken"]||zD(b10)?(0,ipr["randomUUID"])():null):null,aN=az??(aM?an(X,aM):null);';
  r = replaceAnchor(
    src,
    'kswarm Turn-1 newSessionId allocation',
    kswarmNewSessionIdOld,
    kswarmNewSessionIdPatched,
    (s) => s.includes(kswarmNewSessionIdPatched),
  );
  src = r.src;
  report.kswarmNewSessionId = r.status;

  const kswarmActivateOld =
    'by=aM??bk?.["sessionId"]??(aE&&!b0&&(b10["userToken"]||b10["gitToken"]||zD(b10)||this["carriesThread"](aE)||bu)?(0,ipr["randomUUID"])():null),bz=az??b0?.["sessionKey"]??(by?an(X,by):null);';
  const kswarmActivatePatched =
    'by=aM??bk?.["sessionId"]??(aE&&!b0&&(_ksAct||b10["userToken"]||b10["gitToken"]||zD(b10)||this["carriesThread"](aE)||bu)?(0,ipr["randomUUID"])():null),bz=az??b0?.["sessionKey"]??(by?an(X,by):null);if(_ksAct&&bz&&bz!==D2)globalThis["__kitsuneAgentDispatch"]?.["activateSwarmSession"]?.(bz);';
  r = replaceAnchor(
    src,
    'kswarm Turn-1 activateSwarmSession hook',
    kswarmActivateOld,
    kswarmActivatePatched,
    (s) => s.includes(kswarmActivatePatched),
  );
  src = r.src;
  report.kswarmActivateSession = r.status;

  // 6af) Unlock readAgySwarmBoard for /kswarm on ALL CLIs (falls through unchanged to native AGY),
  //      project live/settled /kswarm subAgents onto parent turns (so built-in gSe Swarm card renders
  //      on Claude/Codex/DeepSeek/Vibe/AGY/etc.), and expose pushKswarmSnapshot for live updates.
  const kswarmReadBoardOld =
    'async["readAgySwarmBoard"](b10,c10,d10){let{agent:f10}=ot(b10);if(f10!=="antigravity")return null;';
  const kswarmReadBoardPatched =
    'async["readAgySwarmBoard"](b10,c10,d10){let _kb;try{_kb=globalThis["__kitsuneAgentDispatch"]?.["readKswarmBoard"]?.(b10,c10,Math["max"](0,Number(d10)||0))}catch{}if(_kb)return _kb;let{agent:f10}=ot(b10);if(f10!=="antigravity")return null;';
  r = replaceAnchor(
    src,
    'kswarm readAgySwarmBoard non-AGY unlock hook',
    kswarmReadBoardOld,
    kswarmReadBoardPatched,
    (s) => s.includes(kswarmReadBoardPatched),
  );
  src = r.src;
  report.kswarmReadBoard = r.status;

  const kswarmProjectSnapOld =
    '["projectShownSnapshot"](a10,b10){return b10=this["codexQuestions"]["project"](a10,b10),!Jk["isStandIn"](b10)&&!UHt(b10)?b10:Jk["overlay"](b10,{"prompt":c10=>LHt(c10["prompt"]),"text":c10=>FHt(c10["text"])})}';
  const kswarmProjectSnapV1 =
    '["projectShownSnapshot"](a10,b10){b10=this["codexQuestions"]["project"](a10,b10);let _ks;try{_ks=globalThis["__kitsuneAgentDispatch"]?.["getKswarmSubAgents"]?.(a10,b10)}catch{}if(Array["isArray"](_ks)&&_ks["length"]>0){let _ex=Array["isArray"](b10?.["subAgents"])?b10["subAgents"]:[],_by=new Map(_ex["map"](x=>[x?.["id"],x]));for(let x of _ks)x&&x["id"]&&_by["set"](x["id"],x);b10={...b10,"subAgents":[..._by["values"]()]}}return!Jk["isStandIn"](b10)&&!UHt(b10)?b10:Jk["overlay"](b10,{"prompt":c10=>LHt(c10["prompt"]),"text":c10=>FHt(c10["text"])})}["pushKswarmSnapshot"](a10){let b10=this["snapByKey"]["get"](a10);if(!b10)return;let c10=this["projectShownSnapshot"](a10,b10["snap"]);this["sessionEmitter"]["emit"](a10,++b10["seq"],{"set":{"subAgents":c10["subAgents"]??[]}})}';
  const kswarmProjectSnapPatched =
    '["projectShownSnapshot"](a10,b10){b10=this["codexQuestions"]["project"](a10,b10);let _ks;try{_ks=globalThis["__kitsuneAgentDispatch"]?.["getKswarmSubAgents"]?.(a10,b10)}catch{}if(Array["isArray"](_ks)&&_ks["length"]>0){let _ex=Array["isArray"](b10?.["subAgents"])?b10["subAgents"]:[],_by=new Map(_ex["map"](x=>[x?.["id"],x]));/*kitsune-kswarm-project-snap-v2*/for(let x of _ks){if(!x||!x["id"])continue;let _p=_by["get"](x["id"]);_by["set"](x["id"],{...x,...x["textAt"]===void 0&&_p?.["textAt"]!==void 0?{"textAt":_p["textAt"]}:{},...x["backAt"]===void 0&&_p?.["backAt"]!==void 0?{"backAt":_p["backAt"]}:{}})}b10={...b10,"subAgents":[..._by["values"]()]}}return!Jk["isStandIn"](b10)&&!UHt(b10)?b10:Jk["overlay"](b10,{"prompt":c10=>LHt(c10["prompt"]),"text":c10=>FHt(c10["text"])})}["pushKswarmSnapshot"](a10){let b10=this["snapByKey"]["get"](a10);if(!b10)return;let c10=this["projectShownSnapshot"](a10,b10["snap"]);this["sessionEmitter"]["emit"](a10,++b10["seq"],{"set":{"subAgents":c10["subAgents"]??[]}})}';
  r = replaceAnyAnchor(
    src,
    'kswarm Host.projectShownSnapshot & pushKswarmSnapshot hook (v2 textAt/backAt preserve)',
    [kswarmProjectSnapV1, kswarmProjectSnapOld],
    kswarmProjectSnapPatched,
    (s) => s.includes(kswarmProjectSnapPatched),
  );
  src = r.src;
  report.kswarmProjectSnapshot = r.status;

  const kswarmDecorateHistOld =
    'this["store"]instanceof $v&&this["store"]["touchTurns"](k5,m10),{...D2,"turns":[...D2["turns"]]}}';
  const kswarmDecorateHistPatched =
    'this["store"]instanceof $v&&this["store"]["touchTurns"](k5,m10),{...D2,"turns":(()=>{let _kt=[...D2["turns"]];try{let _kr=globalThis["__kitsuneAgentDispatch"]?.["decorateHistoryTurns"]?.(b10,_kt);if(Array["isArray"](_kr))return _kr}catch{}return _kt})()}}';
  r = replaceAnchor(
    src,
    'kswarm Host.composeHistory decorateHistoryTurns hook',
    kswarmDecorateHistOld,
    kswarmDecorateHistPatched,
    (s) => s.includes(kswarmDecorateHistPatched),
  );
  src = r.src;
  report.kswarmDecorateHistory = r.status;

  // 6ag) KSwarm universal in-flight turn-hold, mid-swarm auto-steer, and native history folding:
  //      - Hub.dispatchTurn: wrap $Zr(n10) via wrapKswarmDriver(sessionKey, taskId, driver)
  //      - Host.enqueuePrompt: unlock CMi & capabilities.steer for active KSwarm sessions/holds across all 12 CLIs
  //      - QTi: fold <kswarm-wakeup> continuation rounds into Turn 1 while keeping interleaved steers intact
  //      - Host.composeFrom: strip leading <agent-dispatch> policy prefix from native transcript turns so Turn 1
  //        aligns cleanly in QTi/JTi/Usr across non-Claude CLIs (Codex/DeepSeek/OpenCode/Qwen/Pi/etc.)
  const kswarmDriverWrapOld =
    'this["settleTurn"](b10,W,j10["run"]($Zr(n10),W,k5["prompt"],M2,K6,U,V),S5)';
  const kswarmDriverWrapPatched =
    'this["settleTurn"](b10,W,j10["run"](/*kitsune-kswarm-driver-wrap-v1*/((_kd)=>globalThis["__kitsuneAgentDispatch"]?.["wrapKswarmDriver"]?.(z6,b10["taskId"],_kd)??_kd)($Zr(n10)),W,k5["prompt"],M2,K6,U,V),S5)';
  r = replaceAnchor(
    src,
    'kswarm Hub.dispatchTurn driver turn-hold wrapper',
    kswarmDriverWrapOld,
    kswarmDriverWrapPatched,
    (s) => s.includes('/*kitsune-kswarm-driver-wrap-v1*/'),
  );
  src = r.src;
  report.kswarmDriverWrap = r.status;

  const kswarmEnqueueSteerOld =
    'let E5=N6t(j10),F10=E5&&CMi(n10,j10["prompt"])?this["loom"]["io"]["getSnapshot"](k5)?.["snapshot"]:void 0,G10=F10?.["taskId"]&&j10["author"]?.["userId"]===this["collab"]["authorOf"](k5,F10["taskId"])?.["userId"]?F10:null,H10=VTe(G10),I5=(!!j10["steer"]||H10||E5&&this["turnAwaitsAsk"](k5))&&mn(x5)&&!j10["controlPrompt"]&&!!this["agentCards"]["find"](J9=>J9["id"]===n10)?.["capabilities"]?.["steer"];';
  const kswarmEnqueueSteerPatched =
    '/*kitsune-kswarm-enqueue-steer-v1*/let E5=N6t(j10),F10=E5&&(CMi(n10,j10["prompt"])||(!!globalThis["__kitsuneAgentDispatch"]?.["isKswarmSession"]?.(k5)&&!/^\\s*\\/[\\w:-]+(?:\\s|$)/["test"](j10["prompt"])))?this["loom"]["io"]["getSnapshot"](k5)?.["snapshot"]:void 0,G10=F10?.["taskId"]&&j10["author"]?.["userId"]===this["collab"]["authorOf"](k5,F10["taskId"])?.["userId"]?F10:null,H10=VTe(G10),I5=(!!j10["steer"]||H10||E5&&this["turnAwaitsAsk"](k5))&&mn(x5)&&!j10["controlPrompt"]&&(!!this["agentCards"]["find"](J9=>J9["id"]===n10)?.["capabilities"]?.["steer"]||((H10||!!j10["steer"])&&!!globalThis["__kitsuneAgentDispatch"]?.["hasKswarmHold"]?.(k5)));';
  r = replaceAnchor(
    src,
    'kswarm Host.enqueuePrompt auto-steer unlock hook',
    kswarmEnqueueSteerOld,
    kswarmEnqueueSteerPatched,
    (s) => s.includes('/*kitsune-kswarm-enqueue-steer-v1*/'),
  );
  src = r.src;
  report.kswarmEnqueueSteer = r.status;

  const kswarmQtiFoldOld =
    'function QTi(b10,f10,g4=[]){let h10=f10["map"](q5=>({"prompt":q5["prompt"]??"","steers":DTi(q5["steers"]),"consumed":0,"bound":false,"healable":false}))["filter"](q5=>q5["steers"]["length"]>0&&(q5["prompt"]??"")["trim"]()["length"]>0);if(h10["length"]===0||b10["length"]===0)return b10;let j10=new Set;for(let q5 of g4)q5["taskId"]&&q5["anchor"]&&!DTi(q5["steers"])["length"]&&j10["add"](q5["anchor"]);let k5=[],m10=null,p10=false;for(let v10 of b10){let x5=k5[k5["length"]-1];if(x5&&m10&&!v10["taskId"]&&!(v10["anchor"]&&j10["has"](v10["anchor"]))){';
  const kswarmQtiFoldPatched =
    'function QTi(b10,f10,g4=[]){/*kitsune-kswarm-qti-fold-v1*/let h10=f10["map"](q5=>({"prompt":q5["prompt"]??"","steers":DTi(q5["steers"]),"consumed":0,"bound":false,"healable":false}))["filter"](q5=>q5["steers"]["length"]>0&&(q5["prompt"]??"")["trim"]()["length"]>0),_hasKw=b10["some"](q5=>typeof q5?.["prompt"]=="string"&&q5["prompt"]["trimStart"]()["startsWith"]("<kswarm-wakeup>"));if((h10["length"]===0&&!_hasKw)||b10["length"]===0)return b10;let j10=new Set;for(let q5 of g4)q5["taskId"]&&q5["anchor"]&&!DTi(q5["steers"])["length"]&&j10["add"](q5["anchor"]);let k5=[],m10=null,p10=false;for(let v10 of b10){let x5=k5[k5["length"]-1];if(x5&&!v10["taskId"]&&typeof v10["prompt"]=="string"&&v10["prompt"]["trimStart"]()["startsWith"]("<kswarm-wakeup>")){m10&&(m10["healable"]=false),k5[k5["length"]-1]=LTi(x5,v10,null),p10=true;continue}if(x5&&m10&&!v10["taskId"]&&!(v10["anchor"]&&j10["has"](v10["anchor"]))){';
  r = replaceAnchor(
    src,
    'kswarm QTi native wakeup history folding hook',
    kswarmQtiFoldOld,
    kswarmQtiFoldPatched,
    (s) => s.includes('/*kitsune-kswarm-qti-fold-v1*/'),
  );
  src = r.src;
  report.kswarmQtiFold = r.status;

  const kswarmComposeStripOld =
    'let M2=n10["seededRows"]&&x5["length"]>0?n10["turns"]["slice"](n10["seededRows"]):n10["turns"],N2=QTi(M2,UTi(x5,v10,q5),x5),';
  const kswarmComposeStripPatched =
    'let _m2r=n10["seededRows"]&&x5["length"]>0?n10["turns"]["slice"](n10["seededRows"]):n10["turns"],M2=/*kitsune-kswarm-compose-strip-dispatch-v1*/_m2r["some"](_t=>typeof _t?.["prompt"]=="string"&&_t["prompt"]["trimStart"]()["startsWith"]("<agent-dispatch "))?_m2r["map"](_t=>{if(typeof _t?.["prompt"]!="string")return _t;let _s=_t["prompt"]["replace"](/^\\s*<agent-dispatch\\s+mode="(?:active|disabled)">[\\s\\S]*?<\\/agent-dispatch>\\s*/,"");return _s&&_s!==_t["prompt"]?{..._t,"prompt":_s}:_t}):_m2r,N2=QTi(M2,UTi(x5,v10,q5),x5),';
  r = replaceAnchor(
    src,
    'kswarm Host.composeFrom leading agent-dispatch strip hook',
    kswarmComposeStripOld,
    kswarmComposeStripPatched,
    (s) => s.includes('/*kitsune-kswarm-compose-strip-dispatch-v1*/'),
  );
  src = r.src;
  report.kswarmComposeStripDispatch = r.status;

  // 6ah) Built-in, non-uninstallable default agent `kitsune` (ACP + TUI + MCP/Computer Use +
  //      Skills + custom providers / plugin pools / model-share; NO default model & NO bundled key).
  // 6ah-1) Agent catalog entry in Ops (kf)
  const kitsuneOpsOld = '"vibe":{"id":"vibe",';
  const kitsuneOpsPatched =
    '"kitsune":{"id":"kitsune","label":"Kitsune","kind":"cli","bin":"kitsune","binEnv":"JAY_KITSUNE_BIN"},"vibe":{"id":"vibe",';
  r = replaceAnchor(
    src,
    'kitsune agent entry in Ops/kf',
    kitsuneOpsOld,
    kitsuneOpsPatched,
    (s) => s.includes('"kitsune":{"id":"kitsune","label":"Kitsune"'),
  );
  src = r.src;
  report.kitsuneCatalogOps = r.status;

  // 6ah-2) Master lists (_zn, L3s, bG, RSn)
  const kitsuneZnOld =
    '_zn=["claude","codex","antigravity","dsh","kimi","pi","qwen","zcode","grok","opencode","codebuddy","vibe","gui","echo"],L3s=new Set(["claude","codex","pi","gui","kimi","antigravity","qwen","grok"])';
  const kitsuneZnPatched =
    '_zn=["kitsune","claude","codex","antigravity","dsh","kimi","pi","qwen","zcode","grok","opencode","codebuddy","vibe","gui","echo"],L3s=new Set(["kitsune","claude","codex","pi","gui","kimi","antigravity","qwen","grok"])';
  r = replaceAnchor(
    src,
    'kitsune in _zn and L3s',
    kitsuneZnOld,
    kitsuneZnPatched,
    (s) => s.includes(kitsuneZnPatched),
  );
  src = r.src;
  report.kitsuneListsZnL3s = r.status;

  const kitsuneYbtOld = 'yBt=["claude","codex","antigravity","dsh"]';
  const kitsuneYbtPatched = 'yBt=["kitsune","claude","codex","antigravity","dsh"]';
  r = replaceAnchor(
    src,
    'kitsune first in yBt installed sort priority',
    kitsuneYbtOld,
    kitsuneYbtPatched,
    (s) => s.includes(kitsuneYbtPatched),
  );
  src = r.src;
  report.kitsuneSortYbt = r.status;

  const kitsuneAieOld =
    'aie=["claude","codex","antigravity","dsh","kimi","pi","qwen","zcode","grok","opencode","codebuddy"]';
  const kitsuneAiePatched =
    'aie=["kitsune","claude","codex","antigravity","dsh","kimi","pi","qwen","zcode","grok","opencode","codebuddy"]';
  r = replaceAnchor(
    src,
    'kitsune first in aie stock order',
    kitsuneAieOld,
    kitsuneAiePatched,
    (s) => s.includes(kitsuneAiePatched),
  );
  src = r.src;
  report.kitsuneSortAie = r.status;

  const kitsuneBgOld =
    '"vibe":{"model":"vibeModel","effort":"vibeReasoningEffort"}},W6e=new Set(Object["keys"](bG))';
  const kitsuneBgPatched =
    '"vibe":{"model":"vibeModel","effort":"vibeReasoningEffort"},"kitsune":{"model":"kitsuneModel","effort":"kitsuneReasoningEffort"}},W6e=new Set(Object["keys"](bG))';
  r = replaceAnchor(
    src,
    'kitsune in bG persistable defaults',
    kitsuneBgOld,
    kitsuneBgPatched,
    (s) => s.includes(kitsuneBgPatched),
  );
  src = r.src;
  report.kitsuneDefaultsBg = r.status;

  const kitsuneRsnOld = '    "pi":"PI_CODING_AGENT_DIR",\n    "vibe":"VIBE_HOME"\n  },';
  const kitsuneRsnPatched =
    '    "pi":"PI_CODING_AGENT_DIR",\n    "vibe":"VIBE_HOME",\n    "kitsune":"KITSUNE_HOME"\n  },';
  r = replaceAnchor(
    src,
    'kitsune in RSn home env map',
    kitsuneRsnOld,
    kitsuneRsnPatched,
    (s) => s.includes('"kitsune":"KITSUNE_HOME"'),
  );
  src = r.src;
  report.kitsuneHomeRsn = r.status;

  // 6ah-2b) Reasoning effort catalog (gVs, Uh, Ph), auto-compact threshold setting (xae), and /compact slash command (idc)
  const kitsuneGvsOld = '"qwen":$I("low","medium","high","xhigh","max")}';
  const kitsuneGvsPatched =
    '"qwen":$I("low","medium","high","xhigh","max"),"kitsune":$I("off","low","medium","high","xhigh","max")}';
  r = replaceAnchor(
    src,
    'kitsune reasoning effort levels in gVs',
    kitsuneGvsOld,
    kitsuneGvsPatched,
    (s) => s.includes(kitsuneGvsPatched),
  );
  src = r.src;
  report.kitsuneEffortGvs = r.status;

  const kitsuneUhOld =
    '"zcode":{"models":[$o("glm-5.3-flash","GLM-5.3-Flash",1e6),$o("glm-5.3","GLM-5.3",1e6),$o("glm-5.4","GLM-5.4",1e6)],"effort":Pd("zcode"),"defaultModel":"glm-5.3-flash"}}';
  const kitsuneUhPatched =
    '"zcode":{"models":[$o("glm-5.3-flash","GLM-5.3-Flash",1e6),$o("glm-5.3","GLM-5.3",1e6),$o("glm-5.4","GLM-5.4",1e6)],"effort":Pd("zcode"),"defaultModel":"glm-5.3-flash"},"kitsune":{"models":[],"effort":Pd("kitsune"),"defaultEffort":"high"}}';
  r = replaceAnchor(
    src,
    'kitsune catalog entry in Uh (zero built-in models, reasoning effort enabled)',
    kitsuneUhOld,
    kitsuneUhPatched,
    (s) => s.includes(kitsuneUhPatched),
  );
  src = r.src;
  report.kitsuneCatalogUh = r.status;

  const kitsunePhOld =
    'Ph={"claude":"high","gemini":"high","antigravity":"medium","hermes":"medium","pi":"high","dsh":"high","grok":"high","kimi":"high"}';
  const kitsunePhPatched =
    'Ph={"kitsune":"high","claude":"high","gemini":"high","antigravity":"medium","hermes":"medium","pi":"high","dsh":"high","grok":"high","kimi":"high"}';
  r = replaceAnchor(
    src,
    'kitsune default effort in Ph',
    kitsunePhOld,
    kitsunePhPatched,
    (s) => s.includes(kitsunePhPatched),
  );
  src = r.src;
  report.kitsuneDefaultEffortPh = r.status;

  const kitsuneY5Old = 'case"codebuddy":return co(a10["codebuddyModel"])}return""}function zNn(';
  const kitsuneY5Patched =
    'case"codebuddy":return co(a10["codebuddyModel"]);case"kitsune":return co(a10["kitsuneModel"])}return""}function zNn(';
  r = replaceAnchor(
    src,
    'kitsune persisted model reader in y5 (no hardcoded default)',
    kitsuneY5Old,
    kitsuneY5Patched,
    (s) => s.includes(kitsuneY5Patched),
  );
  src = r.src;
  report.kitsuneReadModelY5 = r.status;

  const kitsuneZnnEffortOld =
    'case"hermes":return co(a10["hermesReasoningEffort"]||Sse("hermes")||Ph["hermes"])["toLowerCase"]()||Ph["hermes"]||null}return null}';
  const kitsuneZnnEffortPatched =
    'case"hermes":return co(a10["hermesReasoningEffort"]||Sse("hermes")||Ph["hermes"])["toLowerCase"]()||Ph["hermes"]||null;case"kitsune":return co(a10["kitsuneReasoningEffort"]||Ph["kitsune"])["toLowerCase"]()||Ph["kitsune"]||null}return null}';
  r = replaceAnchor(
    src,
    'kitsune persisted reasoning effort reader in zNn',
    kitsuneZnnEffortOld,
    kitsuneZnnEffortPatched,
    (s) => s.includes(kitsuneZnnEffortPatched),
  );
  src = r.src;
  report.kitsuneReadEffortZnn = r.status;

  const kitsuneXaeOld =
    'xae={"claude":"claudeAutoCompactPercent","codex":"codexAutoCompactPercent"}';
  const kitsuneXaePatched =
    'xae={"kitsune":"kitsuneAutoCompactPercent","claude":"claudeAutoCompactPercent","codex":"codexAutoCompactPercent"}';
  r = replaceAnchor(
    src,
    'kitsune autoCompactPercent knob in xae',
    kitsuneXaeOld,
    kitsuneXaePatched,
    (s) => s.includes(kitsuneXaePatched),
  );
  src = r.src;
  report.kitsuneAutoCompactXae = r.status;

  const kitsuneIdcOld = 'idc={"claude":[';
  const kitsuneIdcPatched =
    'idc={"kitsune":[{"name":"compact","description":"Compact the conversation context"}],"claude":[';
  r = replaceAnchor(
    src,
    'kitsune /compact slash command in idc',
    kitsuneIdcOld,
    kitsuneIdcPatched,
    (s) => s.includes(kitsuneIdcPatched),
  );
  src = r.src;
  report.kitsuneSlashCommandsIdc = r.status;

  // 6ah-3) makeKitsuneDriver (ACP + TUI + permissions + effort + 85% auto-compaction) + pqi/hqi/fqi + host warm pool
  const kitsuneDriverFnCodeV1 = [
    'function liteKitsuneWarmMax(){if(process["env"]["JAY_KITSUNE_WARM"]==="0")return 0;let a=Number(process["env"]["JAY_KITSUNE_WARM_MAX"]);return process["env"]["JAY_KITSUNE_WARM_MAX"]!==void 0&&Number["isFinite"](a)&&a>=0?Math["floor"](a):S8()}',
    'function liteKitsuneSessionDir(env){const _p=require("node:path"),_o=require("node:os");const d=env?.["KITSUNE_SESSION_DIR"]?.trim()||process["env"]["KITSUNE_SESSION_DIR"]?.trim();if(d)return d;const h=env?.["KITSUNE_HOME"]?.trim()||process["env"]["KITSUNE_HOME"]?.trim();if(h)return _p.join(h,"sessions");if(typeof ie=="string"&&ie)return _p.join(ie,"kitsune-sessions");return _p.join(_o.homedir(),".kitsune","sessions")}',
    'function liteKitsuneSessionFile(sessionId,env){const id=typeof sessionId=="string"?sessionId.trim():"";if(!id||id==="."||id===".."||/[\\\\/]/.test(id))return null;const _fs=require("node:fs"),_p=require("node:path");const f=_p.join(liteKitsuneSessionDir(env),id+".jsonl");try{return _fs.existsSync(f)?f:null}catch{return null}}',
    'function liteKitsunePermMode(input){const _dp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("kitsune",input?.["kernelSessionId"]);if(_dp?.["mode"])return _dp["mode"];if(typeof BCe=="function"&&input?.["kernelSessionId"]&&BCe("kitsune",input["kernelSessionId"]))return"plan";if(typeof XHt=="function"&&input?.["kernelSessionId"]&&XHt("kitsune",input["kernelSessionId"]))return"plan";const raw=input?.["agentMode"]||(typeof OS=="function"?OS("kitsune"):"workspace");if(raw==="bypassPermissions"||raw==="full"||raw==="yolo"||raw==="auto-approve")return"full";if(raw==="auto"||raw==="default"||raw==="ask")return"auto";if(raw==="plan"||raw==="read-only")return"plan";return"workspace"}',
    'function makeKitsuneDriver(command,log){return new class extends Ww{constructor(){super({id:"kitsune",displayName:"Kitsune",command,args:["acp"],fsAccess:false,elicitation:false,resumeWithoutReplay:true,warmMax:liteKitsuneWarmMax,reapChildGroups:true,cancelSettleMs:5e3,log,capabilities:{steer:false,interact:true,resume:true,tui:true}})}_kitsuneEnv(input){const _m=liteKitsunePermMode(input),_dir=liteKitsuneSessionDir(input?.["env"]);return{KITSUNE_SESSION_DIR:_dir,KITSUNE_PERMISSION_MODE:_m,...(input?.["env"]||{})}}handshakeFacts(input){return{permMode:liteKitsunePermMode(input)}}nativeSessionExists(input){return!!liteKitsuneSessionFile(input?.["sessionId"],input?.["env"])}autoApprove(input,params){if(liteKitsunePermMode(input)!=="full")return false;return(Array["isArray"](params?.["options"])?params["options"]:[])["filter"](o=>o?.["kind"]==="allow_once")["length"]===1}run(input,context){return super.run({...input,env:this._kitsuneEnv(input)},context)}prewarm(input){return super.prewarm({...input,env:this._kitsuneEnv(input)})}async applySelection(client,sessionId,input){if(input?.["model"])await client["request"]("session/set_model",{sessionId,modelId:input["model"]},15e3)["catch"](()=>({}));await client["request"]("session/set_mode",{sessionId,modeId:liteKitsunePermMode(input)},15e3)["catch"](()=>({}))}tui(a10){const args=[],_m=liteKitsunePermMode(a10);if(a10["model"])args.push("--model",a10["model"]);if(a10["sessionId"])args.push("--resume",a10["sessionId"]);else if(a10["newSessionId"])args.push("--session-id",a10["newSessionId"]);if(!a10["extraArgs"]?.some(x=>x==="--perm"||x==="--permission-mode"))args.push("--perm",_m);if(a10["extraArgs"]?.["length"])args.push(...a10["extraArgs"]);const env={KITSUNE_SESSION_DIR:liteKitsuneSessionDir(a10["env"]),KITSUNE_PERMISSION_MODE:_m,...(a10["env"]||{})};return{command:this["cfg"]["command"],args,cwd:a10["workdir"],env}}}()}',
  ].join('\n');

  const kitsuneDriverFnCodeV2 = [
    '/*kitsune-driver-v2*/function liteKitsuneWarmMax(){if(process["env"]["JAY_KITSUNE_WARM"]==="0")return 0;let a=Number(process["env"]["JAY_KITSUNE_WARM_MAX"]);return process["env"]["JAY_KITSUNE_WARM_MAX"]!==void 0&&Number["isFinite"](a)&&a>=0?Math["floor"](a):S8()}',
    'function liteKitsuneSessionDir(env){const _p=require("node:path"),_o=require("node:os");const d=env?.["KITSUNE_SESSION_DIR"]?.trim()||process["env"]["KITSUNE_SESSION_DIR"]?.trim();if(d)return d;const h=env?.["KITSUNE_HOME"]?.trim()||process["env"]["KITSUNE_HOME"]?.trim();if(h)return _p.join(h,"sessions");if(typeof ie=="string"&&ie)return _p.join(ie,"kitsune-sessions");return _p.join(_o.homedir(),".kitsune","sessions")}',
    'function liteKitsuneSessionFile(sessionId,env){const id=typeof sessionId=="string"?sessionId.trim():"";if(!id||id==="."||id===".."||/[\\\\/]/.test(id))return null;const _fs=require("node:fs"),_p=require("node:path");const f=_p.join(liteKitsuneSessionDir(env),id+".jsonl");try{return _fs.existsSync(f)?f:null}catch{return null}}',
    'function liteKitsunePermMode(input){const _dp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("kitsune",input?.["kernelSessionId"]);if(_dp?.["mode"])return _dp["mode"];if(typeof BCe=="function"&&input?.["kernelSessionId"]&&BCe("kitsune",input["kernelSessionId"]))return"plan";if(typeof XHt=="function"&&input?.["kernelSessionId"]&&XHt("kitsune",input["kernelSessionId"]))return"plan";const raw=input?.["agentMode"]||(typeof OS=="function"?OS("kitsune"):"workspace");if(raw==="bypassPermissions"||raw==="full"||raw==="yolo"||raw==="auto-approve")return"full";if(raw==="auto"||raw==="default"||raw==="ask")return"auto";if(raw==="plan"||raw==="read-only")return"plan";return"workspace"}',
    'function liteKitsuneAutoCompactPercent(){try{if(typeof _ae=="function"&&typeof me=="function"){const v=_ae(me(),"kitsune");if(typeof v=="number"&&Number["isInteger"](v)&&v>=1&&v<=100)return v}}catch{}return 85}',
    'function makeKitsuneDriver(command,log){return new class extends Ww{constructor(){super({id:"kitsune",displayName:"Kitsune",command,args:["acp"],fsAccess:false,elicitation:false,resumeWithoutReplay:true,warmMax:liteKitsuneWarmMax,reapChildGroups:true,cancelSettleMs:5e3,log,capabilities:{steer:false,interact:true,resume:true,tui:true}})}_kitsuneEnv(input){const _m=liteKitsunePermMode(input),_dir=liteKitsuneSessionDir(input?.["env"]),_acp=liteKitsuneAutoCompactPercent();return{KITSUNE_SESSION_DIR:_dir,KITSUNE_PERMISSION_MODE:_m,KITSUNE_AUTO_COMPACT_PERCENT:String(_acp),...(typeof input?.["contextWindow"]=="number"&&input["contextWindow"]>0?{KITSUNE_CONTEXT_WINDOW:String(input["contextWindow"])}:{}),...(input?.["env"]||{}),...(input?.["effort"]?{KITSUNE_REASONING_EFFORT:String(input["effort"])}:{})}}handshakeFacts(input){return{permMode:liteKitsunePermMode(input)}}nativeSessionExists(input){return!!liteKitsuneSessionFile(input?.["sessionId"],input?.["env"])}autoApprove(input,params){if(liteKitsunePermMode(input)!=="full")return false;return(Array["isArray"](params?.["options"])?params["options"]:[])["filter"](o=>o?.["kind"]==="allow_once")["length"]===1}onNotification(b10,c10,d10,f10,g4){if(b10==="session/update"){const u=c10?.["update"]??c10;if(u?.["sessionUpdate"]==="kitsune_compaction"){const tr=u["trigger"]==="manual"?"manual":"auto";if(u["phase"]==="start"){g4["emit"]({type:"compaction",trigger:tr,phase:"start",...(typeof u["atTokens"]=="number"?{atTokens:u["atTokens"]}:{})})}else if(u["phase"]==="failed"){g4["emit"]({type:"compaction",trigger:tr,phase:"failed",...(u["error"]?{error:String(u["error"])}:{})})}else{if(typeof u["afterTokens"]=="number")d10["contextUsed"]=u["afterTokens"];g4["emit"]({type:"compaction",trigger:tr,atTokens:typeof u["atTokens"]=="number"?u["atTokens"]:d10["contextUsed"]??null,...(typeof u["afterTokens"]=="number"?{afterTokens:u["afterTokens"]}:{}),...(typeof u["durationMs"]=="number"?{durationMs:u["durationMs"]}:{})})}return}}return super.onNotification(b10,c10,d10,f10,g4)}run(input,context){return super.run({...input,env:this._kitsuneEnv(input)},context)}prewarm(input){return super.prewarm({...input,env:this._kitsuneEnv(input)})}async applySelection(client,sessionId,input){const _env=input?.["env"]||{},_cw=typeof input?.["contextWindow"]=="number"&&input["contextWindow"]>0?input["contextWindow"]:Number(_env["KITSUNE_CONTEXT_WINDOW"]||0),_mt=Number(_env["KITSUNE_MAX_OUTPUT_TOKENS"]||0);if(input?.["model"]||_env["KITSUNE_API_BASE_URL"])await client["request"]("session/set_model",{sessionId,...(input?.["model"]?{modelId:input["model"]}:{}),...(_env["KITSUNE_API_BASE_URL"]?{baseUrl:_env["KITSUNE_API_BASE_URL"]}:{}),...(_env["KITSUNE_API_KEY"]!==void 0?{apiKey:_env["KITSUNE_API_KEY"]}:{}),...(_env["KITSUNE_API_PROTOCOL"]?{protocol:_env["KITSUNE_API_PROTOCOL"]}:{}),...(_cw>0?{contextWindow:_cw}:{}),...(_mt>0?{maxTokens:_mt}:{})},15e3)["catch"](()=>({}));if(_env["KITSUNE_API_HEADERS"])await client["request"]("session/set_config_option",{sessionId,configId:"headers",value:_env["KITSUNE_API_HEADERS"]},15e3)["catch"](()=>({}));await client["request"]("session/set_mode",{sessionId,modeId:liteKitsunePermMode(input)},15e3)["catch"](()=>({}));await client["request"]("session/set_config_option",{sessionId,configId:"effort",value:input?.["effort"]?String(input["effort"]):""},15e3)["catch"](()=>({}));await client["request"]("session/set_config_option",{sessionId,configId:"auto_compact_percent",value:String(liteKitsuneAutoCompactPercent())},15e3)["catch"](()=>({}))}tui(a10){const args=[],_m=liteKitsunePermMode(a10),_acp=liteKitsuneAutoCompactPercent();if(a10["model"])args.push("--model",a10["model"]);if(a10["effort"]&&!a10["extraArgs"]?.some(x=>x==="--effort"||x==="--reasoning-effort"))args.push("--effort",a10["effort"]);if(a10["sessionId"])args.push("--resume",a10["sessionId"]);else if(a10["newSessionId"])args.push("--session-id",a10["newSessionId"]);if(!a10["extraArgs"]?.some(x=>x==="--perm"||x==="--permission-mode"))args.push("--perm",_m);if(a10["extraArgs"]?.["length"])args.push(...a10["extraArgs"]);const env={KITSUNE_SESSION_DIR:liteKitsuneSessionDir(a10["env"]),KITSUNE_PERMISSION_MODE:_m,KITSUNE_AUTO_COMPACT_PERCENT:String(_acp),...(a10["env"]||{}),...(a10["effort"]?{KITSUNE_REASONING_EFFORT:String(a10["effort"])}:{})};return{command:this["cfg"]["command"],args,cwd:a10["workdir"],env}}}()}',
  ].join('\n');

  const kitsuneDriverFnCodeV8 = [
    '/*kitsune-driver-v8*/function liteKitsuneWarmMax(){if(process["env"]["JAY_KITSUNE_WARM"]==="0")return 0;let a=Number(process["env"]["JAY_KITSUNE_WARM_MAX"]);return process["env"]["JAY_KITSUNE_WARM_MAX"]!==void 0&&Number["isFinite"](a)&&a>=0?Math["floor"](a):S8()}',
    'function liteKitsuneSessionDir(env){const _p=require("node:path"),_o=require("node:os");const d=env?.["KITSUNE_SESSION_DIR"]?.trim()||process["env"]["KITSUNE_SESSION_DIR"]?.trim();if(d)return d;const h=env?.["KITSUNE_HOME"]?.trim()||process["env"]["KITSUNE_HOME"]?.trim();if(h)return _p.join(h,"sessions");if(typeof ie=="string"&&ie)return _p.join(ie,"kitsune-sessions");return _p.join(_o.homedir(),".kitsune","sessions")}',
    'function liteKitsuneSessionFile(sessionId,env){const id=typeof sessionId=="string"?sessionId.trim():"";if(!id||id==="."||id===".."||/[\\\\/]/.test(id))return null;const _fs=require("node:fs"),_p=require("node:path");const f=_p.join(liteKitsuneSessionDir(env),id+".jsonl");try{return _fs.existsSync(f)?f:null}catch{return null}}',
    'function liteKitsuneSkillRoots(input){const _p=require("node:path"),_d=_p["delimiter"],_seen=new Set(),_roots=[];const _add=v=>{if(typeof v!="string")return;for(const s of v["split"](_d)){const t=s["trim"]();if(t&&!_seen["has"](t)){_seen["add"](t);_roots["push"](t)}}};if(Array["isArray"](input?.["skillRoots"]))for(const _r of input["skillRoots"])_add(_r);_add(input?.["env"]?.["KITSUNE_SKILLS_DIRS"]);_add(process["env"]["KITSUNE_SKILLS_DIRS"]);return _roots["join"](_d)}',
    'function liteKitsunePermMode(input){const _dp=globalThis["__kitsuneAgentDispatch"]?.["getDriverPolicy"]?.("kitsune",input?.["kernelSessionId"]);if(_dp?.["mode"])return _dp["mode"];if(typeof BCe=="function"&&input?.["kernelSessionId"]&&BCe("kitsune",input["kernelSessionId"]))return"plan";if(typeof XHt=="function"&&input?.["kernelSessionId"]&&XHt("kitsune",input["kernelSessionId"]))return"plan";const raw=input?.["agentMode"]||(typeof OS=="function"?OS("kitsune"):"workspace");if(raw==="plan"||raw==="read-only"||raw==="readonly")return"plan";if(raw==="auto"||raw==="default"||raw==="ask")return"auto";if(raw==="acceptEdits"||raw==="accept-edits"||raw==="auto-edit")return"acceptEdits";if(raw==="bypassPermissions"||raw==="full"||raw==="yolo"||raw==="auto-approve")return"full";return"workspace"}',
    'function liteKitsuneAutoCompactPercent(){try{if(typeof _ae=="function"&&typeof me=="function"){const v=_ae(me(),"kitsune");if(typeof v=="number"&&Number["isInteger"](v)&&v>=1&&v<=100)return v}}catch{}return 85}',
    'function makeKitsuneDriver(command,log){return new class extends Ww{constructor(){super({id:"kitsune",displayName:"Kitsune",command,args:["acp"],fsAccess:false,elicitation:false,resumeWithoutReplay:true,promptSteer:true,warmMax:liteKitsuneWarmMax,reapChildGroups:true,cancelSettleMs:5e3,log,capabilities:{steer:true,interact:true,resume:true,tui:true,importHistory:true}})}_kitsuneEnv(input){const _m=liteKitsunePermMode(input),_inEnv=input?.["env"]||{},_dir=liteKitsuneSessionDir(_inEnv),_acp=liteKitsuneAutoCompactPercent(),_sr=liteKitsuneSkillRoots(input);return{KITSUNE_SESSION_DIR:_dir,KITSUNE_PERMISSION_MODE:_m,KITSUNE_AUTO_COMPACT_PERCENT:String(_acp),...(typeof input?.["contextWindow"]=="number"&&input["contextWindow"]>0?{KITSUNE_CONTEXT_WINDOW:String(input["contextWindow"])}:{}),..._inEnv,...(_inEnv["KITSUNE_MAX_STEPS"]===void 0&&process["env"]["KITSUNE_MAX_STEPS"]!==void 0?{KITSUNE_MAX_STEPS:process["env"]["KITSUNE_MAX_STEPS"]}:{}),...(_inEnv["KITSUNE_DISABLE_COMPUTER_USE"]===void 0&&process["env"]["KITSUNE_DISABLE_COMPUTER_USE"]!==void 0?{KITSUNE_DISABLE_COMPUTER_USE:process["env"]["KITSUNE_DISABLE_COMPUTER_USE"]}:{}),...(_sr?{KITSUNE_SKILLS_DIRS:_sr}:{}),...(input?.["effort"]?{KITSUNE_REASONING_EFFORT:String(input["effort"])}:{})}}handshakeFacts(input){return{permMode:liteKitsunePermMode(input),dispatchSig:globalThis["__kitsuneAgentDispatch"]?.["getMcpSignature"]?.("kitsune",input?.["kernelSessionId"]?"kitsune:"+input["kernelSessionId"]:null)??"0"}}nativeSessionExists(input){return!!liteKitsuneSessionFile(input?.["sessionId"],input?.["env"])}importNativeHistory(a10){const id=typeof a10?.["sessionId"]=="string"?a10["sessionId"]["trim"]():"";if(!id||id==="."||id===".."||/[\\\\/]/.test(id))return 0;const turns=Array["isArray"](a10?.["turns"])?a10["turns"]:[],now=Date["now"]();let ts=now,title,written=0;const msgs=[];for(const t of turns){if(!t||typeof t!="object")continue;const p=typeof t["prompt"]=="string"?t["prompt"]["trim"]():"",x=typeof t["text"]=="string"?t["text"]["trim"]():"";if(!p&&!x)continue;written++;if(p){if(title===void 0){const _clean=p["replace"](/<(agent-dispatch|kswarm-session|handover)\\b[^>]*>[\\s\\S]*?<\\/\\1>/gi,"")["replace"](/<session-ref\\b[^>]*\\/?>/gi,"")["replace"](/<\\/?kswarm-goal\\b[^>]*>/gi,"")["replace"](/\\s+/g," ")["trim"]();title=(_clean||p["replace"](/\\s+/g," "))["slice"](0,72)}msgs["push"](JSON["stringify"]({type:"message",message:{role:"user",content:p,timestamp:ts++}}))}if(x)msgs["push"](JSON["stringify"]({type:"message",message:{role:"assistant",content:x,timestamp:ts++}}))}if(!written)return 0;const _fs=require("node:fs"),_p=require("node:path"),dir=liteKitsuneSessionDir(a10?.["env"]);_fs["mkdirSync"](dir,{recursive:true});const cwd=typeof a10?.["workdir"]=="string"&&a10["workdir"]["trim"]()?a10["workdir"]:typeof process?.["cwd"]=="function"?process["cwd"]():"",meta=JSON["stringify"]({type:"meta",id,cwd,createdAt:now,updatedAt:now,title,permissionMode:liteKitsunePermMode({})});_fs["writeFileSync"](_p["join"](dir,id+".jsonl"),meta+"\\n"+msgs["join"]("\\n")+"\\n","utf8");return written}autoApprove(input,params){if(liteKitsunePermMode(input)!=="full")return false;return(Array["isArray"](params?.["options"])?params["options"]:[])["filter"](o=>o?.["kind"]==="allow_once")["length"]===1}onNotification(b10,c10,d10,f10,g4){if(b10==="session/update"){const u=c10?.["update"]??c10;if(u?.["sessionUpdate"]==="kitsune_compaction"){const tr=u["trigger"]==="manual"?"manual":"auto";if(u["phase"]==="start"){g4["emit"]({type:"compaction",trigger:tr,phase:"start",...(typeof u["atTokens"]=="number"?{atTokens:u["atTokens"]}:{})})}else if(u["phase"]==="failed"){g4["emit"]({type:"compaction",trigger:tr,phase:"failed",...(u["error"]?{error:String(u["error"])}:{})})}else{if(typeof u["afterTokens"]=="number")d10["contextUsed"]=u["afterTokens"];g4["emit"]({type:"compaction",trigger:tr,atTokens:typeof u["atTokens"]=="number"?u["atTokens"]:d10["contextUsed"]??null,...(typeof u["afterTokens"]=="number"?{afterTokens:u["afterTokens"]}:{}),...(typeof u["durationMs"]=="number"?{durationMs:u["durationMs"]}:{})})}return}if(u?.["sessionUpdate"]==="usage_update"){const _ku=u["kitsune"];if(d10&&typeof d10=="object"&&_ku&&typeof _ku=="object"){const _prev=d10["_kitsuneTurn"]&&typeof d10["_kitsuneTurn"]=="object"?d10["_kitsuneTurn"]:{},_next={..._prev};for(const _k of["inputTokens","outputTokens","cachedReadTokens","cacheWriteTokens","reasoningTokens","modelMs","stepOutputTokens","stepModelMs"])if(typeof _ku[_k]=="number"&&Number["isFinite"](_ku[_k]))_next[_k]=_ku[_k];if(typeof _ku["cachedInputIncluded"]=="boolean")_next["cachedInputIncluded"]=_ku["cachedInputIncluded"];if(typeof _ku["wire"]=="string"&&_ku["wire"])_next["wire"]=_ku["wire"];d10["_kitsuneTurn"]=_next}return super.onNotification(b10,c10,d10,f10,g4)}}return super.onNotification(b10,c10,d10,f10,g4)}onTurnEnd(state){if(state&&typeof state=="object")state["_kitsuneTurn"]=null}promptUsage(res){const _u=res?.["usage"]&&typeof res["usage"]=="object"?res["usage"]:null,_m=res?.["_meta"]?.["kitsune"]&&typeof res["_meta"]["kitsune"]=="object"?res["_meta"]["kitsune"]:null;if(!_u&&!_m)return void 0;if(_u&&!_m)return _u;if(_m&&!_u)return _m;const _out={..._m};for(const _k of Object["keys"](_u))if(_u[_k]!==void 0&&_u[_k]!==null)_out[_k]=_u[_k];return _out}turnUsage(st,pu){const _kt=st?.["_kitsuneTurn"]&&typeof st["_kitsuneTurn"]=="object"?st["_kitsuneTurn"]:null,_pObj=pu&&typeof pu=="object"?pu:null,_pm=_pObj?.["_meta"]?.["kitsune"]&&typeof _pObj["_meta"]["kitsune"]=="object"?_pObj["_meta"]["kitsune"]:null,_num=(..._vs)=>{for(const _v of _vs)if(typeof _v=="number"&&Number["isFinite"](_v))return _v;return null},_bool=(..._vs)=>{for(const _v of _vs)if(typeof _v=="boolean")return _v;return null},_wire=typeof _pObj?.["wire"]=="string"&&_pObj["wire"]?_pObj["wire"]:typeof _pm?.["wire"]=="string"&&_pm["wire"]?_pm["wire"]:typeof _kt?.["wire"]=="string"&&_kt["wire"]?_kt["wire"]:null,_inTok=_num(_pObj?.["inputTokens"],_pObj?.["input_tokens"],_pm?.["inputTokens"],_kt?.["inputTokens"]),_outTok=_num(_pObj?.["outputTokens"],_pObj?.["output_tokens"],_pm?.["outputTokens"],_kt?.["outputTokens"]),_crTok=_num(_pObj?.["cachedReadTokens"],_pObj?.["cached_read_tokens"],_pObj?.["cachedInputTokens"],_pm?.["cachedReadTokens"],_kt?.["cachedReadTokens"]),_cwTok=_num(_pObj?.["cacheWriteTokens"],_pObj?.["cache_write_tokens"],_pm?.["cacheWriteTokens"],_kt?.["cacheWriteTokens"]),_rTok=_num(_pObj?.["reasoningTokens"],_pObj?.["reasoning_tokens"],_pm?.["reasoningTokens"],_kt?.["reasoningTokens"]),_incRaw=_bool(_pObj?.["cachedInputIncluded"],_pm?.["cachedInputIncluded"],_kt?.["cachedInputIncluded"]),_cachedInc=_incRaw!==null?_incRaw:_wire==="anthropic"?false:_wire==="openai"?true:null,_rawMs=_num(_pObj?.["modelMs"],_pm?.["modelMs"],_kt?.["modelMs"]),_modelMs=_rawMs!==null&&_rawMs>0?Math["round"](_rawMs):null,_baseIn={...(_pObj||{}),...(_inTok!==null?{inputTokens:_inTok}:{}),...(_outTok!==null?{outputTokens:_outTok}:{}),...(_crTok!==null?{cachedReadTokens:_crTok}:{})};delete _baseIn["_meta"];const _base=z8(st,_inTok!==null||_outTok!==null||_crTok!==null?_baseIn:_pObj);return{..._base,...(_cachedInc!==null?{cachedInputIncluded:_cachedInc}:{}),...(_cwTok!==null?{cacheWriteTokens:_cwTok}:{}),...(_rTok!==null?{reasoningTokens:_rTok}:{}),...(_modelMs!==null?{modelMs:_modelMs}:{})}}run(input,context){return super.run({...input,env:this._kitsuneEnv(input)},context)}prewarm(input){return super.prewarm({...input,env:this._kitsuneEnv(input)})}async applySelection(client,sessionId,input,session,state){if(state&&typeof state=="object")state["_kitsuneTurn"]=null;const _env=input?.["env"]||{},_cw=typeof input?.["contextWindow"]=="number"&&input["contextWindow"]>0?input["contextWindow"]:Number(_env["KITSUNE_CONTEXT_WINDOW"]||0),_mt=Number(_env["KITSUNE_MAX_OUTPUT_TOKENS"]||0);if(input?.["model"]||_env["KITSUNE_API_BASE_URL"])await client["request"]("session/set_model",{sessionId,...(input?.["model"]?{modelId:input["model"]}:{}),...(_env["KITSUNE_API_BASE_URL"]?{baseUrl:_env["KITSUNE_API_BASE_URL"]}:{}),...(_env["KITSUNE_API_KEY"]!==void 0?{apiKey:_env["KITSUNE_API_KEY"]}:{}),...(_env["KITSUNE_API_PROTOCOL"]?{protocol:_env["KITSUNE_API_PROTOCOL"]}:{}),...(_cw>0?{contextWindow:_cw}:{}),...(_mt>0?{maxTokens:_mt}:{})},15e3)["catch"](()=>({}));await client["request"]("session/set_config_option",{sessionId,configId:"headers",value:_env["KITSUNE_API_HEADERS"]?String(_env["KITSUNE_API_HEADERS"]):"{}"},15e3)["catch"](()=>({}));await client["request"]("session/set_mode",{sessionId,modeId:liteKitsunePermMode(input)},15e3)["catch"](()=>({}));await client["request"]("session/set_config_option",{sessionId,configId:"effort",value:input?.["effort"]?String(input["effort"]):""},15e3)["catch"](()=>({}));await client["request"]("session/set_config_option",{sessionId,configId:"auto_compact_percent",value:String(liteKitsuneAutoCompactPercent())},15e3)["catch"](()=>({}))}tui(a10){const args=[],_m=liteKitsunePermMode(a10),_acp=liteKitsuneAutoCompactPercent(),_sr=liteKitsuneSkillRoots(a10),_inEnv=a10?.["env"]||{};if(a10["model"])args.push("--model",a10["model"]);if(a10["effort"]&&!a10["extraArgs"]?.some(x=>x==="--effort"||x==="--reasoning-effort"))args.push("--effort",a10["effort"]);if(a10["sessionId"])args.push("--resume",a10["sessionId"]);else if(a10["newSessionId"])args.push("--session-id",a10["newSessionId"]);if(!a10["extraArgs"]?.some(x=>x==="--perm"||x==="--permission-mode"))args.push("--perm",_m);if(a10["extraArgs"]?.["length"])args.push(...a10["extraArgs"]);const env={KITSUNE_SESSION_DIR:liteKitsuneSessionDir(_inEnv),KITSUNE_PERMISSION_MODE:_m,KITSUNE_AUTO_COMPACT_PERCENT:String(_acp),...(typeof a10?.["contextWindow"]=="number"&&a10["contextWindow"]>0?{KITSUNE_CONTEXT_WINDOW:String(a10["contextWindow"])}:{}),..._inEnv,...(_inEnv["KITSUNE_MAX_STEPS"]===void 0&&process["env"]["KITSUNE_MAX_STEPS"]!==void 0?{KITSUNE_MAX_STEPS:process["env"]["KITSUNE_MAX_STEPS"]}:{}),...(_inEnv["KITSUNE_DISABLE_COMPUTER_USE"]===void 0&&process["env"]["KITSUNE_DISABLE_COMPUTER_USE"]!==void 0?{KITSUNE_DISABLE_COMPUTER_USE:process["env"]["KITSUNE_DISABLE_COMPUTER_USE"]}:{}),...(_sr?{KITSUNE_SKILLS_DIRS:_sr}:{}),...(a10["effort"]?{KITSUNE_REASONING_EFFORT:String(a10["effort"])}:{})};return{command:this["cfg"]["command"],args,cwd:a10["workdir"],env}}}()}',
  ].join('\n');

  const kitsuneDriverAnchor = 'function hqi(a10,b10,c10){';
  const kitsuneDriverVersionedRe =
    /\/\*kitsune-driver-v\d+\*\/function liteKitsuneWarmMax\(\)[\s\S]*?function hqi\(a10,b10,c10\)\{/;
  r = replaceAnyAnchor(
    src,
    'makeKitsuneDriver definition (v8 merged skillRoots + env passthrough + headers reset + dispatchSig + tui fallback)',
    [
      kitsuneDriverVersionedRe,
      `${kitsuneDriverFnCodeV2}\n${kitsuneDriverAnchor}`,
      `${kitsuneDriverFnCodeV1}\n${kitsuneDriverAnchor}`,
      kitsuneDriverAnchor,
    ],
    `${kitsuneDriverFnCodeV8}\n${kitsuneDriverAnchor}`,
    (s) =>
      s.includes(kitsuneDriverFnCodeV8) &&
      !/\/\*kitsune-driver-v[1-7]\*\//.test(s) &&
      (s.match(/function makeKitsuneDriver\(/g) || []).length === 1,
  );
  src = r.src;
  report.kitsuneDriverFn = r.status;

  // Forward importNativeHistory through the n7 binary-resolving driver wrapper so
  // KZr/jZr handover sees importNativeHistory on n7-wrapped drivers (e.g. kitsune).
  const kitsuneN7ImportOld =
    '["listNativeSessions"](a10){return this["inner"]["listNativeSessions"]?.(a10)??[]}["nativeSessionExists"](a10){return this["d"]["nativeSessionExists"]?.(a10)??true}},H2c=10,G2c=1e3';
  const kitsuneN7ImportPatched =
    '["listNativeSessions"](a10){return this["inner"]["listNativeSessions"]?.(a10)??[]}["nativeSessionExists"](a10){return this["d"]["nativeSessionExists"]?.(a10)??true}["importNativeHistory"](a10){return this["d"]["importNativeHistory"]?.(a10)??0}},H2c=10,G2c=1e3';
  r = replaceAnchor(
    src,
    'n7 forward importNativeHistory',
    kitsuneN7ImportOld,
    kitsuneN7ImportPatched,
    (s) => s.includes(kitsuneN7ImportPatched),
  );
  src = r.src;
  report.kitsuneN7ImportHistory = r.status;

  const kitsunePqiStubOld =
    'function pqi(a10){return a10["injected"]?{"claude":null,"codex":null,"pi":null,"dsh":null,"kimi":null,"antigravity":null,"qwen":null,"grok":null,"opencode":null,"codebuddy":null,"zcode":null}:';
  const kitsunePqiStubPatched =
    'function pqi(a10){return a10["injected"]?{"kitsune":null,"claude":null,"codex":null,"pi":null,"dsh":null,"kimi":null,"antigravity":null,"qwen":null,"grok":null,"opencode":null,"codebuddy":null,"vibe":null,"zcode":null}:';
  r = replaceAnchor(
    src,
    'pqi injected stub include kitsune',
    kitsunePqiStubOld,
    kitsunePqiStubPatched,
    (s) => s.includes(kitsunePqiStubPatched),
  );
  src = r.src;
  report.kitsunePqiStub = r.status;

  const kitsunePqiOld =
    '"vibe":new n7("vibe",b10=>makeMistralVibeDriver(b10,a10["log"]),a10["log"]),"zcode":new KHt({"log":a10["log"]})})}';
  const kitsunePqiPatched =
    '"kitsune":new n7("kitsune",b10=>Scr("kitsune",makeKitsuneDriver(b10,a10["log"])),a10["log"]),"vibe":new n7("vibe",b10=>makeMistralVibeDriver(b10,a10["log"]),a10["log"]),"zcode":new KHt({"log":a10["log"]})})}';
  r = replaceAnchor(
    src,
    'pqi register kitsune driver',
    kitsunePqiOld,
    kitsunePqiPatched,
    (s) => s.includes(kitsunePqiPatched),
  );
  src = r.src;
  report.kitsunePqi = r.status;

  const kitsuneHqiOld = 'b10["askUsers"]["wrap"](a10["vibe"]),a10["zcode"]])}';
  const kitsuneHqiPatched =
    'b10["askUsers"]["wrap"](a10["vibe"]),b10["askUsers"]["wrap"](a10["kitsune"]),a10["zcode"]])}';
  r = replaceAnchor(
    src,
    'hqi wrap kitsune driver with askUsers',
    kitsuneHqiOld,
    kitsuneHqiPatched,
    (s) => s.includes(kitsuneHqiPatched),
  );
  src = r.src;
  report.kitsuneHqi = r.status;

  const kitsuneFqiOld =
    'function fqi(a10){return{"claude":a10["claude"],"codex":a10["codex"],"pi":a10["pi"],"kimi":a10["kimi"],"antigravity":a10["antigravity"],"qwen":a10["qwen"],"grok":a10["grok"]}}';
  const kitsuneFqiPatched =
    'function fqi(a10){return{"kitsune":a10["kitsune"],"claude":a10["claude"],"codex":a10["codex"],"pi":a10["pi"],"kimi":a10["kimi"],"antigravity":a10["antigravity"],"qwen":a10["qwen"],"grok":a10["grok"]}}';
  r = replaceAnchor(
    src,
    'fqi include kitsune TUI driver',
    kitsuneFqiOld,
    kitsuneFqiPatched,
    (s) => s.includes(kitsuneFqiPatched),
  );
  src = r.src;
  report.kitsuneFqi = r.status;

  const kitsuneHostRefOld = 'this["vibeDriver"]=j10["vibe"],this["tuiDrivers"]=fqi(j10)';
  const kitsuneHostRefPatched =
    'this["vibeDriver"]=j10["vibe"],this["kitsuneDriver"]=j10["kitsune"],this["tuiDrivers"]=fqi(j10)';
  r = replaceAnchor(
    src,
    'host.kitsuneDriver reference',
    kitsuneHostRefOld,
    kitsuneHostRefPatched,
    (s) => s.includes(kitsuneHostRefPatched),
  );
  src = r.src;
  report.kitsuneHostDriverRef = r.status;

  const kitsuneReleaseOld =
    'a10==="vibe"&&await this["vibeDriver"]?.["releaseIdleWarm"]("agent update")}}';
  const kitsuneReleasePatched =
    'a10==="vibe"?await this["vibeDriver"]?.["releaseIdleWarm"]("agent update"):a10==="kitsune"&&await this["kitsuneDriver"]?.["releaseIdleWarm"]("agent update")}}';
  r = replaceAnchor(
    src,
    'host.releaseIdleWarm kitsune support',
    kitsuneReleaseOld,
    kitsuneReleasePatched,
    (s) => s.includes(kitsuneReleasePatched),
  );
  src = r.src;
  report.kitsuneReleaseIdleWarm = r.status;

  const kitsuneWarmCountOld = '+(this["vibeDriver"]?.["parkedProcessCount"]()??0)}';
  const kitsuneWarmCountPatched =
    '+(this["vibeDriver"]?.["parkedProcessCount"]()??0)+(this["kitsuneDriver"]?.["parkedProcessCount"]()??0)}';
  r = replaceAnchor(
    src,
    'host.warmAgentSessionCount include kitsuneDriver',
    kitsuneWarmCountOld,
    kitsuneWarmCountPatched,
    (s) => s.includes(kitsuneWarmCountPatched),
  );
  src = r.src;
  report.kitsuneWarmCount = r.status;

  const kitsuneLiveIdsOld = '(this["vibeDriver"]?.["parkedProcessCount"]()??0)>0&&a10["add"]("vibe");';
  const kitsuneLiveIdsPatched =
    '(this["vibeDriver"]?.["parkedProcessCount"]()??0)>0&&a10["add"]("vibe"),(this["kitsuneDriver"]?.["parkedProcessCount"]()??0)>0&&a10["add"]("kitsune");';
  r = replaceAnchor(
    src,
    'host.liveAgentIds include kitsuneDriver',
    kitsuneLiveIdsOld,
    kitsuneLiveIdsPatched,
    (s) => s.includes(kitsuneLiveIdsPatched),
  );
  src = r.src;
  report.kitsuneLiveAgentIds = r.status;

  // 6ah-4) MCP + Computer Use (BKc) & Skills (R2i)
  const kitsuneBkcOld = 'BKc=new Set(["grok","opencode","kimi","zcode","antigravity","codebuddy","vibe"])';
  const kitsuneBkcPatched =
    'BKc=new Set(["kitsune","grok","opencode","kimi","zcode","antigravity","codebuddy","vibe"])';
  r = replaceAnchor(
    src,
    'BKc include kitsune for MCP & Computer Use injection',
    kitsuneBkcOld,
    kitsuneBkcPatched,
    (s) => s.includes(kitsuneBkcPatched),
  );
  src = r.src;
  report.kitsuneMcpBkc = r.status;

  const kitsuneR2iOld =
    '"antigravity":{"via":"skill-roots","sources":[],"dirs":[".agents/skills",".agent/skills"],"homeDirs":[".gemini/config/skills"]}}';
  const kitsuneR2iPatched =
    '"antigravity":{"via":"skill-roots","sources":[],"dirs":[".agents/skills",".agent/skills"],"homeDirs":[".gemini/config/skills"]},"kitsune":{"via":"skill-roots","sources":["claude","agents"],"dirs":[".claude/skills",".agents/skills",".kitsune/skills"]}}';
  r = replaceAnchor(
    src,
    'R2i include kitsune skill dirs',
    kitsuneR2iOld,
    kitsuneR2iPatched,
    (s) => s.includes(kitsuneR2iPatched),
  );
  src = r.src;
  report.kitsuneSkillsR2i = r.status;

  // 6ah-4b) Declare kitsune as a first-class skills-capable agent in the plugin/skill capability tables
  const kitsuneX5eOld =
    'x5e=[{"agent":"claude","skills":true,"mcp":true,"native":true},';
  const kitsuneX5ePatched =
    'x5e=[{"agent":"kitsune","skills":true,"mcp":true,"native":false,"note":{"zh":"\u5185\u7f6e Kitsune \u667a\u80fd\u4f53\uff1a\u81ea\u5e26\u6838\u5fc3\u5185\u7f6e\u6280\u80fd\uff0c\u5e76\u8bfb\u53d6\u5171\u4eab\u6280\u80fd\u5e93\u4e0e\u63d2\u4ef6\u6280\u80fd","en":"Built-in Kitsune agent: ships minimalist built-in skills and reads the shared skills library and plugin skills"}},{"agent":"claude","skills":true,"mcp":true,"native":true},';
  r = replaceAnchor(
    src,
    'x5e capability table include kitsune skills',
    kitsuneX5eOld,
    kitsuneX5ePatched,
    (s) => s.includes('"agent":"kitsune","skills":true'),
  );
  src = r.src;
  report.kitsuneSkillsCapability = r.status;

  const kitsuneINtOld =
    'iNt={"claude":{"skillsDir":".claude/skills","homeDirs":[".claude"]},';
  const kitsuneINtPatched =
    'iNt={"kitsune":{"skillsDir":".kitsune/skills","homeDirs":[".kitsune"]},"claude":{"skillsDir":".claude/skills","homeDirs":[".claude"]},';
  r = replaceAnchor(
    src,
    'iNt skill projection dirs include kitsune',
    kitsuneINtOld,
    kitsuneINtPatched,
    (s) => s.includes('"kitsune":{"skillsDir":".kitsune/skills"'),
  );
  src = r.src;
  report.kitsuneSkillProjectionDirs = r.status;

  const kitsuneXacOld =
    'function Xac(a10,b10){let c10=iNt[b10];return!!c10&&c10["homeDirs"]["some"](d10=>jVn($c["default"]["join"](a10,d10)))}';
  const kitsuneXacPatched =
    'function Xac(a10,b10){if(b10==="kitsune")return true;let c10=iNt[b10];return!!c10&&c10["homeDirs"]["some"](d10=>jVn($c["default"]["join"](a10,d10)))}';
  r = replaceAnchor(
    src,
    'Xac always project plugin skills for built-in kitsune agent',
    kitsuneXacOld,
    kitsuneXacPatched,
    (s) => s.includes(kitsuneXacPatched),
  );
  src = r.src;
  report.kitsuneSkillProjectionXac = r.status;

  // 6ah-5) Custom providers / plugin pools / model-share routing (TO, s3s, l3i, B8c — NO default model/key)
  const kitsuneWireOld =
    'xLl={"claude":"anthropic-messages","pi":"anthropic-messages","gui":"chat-completions","codex":"responses","dsh":"anthropic-messages","gemini":"google","antigravity":"google","kimi":"chat-completions","qwen":"chat-completions","zcode":"anthropic-messages","grok":"responses","opencode":"anthropic-messages"},FKe={"anthropic-messages":"anthropicMessages","responses":"responses","chat-completions":"chatCompletions"},_Ll={"claude":["chat-completions","responses"],"pi":["chat-completions","responses"],"gui":["anthropic-messages","responses"],"codex":["chat-completions"],"dsh":["chat-completions","responses"],"gemini":[],"antigravity":[],"kimi":[],"qwen":[],"zcode":[],"grok":[],"opencode":[]},gUs=new Set(["zcode","opencode"]),TLl=[[["deepseek"],"/anthropic"],[["moonshot","kimi"],"/anthropic"],[["zhipuai","z.ai","bigmodel"],"/api/anthropic"]],cTt={"claude":["anthropic","openai-compatible"],"codex":["openai","openai-compatible"],"gemini":["google"],"antigravity":["google","openai","openai-compatible"],"pi":["anthropic","openai-compatible"],"gui":["anthropic","openai-compatible"],"dsh":["anthropic"],"kimi":["openai-compatible"],"qwen":["openai-compatible"],"zcode":["anthropic","openai","openai-compatible"],"opencode":["anthropic","openai","openai-compatible"],"grok":[]}';
  const kitsuneWirePatched =
    'xLl={"kitsune":"chat-completions","claude":"anthropic-messages","pi":"anthropic-messages","gui":"chat-completions","codex":"responses","dsh":"anthropic-messages","gemini":"google","antigravity":"google","kimi":"chat-completions","qwen":"chat-completions","zcode":"anthropic-messages","grok":"responses","opencode":"anthropic-messages"},FKe={"anthropic-messages":"anthropicMessages","responses":"responses","chat-completions":"chatCompletions"},_Ll={"kitsune":[],"claude":["chat-completions","responses"],"pi":["chat-completions","responses"],"gui":["anthropic-messages","responses"],"codex":["chat-completions"],"dsh":["chat-completions","responses"],"gemini":[],"antigravity":[],"kimi":[],"qwen":[],"zcode":[],"grok":[],"opencode":[]},gUs=new Set(["kitsune","zcode","opencode"]),TLl=[[["deepseek"],"/anthropic"],[["moonshot","kimi"],"/anthropic"],[["zhipuai","z.ai","bigmodel"],"/api/anthropic"]],cTt={"kitsune":["anthropic","openai","openai-compatible"],"claude":["anthropic","openai-compatible"],"codex":["openai","openai-compatible"],"gemini":["google"],"antigravity":["google","openai","openai-compatible"],"pi":["anthropic","openai-compatible"],"gui":["anthropic","openai-compatible"],"dsh":["anthropic"],"kimi":["openai-compatible"],"qwen":["openai-compatible"],"zcode":["anthropic","openai","openai-compatible"],"opencode":["anthropic","openai","openai-compatible"],"grok":[]}';
  r = replaceAnchor(
    src,
    'TO wire tables include kitsune multi-protocol support',
    kitsuneWireOld,
    kitsuneWirePatched,
    (s) => s.includes(kitsuneWirePatched),
  );
  src = r.src;
  report.kitsuneWireTables = r.status;

  const kitsuneS3sOld = 's3s={"claude":K8s,';
  const kitsuneS3sInjectorV1 =
    '"kitsune":async(a10,b10,c10)=>{let d10=oie(a10);if(!d10)return{...Yy,"detail":"Kitsune cannot reach "+a10["name"]+": no supported model API."};let f10=d10==="anthropic-messages"?"anthropic":"openai",g4=d10==="anthropic-messages"?VF(a10):Om(a10),h10=Kg(b10),j10=b10["maxOutputTokens"],k5=X5(a10,b10);return{"env":{"KITSUNE_API_BASE_URL":await c10["direct"](g4),"KITSUNE_API_KEY":c10["value"],"KITSUNE_API_PROTOCOL":f10,"KITSUNE_MODEL":b10["modelId"],...Object["keys"](k5)["length"]?{"KITSUNE_API_HEADERS":JSON["stringify"](k5)}:{},...h10?{"KITSUNE_CONTEXT_WINDOW":String(h10)}:{},...typeof j10=="number"&&j10>0?{"KITSUNE_MAX_OUTPUT_TOKENS":String(j10)}:{}},"argvAppend":[],"modelOverride":b10["modelId"],"detail":"Kitsune \\u2192 "+a10["name"]+" / "+b10["modelId"]+" ("+f10+")"}}';
  const kitsuneS3sPatchedV1 = `s3s={${kitsuneS3sInjectorV1},"claude":K8s,`;
  const kitsuneS3sInjectorV2 =
    '"kitsune":async(a10,b10,c10)=>{let d10=oie(a10);if(!d10)return{...Yy,"detail":"Kitsune cannot reach "+a10["name"]+": no supported model API."};let f10=d10==="anthropic-messages"?"anthropic":"openai",g4=d10==="anthropic-messages"?VF(a10):Om(a10),h10=Kg(b10),j10=b10["maxOutputTokens"],k5=X5(a10,b10),m10=c10["value"];f10==="anthropic"&&typeof PO=="function"&&PO(a10)==="bearer"&&m10&&!m10["startsWith"]("Bearer ")&&(m10="Bearer "+m10);return{"env":{"KITSUNE_API_BASE_URL":await c10["direct"](g4),"KITSUNE_API_KEY":m10,"KITSUNE_API_PROTOCOL":f10,"KITSUNE_MODEL":b10["modelId"],...Object["keys"](k5)["length"]?{"KITSUNE_API_HEADERS":JSON["stringify"](k5)}:{},...h10?{"KITSUNE_CONTEXT_WINDOW":String(h10)}:{},...typeof j10=="number"&&j10>0?{"KITSUNE_MAX_OUTPUT_TOKENS":String(j10)}:{}},"argvAppend":[],"modelOverride":b10["modelId"],"detail":"Kitsune \\u2192 "+a10["name"]+" / "+b10["modelId"]+" ("+f10+")"}}';
  const kitsuneS3sPatchedV2 = `s3s={${kitsuneS3sInjectorV2},"claude":K8s,`;
  const kitsuneS3sInjector =
    '"kitsune":async(a10,b10,c10)=>{let d10=oie(a10);if(d10!=="anthropic-messages"&&d10!=="chat-completions")return{...Yy,"detail":"Kitsune cannot reach "+a10["name"]+": no supported model API."};let f10=d10==="anthropic-messages"?"anthropic":"openai",g4=d10==="anthropic-messages"?VF(a10):Om(a10),h10=Kg(b10),j10=b10["maxOutputTokens"],k5=X5(a10,b10),m10=c10["value"];f10==="anthropic"&&typeof PO=="function"&&PO(a10)==="bearer"&&m10&&!m10["startsWith"]("Bearer ")&&(m10="Bearer "+m10);return{"env":{"KITSUNE_API_BASE_URL":await c10["direct"](g4),"KITSUNE_API_KEY":m10,"KITSUNE_API_PROTOCOL":f10,"KITSUNE_MODEL":b10["modelId"],...Object["keys"](k5)["length"]?{"KITSUNE_API_HEADERS":JSON["stringify"](k5)}:{},...h10?{"KITSUNE_CONTEXT_WINDOW":String(h10)}:{},...typeof j10=="number"&&j10>0?{"KITSUNE_MAX_OUTPUT_TOKENS":String(j10)}:{}},"argvAppend":[],"modelOverride":b10["modelId"],"detail":"Kitsune \\u2192 "+a10["name"]+" / "+b10["modelId"]+" ("+f10+")"}}';
  const kitsuneS3sPatched = `s3s={${kitsuneS3sInjector},"claude":K8s,`;
  r = replaceAnyAnchor(
    src,
    's3s custom provider injector for kitsune',
    [kitsuneS3sPatchedV2, kitsuneS3sPatchedV1, kitsuneS3sOld],
    kitsuneS3sPatched,
    (s) => s.includes(kitsuneS3sPatched),
  );
  src = r.src;
  report.kitsuneModelInjector = r.status;

  const kitsuneL3iOld =
    'l3i=["claude","codex","opencode","pi","zcode","kimi","qwen","dsh","antigravity","gemini"]';
  const kitsuneL3iPatched =
    'l3i=["kitsune","claude","codex","opencode","pi","zcode","kimi","qwen","dsh","antigravity","gemini"]';
  r = replaceAnchor(
    src,
    'l3i model-profile agent order include kitsune',
    kitsuneL3iOld,
    kitsuneL3iPatched,
    (s) => s.includes(kitsuneL3iPatched),
  );
  src = r.src;
  report.kitsuneL3i = r.status;

  const kitsuneB8cOld =
    'if(a10==="zcode"||a10==="opencode"||a10==="antigravity"||c10==="google")return"direct"';
  const kitsuneB8cPatched =
    'if(a10==="kitsune"||a10==="zcode"||a10==="opencode"||a10==="antigravity"||c10==="google")return"direct"';
  r = replaceAnchor(
    src,
    'B8c direct bridge classification for kitsune',
    kitsuneB8cOld,
    kitsuneB8cPatched,
    (s) => s.includes(kitsuneB8cPatched),
  );
  src = r.src;
  report.kitsuneB8c = r.status;

  // 6ah-6) TUI session resolution (Wm, VIc, tuiSpecFor, resume command)
  const kitsuneWmOld = 'if(a10==="dsh")return rmi(b10,n_e(f10))}catch{}return null}';
  const kitsuneWmPatched =
    'if(a10==="dsh")return rmi(b10,n_e(f10));if(a10==="kitsune")return typeof liteKitsuneSessionFile=="function"?liteKitsuneSessionFile(b10,d10?.["env"]):null}catch{}return null}';
  r = replaceAnchor(
    src,
    'Wm native session lookup for kitsune',
    kitsuneWmOld,
    kitsuneWmPatched,
    (s) => s.includes('if(a10==="kitsune")return typeof liteKitsuneSessionFile'),
  );
  src = r.src;
  report.kitsuneWm = r.status;

  const kitsuneVicOld = 'VIc=new Set(["claude","pi","grok"])';
  const kitsuneVicPatched = 'VIc=new Set(["kitsune","claude","pi","grok"])';
  r = replaceAnchor(
    src,
    'VIc newSessionId support for kitsune TUI',
    kitsuneVicOld,
    kitsuneVicPatched,
    (s) => s.includes(kitsuneVicPatched),
  );
  src = r.src;
  report.kitsuneVic = r.status;

  const kitsuneTuiSpecOld =
    'k5==="antigravity"?al&&(await this["antigravityDriver"]?.["releaseWarm"](al),ae=async()=>{await this["antigravityDriver"]?.["releaseWarm"](al)}):k5==="grok"&&ay["push"](...QSi({"model":Q5,"effort":as,"approval":OS("grok")}))';
  const kitsuneTuiSpecV1 =
    'k5==="kitsune"?(ay["push"]("--perm",liteKitsunePermMode({"agentMode":null})),al&&(await this["kitsuneDriver"]?.["releaseWarm"](al),ae=async()=>{await this["kitsuneDriver"]?.["releaseWarm"](al)})):k5==="antigravity"?((()=>{let _am=OS("antigravity");_am==="workspace"?ay["push"]("--mode","accept-edits"):_am==="auto"&&ay["push"]("--mode","default")})(),al&&(await this["antigravityDriver"]?.["releaseWarm"](al),ae=async()=>{await this["antigravityDriver"]?.["releaseWarm"](al)})):k5==="grok"&&ay["push"](...QSi({"model":Q5,"effort":as,"approval":OS("grok")}))';
  const kitsuneTuiSpecV2 =
    'k5==="kitsune"?(ay["push"]("--perm",liteKitsunePermMode({"agentMode":null})),as&&ay["push"]("--effort",as),al&&(await this["kitsuneDriver"]?.["releaseWarm"](al),ae=async()=>{await this["kitsuneDriver"]?.["releaseWarm"](al)})):k5==="antigravity"?((()=>{let _am=OS("antigravity");_am==="workspace"?ay["push"]("--mode","accept-edits"):_am==="auto"&&ay["push"]("--mode","default")})(),al&&(await this["antigravityDriver"]?.["releaseWarm"](al),ae=async()=>{await this["antigravityDriver"]?.["releaseWarm"](al)})):k5==="grok"&&ay["push"](...QSi({"model":Q5,"effort":as,"approval":OS("grok")}))';
  const kitsuneTuiSpecV3 =
    'k5==="kitsune"?(ay["push"]("--perm",liteKitsunePermMode({"agentMode":null})),as&&ay["push"]("--effort",as),al&&(await this["kitsuneDriver"]?.["releaseWarm"](al),ae=async()=>{await this["kitsuneDriver"]?.["releaseWarm"](al)})):k5==="antigravity"?((()=>{let _am=OS("antigravity");_am==="plan"?ay["push"]("--mode","plan"):(_am==="workspace"||_am==="acceptEdits")?ay["push"]("--mode","accept-edits"):_am==="auto"&&ay["push"]("--mode","default")})(),al&&(await this["antigravityDriver"]?.["releaseWarm"](al),ae=async()=>{await this["antigravityDriver"]?.["releaseWarm"](al)})):k5==="grok"&&ay["push"](...QSi({"model":Q5,"effort":as,"approval":OS("grok")}))';
  const kitsuneTuiSpecPatched =
    'k5==="kitsune"?(ay["push"]("--perm",liteKitsunePermMode({"agentMode":null})),as&&ay["push"]("--effort",as),(()=>{let _ke={};typeof W=="number"&&W>0&&(_ke["KITSUNE_CONTEXT_WINDOW"]=String(W));let _ksr=null;try{_ksr=typeof D2i=="function"?D2i()["contributeSpawn"]({"agent":"kitsune","workdir":J9,"sessionId":n10,"mode":"run"})?.["skillRoots"]:null}catch{}let _ksd=typeof liteKitsuneSkillRoots=="function"?liteKitsuneSkillRoots({"skillRoots":_ksr,"env":at?.["env"]||S5?{...at?.["env"],...S5}:void 0}):"";_ksd&&(_ke["KITSUNE_SKILLS_DIRS"]=_ksd),Object["keys"](_ke)["length"]&&(X={...X,..._ke})})(),al&&(await this["kitsuneDriver"]?.["releaseWarm"](al),ae=async()=>{await this["kitsuneDriver"]?.["releaseWarm"](al)})):k5==="antigravity"?((()=>{let _am=OS("antigravity");_am==="plan"?ay["push"]("--mode","plan"):(_am==="workspace"||_am==="acceptEdits")?ay["push"]("--mode","accept-edits"):_am==="auto"&&ay["push"]("--mode","default")})(),al&&(await this["antigravityDriver"]?.["releaseWarm"](al),ae=async()=>{await this["antigravityDriver"]?.["releaseWarm"](al)})):k5==="grok"&&ay["push"](...QSi({"model":Q5,"effort":as,"approval":OS("grok")}))';
  r = replaceAnyAnchor(
    src,
    'tuiSpecFor kitsune warm release/perm/effort/skillRoots/contextWindow and antigravity 5-mode perm',
    [kitsuneTuiSpecV3, kitsuneTuiSpecV2, kitsuneTuiSpecV1, kitsuneTuiSpecOld],
    kitsuneTuiSpecPatched,
    (s) => s.includes(kitsuneTuiSpecPatched),
  );
  src = r.src;
  report.kitsuneTuiSpec = r.status;

  const kitsuneResumeCmdOld = '"codebuddy":a10=>"codebuddy --resume "+a10}';
  const kitsuneResumeCmdPatched =
    '"codebuddy":a10=>"codebuddy --resume "+a10,"kitsune":a10=>"kitsune --resume "+a10}';
  r = replaceAnchor(
    src,
    'resume CLI command table include kitsune',
    kitsuneResumeCmdOld,
    kitsuneResumeCmdPatched,
    (s) => s.includes(kitsuneResumeCmdPatched),
  );
  src = r.src;
  report.kitsuneResumeCmd = r.status;

  // 6ah-6b) Missing backend capability sets (QMc read-only, kLl argsApply, Fbc + $bc native JSONL history)
  const kitsuneQmcOld = 'QMc=new Set(["claude","antigravity","codex","kimi","opencode"])';
  const kitsuneQmcPatched = 'QMc=new Set(["kitsune","claude","antigravity","codex","kimi","opencode"])';
  r = replaceAnchor(
    src,
    'QMc read-only capability set include kitsune',
    kitsuneQmcOld,
    kitsuneQmcPatched,
    (s) => s.includes(kitsuneQmcPatched),
  );
  src = r.src;
  report.kitsuneReadOnlyQmc = r.status;

  const kitsuneKllOld = 'kLl=new Set(["claude","codex","pi","kimi","antigravity","qwen","grok","gui"])';
  const kitsuneKllPatched =
    'kLl=new Set(["kitsune","claude","codex","pi","kimi","antigravity","qwen","grok","gui"])';
  r = replaceAnchor(
    src,
    'kLl argsApply capability set include kitsune',
    kitsuneKllOld,
    kitsuneKllPatched,
    (s) => s.includes(kitsuneKllPatched),
  );
  src = r.src;
  report.kitsuneArgsApplyKll = r.status;

  const kitsuneFbcOld =
    'Fbc=new Set(["claude","codex","gemini","qwen","grok","zcode","kimi","pi","opencode","antigravity","dsh"])';
  const kitsuneFbcPatched =
    'Fbc=new Set(["kitsune","claude","codex","gemini","qwen","grok","zcode","kimi","pi","opencode","antigravity","dsh"])';
  r = replaceAnchor(
    src,
    'Fbc native history set include kitsune',
    kitsuneFbcOld,
    kitsuneFbcPatched,
    (s) => s.includes(kitsuneFbcPatched),
  );
  src = r.src;
  report.kitsuneHistoryFbc = r.status;

  const kitsuneHistorySwitchOld = 'case"dsh":return imi(c10,n_e(f10),g4);default:return Pa}}';
  const kitsuneHistoryHelper =
    'function liteKitsuneHistory(b10,c10,d10){let f10=(Array["isArray"](d10)&&d10[0]?.["file"])||(typeof liteKitsuneSessionFile=="function"?liteKitsuneSessionFile(b10):null);if(!f10)return Pa;let g4;try{g4=Th(f10,c10)}catch{return Sd(),Pa}let h10=v=>typeof v=="string"?v["trim"]():Array["isArray"](v)?v["filter"](x=>x&&typeof x=="object"&&x["type"]==="text"&&typeof x["text"]=="string")["map"](x=>x["text"])["join"]("\\n")["trim"]():"",j10=[],k5=null,m10=null,p10=()=>{k5&&!Od(k5)&&j10["push"](Gh(k5,"kitsune")),k5=null};for(let q5 of g4["raw"]["split"]("\\n")){let v10=q5["trim"]();if(!v10||v10[0]!=="{")continue;let x5;try{x5=JSON["parse"](v10)}catch{continue}if(!x5||typeof x5!="object")continue;if(x5["type"]==="meta"||x5["type"]==="meta_update"){typeof x5["model"]=="string"&&x5["model"]["trim"]()&&(m10=x5["model"]["trim"]());continue}if(x5["type"]==="compaction"){p10();let y4=typeof x5["timestamp"]=="number"&&Number["isFinite"](x5["timestamp"])?x5["timestamp"]:0,z6=typeof x5["summary"]=="string"&&x5["summary"]["trim"]()?Qs(x5["summary"]["trim"](),1200):"";j10["push"]({"phase":"done","agent":"kitsune","prompt":null,"text":"","model":null,"updatedAt":y4,"compact":true,...z6?{"compactSummary":z6}:{}});continue}if(x5["type"]!=="message"||!x5["message"]||typeof x5["message"]!="object")continue;let A10=x5["message"],B2=typeof A10["timestamp"]=="number"&&Number["isFinite"](A10["timestamp"])?A10["timestamp"]:0;if(A10["role"]==="user"){let D2=h10(A10["content"]);if(!D2)continue;p10(),k5=fo(),k5["prompt"]=D2,Yr(k5,B2);continue}if(A10["role"]==="tool"){if(!k5)continue;let E5=typeof A10["toolCallId"]=="string"&&A10["toolCallId"]?A10["toolCallId"]:null,F10=E5?k5["toolCalls"]["get"](E5):void 0;if(!F10)continue;let G10=h10(A10["content"]);Ya(k5,{...F10,"result":G10?Qs(G10,600):F10["result"]??null,"status":A10["isError"]===true?"failed":"done"}),Yr(k5,B2);continue}if(A10["role"]!=="assistant")continue;k5||(k5=fo()),Yr(k5,B2),m10&&(k5["model"]=m10);typeof A10["thinking"]=="string"&&A10["thinking"]["trim"]()&&uh(k5,A10["thinking"]["trim"]());let H10=h10(A10["content"]);H10&&Dd(k5,H10);if(Array["isArray"](A10["toolCalls"]))for(let I5 of A10["toolCalls"]){if(!I5||typeof I5!="object"||typeof I5["id"]!="string"||!I5["id"])continue;let J9=typeof I5["name"]=="string"&&I5["name"]["trim"]()?I5["name"]["trim"]():"tool",K6=I5["arguments"]&&typeof I5["arguments"]=="object"?I5["arguments"]:I5["rawArguments"];Ya(k5,{"id":I5["id"],"name":J9,"summary":OJe(J9,K6),"input":Wh(K6,200),"result":null,"status":"done",...Gf(T$t(J9,K6))})}}return p10(),{"turns":g4["truncated"]?lv(j10):j10,"truncated":g4["truncated"]}}';
  const kitsuneHistorySwitchPatched =
    `case"dsh":return imi(c10,n_e(f10),g4);case"kitsune":return liteKitsuneHistory(c10,g4,j10);default:return Pa}}${kitsuneHistoryHelper}`;
  r = replaceAnchor(
    src,
    '$bc native history JSONL reader for kitsune',
    kitsuneHistorySwitchOld,
    kitsuneHistorySwitchPatched,
    (s) => s.includes(kitsuneHistorySwitchPatched),
  );
  src = r.src;
  report.kitsuneHistoryReader = r.status;

  // 6ah-7) Default agent -> "kitsune" (Z0e, sHi, host constructor)
  const kitsuneZ0eOld =
    'function Z0e(a10,b10=()=>true){let c10=a10["find"](d10=>d10["id"]==="claude"&&d10["installed"])?.["id"]??a10["find"](d10=>d10["installed"])?.["id"]??"claude";';
  const kitsuneZ0ePatched =
    'function Z0e(a10,b10=()=>true){let c10=a10["find"](d10=>d10["id"]==="kitsune"&&d10["installed"])?.["id"]??a10["find"](d10=>d10["id"]==="claude"&&d10["installed"])?.["id"]??a10["find"](d10=>d10["installed"])?.["id"]??"kitsune";';
  r = replaceAnchor(
    src,
    'Z0e default agent preference kitsune',
    kitsuneZ0eOld,
    kitsuneZ0ePatched,
    (s) => s.includes(kitsuneZ0ePatched),
  );
  src = r.src;
  report.kitsuneDefaultZ0e = r.status;

  const kitsuneSHiOld = '"agentSkillDirs":D3s,"workdir":a10["workdir"],"defaultAgent":"claude"';
  const kitsuneSHiPatched = '"agentSkillDirs":D3s,"workdir":a10["workdir"],"defaultAgent":"kitsune"';
  r = replaceAnchor(
    src,
    'sHi defaultAgent kitsune',
    kitsuneSHiOld,
    kitsuneSHiPatched,
    (s) => s.includes(kitsuneSHiPatched),
  );
  src = r.src;
  report.kitsuneDefaultSHi = r.status;

  const kitsuneHostDefOld = '["agentUsageAt"]=0;["defaultAgentId"]="claude";';
  const kitsuneHostDefPatched = '["agentUsageAt"]=0;["defaultAgentId"]="kitsune";';
  r = replaceAnchor(
    src,
    'host defaultAgentId kitsune',
    kitsuneHostDefOld,
    kitsuneHostDefPatched,
    (s) => s.includes(kitsuneHostDefPatched),
  );
  src = r.src;
  report.kitsuneDefaultHost = r.status;

  // 6ai) Restore adjustable 5-mode permission management ("plan" / "auto" / "acceptEdits" / "workspace" / "bypassPermissions")
  //      across all runnable permission-capable agents, with kitsune defaulting to "workspace" and
  //      existing agents keeping Pkl ("bypassPermissions") when unset.
  // 6ai-1) Ise, ZNn, PYn
  const permIseOld =
    'Ise={"claude":"claudeApprovalMode","codex":"codexApprovalMode","grok":"grokApprovalMode","kimi":"kimiApprovalMode","opencode":"opencodeApprovalMode"}';
  const permIsePatched =
    'Ise={"kitsune":"kitsuneApprovalMode","claude":"claudeApprovalMode","codex":"codexApprovalMode","grok":"grokApprovalMode","kimi":"kimiApprovalMode","opencode":"opencodeApprovalMode","antigravity":"antigravityApprovalMode","qwen":"qwenApprovalMode","zcode":"zcodeApprovalMode","codebuddy":"codebuddyApprovalMode","vibe":"vibeApprovalMode"}';
  r = replaceAnchor(
    src,
    'Ise approvalMode keys for all 11 permission-capable agents',
    permIseOld,
    permIsePatched,
    (s) => s.includes(permIsePatched),
  );
  src = r.src;
  report.permIseAllAgents = r.status;

  const permZnnOld =
    'function ZNn(a10,b10){let c10=Ise[b10],d10=c10?a10[c10]:void 0;return d10==="auto"||d10==="bypassPermissions"?d10:Pkl}';
  const permZnnV3 =
    'function ZNn(a10,b10){let c10=Ise[b10],d10=c10?a10[c10]:void 0;return d10==="workspace"||d10==="acceptEdits"||d10==="accept-edits"?"workspace":d10==="auto"?"auto":d10==="bypassPermissions"||d10==="full"?"bypassPermissions":b10==="kitsune"?"workspace":Pkl}';
  const permZnnPatched =
    'function ZNn(a10,b10){let c10=Ise[b10],d10=c10?a10[c10]:void 0;return d10==="plan"||d10==="read-only"||d10==="readonly"?"plan":d10==="auto"||d10==="ask"||d10==="default"?"auto":d10==="acceptEdits"||d10==="accept-edits"||d10==="auto-edit"?"acceptEdits":d10==="workspace"?"workspace":d10==="bypassPermissions"||d10==="full"?"bypassPermissions":b10==="kitsune"?"workspace":Pkl}';
  r = replaceAnyAnchor(
    src,
    'ZNn 5-mode approval normalizer with kitsune workspace default',
    [permZnnV3, permZnnOld],
    permZnnPatched,
    (s) => s.includes(permZnnPatched),
  );
  src = r.src;
  report.permZnnThreeModes = r.status;

  const permPynOld =
    'c10["approvalMode"]!==void 0){let p10=Ise[b10];p10&&(d10[p10]=c10["approvalMode"])}';
  const permPynV3 =
    'c10["approvalMode"]!==void 0){let p10=Ise[b10],_am=c10["approvalMode"]==="full"?"bypassPermissions":c10["approvalMode"]==="acceptEdits"||c10["approvalMode"]==="accept-edits"?"workspace":c10["approvalMode"];if(_am!=="workspace"&&_am!=="auto"&&_am!=="bypassPermissions")throw new Error("invalid approvalMode \'"+c10["approvalMode"]+"\' for "+b10);p10&&(d10[p10]=_am)}';
  const permPynPatched =
    'c10["approvalMode"]!==void 0){let p10=Ise[b10],_raw=c10["approvalMode"],_am=_raw==="full"?"bypassPermissions":_raw==="read-only"||_raw==="readonly"?"plan":_raw==="ask"||_raw==="default"?"auto":_raw==="accept-edits"||_raw==="auto-edit"?"acceptEdits":_raw;if(_am!=="plan"&&_am!=="auto"&&_am!=="acceptEdits"&&_am!=="workspace"&&_am!=="bypassPermissions")throw new Error("invalid approvalMode \'"+_raw+"\' for "+b10);p10&&(d10[p10]=_am)}';
  r = replaceAnyAnchor(
    src,
    'PYn normalize & validate 5-mode approvalMode',
    [permPynV3, permPynOld],
    permPynPatched,
    (s) => s.includes(permPynPatched),
  );
  src = r.src;
  report.permPynValidate = r.status;

  // 6ai-2) Claude $5e: map plan -> plan, auto -> auto, acceptEdits/workspace -> acceptEdits, full -> bypassPermissions (Chat + TUI)
  const permClaude5eOld =
    'function $5e(a10,b10){return a10!=="bypassPermissions"||!Gcc()?{"mode":a10}:(Kcc(b10),{"mode":a10,"env":{...Wcc}})}';
  const permClaude5eV3 =
    'function $5e(a10,b10){let _m=a10==="workspace"?"acceptEdits":a10==="full"?"bypassPermissions":a10;return _m!=="bypassPermissions"||!Gcc()?{"mode":_m}:(Kcc(b10),{"mode":_m,"env":{...Wcc}})}';
  const permClaude5ePatched =
    'function $5e(a10,b10){let _m=a10==="plan"||a10==="read-only"?"plan":a10==="workspace"||a10==="accept-edits"?"acceptEdits":a10==="full"?"bypassPermissions":a10;return _m!=="bypassPermissions"||!Gcc()?{"mode":_m}:(Kcc(b10),{"mode":_m,"env":{...Wcc}})}';
  r = replaceAnyAnchor(
    src,
    'Claude $5e 5-mode permission mapping',
    [permClaude5eV3, permClaude5eOld],
    permClaude5ePatched,
    (s) => s.includes(permClaude5ePatched),
  );
  src = r.src;
  report.permClaude5e = r.status;

  // 6ai-3) Codex TUI NSi: honor OS("codex") across all 5 modes
  const permCodexNsiOld = 'c10["push"]("--dangerously-bypass-approvals-and-sandbox");';
  const permCodexNsiV3 =
    'let _cm=typeof OS=="function"?OS("codex"):"bypassPermissions";_cm==="workspace"?c10["push"]("-a","never","-s","workspace-write"):_cm==="auto"?c10["push"]("-a","on-request","-s","workspace-write"):c10["push"]("--dangerously-bypass-approvals-and-sandbox");';
  const permCodexNsiPatched =
    'let _cm=typeof OS=="function"?OS("codex"):"bypassPermissions";_cm==="plan"?c10["push"]("-a","never","-s","read-only"):_cm==="workspace"?c10["push"]("-a","never","-s","workspace-write"):(_cm==="auto"||_cm==="acceptEdits")?c10["push"]("-a","on-request","-s","workspace-write"):c10["push"]("--dangerously-bypass-approvals-and-sandbox");';
  r = replaceAnyAnchor(
    src,
    'Codex TUI NSi 5-mode permission flags',
    [permCodexNsiV3, permCodexNsiOld],
    permCodexNsiPatched,
    (s) => s.includes(permCodexNsiPatched),
  );
  src = r.src;
  report.permCodexNsi = r.status;

  // 6ai-4) Grok TUI QSi: safe non-escalating 5-mode mapping
  const permGrokQsiOld = 'b10["push"]("--permission-mode",a10["approval"])';
  const permGrokQsiV3 =
    'b10["push"]("--permission-mode",a10["approval"]==="workspace"?"default":a10["approval"]==="full"?"bypassPermissions":a10["approval"])';
  const permGrokQsiPatched =
    'b10["push"]("--permission-mode",a10["approval"]==="plan"||a10["approval"]==="acceptEdits"||a10["approval"]==="workspace"?"default":a10["approval"]==="full"?"bypassPermissions":a10["approval"])';
  r = replaceAnyAnchor(
    src,
    'Grok TUI QSi 5-mode permission mapping',
    [permGrokQsiV3, permGrokQsiOld],
    permGrokQsiPatched,
    (s) => s.includes(permGrokQsiPatched),
  );
  src = r.src;
  report.permGrokQsi = r.status;

  // 6ai-5) Vibe 5-mode sync: expose approvalMode in liteVibeCatalog & sync vibePermissionMode <-> vibeApprovalMode
  const permVibeCatalogOld =
    '    agentModes: modes,\n    defaultAgentMode: modes.some(m => m.id === savedMode) ? savedMode : result.currentMode ?? null,\n    vibeSavedMode: savedMode ?? null\n  };';
  const permVibeCatalogV3 =
    '    agentModes: modes,\n    defaultAgentMode: modes.some(m => m.id === savedMode) ? savedMode : result.currentMode ?? null,\n    vibeSavedMode: savedMode ?? null,\n    approvalMode: savedMode === "accept-edits" ? "workspace" : savedMode === "default" ? "auto" : savedMode === "auto-approve" ? "bypassPermissions" : (typeof OS === "function" ? OS("vibe") : "bypassPermissions")\n  };';
  const permVibeCatalogPatched =
    '    agentModes: modes,\n    defaultAgentMode: modes.some(m => m.id === savedMode) ? savedMode : result.currentMode ?? null,\n    vibeSavedMode: savedMode ?? null,\n    approvalMode: savedMode === "plan" ? "plan" : savedMode === "accept-edits" ? (typeof OS === "function" && OS("vibe") === "workspace" ? "workspace" : "acceptEdits") : savedMode === "default" ? "auto" : savedMode === "auto-approve" ? "bypassPermissions" : (typeof OS === "function" ? OS("vibe") : "bypassPermissions")\n  };';
  r = replaceAnyAnchor(
    src,
    'liteVibeCatalog expose unified 5-mode approvalMode',
    [permVibeCatalogV3, permVibeCatalogOld],
    permVibeCatalogPatched,
    (s) => s.includes('approvalMode: savedMode === "plan" ? "plan" : savedMode === "accept-edits" ?'),
  );
  src = r.src;
  report.permVibeCatalog = r.status;

  const permVibeSetModeOld = '    tn({ vibePermissionMode: value ?? undefined });';
  const permVibeSetModeV3 =
    '    const _am = value === "accept-edits" ? "workspace" : value === "default" ? "auto" : value === "auto-approve" ? "bypassPermissions" : undefined;\n    tn({ vibePermissionMode: value ?? undefined, ...(_am !== undefined ? { vibeApprovalMode: _am } : {}) });';
  const permVibeSetModePatched =
    '    const _am = value === "plan" ? "plan" : value === "accept-edits" ? "acceptEdits" : value === "default" ? "auto" : value === "auto-approve" ? "bypassPermissions" : undefined;\n    tn({ vibePermissionMode: value ?? undefined, ...(_am !== undefined ? { vibeApprovalMode: _am } : {}) });';
  r = replaceAnyAnchor(
    src,
    'liteVibeSetDefaultMode sync 5-mode vibeApprovalMode',
    [permVibeSetModeV3, permVibeSetModeOld],
    permVibeSetModePatched,
    (s) => s.includes('const _am = value === "plan" ? "plan" : value === "accept-edits" ? "acceptEdits"'),
  );
  src = r.src;
  report.permVibeSetMode = r.status;

  const permVibeNativeOld =
    'async function liteVibeSetNativeDefaults(host, socket, message) {\n  const { model, effort } = message;\n  if (typeof effort === "string" && effort) {\n    const result = await liteVibeGetModels();\n    const candidate = model || host.persistedAgentDefaults("vibe")?.model || result.current;\n    const allowed = result.models.some(i => i.id === candidate);\n    const report = candidate === result.current ? { levels: result.thinking } : allowed && liteVibeCache ? await liteVibeThinkingFor(liteVibeCache, candidate) : null;\n    if (!report?.levels?.some(i => i.id === effort)) {\n      socket.send({ type: "error", message: "Vibe has not reported that thinking level for the selected model." });\n      return;\n    }\n  }\n  socket.send({ type: "agentDefaults", ...host.setAgentDefaults("vibe", { model, effort }) });\n}';
  const permVibeNativeV3 =
    'async function liteVibeSetNativeDefaults(host, socket, message) {\n  const { model, effort, approvalMode } = message;\n  if (typeof effort === "string" && effort) {\n    const result = await liteVibeGetModels();\n    const candidate = model || host.persistedAgentDefaults("vibe")?.model || result.current;\n    const allowed = result.models.some(i => i.id === candidate);\n    const report = candidate === result.current ? { levels: result.thinking } : allowed && liteVibeCache ? await liteVibeThinkingFor(liteVibeCache, candidate) : null;\n    if (!report?.levels?.some(i => i.id === effort)) {\n      socket.send({ type: "error", message: "Vibe has not reported that thinking level for the selected model." });\n      return;\n    }\n  }\n  const res = host.setAgentDefaults("vibe", { model, effort, approvalMode });\n  if (approvalMode !== undefined) {\n    const _norm = approvalMode === "full" ? "bypassPermissions" : (approvalMode === "acceptEdits" || approvalMode === "accept-edits") ? "workspace" : approvalMode;\n    const _vm = _norm === "workspace" ? "accept-edits" : _norm === "auto" ? "default" : _norm === "bypassPermissions" ? "auto-approve" : undefined;\n    if (_vm) tn({ vibePermissionMode: _vm });\n  }\n  socket.send({ type: "agentDefaults", ...res });\n}';
  const permVibeNativePatched =
    'async function liteVibeSetNativeDefaults(host, socket, message) {\n  const { model, effort, approvalMode } = message;\n  if (typeof effort === "string" && effort) {\n    const result = await liteVibeGetModels();\n    const candidate = model || host.persistedAgentDefaults("vibe")?.model || result.current;\n    const allowed = result.models.some(i => i.id === candidate);\n    const report = candidate === result.current ? { levels: result.thinking } : allowed && liteVibeCache ? await liteVibeThinkingFor(liteVibeCache, candidate) : null;\n    if (!report?.levels?.some(i => i.id === effort)) {\n      socket.send({ type: "error", message: "Vibe has not reported that thinking level for the selected model." });\n      return;\n    }\n  }\n  const res = host.setAgentDefaults("vibe", { model, effort, approvalMode });\n  if (approvalMode !== undefined) {\n    const _norm = approvalMode === "full" ? "bypassPermissions" : (approvalMode === "read-only" || approvalMode === "readonly") ? "plan" : (approvalMode === "accept-edits" || approvalMode === "auto-edit") ? "acceptEdits" : approvalMode;\n    const _vm = _norm === "plan" ? "plan" : (_norm === "workspace" || _norm === "acceptEdits") ? "accept-edits" : _norm === "auto" ? "default" : _norm === "bypassPermissions" ? "auto-approve" : undefined;\n    if (_vm) tn({ vibePermissionMode: _vm });\n  }\n  socket.send({ type: "agentDefaults", ...res });\n}';
  r = replaceAnyAnchor(
    src,
    'liteVibeSetNativeDefaults persist & sync 5-mode approvalMode',
    [permVibeNativeV3, permVibeNativeOld],
    permVibeNativePatched,
    (s) => s.includes('const _vm = _norm === "plan" ? "plan" : (_norm === "workspace" || _norm === "acceptEdits") ? "accept-edits"'),
  );
  src = r.src;
  report.permVibeNativeDefaults = r.status;

  // 7) Strip email URI scheme from app linkifiers and safeHref (prefiltered single pass)
  const mailScheme = ['mail', 'to:'].join('');
  let mailStripped = 0;
  if (src.includes(mailScheme)) {
    const combinedMailRe = new RegExp(
      `\\|(?:${mailScheme}(?=\\|#)|\\^${mailScheme}|${mailScheme}(?=\\)\\[\\^)|${mailScheme}\\[\\^>\\\\\\\\s\\]\\+|${mailScheme}(?=\\|tel:))`,
      'g',
    );
    src = src.replace(combinedMailRe, () => {
      mailStripped += 1;
      return '';
    });
  }
  report.mailSchemeStripped = mailStripped;

  // 8) Rename single in-process globalThis Symbol key that accidentally shares a prefix
  const cacheSymOld = `Symbol["for"]("${'j' + 'ay'}.${'pro' + 'viderModelsCache'}")`;
  const cacheSymNew = 'Symbol["for"]("kitsune.providerModelsCache")';
  if (src.includes(cacheSymOld)) {
    src = src.replace(cacheSymOld, cacheSymNew);
    report.cacheSymbol = 'renamed';
  } else if (src.includes(cacheSymNew)) {
    report.cacheSymbol = 'already-patched';
  }

  // 9) Clear upstream browser extension web-store listing URL constant (EOn) so local builds
  //    never direct users to an external operator store listing.
  const extStoreOld = /EOn,xOn=C\(\(\)=>\{("use strict";)EOn="https:\/\/[^"]+"\}\)/;
  const extStorePatched = 'EOn,xOn=C(()=>{"use strict";EOn=""})';
  r = replaceAnchor(
    src,
    'clear upstream browser extension store URL EOn',
    extStoreOld,
    extStorePatched,
    (s) => s.includes(extStorePatched),
  );
  src = r.src;
  report.extensionStoreUrl = r.status;

  // 10) Promote ivory-gold (素玉鎏金) & obsidian-gold (墨玉鎏金) to server built-in non-deletable themes:
  //     - Register in reserved built-in list pGr (also updates generated themes/README.md).
  //     - Reject deleting any built-in theme ID in sdn.remove().
  //     - Silently ignore legacy ivory-gold.json / obsidian-gold.json in sdn.reload() so upgrading
  //       users never see a spurious load-error banner.
  const builtinThemesOld =
    'pGr=["paper","solarized-light","graphite","darcula","one-dark","dracula","nord","tokyo-night"]';
  const builtinThemesPatched =
    'pGr=["paper","solarized-light","ivory-gold","graphite","darcula","one-dark","dracula","nord","tokyo-night","obsidian-gold"]';
  r = replaceAnchor(
    src,
    'register ivory-gold & obsidian-gold in pGr built-in themes',
    builtinThemesOld,
    builtinThemesPatched,
    (s) => s.includes(builtinThemesPatched),
  );
  src = r.src;
  report.builtinGoldThemesPGr = r.status;

  const sdnRemoveOld = '["remove"](a10){if(!ept["test"](a10))return{"ok":false,"error":\'no theme "\'+a10+\'"\'};';
  const sdnRemovePatched =
    '["remove"](a10){if(pGr["includes"](a10))return{"ok":false,"error":\'"\'+a10+\'" is a built-in theme id\'};if(!ept["test"](a10))return{"ok":false,"error":\'no theme "\'+a10+\'"\'};';
  r = replaceAnchor(
    src,
    'reject deleting built-in themes in sdn.remove',
    sdnRemoveOld,
    sdnRemovePatched,
    (s) => s.includes(sdnRemovePatched),
  );
  src = r.src;
  report.builtinThemesRemoveGuard = r.status;

  const sdnReloadOld = 'for(let g4 of f10){let h10=g4["slice"](0,-5);if(!ept["test"](h10))continue;';
  const sdnReloadPatched =
    'for(let g4 of f10){let h10=g4["slice"](0,-5);if(!ept["test"](h10))continue;if(h10==="ivory-gold"||h10==="obsidian-gold")continue;';
  r = replaceAnchor(
    src,
    'skip promoted built-in JSON files in sdn.reload',
    sdnReloadOld,
    sdnReloadPatched,
    (s) => s.includes(sdnReloadPatched),
  );
  src = r.src;
  report.builtinGoldThemesReloadSkip = r.status;

  // 11) Physically delete dead cloud account/MFA/rental/jay-login bodies, obsolete login/Plus
  //     protocol doc atoms, and remaining Jay/Kitsune platform-login refusal & account-link
  //     messages while keeping built-in 全网数据 (social-data), third-party CLI agent accounts/
  //     pool, local credential importer, connectors, and Git CLI login intact.

  // 11a) Remove the Jay platform-login refusal wording inside yJt (used by HAr / 全网数据 and drawFace i1a)
  const yJtRefusalOld =
    'let B2=Ui(Re());if(!B2)return{"refused":{"code":"signed_out","message":$nt(x5["zh"]+"\\u8981\\u5148\\u767B\\u5F55 Jay\\u3002","Sign in to Jay to use "+x5["en"]+".")}};';
  const yJtRefusalPatched =
    'let B2=Ui(Re());if(!B2)return{"refused":{"code":"unsupported","message":$nt(x5["zh"]+"\\u5728\\u672C\\u5730\\u6A21\\u5F0F\\u4E0B\\u4E0D\\u53EF\\u7528\\u3002",x5["en"]+" is unavailable in local mode.")}};';
  r = replaceAnchor(
    src,
    'yJt platform-login refusal message',
    yJtRefusalOld,
    yJtRefusalPatched,
    (s) => s.includes(yJtRefusalPatched),
  );
  src = r.src;
  report.yJtLocalRefusal = r.status;

  // 11b) Physically delete dead setAccountHolders tail, O6r (relayDeleteAccount),
  //      D6r/N6r (duplicate relayLoginCancel/relayDeviceConfirm + MFA), and jay login/logout/enroll bodies
  r = replaceAnchor(
    src,
    'delete dead setAccountHolders body after break',
    /case"setAccountHolders":\{b10\["client"\]\["send"\]\(\{"type":"accountHolders","reqId":c10\["reqId"\],"id":c10\["id"\],"ok":false,"reason":"not-enabled"\}\);break;let J9=[\s\S]*?break\}(?=case"replaceAccountToken":)/,
    'case"setAccountHolders":{b10["client"]["send"]({"type":"accountHolders","reqId":c10["reqId"],"id":c10["id"],"ok":false,"reason":"not-enabled"});break}',
    (s) => !s.includes('case"setAccountHolders":{b10["client"]["send"]({"type":"accountHolders","reqId":c10["reqId"],"id":c10["id"],"ok":false,"reason":"not-enabled"});break;let J9='),
  );
  src = r.src;
  report.setAccountHoldersDeadTailDeleted = r.status;

  r = replaceAnchor(
    src,
    'delete exa/O6r/jht/b_d/txa (relayDeleteAccount) and D6r/N6r/nxa (relayLoginCancel/MFA)',
    /function exa\(a10\)\{[\s\S]*?(?=async function L6r\()/,
    '',
    (s) => !s.includes('function O6r(') && !s.includes('function N6r('),
  );
  src = r.src;
  report.relayDeleteAndMfaDeleted = r.status;

  for (const [label, target, repl] of [
    ['delete txa() and nxa() init calls', 'B6r(),txa(),nxa(),rxa()', 'B6r(),rxa()'],
    ['delete O6r and N6r dispatch calls', '||O6r["call"](this,b10,k5,j10)||N6r["call"](this,b10,k5,j10)', ''],
    ['delete handleAccountDeletionFrame and handleMfaFrame map entries', '"handleAccountDeletionFrame":O6r,"handleMfaFrame":N6r,', ''],
  ]) {
    r = replaceAnchor(src, label, target, repl, (s) => !s.includes(target));
    src = r.src;
  }

  const vjdPatched = 'async function vjd(){return process["stderr"]["write"]("Platform sign-in is disabled in local mode.\\n"),1}';
  r = replaceAnchor(
    src,
    'delete jay login enroll body (vjd)',
    /async function vjd\(\)\{[\s\S]*?(?=var Eja=C\()/,
    vjdPatched,
    (s) => s.includes(vjdPatched),
  );
  src = r.src;
  report.cliEnrollDeleted = r.status;

  const fHaPatched = 'async function fHa(){return process["stderr"]["write"]("Platform sign-in is disabled in local mode.\\n"),1}';
  r = replaceAnchor(
    src,
    'delete jay login body (fHa)',
    /async function fHa\([\s\S]*?(?=async function mHa\()/,
    fHaPatched,
    (s) => s.includes(fHaPatched),
  );
  src = r.src;
  report.cliLoginDeleted = r.status;

  const mHaPatched = 'async function mHa(){return 0}';
  r = replaceAnchor(
    src,
    'delete jay logout body (mHa)',
    /async function mHa\(\)\{[\s\S]*?(?=async function dHd\()/,
    mHaPatched,
    (s) => s.includes(mHaPatched),
  );
  src = r.src;
  report.cliLogoutDeleted = r.status;

  const eglPatched = 'var egl="usage: jay relay [command]\\n  (no command)         routing status\\n  mode <mode>          local (your own accounts)\\n";';
  r = replaceAnchor(
    src,
    'delete login/logout/key lines from jay relay usage (egl)',
    /var egl="usage: jay relay \[command\][\s\S]*?key <token>[^"]*";/,
    eglPatched,
    (s) => s.includes(eglPatched),
  );
  src = r.src;
  report.cliRelayUsageCleaned = r.status;

  let cliHelpChanged = false;
  for (const [label, target] of [
    ['delete jay login/logout lines from eHd', /  jay login \[github\|email\][\s\S]*?  jay logout                Forget the stored login token\.\\n/],
    ['delete JAY_LOGIN_URL/RELAY_URL/LOGIN_PROVIDER lines from eHd', /       JAY_LOGIN_URL \(auth backend[\s\S]*?       JAY_LOGIN_PROVIDER \(default provider for login\),\\n/],
  ]) {
    r = replaceAnchor(src, label, target, '', (s) => !target.test(s));
    src = r.src;
    if (r.changed) cliHelpChanged = true;
  }
  report.cliHelpCleaned = cliHelpChanged ? 'patched' : 'already-patched';

  // 11c) Delete obsolete login/Plus protocol doc atoms (relayLogoutAll, getPersonalPlus)
  //      and scrub remaining Jay/Kitsune platform-login refusal & account-link messages
  let protoDocsChanged = false;
  for (const [label, target] of [
    ['delete protocol atom relayLogoutAll', /\{"atom":"relayLogoutAll","group":"settings"[\s\S]*?"fields":\[\]\},/],
    ['delete protocol atom getPersonalPlus', /\{"atom":"getPersonalPlus","group":"space-plan"[\s\S]*?\}\]\},/],
    ['delete personalPlus sentence from feedback doc', / `personalPlus`: the form's writer holds \\u4E2A\\u4EBA Plus now[\s\S]*?A host that predates it files the note without the label\./],
    ['delete plusUntil sentence from presence doc', / `plusUntil`: \\u4E2A\\u4EBA Plus[\s\S]*?an older host ignores it\./],
  ]) {
    r = replaceAnchor(src, label, target, '', (s) => !target.test(s));
    src = r.src;
    if (r.changed) protoDocsChanged = true;
  }
  report.protocolDocsCleaned = protoDocsChanged ? 'patched' : 'already-patched';

  const platformMsgPairs = [
    [
      'msgCloudCredStale',
      '"cloud_credential_stale":"\\u5E73\\u53F0\\u767B\\u5F55\\u5DF2\\u8FC7\\u671F\\uFF0C\\u8FD9\\u4E2A\\u667A\\u80FD\\u4F53\\u5728\\u8FD9\\u91CC\\u4E5F\\u6CA1\\u6709\\u8D26\\u53F7\\uFF1B\\u8BF7\\u91CD\\u65B0\\u767B\\u5F55\\u3002 (jay: The platform credential expired and this agent has no account here; sign in, or have a signed-in client push a fresh one.)"',
      '"cloud_credential_stale":"\\u672C\\u5730\\u6A21\\u5F0F\\u4E0B\\u4E0D\\u652F\\u6301\\u5E73\\u53F0\\u51ED\\u636E\\uFF0C\\u8BF7\\u4F7F\\u7528\\u672C\\u673A\\u667A\\u80FD\\u4F53\\u8D26\\u53F7\\u6216 API \\u5BC6\\u94A5\\u3002 (Platform credentials are unavailable in local mode; use a local agent account or API key.)"',
    ],
    [
      'msgCloudCredExpired',
      '"cloud_credential_expired":"\\u5E73\\u53F0\\u767B\\u5F55\\u5DF2\\u8FC7\\u671F\\u4E14\\u81EA\\u52A8\\u7EED\\u671F\\u5931\\u8D25\\uFF1B\\u7F51\\u7EDC\\u6062\\u590D\\u540E\\u91CD\\u8BD5\\uFF0C\\u6216\\u91CD\\u65B0\\u767B\\u5F55\\u3002 (jay: The platform login expired and renewal failed; retry once online, or sign in again.)"',
      '"cloud_credential_expired":"\\u672C\\u5730\\u6A21\\u5F0F\\u4E0B\\u4E0D\\u652F\\u6301\\u5E73\\u53F0\\u51ED\\u636E\\uFF0C\\u8BF7\\u4F7F\\u7528\\u672C\\u673A\\u667A\\u80FD\\u4F53\\u8D26\\u53F7\\u6216 API \\u5BC6\\u94A5\\u3002 (Platform credentials are unavailable in local mode; use a local agent account or API key.)"',
    ],
    [
      'msgLocalNoAccount',
      '"local_no_account":"\\u8FD9\\u4E2A\\u667A\\u80FD\\u4F53\\u8FD8\\u6CA1\\u6709\\u767B\\u5F55 Agent/Model \\u8D26\\u53F7\\uFF1B\\u8BF7\\u5148\\u767B\\u5F55\\uFF0C\\u6216\\u628A\\u989D\\u5EA6\\u6765\\u6E90\\u6362\\u6210 jay \\u4E2A\\u4EBA\\u989D\\u5EA6\\u3002 (jay: This agent has no usable login on this computer; sign it in, or switch to Platform.)"',
      '"local_no_account":"\\u8FD9\\u4E2A\\u667A\\u80FD\\u4F53\\u8FD8\\u6CA1\\u6709\\u767B\\u5F55 Agent/Model \\u8D26\\u53F7\\uFF1B\\u8BF7\\u5148\\u767B\\u5F55\\u6216\\u914D\\u7F6E API \\u5BC6\\u94A5\\u3002 (This agent has no usable login on this computer; sign it in or configure an API key.)"',
    ],
    [
      'msgLocalOwnAuthRefused',
      '"local_own_auth_refused":"\\u4F60\\u9009\\u4E2D\\u7684\\u8D26\\u53F7\\u767B\\u5F55\\u5DF2\\u5931\\u6548\\uFF1B\\u8BF7\\u91CD\\u65B0\\u767B\\u5F55\\u540E\\u518D\\u53D1\\u9001\\uFF0C\\u6216\\u5207\\u6362\\u5230\\u300C\\u5E73\\u53F0\\u300D\\u3002 (jay: The account you selected was refused by the provider (401); sign it in again and resend, or switch to Platform.)"',
      '"local_own_auth_refused":"\\u4F60\\u9009\\u4E2D\\u7684\\u8D26\\u53F7\\u767B\\u5F55\\u5DF2\\u5931\\u6548\\uFF1B\\u8BF7\\u91CD\\u65B0\\u767B\\u5F55\\u540E\\u518D\\u53D1\\u9001\\u3002 (The account you selected was refused by the provider (401); sign it in again and resend.)"',
    ],
    [
      'msgCloudUnusable',
      '["cloud_unusable","Platform mode is on but there is no usable cloud credential (not signed in, or"',
      '["cloud_unusable","Platform mode is unavailable in local mode (use a local agent account or"',
    ],
    [
      'msgDeviceCheckSignedOut',
      '"signed_out":"\\u672C\\u673A\\u6CA1\\u6709\\u53EF\\u7528\\u7684\\u5E73\\u53F0\\u767B\\u5F55\\uFF0C\\u901A\\u4E0D\\u8FC7\\u8BBE\\u5907\\u9A8C\\u8BC1\\uFF1B\\u8BF7\\u767B\\u5F55\\uFF0C\\u6216\\u5207\\u6362\\u5230\\u300C\\u81EA\\u6709\\u300D\\u3002 (jay: This computer has no usable platform login, so it cannot pass the device check; sign in, or switch to Own.)"',
      '"signed_out":"\\u672C\\u5730\\u6A21\\u5F0F\\u4E0B\\u4E0D\\u652F\\u6301\\u5E73\\u53F0\\u8BBE\\u5907\\u9A8C\\u8BC1\\uFF0C\\u8BF7\\u4F7F\\u7528\\u81EA\\u6709\\u8D26\\u53F7\\u6216 API \\u5BC6\\u94A5\\u3002 (Platform device check is unavailable in local mode; use your own account or API key.)"',
    ],
    [
      'msgDeviceCheckRevoked',
      '"login_revoked":"\\u5E73\\u53F0\\u767B\\u5F55\\u5DF2\\u5931\\u6548\\uFF0C\\u672C\\u673A\\u901A\\u4E0D\\u8FC7\\u8BBE\\u5907\\u9A8C\\u8BC1\\uFF1B\\u8BF7\\u91CD\\u65B0\\u767B\\u5F55\\uFF0C\\u6216\\u5207\\u6362\\u5230\\u300C\\u81EA\\u6709\\u300D\\u3002 (jay: Your platform login is no longer valid, so this computer cannot pass the device check; sign in again, or switch to Own.)"',
      '"login_revoked":"\\u672C\\u5730\\u6A21\\u5F0F\\u4E0B\\u4E0D\\u652F\\u6301\\u5E73\\u53F0\\u8BBE\\u5907\\u9A8C\\u8BC1\\uFF0C\\u8BF7\\u4F7F\\u7528\\u81EA\\u6709\\u8D26\\u53F7\\u6216 API \\u5BC6\\u94A5\\u3002 (Platform device check is unavailable in local mode; use your own account or API key.)"',
    ],
    [
      'msgOAuthStateMismatch',
      '"title":"Sign-in failed","detail":"This sign-in response doesn\'t match the request (state mismatch). Go back to Jay and try again."',
      '"title":"Unavailable","detail":"Platform sign-in is disabled in local mode."',
    ],
    [
      'msgOAuthMissingToken',
      '"title":"Sign-in failed","detail":"No sign-in token came back. Go back to Jay and try again."',
      '"title":"Unavailable","detail":"Platform sign-in is disabled in local mode."',
    ],
    [
      'msgOAuthHtmlUol',
      'Uol={"zh":{"ok":{"title":"\\u5DF2\\u767B\\u5F55","detail":"\\u53EF\\u4EE5\\u5173\\u6389\\u8FD9\\u4E00\\u9875\\uFF0C\\u56DE\\u5230 Jay\\u3002"},"fail":{"title":"\\u767B\\u5F55\\u6CA1\\u6709\\u5B8C\\u6210","detail":"\\u56DE\\u5230 Jay \\u91CD\\u65B0\\u70B9\\u767B\\u5F55\\u3002"},"confirm":{"title":"\\u8BF7\\u5728 Jay \\u4E2D\\u786E\\u8BA4\\u767B\\u5F55","detail":"\\u6B64\\u8D26\\u53F7\\u5C06\\u5360\\u7528\\u672C\\u8BBE\\u5907\\u6700\\u540E\\u4E00\\u4E2A\\u767B\\u5F55\\u540D\\u989D\\uFF0C\\u8BF7\\u5728 Jay \\u4E2D\\u786E\\u8BA4\\u3002"}},"en":{"ok":{"title":"Signed in","detail":"You can close this page and go back to Jay."},"fail":{"title":"Sign-in did not finish","detail":"Go back to Jay and sign in again."},"confirm":{"title":"Confirm sign-in in Jay","detail":"This account will use the last sign-in slot on this device. Please confirm in Jay."}}}',
      'Uol={"zh":{"ok":{"title":"\\u672C\\u5730\\u6A21\\u5F0F","detail":"\\u672C\\u5730\\u6A21\\u5F0F\\u4E0B\\u4E0D\\u63D0\\u4F9B\\u5E73\\u53F0\\u767B\\u5F55\\u3002"},"fail":{"title":"\\u672C\\u5730\\u6A21\\u5F0F","detail":"\\u672C\\u5730\\u6A21\\u5F0F\\u4E0B\\u4E0D\\u63D0\\u4F9B\\u5E73\\u53F0\\u767B\\u5F55\\u3002"},"confirm":{"title":"\\u672C\\u5730\\u6A21\\u5F0F","detail":"\\u672C\\u5730\\u6A21\\u5F0F\\u4E0B\\u4E0D\\u63D0\\u4F9B\\u5E73\\u53F0\\u767B\\u5F55\\u3002"}},"en":{"ok":{"title":"Local mode","detail":"Platform sign-in is unavailable in local mode."},"fail":{"title":"Local mode","detail":"Platform sign-in is unavailable in local mode."},"confirm":{"title":"Local mode","detail":"Platform sign-in is unavailable in local mode."}}}',
    ],
    [
      'msgLPnSignIn',
      'if(!b10["token"])return{"ok":false,"error":"Sign in to jay to connect."};',
      'if(!b10["token"])return{"ok":false,"error":"This operation is unavailable in local mode."};',
    ],
    [
      'msgRelayRenameNotSignedIn',
      '"outcome":"error","reason":"not-signed-in","message":"Sign in first."',
      '"outcome":"error","reason":"unsupported","message":"This operation is unavailable in local mode."',
    ],
    [
      'msgRelaySignInFirstPhase',
      '"phase":"error","message":"Sign in first.","reason":"not-signed-in"',
      '"phase":"error","message":"This operation is unavailable in local mode.","reason":"unsupported"',
    ],
    [
      'msgRelayDeviceConfirmExpired',
      '"phase":"error","reason":"device-confirm-expired","message":"The confirmation timed out. Sign in again."',
      '"phase":"error","reason":"unsupported","message":"This operation is unavailable in local mode."',
    ],
    [
      'msgRelayMfaExpired',
      '"phase":"error","reason":"mfa-expired","message":"The confirmation timed out. Sign in again."',
      '"phase":"error","reason":"unsupported","message":"This operation is unavailable in local mode."',
    ],
    [
      'msgRelayInviteNotSignedIn',
      '"phase":"error","message":"Sign in first, then redeem the invite code.","reason":"not-signed-in"',
      '"phase":"error","message":"Invite codes are unavailable in local mode.","reason":"unsupported"',
    ],
    [
      'msgRelayRedeemNotSignedIn',
      '"outcome":"error","reason":"not-signed-in","message":"Sign in first, then redeem the code."',
      '"outcome":"error","reason":"unsupported","message":"Redeem codes are unavailable in local mode."',
    ],
    [
      'msgUecJayCredit',
      'Allow it in Settings \\u2192 Agents, or switch this session to Jay credit.',
      'Allow it in Settings \\u2192 Agents.',
    ],
    [
      'msgBrokerRXs',
      'throw new TS("signed_out","Sign in to Jay first: this sign-in goes through your Jay account.");',
      'throw new TS("unsupported","Platform-brokered sign-in is unavailable in local mode.");',
    ],
    [
      'msgBrokerAnswered',
      '"Jay\'s sign-in service answered "+a10["status"]',
      '"The external sign-in broker answered "+a10["status"]',
    ],
    [
      'msgBrokerUnreachableP10',
      '"Could not reach Jay\'s sign-in service: "+p10["message"]',
      '"Could not reach the external sign-in broker: "+p10["message"]',
    ],
    [
      'msgBrokerUnreachableJ10',
      '"Could not reach Jay\'s sign-in service: "+j10["message"]',
      '"Could not reach the external sign-in broker: "+j10["message"]',
    ],
    [
      'msgBrokerNoToken',
      '"Jay\'s sign-in service returned no token."',
      '"The external sign-in broker returned no token."',
    ],
    [
      'msgBrokerNoGrant',
      '"Jay\'s sign-in service returned no grant."',
      '"The external sign-in broker returned no grant."',
    ],
    [
      'msgLarkNotConnected',
      '"larkNotConnected":"\\u98DE\\u4E66\\u672A\\u8FDE\\u63A5\\uFF1A\\u5728 \\u8BBE\\u7F6E \\u203A \\u8D26\\u53F7 \\u203A \\u5173\\u8054\\u8D26\\u53F7 \\u91CC\\u8FDE\\u63A5\\u4F60\\u7684\\u98DE\\u4E66\\u540E\\u518D\\u8BD5"',
      '"larkNotConnected":"\\u98DE\\u4E66\\u672A\\u8FDE\\u63A5\\uFF0C\\u8BF7\\u5148\\u5728\\u63D2\\u4EF6\\u8BBE\\u7F6E\\u4E2D\\u8FDE\\u63A5\\u98DE\\u4E66\\u540E\\u518D\\u8BD5"',
    ],
    [
      'msgAwsLinkedAccounts',
      'Check AWS in jay \\u8BBE\\u7F6E \\u203A \\u8D26\\u53F7 \\u203A \\u5173\\u8054\\u8D26\\u53F7 (Settings \\u203A Account \\u203A Linked accounts)',
      'Configure local AWS credentials.',
    ],
    [
      'msgSettingsConstLinkedAccounts',
      "const SETTINGS = 'jay \\u8BBE\\u7F6E \\u203A \\u8D26\\u53F7 \\u203A \\u5173\\u8054\\u8D26\\u53F7 (Settings \\u203A Account \\u203A Linked accounts)';",
      "const SETTINGS = 'local plugin settings';",
    ],
    [
      'msgLinkedAccountsS0i',
      's0i="Jay \\u8BBE\\u7F6E \\u203A \\u8D26\\u53F7 \\u203A \\u5173\\u8054\\u8D26\\u53F7 (Settings \\u203A Account \\u203A Linked accounts)"',
      's0i="\\u672C\\u5730 Git \\u51ED\\u636E (local Git credentials)"',
    ],
    [
      'msgGitSshHintP0i',
      'P0i="printf \'%s\\\\n\' \'jay: Git over SSH is off in a cloud space or on a computer made a collab space - the keys here are not yours. Connect your own GitHub, GitLab or self-hosted GitLab account in Jay \\u8BBE\\u7F6E \\u203A \\u8D26\\u53F7 \\u203A \\u5173\\u8054\\u8D26\\u53F7 (Settings \\u203A Account \\u203A Linked accounts), then use the repository HTTP/HTTPS address, port included: git remote set-url origin <that address>\' >&2; false"',
      'P0i="printf \'%s\\\\n\' \'Git over SSH is disabled in this environment; configure an HTTP/HTTPS remote with local Git credentials.\' >&2; false"',
    ],
    [
      'msgRelayOnlyModelLog',
      '": relay-only model selected but no relay key; sign in, or the provider will reject the model"',
      '": relay-only model selected; platform relay is disabled in local mode"',
    ],
    [
      'msgPaidAppLoginTrial',
      '+(a10["trial"]?"\\uFF1B\\u767B\\u5F55\\u540E\\u53EF\\u4EE5\\u5148\\u514D\\u8D39\\u8BD5\\u7528 "+(a10["trial"]==="10m"?"10 \\u5206\\u949F":"1 \\u5C0F\\u65F6"):"")',
      '',
    ],
    [
      'msgShareQhn',
      'throw new Error("sign in to Jay before "+b10["verb"]);',
      'throw new Error("cloud sharing is unavailable in local mode");',
    ],
    [
      'msgShareTht',
      'tht={401:"sign in to Jay before sharing",',
      'tht={401:"cloud sharing is unavailable in local mode",',
    ],
    [
      'msgShareSva',
      'sva={401:"sign in to Jay before revoking a share",',
      'sva={401:"cloud sharing is unavailable in local mode",',
    ],
    [
      'msgShareCsd',
      'CSd={...sva,401:"sign in to Jay before deleting a share",',
      'CSd={...sva,401:"cloud sharing is unavailable in local mode",',
    ],
    [
      'msgCliNoLogin',
      '"no-login":"is not signed in on this machine \\u2014 Account cannot run it (pick Auto or Credit)"',
      '"no-login":"is not signed in on this machine"',
    ],
    [
      'msgCliStatusAccount',
      '"  \\u2022 account    not signed in (`jay login`)"',
      '"  \\u2022 account    local mode"',
    ],
    [
      'msgCliConfirmTimeout',
      'default:throw new Error("\\u786E\\u8BA4\\u8D85\\u65F6\\uFF0C\\u8BF7\\u91CD\\u65B0\\u767B\\u5F55")',
      'default:throw new Error("\\u672C\\u5730\\u6A21\\u5F0F\\u4E0B\\u4E0D\\u652F\\u6301\\u5E73\\u53F0\\u767B\\u5F55")',
    ],
    [
      'msgCliRelayExpired',
      '" \\xB7 sign-in expired, sign in again"',
      '" \\xB7 unavailable in local mode"',
    ],
    [
      'msgCliOpenInJayApp',
      'Kqe()?"\\u8BF7\\u5728 Jay \\u5E94\\u7528\\u91CC\\u64CD\\u4F5C\\u3002":',
      'Kqe()?"\\u672C\\u5730\\u6A21\\u5F0F\\u4E0B\\u4E0D\\u652F\\u6301\\u6B64\\u64CD\\u4F5C\\u3002":',
    ],
    [
      'msgCliUnshareNotSignedIn',
      'throw new Error("not signed in \\u2014 sign in to jay first");',
      'throw new Error("cloud machine sharing is unavailable in local mode");',
    ],
  ];
  let platformMsgUpdated = 0;
  for (const [label, oldStr, newStr] of platformMsgPairs) {
    if (src.includes(oldStr)) {
      src = src.split(oldStr).join(newStr);
      platformMsgUpdated += 1;
    } else if (newStr && !src.includes(newStr)) {
      throw new Error(`Anchor not found for platform login copy ${label}`);
    }
  }
  report.platformLoginMessages =
    platformMsgUpdated > 0 ? `patched(${platformMsgUpdated}/${platformMsgPairs.length})` : 'already-patched';

  // 6ai) Restore the local BOT/assistant flow on the backend: the renderer's
  //      aUt table already treats `kitsune` as a full assistant agent, but the
  //      server's Svc capability table still lacks `kitsune`, so assistants
  //      running on the built-in agent are reported as `no-session` /
  //      `unsupported` and cannot be created or used. Apply the companion
  //      patch from scripts/patch-bots.mjs (idempotent).
  const beforeBotsSvc = src;
  src = patchBotsServerMainContent(src);
  report.botsSvcKitsune = src !== beforeBotsSvc ? 'patched' : 'already-patched';

  // 6aj) Usage stats: contextBreakdown must resume claude with the session's original
  //      workdir recorded in the session store (not the drifted runtime workdir), otherwise
  //      `claude -p --resume <sid>` exits 1 with "No conversation found with session ID".
  //      Companion renderer patch: scripts/patch-usage-stats.mjs (patchUsageStatsRenderer).
  const beforeUsageStats = src;
  src = patchUsageStatsServer(src, 'server-main.cjs');
  report.usageStatsBreakdownWorkdir = src !== beforeUsageStats ? 'patched' : 'already-patched';

  const changed = src !== original;
  return { src, changed, report };
}

function patchBotsServerMainContent(src) {
  const patchOnce = (s, fileLabel, { label, find, replace, already }) => {
    if (already && s.includes(already)) return s;
    const idx = s.indexOf(find);
    if (idx === -1) throw new Error(`Anchor not found for ${label} (${fileLabel})`);
    if (s.indexOf(find, idx + 1) !== -1) {
      throw new Error(`Anchor matched multiple times for ${label} (${fileLabel})`);
    }
    return s.slice(0, idx) + replace + s.slice(idx + find.length);
  };
  return patchBotsServerMain(src, 'server-main.cjs', { patchOnce });
}

function purifyServerMain() {
  if (!fs.existsSync(serverMainPath)) {
    throw new Error(`Missing ${serverMainPath}`);
  }
  const original = fs.readFileSync(serverMainPath, 'utf8');
  const { src, changed, report } = purifyServerMainContent(original, rootPkgVersion);
  if (changed) {
    fs.writeFileSync(serverMainPath, src, 'utf8');
  }
  log(`vendor/server-main.cjs: ${changed ? 'updated' : 'already clean'}`, JSON.stringify(report));
  return { changed, report };
}

function purifyServerShim() {
  if (!fs.existsSync(serverShimPath)) {
    return { changed: false };
  }
  const original = fs.readFileSync(serverShimPath, 'utf8');
  const shimDefaults = [
    '// Apply safe portable defaults when launched in portable mode.',
    '(function () {',
    "  if (process.env.JAY_LITE_PORTABLE === '1') {",
    "    if (process.env.JAY_NO_AGENT_EGRESS === undefined) process.env.JAY_NO_AGENT_EGRESS = '1';",
    "    if (process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === undefined) process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1';",
    '  }',
    '})();',
  ].join('\n');
  const anchor = "module.exports = require('./server-main.cjs');";
  const r = replaceAnchor(
    original,
    'server-shim.cjs portable defaults',
    anchor,
    `${shimDefaults}\n${anchor}`,
    (s) => s.includes('JAY_NO_AGENT_EGRESS') && s.includes('AGY_CLI_FORCE_FILE_TOKEN_STORAGE'),
  );
  if (r.changed) {
    fs.writeFileSync(serverShimPath, r.src, 'utf8');
  }
  log(`vendor/server-shim.cjs: ${r.changed ? 'updated' : 'already clean'}`, JSON.stringify({ portableDefaults: r.status }));
  return { changed: r.changed };
}

function containsAbsoluteLocalPath(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\')) return true;
  if (/^\/(?:Users|home|Volumes|private|var|tmp|opt|etc)\//i.test(trimmed)) return true;
  if (/[A-Za-z]:[\\/]/.test(trimmed)) return true;
  return false;
}

function scrubLocalPathsFromObject(obj) {
  let changed = false;
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  for (const key of Object.keys(obj)) {
    if (key === 'files') continue;
    const val = obj[key];
    if (typeof val === 'string') {
      if (containsAbsoluteLocalPath(val)) {
        delete obj[key];
        changed = true;
      }
    } else if (val && typeof val === 'object' && !Array.isArray(val)) {
      if (scrubLocalPathsFromObject(val)) changed = true;
      if (Object.keys(val).length === 0) {
        delete obj[key];
        changed = true;
      }
    }
  }
  return changed;
}

function sanitizeVendorManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') return { changed: false, strippedKeys: [] };
  const strippedKeys = [];
  for (const legacyKey of ['install', 'asar']) {
    if (Object.prototype.hasOwnProperty.call(manifest, legacyKey)) {
      delete manifest[legacyKey];
      strippedKeys.push(legacyKey);
    }
  }
  const scrubbedPaths = scrubLocalPathsFromObject(manifest);
  return { changed: strippedKeys.length > 0 || scrubbedPaths, strippedKeys };
}

function refreshManifestEntries(relFiles, upsertFiles = []) {
  if (!fs.existsSync(manifestPath)) return;
  const prevJson = fs.readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(prevJson);
  if (!manifest || !Array.isArray(manifest.files)) return;
  const sanitized = sanitizeVendorManifest(manifest);
  const upsertSet = new Set(upsertFiles);
  const targets = new Set([...relFiles, ...upsertFiles]);
  const seen = new Set();
  let updated = 0;
  let inserted = false;
  for (const entry of manifest.files) {
    if (!entry || typeof entry.file !== 'string') continue;
    seen.add(entry.file);
    if (!targets.has(entry.file)) continue;
    const target = path.join(vendorDir, entry.file);
    if (!fs.existsSync(target)) continue;
    const buf = fs.readFileSync(target);
    const bytes = buf.length;
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    if (entry.bytes !== bytes || entry.sha256 !== sha256) {
      entry.bytes = bytes;
      entry.sha256 = sha256;
      updated += 1;
    }
  }
  for (const rel of upsertSet) {
    if (seen.has(rel)) continue;
    const target = path.join(vendorDir, rel);
    if (!fs.existsSync(target)) continue;
    const buf = fs.readFileSync(target);
    const bytes = buf.length;
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    manifest.files.push({ file: rel, bytes, sha256 });
    inserted = true;
    updated += 1;
  }
  if (inserted) {
    manifest.files.sort((a, b) => String(a?.file ?? '').localeCompare(String(b?.file ?? '')));
  }
  if (sanitized.changed || updated > 0) {
    const nextJson = JSON.stringify(manifest, null, 2) + '\n';
    if (nextJson !== prevJson) {
      fs.writeFileSync(manifestPath, nextJson, 'utf8');
      const parts = [];
      if (sanitized.changed) {
        parts.push(
          sanitized.strippedKeys.length
            ? `sanitized (${sanitized.strippedKeys.join(', ')})`
            : 'sanitized local paths',
        );
      }
      if (updated > 0) parts.push(`refreshed ${updated} entries`);
      log(`vendor/manifest.json: ${parts.join(', ')}`);
    }
  }
}

function purifyGuiAssets() {
  const changed = [];

  // a) Clear upstream browser extension store URL constant (Xue) in Computer Use CLI bundle.
  const guiCliMainRel = 'gui/dist/entries/cli-main.cjs';
  const guiCliMainPath = path.join(vendorDir, guiCliMainRel);
  if (fs.existsSync(guiCliMainPath)) {
    const before = fs.readFileSync(guiCliMainPath, 'utf8');
    const after = before.includes(',Xue="";rde=')
      ? before
      : before.replace(/(Yue=\(\)=>"[^"]+",Xue=)"https:\/\/[^"]+"(;rde=)/, '$1""$2');
    if (after !== before) {
      fs.writeFileSync(guiCliMainPath, after, 'utf8');
      changed.push(guiCliMainRel);
    }
  }

  // b) Align English extension locale copy with Kitsune branding.
  const guiEnLocaleRel = 'gui/extension/_locales/en/messages.json';
  const guiEnLocalePath = path.join(vendorDir, guiEnLocaleRel);
  if (fs.existsSync(guiEnLocalePath)) {
    const before = fs.readFileSync(guiEnLocalePath, 'utf8');
    const after = before.replace(
      '"Browser pages cannot be handed to Jay."',
      '"Browser pages cannot be handed to Kitsune."',
    );
    if (after !== before) {
      fs.writeFileSync(guiEnLocalePath, after, 'utf8');
      changed.push(guiEnLocaleRel);
    }
  }

  // c) Scrub upstream generator script path comment from Computer Use CLI launcher shim.
  const guiCliShimRel = 'gui/dist/entries/cli.cjs';
  const guiCliShimPath = path.join(vendorDir, guiCliShimRel);
  if (fs.existsSync(guiCliShimPath)) {
    const before = fs.readFileSync(guiCliShimPath, 'utf8');
    const after = before.replace(
      /^\/\/ Generated by entry\/desktop\/scripts\/[^\r\n]*/m,
      '// V8 compile-cache launcher shim for the bundled Computer Use CLI.',
    );
    if (after !== before) {
      fs.writeFileSync(guiCliShimPath, after, 'utf8');
      changed.push(guiCliShimRel);
    }
  }

  log(`gui assets: ${changed.length ? `updated ${changed.length} file(s): ${changed.join(', ')}` : 'already clean'}`);
  return { changed };
}

const selfPath = path.resolve(fileURLToPath(import.meta.url));
const argvPath = typeof process.argv[1] === 'string' ? path.resolve(process.argv[1]) : '';
const isDirectRun =
  process.platform === 'win32'
    ? argvPath.toLowerCase() === selfPath.toLowerCase()
    : argvPath === selfPath;

if (isDirectRun) {
  const pkgRes = purifyVendorPackage();
  const srvRes = purifyServerMain();
  const shimRes = purifyServerShim();
  const guiRes = purifyGuiAssets();
  const changedEntries = [];
  if (pkgRes.changed) changedEntries.push('package.json');
  if (srvRes.changed) changedEntries.push('server-main.cjs');
  if (shimRes.changed) changedEntries.push('server-shim.cjs');
  changedEntries.push(...guiRes.changed);
  const upsertEntries = [];
  if (fs.existsSync(path.join(vendorDir, 'worklog.cjs'))) {
    upsertEntries.push('worklog.cjs');
  }
  if (fs.existsSync(path.join(vendorDir, 'kitsune-agent', 'cli.cjs'))) {
    upsertEntries.push('kitsune-agent/cli.cjs');
  }
  if (fs.existsSync(path.join(vendorDir, 'gui', 'extension', 'manifest.json'))) {
    upsertEntries.push('gui/extension/manifest.json');
  }
  refreshManifestEntries(changedEntries, upsertEntries);
  log('done — run "npm run build:server" to sync dist-server/');
}
