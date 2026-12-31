// Reproducible, idempotent purification script for vendor/renderer/**.
// Strips cloud spaces, leaderboard, inbox chrome, purchase/billing/Plus/redeem/campaign UI,
// remote content/docs fetches, external brand domains/emails, and updates integrity.json.
//
// Usage: node scripts/purify-renderer.mjs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendorDir = process.env.KITSUNE_VENDOR_DIR
  ? path.resolve(process.env.KITSUNE_VENDOR_DIR)
  : path.join(root, 'vendor');
const rendererDir = path.join(vendorDir, 'renderer');
const assetsDir = path.join(rendererDir, 'assets');
const verifyAll = process.argv.includes('--verify');
const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const rootPkgVersion =
  typeof rootPkg?.version === 'string' && rootPkg.version.trim() ? rootPkg.version.trim() : null;
if (!rootPkgVersion) {
  throw new Error('[purify-renderer] Missing version in root package.json');
}

const stats = { filesChanged: 0, patchesApplied: 0, patchesAlready: 0 };
const changedFiles = new Set();

function patchOnce(src, file, { label, find, replace, already }) {
  const isReg = find instanceof RegExp;
  const matched = isReg ? find.test(src) : src.includes(find);
  if (isReg) find.lastIndex = 0;

  if (matched) {
    const next = isReg ? src.replace(find, replace) : src.replace(find, replace);
    if (next !== src) {
      stats.patchesApplied += 1;
      return next;
    }
    stats.patchesAlready += 1;
    return src;
  }

  const ok =
    typeof already === 'function'
      ? already(src)
      : already instanceof RegExp
        ? already.test(src)
        : typeof already === 'string'
          ? src.includes(already)
          : false;
  if (ok) {
    stats.patchesAlready += 1;
    return src;
  }
  throw new Error(`[purify-renderer] Anchor not found in ${file} (${label})`);
}

function patchUnique(src, file, { label, find, replace, already }) {
  if (typeof find !== 'string' || typeof replace !== 'string') {
    throw new Error(`[purify-renderer] patchUnique requires string find/replace (${label})`);
  }
  const firstIdx = src.indexOf(find);
  if (firstIdx !== -1) {
    if (src.indexOf(find, firstIdx + 1) !== -1) {
      throw new Error(`[purify-renderer] Anchor matched multiple times in ${file} (${label})`);
    }
    const next = src.slice(0, firstIdx) + replace + src.slice(firstIdx + find.length);
    if (next !== src) {
      stats.patchesApplied += 1;
      return next;
    }
    stats.patchesAlready += 1;
    return src;
  }

  const ok =
    typeof already === 'function'
      ? already(src)
      : already instanceof RegExp
        ? already.test(src)
        : typeof already === 'string'
          ? src.includes(already)
          : false;
  if (ok) {
    stats.patchesAlready += 1;
    return src;
  }
  throw new Error(`[purify-renderer] Anchor not found in ${file} (${label})`);
}

function findBalancedEnd(str, openIdx, openCh, closeCh) {
  let depth = 0;
  let inStr = null;
  let esc = false;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = ch;
      continue;
    }
    if (ch === openCh) depth += 1;
    else if (ch === closeCh) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function replaceBalancedLiteral(src, file, { label, prefix, openCh, closeCh, replacement }) {
  const idx = src.indexOf(prefix);
  if (idx === -1) {
    throw new Error(`[purify-renderer] Prefix not found in ${file} (${label})`);
  }
  const openIdx = idx + prefix.length - 1;
  if (src[openIdx] !== openCh) {
    throw new Error(`[purify-renderer] Expected '${openCh}' at ${label} in ${file}`);
  }
  const endIdx = findBalancedEnd(src, openIdx, openCh, closeCh);
  if (endIdx === -1) {
    throw new Error(`[purify-renderer] Unbalanced '${openCh}...${closeCh}' at ${label} in ${file}`);
  }
  const current = src.slice(openIdx, endIdx + 1);
  if (current === replacement) {
    stats.patchesAlready += 1;
    return src;
  }
  stats.patchesApplied += 1;
  return src.slice(0, openIdx) + replacement + src.slice(endIdx + 1);
}

function replaceAllBalancedAfterKey(src, file, { label, keyPrefix, openCh, closeCh, replacement, expectedMin = 1 }) {
  let out = src;
  let cursor = 0;
  let seen = 0;
  let changed = 0;
  while (true) {
    const idx = out.indexOf(keyPrefix, cursor);
    if (idx === -1) break;
    const openIdx = idx + keyPrefix.length - 1;
    if (out[openIdx] !== openCh) {
      cursor = idx + keyPrefix.length;
      continue;
    }
    const endIdx = findBalancedEnd(out, openIdx, openCh, closeCh);
    if (endIdx === -1) {
      throw new Error(`[purify-renderer] Unbalanced block for ${label} in ${file}`);
    }
    seen += 1;
    const current = out.slice(openIdx, endIdx + 1);
    if (current !== replacement) {
      out = out.slice(0, openIdx) + replacement + out.slice(endIdx + 1);
      changed += 1;
      cursor = openIdx + replacement.length;
    } else {
      cursor = endIdx + 1;
    }
  }
  if (seen < expectedMin) {
    throw new Error(`[purify-renderer] Expected >=${expectedMin} blocks for ${label} in ${file}, found ${seen}`);
  }
  if (changed > 0) stats.patchesApplied += 1;
  else stats.patchesAlready += 1;
  return out;
}

function deleteFunctionByPrefix(src, file, { label, prefix, already }) {
  const startIdx = src.indexOf(prefix);
  if (startIdx !== -1) {
    const braceOpen = src.indexOf('{', startIdx + prefix.length - 1);
    if (braceOpen === -1) {
      throw new Error(`[purify-renderer] Opening '{' not found for ${label} in ${file}`);
    }
    const braceEnd = findBalancedEnd(src, braceOpen, '{', '}');
    if (braceEnd === -1) {
      throw new Error(`[purify-renderer] Unbalanced '{...}' for ${label} in ${file}`);
    }
    stats.patchesApplied += 1;
    return src.slice(0, startIdx) + src.slice(braceEnd + 1);
  }
  const ok =
    typeof already === 'function'
      ? already(src)
      : already instanceof RegExp
        ? already.test(src)
        : typeof already === 'string'
          ? src.includes(already)
          : false;
  if (ok) {
    stats.patchesAlready += 1;
    return src;
  }
  throw new Error(`[purify-renderer] Function anchor not found in ${file} (${label})`);
}

function deleteRange(src, file, { label, startMarkers, endMarker, replaceWith = '', already }) {
  const markers = Array.isArray(startMarkers) ? startMarkers : [startMarkers];
  for (const sm of markers) {
    const sIdx = src.indexOf(sm);
    if (sIdx === -1) continue;
    const eIdx = src.indexOf(endMarker, sIdx + sm.length);
    if (eIdx === -1) {
      throw new Error(`[purify-renderer] End marker not found for ${label} in ${file}`);
    }
    stats.patchesApplied += 1;
    return src.slice(0, sIdx) + replaceWith + src.slice(eIdx);
  }
  const ok =
    typeof already === 'function'
      ? already(src)
      : already instanceof RegExp
        ? already.test(src)
        : typeof already === 'string'
          ? src.includes(already)
          : false;
  if (ok) {
    stats.patchesAlready += 1;
    return src;
  }
  throw new Error(`[purify-renderer] Start marker not found in ${file} (${label})`);
}

