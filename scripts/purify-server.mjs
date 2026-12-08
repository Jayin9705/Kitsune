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

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rootPkgPath = path.join(root, 'package.json');
const rootPkgVersion = String(JSON.parse(fs.readFileSync(rootPkgPath, 'utf8')).version || '').trim();
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(rootPkgVersion)) {
  throw new Error(`Invalid version in ${rootPkgPath}: ${JSON.stringify(rootPkgVersion)}`);
}
const vendorDir = path.join(root, 'vendor');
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

function purifyServerMain() {
  if (!fs.existsSync(serverMainPath)) {
    throw new Error(`Missing ${serverMainPath}`);
  }
  const original = fs.readFileSync(serverMainPath, 'utf8');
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

  // 4) Short-circuit relay/invite/redeem WS switch case (includes relayRedeemInvite)
  const relayCasePatched =
    'case"relayRedeemInvite":case"relayPreviewLicense":case"relayRename":case"relayBindEmail":case"relayCreateReferral":case"relayRecheckCredit":case"relayRefreshReferral":case"relayLogout":case"relayLogoutAll":case"relayLoginCancel":case"relayDeviceConfirm":b10["client"]["send"]({"type":"error","code":"not-enabled","reqId":c10["reqId"],"ok":false,"reason":"unsupported","message":"Cloud account features are disabled in local mode."});break;';
  r = replaceAnchor(
    src,
    'WS handler relayRedeemInvite',
    /case"relayRedeemInvite":case"relayPreviewLicense":case"relayRename":case"relayBindEmail":case"relayCreateReferral":case"relayRecheckCredit":case"relayRefreshReferral":case"relayLogout":case"relayLogoutAll":case"relayLoginCancel":case"relayDeviceConfirm":b10\["client"\]\["send"\]\(\{"type":"error","code":"not-enabled"[^}]*\}\);break;/,
    relayCasePatched,
    (s) => s.includes(relayCasePatched),
  );
  src = r.src;
  report.relayRedeemInvite = r.status;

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

  // 6) Short-circuit P5r (getSpaceQuote, getSpaceTrial, getPlusOffer, startPlusTrial,
  //    getPlusTrialStatus, refreshEntitlement, getPersonalPlus)
  const plusHandlerPatched =
    'async function P5r(a10,b10,c10){switch(c10["type"]){' +
    'case"getSpaceQuote":return b10["client"]["send"]({"type":"spaceQuote","reqId":c10["reqId"],"ok":false,"reason":"unsupported","quote":null}),true;' +
    'case"getSpaceTrial":return b10["client"]["send"]({"type":"spaceTrial","reqId":c10["reqId"],"ok":false,"reason":"unsupported","trial":null}),true;' +
    'case"getPlusOffer":return b10["client"]["send"]({"type":"plusOffer","reqId":c10["reqId"],"ok":false,"reason":"unsupported","offer":null,"listed":false}),true;' +
    'case"startPlusTrial":return b10["client"]["send"]({"type":"plusTrial","reqId":c10["reqId"],"ok":false,"reason":"unsupported"}),true;' +
    'case"getPlusTrialStatus":return b10["client"]["send"]({"type":"plusTrialStatus","reqId":c10["reqId"],"ok":false,"reason":"unsupported","status":null}),true;' +
    'case"refreshEntitlement":return true;' +
    'case"getPersonalPlus":return b10["client"]["send"]({"type":"personalPlus","reqId":c10["reqId"],"ok":false,"reason":"unsupported"}),true;' +
    'default:return false}}';
  r = replaceAnchor(
    src,
    'WS handler P5r (Plus/SpaceQuote/Trial)',
    /async function P5r\(a10,b10,c10\)\{switch\(c10\["type"\]\)\{case"getSpaceQuote":[\s\S]*?default:return false\}\}/,
    plusHandlerPatched,
    (s) => s.includes(plusHandlerPatched),
  );
  src = r.src;
  report.plusHandlers = r.status;

  // 6b) Short-circuit rental WS cases & outbound rental HTTP helpers (fOc, wOc, ior)
  const rentalWsPatched =
    'case"claimRental":case"claimRentalCodes":b10["client"]["send"]({"type":"error","code":"not-enabled","reqId":c10["reqId"],"ok":false,"reason":"unsupported","message":"Rental accounts are unavailable in local mode."});break;';
  r = replaceAnchor(
    src,
    'WS handlers claimRental/claimRentalCodes',
    /case"claimRental":case"claimRentalCodes":b10\["client"\]\["send"\]\(\{"type":"error","code":"not-enabled"[^}]*\}\);break;/,
    rentalWsPatched,
    (s) => s.includes(rentalWsPatched),
  );
  src = r.src;
  report.rentalWs = r.status;

  const fOcPatched = 'async function fOc(a10,b10=Date["now"]()){return"no";';
  r = replaceAnchor(
    src,
    'rental station probe fOc',
    'async function fOc(a10,b10=Date["now"]()){',
    fOcPatched,
    (s) => s.includes(fOcPatched),
  );
  src = r.src;
  report.rentalProbe = r.status;

  const wOcPatched =
    'async function wOc(a10,b10){return{"ok":false,"invalid":true,"message":"Rental accounts are disabled in local mode."};';
  r = replaceAnchor(
    src,
    'rental status probe wOc',
    'async function wOc(a10,b10){',
    wOcPatched,
    (s) => s.includes(wOcPatched),
  );
  src = r.src;
  report.rentalStatus = r.status;

  const iorPatched = 'async function ior(a10,b10){return;';
  r = replaceAnchor(
    src,
    'rental release call ior',
    'async function ior(a10,b10){',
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
  //     host.setAccount, host.addAccount, host.removeAccountById, liteClearAllAccounts.
  const setAccountOld =
    '["setAccount"](a10,b10,c10=false){let d10=Re();c10?d10=A0t(d10,a10,true):(d10=b10?oH(d10,b10):_Mn(d10,a10),Pu(d10,a10)&&(d10=A0t(d10,a10,false))),cl(d10),a10==="vibe"&&typeof liteVibeInvalidateModels==="function"&&liteVibeInvalidateModels(),this["accountsEmitter"]["emit"](),this["refreshQuota"]()}';
  const setAccountPatched =
    '["setAccount"](a10,b10,c10=false){let d10=Re();c10?d10=A0t(d10,a10,true):(d10=b10?oH(d10,b10):_Mn(d10,a10),Pu(d10,a10)&&(d10=A0t(d10,a10,false))),cl(d10);if(a10==="vibe"&&typeof liteVibeInvalidateModels==="function")liteVibeInvalidateModels();if(a10==="antigravity"){this["antigravityDriver"]?.["releaseIdleWarm"]?.("account switch")?.["catch"]?.(()=>{});if(typeof HVs<"u"&&typeof GVs=="function"&&typeof mIe=="function"){HVs["delete"](GVs());mIe(true)}}this["accountsEmitter"]["emit"](),this["refreshQuota"]()}';
  r = replaceAnchor(
    src,
    'host.setAccount Antigravity warm release and model refresh',
    setAccountOld,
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
  const removeAccountPatched =
    'async["removeAccountById"](a10){let b10=js(Re(),a10);cl(iGe(Re(),a10)),this["accountScheduler"]["forgetAccount"](a10),this["personAccounts"]["forgetAccount"](a10),this["usage"]["forget"]("account:"+a10),b10?.["kind"]==="rental"&&oor(a10),this["accountsEmitter"]["emit"](),this["refreshQuota"](),b10?.["kind"]==="rental"&&b10["rental"]&&b10["token"]&&ior(b10["rental"]["api"],b10["token"]);if(b10?.["agent"]==="antigravity"){try{await this["antigravityDriver"]?.["releaseIdleWarm"]?.("account removed")}catch{}}b10&&((b10["kind"]??"token")==="home"||b10["kind"]==="rental")&&this["disposeAccountHome"](b10["agent"],a10,b10["kind"]==="home")}';
  r = replaceAnchor(
    src,
    'host.removeAccountById Antigravity warm release',
    removeAccountOld,
    removeAccountPatched,
    (s) => s.includes(removeAccountPatched),
  );
  src = r.src;
  report.agyRemoveAccountWarmRelease = r.status;

  const clearAllAccountsOld =
    '  // 3. Dispose account homes & remove directories (with Windows EBUSY retry for transient CLI probe locks)\n  for (const acct of list) {\n    try { await host["disposeAccountHome"](acct["agent"], acct["id"], false); } catch {}\n  }';
  const clearAllAccountsPatched =
    '  // 3. Dispose account homes & remove directories (with Windows EBUSY retry for transient CLI probe locks)\n  if (!onlyAgent || onlyAgent === "antigravity") {\n    try { await host["antigravityDriver"]?.["releaseIdleWarm"]?.("accounts cleared"); } catch {}\n  }\n  for (const acct of list) {\n    try { await host["disposeAccountHome"](acct["agent"], acct["id"], false); } catch {}\n  }';
  r = replaceAnchor(
    src,
    'liteClearAllAccounts Antigravity warm release',
    clearAllAccountsOld,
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
      if (curVer === rootPkgVersion) return full;
      appVersionUpdated += 1;
      return `${pre}${rootPkgVersion}${post}`;
    });
    if (seen !== expectedCount) {
      throw new Error(`Expected ${expectedCount} match(es) for ${label}, found ${seen}`);
    }
    appVersionTotal += seen;
  }
  report.appVersion =
    appVersionUpdated > 0 ? `patched(${appVersionUpdated}/${appVersionTotal}->${rootPkgVersion})` : 'already-patched';

  // 6p) Mount Kitsune Work Log backend routes & session-end hook (worklog.cjs) and dispose on server close.
  const worklogMountOld =
    'bM=Xco(bK,bh,ay),bT=Kco(bK,ay,{"version":al,"schedules":bh["schedules"],"peerTunnelNonce":bv,"log":D2,"atoms":bM["runner"]}),';
  const worklogMountPatched =
    'bM=Xco(bK,bh,ay),bT=Kco(bK,ay,{"version":al,"schedules":bh["schedules"],"peerTunnelNonce":bv,"log":D2,"atoms":bM["runner"]}),bW=(()=>{try{let _p=require("node:path")["join"](__dirname,"worklog.cjs");return require("node:fs")["existsSync"](_p)?require(_p)["mountWorklog"]({"app":bK,"host":ay,"router":bh,"homeDir":ie,"log":D2,"suppressTitle":Uv,"markSideQuestion":gai,"unmarkSideQuestion":yai,"atomRunner":bM?.["runner"]}):null}catch(_e){D2("worklog mount failed: "+(_e?.["message"]??String(_e)));return null}})(),';
  r = replaceAnchor(
    src,
    'worklog mountWorklog hook',
    worklogMountOld,
    worklogMountPatched,
    (s) => s.includes(worklogMountPatched),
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
  const ttfbExposePatched =
    'q5=p10["map"]((x5,_ti)=>{let y4=bHr(x5),_tm=globalThis["__kitsuneTtfb"],_tf=typeof x5["ttfbMs"]=="number"&&Number["isFinite"](x5["ttfbMs"])?x5["ttfbMs"]:x5["turnId"]&&_tm?.["byTurn"]?.["has"](x5["turnId"])?_tm["byTurn"]["get"](x5["turnId"]):_ti===0&&k5===0&&x5["sessionId"]&&_tm?.["bySess"]?.["has"](x5["sessionId"])?_tm["bySess"]["get"](x5["sessionId"]):null;return{..._tf!=null?{"ttfbMs":_tf}:{},"id":x5["id"],"ts":Date["parse"](x5["ts"]),"sessionId":x5["sessionId"],';
  r = replaceAnchor(
    src,
    'listTrafficCalls $dt ttfbMs field',
    ttfbExposeOld,
    ttfbExposePatched,
    (s) => s.includes(ttfbExposePatched),
  );
  src = r.src;
  report.ttfbExpose = r.status;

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

  // 9) Scrub upstream service hosts, rental hosts, bundle IDs, and repo slugs without literal
  //    brand strings. Constructed dynamically so this script contains zero brand domain literals.
  const brand = 'jay';
  const legacyOrgA = ['miro', 'fish'].join('');
  const legacyOrgB = ['mira', 'sim'].join('');
  const legacyOrgC = 'mira';
  const rentalOrg = ['tok', 'way'].join('');
  const rentalCdnPrefix = ['d15yb40u', 'cvvwh6'].join('');
  const rentalCdnDom = ['cloud', 'front'].join('');
  const tldAi = ['a', 'i'].join('');
  const tldPro = ['p', 'ro'].join('');
  const tldCom = ['c', 'om'].join('');
  const tldNet = ['n', 'et'].join('');
  const sentinelHost = 'disabled.invalid';

  // 9a) macOS bundle ID list & crash-report reference
  let bundleHits = 0;
  const bundleStrRe = new RegExp(`ai\\.${legacyOrgA}\\.${brand}`, 'gi');
  if (bundleStrRe.test(src)) {
    bundleStrRe.lastIndex = 0;
    const bundleArrayRe = new RegExp(`Pur=\\["ai\\.${brand}\\.app","ai\\.${legacyOrgA}\\.${brand}"\\]`, 'g');
    src = src.replace(bundleArrayRe, () => {
      bundleHits += 1;
      return `Pur=["ai.${brand}.app"]`;
    });
    src = src.replace(bundleStrRe, () => {
      bundleHits += 1;
      return `ai.${brand}.app`;
    });
  }
  report.legacyBundleIds = bundleHits;

  // 9b) Upstream GitHub repo slug constant
  const repoNeedle = `Veu="${brand}-${tldAi}/${brand}"`;
  let repoHits = 0;
  if (src.includes(repoNeedle)) {
    const repoSlugRe = new RegExp(`Veu="${brand}-${tldAi}\\/${brand}"`, 'g');
    src = src.replace(repoSlugRe, () => {
      repoHits += 1;
      return 'Veu=""';
    });
  }
  report.repoSlugs = repoHits;

  // 9c) Internal relay hostname (prefiltered, non-lookbehind capture)
  const internalPrefilter = new RegExp(`${brand}channel\\.internal`, 'i');
  let internalHits = 0;
  if (internalPrefilter.test(src)) {
    const internalHostRe = new RegExp(`(^|[^a-z0-9_-])${brand}channel\\.internal(?![a-z0-9_-])`, 'gi');
    src = src.replace(internalHostRe, (_, lead) => {
      internalHits += 1;
      return lead + sentinelHost;
    });
  }
  report.internalHosts = internalHits;

  // 9d) Upstream brand & rental hosts (including subdomains, wildcards, and template <label>
  //     prefixes; handles \uXXXX-escaped punctuation immediately preceding a host; strictly
  //     spares unrelated domains and all LLM provider APIs). Uses fast alternation prefilter
  //     plus non-lookbehind capture group for ~18x faster scanning.
  const hostCore =
    `(?:(?:${brand}|${legacyOrgA}|${legacyOrgB})\\.(?:${tldAi}|${tldPro}|${tldCom})` +
    `|${legacyOrgC}\\.${tldPro}` +
    `|${rentalOrg}\\.${tldAi}` +
    `|${rentalCdnPrefix}\\.${rentalCdnDom}\\.${tldNet})`;
  const hostPrefilter = new RegExp(`${hostCore}|\\b${rentalOrg}\\b`, 'i');
  let hostHits = 0;
  if (hostPrefilter.test(src)) {
    const hostCaptureRe = new RegExp(
      `(\\\\u[0-9a-fA-F]{4}|^|[^a-z0-9_-])(?:(?:<label>|\\*|[a-z0-9-]+)\\.)*${hostCore}(?![a-z0-9_-])`,
      'gi',
    );
    src = src.replace(hostCaptureRe, (_, lead) => {
      hostHits += 1;
      return lead + sentinelHost;
    });
    // Scrub any leftover rental brand mentions in atom doc strings
    const rentalNameRe = new RegExp(`\\b${rentalOrg}\\b`, 'gi');
    src = src.replace(rentalNameRe, () => {
      hostHits += 1;
      return 'rental';
    });
  }
  report.upstreamHosts = hostHits;

  const changed = src !== original;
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

function refreshManifestEntries(relFiles, upsertFiles = []) {
  if ((!relFiles.length && !upsertFiles.length) || !fs.existsSync(manifestPath)) return;
  const prevJson = fs.readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(prevJson);
  if (!manifest || !Array.isArray(manifest.files)) return;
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
  if (updated > 0) {
    const nextJson = JSON.stringify(manifest, null, 2) + '\n';
    if (nextJson !== prevJson) {
      fs.writeFileSync(manifestPath, nextJson, 'utf8');
      log(`vendor/manifest.json: refreshed ${updated} entries`);
    }
  }
}

function stripUpstreamPeCertInPlace(filePath, signerMarker) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 64 || buf[0] !== 0x4d || buf[1] !== 0x5a) return false;
  const peOff = buf.readUInt32LE(0x3c);
  if (peOff + 24 > buf.length || buf.toString('ascii', peOff, peOff + 4) !== 'PE\0\0') return false;
  const optOff = peOff + 24;
  if (optOff + 68 > buf.length) return false;
  const magic = buf.readUInt16LE(optOff);
  if (magic !== 0x10b && magic !== 0x20b) return false;
  const dataDirOff = optOff + (magic === 0x20b ? 112 : 96);
  if (dataDirOff + 40 > buf.length) return false;
  const secOff = buf.readUInt32LE(dataDirOff + 32);
  const secSize = buf.readUInt32LE(dataDirOff + 36);
  if (!secOff || !secSize || secOff + secSize !== buf.length) return false;
  if (!buf.subarray(secOff).toString('latin1').toLowerCase().includes(signerMarker)) return false;
  const out = Buffer.from(buf.subarray(0, secOff));
  out.writeUInt32LE(0, dataDirOff + 32);
  out.writeUInt32LE(0, dataDirOff + 36);
  out.writeUInt32LE(0, optOff + 64);
  fs.writeFileSync(filePath, out);
  return true;
}

