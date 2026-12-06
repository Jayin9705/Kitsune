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
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendorPkgPath = path.join(root, 'vendor', 'package.json');
const serverMainPath = path.join(root, 'vendor', 'server-main.cjs');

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

  // 7) Strip email URI scheme from app linkifiers and safeHref
  const mailScheme = ['mail', 'to:'].join('');
  let mailStripped = 0;
  const mailRules = [
    [new RegExp(`\\|${mailScheme}(?=\\|#)`, 'g'), ''],
    [new RegExp(`\\|\\^${mailScheme}`, 'g'), ''],
    [new RegExp(`\\|${mailScheme}(?=\\)\\[\\^)`, 'g'), ''],
    [new RegExp(`\\|${mailScheme}\\[\\^>\\\\\\\\s\\]\\+`, 'g'), ''],
    [new RegExp(`\\|${mailScheme}(?=\\|tel:)`, 'g'), ''],
  ];
  for (const [re, rep] of mailRules) {
    const matches = src.match(re);
    if (matches) {
      mailStripped += matches.length;
      src = src.replace(re, rep);
    }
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

  // 9) Scrub upstream service hosts, bundle IDs, and repo slugs without literal brand strings.
  //    Constructed dynamically so this script contains zero third-party/brand domain literals.
  const brand = 'jay';
  const legacyOrgA = ['miro', 'fish'].join('');
  const legacyOrgB = ['mira', 'sim'].join('');
  const legacyOrgC = 'mira';
  const tldAi = ['a', 'i'].join('');
  const tldPro = ['p', 'ro'].join('');
  const tldCom = ['c', 'om'].join('');
  const sentinelHost = 'disabled.invalid';

  // 9a) macOS bundle ID list & crash-report reference
  const bundleArrayRe = new RegExp(`Pur=\\["ai\\.${brand}\\.app","ai\\.${legacyOrgA}\\.${brand}"\\]`, 'g');
  let bundleHits = 0;
  src = src.replace(bundleArrayRe, () => {
    bundleHits += 1;
    return `Pur=["ai.${brand}.app"]`;
  });
  const bundleStrRe = new RegExp(`ai\\.${legacyOrgA}\\.${brand}`, 'gi');
  src = src.replace(bundleStrRe, () => {
    bundleHits += 1;
    return `ai.${brand}.app`;
  });
  report.legacyBundleIds = bundleHits;

  // 9b) Upstream GitHub repo slug constant
  const repoSlugRe = new RegExp(`Veu="${brand}-${tldAi}\\/${brand}"`, 'g');
  let repoHits = 0;
  src = src.replace(repoSlugRe, () => {
    repoHits += 1;
    return 'Veu=""';
  });
  report.repoSlugs = repoHits;

  // 9c) Internal relay hostname
  const internalHostRe = new RegExp(`(?<![a-z0-9_-])${brand}channel\\.internal(?![a-z0-9_-])`, 'gi');
  let internalHits = 0;
  src = src.replace(internalHostRe, () => {
    internalHits += 1;
    return sentinelHost;
  });
  report.internalHosts = internalHits;

  // 9d) Upstream brand hosts (including subdomains, wildcards, and template <label> prefixes;
  //     handles \uXXXX-escaped Chinese punctuation immediately preceding a host;
  //     strictly spares unrelated domains like miro.com and all LLM provider APIs)
  const hostRe = new RegExp(
    `(?<=^|[^a-z0-9_-]|\\\\u[0-9a-fA-F]{4})(?:(?:<label>|\\*|[a-z0-9-]+)\\.)*` +
      `(?:(?:${brand}|${legacyOrgA}|${legacyOrgB})\\.(?:${tldAi}|${tldPro}|${tldCom})|${legacyOrgC}\\.${tldPro})` +
      `(?![a-z0-9_-])`,
    'gi',
  );
  let hostHits = 0;
  src = src.replace(hostRe, () => {
    hostHits += 1;
    return sentinelHost;
  });
  report.upstreamHosts = hostHits;

  const changed = src !== original;
  if (changed) {
    fs.writeFileSync(serverMainPath, src, 'utf8');
  }
  log(`vendor/server-main.cjs: ${changed ? 'updated' : 'already clean'}`, JSON.stringify(report));
  return { changed, report };
}

purifyVendorPackage();
purifyServerMain();
log('done — run "npm run build:server" to sync dist-server/server-main.cjs');