function deleteI18nEntries(src, file, { label, exact = [], prefixes = [], exclude = [] }) {
  const exactSet = new Set(exact);
  const excludeSet = new Set(exclude);
  const shouldDelete = (key) => {
    if (excludeSet.has(key)) return false;
    if (exactSet.has(key)) return true;
    return prefixes.some((p) => key.startsWith(p));
  };
  const keyRe = /([{,\s])"([^"\\]+)":(["`])/g;
  const chunks = [];
  let last = 0;
  let deleted = 0;
  let m;
  while ((m = keyRe.exec(src)) !== null) {
    const key = m[2];
    if (!shouldDelete(key)) continue;
    const quote = m[3];
    const keyStart = m.index + 1;
    const valStart = m.index + m[0].length - 1;
    let i = valStart + 1;
    let esc = false;
    let closed = false;
    while (i < src.length) {
      const ch = src[i];
      if (esc) {
        esc = false;
      } else if (ch === '\\') {
        esc = true;
      } else if (ch === quote) {
        closed = true;
        break;
      }
      i += 1;
    }
    if (!closed) {
      throw new Error(`[purify-renderer] Unterminated string for i18n key "${key}" in ${file} (${label})`);
    }
    let j = i + 1;
    while (j < src.length && (src[j] === ' ' || src[j] === '\t' || src[j] === '\r' || src[j] === '\n')) j += 1;
    const nextCh = src[j];
    if (nextCh !== ',' && nextCh !== '}') continue;

    chunks.push(src.slice(last, keyStart));
    if (nextCh === ',') {
      last = j + 1;
      keyRe.lastIndex = j;
    } else {
      // Last property in object: trim the preceding comma from what was already emitted.
      while (chunks.length > 0) {
        const tail = chunks[chunks.length - 1];
        const trimmed = tail.replace(/[\s]+$/, '');
        if (trimmed.length === 0) {
          chunks.pop();
          continue;
        }
        if (trimmed.endsWith(',')) {
          chunks[chunks.length - 1] = trimmed.slice(0, -1);
        }
        break;
      }
      last = i + 1;
      keyRe.lastIndex = last;
    }
    deleted += 1;
  }
  if (deleted === 0) {
    stats.patchesAlready += 1;
    return src;
  }
  chunks.push(src.slice(last));
  stats.patchesApplied += 1;
  return chunks.join('');
}

function editFile(relPath, transform) {
  const fullPath = path.join(rendererDir, relPath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`[purify-renderer] Missing file: ${relPath}`);
  }
  const before = fs.readFileSync(fullPath, 'utf8');
  const after = transform(before, relPath);
  if (after !== before) {
    fs.writeFileSync(fullPath, after, 'utf8');
    stats.filesChanged += 1;
    changedFiles.add(relPath);
    console.log(`[purify-renderer] patched ${relPath}`);
  } else {
    console.log(`[purify-renderer] unchanged ${relPath}`);
  }
}

// ---------------------------------------------------------------------------
// 1. HTML CSP & Titles (index.html, screenshot.html)
// ---------------------------------------------------------------------------
const SAFE_CSP_TOKEN =
  /^(?:'self'|'unsafe-inline'|'wasm-unsafe-eval'|'sha256-[A-Za-z0-9+/=]+'|data:|blob:|jay-media:|(?:http|ws):\/\/(?:127\.0\.0\.1|localhost):\*)$/;

function rewriteCspHtml(html, relPath, newTitle) {
  let out = patchOnce(html, relPath, {
    label: 'local-only CSP',
    find: /(<meta\s+http-equiv="Content-Security-Policy"\s+content=")([^"]+)("\s*\/>)/,
    replace: (_, pre, content, post) => {
      const cleaned = content
        .split(';')
        .map((dir) => dir.trim())
        .filter(Boolean)
        .map((dir) => {
          const parts = dir.split(/\s+/);
          const name = parts[0];
          const kept = parts.slice(1).filter((tok) => SAFE_CSP_TOKEN.test(tok));
          return [name, ...(kept.length ? kept : ["'self'"])].join(' ');
        })
        .join('; ');
      return `${pre}${cleaned}${post}`;
    },
    already: (s) => /<meta\s+http-equiv="Content-Security-Policy"/.test(s),
  });
  if (newTitle) {
    out = patchOnce(out, relPath, {
      label: 'HTML title',
      find: /<title>[^<]*<\/title>/,
      replace: `<title>${newTitle}</title>`,
      already: `<title>${newTitle}</title>`,
    });
  }
  return out;
}

editFile('index.html', (s, f) => rewriteCspHtml(s, f, null));
editFile('screenshot.html', (s, f) => rewriteCspHtml(s, f, 'Kitsune Screenshot'));

// ---------------------------------------------------------------------------
// 2. desktop-app-CxaLn7oG.js
//    (Cloud spaces, leaderboard polling & search, inbox beside layer, campaigns,
//     forced-update overlay, analytics sync, external docs/changelog links)
// ---------------------------------------------------------------------------
const PURGED_SEARCH_IDS = new Set([
  'traffic.leaderboardSync',
  'labs.leaderboard',
  'space.general',
  'space.members',
  'space.invite',
  'space.credit',
  'space.apps',
  'space.environment',
  'space.plus',
  'space.net',
  'space.load',
  'space.log',
  'space.vault',
  'network.remote',
  'system.shareLinks',
  'system.analytics',
  'system.updateChannel',
  'git-connections',
  'connector-accounts',
  'aws-connection',
  'lark-connection',
  'account.identity',
  'account.signOut',
  'account.privacy',
  'privacy.blocked',
  'privacy.delete',
  'quota.sources',
  'account.credit',
  'account.seats',
  'account.plans',
  'account.redeem',
  'appearance.turnIsland',
]);

const PURGED_LEDGER_ALIASES = new Set([
  '排行榜',
  'leaderboard',
  '排行',
  '榜单',
  'ランキング',
  'リーダーボード',
  '云空间',
  'クラウドスペース',
]);

function filterSettingsSearchArray(src, relPath) {
  const marker = 'const th=[';
  const start = src.indexOf(marker);
  if (start === -1) throw new Error(`[purify-renderer] const th=[ not found in ${relPath}`);
  const openIdx = start + marker.length - 1;
  const endIdx = findBalancedEnd(src, openIdx, '[', ']');
  if (endIdx === -1) throw new Error(`[purify-renderer] Unbalanced const th=[ in ${relPath}`);

  const inner = src.slice(openIdx + 1, endIdx);
  const items = [];
  let depth = 0;
  let inStr = null;
  let esc = false;
  let itemStart = -1;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = ch;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) itemStart = i;
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0 && itemStart >= 0) {
        items.push(inner.slice(itemStart, i + 1));
        itemStart = -1;
      }
    }
  }

  const kept = [];
  for (let raw of items) {
    const id = raw.match(/id:"([^"]+)"/)?.[1];
    if (id && PURGED_SEARCH_IDS.has(id)) continue;
    if (id === 'traffic.ledger') {
      raw = raw.replace(/alias:\[([^\]]*)\]/, (_, list) => {
        const filtered = list
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
          .filter((tok) => {
            const val = tok.replace(/^"|"$/g, '');
            return !PURGED_LEDGER_ALIASES.has(val.toLowerCase()) && !PURGED_LEDGER_ALIASES.has(val);
          });
        return `alias:[${filtered.join(',')}]`;
      });
    }
    kept.push(raw);
  }

  const rebuilt = `[${kept.join(',')}]`;
  const current = src.slice(openIdx, endIdx + 1);
  if (rebuilt === current) {
    stats.patchesAlready += 1;
    return src;
  }
  stats.patchesApplied += 1;
  return src.slice(0, openIdx) + rebuilt + src.slice(endIdx + 1);
}

editFile('assets/desktop-app-CxaLn7oG.js', (s, f) => {
  // Inbox beside layer iR + lR
  s = patchOnce(s, f, {
    label: 'stub iR beside inbox',
    find: 'function iR(){const{nav:e,store:n}=ue()',
    replace: 'function iR(){return null;const{nav:e,store:n}=ue()',
    already: 'function iR(){return null;',
  });
  s = patchOnce(s, f, {
    label: 'guard lR inbox branch',
    find: 'e.kind==="inbox"?t.jsx("div",{className:"mx-beside-layer","data-mx-layer":"inbox","data-mx-layer-id":"inbox",children:t.jsx(iR,{})}):',
    replace: 'e.kind==="inbox"?null:',
    already: 'e.kind==="inbox"?null:',
  });

  // Embed external origin cf / NX / SX
  s = patchOnce(s, f, {
    label: 'neutralize cf/NX/SX embed helper',
    find: /const cf="https:\/\/[^"]+";function NX\(e,n,s,a=\{\}\)\{[\s\S]*?\}function SX\(e\)\{[\s\S]*?\}(?=const CX=)/,
    replace: 'const cf="";function NX(){return""}function SX(){return""}',
    already: 'const cf="";function NX(){return""}function SX(){return""}',
  });

  // Campaign rail door l6 & dialog loader Ry
  s = patchOnce(s, f, {
    label: 'stub l6 campaign rail door',
    find: 'function l6({client:e,t:n}){const s=s6(e,n)',
    replace: 'function l6({client:e,t:n}){return null;const s=s6(e,n)',
    already: 'function l6({client:e,t:n}){return null;',
  });
  s = patchOnce(s, f, {
    label: 'stub Ry campaign dialog loader',
    find: 'function Ry({client:e,t:n}){const[s]=u.useState',
    replace: 'function Ry({client:e,t:n}){return null;const[s]=u.useState',
    already: 'function Ry({client:e,t:n}){return null;',
  });

  // Cloud space i18n copy (ja, zh, en)
  s = patchOnce(s, f, {
    label: 'scrub add.cloud.none/full (ja)',
    find: /"add\.cloud\.none":"[^"]+","add\.cloud\.full":"[^"]+","add\.cloud\.buy":"クラウドスペースを購入"/,
    replace: '"add.cloud.none":"","add.cloud.full":"","add.cloud.buy":""',
    already: '"add.cloud.none":"","add.cloud.full":"","add.cloud.buy":""',
  });
  s = patchOnce(s, f, {
    label: 'scrub add.cloud.none/full (zh)',
    find: /"add\.cloud\.none":"[^"]+","add\.cloud\.full":"[^"]+","add\.cloud\.buy":"购买云空间"/,
    replace: '"add.cloud.none":"","add.cloud.full":"","add.cloud.buy":""',
    already: '"add.cloud.none":"","add.cloud.full":"","add.cloud.buy":""',
  });
  s = patchOnce(s, f, {
    label: 'scrub add.cloud.none/full (en)',
    find: /"add\.cloud\.none":"[^"]+","add\.cloud\.full":"[^"]+","add\.cloud\.buy":"Buy a cloud space"/,
    replace: '"add.cloud.none":"","add.cloud.full":"","add.cloud.buy":""',
    already: '"add.cloud.none":"","add.cloud.full":"","add.cloud.buy":""',
  });

  // First-run cloud wizard H6
  s = patchOnce(s, f, {
    label: 'stub H6 first-run cloud wizard',
    find: 'function H6({client:e,t:n,locale:s,toast:a,onDone:o,setEndpoint:r}){const i=fa(e)?.login??null',
    replace: 'function H6({client:e,t:n,locale:s,toast:a,onDone:o,setEndpoint:r}){return null;const i=fa(e)?.login??null',
    already: 'function H6({client:e,t:n,locale:s,toast:a,onDone:o,setEndpoint:r}){return null;',
  });

  // Cloud & forced-update overlays (dW, EW, AW, KW, XW, aB, nq) + eq download URL
  for (const [fn, bodyStart] of [
    ['function dW({client:e,t:n}){', 'const{endpoint:s}=Xe()'],
    ['function EW({client:e,t:n}){', 'const{endpoint:s}=Xe()'],
    ['function AW({client:e,t:n}){', 'const{endpoint:s}=Xe()'],
    ['function KW({client:e,t:n}){', 'const{endpoint:s}=Xe()'],
    ['function XW({t:e}){', 'const{personal:n'],
    ['function aB({client:e,t:n}){', 'const{endpoint:s}=Xe()'],
    ['function nq({client:e}){', 'const n=D(b=>b.locale)'],
  ]) {
    s = patchOnce(s, f, {
      label: `stub overlay ${fn}`,
      find: fn + bodyStart,
      replace: `${fn}return null;${bodyStart}`,
      already: `${fn}return null;`,
    });
  }
  s = patchOnce(s, f, {
    label: 'clear eq download URL',
    find: /const eq="https:\/\/[^"]+",Rd=/,
    replace: 'const eq="",Rd=',
    already: 'const eq="",Rd=',
  });

  // Help menu Gq: remove external docs quickstart entry
  s = patchOnce(s, f, {
    label: 'remove help:docs external link in Gq',
    find: /function Gq\(\{client:e,t:n,close:s\}\)\{return\[\{key:"help:docs"[\s\S]*?,\.\.\.Xt\("tips\.open"\)/,
    replace: 'function Gq({client:e,t:n,close:s}){return[...Xt("tips.open")',
    already: 'function Gq({client:e,t:n,close:s}){return[...Xt("tips.open")',
  });

  // Background leaderboard sync wK
  s = patchOnce(s, f, {
    label: 'stub wK leaderboard sync timer',
    find: 'function wK(e,n){const s=Lk(e?n:null)',
    replace: 'function wK(e,n){return;const s=Lk(e?n:null)',
    already: 'function wK(e,n){return;',
  });

  // Publish handle address display
  s = patchOnce(s, f, {
    label: 'scrub publish handle receipt address',
    find: /replace\("\{address\}",`[^`]+\/@\$\{j\}`\)/,
    replace: 'replace("{address}",`@${j}`)',
    already: 'replace("{address}",`@${j}`)',
  });
  s = patchOnce(s, f, {
    label: 'scrub publish handle prefix',
    find: /className:"shrink-0 font-mono text-\[13px\] text-fg-4",children:"[^"]+\/@"/,
    replace: 'className:"shrink-0 font-mono text-[13px] text-fg-4",children:"@"',
    already: 'className:"shrink-0 font-mono text-[13px] text-fg-4",children:"@"',
  });

  // Add Space modal L7: disable cloud buy handler & cloud pick card
  s = patchOnce(s, f, {
    label: 'disable L7 buy cloud action',
    find: 'N=()=>{H("machine.add.step",{step:"buy"}),Nm(i,E7),d(m("add.cloud.buyOpened")),n()}',
    replace: 'N=()=>{n()}',
    already: 'w=h!==null&&h.left===0,N=()=>{n()}',
  });
  s = patchOnce(s, f, {
    label: 'hide L7 cloud card',
    find: 'children:[a&&t.jsx(ki,{kind:"cloud",',
    replace: 'children:[!1&&t.jsx(ki,{kind:"cloud",',
    already: 'children:[!1&&t.jsx(ki,{kind:"cloud",',
  });

  // WV space switcher: force J=!1, Ae=!1, strip attach/members/credit from ln, Co=null, O7 cloudEnabled:!1
  s = patchOnce(s, f, {
    label: 'force WV J=!1 (cloudEnabled)',
    find: ',J=B&&z.enabled===!0,ke=B7(',
    replace: ',J=!1,ke=B7(',
    already: ',J=!1,ke=B7(',
  });
  s = patchOnce(s, f, {
    label: 'force WV Ae=!1 (attachAllowed)',
    find: ',Ae=q?.canAttach===!0,We=e8(',
    replace: ',Ae=!1,We=e8(',
    already: ',Ae=!1,We=e8(',
  });
  s = patchOnce(s, f, {
    label: 'strip attach/members/credit from space menu ln & disable Co newCloud',
    find: /ln=u\.useMemo\(\(\)=>\{const W=mt=>\(\)=>\{Ze\.setOpen\(!1\),Ue\.openSpace\("current",mt\)\},me=Je\+Ee,Ke=\[\];return yt&&Ke\.push\(\{key:"attach"[\s\S]*?Co=u\.useMemo\(\(\)=>yt\?\{key:"newCloud"[\s\S]*?:null,\[yt,p\]\)/,
    replace:
      'ln=u.useMemo(()=>{const W=mt=>()=>{Ze.setOpen(!1),Ue.openSpace("current",mt)};return[{key:"settings",label:p("menu.spaceSettings"),onOpen:W("general")}]},[p]),Co=null',
    already: (s) =>
      s.includes('onOpen:W("general")}]},[p]),Co=null') ||
      s.includes('/*kitsune-no-collab-space-menu-v1*/'),
  });
  s = patchOnce(s, f, {
    label: 'force O7 cloudEnabled:!1,attachAllowed:!1',
    find: 't.jsx(O7,{open:lt!==!1,...lt==="cloud"?{start:"cloud"}:{},onClose:()=>st(!1),seats:q,cloudEnabled:J,attachAllowed:Ae,',
    replace: 't.jsx(O7,{open:lt!==!1,onClose:()=>st(!1),seats:q,cloudEnabled:!1,attachAllowed:!1,',
    already: 't.jsx(O7,{open:lt!==!1,onClose:()=>st(!1),seats:q,cloudEnabled:!1,attachAllowed:!1,',
  });

  // Version changelog external URL Hn
  s = patchOnce(s, f, {
    label: 'disable Hn changelog external link',
    find: /Hn=\(\)=>\{const Rt=`https:\/\/[\s\S]*?H\("update\.notes\.open",\{version:yt\|\|""\}\),At\?s\.openExternal\(Rt\):e\.post\(\{type:"openExternal",url:Rt\}\)\}/,
    replace: 'Hn=()=>{}',
    already: 'yt=q0(g,a)??a,Hn=()=>{},kt=',
  });

  // Japanese search index map: strip leaderboard entries & ledger leaderboard/cloud aliases
  s = patchOnce(s, f, {
    label: 'remove ja traffic.leaderboardSync & labs.leaderboard map entries',
    find: /"traffic\.leaderboardSync":\{[^}]+\},"traffic\.ledger":\{alias:\[[^\]]+\]\}/,
    replace:
      '"traffic.ledger":{alias:["トラフィック","使用量","トークン","コスト","費用","エクスポート","アカウント","自分のアカウント","モデル","利用枠"]}',
    already: '"traffic.ledger":{alias:["トラフィック","使用量","トークン","コスト","費用","エクスポート","アカウント","自分のアカウント","モデル","利用枠"]}',
  });
  s = patchOnce(s, f, {
    label: 'remove ja labs.leaderboard map entry',
    find: /,"labs\.leaderboard":\{[^}]+\}/,
    replace: '',
    already: (x) => !x.includes('"labs.leaderboard":{'),
  });

  // Settings search index array th
  s = filterSettingsSearchArray(s, f);

  // Publish Plus notice button
  s = patchOnce(s, f, {
    label: 'hide publish-notice plus banner',
    find: 'children:[J&&t.jsxs("button",{type:"button",onClick:()=>{Rn.closeLauncher(),cr("publish","publish")},',
    replace: 'children:[!1&&t.jsxs("button",{type:"button",onClick:()=>{Rn.closeLauncher(),cr("publish","publish")},',
    already: 'children:[!1&&t.jsxs("button",{type:"button",onClick:()=>{Rn.closeLauncher(),cr("publish","publish")},',
  });

  // Analytics preference sync jM
  s = patchOnce(s, f, {
    label: 'disable jM analytics sync effect',
    find: 'u.useEffect(()=>{if(!(!e||!n))return jM(n,sX(e),{analyticsNow:()=>SM(),setAnalytics:s=>{NM(s),e.post({type:"setAnalyticsEnabled",enabled:s})},',
    replace: 'u.useEffect(()=>{return;if(!(!e||!n))return jM(n,sX(e),{analyticsNow:()=>SM(),setAnalytics:s=>{NM(s),e.post({type:"setAnalyticsEnabled",enabled:s})},',
    already: 'u.useEffect(()=>{return;if(!(!e||!n))return jM(',
  });

  // Register desktop shell openUrl capability in local mode too so backend openExternal
  // frames route directly to Electron's native shell.openExternal (Win32 ShellExecuteExW)
  // instead of falling back to a subprocess URL opener.
  s = patchOnce(s, f, {
    label: 'enable uz desktop shellRegister openUrl in local mode',
    find: 'fz(r,n.mode==="remote"),uz(r,n.mode==="remote",u.useMemo(()=>pz(',
    replace: 'fz(r,n.mode==="remote"),uz(r,!0,u.useMemo(()=>pz(',
    already: 'fz(r,n.mode==="remote"),uz(r,!0,u.useMemo(()=>pz(',
  });

  // v1.2.1 prune #3: Right-rail Mini-Apps button + dangling divider (M_) & FJ apps flag
  s = patchUnique(s, f, {
    label: 'v121 stub M_ right-rail mini-apps divider and launcher',
    find: 'function M_(){return Gs(n=>n.state!==null)?t.jsxs(t.Fragment,{children:[t.jsx("span",{className:"mx-side-rule","aria-hidden":!0}),t.jsx("div",{className:"mx-side-apps",children:t.jsx($2,{vertical:!0,max:5})})]}):null}',
    replace: 'function M_(){return null}',
    already: 'function M_(){return null}',
  });
  s = patchUnique(s, f, {
    label: 'v121 force FJ apps stage flag to false',
    find: 'function FJ(e){const n=dc(e),s=zc(n||!e?null:e),a=Yf(),o=a?.entry??null,r=qm(a?.deps.local??null,o?.kind==="local");return e?{extensions:la("extensions",n,s),apps:!!o&&jp(o,r)&&la("apps",n,s)}:{extensions:!1,apps:!1}}',
    replace:
      'function FJ(e){const n=dc(e),s=zc(n||!e?null:e),a=Yf(),o=a?.entry??null,r=qm(a?.deps.local??null,o?.kind==="local");return e?{extensions:la("extensions",n,s),apps:!1}:{extensions:!1,apps:!1}}',
    already:
      'function FJ(e){const n=dc(e),s=zc(n||!e?null:e),a=Yf(),o=a?.entry??null,r=qm(a?.deps.local??null,o?.kind==="local");return e?{extensions:la("extensions",n,s),apps:!1}:{extensions:!1,apps:!1}}',
  });

  // v1.2.1 prune #7: Turn Island (灵动岛) toggle, IPC hook, JA search alias & background WS watchers
  s = patchUnique(s, f, {
    label: 'v121 stub nH turn island geometry probe',
    find: 'function nH(){if(Md||!At)return;const e=U();e.getTurnIsland',
    replace: 'function nH(){return;if(Md||!At)return;const e=U();e.getTurnIsland',
    already: 'function nH(){return;',
  });
  s = patchUnique(s, f, {
    label: 'v121 stub sH turn island background watcher',
    find: 'function sH(e,n,s){u.useEffect(()=>{nH()},[]);const a=D(i=>i.relay?.login?.userId??null)',
    replace: 'function sH(e,n,s){return;u.useEffect(()=>{nH()},[]);const a=D(i=>i.relay?.login?.userId??null)',
    already: 'function sH(e,n,s){return;',
  });
  s = patchUnique(s, f, {
    label: 'v121 noop Iq turn island IPC effect preserving hook order',
    find: '[te,Q]=u.useState(null);u.useEffect(()=>{const F=window.jay;if(!F)return;let L=!0;F.getTurnIslandEnabled?.().then(ee=>{L&&Q(ee)});const X=F.onTurnIslandEnabled?.(ee=>Q(ee));return()=>{L=!1,X?.()}},[]);const[G,J]=u.useState(null);',
    replace: '[te,Q]=u.useState(null);u.useEffect(()=>{},[]);const[G,J]=u.useState(null);',
    already: '[te,Q]=u.useState(null);u.useEffect(()=>{},[]);const[G,J]=u.useState(null);',
  });
  s = patchUnique(s, f, {
    label: 'v121 hide Iq turn island toggle row while keeping Ae divider',
    find: 'Z=t.jsxs(Ut,{page:n,label:e("appearance.turnIsland"),anchor:"appearance.turnIsland",children:[t.jsx(rt,{selected:te===!0,onClick:()=>{window.jay?.setTurnIslandEnabled?.(!0)},children:e("appearance.turnIsland.show")}),t.jsx(rt,{selected:te===!1,onClick:()=>{window.jay?.setTurnIslandEnabled?.(!1)},children:e("appearance.turnIsland.hide")})]}),Le=window.jay?.getNotificationSound&&',
    replace: 'Z=null,Le=window.jay?.getNotificationSound&&',
    already: 'Z=null,Le=window.jay?.getNotificationSound&&',
  });
  s = patchUnique(s, f, {
    label: 'v121 strip ja appearance.turnIsland search alias',
    find: '"appearance.shell":{alias:["モダン","クラシック","新しいインターフェース","切り替え","チャット","メッセージ"]},"appearance.turnIsland":{alias:["アイランド","フローティング","上部"]},"appearance.notifySound":{',
    replace:
      '"appearance.shell":{alias:["モダン","クラシック","新しいインターフェース","切り替え","チャット","メッセージ"]},"appearance.notifySound":{',
    already:
      '"appearance.shell":{alias:["モダン","クラシック","新しいインターフェース","切り替え","チャット","メッセージ"]},"appearance.notifySound":{',
  });

  // External community invite URL, feedback community links, and rental claim dialog
  s = patchOnce(s, f, {
    label: 'clear external community invite URL nz',
    find: /const nz=\{discord:"https:\/\/[^"]+"\},sz=/,
    replace: 'const nz={discord:""},sz=',
    already: 'const nz={discord:""},sz=',
  });
  s = patchOnce(s, f, {
    label: 'stub $K feedback community links',
    find: 'function $K({client:e,t:n,locale:s,qrImage:a,from:o}){const[r,i]=u.useState(!1)',
    replace: 'function $K({client:e,t:n,locale:s,qrImage:a,from:o}){return null;const[r,i]=u.useState(!1)',
    already: 'function $K({client:e,t:n,locale:s,qrImage:a,from:o}){return null;',
  });
  s = patchOnce(s, f, {
    label: 'stub YK rental claim dialog',
    find: 'function YK({link:e,client:n,inSpace:s,onClose:a}){const o=D(p=>p.locale)',
    replace: 'function YK({link:e,client:n,inSpace:s,onClose:a}){return null;const o=D(p=>p.locale)',
    already: 'function YK({link:e,client:n,inSpace:s,onClose:a}){return null;',
  });
  s = patchOnce(s, f, {
    label: 'neutralize rental.claim command registration',
    find: /Fe\("rental\.claim","[^"]+",T=>\{const A=QK\(T\);return A\?\(w\(A\),\{text:"open"\}\):\{ok:!1,text:"bad seed"\}\}\)/,
    replace: 'Fe("rental.claim","Disabled in local mode",()=>({ok:!1,text:"disabled"}))',
    already: 'Fe("rental.claim","Disabled in local mode",()=>({ok:!1,text:"disabled"}))',
  });

  // Physically delete unused platform sign-in card component E1, help.appealSignIn JSX, and env.signedOut refs/keys
  // (Keep built-in social-data / 全网数据 plugin intact.)
  s = deleteFunctionByPrefix(s, f, {
    label: 'delete E1 platform sign-in card/account menu declaration',
    prefix: 'function E1({client:e,t:n,onOpenConfig:s,rail:a=!1}){',
    already: (x) => !x.includes('function E1('),
  });
  s = patchOnce(s, f, {
    label: 'delete help.appealSignIn warning banner JSX',
    find: /,(?:!1&&)?ge&&!ne&&t\.jsx\("p",\{className:"rounded-md border border-\[var\(--edge-default\)\] bg-\[var\(--surface-2\)\] px-3 py-2 text-\[12px\] leading-relaxed text-\[var\(--th-warn\)\]",children:r\("help\.appealSignIn"\)\}\),/,
    replace: ',',
    already: (x) => !x.includes('help.appealSignIn'),
  });
  s = patchOnce(s, f, {
    label: 'drop env.signedOut ternary branches',
    find: /[er]==="signed-out"\?"env\.signedOut":"env\.unreachable"/g,
    replace: '"env.unreachable"',
    already: (x) => !x.includes('?"env.signedOut":'),
  });
  s = patchOnce(s, f, {
    label: 'replace remaining env.signedOut fallback with env.unreachable',
    find: '==="no-access"?"env.noAccess":"env.signedOut")',
    replace: '==="no-access"?"env.noAccess":"env.unreachable")',
    already: (x) => !x.includes('"env.signedOut")'),
  });
  s = deleteI18nEntries(s, f, {
    label: 'delete env.signedOut i18n keys',
    exact: ['env.signedOut'],
  });

  return s;
});

// ---------------------------------------------------------------------------
// 3. reading-zoom-qwdZ1T5c.js
//    (Desktop/mobile inbox/triage header buttons, gentle inbox banner, i18n)
// ---------------------------------------------------------------------------
editFile('assets/reading-zoom-qwdZ1T5c.js', (s, f) => {
  s = patchOnce(s, f, {
    label: 'stub NR desktop triage/inbox button',
    find: 'function NR({room:e,globalActive:s}){const{client:n,nav:a}=V()',
    replace: 'function NR({room:e,globalActive:s}){return null;const{client:n,nav:a}=V()',
    already: 'function NR({room:e,globalActive:s}){return null;',
  });
  s = patchOnce(s, f, {
    label: 'stub AR mobile triage/inbox button',
    find: 'function AR({room:e,globalActive:s}){const{client:n}=V()',
    replace: 'function AR({room:e,globalActive:s}){return null;const{client:n}=V()',
    already: 'function AR({room:e,globalActive:s}){return null;',
  });
  s = patchOnce(s, f, {
    label: 'hide XF gentle inbox banner',
    find: 'children:[o&&t.jsxs("div",{className:"mx-at-gentle-banner","data-mx-at-gentle-banner":""',
    replace: 'children:[!1&&t.jsxs("div",{className:"mx-at-gentle-banner","data-mx-at-gentle-banner":""',
    already: 'children:[!1&&t.jsxs("div",{className:"mx-at-gentle-banner","data-mx-at-gentle-banner":""',
  });
  s = patchOnce(s, f, {
    label: 'scrub err.fetch (zh)',
    find: /"err\.fetch":"那台电脑下载安装脚本失败。[^"]+"/,
    replace: '"err.fetch":"那台电脑下载安装脚本失败，请检查网络连接。"',
    already: '"err.fetch":"那台电脑下载安装脚本失败，请检查网络连接。"',
  });
  s = patchOnce(s, f, {
    label: 'scrub err.not-enabled (zh)',
    find: /"err\.not-enabled":"当前账号暂不支持将电脑设为协作空间[^"]+"/,
    replace: '"err.not-enabled":"本地版本未启用该功能。"',
    already: '"err.not-enabled":"本地版本未启用该功能。"',
  });
  s = patchOnce(s, f, {
    label: 'scrub err.fetch (en)',
    find: /"err\.fetch":"That computer couldn’t download the installer\.[^"]+"/,
    replace: '"err.fetch":"That computer could not download the installer. Check its network connection."',
    already: '"err.fetch":"That computer could not download the installer. Check its network connection."',
  });
  s = patchOnce(s, f, {
    label: 'scrub err.not-enabled (en)',
    find: /"err\.not-enabled":"This account can’t make computers collab spaces yet\.[^"]+"/,
    replace: '"err.not-enabled":"This feature is not enabled in the local build."',
    already: '"err.not-enabled":"This feature is not enabled in the local build."',
  });

  // v1.2.1 prune #1: Files/Docs row & card `...` menus — remove sendChat, share, copyLink
  s = patchUnique(s, f, {
    label: 'v121 remove sendChat, share, copyLink from Files row menu',
    find: 'children:i("l.row.download")}),t.jsx(te,{onSelect:()=>void kd(l,e.kind==="collection"?{kind:"collection",id:e.id}:{kind:"docs",docs:[{id:e.id}]}),children:r("docs.row.sendChat")}),e.kind!=="collection"&&t.jsx(te,{onSelect:()=>void mN(l,e.id,"list"),"data-mx-docs-row-share":"",children:r("docs.row.share")}),w&&e.kind!=="collection"&&t.jsx(te,{onSelect:()=>w({title:k,path:e.path,doc:e,from:"row"}),children:r("docs.menu.askAgent")}),t.jsx(te,{onSelect:()=>void hN(e.id),children:r("docs.row.copyLink")}),j&&t.jsx(te,',
    replace:
      'children:i("l.row.download")}),w&&e.kind!=="collection"&&t.jsx(te,{onSelect:()=>w({title:k,path:e.path,doc:e,from:"row"}),children:r("docs.menu.askAgent")}),j&&t.jsx(te,',
    already:
      'children:i("l.row.download")}),w&&e.kind!=="collection"&&t.jsx(te,{onSelect:()=>w({title:k,path:e.path,doc:e,from:"row"}),children:r("docs.menu.askAgent")}),j&&t.jsx(te,',
  });
  s = patchUnique(s, f, {
    label: 'v121 remove sendChat from secondary QD card menu',
    find: 'd.copy&&t.jsx(te,{onSelect:d.copy,children:l("app.copy")}),t.jsx(te,{onSelect:()=>void kd(o,{kind:"docs",docs:[{id:e.id}]}),children:r("docs.row.sendChat")}),d.hand&&t.jsx(te,',
    replace: 'd.copy&&t.jsx(te,{onSelect:d.copy,children:l("app.copy")}),d.hand&&t.jsx(te,',
    already: 'd.copy&&t.jsx(te,{onSelect:d.copy,children:l("app.copy")}),d.hand&&t.jsx(te,',
  });

  // v1.2.1 prune #2: Files member filter (`成员 >` + member submenu) & active people chip
  s = patchUnique(s, f, {
    label: 'v121 remove member filter submenu in uk',
    find: 'children:ta(b.agent)},b.agent))}),(e?.people.length??0)>0&&t.jsx(Xe,{label:o("l.person"),hint:r.people.length?String(r.people.length):void 0,children:e.people.slice(0,40).map(b=>t.jsx(we,{checked:r.people.includes(b.uid),hint:String(b.n),icon:t.jsx(To,{person:{userId:b.uid,label:b.name??b.uid},size:18}),onSelect:as(()=>y({people:Pn(r.people,b.uid)})),children:t.jsx(mk,{uid:b.uid,kept:b.name})},b.uid))}),l&&t.jsxs(t.Fragment,{children:[t.jsx(Ae,{}),',
    replace: 'children:ta(b.agent)},b.agent))}),l&&t.jsxs(t.Fragment,{children:[t.jsx(Ae,{}),',
    already: 'children:ta(b.agent)},b.agent))}),l&&t.jsxs(t.Fragment,{children:[t.jsx(Ae,{}),',
  });
  s = patchUnique(s, f, {
    label: 'v121 remove people active-filter chip in pD',
    find: '...n.agents.map(i=>({key:`a${i}`,label:ta(i),off:()=>o({agents:n.agents.filter(l=>l!==i)})})),...n.people.map(i=>({key:`p${i}`,label:t.jsx(mk,{uid:i,kept:e?.people.find(l=>l.uid===i)?.name}),off:()=>o({people:n.people.filter(l=>l!==i)})})),...n.final?',
    replace: '...n.agents.map(i=>({key:`a${i}`,label:ta(i),off:()=>o({agents:n.agents.filter(l=>l!==i)})})),...n.final?',
    already: '...n.agents.map(i=>({key:`a${i}`,label:ta(i),off:()=>o({agents:n.agents.filter(l=>l!==i)})})),...n.final?',
  });

  // v1.2.1 prune #3: Files Outputs (`产物`) — remove Mini-Apps tab (`data-lib-tab="app"`) & guard kind="app" -> "all"
  s = patchUnique(s, f, {
    label: 'v121 guard ue.setKind app -> all',
    find: 'setSection:s=>e({section:s,words:"",seek:null}),setKind:s=>e({kind:s}),setBy:',
    replace: 'setSection:s=>e({section:s,words:"",seek:null}),setKind:s=>e({kind:s==="app"?"all":s}),setBy:',
    already: 'setSection:s=>e({section:s,words:"",seek:null}),setKind:s=>e({kind:s==="app"?"all":s}),setBy:',
  });
  s = patchUnique(s, f, {
    label: 'v121 route VD outputs stage directly to XD',
    find: 'function VD(){return ue(s=>s.kind)==="app"?t.jsx(ZD,{}):t.jsx(XD,{})}',
    replace: 'function VD(){return t.jsx(XD,{})}',
    already: 'function VD(){return t.jsx(XD,{})}',
  });
  s = patchUnique(s, f, {
    label: 'v121 remove app tab & separator in $k and guard kind="app"',
    find: 'function $k({counts:e,right:s}){const{session:n}=le(),a=ue(d=>d.kind),o=mt(n,Le({kinds:["app"]})).facets,r=o?o.kinds.find(d=>d.kind==="app")?.n??0:null,i=d=>{if(!e)return null;if(d==="all")return e.delivered??e.formats.reduce((m,h)=>m+h.n,0);const u=new Set(pu(d));return e.formats.filter(m=>u.has(m.format)).reduce((m,h)=>m+h.n,0)},l=d=>{ue.getState().setKind(d),Kt("kind","tabs",{kind:d})},c=f.useRef(null);return f.useEffect(()=>{const d=c.current?.querySelector(".is-on");d&&c.current&&(c.current.scrollLeft=Math.max(0,d.offsetLeft+d.offsetWidth-c.current.clientWidth))},[a]),t.jsxs("div",{className:"lib-toolbar",children:[t.jsxs("nav",{className:"lib-tabs",ref:c,children:[OD.filter(d=>d==="all"||(i(d)??0)>0||d===a).map(d=>t.jsxs("button",{type:"button",className:a===d?"is-on":"",onClick:()=>l(d),children:[t.jsx(Wh,{k:d}),i(d)!==null&&t.jsx("span",{children:i(d).toLocaleString()})]},d)),t.jsx("span",{className:"lib-tabs-sep","aria-hidden":"true"}),t.jsxs("button",{type:"button",className:a==="app"?"is-on":"","data-lib-tab":"app",onClick:()=>l("app"),children:[t.jsx(Wh,{k:"app"}),r!==null&&t.jsx("span",{children:r.toLocaleString()})]})]}),t.jsx("span",{className:"lib-grow"}),s]})}',
    replace:
      'function $k({counts:e,right:s}){const a=ue(d=>d.kind==="app"?"all":d.kind),o=mt(null,null).facets,r=o?o.kinds.find(d=>d.kind==="app")?.n??0:null,i=d=>{if(!e)return null;if(d==="all")return e.delivered??e.formats.reduce((m,h)=>m+h.n,0);const u=new Set(pu(d));return e.formats.filter(m=>u.has(m.format)).reduce((m,h)=>m+h.n,0)},l=d=>{const g=d==="app"?"all":d;ue.getState().setKind(g),Kt("kind","tabs",{kind:g})},c=f.useRef(null);return f.useEffect(()=>{const d=c.current?.querySelector(".is-on");d&&c.current&&(c.current.scrollLeft=Math.max(0,d.offsetLeft+d.offsetWidth-c.current.clientWidth))},[a]),t.jsxs("div",{className:"lib-toolbar",children:[t.jsxs("nav",{className:"lib-tabs",ref:c,children:[OD.filter(d=>d==="all"||(i(d)??0)>0||d===a).map(d=>t.jsxs("button",{type:"button",className:a===d?"is-on":"",onClick:()=>l(d),children:[t.jsx(Wh,{k:d}),i(d)!==null&&t.jsx("span",{children:i(d).toLocaleString()})]},d))]}),t.jsx("span",{className:"lib-grow"}),s]})}',
    already:
      'function $k({counts:e,right:s}){const a=ue(d=>d.kind==="app"?"all":d.kind),o=mt(null,null).facets,',
  });
  s = patchUnique(s, f, {
    label: 'v121 guard XD kind app -> all',
    find: 'function XD(){const e=Ce(),{session:s}=le(),n=ue(j=>j.kind),a=ue(j=>j.by),',
    replace: 'function XD(){const e=Ce(),{session:s}=le(),n=ue(j=>j.kind==="app"?"all":j.kind),a=ue(j=>j.by),',
    already: 'function XD(){const e=Ce(),{session:s}=le(),n=ue(j=>j.kind==="app"?"all":j.kind),a=ue(j=>j.by),',
  });

  // v1.2.1 prune #4: Files sidebar — remove entire mine/joined/all scope strip & Outside links (`对外链接`)
  s = patchUnique(s, f, {
    label: 'v121 disable scope strip in uk (parts="scope" returns null and scope list empty)',
    find: 'w=[["mine","docs.filter.mine"],["joined","docs.filter.joined"],["all","docs.filter.all"]],g=f.useMemo(()=>{const b=m.trim().toLowerCase();return(e?.sessions??[]).filter(v=>!b||(v.title??"").toLowerCase().includes(b)||v.key.includes(b)).slice(0,40)},[e,m]);if(n==="scope")return t.jsx("div",{className:"mx-docs-scope",role:"tablist","aria-label":o("l.filter"),children:w.map(([b,v])=>t.jsx("button",{type:"button",role:"tab","aria-selected":r.scope===b,className:pe("mx-docs-scope-tab",r.scope===b&&"is-on"),onClick:()=>y({scope:b}),"data-mx-docs-scope":b,children:a(v)},b))});',
    replace:
      'w=[],g=f.useMemo(()=>{const b=m.trim().toLowerCase();return(e?.sessions??[]).filter(v=>!b||(v.title??"").toLowerCase().includes(b)||v.key.includes(b)).slice(0,40)},[e,m]);if(n==="scope")return null;',
    already:
      'w=[],g=f.useMemo(()=>{const b=m.trim().toLowerCase();return(e?.sessions??[]).filter(v=>!b||(v.title??"").toLowerCase().includes(b)||v.key.includes(b)).slice(0,40)},[e,m]);if(n==="scope")return null;',
  });
  s = patchUnique(s, f, {
    label: 'v121 remove scope strip, shared nav item, and linked RPC in Files .lib-nav',
    find: 'const m=mt(n,Le({linked:!0})),h=gk(),p=mt(n,h),y=mt(n,f.useMemo(()=>({}),[])),w=l.facets?l.facets.delivered??0:void 0;return a?t.jsxs("div",{className:"lib-nav",children:[t.jsx(uk,{facets:l.facets,grouping:!1,parts:"scope"}),t.jsx(nn,{id:"recent",icon:t.jsx(Id,{size:15}),label:e("lib.recent")}),h&&t.jsx(nn,{id:"saved",icon:t.jsx(yd,{size:15}),label:e("lib.saved"),n:p.facets&&p.total>0?p.total:void 0}),t.jsx(nn,{id:"out",icon:t.jsx(wa,{size:15}),label:e("lib.out"),n:w}),t.jsx(nn,{id:"docs",icon:t.jsx(xs,{size:15}),label:e("lib.docs"),n:l.facets&&w!==void 0?Math.max(0,l.total-w):void 0}),t.jsx(nn,{id:"shared",icon:t.jsx(vd,{size:15}),label:e("lib.shared"),n:m.facets?m.total:void 0}),t.jsxs("div",{className:"lib-nav-head",',
    replace:
      'const m=mt(null,null),h=gk(),p=mt(n,h),y=mt(n,f.useMemo(()=>({}),[])),w=l.facets?l.facets.delivered??0:void 0;return a?t.jsxs("div",{className:"lib-nav",children:[t.jsx(nn,{id:"recent",icon:t.jsx(Id,{size:15}),label:e("lib.recent")}),h&&t.jsx(nn,{id:"saved",icon:t.jsx(yd,{size:15}),label:e("lib.saved"),n:p.facets&&p.total>0?p.total:void 0}),t.jsx(nn,{id:"out",icon:t.jsx(wa,{size:15}),label:e("lib.out"),n:w}),t.jsx(nn,{id:"docs",icon:t.jsx(xs,{size:15}),label:e("lib.docs"),n:l.facets&&w!==void 0?Math.max(0,l.total-w):void 0}),t.jsxs("div",{className:"lib-nav-head",',
    already:
      'const m=mt(null,null),h=gk(),p=mt(n,h),y=mt(n,f.useMemo(()=>({}),[])),w=l.facets?l.facets.delivered??0:void 0;return a?t.jsxs("div",{className:"lib-nav",children:[t.jsx(nn,{id:"recent",icon:t.jsx(Id,{size:15}),label:e("lib.recent")}),',
  });
  s = patchUnique(s, f, {
    label: 'v121 route Files section="shared" safely to GD (Recent)',
    find: ':s==="docs"?t.jsx(s$,{}):s==="shared"?t.jsx(n$,{}):t.jsx(a$,{name:s.slice(7)},s)',
    replace: ':s==="docs"?t.jsx(s$,{}):s==="shared"?t.jsx(GD,{}):t.jsx(a$,{name:s.slice(7)},s)',
    already: ':s==="docs"?t.jsx(s$,{}):s==="shared"?t.jsx(GD,{}):t.jsx(a$,{name:s.slice(7)},s)',
  });
  s = patchUnique(s, f, {
    label: 'v121 scrub lib.recent.subOpen scope mention (zh)',
    find: '"lib.recent.subOpen":"你最近打开、编辑和收到的文件，不分我创建的 · 我参与的 · 全部"',
    replace: '"lib.recent.subOpen":"你最近打开、编辑和收到的文件"',
    already: '"lib.recent.subOpen":"你最近打开、编辑和收到的文件"',
  });
  s = patchUnique(s, f, {
    label: 'v121 scrub lib.recent.subOpen scope mention (en)',
    find: '"lib.recent.subOpen":"What you opened, edited and were handed lately — whichever of Mine · Joined · All"',
    replace: '"lib.recent.subOpen":"What you opened, edited and were handed lately"',
    already: '"lib.recent.subOpen":"What you opened, edited and were handed lately"',
  });
  s = patchUnique(s, f, {
    label: 'v121 scrub lib.guide.saved.3 scope mention (zh)',
    find: '"lib.guide.saved.3":"收藏不分「我创建的 · 我参与的 · 全部」，别人写的也在这里"',
    replace: '"lib.guide.saved.3":"收藏的文件会固定在这里，随时一键打开"',
    already: '"lib.guide.saved.3":"收藏的文件会固定在这里，随时一键打开"',
  });
  s = patchUnique(s, f, {
    label: 'v121 scrub lib.guide.saved.3 scope mention (en)',
    find: '"lib.guide.saved.3":"Saved ignores “Created by me · Edited by me · All”: what others wrote stays here too"',
    replace: '"lib.guide.saved.3":"Saved files stay pinned here for one-click access"',
    already: '"lib.guide.saved.3":"Saved files stay pinned here for one-click access"',
  });
  s = patchUnique(s, f, {
    label: 'v121 scrub lib.guide.recent.3 share/outside-link mention (zh)',
    find: '"lib.guide.recent.3":"打开任何一份，点右上角「分享」发到聊天，或建对外链接给空间以外的人看"',
    replace: '"lib.guide.recent.3":"打开任何一份文件即可预览、评论，或交给智能体继续修改"',
    already: '"lib.guide.recent.3":"打开任何一份文件即可预览、评论，或交给智能体继续修改"',
  });
  s = patchUnique(s, f, {
    label: 'v121 scrub lib.guide.recent.3 share/outside-link mention (en)',
    find: '"lib.guide.recent.3":"Open any of them and use Share to post it to a chat, or make an outside link for people outside the space"',
    replace: '"lib.guide.recent.3":"Open any file to preview, comment, or hand it to an agent for edits"',
    already: '"lib.guide.recent.3":"Open any file to preview, comment, or hand it to an agent for edits"',
  });

  // v1.2.1 prune #5: `文件怎么用` help modal (d$) & `? 怎么用` trigger (Sk)
  s = patchUnique(s, f, {
    label: 'v121 stub Sk files help trigger button',
    find: 'function Sk({from:e}){const s=Ce();return t.jsxs("button",{type:"button",className:`lib-how${e==="empty"?" is-quiet":""}`,onClick:()=>{ue.getState().setHelp(!0),L("docs.home.help",{section:Ri(ue.getState().section),from:e})},"data-lib-how":e,children:[t.jsx(Dp,{size:13}),s("lib.how")]})}',
    replace: 'function Sk(){return null}',
    already: 'function Sk(){return null}',
  });
  s = patchUnique(s, f, {
    label: 'v121 stub d$ files help modal',
    find: 'function d$(){const e=Ce(),s=He(),n=ue(l=>l.help),',
    replace: 'function d$(){return null;const e=Ce(),s=He(),n=ue(l=>l.help),',
    already: 'function d$(){return null;',
  });

  // Delete platform cloud-member & collab-space sign-in error keys (zh/en/ja)
  s = deleteI18nEntries(s, f, {
    label: 'delete cloud.members.errNoSpace/errNotSignedIn and attach.signedOut',
    exact: ['cloud.members.errNoSpace', 'cloud.members.errNotSignedIn', 'attach.signedOut'],
  });

  return s;
});

// ---------------------------------------------------------------------------
// 4. triage-live-board-DcMj1ZyG.js
//    (Channels inbox button, $99/30d cloud pricing cards, onboarding.json fetch,
//     external support/origin URLs)
// ---------------------------------------------------------------------------
editFile('assets/triage-live-board-DcMj1ZyG.js', (s, f) => {
  s = patchOnce(s, f, {
    label: 'clear xs pricing webp URLs',
    find: /xs=\{lite:"https:\/\/[^"]+",std:"https:\/\/[^"]+",pro:"https:\/\/[^"]+"\}/,
    replace: 'xs={lite:"",std:"",pro:""}',
    already: 'xs={lite:"",std:"",pro:""}',
  });
  s = replaceAllBalancedAfterKey(s, f, {
    label: 'neutralize cloud pricing copy objects',
    keyPrefix: ',cloud:{',
    openCh: '{',
    closeCh: '}',
    replacement: '{title:"",price:"",points:[],action:""}',
    expectedMin: 3,
  });
  s = replaceAllBalancedAfterKey(s, f, {
    label: 'clear pricing plans arrays',
    keyPrefix: ',plans:[',
    openCh: '[',
    closeCh: ']',
    replacement: '[]',
    expectedMin: 3,
  });
  s = patchOnce(s, f, {
    label: 'scrub buyInfo strings across locales',
    find: /buyInfo:"[^"]+"/g,
    replace: 'buyInfo:""',
    already: (x) => !/buyInfo:"[^"]+"/.test(x) && x.includes('buyInfo:""'),
  });
  s = replaceBalancedLiteral(s, f, {
    label: 'clear om basic pricing fallback',
    prefix: ',om={',
    openCh: '{',
    closeCh: '}',
    replacement:
      '{"zh-CN":{id:"basic",name:"",fit:"",price:"",gift:"",facts:[],mark:""},en:{id:"basic",name:"",fit:"",price:"",gift:"",facts:[],mark:""},ja:{id:"basic",name:"",fit:"",price:"",gift:"",facts:[],mark:""}}',
  });
  s = patchOnce(s, f, {
    label: 'disable Hn/YB onboarding config & remote links',
    find: /Hn="https:\/\/[^"]+",YB=`\$\{Hn\}\/config\/onboarding\.json`,Db="jay\.start-config\.v1",Yi=\{version:1,plan:"lite",trial:!1,choices:\["cloud","computer"\],invite:!0,commerce:\{[^}]+\},links:\{[\s\S]*?\},(?=copy:)/,
    replace:
      'Hn="",YB="",Db="jay.start-config.v1",Yi={version:1,plan:"lite",trial:!1,choices:["computer"],invite:!1,commerce:{ios:"off",android:"off","android-play":"off",web:"off",desktop:"off"},links:{buy:"",download:"",pricing:""},',
    already: 'Hn="",YB="",Db="jay.start-config.v1",Yi={version:1,plan:"lite",trial:!1,choices:["computer"],',
  });
  s = patchOnce(s, f, {
    label: 'restrict onboarding URL allowlist to localhost only',
    find: /const n=new URL\(e\.trim\(\)\),a=n\.protocol==="https:"&&\([\s\S]*?\),r=n\.protocol==="http:"&&\(n\.hostname==="localhost"\|\|n\.hostname==="127\.0\.0\.1"\);/,
    replace:
      'const n=new URL(e.trim()),a=!1,r=n.protocol==="http:"&&(n.hostname==="localhost"||n.hostname==="127.0.0.1");',
    already: 'const n=new URL(e.trim()),a=!1,r=n.protocol==="http:"&&(n.hostname==="localhost"||n.hostname==="127.0.0.1");',
  });
  s = patchOnce(s, f, {
    label: 'stub QB remote onboarding.json fetch',
    find: 'async function QB(e,s,n=fetch){const a=typeof AbortController',
    replace: 'async function QB(e,s,n=fetch){return null;const a=typeof AbortController',
    already: 'async function QB(e,s,n=fetch){return null;',
  });
  s = patchOnce(s, f, {
    label: 'short-circuit bM site URL builder when Hn is empty',
    find: 'async function bM(e,s){let n=null;if(e){const a=`site-${Math.random().toString(36).slice(2)}`;n=await Yt(e,{type:"getSiteHandoff",reqId:a,path:s},"siteHandoff",{match:r=>r.reqId===a,timeoutMs:12e3}).then(r=>r.url,()=>null)}window.open(n??`${Hn}${s}`,"_blank","noopener,noreferrer")}',
    replace:
      'async function bM(e,s){if(!Hn)return"";let n=null;if(e){const a=`site-${Math.random().toString(36).slice(2)}`;n=await Yt(e,{type:"getSiteHandoff",reqId:a,path:s},"siteHandoff",{match:r=>r.reqId===a,timeoutMs:12e3}).then(r=>r.url,()=>null)}const o=n??(Hn?`${Hn}${s}`:"");return o?(window.open(o,"_blank","noopener,noreferrer"),o):""}',
    already: 'async function bM(e,s){if(!Hn)return"";',
  });
  s = patchOnce(s, f, {
    label: 'clear vM support site URL',
    find: /const vM="https:\/\/[^"]+";async function tW/,
    replace: 'const vM="";async function tW',
    already: 'const vM="";async function tW',
  });
  s = patchOnce(s, f, {
    label: 'short-circuit tW support URL builder when vM is empty',
    find: 'async function tW(e,s){let n=null;if(e){const a=`support-${Math.random().toString(36).slice(2)}`;n=await Yt(e,{type:"getSiteHandoff",reqId:a,path:s,site:"support"},"siteHandoff",{match:r=>r.reqId===a,timeoutMs:12e3}).then(r=>r.site==="support"?r.url:null,()=>null)}window.open(n??`${vM}${s}`,"_blank","noopener,noreferrer")}',
    replace:
      'async function tW(e,s){if(!vM)return"";let n=null;if(e){const a=`support-${Math.random().toString(36).slice(2)}`;n=await Yt(e,{type:"getSiteHandoff",reqId:a,path:s,site:"support"},"siteHandoff",{match:r=>r.reqId===a,timeoutMs:12e3}).then(r=>r.site==="support"?r.url:null,()=>null)}const o=n??(vM?`${vM}${s}`:"");return o?(window.open(o,"_blank","noopener,noreferrer"),o):""}',
    already: 'async function tW(e,s){if(!vM)return"";',
  });
  s = patchOnce(s, f, {
    label: 'clear ZA site URL',
    find: /const ZA="https:\/\/[^"]+";function FW/,
    replace: 'const ZA="";function FW',
    already: 'const ZA="";function FW',
  });
  s = patchOnce(s, f, {
    label: 'short-circuit FW handle URL builder when ZA is empty',
    find: 'if(n>0&&s.slice(0,n).endsWith(`/@${e.handle}`))return s.slice(0,n)}return`${ZA}/@${e.handle}`}',
    replace:
      'if(n>0&&s.slice(0,n).endsWith(`/@${e.handle}`))return s.slice(0,n)}return ZA?`${ZA}/@${e.handle}`:""}',
    already: 'return ZA?`${ZA}/@${e.handle}`:""}',
  });
  s = patchOnce(s, f, {
    label: 'clear vh & Zz origin allowlist',
    find: /const vh="https:\/\/[^"]+",Zz=new Set\(\[[^\]]+\]\);/,
    replace: 'const vh="",Zz=new Set;',
    already: 'const vh="",Zz=new Set;',
  });
  s = patchOnce(s, f, {
    label: 'remove data-channels-inbox sidebar button',
    find: /children:\[p\.delegations\?t\.jsx\(h\$,\{selected:v\("inbox"\),onOpenList:\(\)=>w\("inbox"\)\}\):t\.jsxs\("button",\{type:"button",onClick:\(\)=>w\("inbox"\),"aria-pressed":f==="inbox",className:j\(Ik,zk\(f==="inbox"\)\),"data-channels-inbox":"",children:\[[\s\S]*?children:y>99\?"99\+":y\}\)\]\}\),p\.items&&/,
    replace: 'children:[null,p.items&&',
    already: 'children:[null,p.items&&t.jsx(mL,{on:k,onOpen:()=>w("items")})',
  });

  // Physically delete signInTitle, signInLead, computerWaiting & login bullet from rM (zh), oM (en), lM (ja)
  s = patchOnce(s, f, {
    label: 'delete rM signInTitle/signInLead (zh)',
    find: /rM=\{signInTitle:"[^"]*",signInLead:"[^"]*",/,
    replace: 'rM={',
    already: (x) => !/rM=\{signInTitle:/.test(x),
  });
  s = patchOnce(s, f, {
    label: 'delete rM computerWaiting (zh)',
    find: /computerWaiting:"[^"]*",joinWaiting:"在浏览器里加入空间/,
    replace: 'joinWaiting:"在浏览器里加入空间',
    already: (x) => !/rM=\{[\s\S]{0,600}computerWaiting:/.test(x),
  });
  s = patchOnce(s, f, {
    label: 'delete rM computer login bullet (zh)',
    find: ',"用这个账号登录，打开「设为协作空间」"',
    replace: '',
    already: (x) => !x.includes('用这个账号登录，打开「设为协作空间」'),
  });
  s = patchOnce(s, f, {
    label: 'delete oM signInTitle/signInLead (en)',
    find: /oM=\{signInTitle:"[^"]*",signInLead:"[^"]*",/,
    replace: 'oM={',
    already: (x) => !/oM=\{signInTitle:/.test(x),
  });
  s = patchOnce(s, f, {
    label: 'delete oM computerWaiting (en)',
    find: /computerWaiting:"[^"]*",joinWaiting:"Join the space in the browser/,
    replace: 'joinWaiting:"Join the space in the browser',
    already: (x) => !/oM=\{[\s\S]{0,600}computerWaiting:/.test(x),
  });
  s = patchOnce(s, f, {
    label: 'delete oM computer login bullet (en)',
    find: ',"Sign in with this account and turn on “Make it a collab space”"',
    replace: '',
    already: (x) => !x.includes('Sign in with this account and turn on “Make it a collab space”'),
  });
  s = patchOnce(s, f, {
    label: 'delete lM signInTitle/signInLead (ja)',
    find: /lM=\{signInTitle:"[^"]*",signInLead:"[^"]*",/,
    replace: 'lM={',
    already: (x) => !/lM=\{signInTitle:/.test(x),
  });
  s = patchOnce(s, f, {
    label: 'delete lM computerWaiting (ja)',
    find: /computerWaiting:"[^"]*",joinWaiting:"ブラウザーでスペースに参加/,
    replace: 'joinWaiting:"ブラウザーでスペースに参加',
    already: (x) => !/lM=\{[\s\S]{0,600}computerWaiting:/.test(x),
  });
  s = patchOnce(s, f, {
    label: 'delete lM computer login bullet (ja)',
    find: ',"このアカウントでログインし、「共同作業スペースにする」をオンにする"',
    replace: '',
    already: (x) => !x.includes('このアカウントでログインし、「共同作業スペースにする」をオンにする'),
  });
  return s;
});

// ---------------------------------------------------------------------------
// 5. locked-section-Dwrh7pYh.js
//    (Payments/Redeem Xf/Jf, Plus section Ch, LeaderboardSyncSection & sj/board,
//     external domain check Sv — leaves LiteAccountsHub completely untouched!)
// ---------------------------------------------------------------------------
editFile('assets/locked-section-Dwrh7pYh.js', (s, f) => {
  s = patchOnce(s, f, {
    label: 'stub Xf payments/redeem section',
    find: 'function Xf({relay:t,locale:s,title:n,client:a,toast:r,rows:l}){const i=Jf(s)',
    replace: 'function Xf({relay:t,locale:s,title:n,client:a,toast:r,rows:l}){return null;const i=Jf(s)',
    already: 'function Xf({relay:t,locale:s,title:n,client:a,toast:r,rows:l}){return null;',
  });
  s = patchOnce(s, f, {
    label: 'stub Ch Plus subscription section',
    find: 'function Ch({ent:t,client:s,windowIsLocal:n,t:a}){const r=Te(',
    replace: 'function Ch({ent:t,client:s,windowIsLocal:n,t:a}){return null;const r=Te(',
    already: 'function Ch({ent:t,client:s,windowIsLocal:n,t:a}){return null;',
  });
  s = patchOnce(s, f, {
    label: 'ensure LeaderboardSyncSection returns null',
    find: /function \w+\(\{client:t,t:s,locale:n,onOpenLabs:a,className:r,onlyJoined:l=!1\}\)\{(?!return null;)/,
    replace: (m) => `${m}return null;`,
    already: 't:s,locale:n,onOpenLabs:a,className:r,onlyJoined:l=!1}){return null;',
  });
  s = patchOnce(s, f, {
    label: 'neutralize Sv external upstream host check',
    find: /function Sv\(t\)\{const s=t\.trim\(\)\.toLowerCase\(\)\.split\(":"\)\[0\]\?\?"";return s==="[^"]+"\|\|s\.endsWith\("[^"]+"\)\}/,
    replace: 'function Sv(){return!1}',
    already: 'function Sv(){return!1}',
  });
  s = patchOnce(s, f, {
    label: 'ensure sj global leaderboard card returns null',
    find: /function sj\(\{status:t,t:s,locale:n,bare:a=!1\}\)\{(?!return null;)/,
    replace: (m) => `${m}return null;`,
    already: 'status:t,t:s,locale:n,bare:a=!1}){return null;',
  });
  s = patchOnce(s, f, {
    label: 'prevent pushing board leaderboard card in traffic view',
    find: ',w&&d&&Oe.push({key:"board",icon:e.jsx(Lm,{...Xe}),title:s("traffic.globalLbTitle"),',
    replace: ',!1&&w&&d&&Oe.push({key:"board",icon:e.jsx(Lm,{...Xe}),title:s("traffic.globalLbTitle"),',
    already: ',!1&&w&&d&&Oe.push({key:"board",icon:e.jsx(Lm,{...Xe}),title:s("traffic.globalLbTitle"),',
  });

  // Hide empty Accounts / Default-login usage section for built-in kitsune and non-pool agents without real usage
  s = patchUnique(s, f, {
    label: 'hide sectionAccount on kitsune and non-pool agents without usage',
    find: 'return e.jsxs(e.Fragment,{children:[!x&&e.jsxs(ps,{title:r.sectionAccount,anchor:rt(t,"accounts"),children:[ze?',
    replace: 'return e.jsxs(e.Fragment,{children:[!x&&t!=="kitsune"&&(ze||i||ct||t==="qwen"||a?.ok)&&e.jsxs(ps,{title:r.sectionAccount,anchor:rt(t,"accounts"),children:[ze?',
    already: 'return e.jsxs(e.Fragment,{children:[!x&&t!=="kitsune"&&(ze||i||ct||t==="qwen"||a?.ok)&&e.jsxs(ps,{title:r.sectionAccount,anchor:rt(t,"accounts"),children:[ze?',
  });

  // Remove 本机账号 / 暂无读数 cells on built-in kitsune row in Agents overview table (keep grid columns aligned)
  s = patchUnique(s, f, {
    label: 'omit account and usage cells on kitsune overview row',
    find: 'e.jsx("span",{className:yx,children:e.jsx(Nx,{agentId:t.id,spend:v,zh:j})}),e.jsx("span",{className:wx,children:e.jsx(Cx,{agentId:t.id,spend:v,t:l,zh:j})}),',
    replace: 'e.jsx("span",{className:yx,children:t.id==="kitsune"?null:e.jsx(Nx,{agentId:t.id,spend:v,zh:j})}),e.jsx("span",{className:wx,children:t.id==="kitsune"?null:e.jsx(Cx,{agentId:t.id,spend:v,t:l,zh:j})}),',
    already: 'e.jsx("span",{className:yx,children:t.id==="kitsune"?null:e.jsx(Nx,{agentId:t.id,spend:v,zh:j})}),e.jsx("span",{className:wx,children:t.id==="kitsune"?null:e.jsx(Cx,{agentId:t.id,spend:v,t:l,zh:j})}),',
  });

  // Physically delete dead platform login/sign-out/locked-gate declarations & exports (settings-modal drops imports)
  s = deleteRange(s, f, {
    label: 'delete Zo and _p platform login copy helpers',
    startMarkers: ['function Zo(t){'],
    endMarker: 'function zp(',
    already: (x) => !x.includes('function Zo('),
  });
  s = deleteRange(s, f, {
    label: 'delete Fp and nk platform login card component',
    startMarkers: ['function Fp({children:t,className:s}){'],
    endMarker: 'const Il=5,Hp=1200;',
    already: (x) => !x.includes('function nk('),
  });
  s = deleteRange(s, f, {
    label: 'delete og, cg, and rk sign-out-everywhere dialog',
    startMarkers: ['const og=25e3;'],
    endMarker: 'function Hl(',
    already: (x) => !x.includes('function rk('),
  });
  s = deleteRange(s, f, {
    label: 'delete gk, zj, and bk locked sign-in gate',
    startMarkers: ['function gk(t,s){', 'function gk(){'],
    endMarker: 'export{',
    already: (x) => !x.includes('function gk(') && !x.includes('function bk('),
  });
  for (const exp of ['nk as A,', 'rk as c,', 'bk as p,', 'gk as q,']) {
    s = patchOnce(s, f, {
      label: `remove export ${exp}`,
      find: exp,
      replace: '',
      already: (x) => !x.includes(exp),
    });
  }

  // Physically delete Traffic page "未登录" scope pill caller & kv/yv declarations
  s = patchOnce(s, f, {
    label: 'remove yv traffic scope pill JSX call',
    find: 'e.jsx(yv,{meta:v,login:c,t:s}),',
    replace: '',
    already: (x) => !x.includes('e.jsx(yv,'),
  });
  s = deleteRange(s, f, {
    label: 'delete kv and yv traffic signed-out scope pill',
    startMarkers: ['function kv('],
    endMarker: 'function ei(',
    already: (x) => !x.includes('function kv(') && !x.includes('function yv('),
  });

  // Scrub Kitsune platform-login prompts in cloud/Lark/Git connection headers
  s = patchUnique(s, f, {
    label: 'scrub cloud service connection signedOut prompt',
    find: 'signedOut:a("请先登录 Kitsune 账号。","Sign in to your Kitsune account first.","先に Kitsune アカウントにログインしてください。"),',
    replace: 'signedOut:a("本地版本不支持此功能。","Not available in the local build.","ローカル版では利用できません。"),',
    already: 'Cloud service connections are not available yet.","クラウドサービス連携はまだ利用できません。"),signedOut:a("本地版本不支持此功能。","Not available in the local build.","ローカル版では利用できません。"),',
  });
  s = patchUnique(s, f, {
    label: 'scrub Lark connection signedOut prompt',
    find: 'signedOut:a("登录 Kitsune 账号后才能连接。","Sign in to Kitsune to connect.","接続するには Kitsune アカウントにログインしてください。"),signIn:a("登录","Sign in","ログイン"),failed:a("网络不稳定，请稍后再试。",',
    replace: 'signedOut:a("本地版本不支持此功能。","Not available in the local build.","ローカル版では利用できません。"),signIn:a("","",""),failed:a("网络不稳定，请稍后再试。",',
    already: 'signedOut:a("本地版本不支持此功能。","Not available in the local build.","ローカル版では利用できません。"),signIn:a("","",""),failed:a("网络不稳定，请稍后再试。",',
  });
  s = patchUnique(s, f, {
    label: 'scrub Git hosting connection signedOut prompt',
    find: 'signedOut:a("登录 Kitsune 账号后才能连接。","Sign in to Kitsune to connect.","接続するには Kitsune アカウントにログインしてください。"),signIn:a("登录","Sign in","ログイン"),failed:a("暂时读不到 Git 连接，稍后再试。",',
    replace: 'signedOut:a("本地版本不支持此功能。","Not available in the local build.","ローカル版では利用できません。"),signIn:a("","",""),failed:a("暂时读不到 Git 连接，稍后再试。",',
    already: 'signedOut:a("本地版本不支持此功能。","Not available in the local build.","ローカル版では利用できません。"),signIn:a("","",""),failed:a("暂时读不到 Git 连接，稍后再试。",',
  });
  return s;
});

// ---------------------------------------------------------------------------
// 6. triage-pending-lCQ0IVcJ.js
//    (Brand-Intro modal & tables, remote manifest/docs fetches, external URL builders,
//     brief-open-inbox & assistant inbox sub-entry, app-level email scheme regexes,
//     icon alias, i18n strings — leaves composer/quota untouched!)
// ---------------------------------------------------------------------------
editFile('assets/triage-pending-lCQ0IVcJ.js', (s, f) => {
  s = patchOnce(s, f, {
    label: 'scrub deleteAccount.err.noEmail (en)',
    find: /"deleteAccount\.err\.noEmail":"This account has no email that can get the code\.[^"]+"/,
    replace: '"deleteAccount.err.noEmail":"Account deletion is not available in the local build."',
    already: '"deleteAccount.err.noEmail":"Account deletion is not available in the local build."',
  });
  s = patchOnce(s, f, {
    label: 'scrub deleteAccount.err.noEmail (zh)',
    find: /"deleteAccount\.err\.noEmail":"这个账号没有能收信的邮箱[^"]+"/,
    replace: '"deleteAccount.err.noEmail":"本地版本不支持在线注销账号。"',
    already: '"deleteAccount.err.noEmail":"本地版本不支持在线注销账号。"',
  });
  s = patchOnce(s, f, {
    label: 'neutralize K3s default site origin',
    find: /function K3s\(e,t="https:\/\/[^"]+"\)\{return`\$\{t\.replace\(\/\\\/\+\$\/,""\)\}\/@\$\{e\}`\}/,
    replace: 'function K3s(e,t=""){return t?`${t.replace(/\\/+$/,"")}/@${e}`:""}',
    already: 'function K3s(e,t=""){return t?`${t.replace(/\\/+$/,"")}/@${e}`:""}',
  });
  s = patchOnce(s, f, {
    label: 'remove legacy icon alias entry',
    find: /postgresql:"postgres",[^,]+:"eval-studio",wechat:"weixin"/,
    replace: 'postgresql:"postgres",wechat:"weixin"',
    already: 'postgresql:"postgres",wechat:"weixin"',
  });
  s = patchOnce(s, f, {
    label: 'neutralize external terms/pricing/download/account/org URL builders',
    find: /const uSs="https:\/\/[^"]+",hSs="https:\/\/[^"]+";[\s\S]*?const jSs="curl -fsSL https:\/\/[^"]+"(?=,Qte=)/,
    replace:
      'const uSs="",hSs="";function fSs(){return""}function pSs(){return""}function kI(){return""}const pRt=new Set(["fail_card","send_bar","quota_card","first_send","setup","credit_page","plan_dialog","pplus"]);function mSs(e){return e&&pRt.has(e)?e:null}function mRt(){return""}function gRt(){return""}function gSs(){return""}function xSs(){return""}function xRt(){return""}const Vte="",bSs="";function wSs(){return""}function ySs(){return""}function vSs(){return""}function kSs(){return""}function ASs(){return""}const jSs=""',
    already: 'const uSs="",hSs="";function fSs(){return""}function pSs(){return""}function kI(){return""}',
  });
  s = patchOnce(s, f, {
    label: 'neutralize TNs & PNs external docs URL builders',
    find: /function TNs\(e,t\)\{[\s\S]*?\}function PNs\(e\)\{[\s\S]*?\}(?=const ENs=)/,
    replace: 'function TNs(){return""}function PNs(){return""}',
    already: 'function TNs(){return""}function PNs(){return""}',
  });
  s = patchOnce(s, f, {
    label: 'disable Nze/yFt CDN manifest origin',
    find: /const Nze="https:\/\/[^"]+",yFt=`\$\{Nze\}manifest\.json`/,
    replace: 'const Nze="",yFt=""',
    already: 'const Nze="",yFt=""',
  });
  s = patchOnce(s, f, {
    label: 'disable N4 remote CDN manifest fetch',
    find: 'function N4(){return typeof fetch!="function"?Promise.resolve():(i6&&Date.now()-Bme<kFt',
    replace: 'function N4(){return Promise.resolve();return typeof fetch!="function"?Promise.resolve():(i6&&Date.now()-Bme<kFt',
    already: 'function N4(){return Promise.resolve();',
  });
  s = replaceBalancedLiteral(s, f, {
    label: 'clear IFt brand-intro ja copy table',
    prefix: 'const IFt={',
    openCh: '{',
    closeCh: '}',
    replacement: '{}',
  });
  s = patchOnce(s, f, {
    label: 'clear OFt/DFt brand-intro origins and zFt helper',
    find: /OFt="https:\/\/[^"]+",DFt="https:\/\/[^"]+";function LFt\(e\)\{[\s\S]*?\}function zFt\(e,t\)\{[\s\S]*?\}(?=const FFt=)/,
    replace: 'OFt="",DFt="";function LFt(e){return e&&/^zh\\b/i.test(e)?"zh":e&&/^ja\\b/i.test(e)?"ja":"en"}function zFt(){return""}',
    already: 'OFt="",DFt="";function LFt(e){return e&&/^zh\\b/i.test(e)?"zh":e&&/^ja\\b/i.test(e)?"ja":"en"}function zFt(){return""}',
  });
  s = replaceBalancedLiteral(s, f, {
    label: 'clear FFt brand-intro zh copy table',
    prefix: 'const FFt={',
    openCh: '{',
    closeCh: '}',
    replacement: '{}',
  });
  s = replaceBalancedLiteral(s, f, {
    label: 'clear BFt brand-intro en copy table',
    prefix: ',BFt={',
    openCh: '{',
    closeCh: '}',
    replacement: '{}',
  });
  s = patchOnce(s, f, {
    label: 'stub gCs BrandIntro modal',
    find: 'function gCs({open:e,locale:t,platform:n,cohort:s="existing",noticeId:a="brand.jay",hidePrices:r=!1,cdnBase:i=OFt,onOpenExternal:l,onClose:c}){const d=p.useMemo(',
    replace: 'function gCs({open:e,locale:t,platform:n,cohort:s="existing",noticeId:a="brand.jay",hidePrices:r=!1,cdnBase:i=OFt,onOpenExternal:l,onClose:c}){return null;const d=p.useMemo(',
    already: 'function gCs({open:e,locale:t,platform:n,cohort:s="existing",noticeId:a="brand.jay",hidePrices:r=!1,cdnBase:i=OFt,onOpenExternal:l,onClose:c}){return null;',
  });
  s = patchOnce(s, f, {
    label: 'scrub brand domain label inside gCs JSX',
    find: /className:"mbi-domain-link mbi-mono",onClick:\(\)=>Z\("\/jay"\),children:\["[^"]+",o\.jsx\(c6,\{size:15\}\)\]/,
    replace: 'className:"mbi-domain-link mbi-mono",onClick:()=>{},children:["",o.jsx(c6,{size:15})]',
    already: 'className:"mbi-domain-link mbi-mono",onClick:()=>{},children:["",o.jsx(c6,{size:15})]',
  });

  // App-level link scheme regexes (keep http/https only)
  s = patchOnce(s, f, {
    label: 'restrict pVe link helper to http/https',
    find: /return!t\|\|\/\\s\/\.test\(t\)\?null:\/\^\(https\?:\\\/\\\/\|[a-z]+:\)\/i\.test\(t\)\?t:/,
    replace: 'return!t||/\\s/.test(t)?null:/^https?:\\/\\//i.test(t)?t:',
    already: 'return!t||/\\s/.test(t)?null:/^https?:\\/\\//i.test(t)?t:',
  });
  s = patchOnce(s, f, {
    label: 'clear Fln & Bln site origin allowlist',
    find: /const Fln="https:\/\/[^"]+",Bln=new Set\(\[[^\]]+\]\),Ty=/,
    replace: 'const Fln="",Bln=new Set,Ty=',
    already: 'const Fln="",Bln=new Set,Ty=',
  });
  s = patchOnce(s, f, {
    label: 'restrict web link classifier to http/https',
    find: /if\(\/\^\(https\?:\\\/\\\/\|[a-z]+:\)\/i\.test\(e\)\)return\{kind:"web"\};/,
    replace: 'if(/^https?:\\/\\//i.test(e))return{kind:"web"};',
    already: 'if(/^https?:\\/\\//i.test(e))return{kind:"web"};',
  });

  // tips.playbooksAll (en)
  s = patchOnce(s, f, {
    label: 'scrub tips.playbooksAll (en)',
    find: /"tips\.playbooksAll":"All 12 playbooks on [^"]+"/,
    replace: '"tips.playbooksAll":"Playbooks"',
    already: '"tips.playbooksAll":"Playbooks"',
  });

  // Assistant inbox sub-entry WOs + mke (keep early return AFTER hooks W/Mnt/gx)
  s = patchOnce(s, f, {
    label: 'guard WOs inbox subpage after hooks',
    find: /function WOs\(\{sub:e\}\)\{(?:if\(e==="inbox"\)return null;)?const\{client:t,t:n\}=W\(\),s=Mnt\(\)!=="team",a=gx\(t\);return /,
    replace:
      'function WOs({sub:e}){const{client:t,t:n}=W(),s=Mnt()!=="team",a=gx(t);if(e==="inbox")return null;return ',
    already:
      'function WOs({sub:e}){const{client:t,t:n}=W(),s=Mnt()!=="team",a=gx(t);if(e==="inbox")return null;return ',
  });
  s = patchOnce(s, f, {
    label: 'remove mke inbox entries in assistant view',
    find: 'g==="inbox"&&o.jsx(jnt,{alone:u}),g==="background"&&(c?o.jsx(Cnt,{view:c,alone:u}):R),!g&&w==="main"&&(u?o.jsxs(o.Fragment,{children:[o.jsx(mke,{alone:!0,onOpen:()=>v("inbox")}),c?o.jsx(xke,{view:c,alone:!0,local:d==="local"}):R,c&&o.jsx(bke,{view:c,onOpen:()=>v("background")})]}):o.jsxs(o.Fragment,{children:[c?o.jsx(xke,{view:c,alone:!1,local:!1}):R,c&&o.jsx(bke,{view:c,onOpen:()=>v("background")})]})),!g&&w==="mine"&&o.jsxs(o.Fragment,{children:[o.jsx(mke,{alone:!1,onOpen:()=>v("inbox")}),',
    replace:
      'g==="background"&&(c?o.jsx(Cnt,{view:c,alone:u}):R),!g&&w==="main"&&(u?o.jsxs(o.Fragment,{children:[c?o.jsx(xke,{view:c,alone:!0,local:d==="local"}):R,c&&o.jsx(bke,{view:c,onOpen:()=>v("background")})]}):o.jsxs(o.Fragment,{children:[c?o.jsx(xke,{view:c,alone:!1,local:!1}):R,c&&o.jsx(bke,{view:c,onOpen:()=>v("background")})]})),!g&&w==="mine"&&o.jsxs(o.Fragment,{children:[',
    already: '!g&&w==="main"&&(u?o.jsxs(o.Fragment,{children:[c?o.jsx(xke,{view:c,alone:!0,local:d==="local"}):R,',
  });

  // Brief desk open-inbox button & counter
  s = patchOnce(s, f, {
    label: 'remove data-matrix-brief-open-inbox button',
    find: /oe\?o\.jsxs\("button",\{type:"button",className:"mx-bdesk-inbox",onClick:\(\)=>b\(n\?"mobile_cta":"overflow"\),"data-matrix-brief-open-inbox":"",children:\[[\s\S]*?className:"mx-bdesk-inbox-muted",children:[\s\S]*?\}\):null(?=\]\}\))/,
    replace: 'null',
    already: (x) => !x.includes('data-matrix-brief-open-inbox'),
  });

  // Scs / Ncs / Ccs published web-app notes
  s = patchOnce(s, f, {
    label: 'scrub Scs published web-app note (zh)',
    find: /hint:"空间里上线中的网页或服务。[^"]+",pick:"选一个发布项",none:"这个空间还没有上线中的网页或服务。先在「开放设置」里发布一项。",open:"在浏览器里打开",only:"[^"]+"/,
    replace: 'hint:"",pick:"",none:"",open:"",only:""',
    already: 'published:{name:"发布页",desc:"本空间对外发布的一页，成员和试用访客都能看",title:"放哪一页",hint:"",pick:"",none:"",open:"",only:""}',
  });
  s = patchOnce(s, f, {
    label: 'scrub Ncs published web-app note (en)',
    find: /hint:"A web page or service this space has live\.[^"]+",pick:"Pick a published item",none:"This space has no web page or service live yet\. Publish one in Sharing first\.",open:"Open in the browser",only:"[^"]+"/,
    replace: 'hint:"",pick:"",none:"",open:"",only:""',
    already: 'published:{name:"Published page",desc:"One of this space\'s public pages — members and trial visitors see it too",title:"Which page",hint:"",pick:"",none:"",open:"",only:""}',
  });
  s = patchOnce(s, f, {
    label: 'scrub Ccs published web-app note (ja)',
    find: /hint:"このスペースで公開中の Web ページまたはサービスです。[^"]+",pick:"公開アイテムを選択",none:"このスペースにはまだ公開中の Web ページやサービスがありません。先に「公開設定」から公開してください。",open:"ブラウザーで開く",only:"[^"]+"/,
    replace: 'hint:"",pick:"",none:"",open:"",only:""',
    already: 'published:{name:"公開ページ",desc:"このスペースで公開しているページ。メンバーも体験ゲストも閲覧できます",title:"表示するページ",hint:"",pick:"",none:"",open:"",only:""}',
  });

  s = patchOnce(s, f, {
    label: 'scrub account.buy.space/tokens (en)',
    find: '"account.buy.title":"Buy","account.buy.space":"Buy a cloud space","account.buy.tokens":"Buy a token pack"',
    replace: '"account.buy.title":"","account.buy.space":"","account.buy.tokens":""',
    already: '"account.buy.title":"","account.buy.space":"","account.buy.tokens":""',
  });
  s = patchOnce(s, f, {
    label: 'scrub account.buy.space/tokens (zh)',
    find: '"account.buy.title":"购买","account.buy.space":"购买云空间","account.buy.tokens":"购买 Token 包"',
    replace: '"account.buy.title":"","account.buy.space":"","account.buy.tokens":""',
    already: '"account.buy.title":"","account.buy.space":"","account.buy.tokens":""',
  });
  // Remote docs-index.json fetch Gvs / YNe / Yvs
  s = patchOnce(s, f, {
    label: 'disable Gvs & YNe docs-index remote URL',
    find: /const Gvs="https:\/\/[^"]+",tmt="jay\.docs-index\.v1",Kvs=1,Vvs=30\*6e4,Qvs=8e3,YNe=\/[^;]+\/;/,
    replace: 'const Gvs="",tmt="jay.docs-index.v1",Kvs=1,Vvs=30*6e4,Qvs=8e3,YNe=/^(?!)/;',
    already: 'const Gvs="",tmt="jay.docs-index.v1",Kvs=1,Vvs=30*6e4,Qvs=8e3,YNe=/^(?!)/;',
  });
  s = patchOnce(s, f, {
    label: 'disable Yvs docs-index fetch function',
    find: 'function Yvs(){if(lG||Date.now()-JNe<Vvs)return;',
    replace: 'function Yvs(){return;if(lG||Date.now()-JNe<Vvs)return;',
    already: 'function Yvs(){return;',
  });

  // Account-change -> catalog refresh (centralized in bDt)
  s = patchUnique(s, f, {
    label: 'bDt track per-agent accounts signature map',
    find: 'function bDt(e){let t=_C.get(e);if(!t){let s=!1;t={offFrame:e.onFrame(r=>{switch(r.type){',
    replace:
      'function bDt(e){let t=_C.get(e);if(!t){let s=!1;const _ac=new Map;t={offFrame:e.onFrame(r=>{switch(r.type){',
    already:
      'function bDt(e){let t=_C.get(e);if(!t){let s=!1;const _ac=new Map;t={offFrame:e.onFrame(r=>{switch(r.type){',
  });
  s = patchUnique(s, f, {
    label: 'bDt refresh catalog on active account / auto / roster change',
    find: 'case"modelLayer":{const{catalogs:i}=_.getState();for(const[l,c]of Object.entries(r.activeProfileByAgent)){const d=i[l];if(!d)continue;const u=Ea(d.defaultModel)?d.defaultModel:null,h=c?`${N_}${c}`:null;u!==h&&e.post({type:"getCatalog",agent:l})}break}case"catalog":{',
    replace:
      'case"modelLayer":{const{catalogs:i}=_.getState();for(const[l,c]of Object.entries(r.activeProfileByAgent)){const d=i[l];if(!d)continue;const u=Ea(d.defaultModel)?d.defaultModel:null,h=c?`${N_}${c}`:null;u!==h&&e.post({type:"getCatalog",agent:l})}break}case"accounts":{const i=r.agent;if(i){const l=Array.isArray(r.accounts)?r.accounts:[],d=`${r.auto?1:0}|${l.find(h=>h.current)?.id??""}|${l.map(h=>`${h.id}:${h.addedAt??""}:${h.subscriptionType??""}`).sort().join(",")}`,c=_ac.get(i);_ac.set(i,d),c!==void 0&&c!==d&&(i==="antigravity"||i in _.getState().catalogs)&&e.post({type:"getCatalog",agent:i,refresh:!0})}break}case"catalog":{',
    already:
      'break}case"accounts":{const i=r.agent;if(i){const l=Array.isArray(r.accounts)?r.accounts:[],d=`${r.auto?1:0}|',
  });

  // Prevent invalid/stale effort when effortByModel[model] is explicitly empty
  s = patchUnique(s, f, {
    label: 'xHs enforce null effort when effortByModel[model] is empty',
    find: 'function xHs(e,t){const n={model:e.defaultModel??null,effort:e.defaultEffort??null};if(!t||t===n.model||!(e.models??[]).some(a=>a.id===t))return n;const s=e.effortByModel?.[t]??e.effort??[];return{model:t,effort:EL(s,e.defaultEffort)??e.defaultEffort??null}}',
    replace:
      'function xHs(e,t){const r=t&&(e.models??[]).some(a=>a.id===t)?t:e.defaultModel??null,i=!!r&&!!e.effortByModel&&Object.prototype.hasOwnProperty.call(e.effortByModel,r),s=i?e.effortByModel[r]??[]:e.effort??[];return{model:r,effort:i&&s.length===0?null:s.length>0?EL(s,e.defaultEffort):e.defaultEffort??null}}',
    already:
      'function xHs(e,t){const r=t&&(e.models??[]).some(a=>a.id===t)?t:e.defaultModel??null,i=!!r&&!!e.effortByModel&&Object.prototype.hasOwnProperty.call(e.effortByModel,r),',
  });

  // v1.2.1 prune #3: Classic workbench right-rail Mini-Apps button & divider (mls, bis)
  s = patchUnique(s, f, {
    label: 'v121 stub mls classic right-rail mini-apps divider and launcher',
    find: 'function mls(){return Pn(t=>t.state!==null)?o.jsxs(o.Fragment,{children:[o.jsx("span",{"aria-hidden":"true",className:"my-0.5 h-px w-5 shrink-0 bg-[var(--edge-subtle)]"}),o.jsx(bis,{vertical:!0,max:5})]}):null}',
    replace: 'function mls(){return null}',
    already: 'function mls(){return null}',
  });
  s = patchUnique(s, f, {
    label: 'v121 stub bis space-apps launcher component',
    find: 'function bis({max:e=5,vertical:t=!0}){const n=fa(),s=Pn(C=>C.state!==null),',
    replace: 'function bis({max:e=5,vertical:t=!0}){return null;const n=fa(),s=Pn(C=>C.state!==null),',
    already: 'function bis({max:e=5,vertical:t=!0}){return null;',
  });

  // v1.2.1 prune #4: Default Files scope to "all" (show all files including agent-created docs)
  s = patchUnique(s, f, {
    label: 'v121 default b6 docs filter scope to all',
    find: 'const m8s=["any","today","7d","30d","90d"],b6={scope:"mine",people:[],kinds:[],formats:[],sessions:[],agents:[],workspaces:[],final:!1,checks:!1,range:"any"};',
    replace:
      'const m8s=["any","today","7d","30d","90d"],b6={scope:"all",people:[],kinds:[],formats:[],sessions:[],agents:[],workspaces:[],final:!1,checks:!1,range:"any"};',
    already:
      'const m8s=["any","today","7d","30d","90d"],b6={scope:"all",people:[],kinds:[],formats:[],sessions:[],agents:[],workspaces:[],final:!1,checks:!1,range:"any"};',
  });
  s = patchUnique(s, f, {
    label: 'v121 default enterDocs scope reset to all',
    find: 'enterDocs:()=>e(t=>t.reveal?{}:t.landing&&Date.now()<t.landing.until?{filters:{...b6,...t.landing.filters},picked:[]}:{filters:{...t.filters,scope:"mine"},picked:[],landing:null}),',
    replace:
      'enterDocs:()=>e(t=>t.reveal?{}:t.landing&&Date.now()<t.landing.until?{filters:{...b6,...t.landing.filters},picked:[]}:{filters:{...t.filters,scope:"all"},picked:[],landing:null}),',
    already:
      'enterDocs:()=>e(t=>t.reveal?{}:t.landing&&Date.now()<t.landing.until?{filters:{...b6,...t.landing.filters},picked:[]}:{filters:{...t.filters,scope:"all"},picked:[],landing:null}),',
  });

  // v1.2.1 prune #6: Document Share popover (cms) & global share popover host (kms)
  s = patchUnique(s, f, {
    label: 'v121 stub cms document share popover',
    find: 'function cms({meta:e,open:t,onClose:n,mayLock:s,anchor:a,phone:r=!1,from:i="doc",added:l=!1,tab:c}){const d=ha(),',
    replace:
      'function cms({meta:e,open:t,onClose:n,mayLock:s,anchor:a,phone:r=!1,from:i="doc",added:l=!1,tab:c}){return null;const d=ha(),',
    already:
      'function cms({meta:e,open:t,onClose:n,mayLock:s,anchor:a,phone:r=!1,from:i="doc",added:l=!1,tab:c}){return null;',
  });
  s = patchUnique(s, f, {
    label: 'v121 stub kms global share popover host',
    find: 'function kms(){const e=pd(n=>n.ask),t=qt()?.session??null;return ',
    replace: 'function kms(){return null;const e=pd(n=>n.ask),t=qt()?.session??null;return ',
    already: 'function kms(){return null;',
  });

  // v1.2.1 prune #7: Disable Turn Island tip eligibility (xzt)
  s = patchUnique(s, f, {
    label: 'v121 stub xzt turn island tip check',
    find: 'function xzt(){const e=globalThis.jay;return e?.setTurnIslandEnabled?e:null}',
    replace: 'function xzt(){return null}',
    already: 'function xzt(){return null}',
  });

  // Neutralize Default-login usage label (usageTitle) across ja/zh/en
  s = patchUnique(s, f, {
    label: 'rename usageTitle (ja)',
    find: 'usageTitle:"デフォルトログインの使用量",',
    replace: 'usageTitle:"使用量",',
    already: 'usageTitle:"使用量",',
  });
  s = patchUnique(s, f, {
    label: 'rename usageTitle (zh)',
    find: 'usageTitle:"默认登录用量",',
    replace: 'usageTitle:"用量",',
    already: 'usageTitle:"用量",',
  });
  s = patchUnique(s, f, {
    label: 'rename usageTitle (en)',
    find: 'usageTitle:"Default-login usage",',
    replace: 'usageTitle:"Usage",',
    already: 'usageTitle:"Usage",',
  });

  // Scrub personal-credit signed-out prompts (zh/en/ja)
  s = patchUnique(s, f, {
    label: 'scrub personal.signedOut (zh)',
    find: 'personal:{name:"个人额度",desc:"Kitsune 的模型额度，开箱即用，不用另外登录。",signedOut:"登录后可用",',
    replace: 'personal:{name:"个人额度",desc:"",signedOut:"",',
    already: 'personal:{name:"个人额度",desc:"",signedOut:"",',
  });
  s = patchUnique(s, f, {
    label: 'scrub personal.signedOut (en)',
    find: 'personal:{name:"Personal credit",desc:"Kitsune\'s model credit. Ready to use, nothing else to sign in to.",signedOut:"Sign in to use it",',
    replace: 'personal:{name:"Personal credit",desc:"",signedOut:"",',
    already: 'personal:{name:"Personal credit",desc:"",signedOut:"",',
  });
  s = patchUnique(s, f, {
    label: 'scrub personal.signedOut (ja)',
    find: 'personal:{name:"個人クレジット",desc:"Kitsune のモデルクレジットです。すぐに使え、別途ログインする必要はありません。",signedOut:"ログインすると使えます",',
    replace: 'personal:{name:"個人クレジット",desc:"",signedOut:"",',
    already: 'personal:{name:"個人クレジット",desc:"",signedOut:"",',
  });
  s = patchUnique(s, f, {
    label: 'scrub cloudLockedReason (ja)',
    find: 'cloudLockedReason:e=>e?"利用できる個人クレジットがまだありません":"ログインすると個人クレジットを利用できます",cloudLockedAction:e=>e?"プランを見る":"ログイン",',
    replace: 'cloudLockedReason:()=>"",cloudLockedAction:()=>"",',
    already: 'cloudLockedReason:()=>"",cloudLockedAction:()=>"",',
  });
  s = patchUnique(s, f, {
    label: 'scrub cloudLockedReason (zh)',
    find: 'cloudLockedReason:t=>t?"还没有可用的个人额度":"登录后可用个人额度",cloudLockedAction:t=>t?"查看套餐":"登录",',
    replace: 'cloudLockedReason:()=>"",cloudLockedAction:()=>"",',
    already: 'cloudLockedReason:()=>"",cloudLockedAction:()=>"",',
  });
  s = patchUnique(s, f, {
    label: 'scrub cloudLockedReason (en)',
    find: 'cloudLockedReason:t=>t?"No personal credit available yet":"Log in to use personal credit",cloudLockedAction:t=>t?"See plans":"Log in",',
    replace: 'cloudLockedReason:()=>"",cloudLockedAction:()=>"",',
    already: 'cloudLockedReason:()=>"",cloudLockedAction:()=>"",',
  });

  // Physically delete dead platform-login / Personal-Plus / deviceConfirm / signOutAll / collab-invite / collab-link i18n keys (zh/en)
  // Keep deleteAccount.err.noEmail (handled above by patchOnce) and keep third-party CLI hub.* / src.account.* intact.
  s = deleteI18nEntries(s, f, {
    label: 'delete dead platform-login and Personal-Plus i18n keys (zh/en)',
    prefixes: [
      'pplus.',
      'traffic.scopeSignedOut',
      'deviceConfirm.',
      'signOutAll.',
      'account.me.',
      'account.seats.',
      'account.redeem.',
      'deleteAccount.err.',
      'collab.invite.',
      'collab.link.',
      'conn.pair.',
      'cloudHint.desk.body',
    ],
    exact: [
      'reauth.signedOut',
      'leaderboard.sync.signedOut',
      'chat.staff.faceDraw.signedOut',
      'conn.ssh.setup.loginNone',
      'connAcc.signedOut',
      'plus.trial.err.signed_out',
      'docs.guest.signInBody',
      'docs.guest.shareSignedIn',
      'docs.share.openSignedIn',
      'docs.share.openSignedInSub',
    ],
    exclude: ['deleteAccount.err.noEmail'],
  });

  return s;
});

// ---------------------------------------------------------------------------
// 7. default-space-zRqZPec6.js, gateway-url-D-wej8PP.js, export-html-s0Y_FPER.js
// ---------------------------------------------------------------------------
editFile('assets/default-space-zRqZPec6.js', (s, f) =>
  patchOnce(s, f, {
    label: 'clear remote rendezvous wss URL',
    find: /M="jay-cloud-target",D="wss:\/\/[^"]+"/,
    replace: 'M="jay-cloud-target",D=""',
    already: 'M="jay-cloud-target",D=""',
  }),
);

editFile('assets/gateway-url-D-wej8PP.js', (s, f) =>
  patchOnce(s, f, {
    label: 'remove external cloud gateway domain check',
    find: /return!!e&&n===e\|\|n==="[^"]+"\|\|n\.endsWith\("[^"]+"\)/,
    replace: 'return!!e&&n===e',
    already: 'return!!e&&n===e}',
  }),
);

editFile('assets/export-html-s0Y_FPER.js', (s, f) =>
  patchOnce(s, f, {
    label: 'clear external share-page URLs in exported HTML',
    find: /const Ce="https:\/\/[^"]+",Te="https:\/\/[^"]+"/,
    replace: 'const Ce="",Te=""',
    already: 'const Ce="",Te=""',
  }),
);

// ---------------------------------------------------------------------------
// 8. back-link-CjrrYOzb.js (leaves email MCP connector catalog untouched!)
// ---------------------------------------------------------------------------
editFile('assets/back-link-CjrrYOzb.js', (s, f) => {
  s = patchOnce(s, f, {
    label: 'clear noreply legacy domain check',
    find: /const iee="users\.noreply\.[^"]+",lee=`@\$\{iee\}`;function GE\(e\)\{return typeof e=="string"&&e\.trim\(\)\.toLowerCase\(\)\.endsWith\(lee\)\}/,
    replace: 'const iee="",lee="";function GE(){return!1}',
    already: 'const iee="",lee="";function GE(){return!1}',
  });
  s = patchOnce(s, f, {
    label: 'clear retired-plan redeem message Zg',
    find: /function Zg\(e\)\{const n=N5\(e\)\.replace\(\/\^https:\\\/\\\/\/,""\);return e==="zh-CN"\?`[^`]+`:e==="ja"\?`[^`]+`:`[^`]+`\}/,
    replace: 'function Zg(){return""}',
    already: 'function Zg(){return""}',
  });
  s = patchOnce(s, f, {
    label: 'neutralize window.open external site fallback',
    find: /u\?\.openSite\?u\.openSite\(P\):window\.open\(`https:\/\/[^`]+\$\{P\}`,"_blank","noopener,noreferrer"\)/,
    replace: 'u?.openSite&&u.openSite(P)',
    already: 'u?.openSite&&u.openSite(P)',
  });
  s = patchOnce(s, f, {
    label: 'clear upstream browser extension store URL Wm',
    find: /const Wm="https:\/\/[^"]+";function hw\(e,n\)\{/,
    replace: 'const Wm="";function hw(e,n){',
    already: 'const Wm="";function hw(e,n){',
  });

  // Prevent invalid/stale effort when effortByModel[model] is explicitly empty or refreshed
  s = patchUnique(s, f, {
    label: 'n4 enforce null effort when effortByModel[model] is empty',
    find: 'function n4(e,n){if(!n||!e)return null;const s=e.models??[],r=n.model!=null&&(s.length===0||s.some(c=>c.id===n.model))?n.model:e.defaultModel??null,o=YB(r&&e.effortByModel?.[r]||e.effort||[]),l=n.effort!=null&&(o.length===0||Vc(o,n.effort))?n.effort:gg(o,e.defaultEffort)??e.defaultEffort??null;return{model:r,effort:l}}',
    replace:
      'function n4(e,n){if(!n||!e)return null;const s=e.models??[],r=n.model!=null&&(s.length===0||s.some(c=>c.id===n.model))?n.model:e.defaultModel??null,u=!!r&&!!e.effortByModel&&Object.prototype.hasOwnProperty.call(e.effortByModel,r),a=u?e.effortByModel[r]??[]:e.effort??[],o=YB(a),l=u&&a.length===0||a.length>0&&o.length===0?null:o.length>0?n.effort!=null&&Vc(o,n.effort)?n.effort:gg(o,e.defaultEffort):n.effort??e.defaultEffort??null;return{model:r,effort:l}}',
    already:
      'function n4(e,n){if(!n||!e)return null;const s=e.models??[],r=n.model!=null&&(s.length===0||s.some(c=>c.id===n.model))?n.model:e.defaultModel??null,u=!!r&&!!e.effortByModel&&Object.prototype.hasOwnProperty.call(e.effortByModel,r),',
  });
  s = patchUnique(s, f, {
    label: 'cle revalidate model and effort on catalog refresh',
    find: 'const W=A.current;if(!W||W.model===O.model&&W.effort===O.effort)return;if(b!==W.model){A.current=null;return}v(O.model);const H=O.model?J.effortByModel?.[O.model]:void 0;g!==W.effort&&(!H||Vc(H,g))||k(O.effort),A.current=O;return}',
    replace:
      'const _inv=!J.modelsUnread&&J.models?.length>0&&b!=null&&!J.models.some(z=>z.id===b),_m=_inv?O.model:b,_has=!!_m&&!!J.effortByModel&&Object.prototype.hasOwnProperty.call(J.effortByModel,_m),_el=_has?J.effortByModel[_m]??[]:J.effort??[];if(_inv){v(O.model);const _ne=_has&&_el.length===0?null:_el.length>0?g!=null&&Vc(_el,g)?g:gg(_el,J.defaultEffort):O.effort;_ne!==g&&k(_ne),A.current=O;return}if(_has&&_el.length===0)g!=null&&k(null);else if(_el.length>0&&g!=null&&!Vc(_el,g))k(gg(_el,J.defaultEffort));const W=A.current;if(!W||W.model===O.model&&W.effort===O.effort)return;if(b!==W.model){A.current=null;return}v(O.model);const _oh=!!O.model&&!!J.effortByModel&&Object.prototype.hasOwnProperty.call(J.effortByModel,O.model),H=_oh?J.effortByModel[O.model]??[]:J.effort??[];_oh&&H.length===0?k(null):g!==W.effort&&(H.length===0||Vc(H,g))||k(O.effort),A.current=O;return}',
    already:
      'const _inv=!J.modelsUnread&&J.models?.length>0&&b!=null&&!J.models.some(z=>z.id===b),_m=_inv?O.model:b,_has=!!_m&&!!J.effortByModel&&Object.prototype.hasOwnProperty.call(J.effortByModel,_m),',
  });
  s = patchUnique(s, f, {
    label: 'cle session-restore enforce effortByModel[H] semantics',
    find: 'const H=T??O.model;v(H);const K=H?J.effortByModel?.[H]:void 0,F=(W!=null&&(!K||Vc(K,W))?W:null)??O.effort;k(F),D===void 0&&S(F);return}',
    replace:
      'const H=T??O.model;v(H);const _kh=!!H&&!!J.effortByModel&&Object.prototype.hasOwnProperty.call(J.effortByModel,H),K=_kh?J.effortByModel[H]??[]:J.effort??[],F=_kh&&K.length===0?null:K.length>0?W!=null&&Vc(K,W)?W:gg(K,J.defaultEffort):W??O.effort;k(F),D===void 0&&S(F);return}',
    already:
      'const H=T??O.model;v(H);const _kh=!!H&&!!J.effortByModel&&Object.prototype.hasOwnProperty.call(J.effortByModel,H),',
  });
  s = patchUnique(s, f, {
    label: 'cle selectModel clear stale effort when effortByModel[O] is empty',
    find: 'B=O=>{v(O),Cj()&&(A.current=null,E.current=null);let Q=g;const X=O?J?.effortByModel?.[O]:void 0;X&&g&&!Vc(X,g)?(Q=gg(X,J?.defaultEffort),k(Q)):!g&&X?.some(q=>q.default&&!q.unavailable)&&(Q=gg(X,null),k(Q)),c(x.current,{model:O,effort:Q})}',
    replace:
      'B=O=>{v(O),Cj()&&(A.current=null,E.current=null);let Q=g;const _xh=!!O&&!!J?.effortByModel&&Object.prototype.hasOwnProperty.call(J.effortByModel,O),X=_xh?J.effortByModel[O]??[]:J?.effort??[];_xh&&X.length===0?(Q=null,g!=null&&k(null)):X.length>0&&g&&!Vc(X,g)?(Q=gg(X,J?.defaultEffort),k(Q)):!g&&X.some(q=>q.default&&!q.unavailable)&&(Q=gg(X,null),k(Q)),c(x.current,{model:O,effort:Q})}',
    already:
      'B=O=>{v(O),Cj()&&(A.current=null,E.current=null);let Q=g;const _xh=!!O&&!!J?.effortByModel&&Object.prototype.hasOwnProperty.call(J.effortByModel,O),',
  });
  s = patchUnique(s, f, {
    label: 'cle return guard sanitize effort before prompt/prewarm/UI',
    find: 'return{agent:f,agentRef:x,catalog:J,model:b,effort:g,selectAgent:U,selectModel:B,selectEffort:_,refreshModels:G,adoptSeededSelection:P}}',
    replace:
      'const _gh=!!b&&!!J?.effortByModel&&Object.prototype.hasOwnProperty.call(J.effortByModel,b),_ge=_gh?J.effortByModel[b]??[]:J?.effort??[],_g=_gh&&_ge.length===0?null:_ge.length>0&&g!=null&&!Vc(_ge,g)?gg(_ge,J?.defaultEffort):g;return{agent:f,agentRef:x,catalog:J,model:b,effort:_g,selectAgent:U,selectModel:B,selectEffort:_,refreshModels:G,adoptSeededSelection:P}}',
    already:
      'return{agent:f,agentRef:x,catalog:J,model:b,effort:_g,selectAgent:U,selectModel:B,selectEffort:_,refreshModels:G,adoptSeededSelection:P}}',
  });

  // Fix misleading settled-turn account badge in xme
  s = patchUnique(s, f, {
    label: 'xme fall back to session.ownAccount on settled turns',
    find: 'h=cq(r),f=xn(),m=oe(k=>a&&h===void 0&&f?k.sessions.find(y=>y.sessionKey===f)?.ownAccount:void 0),x=h??m;',
    replace:
      'h=cq(r),f=xn(),m=oe(k=>h===void 0&&f?k.sessions.find(y=>y.sessionKey===f)?.ownAccount:void 0),x=h??m;',
    already:
      'h=cq(r),f=xn(),m=oe(k=>h===void 0&&f?k.sessions.find(y=>y.sessionKey===f)?.ownAccount:void 0),x=h??m;',
  });
  s = patchUnique(s, f, {
    label: 'xme use generic local route tag instead of live account on settled turns without turnAccount',
    find: 'const v=Qd({agent:e,model:n??null,catalog:c,relay:u,sessionRoute:i,t:l,inSpace:p});if(a&&v?.leg==="direct"&&!v.provider&&u?.agentAccountPerSession?.includes(e)||b===null&&!v?.word)return null;const g=v?.word??l(p?"hub.localRouteTagSpace":"hub.localRouteTag");',
    replace:
      'const v=Qd({agent:e,model:n??null,catalog:c,relay:u,sessionRoute:i,t:l,inSpace:p});if(a&&v?.leg==="direct"&&!v.provider&&u?.agentAccountPerSession?.includes(e)||b===null&&!v?.word)return null;const g=(!a&&v?.leg==="direct"&&!v.provider?null:v?.word)??l(p?"hub.localRouteTagSpace":"hub.localRouteTag");',
    already:
      'const g=(!a&&v?.leg==="direct"&&!v.provider?null:v?.word)??l(p?"hub.localRouteTagSpace":"hub.localRouteTag");',
  });

  // Remove dead cloud quota options ("Kitsune 额度" / "未开通" / "未开启") in local mode
  // and collapse single non-CTA option rows to a non-clickable pill.
  s = patchUnique(s, f, {
    label: 'IL omit unavailable personal/space cloud quota options',
    find: 'h=[{value:"personal",label:e.personalWord,group:u,icon:kr.personal,disabled:!e.servable,...e.servable?{}:{meta:c("未开通","Off","未有効")}}];return e.spaceOffered&&h.push({value:"space",label:e.spaceWord,group:u,icon:kr.space,disabled:!e.spaceAllowed,...e.spaceAllowed?{}:{meta:c("未开启","Off","オフ")}}),',
    replace:
      'h=[];return e.servable&&h.push({value:"personal",label:e.personalWord,group:u,icon:kr.personal}),e.spaceOffered&&e.spaceAllowed&&h.push({value:"space",label:e.spaceWord,group:u,icon:kr.space}),',
    already:
      'h=[];return e.servable&&h.push({value:"personal",label:e.personalWord,group:u,icon:kr.personal}),e.spaceOffered&&e.spaceAllowed&&h.push({value:"space",label:e.spaceWord,group:u,icon:kr.space}),',
  });
  s = patchUnique(s, f, {
    label: 'iRe collapse single non-CTA quota option and guard empty fallback label',
    find: 'leading:kr[o.value],menuMinWidth:184,collapseWhenSingle:!1,ariaLabel:s?"额度来源":r?"支払い元":"Paying with"})',
    replace:
      'leading:kr[o.value],menuMinWidth:184,placeholder:hy(n,o.value),collapseWhenSingle:i.length<=1&&i[0]?.value!=="key-add",ariaLabel:s?"额度来源":r?"支払い元":"Paying with"})',
    already:
      'leading:kr[o.value],menuMinWidth:184,placeholder:hy(n,o.value),collapseWhenSingle:i.length<=1&&i[0]?.value!=="key-add",ariaLabel:s?"额度来源":r?"支払い元":"Paying with"})',
  });
  s = patchUnique(s, f, {
    label: 'KNe omit unavailable personal/space bulk quota options',
    find: 'l=[{value:"personal",group:r,word:e.personalWord,label:i(e.personalWord),icon:kr.personal,disabled:!e.servable,...e.servable?{}:{hint:s?"未开通":a?"未有効":"Off"}}];return e.spaceOffered&&l.push({value:"space",group:r,word:e.spaceWord,label:i(e.spaceWord),icon:kr.space,disabled:!e.spaceAllowed,...e.spaceAllowed?{}:{hint:s?"未开启":a?"オフ":"Off"}}),',
    replace:
      'l=[];return e.servable&&l.push({value:"personal",group:r,word:e.personalWord,label:i(e.personalWord),icon:kr.personal}),e.spaceOffered&&e.spaceAllowed&&l.push({value:"space",group:r,word:e.spaceWord,label:i(e.spaceWord),icon:kr.space}),',
    already:
      'l=[];return e.servable&&l.push({value:"personal",group:r,word:e.personalWord,label:i(e.personalWord),icon:kr.personal}),e.spaceOffered&&e.spaceAllowed&&l.push({value:"space",group:r,word:e.spaceWord,label:i(e.spaceWord),icon:kr.space}),',
  });
  s = patchUnique(s, f, {
    label: 'qNe collapse single non-CTA quota option and guard empty fallback label',
    find: 'options:h,align:"end",menuMinWidth:184,collapseWhenSingle:!1,ariaLabel:`${Nt(e).label} · ${o?"额度来源":i?"支払い元":"Paying with"}`,onChange:v=>{v==="key-add"?n.keyAdd?.():n.choose(e,v,"card-agent")}',
    replace:
      'options:h,align:"end",menuMinWidth:184,placeholder:s5(n,l.value,r),collapseWhenSingle:h.length<=1&&h[0]?.value!=="key-add",ariaLabel:`${Nt(e).label} · ${o?"额度来源":i?"支払い元":"Paying with"}`,onChange:v=>{v==="key-add"?n.keyAdd?.():n.choose(e,v,"card-agent")}',
    already:
      'options:h,align:"end",menuMinWidth:184,placeholder:s5(n,l.value,r),collapseWhenSingle:h.length<=1&&h[0]?.value!=="key-add",ariaLabel:`${Nt(e).label} · ${o?"额度来源":i?"支払い元":"Paying with"}`,onChange:v=>{v==="key-add"?n.keyAdd?.():n.choose(e,v,"card-agent")}',
  });

  // Keep built-in social-data (Live Data) plugin, icon, catalog, usage tab, and toggle intact.
  // Remove ONLY Personal Plus upsell modal/gating (dP) and the login-gated usage error box in ISe/PSe.
  s = patchOnce(s, f, {
    label: 'remove Personal Plus socialDataHeld/dP state in Extensions component',
    find: 'L=oe(ve=>ve.hostState?.socialDataHeld==="personal-plus"),[J,V]=d.useState(!1),',
    replace: '',
    already: (x) => !x.includes('socialDataHeld==="personal-plus"'),
  });
  s = patchOnce(s, f, {
    label: 'keep social-data card toggle unlocked without Personal Plus gating',
    find: 'return ve.id==="social-data"?{...Oe,auth:{kind:"none"},on:D!==!1,...L?{offText:u("pplus.data.held")}:{},...h?{toggle:{disabled:D===void 0,onChange:_e=>_e&&L?V(!0):i.post({type:"setSocialData",enabled:_e})}}:{}}:{...Oe,auth:{kind:"none"},on:ve.id==="computer-use"?be?be.on:h:!0,...be&&h?{toggle:{busy:be.busy,onChange:be.set}}:{}}}),[s,$,D,L,i,h,l,u]),',
    replace:
      'return ve.id==="social-data"?{...Oe,auth:{kind:"none"},on:D!==!1,...h?{toggle:{disabled:D===void 0,onChange:_e=>i.post({type:"setSocialData",enabled:_e})}}:{}}:{...Oe,auth:{kind:"none"},on:ve.id==="computer-use"?be?be.on:h:!0,...be&&h?{toggle:{busy:be.busy,onChange:be.set}}:{}}}),[s,$,D,i,h,l]),',
    already: 'return ve.id==="social-data"?{...Oe,auth:{kind:"none"},on:D!==!1,...h?{toggle:{disabled:D===void 0,onChange:_e=>i.post({type:"setSocialData",enabled:_e})}}:{}}:',
  });
  s = patchOnce(s, f, {
    label: 'remove dP call site in Extensions overlays',
    find: ',J&&t.jsx(dP,{from:"list",t:u,locale:l,onClose:()=>V(!1)})',
    replace: '',
    already: (x) => !x.includes('t.jsx(dP,'),
  });
  s = patchOnce(s, f, {
    label: 'remove Personal Plus socialDataHeld/dP state in yRe',
    find: 'l=oe(H=>H.hostState?.socialDataHeld==="personal-plus"),[c,u]=d.useState(!1),',
    replace: '',
    already: (x) => !x.includes('hostState?.socialDataHeld==="personal-plus"'),
  });
  s = patchOnce(s, f, {
    label: 'remove Personal Plus banner from yRe card',
    find: ',l&&t.jsxs("div",{className:"mt-1.5 text-[12.5px] text-fg-4","data-social-held":"",children:[r("pplus.data.held"),!a&&t.jsxs("button",{type:"button",className:"ml-2 font-medium text-[var(--brand-cta-ink,var(--th-accent))] hover:underline",onClick:()=>u(!0),"data-action":"open-live-data-pplus",children:[r("pplus.data.open")," ›"]})]})',
    replace: '',
    already: (x) => !x.includes('"data-social-held"'),
  });
  s = patchOnce(s, f, {
    label: 'keep yRe social-data toggle unlocked without Personal Plus gating',
    find: 'onChange:H=>H&&l?u(!0):e.post({type:"setSocialData",enabled:H}),label:C(s,"全网数据","Live Data","Live Data")}),c&&t.jsx(dP,{from:"page",t:r,locale:s,onClose:()=>u(!1)})',
    replace: 'onChange:H=>e.post({type:"setSocialData",enabled:H}),label:C(s,"全网数据","Live Data","Live Data")})',
    already: 'onChange:H=>e.post({type:"setSocialData",enabled:H}),label:C(s,"全网数据","Live Data","Live Data")})',
  });
  s = deleteFunctionByPrefix(s, f, {
    label: 'delete dP Personal Plus modal declaration',
    prefix: 'function dP({from:e,t:n,locale:s,onClose:a}){',
    already: (x) => !x.includes('function dP('),
  });
  s = patchOnce(s, f, {
    label: 'remove signed_out login wording from ISe',
    find: 'function ISe(e,n){return e==="signed_out"?C(n,"登录后可查看用量。","Sign in to view usage.","使用量を見るにはログインしてください。"):e==="no_answer"',
    replace: 'function ISe(e,n){return e==="no_answer"',
    already: 'function ISe(e,n){return e==="no_answer"',
  });
  s = patchOnce(s, f, {
    label: 'render empty usage state $Se instead of login error box in PSe',
    find: 'if(!p)return t.jsx(Gr,{children:t.jsxs("div",{className:"flex items-center justify-between gap-3 px-4 py-3.5","data-social-usage-error":o.errorCode??"",',
    replace:
      'if(!p)return o.errorCode==="signed_out"||o.errorCode==="unsupported"?t.jsx($Se,{days:s,locale:a}):t.jsx(Gr,{children:t.jsxs("div",{className:"flex items-center justify-between gap-3 px-4 py-3.5","data-social-usage-error":o.errorCode??"",',
    already: 'if(!p)return o.errorCode==="signed_out"||o.errorCode==="unsupported"?t.jsx($Se,{days:s,locale:a}):t.jsx(Gr,{',
  });

  // Delete platform sign-in error cases in YE (keep connector OAuth & Weixin intact)
  s = patchOnce(s, f, {
    label: 'delete YE mfa-expired case',
    find: /case"mfa-expired":return r\("[^"]+","[^"]+","[^"]+"\);/,
    replace: '',
    already: (x) => !x.includes('case"mfa-expired":'),
  });
  s = patchOnce(s, f, {
    label: 'delete YE not-signed-in case',
    find: /case"not-signed-in":return r\("[^"]+","[^"]+","[^"]+"\);/,
    replace: '',
    already: (x) => !x.includes('case"not-signed-in":'),
  });
  s = patchOnce(s, f, {
    label: 'delete YE device-confirm-expired case',
    find: /case"device-confirm-expired":return r\("[^"]+","[^"]+","[^"]+"\);/,
    replace: '',
    already: (x) => !x.includes('case"device-confirm-expired":'),
  });

  return s;
});

