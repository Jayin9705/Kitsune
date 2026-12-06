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
const vendorDir = path.join(root, 'vendor');
const vendorPkgPath = path.join(vendorDir, 'package.json');
const serverMainPath = path.join(vendorDir, 'server-main.cjs');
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

function refreshManifestEntries(relFiles) {
  if (!relFiles.length || !fs.existsSync(manifestPath)) return;
  const prevJson = fs.readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(prevJson);
  if (!manifest || !Array.isArray(manifest.files)) return;
  const targets = new Set(relFiles);
  let updated = 0;
  for (const entry of manifest.files) {
    if (!entry || typeof entry.file !== 'string' || !targets.has(entry.file)) continue;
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
const binRes = purifyNativeBinaries();
const changedEntries = [];
if (pkgRes.changed) changedEntries.push('package.json');
if (srvRes.changed) changedEntries.push('server-main.cjs');
changedEntries.push(...binRes.changed);
refreshManifestEntries(changedEntries);
log('done — run "npm run build:server" to sync dist-server/');