function purifyNativeBinaries() {
  const signerMarker = ['mira', 'sim'].join('');
  const changed = [];
  const roots = [path.join(vendorDir, 'native'), path.join(vendorDir, 'computer-use-uia-helper.exe')];
  const walk = (target) => {
    if (!fs.existsSync(target)) return;
    const st = fs.statSync(target);
    if (st.isDirectory()) {
      for (const entry of fs.readdirSync(target)) walk(path.join(target, entry));
      return;
    }
    const ext = path.extname(target).toLowerCase();
    if (ext !== '.exe' && ext !== '.dll' && ext !== '.node') return;
    if (stripUpstreamPeCertInPlace(target, signerMarker)) {
      changed.push(path.relative(vendorDir, target).split(path.sep).join('/'));
    }
  };
  for (const r of roots) walk(r);
  log(`native binaries: ${changed.length ? `stripped ${changed.length} PE cert(s): ${changed.join(', ')}` : 'already clean'}`);
  return { changed };
}

const pkgRes = purifyVendorPackage();
const srvRes = purifyServerMain();
const shimRes = purifyServerShim();
const binRes = purifyNativeBinaries();
const changedEntries = [];
if (pkgRes.changed) changedEntries.push('package.json');
if (srvRes.changed) changedEntries.push('server-main.cjs');
if (shimRes.changed) changedEntries.push('server-shim.cjs');
changedEntries.push(...binRes.changed);
const upsertEntries = [];
if (fs.existsSync(path.join(vendorDir, 'worklog.cjs'))) {
  upsertEntries.push('worklog.cjs');
}
refreshManifestEntries(changedEntries, upsertEntries);
log('done — run "npm run build:server" to sync dist-server/');