// ---------------------------------------------------------------------------
// 9. index-DFuHRs7B.js & screenshot-B1KVVMiF.js
// ---------------------------------------------------------------------------
editFile('assets/index-DFuHRs7B.js', (s, f) => {
  s = patchOnce(s, f, {
    label: 'neutralize external profile URL builder',
    find: /return Ul\.test\(t\)&&!t\.split\("\/"\)\.some\(a=>\/\^\\\.\+\$\/\.test\(a\)\)\?`https:\/\/[^`]+\$\{t\}`:null/,
    replace: 'return null',
    already: 'const t=e?.trim()??"";return null}function Vl(',
  });
  s = patchOnce(s, f, {
    label: 'scrub revoked reward email message',
    find: /revoked:S\("Your reward was taken back\.[^"]+","你的参与奖励已被收回[^"]+","参加特典が取り消されました。[^"]+"\)/,
    replace: 'revoked:S("Reward unavailable.","奖励不可用。","特典は利用できません。")',
    already: 'revoked:S("Reward unavailable.","奖励不可用。","特典は利用できません。")',
  });
  s = patchOnce(s, f, {
    label: 'scrub account-disabled reward email message',
    find: /"account-disabled":S\("This account can't get rewards\.[^"]+","这个账号领不了奖励[^"]+","このアカウントでは特典を受け取れません。[^"]+"\)/,
    replace: '"account-disabled":S("Not available.","暂不可用。","利用できません。")',
    already: '"account-disabled":S("Not available.","暂不可用。","利用できません。")',
  });
  s = patchOnce(s, f, {
    label: 'clear external base URL id constant',
    find: /od=\/\^\[A-Za-z0-9\]\[A-Za-z0-9-\]\{0,38\}\\\/\[A-Za-z0-9\._-\]\{1,100\}\$\/,id="https:\/\/[^"]+"/,
    replace: 'od=/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\\/[A-Za-z0-9._-]{1,100}$/,id=""',
    already: 'od=/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\\/[A-Za-z0-9._-]{1,100}$/,id=""',
  });
  for (const tok of [
    'A as RH,',
    'RH as AccountAuthSection,',
    'p as UH,',
    'UH as LockedSection,',
    'c as aW,',
    'aW as SignOutEverywhere,',
    'q as CW,',
    'CW as lockedSectionCopy,',
  ]) {
    s = patchOnce(s, f, {
      label: `remove dead barrel re-export ${tok}`,
      find: tok,
      replace: '',
      already: (x) => !x.includes(tok),
    });
  }
  return s;
});

editFile('assets/screenshot-B1KVVMiF.js', (s, f) =>
  patchOnce(s, f, {
    label: 'restrict screenshot link detector to http/https',
    find: /const Is=\/\^\(https\?:\\\/\\\/\|[a-z]+:\)\/i;/,
    replace: 'const Is=/^https?:\\/\\//i;',
    already: 'const Is=/^https?:\\/\\//i;',
  }),
);

// ---------------------------------------------------------------------------
// 10. Remaining i18n bundles with download/support references
// ---------------------------------------------------------------------------
editFile('assets/file-shell-CW3wt3fQ.js', (s, f) => {
  s = patchOnce(s, f, {
    label: 'scrub invp.nudge.client.s1 (zh)',
    find: /"invp\.nudge\.client\.s1":"到 [^"]+ 下载电脑客户端（Mac、Windows、Linux 都有）"/,
    replace: '"invp.nudge.client.s1":"安装 Kitsune 桌面客户端（支持 Mac、Windows、Linux）"',
    already: '"invp.nudge.client.s1":"安装 Kitsune 桌面客户端（支持 Mac、Windows、Linux）"',
  });
  s = patchOnce(s, f, {
    label: 'scrub invp.remind.client (zh)',
    find: /"invp\.remind\.client":`我看你注册了 Kitsune 还没装电脑客户端，三步就能用起来：\n1\. 到 [^`]+`/,
    replace: '"invp.remind.client":""',
    already: '"invp.remind.client":""',
  });
  s = patchOnce(s, f, {
    label: 'scrub invp.nudge.client.s1 (en)',
    find: /"invp\.nudge\.client\.s1":"Get the desktop app at [^"]+"/,
    replace: '"invp.nudge.client.s1":"Install the Kitsune desktop app (Mac, Windows, and Linux)"',
    already: '"invp.nudge.client.s1":"Install the Kitsune desktop app (Mac, Windows, and Linux)"',
  });
  s = patchOnce(s, f, {
    label: 'scrub invp.remind.client (en)',
    find: /"invp\.remind\.client":`[^`]*haven’t installed the desktop app yet[^`]+`/,
    replace: '"invp.remind.client":""',
    already: '"invp.remind.client":""',
  });
  s = deleteI18nEntries(s, f, {
    label: 'delete platform login i18n keys (zh/en)',
    exact: [
      'card.signInBenefit',
      'card.signIn',
      'card.accountMenu',
      'reauth.signedOut',
      'settings.locked.hint',
      'labs.lb.signedOut',
      'labs.lb.signIn',
      'help.appealSignIn',
      'invp.signedOut',
      'invp.remind.onboard',
      'cfg.privacy.desc',
      'privacy.doorHint',
      'conn.stuck.signedOut',
    ],
  });
  return s;
});

editFile('assets/i18n-ja-gfgBqKsF.js', (s, f) =>
  deleteI18nEntries(s, f, {
    label: 'delete platform login i18n keys (ja)',
    exact: [
      'card.signInBenefit',
      'card.signIn',
      'card.accountMenu',
      'settings.locked.hint',
      'labs.lb.signedOut',
      'labs.lb.signIn',
      'cfg.privacy.desc',
      'privacy.doorHint',
      'conn.stuck.signedOut',
    ],
  }),
);

editFile('assets/feedback-i18n-ja-BXUzCpfc.js', (s, f) =>
  deleteI18nEntries(s, f, {
    label: 'delete help.appealSignIn (ja)',
    exact: ['help.appealSignIn'],
  }),
);

editFile('assets/words-ja-IrSt7vSc.js', (s, f) =>
  deleteI18nEntries(s, f, {
    label: 'delete docs guest/share sign-in keys (ja)',
    exact: [
      'docs.guest.signInTitle',
      'docs.guest.signInBody',
      'docs.guest.shareSignedIn',
      'docs.share.openSignedIn',
      'docs.share.openSignedInSub',
    ],
  }),
);

editFile('assets/aux-app-B4EXRWMo.js', (s, f) => {
  s = patchOnce(s, f, {
    label: 'delete spaceGone/signIn keys (zh/en/ja)',
    find: /spaceGone:"[^"]*",signIn:"[^"]*",/g,
    replace: '',
    already: (x) => !x.includes('spaceGone:"') && !x.includes('signIn:"'),
  });
  s = patchOnce(s, f, {
    label: 'remove signIn and spaceGone branches in aux-app main',
    find: 'j?b?s.jsx(I,{title:f,text:r("signIn"),children:n}):N?s.jsx(I,{title:f,text:r(S?"slow":"connecting"),busy:!0,children:S&&n}):p?s.jsx(Y,{id:t,from:d==="launcher"?"installed":"window"}):s.jsxs(I,{title:f,text:r("gone"),children:[n,u]}):s.jsxs(I,{title:f,text:r("spaceGone"),children:[n,u]})',
    replace: 'j?N?s.jsx(I,{title:f,text:r(S?"slow":"connecting"),busy:!0,children:S&&n}):p?s.jsx(Y,{id:t,from:d==="launcher"?"installed":"window"}):s.jsxs(I,{title:f,text:r("gone"),children:[n,u]}):s.jsxs(I,{title:f,text:r("gone"),children:[n,u]})',
    already: (x) => !x.includes('r("signIn")') && !x.includes('r("spaceGone")'),
  });
  return s;
});

editFile('assets/index-BcOibvcg.js', (s, f) => {
  s = patchOnce(s, f, {
    label: 'scrub account.buy.title/tokens (ja)',
    find: '"account.buy.title":"購入","account.buy.tokens":"トークンパックを購入"',
    replace: '"account.buy.title":"","account.buy.tokens":""',
    already: '"account.buy.title":"","account.buy.tokens":""',
  });
  s = patchOnce(s, f, {
    label: 'scrub deleteAccount.err.noEmail (ja)',
    find: /"deleteAccount\.err\.noEmail":"このアカウントにはコードを受け取れるメールアドレスがありません。[^"]+"/,
    replace: '"deleteAccount.err.noEmail":"ローカル版ではアカウント削除は利用できません。"',
    already: '"deleteAccount.err.noEmail":"ローカル版ではアカウント削除は利用できません。"',
  });
  s = deleteI18nEntries(s, f, {
    label: 'delete dead platform-login and Personal-Plus i18n keys (ja)',
    prefixes: [
      'pplus.',
      'traffic.scopeSignedOut',
      'deviceConfirm.',
      'signOutAll.',
      'account.me.',
      'account.seats.',
      'account.redeem.',
      'deleteAccount.err.',
      'collab.invite.',
      'collab.link.',
      'conn.pair.',
      'cloudHint.desk.body',
    ],
    exact: [
      'reauth.signedOut',
      'leaderboard.sync.signedOut',
      'chat.staff.faceDraw.signedOut',
      'conn.ssh.setup.loginNone',
      'connAcc.signedOut',
      'plus.trial.err.signed_out',
    ],
    exclude: ['deleteAccount.err.noEmail'],
  });
  return s;
});

editFile('assets/invite-program-i18n-ja-BBrQ5pxn.js', (s, f) => {
  s = patchOnce(s, f, {
    label: 'scrub invp.nudge.client.s1 (ja)',
    find: /"invp\.nudge\.client\.s1":"[^"]+からデスクトップアプリを入手（Mac、Windows、Linux 対応）"/,
    replace: '"invp.nudge.client.s1":"デスクトップアプリをインストール（Mac、Windows、Linux 対応）"',
    already: '"invp.nudge.client.s1":"デスクトップアプリをインストール（Mac、Windows、Linux 対応）"',
  });
  s = patchOnce(s, f, {
    label: 'scrub invp.remind.client (ja)',
    find: /"invp\.remind\.client":`Kitsune に登録したのに、まだデスクトップアプリをインストールしていないみたいですね。[^`]+`/,
    replace: '"invp.remind.client":""',
    already: '"invp.remind.client":""',
  });
  s = deleteI18nEntries(s, f, {
    label: 'delete invp.signedOut/invp.remind.onboard (ja)',
    exact: ['invp.signedOut', 'invp.remind.onboard'],
  });
  return s;
});

editFile('assets/network-add-words-ja-B0T-rnlX.js', (s, f) => {
  s = patchOnce(s, f, {
    label: 'scrub err.fetch (ja)',
    find: /"err\.fetch":"そのコンピューターでインストーラーをダウンロードできませんでした。[^"]+"/,
    replace: '"err.fetch":"そのコンピューターでインストーラーをダウンロードできませんでした。ネットワーク接続を確認してください。"',
    already: '"err.fetch":"そのコンピューターでインストーラーをダウンロードできませんでした。ネットワーク接続を確認してください。"',
  });
  s = patchOnce(s, f, {
    label: 'scrub err.not-enabled (ja)',
    find: /"err\.not-enabled":"このアカウントでは、まだコンピューターを共同作業スペースにできません。[^"]+"/,
    replace: '"err.not-enabled":"ローカル版ではこの機能は無効です。"',
    already: '"err.not-enabled":"ローカル版ではこの機能は無効です。"',
  });
  return s;
});

// ---------------------------------------------------------------------------
// 11. settings-modal-CejBoFnQ.js (sync displayed app version with package.json)
// ---------------------------------------------------------------------------
editFile('assets/settings-modal-CejBoFnQ.js', (s, f) => {
  const matches = [...s.matchAll(/title:"Kitsune v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?"/g)];
  if (matches.length > 1) {
    throw new Error(`[purify-renderer] Version anchor matched multiple times in ${f}`);
  }
  const target = `title:"Kitsune v${rootPkgVersion}"`;
  s = patchOnce(s, f, {
    label: 'sync Kitsune version title with root package.json',
    find: /title:"Kitsune v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?"/,
    replace: () => target,
    already: target,
  });

  // Physically delete dead locked-section/desktop-app login imports & social-data wiring
  for (const imp of ['A as Tt,', 'c as _t,', 'p as Qt,', 'q as Zt,', 'P as rs,']) {
    s = patchOnce(s, f, {
      label: `remove unused import ${imp}`,
      find: imp,
      replace: '',
      already: (x) => !x.includes(imp),
    });
  }
  s = patchOnce(s, f, {
    label: 'remove signOutAll _t usage',
    find: ',n.login.canLogoutAll&&e.jsx(_t,{client:s,t})',
    replace: '',
    already: (x) => !x.includes('e.jsx(_t,'),
  });
  s = patchOnce(s, f, {
    label: 'remove platform login card Tt usage',
    find: 'e.jsx(Tt,{client:i,t,locale:n,toast:a}),',
    replace: '',
    already: (x) => !x.includes('e.jsx(Tt,'),
  });
  s = patchOnce(s, f, {
    label: 'remove settings sidebar lock flag, title, and lock styling',
    find: /const u=(?:!1|rs\.has\(f\)&&r),m=!t&&s===h,x=be\(f\),j=h==="space"\?o\?\.spaceName\?\?null:x&&o\?o\.counts\[x\]\?\?null:null;return e\.jsxs\("button",\{type:"button","data-settings-page":h,onClick:\(\)=>\{te\("rail"\),c\(f\)\},"aria-current":m,title:(?:void 0|u\?l\("settings\.locked\.hint"\):void 0),className:V\("tap flex h-8 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left text-\[13\.5px\]",m\?"bg-fg font-medium text-\[var\(--surface-0\)\]":u\?"text-fg-5 hover:bg-\[var\(--th-selected-bg\)\] hover:text-fg-3":"text-fg-3 hover:bg-\[var\(--th-selected-bg\)\] hover:text-fg-2"\),/,
    replace:
      'const m=!t&&s===h,x=be(f),j=h==="space"?o?.spaceName??null:x&&o?o.counts[x]??null:null;return e.jsxs("button",{type:"button","data-settings-page":h,onClick:()=>{te("rail"),c(f)},"aria-current":m,className:V("tap flex h-8 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left text-[13.5px]",m?"bg-fg font-medium text-[var(--surface-0)]":"text-fg-3 hover:bg-[var(--th-selected-bg)] hover:text-fg-2"),',
    already: (x) => !x.includes('rs.has(f)') && !x.includes('const u=!1,'),
  });
  s = patchOnce(s, f, {
    label: 'simplify sidebar label/count classes after lock removal',
    find: 'e.jsx("span",{className:j&&!u?"shrink-0":"min-w-0 flex-1 truncate",children:l(ie[h])}),j&&!u&&e.jsx("span",',
    replace: 'e.jsx("span",{className:j?"shrink-0":"min-w-0 flex-1 truncate",children:l(ie[h])}),j&&e.jsx("span",',
    already: 'e.jsx("span",{className:j?"shrink-0":"min-w-0 flex-1 truncate",children:l(ie[h])}),j&&e.jsx("span",',
  });
  s = patchOnce(s, f, {
    label: 'delete settings.locked.hint lock icon JSX',
    find: ',u&&e.jsx("span",{className:"ml-auto shrink-0 text-fg-5","aria-label":l("settings.locked.hint"),children:e.jsx(wa,{})})',
    replace: '',
    already: (x) => !x.includes('settings.locked.hint'),
  });
  s = patchOnce(s, f, {
    label: 'delete privacy.doorHint span JSX',
    find: ',e.jsx("span",{className:"block truncate text-[12px] leading-4 text-fg-5",children:s("privacy.doorHint")})',
    replace: '',
    already: (x) => !x.includes('privacy.doorHint'),
  });
  s = patchOnce(s, f, {
    label: 'bypass rs.has(v)&&S sign-in gate in settings content pane',
    find: '):rs.has(v)&&S?e.jsx(Qt,{copy:Zt(v,a),onSignIn:()=>c("account")}):Ls()})',
    replace: '):Ls()})',
    already: 'count:y=>Qe(n,y,M)}}):Ls()})',
  });
  s = patchOnce(s, f, {
    label: 'delete labs.lb.signedOut and labs.lb.signIn branch',
    find: /:r\.reason==="signed_out"\?j=(?:null|\{state:"signed-out",text:s\("labs\.lb\.signedOut"\),\.\.\.n\?\{action:\{label:s\("labs\.lb\.signIn"\),onClick:\(\)=>n\("account"\)\}\}:\{\}\}):r\.load==="failed"/,
    replace: ':r.load==="failed"',
    already: (x) => !x.includes('r.reason==="signed_out"'),
  });

  return s;
});

// ---------------------------------------------------------------------------
// 11b. doc-stage-0qgziWt0.js & starter-CO6ywkCF.js
//      (v1.2.1 prune #1 & #6: doc detail share button & share/link/chat menus)
// ---------------------------------------------------------------------------
editFile('assets/doc-stage-0qgziWt0.js', (s, f) => {
  s = patchUnique(s, f, {
    label: 'v121 remove share, link, chat from doc-stage we menu',
    find: 'we=[[...n?[{id:"share",icon:s.jsx(L,{name:"share",size:k}),label:d("docs.row.share"),run:l}]:[],...ve?[{id:"save",icon:s.jsx(Je,{size:k,fill:oe?"currentColor":"none","aria-hidden":!0}),label:d(oe?"docs.saved.remove":"docs.saved.add"),run:()=>void Ze(x,e.id,!oe,{from:n?"phone-menu":"menu",kind:e.kind})}]:[],{id:"link",icon:s.jsx(L,{name:"copyLink",size:k}),label:d("docs.row.copyLink"),run:()=>void It(e.id)},...ne?[{id:"chat",icon:s.jsx(L,{name:"toChat",size:k}),label:d("docs.row.sendChat"),run:p}]:[],...M&&e.kind!=="collection"?',
    replace:
      'we=[[...ve?[{id:"save",icon:s.jsx(Je,{size:k,fill:oe?"currentColor":"none","aria-hidden":!0}),label:d(oe?"docs.saved.remove":"docs.saved.add"),run:()=>void Ze(x,e.id,!oe,{from:n?"phone-menu":"menu",kind:e.kind})}]:[],...M&&e.kind!=="collection"?',
    already:
      'we=[[...ve?[{id:"save",icon:s.jsx(Je,{size:k,fill:oe?"currentColor":"none","aria-hidden":!0}),label:d(oe?"docs.saved.remove":"docs.saved.add"),run:()=>void Ze(x,e.id,!oe,{from:n?"phone-menu":"menu",kind:e.kind})}]:[],...M&&e.kind!=="collection"?',
  });
  s = patchUnique(s, f, {
    label: 'v121 remove link, chat from doc-stage Oe app menu',
    find: '...e.app?.url?[{id:"web",icon:s.jsx(Ao,{size:k,"aria-hidden":!0}),label:Z("app.web"),run:()=>void Zt(e,n?"phone":"menu")}]:[],...X.copy?[{id:"link",icon:s.jsx(L,{name:"copyLink",size:k}),label:Z("app.copy"),run:X.copy}]:[],...ne?[{id:"chat",icon:s.jsx(L,{name:"toChat",size:k}),label:d("docs.row.sendChat"),run:p}]:[],...X.hand?',
    replace:
      '...e.app?.url?[{id:"web",icon:s.jsx(Ao,{size:k,"aria-hidden":!0}),label:Z("app.web"),run:()=>void Zt(e,n?"phone":"menu")}]:[],...X.hand?',
    already:
      '...e.app?.url?[{id:"web",icon:s.jsx(Ao,{size:k,"aria-hidden":!0}),label:Z("app.web"),run:()=>void Zt(e,n?"phone":"menu")}]:[],...X.hand?',
  });
  s = patchUnique(s, f, {
    label: 'v121 remove top-right share button [data-sd-share] from doc-stage hs toolbar',
    find: '"data-sd-save":xe?"on":"off",children:s.jsx(Je,{fill:xe?"currentColor":"none",style:xe?{color:"var(--brand-cta)"}:void 0})}),!e.sharedToYou&&e.kind!=="app"&&(r?s.jsx(Re,{ref:X,size:"md",label:o("docs.row.share"),onClick:()=>c(g=>!g),"aria-haspopup":"dialog","aria-expanded":j,"data-sd-share":"",children:s.jsx(L,{name:"share"})}):s.jsx(be,{ref:X,size:"sm",tone:"primary",leading:s.jsx(L,{name:"share",size:14}),className:"sd-bar-share",title:f("head.shareHint"),onClick:()=>c(g=>!g),"aria-expanded":j,"data-sd-share":"",children:o("docs.row.share")})),s.jsx(Re,{ref:ve,size:"md",label:o("docs.head.more"),',
    replace:
      '"data-sd-save":xe?"on":"off",children:s.jsx(Je,{fill:xe?"currentColor":"none",style:xe?{color:"var(--brand-cta)"}:void 0})}),s.jsx(Re,{ref:ve,size:"md",label:o("docs.head.more"),',
    already:
      '"data-sd-save":xe?"on":"off",children:s.jsx(Je,{fill:xe?"currentColor":"none",style:xe?{color:"var(--brand-cta)"}:void 0})}),s.jsx(Re,{ref:ve,size:"md",label:o("docs.head.more"),',
  });
  return s;
});

editFile('assets/starter-CO6ywkCF.js', (s, f) => {
  s = patchUnique(s, f, {
    label: 'v121 remove art-chat, art-share, art-link, art-link-ver from starter artifact menu',
    find: 'return v.push({id:"art-chat",label:t("b.sendToChat"),icon:a.jsx(z,{name:"toChat",size:12}),onClick:()=>void Ds(d,{kind:"docs",docs:[{id:c.id,rev:m?p:null}]}),group:n}),u&&v.push({id:"art-share",label:s("docs.row.share"),icon:a.jsx(z,{name:"share",size:12}),onClick:()=>void _s(d,c.id,"viewer")}),v.push({id:"art-link",label:t("b.copyLink"),icon:a.jsx(z,{name:"copyLink",size:12}),onClick:()=>void pe(c.id,null)}),m&&v.push({id:"art-link-ver",label:t("b.copyVerLink"),icon:a.jsx(z,{name:"copyLink",size:12}),onClick:()=>void pe(c.id,p)}),v.push({id:"art-download",label:t("b.downloadVer"),icon:a.jsx(z,{name:"download",size:12}),onClick:()=>void Je(d,c.id,x,l)}),',
    replace:
      'return v.push({id:"art-download",label:t("b.downloadVer"),icon:a.jsx(z,{name:"download",size:12}),onClick:()=>void Je(d,c.id,x,l),group:n}),',
    already:
      'return v.push({id:"art-download",label:t("b.downloadVer"),icon:a.jsx(z,{name:"download",size:12}),onClick:()=>void Je(d,c.id,x,l),group:n}),',
  });
  return s;
});

// ---------------------------------------------------------------------------
// 12. Recompute vendor/renderer/integrity.json & vendor/manifest.json
//     Only hashes changed files unless --verify is passed (0ms when unchanged).
// ---------------------------------------------------------------------------
if (verifyAll || changedFiles.size > 0) {
  const integrityPath = path.join(rendererDir, 'integrity.json');
  if (fs.existsSync(integrityPath)) {
    const prevJson = fs.readFileSync(integrityPath, 'utf8');
    const integrity = JSON.parse(prevJson);
    let updatedEntries = 0;
    if (integrity && typeof integrity.files === 'object' && integrity.files) {
      const targets = verifyAll
        ? Object.keys(integrity.files)
        : [...changedFiles].filter((rel) => Object.prototype.hasOwnProperty.call(integrity.files, rel));
      for (const rel of targets) {
        const meta = integrity.files[rel];
        const target = path.join(rendererDir, rel);
        if (!fs.existsSync(target)) continue;
        const buf = fs.readFileSync(target);
        const size = buf.length;
        const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
        if (!meta || meta.size !== size || meta.sha256 !== sha256) {
          integrity.files[rel] = { size, sha256 };
          updatedEntries += 1;
        }
      }
    }
    if (updatedEntries > 0) {
      const nextJson = JSON.stringify(integrity, null, 2) + '\n';
      if (nextJson !== prevJson) {
        fs.writeFileSync(integrityPath, nextJson, 'utf8');
        console.log(`[purify-renderer] updated integrity.json (${updatedEntries} entries refreshed)`);
      }
    } else if (verifyAll) {
      console.log('[purify-renderer] integrity.json verified up to date');
    }
  }

  const manifestPath = path.join(vendorDir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    const prevJson = fs.readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(prevJson);
    let updatedEntries = 0;
    if (manifest && Array.isArray(manifest.files)) {
      const manifestTargets = verifyAll
        ? null
        : new Set([...changedFiles].map((rel) => `renderer/${rel}`).concat('renderer/integrity.json'));
      for (const entry of manifest.files) {
        if (!entry || typeof entry.file !== 'string') continue;
        if (manifestTargets ? !manifestTargets.has(entry.file) : !entry.file.startsWith('renderer/')) continue;
        const target = path.join(vendorDir, entry.file);
        if (!fs.existsSync(target)) continue;
        const buf = fs.readFileSync(target);
        const bytes = buf.length;
        const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
        if (entry.bytes !== bytes || entry.sha256 !== sha256) {
          entry.bytes = bytes;
          entry.sha256 = sha256;
          updatedEntries += 1;
        }
      }
    }
    if (updatedEntries > 0) {
      const nextJson = JSON.stringify(manifest, null, 2) + '\n';
      if (nextJson !== prevJson) {
        fs.writeFileSync(manifestPath, nextJson, 'utf8');
        console.log(`[purify-renderer] updated manifest.json (${updatedEntries} entries refreshed)`);
      }
    }
  }
}

console.log(
  `[purify-renderer] done: filesChanged=${stats.filesChanged}, applied=${stats.patchesApplied}, already=${stats.patchesAlready}`,
);
