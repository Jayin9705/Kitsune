// Idempotent UI upgrade script for Kitsune workbench renderer.
// Applies:
//   A. Composer footer layout (v5 — Option A+ Micro-HUD Pill System):
//      1. Unified 24px pill grammar across workspace/git, left quota pill, and right merged HUD capsule.
//      2. Left Dual-Window Quota Pill (`5h 93% │ 7d 72%`) opening native `Qo` Account Quota popover
//         with dynamic Plan Tier Badge (`ULTRA`/`PRO`/`MAX`/`PLUS`/`FREE`), exact reset clock,
//         7d-blocked banner, and Manage Accounts footer link.
//      3. Right Merged Single Capsule (`[ ⚡ 86 t/s │ 98% 缓存 │ ○ 16% ]`) opening unified 360px
//         Context & Inference Monitor `Qo` popover (Context Window w/ 85% tick, 2x2 TTFT/TPS/Peak/Duration
//         KPI cards, Prompt Cache 3-color bar + token breakdown, cumulative totals/cost, native `_ce` breakdown).
//      4. Right-side icon-rail account quota display ([data-rail-tool="quota"]) removed.
//      5. Native `Qo` `i2t` positioning enhanced with `align: "end"` for crisp right-edge alignment.
//   B. Work Log (工作日志) module replacement for the legacy "事项" (`items`) tab:
//      1. Replaces `m.tab.items`, `m.tab.itemsBar`, `chat.tab.items` i18n labels (zh/en/ja).
//      2. Swaps left-rail icon to `book-open` (`Vw` / `P7`) and clears legacy item badges.
//      3. Lazy-mounts `WorklogSidebar` in `reading-zoom-qwdZ1T5c.js` (`b$`) and `WorklogStage`
//         in `desktop-app-CxaLn7oG.js` (`HR`) from `./worklog-ui.js` (deduped against React 19).
//      4. Builds `worklog-ui.js` (when `src/worklog/index.tsx` exists), injects marker-bounded
//         `src/worklog/worklog.css` into `index-Y0VoBNNF.css`, and upserts `worklog-ui.js` into
//         `vendor/renderer/integrity.json` and `vendor/manifest.json`.
//   C. Kitsune v1.2.2 Extras UI (Fox-Top Update Micro-Badge + Settings -> System Cards + Cross-Agent Model Sharing):
//      1. Builds `kitsune-extras-ui.js` (`src/extras/index.tsx`, deduped against React 19).
//      2. Lazy-mounts `RailUpdateBadge` inside `.mx-rail` (`Ij`) in `desktop-app-CxaLn7oG.js`
//         and harmonizes `DY` startup status hydration / legacy floating toast suppression.
//      3. Lazy-mounts `SystemExtras` (Version & Auto-Update + Session Auto-Title cards) inside
//         `Ja` in `settings-modal-CejBoFnQ.js` while keeping `title:"Kitsune vX.Y.Z"` intact.
//      4. Lazy-mounts `ModelShareHubAction` + per-card `ModelShareCardAction` in `locked-section-Dwrh7pYh.js`
//         (`LiteAccountsHub` & per-agent `Rh`), adds `"hub.keyOrigin.account-share"` i18n labels (zh/en/ja),
//         and persists live CLI install progress/logs in `yr(t)` across Settings modal close/reopen.
//      5. Injects marker-bounded `src/extras/extras.css` into `index-Y0VoBNNF.css` and upserts
//         `assets/kitsune-extras-ui.js` into `integrity.json` and `manifest.json`.
//   D. Kitsune v1.2.5 Agent Dispatch (智能体协同调度):
//      1. Adds 6th primary left-rail tab `dispatch` right below `extensions` (non-colliding relay icon),
//         bumps rail localStorage keys `portable.v3 -> portable.v4`, folds middle `.mx-col` sidebar,
//         and adds zh/en/ja i18n labels (`协同调度` / `Agent Dispatch` / `エージェント連携`).
//      2. Registers `Fe("dispatch.open", agentId)` navigation command and lazy-mounts
//         `AgentDispatchStage` (with native `BrandIcon: Yn`) in `desktop-app-CxaLn7oG.js` (`pD`).
//      3. Lazy-mounts `AgentDispatchPickerBadge` (left agent row) and `AgentDispatchToolbarControl`
//         (Composer toolbar right next to Thinking Effort `Une`, with native `BrandIcon: qt`)
//         in `back-link-CjrrYOzb.js`.
//      4. Upgrades sidebar session trees (`WP`, `sje`, `Ki` in `back-link-CjrrYOzb.js`) to fork-style
//         curved connectors, native CLI `BrandIcon` + corner status dot on dispatched sub-sessions,
//         ecoReleased suppression & legacy `⚡ ` title strip, always-visible parent disclosure chevron,
//         and a compact clickable fork-count + chevron pill visible in both collapsed and expanded states.
//   E. Kitsune v1.2.7 Account Management 5h/7d Quota Reset Countdown & Exact Clock:
//      1. Injects `kitsuneResolveQuotaResetMs` / `kitsuneFmtQuotaReset` / `kitsuneGetQuotaResetInfo`
//         into `locked-section-Dwrh7pYh.js` supporting `resetAt`/`resetsAt`/`reset_at`/`resetTime`
//         (ISO, epoch s/ms, numeric string, protobuf `{ seconds }`) + `resetAfterSeconds` anchored to `capturedAt`/WeakMap.
//      2. Adds 60s live `nowTick` timer + split countdown/exact-clock footers in BOTH `LiteAccountsHub`
//         and per-agent `Rh` (`renderQuotaSection`) across 2x2 compact, 1-col full, and budget cells.
//      3. Adds tabular-nums `.lite-quota-foot.is-split`, `.lite-quota-cd`, `.lite-quota-clock` CSS in `index-Y0VoBNNF.css`.
//      4. Hardens `kitsuneLeftQuotaInner` in `back-link-CjrrYOzb.js` to accept `resetsAt` & numeric `capturedAt` (Vibe parity).
//   F. Built-in `kitsune` Default Agent UI & 5-Mode Permission Restoration (`plan` / `auto` / `acceptEdits` / `workspace` / `bypassPermissions`):
//      1. Registers `kitsune` in `triage-pending-lCQ0IVcJ.js` (`yI` fox mark reuse, `Tgt` metadata, `q9e`, en/zh i18n)
//         and `index-BcOibvcg.js` (ja i18n), `back-link-CjrrYOzb.js` (`AX`/`EX`/`_E`/`Mp` wire mirror),
//         and `locked-section-Dwrh7pYh.js` (`Hh` defaults set).
//      2. Restores visible 3-mode permission controls (`工作区` / `自动` / `全权限`) in Composer (`eS`/`Ace`/`Ece` + mobile
//         route bar + CSS visibility), Settings -> Agents top-level Default Agent Permission (`anchor="agents.approval"`),
//         per-agent `qh` (`Xe` 3-mode selector & dynamic hint), agent card `gp` summary, and Settings Search `aJ`.
//
// Safe to run repeatedly (`node scripts/patch-ui.mjs` or `--verify`).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildWorklogUi,
  readWorklogCss,
  spliceWorklogCss,
  stripWorklogCssBlock,
  WORKLOG_ENTRY,
  WORKLOG_UI_REL,
} from './build-worklog-ui.mjs';
import {
  buildExtrasUi,
  EXTRAS_ENTRY,
  EXTRAS_UI_REL,
  readExtrasCss,
  refreshRendererManifests,
  spliceExtrasCss,
  stripExtrasCssBlock,
} from './build-extras-ui.mjs';
import {
  buildV4DesignCss,
  buildV4DispatchRailIcon,
  buildV4RuntimeJs,
  loadV4IconPath,
  patchV4AppearanceNotes,
  patchV4BackLink,
  patchV4DesktopApp,
  patchV4IndexHtml,
  patchV4IndexJa,
  patchV4LockedSection,
  patchV4PhosphorLucide,
  patchV4SettingsModal,
  patchV4TriageLiveBoard,
  patchV4TriagePending,
  spliceV4Css,
  stripV4CssBlock,
  syncV4Fonts,
} from './v4-design-patch.mjs';
import { patchDocumentActionsForFile } from './patch-document-actions.mjs';
import { patchLocalOwnerForFile } from './patch-local-owner.mjs';
import { patchBotsForFile } from './patch-bots.mjs';
import { patchUsageStatsRenderer } from './patch-usage-stats.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const customVendorEnv = process.env.KITSUNE_VENDOR_DIR ? path.resolve(process.env.KITSUNE_VENDOR_DIR) : null;
const vendorDir = customVendorEnv ?? path.join(root, 'vendor');
const rendererDir = path.join(vendorDir, 'renderer');

const verifyAll = process.argv.includes('--verify');
const stats = { filesChanged: 0, applied: 0, already: 0 };
const changedFiles = new Set();

function findBalancedEnd(str, openIdx, openCh, closeCh) {
  let depth = 0;
  let inStr = null;
  let esc = false;
  for (let i = openIdx; i < str.length; i += 1) {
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

function patchFunctionOnce(src, fileLabel, { label, startPrefix, afterSuffix, replace, already }) {
  if (already && src.includes(already)) {
    stats.already += 1;
    return src;
  }
  const startIdx = src.indexOf(startPrefix);
  if (startIdx === -1) {
    throw new Error(`[patch-ui] function anchor not found in ${fileLabel}: ${label}`);
  }
  if (src.indexOf(startPrefix, startIdx + startPrefix.length) !== -1) {
    throw new Error(`[patch-ui] function anchor matched multiple times in ${fileLabel}: ${label}`);
  }
  const parenOpen = src.indexOf('(', startIdx);
  const parenClose = parenOpen !== -1 ? findBalancedEnd(src, parenOpen, '(', ')') : -1;
  const braceOpen = parenClose !== -1 ? src.indexOf('{', parenClose + 1) : -1;
  const braceClose = braceOpen !== -1 ? findBalancedEnd(src, braceOpen, '{', '}') : -1;
  if (braceClose === -1) {
    throw new Error(`[patch-ui] unbalanced function body in ${fileLabel}: ${label}`);
  }
  if (afterSuffix && !src.startsWith(afterSuffix, braceClose + 1)) {
    throw new Error(`[patch-ui] unexpected suffix after function in ${fileLabel}: ${label}`);
  }
  stats.applied += 1;
  return src.slice(0, startIdx) + replace + src.slice(braceClose + 1);
}

function patchOnce(src, fileLabel, { label, find, replace, already }) {
  if (already && src.includes(already)) {
    stats.already += 1;
    return src;
  }
  const candidates = Array.isArray(find) ? find : [find];
  for (const needle of candidates) {
    const idx = src.indexOf(needle);
    if (idx === -1) continue;
    if (src.indexOf(needle, idx + needle.length) !== -1) {
      throw new Error(`[patch-ui] anchor matched multiple times in ${fileLabel}: ${label}`);
    }
    stats.applied += 1;
    return src.slice(0, idx) + replace + src.slice(idx + needle.length);
  }
  throw new Error(`[patch-ui] anchor not found in ${fileLabel}: ${label}`);
}

function editRendererFile(relPath, fn, { optionalInSandbox = false } = {}) {
  const full = path.join(rendererDir, relPath);
  if (optionalInSandbox && customVendorEnv && !fs.existsSync(full)) {
    return;
  }
  const before = fs.readFileSync(full, 'utf8');
  const after = fn(before, relPath);
  if (after !== before) {
    fs.writeFileSync(full, after, 'utf8');
    stats.filesChanged += 1;
    changedFiles.add(relPath);
    console.log(`[patch-ui] patched ${relPath}`);
  }
}

// ---------------------------------------------------------------------------
// Custom helper components injected into back-link-CjrrYOzb.js (v8 — Decode TPS + Spike-Free Live Streaming TPS)
// ---------------------------------------------------------------------------
const INJECTED_HELPERS = [
  '/*kitsune-ui-v8*/',
  'const kitsuneAccReq=new WeakMap,kitsuneUsageTs=new WeakMap,kitsuneTtfbMap=new Map;',
  'function kitsuneFmtDuration(secs){',
  'if(!Number.isFinite(secs)||secs<=0)return"";',
  'const mins=Math.max(1,Math.round(secs/60));',
  'if(mins<60)return`${mins}m`;',
  'const hrs=Math.floor(mins/60),rm=mins%60;',
  'if(hrs<24)return rm?`${hrs}h ${rm}m`:`${hrs}h`;',
  'const days=Math.floor(hrs/24),rh=hrs%24;',
  'return rh?`${days}d ${rh}h`:`${days}d`;',
  '}',
  'function kitsunePad2(n){return String(n).padStart(2,"0");}',
  'function kitsuneFmtExactClock(ms,nowMs,zh,ja){',
  'if(!Number.isFinite(ms)||ms<=0)return"";',
  'const dt=new Date(ms),now=new Date(Number.isFinite(nowMs)?nowMs:Date.now());',
  'const hh=kitsunePad2(dt.getHours()),mm=kitsunePad2(dt.getMinutes());',
  'if(dt.getFullYear()===now.getFullYear()&&dt.getMonth()===now.getMonth()&&dt.getDate()===now.getDate()){',
  'return`${zh||ja?"今日":"Today"} ${hh}:${mm}`;',
  '}',
  'return`${kitsunePad2(dt.getMonth()+1)}/${kitsunePad2(dt.getDate())} ${hh}:${mm}`;',
  '}',
  'function kitsuneNormPlan(raw){',
  'if(typeof raw!=="string")return null;',
  'const cleaned=raw.trim()',
  '.replace(/^(?:Google[\\s_-]+AI|Claude|ChatGPT|OpenAI|Anthropic|Antigravity|Gemini|Codex|Cursor)[\\s_-]+/i,"")',
  '.replace(/^self[_ -]?serve[_ -]+/i,"")',
  '.replace(/^(business|enterprise)_\\w+$/i,"$1")',
  '.replace(/[_-]+/g," ")',
  '.replace(/\\s+/g," ")',
  '.trim()',
  '.replace(/\\bpro(lite|max)\\b/gi,"pro $1")',
  '.replace(/^ent\\d+$/i,"enterprise");',
  'if(!cleaned)return null;',
  'const lo=cleaned.toLowerCase();',
  'const tier=/\\bultra\\b/.test(lo)?"ultra":/\\bmax\\b/.test(lo)?"max":/\\bpro\\b/.test(lo)?"pro":/\\b(plus|team|enterprise|business)\\b/.test(lo)?"max":/\\b(free|hobby|starter|trial|basic)\\b/.test(lo)?"free":"other";',
  'return{label:cleaned.toUpperCase(),tier};',
  '}',
  'function kitsuneShortWinLabel(label,idx,secs){',
  'const s=typeof label==="string"?label.trim():"";',
  'if(/^5\\s*h|5\\s*小时|session|short/i.test(s))return"5h";',
  'if(/^7\\s*d|7\\s*天|week|long/i.test(s))return"7d";',
  'if(/^\\d+\\s*(?:mo|[mhdw])$/i.test(s))return s.replace(/\\s+/g,"").toLowerCase();',
  'if(s&&s.length<=4)return s;',
  'if(typeof secs==="number"&&Number.isFinite(secs)&&secs>0)return secs<=28800?"5h":"7d";',
  'return idx===0?"5h":"7d";',
  '}',
  'function kitsuneWinTitle(label,tFn,zh,ja){',
  'const s=typeof label==="string"?label.trim():"";',
  'const m=/^(\\d+)\\s*(mo|h|d|m)(?:\\s+(.*))?$/i.exec(s);',
  'if(m){',
  'const num=m[1],u=m[2].toLowerCase(),tail=m[3]?` ${m[3]}`:"";',
  'if(zh)return`${num} ${u==="h"?"小时":u==="d"?"天":u==="mo"?"个月":"分钟"}窗口${tail}`;',
  'if(ja)return`${num}${u==="h"?"時間":u==="d"?"日間":u==="mo"?"ヶ月":"分"}ウィンドウ${tail}`;',
  'return`${num}-${u==="h"?"hour":u==="d"?"day":u==="mo"?"month":"min"} window${tail}`;',
  '}',
  'return s&&typeof tFn==="function"?tJ(s,tFn):s;',
  '}',
  'function kitsuneFmtSec(ms){',
  'if(typeof ms!=="number"||!Number.isFinite(ms)||ms<0)return null;',
  'const s=ms/1e3;',
  'return s<10?s.toFixed(2):s<100?s.toFixed(1):String(Math.round(s));',
  '}',
  'function kitsuneFmtDurationMs(ms){',
  'if(typeof ms!=="number"||!Number.isFinite(ms)||ms<=0)return null;',
  'const s=ms/1e3;',
  'if(s<10)return{val:s.toFixed(1),unit:"s"};',
  'const ts=Math.round(s);',
  'if(ts<60)return{val:String(ts),unit:"s"};',
  'const mins=Math.floor(ts/60),rs=ts%60;',
  'return{val:rs?`${mins}m ${rs}`:`${mins}m`,unit:rs?"s":""};',
  '}',
  'function kitsuneTtfbTier(ms,zh,ja){',
  'if(typeof ms!=="number"||!Number.isFinite(ms)||ms<0)return null;',
  'if(ms<1e3)return{cls:"ok",label:zh?"极快":ja?"高速":"Fast"};',
  'if(ms<=3e3)return{cls:"warn",label:zh?"正常":ja?"通常":"Normal"};',
  'return{cls:"err",label:zh?"偏慢":ja?"低速":"Slow"};',
  '}',
  'function kitsuneFmtCost(usd){',
  'if(typeof usd!=="number"||!Number.isFinite(usd)||usd<=0)return null;',
  'return usd<0.01?`$${usd.toFixed(4)}`:usd<10?`$${usd.toFixed(2)}`:`$${usd.toFixed(1)}`;',
  '}',
  'function kitsuneCtxTier(p){',
  'const n=Number.isFinite(p)?Math.max(0,p):0;',
  'return n>85?"err":n>75?"orange":n>=50?"warn":"ok";',
  '}',
  'function kitsuneFmtTok(n){',
  'const v=typeof n==="number"&&Number.isFinite(n)?Math.max(0,Math.round(n)):0;',
  'return typeof Ts==="function"?Ts(v):v>=1e6?`${(v/1e6).toFixed(1)}M`:v>=1e3?`${(v/1e3).toFixed(1)}k`:String(v);',
  '}',
  'function kitsuneFmtWinTok(n){',
  'const v=typeof n==="number"&&Number.isFinite(n)?Math.max(0,Math.round(n)):0;',
  'if(v>=1e6){if(v%1e6===0)return`${v/1e6}M`;if(v%1e5===0)return`${(v/1e6).toFixed(1)}M`;return`${(v/1e6).toFixed(2).replace(/\\.?0+$/,"")}M`;}',
  'const s=kitsuneFmtTok(v);',
  'return typeof sS==="function"?sS(s):s.replace(/\\.0(?=[kM]$)/,"");',
  '}',
  'function kitsuneTtfbKey(sessionKey,taskId,startedAt){',
  'if(!sessionKey)return"";',
  'if(typeof taskId==="string"&&taskId)return`${sessionKey}#${taskId}`;',
  'if(typeof startedAt==="number"&&Number.isFinite(startedAt)&&startedAt>0)return`${sessionKey}@${startedAt}`;',
  'return sessionKey;',
  '}',
  'function kitsuneIsSeparateThoughtAgent(agent){',
  'const a=typeof agent==="string"?agent.trim().toLowerCase():"";',
  'return a==="antigravity"||a==="gemini"||a.startsWith("antigravity-")||a.startsWith("gemini-");',
  '}',
  'function kitsuneEffectiveOut(o){',
  'if(!o)return 0;',
  'const out=Number(o.output)||0;',
  'const reas=kitsuneIsSeparateThoughtAgent(o.agent)?(Number(o.reasoning)||0):0;',
  'return out+reas;',
  '}',
  'function kitsuneDecodeMs(o){',
  'if(!o)return null;',
  'const dur=Number(o.durationMs);',
  'if(!Number.isFinite(dur)||dur<=0)return null;',
  'const ttfb=typeof o.ttfbMs==="number"&&Number.isFinite(o.ttfbMs)&&o.ttfbMs>0?o.ttfbMs:0;',
  'return ttfb>0&&dur-ttfb>=100?dur-ttfb:dur;',
  '}',
  'function kitsuneEstimateTokens(text,reasoning){',
  'const s=(typeof text==="string"?text:"")+(typeof reasoning==="string"?reasoning:"");',
  'if(!s)return 0;',
  'let cjk=0;',
  'for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);if((c>=12288&&c<=40959)||(c>=44032&&c<=55215)||(c>=63744&&c<=64255)||(c>=65280&&c<=65519))cjk++;}',
  'return Math.round(cjk*0.7+(s.length-cjk)*0.25);',
  '}',
  'function kitsuneLiveTokenCount(estTokens,usage,agent){',
  'const est=typeof estTokens==="number"&&Number.isFinite(estTokens)&&estTokens>0?estTokens:0;',
  'if(usage&&typeof usage==="object"){',
  'const uOut=Number(usage.outputTokens??usage.output)||0;',
  'const uReas=kitsuneIsSeparateThoughtAgent(agent)?(Number(usage.reasoningTokens??usage.reasoning)||0):0;',
  'const exact=uOut+uReas;',
  'if(exact>0)return Math.max(exact,est);',
  '}',
  'return est;',
  '}',
  'function kitsuneStepLiveTps(st,now,tokens,hasOut){',
  'const t=typeof tokens==="number"&&Number.isFinite(tokens)&&tokens>0?tokens:0;',
  'const ts=typeof now==="number"&&Number.isFinite(now)?now:Date.now();',
  'if(!hasOut&&t<=0)return null;',
  'if(!st.firstOutTs){st.firstOutTs=ts;st.lastChunkTs=ts;st.lastTokens=t;st.scoredTokens=0;st.activeMs=0;return null;}',
  'if(!Number.isFinite(st.scoredTokens))st.scoredTokens=0;',
  'if(t<st.lastTokens){',
  'st.lastChunkTs=ts;st.lastTokens=t;',
  '}else if(t>st.lastTokens){',
  'const dt=Math.max(0,ts-st.lastChunkTs),delta=t-st.lastTokens;',
  'const maxDelta=Math.max(120,dt*1.2);',
  'if(dt>0&&dt<=1500&&delta<=maxDelta){',
  'st.activeMs+=dt;st.scoredTokens+=delta;st.lastChunkTs=ts;st.lastTokens=t;',
  '}else if(dt===0){',
  'if(delta>120)st.lastTokens=t;',
  '}else{',
  'st.lastChunkTs=ts;st.lastTokens=t;',
  '}',
  '}',
  'return st.activeMs>=400&&st.scoredTokens>=4?Math.min(2000,st.scoredTokens/(st.activeMs/1e3)):null;',
  '}',
  'function kitsuneRecordTtfb(key,ms){',
  'if(!key||typeof ms!=="number"||!Number.isFinite(ms)||ms<0)return;',
  'kitsuneTtfbMap.delete(key);kitsuneTtfbMap.set(key,ms);',
  'if(kitsuneTtfbMap.size>128){const first=kitsuneTtfbMap.keys().next();if(!first.done)kitsuneTtfbMap.delete(first.value);}',
  '}',
  'function kitsuneSumUsage(rows){',
  'const u={calls:0,meteredCalls:0,unpricedCalls:0,input:0,output:0,reasoning:0,cacheRead:0,cacheWrite:0,costUsd:0};',
  'for(const o of rows){',
  'u.calls++;',
  'for(const k of ["input","output","reasoning","cacheRead","cacheWrite"])u[k]+=Number(o[k])||0;',
  'if(o.usage==="metered"){u.meteredCalls++;if(typeof o.costUsd==="number"&&Number.isFinite(o.costUsd))u.costUsd+=o.costUsd;else u.unpricedCalls++;}',
  '}',
  'return u;',
  '}',
  'function kitsuneUsageView(u,agent){',
  'if(!u||!u.calls)return null;',
  'const fresh=Number(u.input)||0,read=Number(u.cacheRead)||0,write=Number(u.cacheWrite)||0,think=Number(u.reasoning)||0;',
  'const out=kitsuneEffectiveOut({agent,output:u.output,reasoning:think}),prompt=fresh+read+write;',
  'return{fresh,read,write,think,out,total:prompt+out,hitPct:prompt>0?read/prompt*100:null,costUsd:Number(u.costUsd)||0,metered:u.meteredCalls||0,unpriced:u.unpricedCalls||0};',
  '}',
  'function kitsuneCostText(v,zh,ja){',
  'if(!v||v.metered<=0)return"—";',
  'if(v.unpriced>=v.metered)return zh?"无标价":ja?"価格なし":"No price";',
  'return`${v.unpriced>0?"≥":"≈"} ${kitsuneFmtCost(v.costUsd)??"$0"}`;',
  '}',
  'function kitsuneSummarizeTraffic(rows,total,sessionTotals){',
  'const list=Array.isArray(rows)?rows:[];',
  'const rate=set=>{let out=0,ms=0;for(const o of set){out+=kitsuneEffectiveOut(o);ms+=kitsuneDecodeMs(o);}return ms>0&&out>0?out/(ms/1e3):null;};',
  'const timed=o=>o.usage==="metered"&&kitsuneDecodeMs(o)!=null&&kitsuneEffectiveOut(o)>0;',
  'const valid=list.filter(o=>o&&o.usage!=="failed"),newest=valid[0]||null;',
  'const turn=newest?valid.filter(o=>o===newest||newest.turnId!=null&&o.turnId===newest.turnId):[];',
  'const metered=valid.filter(timed),turnTimed=turn.filter(timed);',
  'const first=turn[turn.length-1];',
  'const durations=turn.map(o=>o.durationMs).filter(ms=>typeof ms==="number"&&ms>0);',
  'const extra={',
  'agent:newest?.agent||null,',
  'latestTurnId:newest?.turnId??null,',
  'latestModel:newest?.model||null,',
  'latestEffort:newest?.effort||null,',
  'latestIsMetered:turnTimed.length>0,',
  'latestDurationMs:durations.length?durations.reduce((a,b)=>a+b,0):null,',
  'latestTtfbMs:typeof first?.ttfbMs==="number"&&Number.isFinite(first.ttfbMs)&&first.ttfbMs>=0?first.ttfbMs:null,',
  'turn:kitsuneUsageView(kitsuneSumUsage(turn),newest?.agent),',
  'session:kitsuneUsageView(sessionTotals??kitsuneSumUsage(valid),newest?.agent),',
  'totalRows:Math.max(Number(total)||0,list.length),',
  '};',
  'if(!metered.length)return{state:list.some(o=>o&&o.usage==="pending")?"pending":valid.length?"untimed":"none",...extra};',
  'return{state:"known",latest:rate(turnTimed.length?turnTimed:metered.slice(0,1)),average:rate(metered),calls:metered.length,of:extra.totalRows,...extra};',
  '}',
  'let kitsuneUsageSeq=0;',
  'async function kitsuneLoadUsage(client,sessionKey){',
  'const sid=sessionKey.slice(sessionKey.indexOf(":")+1),toMs=Date.now(),fromMs=toMs-toMs%864e5-365*864e5;',
  'const base={fromMs,toMs,filter:{sessions:[sid]}},tag=`ctx-usage-${toMs}-${++kitsuneUsageSeq}`;',
  'const ask=(type,reply,extra,id)=>ft(client,{type,...base,...extra,reqId:id},reply,{match:m=>m.reqId===id});',
  'const loadRows=async()=>{',
  'const rows=[];let cursor=0,total=0;',
  'for(;;){',
  'const page=await ask("listTrafficCalls","trafficCalls",{cursor,limit:500},`${tag}-c${cursor}`);',
  'rows.push(...page.rows);total=page.total;',
  'const newest=rows.find(o=>o.usage!=="failed"),last=rows[rows.length-1];',
  'if(page.nextCursor==null||newest&&(newest.turnId==null||last.turnId!==newest.turnId))return{rows,total};',
  'cursor=page.nextCursor;',
  '}',
  '};',
  'const[stats,calls]=await Promise.all([ask("getTrafficStats","trafficStats",{bucket:"week",groupBy:"kind",lean:!0},`${tag}-s`),loadRows()]);',
  'return kitsuneSummarizeTraffic(calls.rows,calls.total,stats.stats.totals);',
  '}',
  'function kitsuneParseResetTs(v){',
  'if(v==null)return NaN;',
  'if(v instanceof Date){const t=v.getTime();return Number.isFinite(t)&&t>0?t:NaN;}',
  'if(typeof v==="number")return Number.isFinite(v)&&v>0?(v<1e12?v*1e3:v):NaN;',
  'if(typeof v==="string"){',
  'const s=v.trim();',
  'if(!s)return NaN;',
  'if(/^\\d+(?:\\.\\d+)?$/.test(s)){const n=Number(s);return Number.isFinite(n)&&n>0?(n<1e12?n*1e3:n):NaN;}',
  'const p=Date.parse(s);',
  'return Number.isFinite(p)&&p>0?p:NaN;',
  '}',
  'if(typeof v==="object"&&v.seconds!=null){',
  'const sec=Number(v.seconds);',
  'if(!Number.isFinite(sec)||sec<=0)return NaN;',
  'const nanos=Number(v.nanos);',
  'const ms=(sec<1e12?sec*1e3:sec)+(Number.isFinite(nanos)&&nanos>0?Math.floor(nanos/1e6):0);',
  'return Number.isFinite(ms)&&ms>0?ms:NaN;',
  '}',
  'return NaN;',
  '}',
  'function kitsuneBoltIcon(){',
  'return t.jsx("svg",{width:"11",height:"11",viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:"2.2",strokeLinecap:"round",strokeLinejoin:"round",className:"kitsune-bolt-ic","aria-hidden":"true",children:t.jsx("polygon",{points:"13 2 3 14 12 14 11 22 21 10 12 10 13 2"})});',
  '}',
  'function kitsuneGearIcon(){',
  'return t.jsxs("svg",{width:"12",height:"12",viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:"1.9",strokeLinecap:"round",strokeLinejoin:"round",className:"shrink-0","aria-hidden":"true",children:[t.jsx("circle",{cx:"12",cy:"12",r:"3"}),t.jsx("path",{d:"M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.04 1.4 1.15.04 0 .07.01.11.01H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"})]});',
  '}',
  'const kitsuneLeftQuotaInner=d.memo(function kitsuneLeftQuotaInner({client:e,agent:n,model:s,t:a}){',
  'const r=fy(e),o=oe(k=>k.usage.find(y=>y.agent===n)??null),i=oe(k=>k.locale),zh=i==="zh-CN",ja=i==="ja";',
  'd.useEffect(()=>{if(!e||!n||r[n])return;let q=kitsuneAccReq.get(e);if(q&&q.has(n))return;try{e.post({type:"listAccounts"});if(!q){q=new Set;kitsuneAccReq.set(e,q);}q.add(n);}catch{}},[e,n,r]);',
  'const f=r[n]??null,m=f?.accounts?.find(k=>k.current)??f?.accounts?.[0]??null;',
  'const x=m?.usage?.ok?m.usage:o?.ok?o:f?.defaultUsage?.ok?f.defaultUsage:null;',
  'const b=d.useMemo(()=>{',
  'if(!x?.ok)return[];',
  'const k=vA(x,s??null),raw=k?[k.short,k.long].filter(Boolean):(x.windows??[]).filter(y=>y&&y.usedPercent!=null&&y.label!=="Extra").slice(0,2);',
  'if(!raw.length)return[];',
  'const cap=kitsuneParseResetTs(x.capturedAt);',
  'let anc=Number.isFinite(cap)&&cap>0?cap:kitsuneUsageTs.get(x);',
  'if(anc==null){anc=Date.now();kitsuneUsageTs.set(x,anc);}',
  'return raw.map(w=>{',
  'let rms=NaN;',
  'for(const rk of["resetAt","resetsAt","reset_at","resets_at","resetTime","reset_time"]){const p=kitsuneParseResetTs(w[rk]);if(Number.isFinite(p)&&p>0){rms=p;break;}}',
  'const hasAt=Number.isFinite(rms)&&rms>0;',
  'const rasRaw=w.resetAfterSeconds??w.resetInSeconds??w.reset_in_seconds;',
  'const ras=typeof rasRaw=="number"&&Number.isFinite(rasRaw)&&rasRaw>0?rasRaw:(typeof rasRaw=="string"&&/^\\d+(?:\\.\\d+)?$/.test(rasRaw.trim())&&Number(rasRaw.trim())>0?Number(rasRaw.trim()):null);',
  'const ems=hasAt?rms:ras!=null?anc+ras*1e3:NaN;',
  'return{w,hasAt,rms:hasAt?rms:NaN,ems};',
  '});',
  '},[x,s]);',
  'const hasWin=b.length>0;',
  'const[u,p]=d.useState(()=>Date.now());',
  'd.useEffect(()=>{if(!hasWin)return;p(Date.now());const k=setInterval(()=>p(Date.now()),6e4);return()=>clearInterval(k)},[hasWin]);',
  'if(!hasWin)return null;',
  'const agentLbl=Nt(n)?.label||n;',
  'const acctName=m?cc(m):(zh?"本机账号":ja?"ローカル":"Local");',
  'const acctTag=acctName&&acctName.toLowerCase()!==agentLbl.toLowerCase()?`${agentLbl} · ${acctName}`:agentLbl;',
  'const plan=kitsuneNormPlan(m?.rental?.plan??m?.usage?.planType??m?.subscriptionType??x?.planType??null);',
  'const rows=b.map((item,idx)=>{',
  'const k=item.w,ems=item.ems,expired=Number.isFinite(ems)&&ems>0&&ems<=u;',
  'const used=expired?0:Math.max(0,Math.min(100,Number(k.usedPercent)||0));',
  'const rem=Math.max(0,Math.min(100,Math.round((100-used)*10)/10));',
  'const pctBar=`${Math.round(rem)}%`;',
  'const pctExact=Number.isInteger(rem)?`${rem}%`:`${rem.toFixed(1)}%`;',
  'const tone=rem<=15?"err":rem<=35?"warn":"ok";',
  'const secs=Number.isFinite(ems)&&ems>u?Math.round((ems-u)/1e3):null;',
  'const cd=secs!=null&&secs>0?kitsuneFmtDuration(secs):"";',
  'const shortLbl=kitsuneShortWinLabel(k.label,idx,secs);',
  'const winTitle=[kitsuneWinTitle(k.label||shortLbl,a,zh,ja),k.detail||""].filter(Boolean).join(" · ");',
  'const exactClock=Number.isFinite(ems)&&ems>u?kitsuneFmtExactClock(ems,u,zh,ja):"";',
  'const relText=cd?(zh?`${cd} 后重置`:ja?`${cd} 後リセット`:`Resets in ${cd}`):(expired?(zh?"已重置":ja?"リセット済み":"Reset"):"");',
  'return{idx,k,rem,pctBar,pctExact,tone,shortLbl,winTitle,exactClock,relText};',
  '});',
  'let tightIdx=0,minRem=101;',
  'for(const row of rows){if(row.rem<minRem||(row.rem===minRem&&row.shortLbl==="7d")){minRem=row.rem;tightIdx=row.idx;}}',
  'const worstTone=minRem<=15?"err":minRem<=35?"warn":"ok";',
  'const w5=rows.find(row=>row.shortLbl==="5h"),w7=rows.find(row=>row.shortLbl==="7d");',
  'const blocked7d=!!(w7&&w7.rem<=0&&w5&&w5.rem>0);',
  'const popTitle=zh?"账号额度":ja?"アカウント枠":"Account Quota";',
  'const remWord=zh?"剩余":ja?"残り":"left";',
  'const manageLbl=zh?"管理账号与额度":ja?"アカウントと枠を管理":"Manage accounts & quota";',
  'const ariaLabel=`${popTitle} · ${rows.map(row=>`${row.shortLbl} ${row.pctExact}`).join(" · ")}`;',
  'const trigKids=[];',
  'rows.forEach((row,idx)=>{',
  'if(idx>0)trigKids.push(t.jsx("span",{className:"kitsune-lq-sep","aria-hidden":"true"},`sep-${idx}`));',
  'trigKids.push(t.jsxs("span",{className:`kitsune-lq-win${row.idx===tightIdx?" is-tightest":""}`,"data-quota-rem":row.tone,"data-quota-win":row.shortLbl,children:[',
  't.jsx("span",{className:"kitsune-lq-tag",children:row.shortLbl}),',
  't.jsx("span",{className:`kitsune-lq-pct is-${row.tone}`,children:row.pctBar}),',
  't.jsx("span",{className:"kitsune-lq-track","aria-hidden":"true",children:t.jsx("span",{className:`kitsune-lq-fill is-${row.tone}`,style:{width:`${row.rem}%`}})}),',
  't.jsx("span",{className:`kitsune-lq-dot is-${row.tone}`,"aria-hidden":"true"})',
  ']},`${row.shortLbl}-${idx}`));',
  '});',
  'return t.jsx(Qo,{side:"top",align:"start",width:300,clickOnly:!0,sheetTitle:popTitle,sheetZoom:!1,cardClassName:"kitsune-pop-card",content:({close:cl})=>t.jsxs("div",{className:"kitsune-qpop","data-kitsune-quota-popover":"",children:[',
  't.jsxs("div",{className:"kitsune-qpop-hd",children:[',
  't.jsxs("div",{className:"kitsune-qpop-title-grp",children:[',
  't.jsx("span",{className:"kitsune-pop-title",children:popTitle}),',
  'plan&&t.jsx("span",{className:`kitsune-plan-badge is-${plan.tier}`,"data-quota-plan":plan.tier,children:plan.label})',
  ']}),',
  't.jsx("span",{className:"kitsune-qpop-acct",title:acctTag,children:acctTag})',
  ']}),',
  't.jsxs("div",{className:"kitsune-qpop-body",children:[',
  'rows.map(row=>t.jsxs("div",{className:"kitsune-qpop-win",children:[',
  't.jsxs("div",{className:"kitsune-qpop-wrow",children:[',
  't.jsx("span",{className:"kitsune-qpop-wname",children:row.winTitle}),',
  't.jsxs("span",{className:"kitsune-qpop-wrem",children:[t.jsx("span",{className:"kitsune-qpop-wrem-lbl",children:remWord}),t.jsx("span",{className:`kitsune-qpop-wrem-val is-${row.tone}`,children:row.pctExact})]})',
  ']}),',
  't.jsx("div",{className:"kitsune-qpop-track","aria-hidden":"true",children:t.jsx("div",{className:`kitsune-qpop-fill is-${row.tone}`,style:{width:`${row.rem}%`}})}),',
  '(row.relText||row.exactClock)&&t.jsxs("div",{className:"kitsune-qpop-meta",children:[',
  't.jsx("span",{children:row.relText}),',
  't.jsx("span",{children:row.exactClock})',
  ']})',
  ']},`pop-${row.shortLbl}-${row.idx}`)),',
  'blocked7d&&t.jsx("div",{className:"kitsune-qpop-warn","data-quota-blocked":"7d",children:zh?"7 天额度已用尽，当前受限":ja?"7日間の上限に達したため制限中":"7-day quota exhausted — requests currently blocked"})',
  ']}),',
  't.jsxs("button",{type:"button",className:"kitsune-qpop-foot",onClick:()=>{cl(),St("settings.open","agents")},children:[',
  't.jsxs("span",{className:"kitsune-qpop-foot-l",children:[t.jsx(kitsuneGearIcon,{}),t.jsx("span",{children:manageLbl})]}),',
  't.jsx("span",{className:"kitsune-qpop-chev","aria-hidden":"true",children:"›"})',
  ']})',
  ']}),children:t.jsx("button",{type:"button","data-composer-left-quota":n,"aria-label":ariaLabel,className:`kitsune-pill kitsune-left-quota${worstTone!=="ok"?` is-${worstTone}`:""}`,children:trigKids})});',
  '});',
  'const kitsuneLeftQuota=d.memo(function kitsuneLeftQuota({agent:e,model:n,t:s}){',
  'const a=ir()?.client??null;',
  'return a&&e?t.jsx(kitsuneLeftQuotaInner,{client:a,agent:e,model:n,t:s}):null;',
  '});',
  'const kitsuneRightHud=d.memo(function kitsuneRightHud({gauge:e,busy:n,sessionKey:s,modelLabel:ml,effort:ef,compactAt,t:a}){',
  'const[tr,setTr]=d.useState(null);',
  'const[cliTtfb,setCliTtfb]=d.useState(()=>s?kitsuneTtfbMap.get(s)??null:null);',
  'const[liveTps,setLiveTps]=d.useState(null);',
  'const[liveElapsedMs,setLiveElapsedMs]=d.useState(null);',
  'const[bd,setBd]=d.useState({state:"off"});',
  'const q=oe(k=>k.locale),zh=q==="zh-CN",ja=q==="ja";',
  'const loadFn=e?.speed?.load??null,usedTok=e?.usedTokens??0,cRead=e?.cache?.read??-1,cFresh=e?.cache?.fresh??-1,liveHasOut=!!e?.liveHasOutput,liveStart=e?.liveStartedAt??null,liveTaskId=typeof e?.liveTaskId==="string"&&e.liveTaskId?e.liveTaskId:null,liveEstTok=e?.liveEstTokens??0,liveTtfbMs=typeof e?.liveTtfbMs==="number"&&Number.isFinite(e.liveTtfbMs)&&e.liveTtfbMs>=0?e.liveTtfbMs:null;',
  'const seqRef=d.useRef(0),bdSeqRef=d.useRef(0);',
  'const stRef=d.useRef({key:void 0,load:null,busy:void 0,lastAt:0,timer:null,switched:!0});',
  'const tfRef=d.useRef({key:void 0,turnKey:"",busy:!1,startTs:0,recorded:!1,prevUsed:0});',
  'const liveRef=d.useRef({turnKey:"",firstOutTs:0,lastChunkTs:0,lastTokens:0,scoredTokens:0,activeMs:0});',
  'const onBd=e?.onBreakdown;',
  'd.useEffect(()=>()=>{seqRef.current+=1;if(stRef.current.timer){clearTimeout(stRef.current.timer);stRef.current.timer=null;}},[]);',
  'd.useEffect(()=>{bdSeqRef.current+=1;setBd({state:"off"});},[onBd,s]);',
  'd.useEffect(()=>{',
  'if(!n){liveRef.current={turnKey:"",firstOutTs:0,lastChunkTs:0,lastTokens:0,scoredTokens:0,activeMs:0};setLiveTps(null);setLiveElapsedMs(null);return;}',
  'const turnKey=kitsuneTtfbKey(s,liveTaskId,liveStart);',
  'if(liveRef.current.turnKey!==turnKey){liveRef.current={turnKey,firstOutTs:0,lastChunkTs:0,lastTokens:0,scoredTokens:0,activeMs:0};setLiveTps(null);}',
  'const rate=kitsuneStepLiveTps(liveRef.current,Date.now(),liveEstTok,liveHasOut);',
  'if(rate!=null)setLiveTps(rate);',
  '},[s,n,liveHasOut,liveStart,liveTaskId,liveEstTok]);',
  'd.useEffect(()=>{',
  'if(!n)return;',
  'const anchor=liveStart&&liveStart>0?liveStart:(tfRef.current.startTs||Date.now());',
  'const tick=()=>setLiveElapsedMs(Math.max(0,Date.now()-anchor));',
  'tick();const iv=setInterval(tick,500);return()=>clearInterval(iv);',
  '},[n,s,liveStart,liveTaskId]);',
  'd.useEffect(()=>{',
  'const tf=tfRef.current;',
  'const turnKey=kitsuneTtfbKey(s,liveTaskId,liveStart);',
  'if(tf.key!==s){',
  'tf.key=s;tf.busy=!!n;tf.turnKey=n?turnKey:"";tf.prevUsed=usedTok;',
  'if(n){',
  'const cached=turnKey?kitsuneTtfbMap.get(turnKey)??null:null;',
  'if(cached!=null){tf.startTs=liveStart||Date.now();tf.recorded=!0;setCliTtfb(cached);}',
  'else if(liveHasOut){tf.startTs=liveStart||Date.now();tf.recorded=!0;setCliTtfb(null);}',
  'else{tf.startTs=liveStart||Date.now();tf.recorded=!1;setCliTtfb(null);}',
  '}else{',
  'tf.startTs=0;tf.recorded=!1;setCliTtfb(s?kitsuneTtfbMap.get(s)??null:null);',
  '}',
  'return;',
  '}',
  'if(n){',
  'const isNewTurn=!tf.busy||(turnKey&&turnKey!==tf.turnKey);',
  'if(isNewTurn){',
  'tf.busy=!0;tf.turnKey=turnKey;tf.prevUsed=usedTok;',
  'const cached=turnKey?kitsuneTtfbMap.get(turnKey)??null:null;',
  'if(cached!=null){tf.startTs=liveStart||Date.now();tf.recorded=!0;setCliTtfb(cached);}',
  'else if(liveHasOut){',
  'if(liveStart&&liveStart>0&&turnKey&&kitsuneTtfbMap.has(turnKey)===!1&&Date.now()-liveStart<3e4){',
  'const ms=Math.max(0,Date.now()-liveStart);',
  'tf.startTs=liveStart;tf.recorded=!0;kitsuneRecordTtfb(turnKey,ms);if(s)kitsuneRecordTtfb(s,ms);setCliTtfb(ms);',
  '}else{tf.startTs=liveStart||Date.now();tf.recorded=!0;setCliTtfb(null);}',
  '}else{tf.startTs=liveStart||Date.now();tf.recorded=!1;setCliTtfb(null);}',
  '}',
  'if(!tf.recorded&&tf.startTs>0&&(liveHasOut||usedTok>tf.prevUsed)){',
  'const ms=Math.max(0,Date.now()-tf.startTs);',
  'tf.recorded=!0;',
  'if(turnKey)kitsuneRecordTtfb(turnKey,ms);',
  'if(s)kitsuneRecordTtfb(s,ms);',
  'setCliTtfb(ms);',
  '}',
  '}else if(tf.busy){tf.busy=!1;}',
  '},[s,n,liveHasOut,liveStart,liveTaskId,usedTok]);',
  'const triggerRefresh=d.useCallback(clearNonKnown=>{',
  'const st=stRef.current;',
  'if(!st.load)return;',
  'if(st.timer){clearTimeout(st.timer);st.timer=null;}',
  'st.lastAt=Date.now();',
  'const req=++seqRef.current;',
  'st.load().then(f=>{',
  'if(seqRef.current!==req)return;',
  'if(f&&(f.state==="known"||f.totalRows>0)){st.switched=!1;setTr(f);}',
  'else if(clearNonKnown||st.switched||(f&&f.state==="none")){setTr(null);}',
  '},()=>{',
  'if(seqRef.current!==req)return;',
  'if(clearNonKnown||st.switched)setTr(null);',
  '});',
  '},[]);',
  'd.useEffect(()=>{',
  'const st=stRef.current;',
  'const keyChanged=st.key!==s,loadChanged=st.load!==loadFn,wasBusy=st.busy;',
  'st.key=s;st.load=loadFn;st.busy=n;',
  'if(!loadFn){seqRef.current+=1;if(st.timer){clearTimeout(st.timer);st.timer=null;}st.lastAt=0;st.switched=!0;setTr(null);return;}',
  'if(keyChanged){',
  'seqRef.current+=1;if(st.timer){clearTimeout(st.timer);st.timer=null;}st.lastAt=0;st.switched=!0;setTr(null);',
  'st.timer=setTimeout(()=>triggerRefresh(!0),350);return;',
  '}',
  'if(loadChanged){',
  'seqRef.current+=1;if(st.timer){clearTimeout(st.timer);st.timer=null;}',
  'st.timer=setTimeout(()=>triggerRefresh(st.switched),350);return;',
  '}',
  'if(n){',
  'if(st.timer)return;',
  'const rem=wasBusy===!0?2500-(Date.now()-st.lastAt):2500;',
  'st.timer=setTimeout(()=>triggerRefresh(!1),rem>0?rem:2500);return;',
  '}',
  'if(st.timer){clearTimeout(st.timer);st.timer=null;}',
  'st.timer=setTimeout(()=>triggerRefresh(wasBusy===!0?!1:st.switched),350);',
  '},[loadFn,s,n,usedTok,cRead,cFresh,triggerRefresh]);',
  'const runBd=d.useCallback(()=>{',
  'if(!onBd)return;',
  'const req=++bdSeqRef.current;',
  'setBd(prev=>({state:"loading",prev:prev.state==="ok"?prev.b:null}));',
  'onBd().then(b=>{bdSeqRef.current===req&&setBd({state:"ok",b});},err=>{bdSeqRef.current===req&&setBd({state:"error",error:err instanceof Error?err.message:String(err)});});',
  '},[onBd]);',
  'const hideBd=d.useCallback(()=>{bdSeqRef.current+=1;setBd({state:"off"});},[]);',
  'if(!e)return null;',
  'const L=(z,j,n0)=>zh?z:ja?j:n0;',
  'const r=Number.isFinite(e.percent)?Math.max(0,e.percent):0;',
  'const compacted=!!e.compacted,overflow=!compacted&&r>100,ctxTier=compacted?"ok":kitsuneCtxTier(r);',
  'const winTok=typeof e.windowTokens==="number"&&e.windowTokens>0?e.windowTokens:null;',
  'const remTok=winTok!=null&&!compacted?Math.max(0,winTok-usedTok):null;',
  'const spd=tr&&tr.state==="known"?tr:null,turnU=tr?.turn??null,sessU=tr?.session??null;',
  'const isPrevTurn=!!(n&&turnU&&liveTaskId&&tr.latestTurnId!==liveTaskId);',
  'const hitPct=turnU?turnU.hitPct:compacted?null:e.cache?.hitPercent??null;',
  'const ttfbMs=n?(liveTtfbMs??cliTtfb??null):(tr?.latestTtfbMs??cliTtfb??null);',
  'const ttfbSec=kitsuneFmtSec(ttfbMs),ttfbInfo=kitsuneTtfbTier(ttfbMs,zh,ja);',
  'const isLiveSpeed=!!(n&&liveTps!=null);',
  'const displayTps=isLiveSpeed?liveTps:(spd?spd.latest:null);',
  'const isLiveDur=!!(n&&liveElapsedMs!=null&&liveElapsedMs>0);',
  'const durInfo=kitsuneFmtDurationMs(isLiveDur?liveElapsedMs:(tr?.latestDurationMs??null));',
  'const turns=typeof e.turns==="number"&&e.turns>0?e.turns:0;',
  'const subTurns=turns>0?L(`第 ${turns} 轮`,`第 ${turns} ターン`,`Turn ${turns}`):null;',
  'const subtitle=[ml||tr?.latestModel,ef||tr?.latestEffort,subTurns].filter(Boolean).join(" · ");',
  'const popTitle=L("上下文与用量","コンテキストと使用量","Context & Usage");',
  'const cacheWord=L("缓存","キャッシュ","cache");',
  'const ctxPctBar=compacted?"0%":`${r>0&&r<10?r.toFixed(1):Math.round(r)}%`;',
  'const bdOpen=!!onBd&&bd.state!=="off";',
  'const bdData=bd.state==="ok"?bd.b:bd.state==="loading"?bd.prev:null;',
  'const hasSpeedSeg=displayTps!=null,hasCacheSeg=hitPct!=null;',
  'const fullTok=v=>`${Math.round(v).toLocaleString("en-US")} tokens`;',
  'const tokCell=v=>v==null?t.jsx("span",{className:"kitsune-use-num is-empty",children:"—"}):t.jsx("span",{className:"kitsune-use-num",title:fullTok(v),children:kitsuneFmtTok(v)});',
  'const useRow=(label,dot,pick,cls)=>t.jsxs("div",{className:`kitsune-use-row${cls?` ${cls}`:""}`,children:[t.jsxs("span",{className:"kitsune-use-lbl",children:[dot&&t.jsx("span",{className:`kitsune-dot is-${dot}`}),label]}),tokCell(turnU?pick(turnU):null),tokCell(sessU?pick(sessU):null)]});',
  'const textRow=(label,a0,b0,cls,title)=>t.jsxs("div",{className:`kitsune-use-row ${cls}`,title,children:[t.jsx("span",{className:"kitsune-use-lbl",children:label}),t.jsx("span",{className:"kitsune-use-num",children:a0}),t.jsx("span",{className:"kitsune-use-num",children:b0})]});',
  'const pctText=u=>u?.hitPct==null?"—":`${u.hitPct.toFixed(1)}%`;',
  'const stat=(label,val,unit,sub,cls)=>t.jsxs("div",{className:"kitsune-stat",children:[t.jsx("span",{className:"kitsune-stat-lbl",children:label}),t.jsxs("span",{className:`kitsune-stat-val${cls?` is-${cls}`:""}`,children:[val??"—",val!=null&&unit&&t.jsx("small",{children:unit})]}),sub&&t.jsx("span",{className:"kitsune-stat-sub",children:sub})]});',
  'const ariaLbl=`${popTitle} · ${compacted?"0%":`${r.toFixed(1)}%`}${hasSpeedSeg?` · ${isLiveSpeed?"~":""}${y4(displayTps)} t/s`:""}${hasCacheSeg?` · ${Math.round(hitPct)}% ${cacheWord}`:""}`;',
  'const onInteract=()=>{e.onDiscoverCommands?.();if(stRef.current.load&&Date.now()-stRef.current.lastAt>1500)triggerRefresh(!1);};',
  'return t.jsx(Qo,{side:"top",align:"end",width:bdOpen?384:344,maxHeight:Math.max(280,(typeof window<"u"?window.innerHeight:720)-100),clickOnly:!0,sheetTitle:popTitle,sheetZoom:!1,cardClassName:"kitsune-pop-card",content:({close:cl})=>t.jsxs("div",{className:"kitsune-hpop","data-kitsune-hud-popover":"",children:[',
  't.jsxs("div",{className:"kitsune-hpop-hd",children:[',
  't.jsxs("div",{className:"kitsune-hpop-hd-l",children:[',
  't.jsx("div",{className:"kitsune-pop-title",children:popTitle}),',
  'subtitle&&t.jsx("div",{className:"kitsune-hpop-sub",title:subtitle,children:subtitle})',
  ']}),',
  'e.onCompact&&!compacted&&t.jsx(iS,{onShown:e.onCompactShown}),',
  'e.onCompact&&!compacted&&t.jsxs("button",{type:"button",disabled:!!e.compacting,className:"kitsune-hpop-compact",onClick:()=>{cl(),e.onCompact?.()},children:[',
  't.jsx(rS,{}),',
  't.jsx("span",{children:e.compacting?L("压缩中...","圧縮中...","Compacting..."):L("压缩对话","会話圧縮","Compact")})',
  ']})',
  ']}),',
  't.jsxs("div",{className:"kitsune-hpop-sec",children:[',
  't.jsxs("div",{className:"kitsune-hpop-ctx-top",children:[',
  't.jsxs("div",{className:"kitsune-hpop-ctx-tok",children:[',
  't.jsx("strong",{title:fullTok(compacted?0:usedTok),children:compacted?"0":kitsuneFmtTok(usedTok)}),',
  'winTok!=null&&t.jsxs("span",{className:"kitsune-hpop-ctx-win",title:fullTok(winTok),children:[" / ",kitsuneFmtWinTok(winTok)]})',
  ']}),',
  't.jsx("span",{className:"kitsune-hpop-ctx-num",style:compacted?void 0:{color:Eh(r)},children:compacted?"—":`${r.toFixed(1)}%`})',
  ']}),',
  't.jsxs("div",{className:"kitsune-hpop-bar","aria-hidden":"true",children:[',
  't.jsx("div",{className:"kitsune-hpop-track",children:!compacted&&t.jsx("div",{className:"kitsune-hpop-fill",style:{width:`${Math.min(100,r)}%`,background:Eh(r)}})}),',
  'compactAt!=null&&t.jsx("span",{className:"kitsune-hpop-tick",style:{left:`${compactAt}%`}})',
  ']}),',
  't.jsxs("div",{className:"kitsune-hpop-ctx-bot",children:[',
  't.jsx("span",{className:overflow?"kitsune-txt-warn":"",children:compacted?a("hub.contextGaugeAfterCompact"):overflow?`⚠ ${a("hub.contextOverflow")}`:remTok!=null?L(`剩余 ${kitsuneFmtTok(remTok)}`,`残り ${kitsuneFmtTok(remTok)}`,`${kitsuneFmtTok(remTok)} left`):""}),',
  'e.compacting?t.jsx("span",{className:"kitsune-txt-warn",children:a("hub.autoCompacting")}):compactAt!=null&&t.jsx("span",{children:L(`${compactAt}% 时自动压缩`,`${compactAt}% で自動圧縮`,`Auto-compacts at ${compactAt}%`)})',
  ']})',
  ']}),',
  '(turnU||sessU)&&t.jsxs("div",{className:"kitsune-hpop-sec kitsune-use",children:[',
  't.jsxs("div",{className:"kitsune-use-row is-head",children:[t.jsx("span",{className:"kitsune-use-lbl",children:"Token"}),t.jsx("span",{children:isPrevTurn?L("上一轮","前回","Last turn"):L("本轮","今回","This turn")}),t.jsx("span",{children:L("本会话","会話全体","Session")})]}),',
  'useRow(L("合计","合計","Total"),null,u=>u.total,"is-total"),',
  'turnU?.total>0&&t.jsx("div",{className:"kitsune-cache-bar","aria-hidden":"true",children:[["read","ok"],["write","info"],["fresh","muted"],["out","accent"]].map(([k,c])=>turnU[k]>0&&t.jsx("span",{className:`kitsune-cb is-${c}`,style:{flexGrow:turnU[k]}},k))}),',
  'useRow(L("缓存读取","キャッシュ読取","Cache read"),"ok",u=>u.read),',
  '(turnU?.write>0||sessU?.write>0)&&useRow(L("缓存写入","キャッシュ書込","Cache write"),"info",u=>u.write),',
  'useRow(L("新输入","新規入力","New input"),"muted",u=>u.fresh),',
  'useRow(L("输出","出力","Output"),"accent",u=>u.out),',
  '(turnU?.think>0||sessU?.think>0)&&useRow(L("其中思考","うち思考","of which thinking"),null,u=>u.think,"is-sub"),',
  'textRow(L("缓存命中率","キャッシュ率","Cache hit rate"),pctText(turnU),pctText(sessU),"is-rule"),',
  'textRow(L("费用估算","推定費用","Est. cost"),kitsuneCostText(turnU,zh,ja),kitsuneCostText(sessU,zh,ja),"is-cost",L("按模型公开标价估算，不是实际扣费","公開価格による推定で、実際の請求額ではありません","Estimated from public list prices, not your actual bill"))',
  ']}),',
  't.jsxs("div",{className:"kitsune-hpop-sec kitsune-stats",children:[',
  'stat(L("首字延迟","初回応答","First token"),ttfbSec,"s",ttfbInfo?.label,ttfbInfo?.cls),',
  'stat(L("输出速度","出力速度","Speed"),displayTps!=null?`${isLiveSpeed?"~":""}${y4(displayTps)}`:null,"tok/s",isLiveSpeed?L("实时估算","リアルタイム推定","Live est."):spd&&!spd.latestIsMetered?L("上次计速","前回計測","Last timed"):spd?L(`平均 ${y4(spd.average)}`,`平均 ${y4(spd.average)}`,`avg ${y4(spd.average)}`):null),',
  'stat(isLiveDur?L("已用时","経過時間","Elapsed"):L("模型耗时","モデル時間","Model time"),durInfo?.val,durInfo?.unit,isLiveDur?L("进行中","実行中","Running"):null)',
  ']}),',
  'onBd&&t.jsxs("div",{className:"kitsune-hpop-bd",children:[',
  'bd.state==="off"&&t.jsxs("button",{type:"button",className:"kitsune-hpop-bd-btn",onClick:runBd,children:[',
  't.jsx("span",{children:zh?"查看上下文组成明细（系统 / 工具 / MCP / 对话）":ja?"コンテキスト内訳を表示（システム / ツール / MCP / 会話）":"Inspect context breakdown (System / Tools / MCP / Chat)"}),',
  't.jsx("span",{className:"kitsune-qpop-chev","aria-hidden":"true",children:"›"})',
  ']}),',
  'bd.state==="loading"&&!bdData&&t.jsx("div",{className:"kitsune-hpop-bd-msg",role:"status",children:a("hub.contextBreakdownLoading")}),',
  'bd.state==="error"&&t.jsxs("div",{className:"kitsune-hpop-bd-err",children:[t.jsx("span",{children:bd.error}),t.jsx("button",{type:"button",className:"kitsune-hpop-bd-act",onClick:runBd,children:a("hub.contextBreakdownRefresh")}),t.jsx("button",{type:"button",className:"kitsune-hpop-bd-act",onClick:hideBd,children:a("hub.contextBreakdownHide")})]}),',
  'bdData&&t.jsx("div",{className:"kitsune-hpop-bd-panel",children:t.jsx(_ce,{b:bdData,t:a,phone:!1,footer:t.jsxs(t.Fragment,{children:[t.jsx("button",{type:"button",onClick:runBd,disabled:bd.state==="loading",className:"kitsune-hpop-bd-act",children:bd.state==="loading"?a("hub.contextBreakdownLoading"):a("hub.contextBreakdownRefresh")}),t.jsx("button",{type:"button",onClick:hideBd,className:"kitsune-hpop-bd-act",children:a("hub.contextBreakdownHide")})]})})})',
  ']})',
  ']}),children:t.jsxs("button",{type:"button","data-composer-hud":"","data-composer-context-gauge":!0,"data-composer-stats":"","aria-label":ariaLbl,onPointerEnter:onInteract,onPointerDown:onInteract,onFocus:onInteract,className:"kitsune-pill kitsune-hud-capsule",children:[',
  'hasSpeedSeg&&t.jsxs("span",{className:"kitsune-hud-seg is-speed","data-composer-speed":"",children:[n?t.jsx("span",{className:"kitsune-live-dot","aria-hidden":"true"}):t.jsx(kitsuneBoltIcon,{}),t.jsx("span",{className:"kitsune-hud-val",children:`${isLiveSpeed?"~":""}${y4(displayTps)}`}),t.jsx("span",{className:"kitsune-hud-unit",children:"t/s"})]}),',
  'hasCacheSeg&&t.jsxs("span",{className:"kitsune-hud-seg is-cache","data-composer-cache":"",children:[t.jsx("span",{className:"kitsune-hud-val",style:hitPct>=50?{color:"var(--th-ok)"}:void 0,children:`${Math.round(hitPct)}%`}),t.jsx("span",{className:"kitsune-hud-lbl",children:cacheWord})]}),',
  't.jsxs("span",{className:`kitsune-hud-seg is-ctx is-tier-${ctxTier}`,children:[t.jsx(Uce,{percent:r,empty:compacted,size:14,pie:!1}),t.jsx("span",{"data-context-pct":"",className:"kitsune-hud-val",style:compacted?void 0:{color:Eh(r)},children:ctxPctBar})]})',
  ']})});',
  '});',
  'function kitsuneKswarmDisplayText(t){',
  'if(typeof t!=="string"||!/^<kswarm-session(?:\\s|>)/.test(t.trimStart()))return t;',
  'const m=/<kswarm-goal>([\\s\\S]*?)<\\/kswarm-goal>/.exec(t);',
  'const g=m&&m[1]?m[1].trim():"";',
  'return g?"/kswarm "+g:"/kswarm";',
  '}',
].join('');

// ---------------------------------------------------------------------------
// 0. Build Work Log UI & v1.2.2 Extras UI ESM bundles
// ---------------------------------------------------------------------------
const upsertRendererFiles = [];
if (!customVendorEnv && fs.existsSync(WORKLOG_ENTRY)) {
  const uiRes = await buildWorklogUi({ syncCss: false, syncManifests: false });
  if (uiRes.built) {
    upsertRendererFiles.push(WORKLOG_UI_REL);
    if (uiRes.changed) {
      stats.filesChanged += 1;
      changedFiles.add(WORKLOG_UI_REL);
    }
  }
} else if (fs.existsSync(path.join(rendererDir, WORKLOG_UI_REL))) {
  upsertRendererFiles.push(WORKLOG_UI_REL);
}

if (fs.existsSync(EXTRAS_ENTRY)) {
  const extrasRes = await buildExtrasUi({ vendorDir, syncCss: false, syncManifests: false });
  if (extrasRes.built) {
    upsertRendererFiles.push(EXTRAS_UI_REL);
    if (extrasRes.changed) {
      stats.filesChanged += 1;
      changedFiles.add(EXTRAS_UI_REL);
    }
  }
} else if (fs.existsSync(path.join(rendererDir, EXTRAS_UI_REL))) {
  upsertRendererFiles.push(EXTRAS_UI_REL);
}

// ---------------------------------------------------------------------------
// 0b. Bundle V4 Variable Fonts & Generate V4 Runtime Shell Controller
// ---------------------------------------------------------------------------
const v4FontUpserts = syncV4Fonts(root, rendererDir, { stats, changedFiles });
upsertRendererFiles.push(...v4FontUpserts);

const V4_RUNTIME_REL = 'assets/kitsune-v4-runtime.js';
{
  const runtimeSrc = buildV4RuntimeJs(root);
  const runtimePath = path.join(rendererDir, V4_RUNTIME_REL);
  const prevRuntime = fs.existsSync(runtimePath) ? fs.readFileSync(runtimePath, 'utf8') : null;
  if (prevRuntime !== runtimeSrc) {
    fs.mkdirSync(path.dirname(runtimePath), { recursive: true });
    fs.writeFileSync(runtimePath, runtimeSrc, 'utf8');
    stats.filesChanged += 1;
    stats.applied += 1;
    changedFiles.add(V4_RUNTIME_REL);
    console.log(`[patch-ui] generated ${V4_RUNTIME_REL}`);
  } else {
    stats.already += 1;
  }
  upsertRendererFiles.push(V4_RUNTIME_REL);
}

// ---------------------------------------------------------------------------
// 1. Patch triage-pending-lCQ0IVcJ.js (ATs context color + i2t align:"end" + chat.tab.items i18n)
// ---------------------------------------------------------------------------
editRendererFile('assets/triage-pending-lCQ0IVcJ.js', (s, f) => {
  s = patchOnce(s, f, {
    label: 'context percentage text color thresholds (ATs)',
    find: [
      'function ATs(e){return e>=85?"text-err":e>=50?"text-warn":""}',
      'function ATs(e){return e>85?"text-err":e>75?"kitsune-ctx-orange":e>=50?"text-warn":"text-ok"}',
    ],
    replace:
      'function ATs(e){const n=Number.isFinite(e)?Math.max(0,e):0;return n>85?"text-err":n>75?"kitsune-ctx-orange":n>=50?"text-warn":"text-ok"}',
    already:
      'function ATs(e){const n=Number.isFinite(e)?Math.max(0,e):0;return n>85?"text-err":n>75?"kitsune-ctx-orange":n>=50?"text-warn":"text-ok"}',
  });
  s = patchOnce(s, f, {
    label: 'support align:"end" in Qo popover positioning (i2t)',
    find: 'const s=n.align==="center"&&e.right!=null?(e.left+e.right)/2-n.width/2:e.left,',
    replace:
      'const s=n.align==="center"&&e.right!=null?(e.left+e.right)/2-n.width/2:n.align==="end"&&e.right!=null?e.right-n.width:e.left,',
    already: 'n.align==="end"&&e.right!=null?e.right-n.width:e.left,',
  });
  s = patchOnce(s, f, {
    label: 'rename chat.tab.items to Work Log (en)',
    find: '"chat.tab.items":"Work items"',
    replace: '"chat.tab.items":"Work Log"',
    already: '"chat.tab.items":"Work Log"',
  });
  s = patchOnce(s, f, {
    label: 'rename chat.tab.items to 工作日志 (zh)',
    find: '"chat.tab.items":"事项"',
    replace: '"chat.tab.items":"工作日志"',
    already: '"chat.tab.items":"工作日志"',
  });
  s = patchOnce(s, f, {
    label: 'add hub.keyOrigin.account-share label (en)',
    find: '"hub.keyOrigin.manual":"Added by you"',
    replace: '"hub.keyOrigin.account-share":"Shared account","hub.keyOrigin.manual":"Added by you"',
    already: '"hub.keyOrigin.account-share":"Shared account"',
  });
  s = patchOnce(s, f, {
    label: 'add hub.keyOrigin.account-share label (zh)',
    find: '"hub.keyOrigin.manual":"自己添加"',
    replace: '"hub.keyOrigin.account-share":"跨智能体共享","hub.keyOrigin.manual":"自己添加"',
    already: '"hub.keyOrigin.account-share":"跨智能体共享"',
  });
  s = patchOnce(s, f, {
    label: 'bypass dead grantFile webview branch in L_n so artifact/workspace HTML previews render via /api/page (Xit/g2)',
    find: 'pe=$&&!!ne&&!Re&&A0(e)&&(b?!dI(b.content):!!v),',
    replace: 'pe=!1,/*kitsune-html-preview-ln-v1*/',
    already: '/*kitsune-html-preview-ln-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'guard non-array relay.ownAuthRefused / credentiallessAgents in setup dialog (iet)',
    find: 'const T=(n?.credentiallessAgents??[]).join(",");p.useEffect(()=>{M()},[T,M]);const C=(n?.ownAuthRefused??[]).join(","),',
    replace:
      'const T=(Array.isArray(n?.credentiallessAgents)?n.credentiallessAgents:[]).join(",");p.useEffect(()=>{M()},[T,M]);const C=(Array.isArray(n?.ownAuthRefused)?n.ownAuthRefused:[]).join(","),',
    already: 'const C=(Array.isArray(n?.ownAuthRefused)?n.ownAuthRefused:[]).join(","),',
  });
  s = patchOnce(s, f, {
    label: 'guard non-array relay.ownAuthRefused in Set construction',
    find: 'l=new Set(n?.ownAuthRefused??[]);',
    replace: 'l=new Set(Array.isArray(n?.ownAuthRefused)?n.ownAuthRefused:[]);',
    already: 'l=new Set(Array.isArray(n?.ownAuthRefused)?n.ownAuthRefused:[]);',
  });
  s = patchOnce(s, f, {
    label: 'guard non-array relay.ownAuthRefused in includes check',
    find: '!!R?.ownAuthRefused?.includes(u.agent)',
    replace: 'Array.isArray(R?.ownAuthRefused)&&R.ownAuthRefused.includes(u.agent)',
    already: 'Array.isArray(R?.ownAuthRefused)&&R.ownAuthRefused.includes(u.agent)',
  });
  s = patchOnce(s, f, {
    label: 'label kswarm expanded modal as KSwarm in $es',
    find: 'R=n?`Swarm · ${n}`:"Swarm",',
    replace:
      '/*kitsune-kswarm-modal-title-v1*/_swL=s.tasks.some(V=>V.sub?.kind==="kswarm"||typeof V.sub?.id=="string"&&V.sub.id.startsWith("kswarm:"))?"KSwarm":"Swarm",R=n?`${_swL} · ${n}`:_swL,',
    already: '/*kitsune-kswarm-modal-title-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'accept isKswarm prop in its jump record',
    find: 'function its({swarmId:e,title:t,t:n}){',
    replace: '/*kitsune-kswarm-record-sig-v1*/function its({swarmId:e,title:t,t:n,isKswarm:_ik}){',
    already: '/*kitsune-kswarm-record-sig-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'label kswarm jump record as KSwarm in its (supports UUID swarmId via isKswarm prop)',
    find: [
      '/*kitsune-kswarm-record-title-v1*/children:(()=>{const _l=typeof e=="string"&&e.startsWith("kswarm:")?"KSwarm":"Swarm";return t?`${_l} · ${t}`:_l})()}),',
      'children:t?`Swarm · ${t}`:"Swarm"}),',
    ],
    replace:
      '/*kitsune-kswarm-record-title-v3*/children:(()=>{const _l=(_ik||typeof e=="string"&&e.startsWith("kswarm:"))?"KSwarm":"Swarm";return t?`${_l} · ${t}`:_l})()}),',
    already: '/*kitsune-kswarm-record-title-v3*/',
  });
  s = patchOnce(s, f, {
    label: 'overlay live board subAgents and keep polling running kswarm in gSe',
    find: 'const[h,f]=p.useState(s),[m,g]=p.useState(!1),[x,b]=p.useState("overview"),[w,v]=p.useState(null),[y,A]=p.useState({}),[S,j]=p.useState(null),N=Rh(),M=_(ve=>!!N&&!!ve.sessions.find(ne=>ne.sessionKey===N)?.forkedFrom),C=sts(e,m||h&&x!=="members"||M&&!s,s),P=C?.home&&C.home!==N?C.home:null;p.useEffect(()=>{P&&ee("ui.swarm.home",{action:"shown"},N??null)},[P,N]);const R=p.useMemo(()=>C&&tts(C,l,c),[C,l,c]),E=p.useMemo(()=>nts(n),[n]),O=s&&BZ(n),I=p.useMemo(()=>{const ve=n.map(ne=>ne.swarm?.member??ne.description??"").filter(Boolean);for(const ne of C?.posts??[])ve.push(ne.agent);return ve},[n,C]),D=p.useMemo(()=>Ees(I),[I]),z=p.useMemo(()=>h||m?Bes(n,C,s):null,[h,m,n,C,s]),L=p.useMemo(()=>h&&x==="graph"&&z?Tlt(z,R):null,[h,x,z,R]),V=p.useMemo(()=>w&&z?z.tasks.find(ve=>ve.sub.id===w)??null:null,[w,z]),q=!Ps(),{swallow:U,...X}=pm(q&&!!u,()=>u?.()),Y=[];E.unfinished&&!O&&Y.push({key:"state",text:a("hub.subAgentUnfinished"),className:"text-[var(--th-warn)]"}),E.failed&&Y.push({key:"failed",text:gn(a("hub.swarmFailedN"),{n:String(E.failed)}),className:"text-err"}),O?E.working?Y.push({key:"working",text:gn(a("hub.swarmWorkingN"),{n:String(E.working)})}):(E.waiting||!E.handedIn)&&Y.push({key:"working",text:gn(a("hub.swarmWaitingN"),{n:String(E.waiting)})}):Y.push({key:"members",text:E.handedIn>0&&E.handedIn===n.length?gn(a("hub.swarmDoneOfN"),{done:String(E.handedIn),total:String(n.length)}):gn(a("hub.swarmMembersN"),{n:String(n.length)})}),O&&E.handedIn>0&&Y.push({key:"done",text:gn(a("hub.swarmDoneOfN"),{done:String(E.handedIn),total:String(n.length)}),className:E.working||E.waiting?"@max-[380px]/sub:hidden":void 0}),',
    replace:
      '/*kitsune-kswarm-live-overlay-v3*/const _isKInit=(typeof e=="string"&&e.startsWith("kswarm:"))||n.some(ve=>ve?.kind==="kswarm"||(typeof ve?.id=="string"&&ve.id.startsWith("kswarm:"))),[h,f]=p.useState(s),[m,g]=p.useState(!1),[_kp,_skp]=p.useState(s||(_isKInit&&BZ(n)));p.useEffect(()=>{s&&f(!0)},[s]);const[x,b]=p.useState("overview"),[w,v]=p.useState(null),[y,A]=p.useState({}),[S,j]=p.useState(null),N=Rh(),M=_(ve=>!!N&&!!ve.sessions.find(ne=>ne.sessionKey===N)?.forkedFrom),C=sts(e,m||h&&x!=="members"||M&&!s||(_isKInit&&_kp),_kp),_nm=C?.subAgents?.length?C.subAgents:n,_tEff=C?.title||t,_ksLive=_nm.some(ve=>ve?.kind==="kswarm"||(typeof ve?.id=="string"&&ve.id.startsWith("kswarm:")))&&BZ(_nm),_liveEff=s||_ksLive;p.useEffect(()=>{_skp(s||_ksLive)},[s,_ksLive]);const P=C?.home&&C.home!==N?C.home:null;p.useEffect(()=>{P&&ee("ui.swarm.home",{action:"shown"},N??null)},[P,N]);const R=p.useMemo(()=>C&&tts(C,l,c),[C,l,c]),E=p.useMemo(()=>nts(_nm),[_nm]),O=_liveEff&&BZ(_nm),I=p.useMemo(()=>{const ve=_nm.map(ne=>ne.swarm?.member??ne.description??"").filter(Boolean);for(const ne of C?.posts??[])ve.push(ne.agent);return ve},[_nm,C]),D=p.useMemo(()=>Ees(I),[I]),z=p.useMemo(()=>h||m?Bes(_nm,C,_liveEff):null,[h,m,_nm,C,_liveEff]),L=p.useMemo(()=>h&&x==="graph"&&z?Tlt(z,R):null,[h,x,z,R]),V=p.useMemo(()=>w&&z?z.tasks.find(ve=>ve.sub.id===w)??null:null,[w,z]),q=!Ps(),{swallow:U,...X}=pm(q&&!!u,()=>u?.()),Y=[];E.unfinished&&!O&&Y.push({key:"state",text:a("hub.subAgentUnfinished"),className:"text-[var(--th-warn)]"}),E.failed&&Y.push({key:"failed",text:gn(a("hub.swarmFailedN"),{n:String(E.failed)}),className:"text-err"}),O?E.working?Y.push({key:"working",text:gn(a("hub.swarmWorkingN"),{n:String(E.working)})}):(E.waiting||!E.handedIn)&&Y.push({key:"working",text:gn(a("hub.swarmWaitingN"),{n:String(E.waiting)})}):Y.push({key:"members",text:E.handedIn>0&&E.handedIn===_nm.length?gn(a("hub.swarmDoneOfN"),{done:String(E.handedIn),total:String(_nm.length)}):gn(a("hub.swarmMembersN"),{n:String(_nm.length)})}),O&&E.handedIn>0&&Y.push({key:"done",text:gn(a("hub.swarmDoneOfN"),{done:String(E.handedIn),total:String(_nm.length)}),className:E.working||E.waiting?"@max-[380px]/sub:hidden":void 0}),',
    already: '/*kitsune-kswarm-live-overlay-v3*/',
  });
  s = patchOnce(s, f, {
    label: 'use live _nm and _tEff inside gSe header and KSwarm title without altering upstream card classes',
    find: 'B=ve=>{const ne=n.find(ae=>ae.swarm?.member.toLowerCase()===ve.toLowerCase());ne&&H(ne.id)},Q=ve=>{v(null),b("posts"),j({seq:ve,nonce:Date.now()}),ee("ui.swarm.open",{tab:"posts",live:O})},Z=ve=>{v(null),b("posts"),A({member:ve}),ee("ui.swarm.open",{tab:"posts",live:O})},$=()=>{g(!0),ee("ui.swarm.open",{tab:"modal",live:O})},se=p.useMemo(()=>R?R.posts.filter(ve=>!ve.brief).length:void 0,[R]),ce=[{value:"overview",label:a("hub.swarmTabOverview")},{value:"posts",label:a("hub.swarmTabPosts"),count:se},{value:"members",label:a("hub.swarmTabMembers"),count:n.length},...n.length>=2?[{value:"graph",label:a("hub.swarmTabGraph")}]:[]],be=t?`Swarm · ${t}`:"Swarm";',
    replace:
      'B=ve=>{const ne=_nm.find(ae=>ae.swarm?.member.toLowerCase()===ve.toLowerCase());ne&&H(ne.id)},Q=ve=>{v(null),b("posts"),j({seq:ve,nonce:Date.now()}),ee("ui.swarm.open",{tab:"posts",live:O})},Z=ve=>{v(null),b("posts"),A({member:ve}),ee("ui.swarm.open",{tab:"posts",live:O})},$=()=>{g(!0),ee("ui.swarm.open",{tab:"modal",live:O})},se=p.useMemo(()=>R?R.posts.filter(ve=>!ve.brief).length:void 0,[R]),ce=[{value:"overview",label:a("hub.swarmTabOverview")},{value:"posts",label:a("hub.swarmTabPosts"),count:se},{value:"members",label:a("hub.swarmTabMembers"),count:_nm.length},..._nm.length>=2?[{value:"graph",label:a("hub.swarmTabGraph")}]:[]],/*kitsune-kswarm-title-v3*/_swL=(typeof e=="string"&&e.startsWith("kswarm:")||_nm.some(ve=>ve?.kind==="kswarm"))?"KSwarm":"Swarm",be=_tEff?`${_swL} · ${_tEff}`:_swL;',
    already: '/*kitsune-kswarm-title-v3*/',
  });
  s = patchOnce(s, f, {
    label: 'use live _nm, _tEff, and _liveEff in gSe tabs and modal',
    find: '!h&&o.jsx(ots,{members:n,tones:D})]}),o.jsx("span",{className:k("shrink-0 whitespace-nowrap font-mono text-[11px] tabular-nums text-fg-5",h?"ml-2":"ml-0.5"),children:o.jsx("span",{className:"inline-flex items-baseline gap-1.5",children:Y.map((ve,ne)=>o.jsx("span",{className:k((ne>0||!h)&&"before:mr-1.5 before:text-fg-6 before:content-[\'·\']",ve.className),children:ve.text},ve.key))})}),o.jsx(Tl,{open:h})]}),(h||d)&&o.jsxs("span",{className:k("flex shrink-0 items-center gap-0.5",h?"pr-2":"pl-1"),children:[h&&o.jsx(Wt,{size:"xs",tone:"quiet",label:a("hub.swarmExpandBoard"),onClick:$,children:o.jsx(Il,{})}),d]})]}),P&&o.jsx(ats,{home:P,open:h,t:a}),h&&o.jsxs("div",{"data-sub-body":"",className:"flex min-w-0 flex-col",children:[o.jsx("div",{className:"flex h-[34px] items-center border-b border-edge-faint bg-[var(--surface-2)] px-3.5",children:o.jsx(FR,{value:x,options:ce,onChange:G,ariaLabel:"Swarm",size:"sm",className:"h-full",hook:"data-swarm-tab"})}),x==="overview"&&z&&(V?o.jsx(FZ,{task:V,allTasks:z.tasks,board:R,tones:D,live:s,t:a,mode:"inline",onBack:()=>v(null),onSelectTask:ve=>v(ve.sub.id),onFilterMemberPosts:Z,onJumpPost:Q}):o.jsx("div",{className:"max-h-[420px] overflow-y-auto",children:o.jsx(Llt,{overview:z,tones:D,cardTitle:t,t:a,onOpenMember:ve=>H(ve.sub.id),onJumpPost:Q})})),x==="posts"&&o.jsx(Olt,{board:R,tones:D,t:a,filter:y,onChangeFilter:A,jumpSeq:S,onJumpConsumed:()=>j(null),onInspectMember:B}),x==="members"&&o.jsx("div",{className:"max-h-[420px] min-w-0 overflow-y-auto px-3.5 py-2",children:n.map(ve=>o.jsx(rts,{asked:ve.id===w,children:o.jsx(wlt,{sub:ve,live:s,inTail:!0,t:a,startOpen:ve.id===w})},ve.id))}),x==="graph"&&L&&o.jsx(Dlt,{graph:L,tones:D,t:a,onSelectNode:ve=>{ve.sub?H(ve.sub.id):ve.coordinator&&Z("coordinator")},onSelectEdge:ve=>{b("posts"),A({pair:[ve.from,ve.to]})}})]}),m&&z&&o.jsx($es,{open:m,onClose:()=>g(!1),title:t,overview:z,board:R,tones:D,running:O,live:s,tokens:E.tokens,startedAt:i,initialTab:x==="members"?"overview":x,initialMemberId:w,initialFilter:y,initialJumpSeq:S,t:a})]})}',
    replace:
      '!h&&o.jsx(ots,{members:_nm,tones:D})]}),o.jsx("span",{className:k("shrink-0 whitespace-nowrap font-mono text-[11px] tabular-nums text-fg-5",h?"ml-2":"ml-0.5"),children:o.jsx("span",{className:"inline-flex items-baseline gap-1.5",children:Y.map((ve,ne)=>o.jsx("span",{className:k((ne>0||!h)&&"before:mr-1.5 before:text-fg-6 before:content-[\'·\']",ve.className),children:ve.text},ve.key))})}),o.jsx(Tl,{open:h})]}),(h||d)&&o.jsxs("span",{className:k("flex shrink-0 items-center gap-0.5",h?"pr-2":"pl-1"),children:[h&&o.jsx(Wt,{size:"xs",tone:"quiet",label:a("hub.swarmExpandBoard"),onClick:$,children:o.jsx(Il,{})}),d]})]}),P&&o.jsx(ats,{home:P,open:h,t:a}),h&&o.jsxs("div",{"data-sub-body":"",className:"flex min-w-0 flex-col",children:[o.jsx("div",{className:"flex h-[34px] items-center border-b border-edge-faint bg-[var(--surface-2)] px-3.5",children:o.jsx(FR,{value:x,options:ce,onChange:G,ariaLabel:"Swarm",size:"sm",className:"h-full",hook:"data-swarm-tab"})}),x==="overview"&&z&&(V?o.jsx(FZ,{task:V,allTasks:z.tasks,board:R,tones:D,live:_liveEff,t:a,mode:"inline",onBack:()=>v(null),onSelectTask:ve=>v(ve.sub.id),onFilterMemberPosts:Z,onJumpPost:Q}):o.jsx("div",{className:"max-h-[420px] overflow-y-auto",children:o.jsx(Llt,{overview:z,tones:D,cardTitle:_tEff,t:a,onOpenMember:ve=>H(ve.sub.id),onJumpPost:Q})})),x==="posts"&&o.jsx(Olt,{board:R,tones:D,t:a,filter:y,onChangeFilter:A,jumpSeq:S,onJumpConsumed:()=>j(null),onInspectMember:B}),x==="members"&&o.jsx("div",{className:"max-h-[420px] min-w-0 overflow-y-auto px-3.5 py-2",children:_nm.map(ve=>o.jsx(rts,{asked:ve.id===w,children:o.jsx(wlt,{sub:ve,live:_liveEff,inTail:!0,t:a,startOpen:ve.id===w})},ve.id))}),x==="graph"&&L&&o.jsx(Dlt,{graph:L,tones:D,t:a,onSelectNode:ve=>{ve.sub?H(ve.sub.id):ve.coordinator&&Z("coordinator")},onSelectEdge:ve=>{b("posts"),A({pair:[ve.from,ve.to]})}})]}),m&&z&&o.jsx($es,{/*kitsune-kswarm-live-tabs-v1*/open:m,onClose:()=>g(!1),title:_tEff,overview:z,board:R,tones:D,running:O,live:_liveEff,tokens:E.tokens,startedAt:i,initialTab:x==="members"?"overview":x,initialMemberId:w,initialFilter:y,initialJumpSeq:S,t:a})]})}',
    already: '/*kitsune-kswarm-live-tabs-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'keep running kswarm cards live, unclipped, and pass isKswarm to its in Q8',
    find: [
      '/*kitsune-kswarm-live-settled-v1*/const Be=M.find(et=>et.id===we),_ks=!!Be?.members?.some(et=>et?.kind==="kswarm"||(typeof et?.id=="string"&&et.id.startsWith("kswarm:")));return t&&BZ(Be.members)?o.jsx(its,{swarmId:we,title:Be.title,t:s},`swarm:${we}`):o.jsx(gSe,{swarmId:we,title:Be.title,members:Be.members,live:_ks&&BZ(Be.members),taskId:e.taskId,t:s,from:_ks?null:e.startedAt,to:t||_ks?null:e.updatedAt},`swarm:${we}`)',
      'const Be=M.find(et=>et.id===we);return t&&BZ(Be.members)?o.jsx(its,{swarmId:we,title:Be.title,t:s},`swarm:${we}`):o.jsx(gSe,{swarmId:we,title:Be.title,members:Be.members,live:!1,taskId:e.taskId,t:s,from:e.startedAt,to:t?null:e.updatedAt},`swarm:${we}`)',
    ],
    replace:
      '/*kitsune-kswarm-live-settled-v3*/const Be=M.find(et=>et.id===we),_ks=!!Be?.members?.some(et=>et?.kind==="kswarm"||(typeof et?.id=="string"&&et.id.startsWith("kswarm:")));return t&&BZ(Be.members)?o.jsx(its,{swarmId:we,title:Be.title,t:s,isKswarm:_ks},`swarm:${we}`):o.jsx(gSe,{swarmId:we,title:Be.title,members:Be.members,live:_ks&&BZ(Be.members),taskId:e.taskId,t:s,from:_ks?null:e.startedAt,to:t||_ks?null:e.updatedAt},`swarm:${we}`)',
    already: '/*kitsune-kswarm-live-settled-v3*/',
  });
  s = patchOnce(s, f, {
    label: 'keep kswarm posts unclipped in Q8 folded-turn branch',
    find: 'oe=Ae.map(de=>{const Te=M.find(he=>he.id===de);return o.jsx(gSe,{swarmId:de,title:Te.title,members:Te.members,live:!1,taskId:e.taskId,t:s,from:e.startedAt,to:e.updatedAt},`swarm:${de}`)})',
    replace:
      'oe=Ae.map(de=>{/*kitsune-kswarm-folded-window-v1*/const Te=M.find(he=>he.id===de),_ks=!!Te?.members?.some(he=>he?.kind==="kswarm"||(typeof he?.id=="string"&&he.id.startsWith("kswarm:")));return o.jsx(gSe,{swarmId:de,title:Te.title,members:Te.members,live:_ks&&BZ(Te.members),taskId:e.taskId,t:s,from:_ks?null:e.startedAt,to:_ks?null:e.updatedAt},`swarm:${de}`)})',
    already: '/*kitsune-kswarm-folded-window-v1*/',
  });
  // 1c. Built-in `kitsune` agent BrandIcon fox mark, metadata, list, i18n, and 3-mode permission copy
  s = patchOnce(s, f, {
    label: 'route kitsune brand to embedded Kitsune fox mark (yI)',
    find: 'function yI(e){if(e==="jay")return{kind:"mark"};',
    replace: 'function yI(e){if(e==="jay"||e==="kitsune")return{kind:"mark"};',
    already: 'function yI(e){if(e==="jay"||e==="kitsune")return{kind:"mark"};',
  });
  s = patchOnce(s, f, {
    label: 'register kitsune agent metadata in Tgt',
    find: 'Tgt={claude:{label:"Claude Code",',
    replace:
      'Tgt={kitsune:{label:"Kitsune",shortLabel:"Kitsune",color:"#60a5fa",bg:"rgba(0,93,255,0.12)",letter:"K",glow:"rgba(0,93,255,0.2)",border:"rgba(0,93,255,0.2)",advantageKey:"config.agentAdvantageKitsune"},claude:{label:"Claude Code",',
    already: 'Tgt={kitsune:{label:"Kitsune",',
  });
  // Handle q9e with or without leftover "perch" entry idempotently
  s = patchOnce(s, f, {
    label: 'prepend kitsune to q9e agent list',
    find: [
      'const q9e=["claude","codex","antigravity","dsh","kimi","pi","qwen","zcode","grok","opencode","codebuddy","vibe","perch"];',
      'const q9e=["claude","codex","antigravity","dsh","kimi","pi","qwen","zcode","grok","opencode","codebuddy","vibe"];',
    ],
    replace: s.includes('"vibe","perch"')
      ? 'const q9e=["kitsune","claude","codex","antigravity","dsh","kimi","pi","qwen","zcode","grok","opencode","codebuddy","vibe","perch"];'
      : 'const q9e=["kitsune","claude","codex","antigravity","dsh","kimi","pi","qwen","zcode","grok","opencode","codebuddy","vibe"];',
    already: 'const q9e=["kitsune","claude",',
  });
  s = patchOnce(s, f, {
    label: 'add config.agentAdvantageKitsune i18n (en)',
    find: '"config.agentAdvantageVibe":"Mistral official coding agent CLI (ACP) with multi-account switching and quota tracking",',
    replace:
      '"config.agentAdvantageKitsune":"","config.agentAdvantageVibe":"",',
    already: '"config.agentAdvantageKitsune":"',
  });
  s = patchOnce(s, f, {
    label: 'add config.agentAdvantageKitsune i18n (zh)',
    find: '"config.agentAdvantageVibe":"Mistral 官方编码智能体 CLI（ACP），支持多账号切换与额度查看",',
    replace:
      '"config.agentAdvantageKitsune":"","config.agentAdvantageVibe":"",',
    already: s.includes('"config.agentAdvantageKitsune":"",')
      ? '"config.agentAdvantageKitsune":"",'
      : '"config.agentAdvantageKitsune":"Kitsune 内置极简智能体',
  });
  s = patchOnce(s, f, {
    label: 'expand Fr approval copy to 5 modes (ja)',
    find: [
      'approvalWorkspace:"ワークスペース",approvalWorkspaceHint:"ワークスペース内は自動実行し、範囲外やリスクのある操作は確認します",approvalBypass:"フル権限",approvalAuto:"自動",approvalBypassHint:"すべての操作を毎回確認せずに自動実行します",approvalAutoHint:"読み取りは自動許可し、編集・コマンド・リスクのある操作の前に確認します",',
      'approvalBypass:"Bypass",approvalAuto:"Auto",approvalBypassHint:"実行前に毎回確認を求めない",approvalAutoHint:"リスクのある操作の前に確認する",',
    ],
    replace:
      'approvalPlan:"読み取り専用",approvalPlanHint:"",approvalAuto:"確認あり",approvalAutoHint:"",approvalAcceptEdits:"自動編集",approvalAcceptEditsHint:"",approvalWorkspace:"ワークスペース",approvalWorkspaceHint:"",approvalBypass:"フル権限",approvalBypassHint:"",',
    already: 'approvalPlan:"読み取り専用",',
  });
  s = patchOnce(s, f, {
    label: 'expand Fr approval copy to 5 modes (zh)',
    find: [
      'approvalWorkspace:"工作区",approvalWorkspaceHint:"工作区内自动执行，越界或高危操作前询问",approvalBypass:"全权限",approvalAuto:"自动",approvalBypassHint:"所有操作自动执行，不再逐条征求同意",approvalAutoHint:"只读自动放行，修改文件、执行命令或高危操作前询问",',
      'approvalBypass:"Bypass",approvalAuto:"Auto",approvalBypassHint:"动手前不再逐条征求同意",approvalAutoHint:"风险动作先问你",',
    ],
    replace:
      'approvalPlan:"只读规划",approvalPlanHint:"",approvalAuto:"询问确认",approvalAutoHint:"",approvalAcceptEdits:"自动编辑",approvalAcceptEditsHint:"",approvalWorkspace:"工作区",approvalWorkspaceHint:"",approvalBypass:"全权限",approvalBypassHint:"",',
    already: 'approvalPlan:"只读规划",',
  });
  s = patchOnce(s, f, {
    label: 'expand Fr approval copy to 5 modes (en)',
    find: [
      'approvalWorkspace:"Workspace",approvalWorkspaceHint:"Auto-approved inside workspace; asks before outside-workspace or risky actions",approvalBypass:"Full",approvalAuto:"Auto",approvalBypassHint:"All actions auto-approved without step-by-step confirmation",approvalAutoHint:"Reads auto-approved; asks before edits, shell commands, or risky actions",',
      'approvalBypass:"Bypass",approvalAuto:"Auto",approvalBypassHint:"No step-by-step consent before acting",approvalAutoHint:"Asks before risky actions",',
    ],
    replace:
      'approvalPlan:"Read-only",approvalPlanHint:"",approvalAuto:"Ask",approvalAutoHint:"",approvalAcceptEdits:"Auto Edit",approvalAcceptEditsHint:"",approvalWorkspace:"Workspace",approvalWorkspaceHint:"",approvalBypass:"Full",approvalBypassHint:"",',
    already: 'approvalPlan:"Read-only",',
  });
  s = patchDocumentActionsForFile(s, f, { patchOnce, stats });
  s = patchLocalOwnerForFile(s, f, { patchOnce, stats });
  s = patchBotsForFile(s, f, { patchOnce, stats }); // Backend companion: patchBotsServerMain() for vendor/server-main.cjs
  return s;
});

// ---------------------------------------------------------------------------
// 1b. Fix local HTML file preview (browser-shell-ySQ-EQV8.js + media-stream-jQAMA3zy.js)
//     1) Guard null grantFile IPC results defensively in browser-shell.
//     2) Bypass dead jay-file:// grantFile webview branch in right-hand doc preview (rc)
//        so full HTML documents fall through cleanly to Kitsune's built-in /api/page (Xit/g2)
//        sandboxed iframe previewer (preserving relative CSS/JS/img inlining + doc notes).
// ---------------------------------------------------------------------------
editRendererFile(
  'assets/browser-shell-ySQ-EQV8.js',
  (s, f) =>
    patchOnce(s, f, {
      label: 'guard null grantFile IPC response in browser-shell',
      find: 'const n=await o.grantFile({root:r,path:e,remote:!!t});return"error"in n?null:',
      replace: 'const n=await o.grantFile({root:r,path:e,remote:!!t});return!n||"error"in n?null:',
      already: 'return!n||"error"in n?null:',
    }),
  { optionalInSandbox: true },
);

editRendererFile(
  'assets/media-stream-jQAMA3zy.js',
  (s, f) =>
    patchOnce(s, f, {
      label: 'bypass dead grantFile webview branch in rc right-hand doc tile HTML preview',
      find: 'if(p&&me&&i==="preview"&&Ut(e)&&!(_&&Ja(M)))return t.jsx(Za,{path:e,fileName:s,text:_?M:"",browser:me,reloadKey:V+o});',
      replace:
        'if(!1&&p&&me&&i==="preview"&&Ut(e)&&!(_&&Ja(M)))return t.jsx(Za,{path:e,fileName:s,text:_?M:"",browser:me,reloadKey:V+o});',
      already: 'if(!1&&p&&me&&i==="preview"&&Ut(e)&&!(_&&Ja(M)))return t.jsx(Za,',
    }),
  { optionalInSandbox: true },
);

// ---------------------------------------------------------------------------
// 2. Patch desktop-app-CxaLn7oG.js (remove right-rail quota + WorklogStage HR + RailUpdateBadge Ij)
// ---------------------------------------------------------------------------
const WORKLOG_STAGE_HR = [
  '/*kitsune-worklog-stage-v1*/',
  'const kitsuneWorklogStageLazy=u.lazy(()=>import("./worklog-ui.js").then(m=>({default:m.WorklogStage})));',
  'function HR(){',
  'const e=D(k=>k.locale),n=D(k=>k.theme),s=D(k=>k.workspaces),l=Z_(),c=D(k=>k.host?.workspace??null),a=l??c,o=D(k=>k.sessions),{pickFolder:r}=Ft(),',
  'i=u.useCallback(k=>{if(!k)return;V.getState().setTab("tasks"),ys(k)},[]);',
  'return t.jsx("div",{className:"mx-conv","data-messenger-items-stage":"",children:',
  't.jsx("div",{className:"mx-conv-main mx-items-main",style:{minHeight:0,height:"100%"},children:',
  't.jsx(u.Suspense,{fallback:null,children:',
  't.jsx(kitsuneWorklogStageLazy,{locale:e,theme:n,Markdown:xh,workspaces:s,activeWorkspace:a,sessions:o,pickFolder:r,onOpenSession:i})',
  '})})})}',
].join('');

const RAIL_UPDATE_IJ_V1 = [
  '/*kitsune-rail-update-v1*/',
  'const kitsuneRailUpdateLazy=u.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.RailUpdateBadge})));',
  'function Ij({lights:e,nativeLights:n,fullscreen:s,space:a,account:o,children:r}){',
  'const i=s||!e&&!n,l=D(k=>k.locale),c=u.useCallback(()=>{Te("settings.open","system#system.update")},[]);',
  'return t.jsxs("div",{className:"mx-rail","data-messenger-rail":"","data-native-lights":n?"":void 0,"data-fullscreen":s?"":void 0,"data-bare":i?"":void 0,children:[',
  't.jsx(u.Suspense,{fallback:null,children:t.jsx(kitsuneRailUpdateLazy,{locale:l,onOpenSettings:c})}),',
  't.jsx("div",{className:"mx-rail-air drag-region",children:e}),',
  'a&&t.jsx("div",{className:"mx-rail-space",children:a}),',
  'r,',
  't.jsx("div",{className:"mx-rail-run drag-region","aria-hidden":!0}),',
  't.jsx("div",{className:"mx-rail-foot",children:o})',
  ']})}',
].join('');

const RAIL_UPDATE_IJ = [
  '/*kitsune-rail-update-v2*/',
  'const kitsuneRailUpdateLazy=u.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.RailUpdateBadge})));',
  'function Ij({lights:e,nativeLights:n,fullscreen:s,space:a,account:o,children:r}){',
  'const i=s||!e&&!n,l=D(k=>k.locale),c=u.useCallback(()=>{Te("settings.open","system")},[]);',
  'return t.jsxs("div",{className:"mx-rail","data-messenger-rail":"","data-native-lights":n?"":void 0,"data-fullscreen":s?"":void 0,"data-bare":i?"":void 0,children:[',
  't.jsx(u.Suspense,{fallback:null,children:t.jsx(kitsuneRailUpdateLazy,{locale:l,onOpenSettings:c})}),',
  't.jsx("div",{className:"mx-rail-air drag-region",children:e}),',
  'a&&t.jsx("div",{className:"mx-rail-space",children:a}),',
  'r,',
  't.jsx("div",{className:"mx-rail-run drag-region","aria-hidden":!0}),',
  't.jsx("div",{className:"mx-rail-foot",children:o})',
  ']})}',
].join('');

const DISPATCH_STAGE_UD_V1 = [
  '/*kitsune-dispatch-stage-v1*/',
  'const kitsuneDispatchStageLazy=u.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchStage})));',
  'function kitsuneDispatchStage(){',
  'const e=D(k=>k.locale),n=D(k=>k.theme),s=D(k=>k.toast),a=D(k=>k.host?.agents??[]),',
  'o=u.useCallback(k=>{Te("settings.open",k||"agents")},[]),',
  'r=u.useCallback(k=>{if(!k)return;V.getState().setTab("tasks"),ys(k)},[]);',
  'return t.jsx("div",{className:"mx-lent-stage","data-mx-lent":"dispatch",children:',
  't.jsx(u.Suspense,{fallback:null,children:',
  't.jsx(kitsuneDispatchStageLazy,{locale:e,theme:n,toast:s,agents:a,onOpenSettings:o,onOpenSession:r})',
  '})})}',
  'function uD(){const e=jo();return Fe(cC,"Open an automation on 自动化 (value: its id)",n=>{const s=n?.trim();return s?(cl.getState().select(s),cl.getState().edit(null),e("automations"),{text:s}):{ok:!1,error:"value must be an automation id"}},"id"),Fe("dispatch.open","Open Agent Dispatch (optional agent id)",n=>{const s=typeof n=="string"?n.trim():"";return window.__kitsuneDispatchFocus=s||null,window.dispatchEvent(new CustomEvent("kitsune:dispatch-open",{detail:{agentId:s||null}})),e("dispatch","picker"),{text:s||"dispatch"}},"agentId"),t.jsx(uP,{go:e})}',
].join('');

const DISPATCH_STAGE_UD_V2 = [
  '/*kitsune-dispatch-stage-v2*/',
  'const kitsuneDispatchStageLazy=u.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchStage})));',
  'function kitsuneDispatchStage(){',
  'const e=D(k=>k.locale),n=D(k=>k.theme),s=D(k=>k.toast),a=D(k=>k.host?.agents??[]),',
  'o=u.useCallback(k=>{Te("settings.open",k||"agents")},[]),',
  'r=u.useCallback(k=>{if(!k)return;V.getState().setTab("tasks"),ys(k)},[]);',
  'return t.jsx("div",{className:"mx-lent-stage","data-mx-lent":"dispatch",children:',
  't.jsx(u.Suspense,{fallback:null,children:',
  't.jsx(kitsuneDispatchStageLazy,{locale:e,theme:n,toast:s,agents:a,BrandIcon:Yn,onOpenSettings:o,onOpenSession:r})',
  '})})}',
  'function uD(){const e=jo();return Fe(cC,"Open an automation on 自动化 (value: its id)",n=>{const s=n?.trim();return s?(cl.getState().select(s),cl.getState().edit(null),e("automations"),{text:s}):{ok:!1,error:"value must be an automation id"}},"id"),Fe("dispatch.open","Open Agent Dispatch (optional agent id)",n=>{const s=typeof n=="string"?n.trim():"";return window.__kitsuneDispatchFocus=s||null,window.dispatchEvent(new CustomEvent("kitsune:dispatch-open",{detail:{agentId:s||null}})),e("dispatch","picker"),{text:s||"dispatch"}},"agentId"),t.jsx(uP,{go:e})}',
].join('');

const DISPATCH_STAGE_UD = [
  '/*kitsune-dispatch-stage-v3*/',
  'const kitsuneDispatchStageLazy=u.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchStage})));',
  'function kitsuneDispatchStage(){',
  'const e=D(k=>k.locale),n=D(k=>k.theme),s=D(k=>k.toast),a=D(k=>k.host?.agents??[]),',
  'o=u.useCallback(k=>{Te("settings.open",k||"agents")},[]),',
  'r=u.useCallback(k=>{if(!k)return;V.getState().setTab("tasks"),ys(k)},[]);',
  'return t.jsx("div",{className:"mx-lent-stage","data-mx-lent":"dispatch",children:',
  't.jsx(u.Suspense,{fallback:null,children:',
  't.jsx(kitsuneDispatchStageLazy,{locale:e,theme:n,toast:s,agents:a,BrandIcon:Yn,onOpenSettings:o,onOpenSession:r})',
  '})})}',
  'function uD(){const e=jo();return Fe(cC,"Open an automation on 自动化 (value: its id)",n=>{const s=n?.trim();return s?(cl.getState().select(s),cl.getState().edit(null),e("automations"),{text:s}):{ok:!1,error:"value must be an automation id"}},"id"),Fe("dispatch.open","Open Agent Dispatch (optional agent id)",n=>{const s=typeof n=="string"?n.trim():"";return window.__kitsuneDispatchFocus=s||null,window.dispatchEvent(new CustomEvent("kitsune:dispatch-open",{detail:{agentId:s||null}})),e("dispatch","picker"),{text:s||"dispatch"}},"agentId"),Fe("dispatch.openSession","Open a session by key",n=>{const s=typeof n=="string"?n.trim():"";return s?(V.getState().setTab("tasks"),ys(s),{text:s}):{ok:!1,error:"missing sessionKey"}},"sessionKey"),t.jsx(uP,{go:e})}',
].join('');

const DISPATCH_ICON_12_V1 =
  't.jsxs("svg",{width:12,height:12,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:2,strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":!0,children:[t.jsx("circle",{cx:12,cy:5,r:2.75}),t.jsx("circle",{cx:5.5,cy:18.5,r:2.5}),t.jsx("circle",{cx:18.5,cy:18.5,r:2.5}),t.jsx("path",{d:"M12 7.75V12M5.5 16v-1.75A2.25 2.25 0 0 1 7.75 12h8.5a2.25 2.25 0 0 1 2.25 2.25V16"})]})';

const DISPATCH_ICON_12 =
  't.jsxs("svg",{width:12,height:12,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:2,strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":!0,children:[t.jsx("path",{d:"m16 3 4 4-4 4"}),t.jsx("path",{d:"M20 7H7a4 4 0 0 0-4 4v1"}),t.jsx("path",{d:"m8 21-4-4 4-4"}),t.jsx("path",{d:"M4 17h13a4 4 0 0 0 4-4v-1"})]})';

editRendererFile('assets/desktop-app-CxaLn7oG.js', (s, f) => {
  s = patchOnce(s, f, {
    label: 'disable UV right-rail quota component',
    find: 'function UV({t:e}){const{client:n}=rn();return n?t.jsx(GV,{client:n,t:e}):null}',
    replace: 'function UV(){return null}',
    already: 'function UV(){return null}',
  });
  s = patchOnce(s, f, {
    label: 'remove UV from HY right-rail footer fragment',
    find: 'r=u.useMemo(()=>t.jsxs(t.Fragment,{children:[t.jsx(UV,{t:e}),t.jsx(Aq,{t:e})]}),[e])',
    replace: 'r=u.useMemo(()=>t.jsx(Aq,{t:e}),[e])',
    already: s.includes('/*kitsune-v4-no-appearance-btn*/')
      ? 'r=null,/*kitsune-v4-no-appearance-btn*/'
      : 'r=u.useMemo(()=>t.jsx(Aq,{t:e}),[e])',
  });
  s = patchFunctionOnce(s, f, {
    label: 'replace HR items stage with lazy WorklogStage',
    startPrefix: 'function HR(){const e=le(C=>C.room),',
    afterSuffix: 'const WR=1100;',
    replace: WORKLOG_STAGE_HR,
    already: '/*kitsune-worklog-stage-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'mount lazy RailUpdateBadge inside .mx-rail (Ij)',
    find: [
      'function Ij({lights:e,nativeLights:n,fullscreen:s,space:a,account:o,children:r}){const i=s||!e&&!n;return t.jsxs("div",{className:"mx-rail","data-messenger-rail":"","data-native-lights":n?"":void 0,"data-fullscreen":s?"":void 0,"data-bare":i?"":void 0,children:[t.jsx("div",{className:"mx-rail-air drag-region",children:e}),a&&t.jsx("div",{className:"mx-rail-space",children:a}),r,t.jsx("div",{className:"mx-rail-run drag-region","aria-hidden":!0}),t.jsx("div",{className:"mx-rail-foot",children:o})]})}',
      RAIL_UPDATE_IJ_V1,
    ],
    replace: RAIL_UPDATE_IJ,
    already: '/*kitsune-rail-update-v2*/',
  });
  s = patchOnce(s, f, {
    label: 'hydrate DY updater status on mount without bypassing autoCheckOnStart',
    find: 'u.useEffect(()=>{At&&s.checkForUpdates().then(Ie)},[s,Ie])',
    replace:
      'u.useEffect(()=>{At&&window.jay?.setUpdateMembership?.({action:"status"}).then(k=>{k&&typeof k=="object"&&Ie(k)}).catch(()=>{})},[s,Ie])',
    already:
      'window.jay?.setUpdateMembership?.({action:"status"}).then(k=>{k&&typeof k=="object"&&Ie(k)}).catch(()=>{})',
  });
  s = patchOnce(s, f, {
    label: 'suppress legacy NY floating update toast in favor of RailUpdateBadge',
    find: 'Y&&!B&&!Ne&&!Ct&&t.jsx(NY,{',
    replace: '!1&&Y&&!B&&!Ne&&!Ct&&t.jsx(NY,{',
    already: '!1&&Y&&!B&&!Ne&&!Ct&&t.jsx(NY,{',
  });
  s = patchOnce(s, f, {
    label: 'replace legacy models.utility/promptGuess search index with models.share',
    find: '{id:"models.utility",section:"models",title:{zh:"后台小任务模型",en:"Utility model"},desc:{zh:"挑一个你的模型专门跑轻量后台活：新会话自动起名、重命名推荐、预测下一条输入。",en:"One of your models for light background chores: naming new sessions, suggesting names on rename, guessing your next message."},alias:["utility","小任务","轻量","起名","命名","标题","title","name","rename","重命名","background","后台"],cloudHidden:!0},{id:"models.promptGuess",section:"models",title:{zh:"预测下一条输入",en:"Guess my next message"},desc:{zh:"每轮结束后用你的模型猜你下一句，灰字显示在输入框里，按 Tab 填入。所有智能体都可用。",en:"After each turn, one of your models guesses your next message; it shows greyed in the input and Tab fills it in. For every agent."},alias:["预测","猜","下一句","下一条","补全","自动补全","输入建议","灰字","提示词","tab","ghost text","suggestion","autocomplete","next prompt","prompt suggestion","predict","codex"],cloudHidden:!0}',
    replace:
      '{id:"models.share",section:"models",title:{zh:"跨智能体共享模型",en:"Cross-Agent Model Sharing"},desc:{zh:"",en:""},alias:["共享","共享模型","跨智能体","share","vibe","claude","codex","model share"],cloudHidden:!0}',
    already: '{id:"models.share",section:"models",',
  });
  s = patchOnce(s, f, {
    label: 'replace legacy models.utility/promptGuess ja search map with models.share',
    find: '"models.utility":{title:"バックグラウンド用モデル",desc:"新規セッションの自動命名、名前変更の候補、次の入力予測など軽量なバックグラウンド処理に使うモデルを選びます。",alias:["ユーティリティ","軽量","バックグラウンド","自動命名","タイトル","名前変更"]},"models.promptGuess":{title:"次の入力を予測",desc:"各ターンの終了後に次のメッセージを予測し、入力欄に薄く表示して Tab で補完します。すべてのエージェントで使えます。",alias:["予測","補完","オートコンプリート","入力候補","ゴーストテキスト","プロンプト候補"]}',
    replace:
      '"models.share":{title:"クロスエージェントモデル共有",desc:"",alias:["共有","クロスエージェント","share","vibe"]}',
    already: '"models.share":{title:',
  });
  s = patchOnce(s, f, {
    label: 'register dispatch.open / dispatch.openSession commands and lazy AgentDispatchStage wrapper (uD)',
    find: [
      DISPATCH_STAGE_UD_V2,
      DISPATCH_STAGE_UD_V1,
      'function uD(){const e=jo();return Fe(cC,"Open an automation on 自动化 (value: its id)",n=>{const s=n?.trim();return s?(cl.getState().select(s),cl.getState().edit(null),e("automations"),{text:s}):{ok:!1,error:"value must be an automation id"}},"id"),t.jsx(uP,{go:e})}',
    ],
    replace: DISPATCH_STAGE_UD,
    already: '/*kitsune-dispatch-stage-v3*/',
  });
  s = patchOnce(s, f, {
    label: 'mount kitsuneDispatchStage in pD stage switch',
    find: 'f==="extensions"&&x?t.jsx(dD,{id:"extensions",children:x}):C?t.jsx(_w,{page:!0}):',
    replace:
      'f==="extensions"&&x?t.jsx(dD,{id:"extensions",children:x}):f==="dispatch"?t.jsx(kitsuneDispatchStage,{}):C?t.jsx(_w,{page:!0}):',
    already: ':f==="dispatch"?t.jsx(kitsuneDispatchStage,{}):',
  });
  s = patchOnce(s, f, {
    label: 'add dispatch icon to rP command palette place icons',
    find: [
      `extensions:t.jsx(pA,{size:12}),dispatch:${DISPATCH_ICON_12_V1},apps:t.jsx(jO,{size:12})}`,
      'extensions:t.jsx(pA,{size:12}),apps:t.jsx(jO,{size:12})}',
    ],
    replace: `extensions:t.jsx(pA,{size:12}),dispatch:${DISPATCH_ICON_12},apps:t.jsx(jO,{size:12})}`,
    already: `extensions:t.jsx(pA,{size:12}),dispatch:${DISPATCH_ICON_12},`,
  });
  s = patchOnce(s, f, {
    label: 'add dispatch entry to IP onboarding map',
    find: 'workspaces:null,network:null,extensions:null};',
    replace: 'workspaces:null,network:null,extensions:null,dispatch:null};',
    already: 'workspaces:null,network:null,extensions:null,dispatch:null};',
  });
  s = patchOnce(s, f, {
    label: 'add dispatch label to QR breadcrumb back button',
    find: 'e.tab==="contacts"?n("m.tab.contacts"):n("m.tab.chats")',
    replace: 'e.tab==="contacts"?n("m.tab.contacts"):e.tab==="dispatch"?n("m.tab.dispatch"):n("m.tab.chats")',
    already: 'e.tab==="dispatch"?n("m.tab.dispatch"):',
  });
  s = patchOnce(s, f, {
    label: 'expand Settings Search aJ access row to all permission-managed agents and 5 modes including kitsune',
    find: [
      '{row:"access",alias:["access","approval","审批","权限","工作区","全权限","workspace","full","permission","permissions","bypass","yolo","自动","auto","sandbox","沙箱"],agents:["kitsune","claude","codex","antigravity","vibe","opencode","kimi","grok","qwen","zcode","codebuddy"]}',
      '{row:"access",alias:["access","approval","审批","权限","permission","permissions","bypass","yolo","自动","auto","sandbox","沙箱"],agents:["claude","codex","grok","kimi","perch"]}',
      '{row:"access",alias:["access","approval","审批","权限","permission","permissions","bypass","yolo","自动","auto","sandbox","沙箱"],agents:["claude","codex","grok","kimi"]}',
    ],
    replace: s.includes('"kimi","perch"')
      ? '{row:"access",alias:["access","approval","审批","权限","只读","规划","plan","read-only","询问","ask","自动编辑","acceptEdits","工作区","全权限","workspace","full","permission","permissions","bypass","yolo","自动","auto","sandbox","沙箱"],agents:["kitsune","claude","codex","antigravity","vibe","opencode","kimi","grok","qwen","zcode","codebuddy","perch"]}'
      : '{row:"access",alias:["access","approval","审批","权限","只读","规划","plan","read-only","询问","ask","自动编辑","acceptEdits","工作区","全权限","workspace","full","permission","permissions","bypass","yolo","自动","auto","sandbox","沙箱"],agents:["kitsune","claude","codex","antigravity","vibe","opencode","kimi","grok","qwen","zcode","codebuddy"]}',
    already:
      '"只读","规划","plan","read-only","询问","ask","自动编辑","acceptEdits","工作区","全权限"',
  });
  s = patchOnce(s, f, {
    label: 'include kitsune in Settings Search aJ autoCompact row',
    find: '{row:"autoCompact",alias:["auto-compact","auto compact","autocompact","compact","压缩","自动压缩","触发点","trigger","context","上下文"],agents:["claude","codex"]}',
    replace:
      '{row:"autoCompact",alias:["auto-compact","auto compact","autocompact","compact","压缩","自动压缩","触发点","trigger","context","上下文"],agents:["kitsune","claude","codex"]}',
    already:
      '{row:"autoCompact",alias:["auto-compact","auto compact","autocompact","compact","压缩","自动压缩","触发点","trigger","context","上下文"],agents:["kitsune","claude","codex"]}',
  });
  s = patchOnce(s, f, {
    label: 'add hidden ws-memory side door and decouple files/memory active state in g_',
    find: 'd=(x,h,f,b)=>{const v=l&&(c===x||x==="files"&&c==="memory");return t.jsx("button",{type:"button",className:"mx-side-door","data-on":v?"":void 0,"aria-pressed":v,"aria-label":f,title:b,onClick:()=>u3(x),"data-mx-side-door":`ws-${x}`,children:h},x)},p=n("m.workspace.files"),m=n("m.workspace.git"),g=n("m.workspace.artifacts");return t.jsxs(t.Fragment,{children:[d("files",t.jsx(dk,{size:20}),p,tm(p,"files.toggle")),o&&d("changes",t.jsx(uk,{size:20}),m,m),r>0&&d("artifacts",t.jsx(L2,{size:20}),g,g)]})}',
    replace:
      '/*kitsune-ws-memory-door-v1*/d=(x,h,f,b)=>{const v=l&&(c===x);return t.jsx("button",{type:"button",className:"mx-side-door","data-on":v?"":void 0,"aria-pressed":v,"aria-label":f,title:b,onClick:()=>u3(x),"data-mx-side-door":`ws-${x}`,children:h},x)},p=n("m.workspace.files"),m=n("m.workspace.git"),g=n("m.workspace.artifacts");return t.jsxs(t.Fragment,{children:[d("files",t.jsx(dk,{size:20}),p,tm(p,"files.toggle")),d("memory",null,n("m.workspace.memory")||"Memory",n("m.workspace.memory")||"Memory"),o&&d("changes",t.jsx(uk,{size:20}),m,m),r>0&&d("artifacts",t.jsx(L2,{size:20}),g,g)]})}',
    already: '/*kitsune-ws-memory-door-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'remove .mx-col-space indicator slot from O_ (.mx-col-head)',
    find: 'children:d("m.local.sessions")}),o&&t.jsx("div",{className:"mx-col-space",children:o}),t.jsx("div",{className:"mx-col-acts no-drag"',
    replace: 'children:d("m.local.sessions")}),t.jsx("div",{className:"mx-col-acts no-drag"',
    already: 'children:d("m.local.sessions")}),t.jsx("div",{className:"mx-col-acts no-drag"',
  });
  s = patchOnce(s, f, {
    label: 'remove caption:XV mount from messengerRail',
    find: 'space:t.jsx(H0,{t:e,rail:!0}),caption:t.jsx(XV,{}),tools:t.jsx(dj,{t:e})',
    replace: 'space:t.jsx(H0,{t:e,rail:!0}),caption:null,tools:t.jsx(dj,{t:e})',
    already: 'space:t.jsx(H0,{t:e,rail:!0}),caption:null,tools:t.jsx(dj,{t:e})',
  });
  s = patchOnce(s, f, {
    label: 'remove y7 space-caption portal into Lt.caption',
    find: 'Lt.line),Lt.caption&&xt.createPortal(t.jsx(y7,{view:E,current:se,showLocal:Sa}),Lt.caption),Lt.section&&',
    replace: 'Lt.line),Lt.section&&',
    already: 'Lt.line),Lt.section&&',
  });
  s = patchOnce(s, f, {
    label: 'delete dead y7 space-caption component (● 本机)',
    find: 'function y7({view:e,current:n,showLocal:s}){if(e.kind==="local"&&!s&&!e.stateText)return null;const a=e.state==="failed"?"var(--th-err)":e.state==="degraded"?"var(--th-badge-warn-text)":"var(--th-ok)";return t.jsxs("span",{className:"flex min-w-0 items-center gap-[5px] text-[12px] leading-4 text-fg-4","data-space-caption":e.state,children:[t.jsx("span",{"aria-hidden":"true",className:"size-1.5 shrink-0 rounded-full",style:{background:a}}),t.jsx("span",{className:P("min-w-0 truncate",e.kind==="remote"&&"font-mono"),"data-tip-clip":"",title:n.name,children:n.name}),e.stateText&&t.jsxs("span",{className:"shrink-0",style:{color:a},children:["· ",e.stateText]})]})}let Us={collabSlot:null,attach:null};',
    replace: 'let Us={collabSlot:null,attach:null};',
    already: 'i??"text-fg-4"),children:["· ",e.stateText]})]})}let Us={collabSlot:null,attach:null};',
  });
  s = patchOnce(s, f, {
    label: 'delete dead XV caption ref component',
    find: 'function XV(){return t.jsx("span",{ref:Ze.setCaption,className:"flex min-w-0"})}const W0=',
    replace: 'const W0=',
    already: 'ref:Ze.setSection})}),document.body)]})}const W0=',
  });
  s = patchV4DesktopApp(s, f, { patchOnce, stats, rootDir: root });
  s = patchBotsForFile(s, f, { patchOnce, stats });
  return s;
});

// ---------------------------------------------------------------------------
// 2b. Patch reading-zoom-qwdZ1T5c.js (i18n, book-open rail icon, WorklogSidebar b$, dispatch 6th rail tab)
// ---------------------------------------------------------------------------
const WORKLOG_SIDEBAR_B = [
  '/*kitsune-worklog-sidebar-v1*/',
  'const kitsuneWorklogSidebarLazy=f.lazy(()=>import("./worklog-ui.js").then(m=>({default:m.WorklogSidebar})));',
  'function b$(){',
  'const s=F(k=>k.locale),n=F(k=>k.theme),a=F(k=>k.workspaces),l=G(k=>k.workspace??null),c=F(k=>k.host?.workspace??null),o=l??c,r=F(k=>k.sessions),{pickFolder:i}=le();',
  'return t.jsx("div",{className:"mx-items-col","data-mx-items-col":"",children:',
  't.jsx(f.Suspense,{fallback:null,children:',
  't.jsx(kitsuneWorklogSidebarLazy,{locale:s,theme:n,workspaces:a,activeWorkspace:o,sessions:r,pickFolder:i})',
  '})})}',
].join('');

const DISPATCH_RAIL_ICON_V1 = [
  '/*kitsune-dispatch-rail-icon-v1*/',
  'function kitsuneDispatchRailIcon({size:e=20}){return t.jsxs("svg",{width:e,height:e,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:1.8,strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":!0,children:[t.jsx("circle",{cx:12,cy:5,r:2.75}),t.jsx("circle",{cx:5.5,cy:18.5,r:2.5}),t.jsx("circle",{cx:18.5,cy:18.5,r:2.5}),t.jsx("path",{d:"M12 7.75V12M5.5 16v-1.75A2.25 2.25 0 0 1 7.75 12h8.5a2.25 2.25 0 0 1 2.25 2.25V16"})]})}',
].join('');

const DISPATCH_RAIL_ICON_V2 = [
  '/*kitsune-dispatch-rail-icon-v2*/',
  'function kitsuneDispatchRailIcon({size:e=20}){return t.jsxs("svg",{width:e,height:e,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:2,strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":!0,children:[t.jsx("circle",{cx:12,cy:5,r:2.75}),t.jsx("circle",{cx:5.5,cy:18.5,r:2.5}),t.jsx("circle",{cx:18.5,cy:18.5,r:2.5}),t.jsx("path",{d:"M12 7.75V12M5.5 16v-1.75A2.25 2.25 0 0 1 7.75 12h8.5a2.25 2.25 0 0 1 2.25 2.25V16"})]})}',
].join('');

const DISPATCH_RAIL_ICON_V3 = [
  '/*kitsune-dispatch-rail-icon-v3*/',
  'function kitsuneDispatchRailIcon({size:e=20}){return t.jsxs("svg",{width:e,height:e,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:2,strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":!0,children:[t.jsx("path",{d:"m16 3 4 4-4 4"}),t.jsx("path",{d:"M20 7H7a4 4 0 0 0-4 4v1"}),t.jsx("path",{d:"m8 21-4-4 4-4"}),t.jsx("path",{d:"M4 17h13a4 4 0 0 0 4-4v-1"})]})}',
].join('');

const DISPATCH_RAIL_ICON = buildV4DispatchRailIcon(root);
const SIDE_CLOSE_X_PATH = loadV4IconPath(root, 'x');
const SIDE_CLOSE_ICON_JSX = SIDE_CLOSE_X_PATH
  ? `t.jsx("svg",{width:15,height:15,viewBox:"0 0 256 256",fill:"currentColor",stroke:"none","aria-hidden":!0,children:t.jsx("path",{d:${JSON.stringify(SIDE_CLOSE_X_PATH)}})})`
  : 't.jsxs("svg",{width:15,height:15,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:2,strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":!0,children:[t.jsx("path",{d:"M18 6 6 18"}),t.jsx("path",{d:"m6 6 12 12"})]})';

editRendererFile('assets/reading-zoom-qwdZ1T5c.js', (s, f) => {
  s = patchOnce(s, f, {
    label: 'rename m.tab.items / m.tab.itemsBar to 工作日志 (zh)',
    find: '"m.tab.items":"事项","m.tab.itemsBar":"事项"',
    replace: '"m.tab.items":"工作日志","m.tab.itemsBar":"工作日志"',
    already: '"m.tab.items":"工作日志","m.tab.itemsBar":"工作日志"',
  });
  s = patchOnce(s, f, {
    label: 'rename m.tab.items / m.tab.itemsBar to Work Log (en)',
    find: '"m.tab.items":"Work items","m.tab.itemsBar":"Items"',
    replace: '"m.tab.items":"Work Log","m.tab.itemsBar":"Work Log"',
    already: '"m.tab.items":"Work Log","m.tab.itemsBar":"Work Log"',
  });
  s = patchOnce(s, f, {
    label: 'add m.tab.dispatch label (zh)',
    find: '"m.tab.extensions":"插件"',
    replace: '"m.tab.extensions":"插件","m.tab.dispatch":"协同调度"',
    already: '"m.tab.dispatch":"协同调度"',
  });
  s = patchOnce(s, f, {
    label: 'add m.tab.dispatch label (en)',
    find: '"m.tab.extensions":"Plugins"',
    replace: '"m.tab.extensions":"Plugins","m.tab.dispatch":"Agent Dispatch"',
    already: '"m.tab.dispatch":"Agent Dispatch"',
  });
  s = patchOnce(s, f, {
    label: 'set B1 persisted tab restore list (include dispatch, exclude docs)',
    find: [
      'B1=["tasks","items","docs","workspaces","extensions"]',
      'B1=["tasks","items","docs","workspaces","extensions","dispatch"]',
    ],
    replace: 'B1=["tasks","items","workspaces","extensions","dispatch"]',
    already: 'B1=["tasks","items","workspaces","extensions","dispatch"',
  });
  s = patchOnce(s, f, {
    label: 'set rail order/pinnable sets (tasks default, items+dispatch in More, no docs) and migrate -> portable.v6',
    find: [
      'const eu=["items","docs","workspaces","extensions"],ZE=new Set(["items","docs","workspaces","extensions"]),Ws=["tasks"],QE=[...Ws,...eu],AT=["items","docs","workspaces","extensions"],ia=[...Ws,...AT],TT=["items","docs","workspaces","extensions"],yg=["tasks","items","docs","workspaces","extensions"],Jl=5,MT=["tasks","items","docs","workspaces","extensions"],tu="jay.messenger.rail.portable.v3",vg="jay.messenger.railPins.portable.v3",su="jay.messenger.bar.portable.v3",jg="jay.messenger.barPins.portable.v3"',
      'const eu=["items","docs","workspaces","extensions","dispatch"],ZE=new Set(["items","docs","workspaces","extensions","dispatch"]),Ws=["tasks"],QE=[...Ws,...eu],AT=["items","docs","workspaces","extensions","dispatch"],ia=[...Ws,...AT],TT=["items","docs","workspaces","extensions","dispatch"],yg=["tasks","items","docs","workspaces","extensions","dispatch"],Jl=5,MT=["tasks","items","docs","workspaces","extensions","dispatch"],tu="jay.messenger.rail.portable.v4",vg="jay.messenger.railPins.portable.v4",su="jay.messenger.bar.portable.v4",jg="jay.messenger.barPins.portable.v4"',
      'const eu=["items","workspaces","extensions","dispatch"],ZE=new Set(["items","workspaces","extensions","dispatch"]),Ws=["tasks"],QE=[...Ws,...eu],AT=["items"],ia=[...Ws,...AT],TT=["items"],yg=["tasks","items","workspaces","extensions","dispatch"],Jl=5,MT=["tasks","items","workspaces","extensions","dispatch"],tu="jay.messenger.rail.portable.v5",vg="jay.messenger.railPins.portable.v5",su="jay.messenger.bar.portable.v5",jg="jay.messenger.barPins.portable.v5"',
    ],
    replace:
      'const eu=["items","workspaces","extensions","dispatch"],ZE=new Set(["items","workspaces","extensions","dispatch"]),Ws=["tasks"],QE=[...Ws,...eu],AT=[],ia=[...Ws,...AT],TT=[],yg=["tasks","items","workspaces","extensions","dispatch"],Jl=5,MT=["tasks","items","workspaces","extensions","dispatch"],tu="jay.messenger.rail.portable.v6",vg="jay.messenger.railPins.portable.v6",su="jay.messenger.bar.portable.v6",jg="jay.messenger.barPins.portable.v6"',
    already: 'tu="jay.messenger.rail.portable.v6",vg="jay.messenger.railPins.portable.v6"',
  });
  // Kitsune: surface docs (文档) and bots (contacts -> 机器人) in the rail "More" menu.
  // `eu` is the pinnable place whitelist; `QE=[...Ws,...eu]` feeds the More popover.
  // Real bot/assistant management + DM chats are unblocked by patchBotsForFile().
  s = patchOnce(s, f, {
    label: 'add docs to rail pinnable whitelist (eu/ZE)',
    find: [
      'const eu=["items","workspaces","extensions","dispatch"],ZE=new Set(["items","workspaces","extensions","dispatch"]),Ws=["tasks"],QE=[...Ws,...eu],AT=[],ia=[...Ws,...AT],TT=[],yg=["tasks","items","workspaces","extensions","dispatch"]',
      'const eu=["items","workspaces","extensions","dispatch","contacts","docs"],ZE=new Set(["items","workspaces","extensions","dispatch","contacts","docs"]),Ws=["tasks"],QE=[...Ws,...eu],AT=[],ia=[...Ws,...AT],TT=[],yg=["tasks","items","workspaces","extensions","dispatch"]',
    ],
    replace:
      'const eu=["items","workspaces","extensions","dispatch","docs"],ZE=new Set(["items","workspaces","extensions","dispatch","docs"]),Ws=["tasks"],QE=[...Ws,...eu],AT=[],ia=[...Ws,...AT],TT=[],yg=["tasks","items","workspaces","extensions","dispatch"]',
    already: 'const eu=["items","workspaces","extensions","dispatch","docs',
  });
  // `docs` was gated behind `h = So()` (host.spaceDocs), which is false on a local
  // portable install -> the docs entry never entered yF() at all. Make it unconditional.
  s = patchOnce(s, f, {
    label: 'always expose docs place in yF (drop spaceDocs gate)',
    find: '...h?[{id:"docs",label:r("docs.place"),icon:t.jsx(xs,{...b})}]:[],',
    replace: '{id:"docs",label:r("docs.place"),icon:t.jsx(xs,{...b})},',
    already: '{id:"docs",label:r("docs.place"),icon:t.jsx(xs,{...b})},',
  });
  s = patchBotsForFile(s, f, { patchOnce, stats });
  s = patchOnce(s, f, {
    label: 'suppress DT() legacy rail migration hint popup (CP)',
    find: 'function DT(){const e=Sg();if(e){let n=!1;try{n=ie().getItem(Vl)==="owed"}catch{}return{rail:e,hint:n}}const s=OT();on(ia);try{ie().setItem(Vl,s?"owed":"seen")}catch{}return{rail:[...ia],hint:s}}',
    replace:
      '/*kitsune-no-rail-hint-v1*/function DT(){const e=Sg();if(e)return{rail:e,hint:!1};on(ia);try{ie().setItem(Vl,"seen")}catch{}return{rail:[...ia],hint:!1}}',
    already: '/*kitsune-no-rail-hint-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'define kitsuneDispatchRailIcon helper before yF',
    find: [
      `const eb={room:null};${DISPATCH_RAIL_ICON_V3}function yF(`,
      `const eb={room:null};${DISPATCH_RAIL_ICON_V2}function yF(`,
      `const eb={room:null};${DISPATCH_RAIL_ICON_V1}function yF(`,
      'const eb={room:null};function yF(',
    ],
    replace: `const eb={room:null};${DISPATCH_RAIL_ICON}function yF(`,
    already: '/*kitsune-dispatch-rail-icon-v4*/',
  });
  s = patchOnce(s, f, {
    label: 'swap items rail icon to book-open (Vw) and clear legacy badges',
    find: '{id:"items",label:n("m.tab.items"),icon:t.jsx(Hc,{...b}),calls:m.calls,fresh:m.dot}',
    replace: '{id:"items",label:n("m.tab.items"),icon:t.jsx(Vw,{...b}),calls:0,fresh:!1}',
    already: '{id:"items",label:n("m.tab.items"),icon:t.jsx(Vw,{...b}),calls:0,fresh:!1}',
  });
  s = patchOnce(s, f, {
    label: 'append 6th rail place item dispatch after extensions in yF',
    find: '...p.extensions?[{id:"extensions",label:n("m.tab.extensions"),icon:t.jsx(FS,{size:20})}]:[]]}',
    replace:
      '...p.extensions?[{id:"extensions",label:n("m.tab.extensions"),icon:t.jsx(FS,{size:20})}]:[],{id:"dispatch",label:n("m.tab.dispatch"),icon:t.jsx(kitsuneDispatchRailIcon,{size:20})}]}',
    already: '{id:"dispatch",label:n("m.tab.dispatch"),icon:t.jsx(kitsuneDispatchRailIcon,{size:20})}',
  });
  s = patchOnce(s, f, {
    label: 'add dispatch to C$ tab title map',
    find: 'extensions:"m.tab.extensions",apps:"m.tab.apps"};function A$(',
    replace: 'extensions:"m.tab.extensions",apps:"m.tab.apps",dispatch:"m.tab.dispatch"};function A$(',
    already: 'apps:"m.tab.apps",dispatch:"m.tab.dispatch"};function A$(',
  });
  s = patchOnce(s, f, {
    label: 'add dispatch to T$ and M$ tab search maps',
    find: 'extensions:"m.search.tasks",apps:"m.search.tasks"},M$={chats:"",tasks:"",items:"",docs:"",workspaces:"",network:"",contacts:"",automations:"",extensions:"",apps:""};',
    replace:
      'extensions:"m.search.tasks",apps:"m.search.tasks",dispatch:"m.search.tasks"},M$={chats:"",tasks:"",items:"",docs:"",workspaces:"",network:"",contacts:"",automations:"",extensions:"",apps:"",dispatch:""};',
    already: 'apps:"m.search.tasks",dispatch:"m.search.tasks"},M$={',
  });
  s = patchOnce(s, f, {
    label: 'skip middle sidebar header in j$ for dispatch tab',
    find: 'if(e==="items"||e==="contacts"||e==="extensions"||e==="apps"||e==="workspaces"&&!d)return null;',
    replace:
      'if(e==="items"||e==="contacts"||e==="extensions"||e==="apps"||e==="dispatch"||e==="workspaces"&&!d)return null;',
    already: 'e==="apps"||e==="dispatch"||e==="workspaces"&&!d)return null;',
  });
  s = patchOnce(s, f, {
    label: 'fold middle .mx-col sidebar in UF for dispatch tab and restore native folding',
    find: [
      'b=(r==="extensions"||r==="apps")&&!c||BA(g,y,w),v=!b&&y',
      'b=(r==="apps")&&!c||BA(g,y,w),/*kitsune-v4-keep-sidebar-on-extensions*/v=!b&&y',
      'b=!1,/*kitsune-v4-never-inert-col*/v=!1',
    ],
    replace: 'b=(r==="extensions"||r==="apps"||r==="dispatch")&&!c||BA(g,y,w),v=!b&&y',
    already: 'b=(r==="extensions"||r==="apps"||r==="dispatch")&&!c||BA(g,y,w),v=!b&&y',
  });
  s = patchOnce(s, f, {
    label: 'remove .mx-col-space indicator slot from UF (.mx-col-head)',
    find: 'children:r==="docs"?o("docs.place"):a(C$[r])}),e&&t.jsx("div",{className:"mx-col-space",children:e}),t.jsxs("div",{className:"mx-col-acts no-drag"',
    replace: 'children:r==="docs"?o("docs.place"):a(C$[r])}),t.jsxs("div",{className:"mx-col-acts no-drag"',
    already: 'children:r==="docs"?o("docs.place"):a(C$[r])}),t.jsxs("div",{className:"mx-col-acts no-drag"',
  });
  s = patchOnce(s, f, {
    label: 'remove task filter button (f$) from .mx-col-head so tasks header has only + and fold',
    find: 'r==="tasks"&&t.jsx(f$,{anchor:j.current}),',
    replace: '/*kitsune-no-task-filter*/',
    already: '/*kitsune-no-task-filter*/',
  });
  s = patchOnce(s, f, {
    label: 'hide sidebar search bar in UF for dispatch tab',
    find: 'E=r!=="items"&&r!=="docs"&&r!=="automations"&&r!=="extensions"&&r!=="apps"',
    replace: 'E=r!=="items"&&r!=="docs"&&r!=="automations"&&r!=="extensions"&&r!=="apps"&&r!=="dispatch"',
    already: 'r!=="extensions"&&r!=="apps"&&r!=="dispatch"',
  });
  s = patchOnce(s, f, {
    label: 'replace b$ items sidebar with lazy WorklogSidebar',
    find: 'function b$({active:e}){return t.jsx("div",{className:"mx-items-col","data-mx-items-col":"",children:t.jsx(T0,{active:e,onGo:k$})})}',
    replace: WORKLOG_SIDEBAR_B,
    already: '/*kitsune-worklog-sidebar-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'expose global __kitsuneCloseSide fallback on yb() for .mx-side dismissal',
    find: 'function yb(){Zd.setState({over:!1}),Ze.setState({open:!1})}',
    replace:
      '/*kitsune-side-close-hook-v1*/function yb(){Zd.setState({over:!1}),Ze.setState({open:!1})}if(typeof window<"u")window.__kitsuneCloseSide=yb;',
    already: '/*kitsune-side-close-hook-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'allow independent files and memory view toggling in DF(e)',
    find: 'function DF(e){if(vb()){const n=la.getState().view;(n==="memory"?"files":n)===e?(L("ui.dock.view",{view:e,via:"side",action:"close"}),yb()):(la.setState({view:e}),L("ui.dock.view",{view:e,via:"side",action:"switch"}));return}const s=jb();s&&Bo(s,"side",e)}',
    replace:
      '/*kitsune-side-memory-view-v1*/function DF(e){if(vb()){const n=la.getState().view;n===e?(L("ui.dock.view",{view:e,via:"side",action:"close"}),yb()):(la.setState({view:e}),L("ui.dock.view",{view:e,via:"side",action:"switch"}));return}const s=jb();s&&Bo(s,"side",e)}',
    already: '/*kitsune-side-memory-view-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'add close button to H2 artifacts drawer header (.mx-wsart-head)',
    find: 't.jsxs("div",{className:"mx-wsart-head",children:[t.jsx("span",{children:s("m.workspace.artifacts")}),o.total>0&&t.jsx("span",{className:"mx-section-n",children:o.total})]}),',
    replace: `t.jsxs("div",{className:"mx-wsart-head",children:[t.jsx("span",{children:s("m.workspace.artifacts")}),o.total>0&&t.jsx("span",{className:"mx-section-n",children:o.total}),/*kitsune-side-close-h2-v1*/t.jsx("button",{type:"button",className:"mx-icon-btn no-drag","data-mx-side-close":"","aria-label":s("m.close")||"Close",title:s("m.close")||"Close",onClick:()=>yb(),children:${SIDE_CLOSE_ICON_JSX}})]}),`,
    already: '/*kitsune-side-close-h2-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'add close button to gb drawer header (.mx-ws-x-head) when tile:true only',
    find: 't.jsx(MI,{path:e})]}),i.gitFailure&&',
    replace: `t.jsx(MI,{path:e}),/*kitsune-side-close-gb-v1*/n&&t.jsx("button",{type:"button",className:"mx-icon-btn no-drag","data-mx-side-close":"","aria-label":h("m.close")||"Close",title:h("m.close")||"Close",onClick:()=>yb(),children:${SIDE_CLOSE_ICON_JSX}})]}),i.gitFailure&&`,
    already: '/*kitsune-side-close-gb-v1*/',
  });
  return s;
});

// ---------------------------------------------------------------------------
// 2c. Patch Japanese i18n bundles & secondary channels items button (mL)
// ---------------------------------------------------------------------------
editRendererFile('assets/i18n-ja-D3POLEzl.js', (s, f) => {
  s = patchOnce(s, f, {
    label: 'rename m.tab.items / m.tab.itemsBar to 作業ログ (ja)',
    find: '"m.tab.items":"課題","m.tab.itemsBar":"課題"',
    replace: '"m.tab.items":"作業ログ","m.tab.itemsBar":"作業ログ"',
    already: '"m.tab.items":"作業ログ","m.tab.itemsBar":"作業ログ"',
  });
  s = patchOnce(s, f, {
    label: 'add m.tab.dispatch label (ja)',
    find: '"m.tab.extensions":"プラグイン"',
    replace: '"m.tab.extensions":"プラグイン","m.tab.dispatch":"エージェント連携"',
    already: '"m.tab.dispatch":"エージェント連携"',
  });
  s = patchBotsForFile(s, f, { patchOnce, stats });
  return s;
});

editRendererFile('assets/index-BcOibvcg.js', (s, f) => {
  s = patchOnce(s, f, {
    label: 'rename chat.tab.items to 作業ログ (ja)',
    find: '"chat.tab.items":"課題"',
    replace: '"chat.tab.items":"作業ログ"',
    already: '"chat.tab.items":"作業ログ"',
  });
  s = patchOnce(s, f, {
    label: 'add hub.keyOrigin.account-share label (ja)',
    find: '"hub.keyOrigin.manual":"自分で追加"',
    replace: '"hub.keyOrigin.account-share":"共有アカウント","hub.keyOrigin.manual":"自分で追加"',
    already: '"hub.keyOrigin.account-share":"共有アカウント"',
  });
  s = patchOnce(s, f, {
    label: 'add config.agentAdvantageKitsune i18n (ja)',
    find: '"config.agentAdvantageOpencode":"OpenCode で設定したプロバイダーのモデルを実行する、オープンソースのコーディングエージェント。ログイン不要の無料モデルも付属しています",',
    replace:
      '"config.agentAdvantageKitsune":"","config.agentAdvantageOpencode":"",',
    already: '"config.agentAdvantageKitsune":"',
  });
  return s;
});

const WORKLOG_CHANNELS_ML = [
  '/*kitsune-worklog-ml-v1*/',
  'function mL({on:e,onOpen:s}){const{t:n}=de();return t.jsxs("button",{type:"button",onClick:s,"aria-pressed":e,className:j(Ik,zk(e)),"data-channels-items":0,children:[',
  't.jsx("span",{className:Ek,children:t.jsx(je,{name:"items",size:14})}),',
  't.jsx("span",{className:j(ll,"flex-1",e?"font-semibold text-fg":"font-medium text-fg-2"),children:n("chat.tab.items")})',
  ']})}',
].join('');

editRendererFile('assets/triage-live-board-DcMj1ZyG.js', (s, f) =>
  patchFunctionOnce(s, f, {
    label: 'clear legacy item badges in mL channels button',
    startPrefix: 'function mL({on:e,onOpen:s}){const{t:n}=de(),a=yS(!0),r=bg(!0),o=r.calls,',
    replace: WORKLOG_CHANNELS_ML,
    already: '/*kitsune-worklog-ml-v1*/',
  }),
);

// ---------------------------------------------------------------------------
// 2d. Patch settings-modal-CejBoFnQ.js (mount lazy SystemExtras in Ja System page,
//     preserving exact single `title:"Kitsune vX.Y.Z"` string for version checks)
// ---------------------------------------------------------------------------
const SYSTEM_UPDATE_CARD_RE =
  /e\.jsx\(I,\{card:!0,anchor:"system\.update",title:r\.locale==="zh-CN"\?"版本":"Version",children:e\.jsx\(C,\{title:"(Kitsune v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)",subtitle:r\.locale==="zh-CN"\?"账号目录：\.\\\\accounts\\\\ · 配置目录：\.\\\\\.kitsune-data\\\\":"Accounts: \.\\\\accounts\\\\ · Data: \.\\\\\.kitsune-data\\\\",children:e\.jsx\(k,\{tone:"secondary",size:"sm",onClick:\(\)=>D\(\)\.relaunch\(\),children:n\("updates\.relaunch"\)\}\)\}\)\}\)/g;

editRendererFile('assets/settings-modal-CejBoFnQ.js', (s, f) => {
  if (s.includes('/*kitsune-system-extras-v1*/')) {
    stats.already += 1;
    return s;
  }
  const matches = [...s.matchAll(SYSTEM_UPDATE_CARD_RE)];
  if (matches.length !== 1) {
    throw new Error(`[patch-ui] expected 1 system.update card anchor in ${f}, found ${matches.length}`);
  }
  const versionTitle = matches[0][1];
  const cardStart = matches[0].index;
  const cardEnd = cardStart + matches[0][0].length;
  const replacement = `e.jsx(d.Suspense,{fallback:null,children:e.jsx(kitsuneSystemExtrasLazy,{title:${JSON.stringify(versionTitle)},locale:r.locale,onRelaunch:()=>D().relaunch()})})`;
  s = s.slice(0, cardStart) + replacement + s.slice(cardEnd);

  const jaPrefix = 'function Ja({client:s,local:t,t:n,toast:a,pageProps:r}){';
  const jaIdx = s.indexOf(jaPrefix);
  if (jaIdx === -1 || s.indexOf(jaPrefix, jaIdx + jaPrefix.length) !== -1) {
    throw new Error(`[patch-ui] function Ja anchor mismatch in ${f}`);
  }
  const lazyDecl =
    '/*kitsune-system-extras-v1*/const kitsuneSystemExtrasLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.SystemExtras})));';
  s = s.slice(0, jaIdx) + lazyDecl + s.slice(jaIdx);
  stats.applied += 1;
  return s;
});

// ---------------------------------------------------------------------------
// 2e. Patch locked-section-Dwrh7pYh.js:
//     1) Lazy-mount ModelShareHubAction (hub header) + ModelShareCardAction (per-card)
//        in LiteAccountsHub and per-agent Rh account cards.
//     2) Persist live CLI install progress/logs in `yr(t)` across Settings modal close/reopen
//        so background installs keep streaming logs & status seamlessly.
// ---------------------------------------------------------------------------
const MODEL_SHARE_LAZY_DECL_V1 = [
  '/*kitsune-model-share-v1*/',
  'const kitsuneModelShareCardLazy=u.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.ModelShareCardAction})));',
  'const kitsuneModelShareHubLazy=u.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.ModelShareHubAction})));',
].join('');

const MODEL_SHARE_LAZY_DECL = [
  '/*kitsune-model-share-v2*/',
  'const kitsuneModelShareCardLazy=u.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.ModelShareCardAction})));',
  'const kitsuneModelShareHubLazy=u.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.ModelShareHubAction})));',
  'const kitsuneModelShareSectionLazy=u.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.ModelShareSection})));',
].join('');

const YR_BG_CLI_PERSIST = [
  '/*kitsune-cli-bg-yr-v1*/',
  'function yr(t){let s=vl.get(t);if(!s){',
  's={clis:null,autoUpdate:null,listState:null,layer:null,usage:{},catalogs:{},accounts:{},subAgents:{},mcp:{},cliUpdating:new Set,cliLog:{},cliError:{},cliFailReason:{},cliUninstalling:new Set,cliCancelling:{},_qjMounted:!1};',
  'if(t&&typeof t.onFrame=="function"){t.onFrame(A=>{if(!A||s._qjMounted)return;',
  'if(A.type==="clis"){s.clis=A.clis;if(typeof A.autoUpdate=="boolean")s.autoUpdate=A.autoUpdate;if(A.agentList)s.listState=A.agentList;return}',
  'if(A.type==="cliStatus"&&A.id){',
  'if(A.phase==="updating"){s.cliUpdating=new Set(s.cliUpdating);s.cliUpdating.add(A.id);s.cliLog={...s.cliLog,[A.id]:[]};const{[A.id]:_c,...rc}=s.cliCancelling;s.cliCancelling=rc;return}',
  'if(A.phase==="progress"){if(A.message){const lg=[...(s.cliLog[A.id]??[]),A.message];if(lg.length>200)lg.splice(0,lg.length-200);s.cliLog={...s.cliLog,[A.id]:lg}}return}',
  'if(s.cliUpdating.has(A.id)){s.cliUpdating=new Set(s.cliUpdating);s.cliUpdating.delete(A.id)}',
  'const{[A.id]:_cc,...rcc}=s.cliCancelling;s.cliCancelling=rcc;',
  '/*kitsune-cli-uninst-err-yr-v1*/if(s.cliUninstalling.has(A.id)){s.cliUninstalling=new Set(s.cliUninstalling);s.cliUninstalling.delete(A.id)}',
  'if(A.phase==="error"){if(A.reason==="cancelled"||nu(A.reason)){const{[A.id]:_e,...re}=s.cliError;s.cliError=re;s.cliFailReason=pn(s.cliFailReason,A.id,null)}else{s.cliError={...s.cliError,[A.id]:A.message||String(A.reason||"failed")};s.cliFailReason=pn(s.cliFailReason,A.id,A.reason??null)}}',
  'else{const{[A.id]:_e,...re}=s.cliError;s.cliError=re;s.cliFailReason=pn(s.cliFailReason,A.id,null)}',
  '}})}',
  'vl.set(t,s)}return s}',
].join('');

const ACCT_QUOTA_RESET_HELPERS = [
  '/*kitsune-acct-quota-reset-v1*/',
  'const kitsuneAcctUsageTs=new WeakMap;',
  'function kitsuneParseQuotaTs(val){',
  'if(val==null)return NaN;',
  'if(val instanceof Date){const t=val.getTime();return Number.isFinite(t)&&t>0?t:NaN;}',
  'if(typeof val==="number")return Number.isFinite(val)&&val>0?(val<1e12?val*1e3:val):NaN;',
  'if(typeof val==="string"){',
  'const s=val.trim();',
  'if(!s)return NaN;',
  'if(/^\\d+(?:\\.\\d+)?$/.test(s)){const n=Number(s);return Number.isFinite(n)&&n>0?(n<1e12?n*1e3:n):NaN;}',
  'const p=Date.parse(s);',
  'return Number.isFinite(p)&&p>0?p:NaN;',
  '}',
  'if(typeof val==="object"&&val.seconds!=null){',
  'const sec=Number(val.seconds);',
  'if(!Number.isFinite(sec)||sec<=0)return NaN;',
  'const nanos=Number(val.nanos);',
  'const ms=(sec<1e12?sec*1e3:sec)+(Number.isFinite(nanos)&&nanos>0?Math.floor(nanos/1e6):0);',
  'return Number.isFinite(ms)&&ms>0?ms:NaN;',
  '}',
  'return NaN;',
  '}',
  'function kitsuneResolveQuotaResetMs(wItem,usage,fallbackMap){',
  'if(!wItem||typeof wItem!=="object")return NaN;',
  'for(const k of["resetAt","resetsAt","reset_at","resets_at","resetTime","reset_time"]){',
  'const ms=kitsuneParseQuotaTs(wItem[k]);',
  'if(Number.isFinite(ms)&&ms>0)return ms;',
  '}',
  'let sec=NaN;',
  'for(const k of["resetAfterSeconds","resetInSeconds","reset_in_seconds"]){',
  'const v=wItem[k];',
  'const n=typeof v==="number"?v:(typeof v==="string"&&/^\\d+(?:\\.\\d+)?$/.test(v.trim())?Number(v.trim()):NaN);',
  'if(Number.isFinite(n)&&n>0){sec=n;break;}',
  '}',
  'if(Number.isFinite(sec)&&sec>0){',
  'const cap=usage&&typeof usage==="object"?kitsuneParseQuotaTs(usage.capturedAt):NaN;',
  'let anc=Number.isFinite(cap)&&cap>0?cap:NaN;',
  'if(!Number.isFinite(anc)){',
  'const map=fallbackMap||kitsuneAcctUsageTs;',
  'if(usage&&typeof usage==="object"&&map){',
  'anc=map.get(usage);',
  'if(!Number.isFinite(anc)){anc=Date.now();map.set(usage,anc);}',
  '}else{anc=Date.now();}',
  '}',
  'return anc+sec*1e3;',
  '}',
  'return NaN;',
  '}',
  'function kitsuneFmtQuotaReset(resetMs,nowMs,locale,opts){',
  'if(!Number.isFinite(resetMs)||resetMs<=0)return null;',
  'const now=Number.isFinite(nowMs)?nowMs:Date.now();',
  'const loc=String(locale||"");',
  'const zh=loc.startsWith("zh"),ja=loc.startsWith("ja");',
  'const p2=n=>String(n).padStart(2,"0");',
  'const fmtDur=secs=>{',
  'if(!Number.isFinite(secs)||secs<=0||secs<60)return"<1m";',
  'const mins=Math.max(1,Math.round(secs/60));',
  'if(mins<60)return`${mins}m`;',
  'const hrs=Math.floor(mins/60),rm=mins%60;',
  'if(hrs<24)return rm?`${hrs}h ${rm}m`:`${hrs}h`;',
  'const days=Math.floor(hrs/24),rh=hrs%24;',
  'return rh?`${days}d ${rh}h`:`${days}d`;',
  '};',
  'const dt=new Date(resetMs),nw=new Date(now);',
  'const YYYY=String(dt.getFullYear()),MM=p2(dt.getMonth()+1),DD=p2(dt.getDate()),HH=p2(dt.getHours()),mm=p2(dt.getMinutes());',
  'const sameDay=dt.getFullYear()===nw.getFullYear()&&dt.getMonth()===nw.getMonth()&&dt.getDate()===nw.getDate();',
  'const shortClock=sameDay?`${HH}:${mm}`:`${MM}/${DD} ${HH}:${mm}`;',
  'const fullClock=sameDay?`${zh||ja?"今日":"Today"} ${HH}:${mm}`:`${MM}/${DD} ${HH}:${mm}`;',
  'const fullDt=`${YYYY}-${MM}-${DD} ${HH}:${mm}`;',
  'if(resetMs>now){',
  'const cd=fmtDur((resetMs-now)/1e3);',
  'return{',
  'expired:!1,resetMs,shortClock,fullClock,fullDt,',
  'shortRel:cd,',
  'fullRel:zh?`${cd} 后重置`:ja?`${cd} 後リセット`:`Resets in ${cd}`,',
  'budgetText:zh?`${cd} 后 · ${shortClock}`:ja?`${cd} 後 · ${shortClock}`:`in ${cd} · ${shortClock}`,',
  'tooltip:zh?`刷新时间：${fullDt}（${cd} 后重置）`:ja?`リセット時刻: ${fullDt}（${cd} 後）`:`Resets at ${fullDt} (in ${cd})`',
  '};',
  '}',
  'const shortRel=zh?"已重置":ja?"リセット済":"Reset";',
  'const fullRel=zh?"已重置":ja?"リセット済み":"Reset";',
  'return{',
  'expired:!0,resetMs,shortClock,fullClock,fullDt,',
  'shortRel,fullRel,',
  'budgetText:`${shortRel} · ${shortClock}`,',
  'tooltip:zh?`已于 ${fullDt} 重置`:ja?`${fullDt} にリセット済み`:`Reset at ${fullDt}`',
  '};',
  '}',
  'function kitsuneGetQuotaResetInfo(wItem,usage,nowMs,locale,opts){',
  'const ms=kitsuneResolveQuotaResetMs(wItem,usage,opts?.fallbackMap);',
  'return Number.isFinite(ms)&&ms>0?kitsuneFmtQuotaReset(ms,nowMs,locale,opts):null;',
  '}',
].join('');

editRendererFile('assets/locked-section-Dwrh7pYh.js', (s, f) => {
  s = patchOnce(s, f, {
    label: 'declare lazy ModelShare components in locked-section',
    find: [
      `${MODEL_SHARE_LAZY_DECL_V1}\nfunction LiteAccountsHub({ client, t, locale, toast, readOnly, onOpenAgent }) {`,
      'function LiteAccountsHub({ client, t, locale, toast, readOnly, onOpenAgent }) {',
    ],
    replace: `${MODEL_SHARE_LAZY_DECL}\nfunction LiteAccountsHub({ client, t, locale, toast, readOnly, onOpenAgent }) {`,
    already: '/*kitsune-model-share-v2*/',
  });
  s = patchOnce(s, f, {
    label: 'declare lazy PluginPackModelsSection right after ModelShare lazy declarations in locked-section',
    find: [
      'const kitsuneModelShareSectionLazy=u.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.ModelShareSection})));',
    ],
    replace:
      'const kitsuneModelShareSectionLazy=u.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.ModelShareSection})));/*kitsune-plugin-panel-models-lazy-v2*/const kitsunePluginPackModelsLazy=u.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.PluginPackModelsSection})));',
    already: '/*kitsune-plugin-panel-models-lazy-v2*/',
  });
  s = patchOnce(s, f, {
    label: 'inject Account Management quota reset helpers before LiteAccountsHub',
    find: 'function LiteAccountsHub({ client, t, locale, toast, readOnly, onOpenAgent }) {',
    replace: `${ACCT_QUOTA_RESET_HELPERS}\nfunction LiteAccountsHub({ client, t, locale, toast, readOnly, onOpenAgent }) {`,
    already: '/*kitsune-acct-quota-reset-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'add 60s live tick timer in LiteAccountsHub',
    find: '  const [dragOn, setDragOn] = u.useState(!1);\n  const fileRef = u.useRef(null);',
    replace:
      '  const [dragOn, setDragOn] = u.useState(!1);\n  const fileRef = u.useRef(null);\n  /*kitsune-acct-hub-tick-v1*/\n  const [nowTick, setNowTick] = u.useState(() => Date.now());\n  u.useEffect(() => { const id = setInterval(() => setNowTick(Date.now()), 6e4); return () => clearInterval(id); }, []);',
    already: '/*kitsune-acct-hub-tick-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'render 5h/7d reset countdown and exact clock in LiteAccountsHub quota cells',
    find:
      'const resetTxt = fmtHubReset(wItem.resetsAt);\n' +
      '                    return e.jsxs("div", { className: "lite-quota-cell " + lvl + (isFull ? " is-full" : ""), children: [\n' +
      '                      e.jsxs("div", { className: "lite-quota-head", children: [\n' +
      '                        e.jsx("span", { className: "lite-quota-label", title: wLabel, children: wLabel }),\n' +
      '                        e.jsx("span", { className: "lite-quota-pct " + lvl, children: leftDisp })\n' +
      '                      ]}),\n' +
      '                      e.jsx("div", { className: "lite-quota-track", children: e.jsx("div", { className: "lite-quota-fill " + lvl, style: { width: Math.max(0, Math.min(100, left)) + "%" } }) }),\n' +
      '                      (isB || resetTxt) && e.jsxs("div", { className: "lite-quota-foot", children: [\n' +
      '                        isB && e.jsx("span", { className: "lite-quota-budget", title: wItem.detail, children: wItem.detail }),\n' +
      '                        resetTxt && e.jsx("span", { className: "lite-quota-reset", title: resetTxt, children: resetTxt })\n' +
      '                      ]})\n' +
      '                    ]}, idx);',
    replace:
      '/*kitsune-acct-hub-reset-v1*/const resetInfo = kitsuneGetQuotaResetInfo(wItem, W.usage, nowTick, locale);\n' +
      '                    return e.jsxs("div", { className: "lite-quota-cell " + lvl + (isFull ? " is-full" : ""), children: [\n' +
      '                      e.jsxs("div", { className: "lite-quota-head", children: [\n' +
      '                        e.jsx("span", { className: "lite-quota-label", title: wLabel, children: wLabel }),\n' +
      '                        e.jsx("span", { className: "lite-quota-pct " + lvl, children: leftDisp })\n' +
      '                      ]}),\n' +
      '                      e.jsx("div", { className: "lite-quota-track", children: e.jsx("div", { className: "lite-quota-fill " + lvl, style: { width: Math.max(0, Math.min(100, left)) + "%" } }) }),\n' +
      '                      isB\n' +
      '                        ? e.jsxs("div", { className: "lite-quota-foot", children: [\n' +
      '                            e.jsx("span", { className: "lite-quota-budget", title: wItem.detail, children: wItem.detail }),\n' +
      '                            resetInfo && e.jsx("span", { className: "lite-quota-reset", title: resetInfo.tooltip, children: resetInfo.budgetText })\n' +
      '                          ]})\n' +
      '                        : (resetInfo && e.jsxs("div", { className: "lite-quota-foot is-split", title: resetInfo.tooltip, children: [\n' +
      '                            e.jsx("span", { className: "lite-quota-cd", children: isFull ? resetInfo.fullRel : resetInfo.shortRel }),\n' +
      '                            e.jsx("span", { className: "lite-quota-clock", children: isFull ? resetInfo.fullClock : resetInfo.shortClock })\n' +
      '                          ]}))\n' +
      '                    ]}, idx);',
    already: '/*kitsune-acct-hub-reset-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'add 60s live tick timer in per-agent Rh',
    find: 'function Rh({client:t,t:s,locale:n,toast:a,agentId:r,foot:l,idle:i=!1}){const o=ud()!==null,',
    replace:
      'function Rh({client:t,t:s,locale:n,toast:a,agentId:r,foot:l,idle:i=!1}){/*kitsune-acct-rh-tick-v1*/const[nowTick,setNowTick]=u.useState(()=>Date.now());u.useEffect(()=>{const id=setInterval(()=>setNowTick(Date.now()),6e4);return()=>clearInterval(id)},[]);const o=ud()!==null,',
    already: '/*kitsune-acct-rh-tick-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'render 5h/7d reset countdown and exact clock in per-agent Rh renderQuotaSection',
    find:
      'const resetTxt = fmtReset(wItem.resetsAt);\n' +
      '            return e.jsxs("div", { className: "lite-quota-cell " + lvl + (isFullRow ? " is-full" : ""), children: [\n' +
      '              e.jsxs("div", { className: "lite-quota-head", children: [\n' +
      '                e.jsx("span", { className: "lite-quota-label", title: wLabel, children: wLabel }),\n' +
      '                e.jsx("span", { className: "lite-quota-pct " + lvl, children: leftDisp })\n' +
      '              ]}),\n' +
      '              e.jsx("div", { className: "lite-quota-track", children: e.jsx("div", { className: "lite-quota-fill " + lvl, style: { width: Math.max(0, Math.min(100, left)) + "%" } }) }),\n' +
      '              (isBudgetDetail || resetTxt) && e.jsxs("div", { className: "lite-quota-foot", children: [\n' +
      '                isBudgetDetail && e.jsx("span", { className: "lite-quota-budget", title: wItem.detail, children: wItem.detail }),\n' +
      '                resetTxt && e.jsx("span", { className: "lite-quota-reset", title: resetTxt, children: resetTxt })\n' +
      '              ]})\n' +
      '            ]}, idx);',
    replace:
      '/*kitsune-acct-rh-reset-v1*/const resetInfo = kitsuneGetQuotaResetInfo(wItem, usage, nowTick, n);\n' +
      '            return e.jsxs("div", { className: "lite-quota-cell " + lvl + (isFullRow ? " is-full" : ""), children: [\n' +
      '              e.jsxs("div", { className: "lite-quota-head", children: [\n' +
      '                e.jsx("span", { className: "lite-quota-label", title: wLabel, children: wLabel }),\n' +
      '                e.jsx("span", { className: "lite-quota-pct " + lvl, children: leftDisp })\n' +
      '              ]}),\n' +
      '              e.jsx("div", { className: "lite-quota-track", children: e.jsx("div", { className: "lite-quota-fill " + lvl, style: { width: Math.max(0, Math.min(100, left)) + "%" } }) }),\n' +
      '              isBudgetDetail\n' +
      '                ? e.jsxs("div", { className: "lite-quota-foot", children: [\n' +
      '                    e.jsx("span", { className: "lite-quota-budget", title: wItem.detail, children: wItem.detail }),\n' +
      '                    resetInfo && e.jsx("span", { className: "lite-quota-reset", title: resetInfo.tooltip, children: resetInfo.budgetText })\n' +
      '                  ]})\n' +
      '                : (resetInfo && e.jsxs("div", { className: "lite-quota-foot is-split", title: resetInfo.tooltip, children: [\n' +
      '                    e.jsx("span", { className: "lite-quota-cd", children: isFullRow ? resetInfo.fullRel : resetInfo.shortRel }),\n' +
      '                    e.jsx("span", { className: "lite-quota-clock", children: isFullRow ? resetInfo.fullClock : resetInfo.shortClock })\n' +
      '                  ]}))\n' +
      '            ]}, idx);',
    already: '/*kitsune-acct-rh-reset-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'mount ModelShareSection at top of Settings -> Models page (xk)',
    find: 'd&&e.jsx(Zl,{client:t,locale:n}),e.jsx(ft,{anchor:"models.providers",',
    replace:
      'd&&e.jsx(Zl,{client:t,locale:n}),!d&&e.jsx(u.Suspense,{fallback:null,children:e.jsx(kitsuneModelShareSectionLazy,{client:t,locale:n,toast:a})}),e.jsx(ft,{anchor:"models.providers",',
    already: 'e.jsx(kitsuneModelShareSectionLazy,{client:t,locale:n,toast:a})',
  });
  s = patchOnce(s, f, {
    label: 'mount PluginPackModelsSection right below ModelShareSection in Settings -> Models page (xk)',
    find: 'e.jsx(kitsuneModelShareSectionLazy,{client:t,locale:n,toast:a})}),e.jsx(ft,{anchor:"models.providers",',
    replace:
      'e.jsx(kitsuneModelShareSectionLazy,{client:t,locale:n,toast:a})}),/*kitsune-plugin-panel-models-mount-v1*/!d&&e.jsx(u.Suspense,{fallback:null,children:e.jsx(kitsunePluginPackModelsLazy,{client:t,locale:n,toast:a})}),e.jsx(ft,{anchor:"models.providers",',
    already: '/*kitsune-plugin-panel-models-mount-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'remove redundant legacy utility model section (models.utility / Ab) from Settings -> Models',
    find: '!d&&e.jsx(ft,{anchor:"models.utility",title:x.title,description:x.hint,children:e.jsx(Ab,{client:t,locale:n,profiles:T,providers:M})}),',
    replace: '/*kitsune-models-utility-removed-v1*/',
    already: '/*kitsune-models-utility-removed-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'mount ModelShareHubAction in LiteAccountsHub header',
    find: 'e.jsx(L, { tone: "secondary", size: "sm", onClick: () => { setConfirmClear(!1); setImportOpen(v => !v); }, children: c("导入 RT / 备份","Import RT / Backup","RT・バックアップ読込") }),',
    replace:
      'e.jsx(u.Suspense, { fallback: null, children: e.jsx(kitsuneModelShareHubLazy, { locale, client, toast, accountsCount: rows.length }) }),\n      e.jsx(L, { tone: "secondary", size: "sm", onClick: () => { setConfirmClear(!1); setImportOpen(v => !v); }, children: c("导入 RT / 备份","Import RT / Backup","RT・バックアップ読込") }),',
    already: 'e.jsx(kitsuneModelShareHubLazy, { locale, client, toast, accountsCount: rows.length })',
  });
  s = patchOnce(s, f, {
    label: 'mount ModelShareCardAction in LiteAccountsHub card actions before 导出',
    find: 'e.jsxs("div", { className: "lite-card-actions", children: [\n                  e.jsx("button", { type: "button", className: "lite-icon-act", title: c("导出该账号 RT 文件","Export RT file","RT 書出"),',
    replace:
      'e.jsxs("div", { className: "lite-card-actions", children: [\n                  e.jsx(u.Suspense, { fallback: null, children: e.jsx(kitsuneModelShareCardLazy, { accountId: W.id, sourceAgent: ag, accountKind: W.kind, locale, client, toast }) }),\n                  e.jsx("button", { type: "button", className: "lite-icon-act", title: c("导出该账号 RT 文件","Export RT file","RT 書出"),',
    already: 'e.jsx(kitsuneModelShareCardLazy, { accountId: W.id, sourceAgent: ag, accountKind: W.kind, locale, client, toast })',
  });
  s = patchOnce(s, f, {
    label: 'mount ModelShareCardAction in per-agent Rh card actions before 导出',
    find: 'e.jsx("button", { type: "button", className: "lite-icon-act", title: c("导出该账号的 RT / 凭据文件","Export RT / credential file","RT ファイルを書き出す"),',
    replace:
      'e.jsx(u.Suspense, { fallback: null, children: e.jsx(kitsuneModelShareCardLazy, { accountId: W.id, sourceAgent: r, accountKind: W.kind, locale: n, client: t, toast: f }) }),\n              e.jsx("button", { type: "button", className: "lite-icon-act", title: c("导出该账号的 RT / 凭据文件","Export RT / credential file","RT ファイルを書き出す"),',
    already: 'e.jsx(kitsuneModelShareCardLazy, { accountId: W.id, sourceAgent: r, accountKind: W.kind, locale: n, client: t, toast: f })',
  });
  s = patchOnce(s, f, {
    label: 'persist background CLI install logs and status in yr(t) while Settings modal is closed',
    find: 'function yr(t){let s=vl.get(t);return s||(s={clis:null,autoUpdate:null,listState:null,layer:null,usage:{},catalogs:{},accounts:{},subAgents:{},mcp:{}},vl.set(t,s)),s}',
    replace: YR_BG_CLI_PERSIST,
    already: '/*kitsune-cli-bg-yr-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'clear cliUninstalling on error in yr(t) background cliStatus handler',
    find: 'const{[A.id]:_cc,...rcc}=s.cliCancelling;s.cliCancelling=rcc;if(A.phase==="error"){if(A.reason==="cancelled"||nu(A.reason)){const{[A.id]:_e,...re}=s.cliError;s.cliError=re;s.cliFailReason=pn(s.cliFailReason,A.id,null)}else{s.cliError={...s.cliError,[A.id]:A.message||String(A.reason||"failed")};s.cliFailReason=pn(s.cliFailReason,A.id,A.reason??null)}}else{const{[A.id]:_e,...re}=s.cliError;s.cliError=re;s.cliFailReason=pn(s.cliFailReason,A.id,null);if(s.cliUninstalling.has(A.id)){s.cliUninstalling=new Set(s.cliUninstalling);s.cliUninstalling.delete(A.id)}}',
    replace:
      'const{[A.id]:_cc,...rcc}=s.cliCancelling;s.cliCancelling=rcc;/*kitsune-cli-uninst-err-yr-v1*/if(s.cliUninstalling.has(A.id)){s.cliUninstalling=new Set(s.cliUninstalling);s.cliUninstalling.delete(A.id)}if(A.phase==="error"){if(A.reason==="cancelled"||nu(A.reason)){const{[A.id]:_e,...re}=s.cliError;s.cliError=re;s.cliFailReason=pn(s.cliFailReason,A.id,null)}else{s.cliError={...s.cliError,[A.id]:A.message||String(A.reason||"failed")};s.cliFailReason=pn(s.cliFailReason,A.id,A.reason??null)}}else{const{[A.id]:_e,...re}=s.cliError;s.cliError=re;s.cliFailReason=pn(s.cliFailReason,A.id,null)}',
    already: '/*kitsune-cli-uninst-err-yr-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'hydrate Qj CLI install state from yr(t) across modal close and reopen',
    find: '[w,v]=u.useState(new Set),[C,$]=u.useState({}),[M,T]=u.useState({}),[P,B]=u.useState({}),[Z,_]=u.useState(new Set),[Y,R]=u.useState({}),[U,F]=u.useState(new Set),[O,V]=u.useState(()=>m.autoUpdate),[I,z]=u.useState(()=>m.listState);u.useEffect(()=>{Object.assign(m,{clis:c,layer:x,usage:p,catalogs:b,autoUpdate:O,listState:I})},[m,c,x,p,b,O,I]);',
    replace:
      '/*kitsune-cli-bg-qj-v1*/[w,v]=u.useState(()=>new Set(m.cliUpdating)),[C,$]=u.useState(()=>({...m.cliLog})),[M,T]=u.useState(()=>({...m.cliError})),[P,B]=u.useState(()=>({...m.cliFailReason})),[Z,_]=u.useState(()=>new Set(m.cliUninstalling)),[Y,R]=u.useState(()=>({...m.cliCancelling})),[U,F]=u.useState(new Set),[O,V]=u.useState(()=>m.autoUpdate),[I,z]=u.useState(()=>m.listState);u.useEffect(()=>{m._qjMounted=!0;return()=>{m._qjMounted=!1}},[m]);u.useEffect(()=>{Object.assign(m,{clis:c,layer:x,usage:p,catalogs:b,autoUpdate:O,listState:I,cliUpdating:w,cliLog:C,cliError:M,cliFailReason:P,cliUninstalling:Z,cliCancelling:Y})},[m,c,x,p,b,O,I,w,C,M,P,Z,Y]);',
    already: '/*kitsune-cli-bg-qj-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'clear cliUninstalling on error in Qj cliStatus handler',
    find: 'const xe=Z.has(A.id);if(A.phase==="error"&&A.needs==="node"&&!d)',
    replace:
      'const xe=Z.has(A.id);/*kitsune-cli-uninst-err-qj-v1*/xe&&_(ie=>{if(!ie.has(A.id))return ie;const ge=new Set(ie);return ge.delete(A.id),ge});if(A.phase==="error"&&A.needs==="node"&&!d)',
    already: '/*kitsune-cli-uninst-err-qj-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'drop duplicate cliUninstalling delete in Qj cliStatus success branch',
    find: 'else xe&&(a?.(o.uninstalled.replace("{agent}",c?.find(ie=>ie.id===A.id)?.label||Re(A.id).label)),_(ie=>{const ge=new Set(ie);return ge.delete(A.id),ge})),T(ie=>{const{[A.id]:ge,...Le}=ie;return Le})',
    replace:
      'else xe&&a?.(o.uninstalled.replace("{agent}",c?.find(ie=>ie.id===A.id)?.label||Re(A.id).label)),T(ie=>{const{[A.id]:ge,...Le}=ie;return Le})',
    already:
      'else xe&&a?.(o.uninstalled.replace("{agent}",c?.find(ie=>ie.id===A.id)?.label||Re(A.id).label)),T(ie=>{const{[A.id]:ge,...Le}=ie;return Le})',
  });
  // 2f. Built-in `kitsune` defaults + 3-mode permission management in Settings -> Agents
  s = patchOnce(s, f, {
    label: 'include 85% in autoCompact threshold presets (Oh) and add kitsune autoCompact hint',
    find: 'const Oh=[50,60,70,80,90];',
    replace: 'const Oh=[50,60,70,80,85,90];',
    already: 'const Oh=[50,60,70,80,85,90];',
  });
  s = patchOnce(s, f, {
    label: 'customize autoCompact row hint for kitsune (default 85%)',
    find: 'hint:t==="codex"?n.autoCompactHintCodex:n.autoCompactHintClaude,',
    replace:
      'hint:t==="kitsune"?(n.autoCompactHintClaude?.includes("自动")?"上下文占用达到阈值时自动压缩历史对话（默认 85%）。":n.autoCompactHintClaude?.includes("自動")?"コンテキスト使用率がしきい値に達すると履歴を自動圧縮します（既定 85%）。":"Auto-compacts earlier conversation turns when context usage reaches this threshold (default 85%)."):t==="codex"?n.autoCompactHintCodex:n.autoCompactHintClaude,',
    already: 'hint:t==="kitsune"?',
  });
  s = patchOnce(s, f, {
    label: 'include kitsune in Hh persistable defaults agent set',
    find: [
      'Hh=new Set(["claude","codex","pi","dsh","kimi","antigravity","qwen","zcode","grok","opencode","codebuddy","vibe","perch"]),',
      'Hh=new Set(["claude","codex","pi","dsh","kimi","antigravity","qwen","zcode","grok","opencode","codebuddy","vibe"]),',
    ],
    replace: s.includes('"vibe","perch"')
      ? 'Hh=new Set(["kitsune","claude","codex","pi","dsh","kimi","antigravity","qwen","zcode","grok","opencode","codebuddy","vibe","perch"]),'
      : 'Hh=new Set(["kitsune","claude","codex","pi","dsh","kimi","antigravity","qwen","zcode","grok","opencode","codebuddy","vibe"]),',
    already: 'Hh=new Set(["kitsune","claude",',
  });
  s = patchOnce(s, f, {
    label: 'expand qh Xe approval selector to 5 modes (plan / auto / acceptEdits / workspace / bypassPermissions)',
    find: [
      'Xe=u.useMemo(()=>[{value:"workspace",label:r.approvalWorkspace||"Workspace"},{value:"auto",label:r.approvalAuto},{value:"bypassPermissions",label:r.approvalBypass}],[r.approvalWorkspace,r.approvalAuto,r.approvalBypass]),',
      'Xe=u.useMemo(()=>[{value:"bypassPermissions",label:r.approvalBypass},{value:"auto",label:r.approvalAuto}],[r.approvalAuto,r.approvalBypass]),',
    ],
    replace:
      'Xe=u.useMemo(()=>[{value:"plan",label:r.approvalPlan||"Read-only"},{value:"auto",label:r.approvalAuto},{value:"acceptEdits",label:r.approvalAcceptEdits||"Auto Edit"},{value:"workspace",label:r.approvalWorkspace||"Workspace"},{value:"bypassPermissions",label:r.approvalBypass}],[r.approvalPlan,r.approvalAuto,r.approvalAcceptEdits,r.approvalWorkspace,r.approvalBypass]),',
    already:
      'Xe=u.useMemo(()=>[{value:"plan",label:r.approvalPlan||"Read-only"},{value:"auto",label:r.approvalAuto},{value:"acceptEdits",label:r.approvalAcceptEdits||"Auto Edit"},{value:"workspace",label:r.approvalWorkspace||"Workspace"},{value:"bypassPermissions",label:r.approvalBypass}]',
  });
  s = patchOnce(s, f, {
    label: 'update qh Ze approval row hint for all 5 modes',
    find: [
      'Z&&e.jsx(Ze,{anchor:rt(t,"access"),title:r.rowApproval,hint:Y==="workspace"?(r.approvalWorkspaceHint||r.approvalAutoHint):Y==="auto"?r.approvalAutoHint:r.approvalBypassHint,children:e.jsx("div",{className:us,children:e.jsx(Ie,{value:Y,options:Xe,onChange:le=>R(le)})})})',
      'Z&&e.jsx(Ze,{anchor:rt(t,"access"),title:r.rowApproval,hint:Y==="auto"?r.approvalAutoHint:r.approvalBypassHint,children:e.jsx("div",{className:us,children:e.jsx(Ie,{value:Y,options:Xe,onChange:le=>R(le)})})})',
    ],
    replace:
      'Z&&e.jsx(Ze,{anchor:rt(t,"access"),title:r.rowApproval,hint:Y==="plan"?(r.approvalPlanHint||r.approvalAutoHint):Y==="auto"?r.approvalAutoHint:Y==="acceptEdits"?(r.approvalAcceptEditsHint||r.approvalWorkspaceHint||r.approvalAutoHint):Y==="workspace"?(r.approvalWorkspaceHint||r.approvalAutoHint):r.approvalBypassHint,children:e.jsx("div",{className:us,children:e.jsx(Ie,{value:Y,options:Xe,onChange:le=>R(le)})})})',
    already: 'hint:Y==="plan"?(r.approvalPlanHint||r.approvalAutoHint):Y==="auto"?r.approvalAutoHint:Y==="acceptEdits"?',
  });
  s = patchOnce(s, f, {
    label: 'update gp agent card summary to show all 5 permission mode labels',
    find: [
      's.approvalMode&&a.push(s.approvalMode==="workspace"?(n.approvalWorkspace||"Workspace"):s.approvalMode==="auto"?n.approvalAuto:n.approvalBypass),',
      's.approvalMode&&a.push(s.approvalMode==="auto"?n.approvalAuto:n.approvalBypass),',
    ],
    replace:
      's.approvalMode&&a.push(s.approvalMode==="plan"?(n.approvalPlan||"Read-only"):s.approvalMode==="auto"?n.approvalAuto:s.approvalMode==="acceptEdits"?(n.approvalAcceptEdits||"Auto Edit"):s.approvalMode==="workspace"?(n.approvalWorkspace||"Workspace"):n.approvalBypass),',
    already:
      's.approvalMode==="plan"?(n.approvalPlan||"Read-only"):s.approvalMode==="auto"?n.approvalAuto:s.approvalMode==="acceptEdits"?',
  });
  s = patchOnce(s, f, {
    label: 'hydrate catalog when default agent changes in Qj',
    find: 'const oe=u.useCallback(A=>{A&&(j(A),t.post({type:"setDefaultAgent",agent:A}),a?.(Fr(n).defaultAgentSaved))},[t,n,a]),',
    replace:
      'const oe=u.useCallback(A=>{A&&(j(A),t.post({type:"setDefaultAgent",agent:A}),t.post({type:"getCatalog",agent:A}),a?.(Fr(n).defaultAgentSaved))},[t,n,a]),',
    already:
      't.post({type:"setDefaultAgent",agent:A}),t.post({type:"getCatalog",agent:A}),a?.(Fr(n).defaultAgentSaved)',
  });
  s = patchOnce(s, f, {
    label: 'add top-level 5-mode Default Agent Permission row (anchor="agents.approval") in Qj New Sessions card',
    find: [
      'e.jsx(Ze,{anchor:"agents.default",title:o.defaultAgentTitle,hint:o.defaultAgentHint,children:At.length>0?e.jsx(Ie,{className:"w-56",value:S??"",options:At,readOnly:d,leading:S?e.jsx(Bt,{brand:S,box:16,radius:"rounded"}):void 0,onChange:oe}):Oe?e.jsx(Q,{className:"h-3 w-3 text-fg-5"}):e.jsx("span",{className:"text-dense text-fg-5",children:"—"})}),/*kitsune-default-perm-row-v1*/S&&e.jsx(Ze,{anchor:"agents.approval",title:n==="zh-CN"?"默认智能体权限":n==="ja"?"既定エージェントの権限":"Default agent permissions",hint:b[S]?.approvalMode==="workspace"?(o.approvalWorkspaceHint||o.approvalAutoHint):b[S]?.approvalMode==="auto"?o.approvalAutoHint:o.approvalBypassHint,children:b[S]?.approvalMode!=null?e.jsx(Ie,{className:"w-56",value:b[S].approvalMode,options:[{value:"workspace",label:o.approvalWorkspace||"Workspace"},{value:"auto",label:o.approvalAuto},{value:"bypassPermissions",label:o.approvalBypass}],readOnly:d,onChange:A=>{A&&A!==b[S]?.approvalMode&&ne(t,{type:"setAgentDefaults",agent:S,approvalMode:A},"agentDefaults",{match:xe=>xe.agent===S}).then(()=>{t.post({type:"getCatalog",agent:S}),a?.(o.saved)}).catch(xe=>a?.(`${o.configError}: ${xe instanceof Error?xe.message:String(xe)}`,!1))}}):Oe?e.jsx(Q,{className:"h-3 w-3 text-fg-5"}):e.jsx("span",{className:"text-dense text-fg-5",children:"—"})}),O!==null&&!d&&e.jsx(Ze,{anchor:"agents.install",',
      'e.jsx(Ze,{anchor:"agents.default",title:o.defaultAgentTitle,hint:o.defaultAgentHint,children:At.length>0?e.jsx(Ie,{className:"w-56",value:S??"",options:At,readOnly:d,leading:S?e.jsx(Bt,{brand:S,box:16,radius:"rounded"}):void 0,onChange:oe}):Oe?e.jsx(Q,{className:"h-3 w-3 text-fg-5"}):e.jsx("span",{className:"text-dense text-fg-5",children:"—"})}),O!==null&&!d&&e.jsx(Ze,{anchor:"agents.install",',
    ],
    replace:
      'e.jsx(Ze,{anchor:"agents.default",title:o.defaultAgentTitle,hint:o.defaultAgentHint,children:At.length>0?e.jsx(Ie,{className:"w-56",value:S??"",options:At,readOnly:d,leading:S?e.jsx(Bt,{brand:S,box:16,radius:"rounded"}):void 0,onChange:oe}):Oe?e.jsx(Q,{className:"h-3 w-3 text-fg-5"}):e.jsx("span",{className:"text-dense text-fg-5",children:"—"})}),/*kitsune-default-perm-row-v2*/S&&e.jsx(Ze,{anchor:"agents.approval",title:n==="zh-CN"?"默认智能体权限":n==="ja"?"既定エージェントの権限":"Default agent permissions",hint:b[S]?.approvalMode==="plan"?(o.approvalPlanHint||o.approvalAutoHint):b[S]?.approvalMode==="auto"?o.approvalAutoHint:b[S]?.approvalMode==="acceptEdits"?(o.approvalAcceptEditsHint||o.approvalWorkspaceHint||o.approvalAutoHint):b[S]?.approvalMode==="workspace"?(o.approvalWorkspaceHint||o.approvalAutoHint):o.approvalBypassHint,children:b[S]?.approvalMode!=null?e.jsx(Ie,{className:"w-56",value:b[S].approvalMode,options:[{value:"plan",label:o.approvalPlan||"Read-only"},{value:"auto",label:o.approvalAuto},{value:"acceptEdits",label:o.approvalAcceptEdits||"Auto Edit"},{value:"workspace",label:o.approvalWorkspace||"Workspace"},{value:"bypassPermissions",label:o.approvalBypass}],readOnly:d,onChange:A=>{A&&A!==b[S]?.approvalMode&&ne(t,{type:"setAgentDefaults",agent:S,approvalMode:A},"agentDefaults",{match:xe=>xe.agent===S}).then(()=>{t.post({type:"getCatalog",agent:S}),a?.(o.saved)}).catch(xe=>a?.(`${o.configError}: ${xe instanceof Error?xe.message:String(xe)}`,!1))}}):Oe?e.jsx(Q,{className:"h-3 w-3 text-fg-5"}):e.jsx("span",{className:"text-dense text-fg-5",children:"—"})}),O!==null&&!d&&e.jsx(Ze,{anchor:"agents.install",',
    already: '/*kitsune-default-perm-row-v2*/',
  });
  return s;
});

// ---------------------------------------------------------------------------
// 3. Patch back-link-CjrrYOzb.js (Eh colors, Bce summary, v5 helpers, Sxe live/turns, oS, footer bar)
// ---------------------------------------------------------------------------
editRendererFile('assets/back-link-CjrrYOzb.js', (s, f) => {
  // 3a. Context ring color rules: <50% green, 50-75% yellow, 75-85% orange, >85% red
  s = patchOnce(s, f, {
    label: 'context ring color thresholds (Eh)',
    find: [
      'function Eh(e){return e>=85?"var(--th-err)":e>=50?"var(--th-warn)":"var(--th-fg-4)"}',
      'function Eh(e){return e>85?"var(--th-err)":e>75?"#f97316":e>=50?"var(--th-warn)":"var(--th-ok)"}',
    ],
    replace:
      'function Eh(e){const n=Number.isFinite(e)?Math.max(0,e):0;return n>85?"var(--th-err)":n>75?"#f97316":n>=50?"var(--th-warn)":"var(--th-ok)"}',
    already:
      'function Eh(e){const n=Number.isFinite(e)?Math.max(0,e):0;return n>85?"var(--th-err)":n>75?"#f97316":n>=50?"var(--th-warn)":"var(--th-ok)"}',
  });

  // 3a2. Upgrade Bce traffic summary to return full session telemetry (peak, durationMs, ttfbMs, cumulative tokens/cost)
  s = patchOnce(s, f, {
    label: 'upgrade Bce traffic summarizer to full session telemetry',
    find: 'function Bce(e,n){const s=e.filter(o=>o.usage==="metered"&&o.durationMs>0&&o.output>0);if(!s.length)return e.some(o=>o.usage==="pending")?{state:"pending"}:e.some(o=>o.usage!=="failed")?{state:"untimed"}:{state:"none"};const a=Aj(s[0].output,s[0].durationMs),r=Aj(s.reduce((o,i)=>o+i.output,0),s.reduce((o,i)=>o+i.durationMs,0));return a==null||r==null?{state:"untimed"}:{state:"known",latest:a,average:r,calls:s.length,of:Math.max(n,e.length)}}',
    replace: 'function Bce(e,n){return kitsuneSummarizeTraffic(e,n)}',
    already: 'function Bce(e,n){return kitsuneSummarizeTraffic(e,n)}',
  });

  // 3a3. Session totals come from the whole ledger; the old loader summed only the newest 200 calls
  s = patchOnce(s, f, {
    label: 'load session usage from full ledger totals',
    find: 'function Wce(e,n){return async()=>{const s=n.slice(n.indexOf(":")+1),a=Date.now(),r=a-zce,o=`ctx-speed-${s}-${a}`,i=await ft(e,{type:"listTrafficCalls",fromMs:r,toMs:a,filter:{sessions:[s]},cursor:0,limit:Fce,reqId:o},"trafficCalls",{match:l=>l.reqId===o||l.reqId==null&&l.fromMs===r&&l.toMs===a});return Bce(i.rows,i.total)}}',
    replace: 'function Wce(e,n){return()=>kitsuneLoadUsage(e,n)}',
    already: 'function Wce(e,n){return()=>kitsuneLoadUsage(e,n)}',
  });

  // 3b. Inject kitsuneLeftQuota & kitsuneRightHud helpers right before oS (upgrades v1..v8 cleanly)
  {
    const anchor = 'const Vce=232,Yce=248;function oS(';
    const anchorIdx = s.indexOf(anchor);
    if (anchorIdx === -1) {
      throw new Error(`[patch-ui] anchor not found in ${f}: oS helper injection point`);
    }
    let prevIdx = -1;
    for (const marker of ['/*kitsune-ui-v8*/', '/*kitsune-ui-v7*/', '/*kitsune-ui-v6*/', '/*kitsune-ui-v5*/', '/*kitsune-ui-v4*/', '/*kitsune-ui-v3*/', '/*kitsune-ui-v2*/', '/*kitsune-ui-v1*/']) {
      const idx = s.indexOf(marker);
      if (idx !== -1 && idx < anchorIdx) {
        prevIdx = idx;
        break;
      }
    }
    if (prevIdx !== -1 && s.slice(prevIdx, anchorIdx) === INJECTED_HELPERS) {
      stats.already += 1;
    } else if (prevIdx !== -1) {
      s = s.slice(0, prevIdx) + INJECTED_HELPERS + s.slice(anchorIdx);
      stats.applied += 1;
    } else {
      s = s.slice(0, anchorIdx) + INJECTED_HELPERS + s.slice(anchorIdx);
      stats.applied += 1;
    }
  }

  // 3b2. Sanitize non-finite gauge.percent in oS so NaN/Infinity never breaks ring color or SVG
  s = patchOnce(s, f, {
    label: 'sanitize oS gauge.percent',
    find: 'function oS({gauge:e,t:n,form:s="ring",className:a}){const r=e?.percent??0,o=!!e?.compacted,',
    replace:
      'function oS({gauge:e,t:n,form:s="ring",className:a}){const r=Number.isFinite(e?.percent)?Math.max(0,e.percent):0,o=!!e?.compacted,',
    already:
      'function oS({gauge:e,t:n,form:s="ring",className:a}){const r=Number.isFinite(e?.percent)?Math.max(0,e.percent):0,o=!!e?.compacted,',
  });

  // 3c. Remove cache & speed from oS phone popover and apply inline Eh(r) color to popover %
  s = patchOnce(s, f, {
    label: 'update oS phone popover (color + remove cache/speed)',
    find:
      't.jsx("span",{className:M("shrink-0 text-[17px] font-semibold tabular-nums text-fg",!o&&od(r)),children:o?"—":`${r.toFixed(1)}%`})]}),t.jsx(px,{percent:r,empty:o}),(o||i)&&t.jsx("div",{className:M("mt-2 text-[13px]",i?"text-[var(--th-warn)]":"text-fg-5"),children:o?n("hub.contextGaugeAfterCompact"):l}),!o&&e.cache&&t.jsx(tS,{cache:e.cache,t:n,phone:!0}),e.speed&&t.jsx(nS,{load:e.speed.load,agent:e.speed.agent,t:n,phone:!0}),e.onCompact&&!o&&t.jsx(iS,{onShown:e.onCompactShown})',
    replace:
      't.jsx("span",{className:M("shrink-0 text-[17px] font-semibold tabular-nums text-fg",!o&&od(r)),style:o?void 0:{color:Eh(r)},children:o?"—":`${r.toFixed(1)}%`})]}),t.jsx(px,{percent:r,empty:o}),(o||i)&&t.jsx("div",{className:M("mt-2 text-[13px]",i?"text-[var(--th-warn)]":"text-fg-5"),children:o?n("hub.contextGaugeAfterCompact"):l}),e.onCompact&&!o&&t.jsx(iS,{onShown:e.onCompactShown})',
    already:
      't.jsx("span",{className:M("shrink-0 text-[17px] font-semibold tabular-nums text-fg",!o&&od(r)),style:o?void 0:{color:Eh(r)},children:o?"—":`${r.toFixed(1)}%`})]}),t.jsx(px,{percent:r,empty:o}),(o||i)&&t.jsx("div",{className:M("mt-2 text-[13px]",i?"text-[var(--th-warn)]":"text-fg-5"),children:o?n("hub.contextGaugeAfterCompact"):l}),e.onCompact&&!o&&t.jsx(iS,{onShown:e.onCompactShown})',
  });

  // 3d. Remove cache & speed from oS desktop popover and apply inline Eh(r) color to popover %
  s = patchOnce(s, f, {
    label: 'update oS desktop popover (color + remove cache/speed)',
    find:
      't.jsx("span",{className:M("shrink-0 font-mono tabular-nums text-fg-2",v?"text-[14px]":"text-row",!o&&od(r)),children:o?"—":`${r.toFixed(1)}%`}),!o&&t.jsx("span",{className:M("shrink-0 text-fg-4",v?"text-[13px]":"text-meta"),children:n("usage.used")})]}),t.jsx(px,{percent:r,empty:o}),(o||i)&&t.jsx("div",{className:M("mt-1.5",v?"text-[13px]":"text-meta",i?"text-[var(--th-warn)]":"text-fg-5"),children:o?n("hub.contextGaugeAfterCompact"):l}),!o&&e.cache&&t.jsx(tS,{cache:e.cache,t:n,phone:v}),e.speed&&t.jsx(nS,{load:e.speed.load,agent:e.speed.agent,t:n,phone:v}),e.onBreakdown&&',
    replace:
      't.jsx("span",{className:M("shrink-0 font-mono tabular-nums text-fg-2",v?"text-[14px]":"text-row",!o&&od(r)),style:o?void 0:{color:Eh(r)},children:o?"—":`${r.toFixed(1)}%`}),!o&&t.jsx("span",{className:M("shrink-0 text-fg-4",v?"text-[13px]":"text-meta"),children:n("usage.used")})]}),t.jsx(px,{percent:r,empty:o}),(o||i)&&t.jsx("div",{className:M("mt-1.5",v?"text-[13px]":"text-meta",i?"text-[var(--th-warn)]":"text-fg-5"),children:o?n("hub.contextGaugeAfterCompact"):l}),e.onBreakdown&&',
    already:
      't.jsx("span",{className:M("shrink-0 font-mono tabular-nums text-fg-2",v?"text-[14px]":"text-row",!o&&od(r)),style:o?void 0:{color:Eh(r)},children:o?"—":`${r.toFixed(1)}%`}),!o&&t.jsx("span",{className:M("shrink-0 text-fg-4",v?"text-[13px]":"text-meta"),children:n("usage.used")})]}),t.jsx(px,{percent:r,empty:o}),(o||i)&&t.jsx("div",{className:M("mt-1.5",v?"text-[13px]":"text-meta",i?"text-[var(--th-warn)]":"text-fg-5"),children:o?n("hub.contextGaugeAfterCompact"):l}),e.onBreakdown&&',
  });

  // 3e. Change oS form="bar" trigger from linear bar to circular ring + colored %
  s = patchOnce(s, f, {
    label: 'change oS trigger from linear bar to circular ring + colored percentage',
    find:
      'children:g?t.jsxs(t.Fragment,{children:[t.jsx(px,{percent:r,empty:o,className:v?"w-7":"w-11",barMark:v&&!o}),t.jsx("span",{className:M("font-mono tabular-nums text-fg-5",v?"whitespace-nowrap text-[12px]":"min-w-[4ch] text-right text-meta",!o&&od(r)),children:o?"":`${Math.round(r)}%`})]}):t.jsx(Uce,{percent:r,empty:o,size:v?20:14,pie:v})',
    replace:
      'children:g?t.jsxs(t.Fragment,{children:[t.jsx(Uce,{percent:r,empty:o,size:v?18:15,pie:!1}),t.jsx("span",{"data-context-pct":"",className:M("font-mono tabular-nums font-medium",v?"whitespace-nowrap text-[12px]":"text-[11.5px] leading-none",o&&"text-fg-5"),style:o?void 0:{color:Eh(r)},children:o?"0%":`${r>0&&r<10?r.toFixed(1):Math.round(r)}%`})]}):t.jsx(Uce,{percent:r,empty:o,size:v?20:14,pie:v})',
    already: 't.jsx("span",{"data-context-pct":"",className:M("font-mono tabular-nums font-medium"',
  });

  // 3f. Restructure composer footer bar (`data-composer="session-git"` — Option A+ v5):
  //     Left: unified 24px workspace/git pills + dual-window quota pill (`Qo` popover)
  //     Right: unified 24px merged capsule `[ ⚡ 86 t/s │ 98% 缓存 │ ○ 16% ]` (`Qo` full-dashboard popover)
  s = patchOnce(s, f, {
    label: 'composer footer Option A+ 2-cluster HUD layout (v5)',
    find: [
      '!Bn&&t.jsxs("div",{className:"kitsune-composer-footer","data-composer":"session-git",children:[t.jsxs("div",{className:"kitsune-foot-left","data-composer-foot-left":"",children:[U?t.jsxs(t.Fragment,{children:[U.onWorkdir&&(U.workspaces.length>0||U.onAddWorkspace)&&t.jsx(sce,{git:U,t:n}),t.jsx(Xne,{git:U,t:n}),U.worktree&&t.jsx(ZN,{armed:U.worktree.armed,busy:U.worktree.busy,onToggle:U.worktree.onToggle,t:n,className:"-ml-1.5"})]}):L?t.jsxs(t.Fragment,{children:[t.jsx(Yne,{workspace:L,checkout:V,...Ze&&J?{onOpen:()=>Ze(J),openLabel:As(n("composer.openWorkspace"),"files.toggle")}:{}}),t.jsx(Zue,{sessionKey:Se??null,busy:o,currentWorkspace:L,currentCheckout:V,currentWorkdir:J??null,t:n})]}):null,t.jsx(kitsuneLeftQuota,{agent:p,model:x,t:n}),t.jsx(DW,{sessionKey:Se??null})]}),t.jsx(kitsuneComposerStats,{gauge:we,busy:o,sessionKey:Se??null,t:n}),t.jsx("div",{className:"kitsune-foot-right","data-composer-foot-right":"",children:t.jsx(oS,{gauge:we,t:n,form:"bar"})})]})',
      '!Bn&&t.jsxs("div",{className:"mt-1.5 flex min-h-[30px] min-w-0 items-center gap-2","data-composer":"session-git",children:[t.jsxs("div",{className:"flex shrink-0 items-center gap-2 min-w-0","data-composer-foot-left":"",children:[U?t.jsxs(t.Fragment,{children:[U.onWorkdir&&(U.workspaces.length>0||U.onAddWorkspace)&&t.jsx(sce,{git:U,t:n}),t.jsx(Xne,{git:U,t:n}),U.worktree&&t.jsx(ZN,{armed:U.worktree.armed,busy:U.worktree.busy,onToggle:U.worktree.onToggle,t:n,className:"-ml-1.5"})]}):L?t.jsxs(t.Fragment,{children:[t.jsx(Yne,{workspace:L,checkout:V,...Ze&&J?{onOpen:()=>Ze(J),openLabel:As(n("composer.openWorkspace"),"files.toggle")}:{}}),t.jsx(Zue,{sessionKey:Se??null,busy:o,currentWorkspace:L,currentCheckout:V,currentWorkdir:J??null,t:n})]}):null,t.jsx(kitsuneLeftQuota,{agent:p,model:x,t:n})]}),t.jsx(DW,{sessionKey:Se??null}),t.jsx(kitsuneComposerStats,{gauge:we,busy:o,sessionKey:Se??null,t:n}),t.jsx("div",{className:"flex shrink-0 items-center justify-end","data-composer-foot-right":"",children:t.jsx(oS,{gauge:we,t:n,form:"bar"})})]})',
      '!Bn&&t.jsxs("div",{className:"mt-1.5 flex min-h-[28px] min-w-0 items-center gap-1","data-composer":"session-git",children:[U?t.jsxs(t.Fragment,{children:[U.onWorkdir&&(U.workspaces.length>0||U.onAddWorkspace)&&t.jsx(sce,{git:U,t:n}),t.jsx(Xne,{git:U,t:n}),U.worktree&&t.jsx(ZN,{armed:U.worktree.armed,busy:U.worktree.busy,onToggle:U.worktree.onToggle,t:n,className:"-ml-1.5"})]}):L?t.jsxs(t.Fragment,{children:[t.jsx(Yne,{workspace:L,checkout:V,...Ze&&J?{onOpen:()=>Ze(J),openLabel:As(n("composer.openWorkspace"),"files.toggle")}:{}}),t.jsx(Zue,{sessionKey:Se??null,busy:o,currentWorkspace:L,currentCheckout:V,currentWorkdir:J??null,t:n})]}):null,t.jsx(DW,{sessionKey:Se??null}),t.jsx("div",{className:"ml-auto flex shrink-0",children:t.jsx(oS,{gauge:we,t:n,form:"bar"})})]})',
    ],
    replace:
      '!Bn&&t.jsxs("div",{className:"kitsune-composer-footer kitsune-composer-footer-v5","data-composer":"session-git",children:[t.jsxs("div",{className:"kitsune-foot-left","data-composer-foot-left":"",children:[U?t.jsxs(t.Fragment,{children:[U.onWorkdir&&(U.workspaces.length>0||U.onAddWorkspace)&&t.jsx(sce,{git:U,t:n}),t.jsx(Xne,{git:U,t:n}),U.worktree&&t.jsx(ZN,{armed:U.worktree.armed,busy:U.worktree.busy,onToggle:U.worktree.onToggle,t:n,className:"-ml-1.5"})]}):L?t.jsxs(t.Fragment,{children:[t.jsx(Yne,{workspace:L,checkout:V,...Ze&&J?{onOpen:()=>Ze(J),openLabel:As(n("composer.openWorkspace"),"files.toggle")}:{}}),t.jsx(Zue,{sessionKey:Se??null,busy:o,currentWorkspace:L,currentCheckout:V,currentWorkdir:J??null,t:n})]}):null,t.jsx(kitsuneLeftQuota,{agent:p,model:x,t:n}),t.jsx(DW,{sessionKey:Se??null})]}),t.jsx("div",{className:"kitsune-foot-right","data-composer-foot-right":"",children:t.jsx(kitsuneRightHud,{gauge:we,busy:o,sessionKey:Se??null,modelLabel:lo??x??null,effort:g??null,t:n})})]})',
    already: 'className:"kitsune-composer-footer kitsune-composer-footer-v5","data-composer":"session-git"',
  });

  s = patchOnce(s, f, {
    label: 'pass the configured auto-compact threshold to the usage panel',
    find: 'modelLabel:lo??x??null,effort:g??null,t:n})',
    replace: 'modelLabel:lo??x??null,effort:g??null,compactAt:Fn?.autoCompactPercent??(p==="kitsune"?85:null),t:n})',
    already: 'compactAt:Fn?.autoCompactPercent??(p==="kitsune"?85:null)',
  });

  // 3g. Expose turn count, live first-byte signals (incl. liveTaskId/liveTtfbMs), and live token/usage counts on Sxe contextGauge
  s = patchOnce(s, f, {
    label: 'expose turns, live TTFT, and live streaming TPS signals on Sxe contextGauge',
    find: [
      'const _kt=Array.isArray(r)?r.length+(o&&e&&(!e.taskId||!r.some(L=>L&&L.taskId===e.taskId))?1:0):0,_kl=typeof e?.startedAt=="number"&&e.startedAt>0?e.startedAt:null,_ko=!!(e&&(e.text||e.reasoning)),_ki=typeof e?.taskId=="string"&&e.taskId?e.taskId:null;return d.useMemo(()=>y?w?{percent:0,usedTokens:0,compacted:!0,turns:_kt,liveStartedAt:_kl,liveHasOutput:_ko,liveTaskId:_ki,onDiscoverCommands:l,onBreakdown:b,speed:v}:{percent:j??0,usedTokens:R??0,windowTokens:N,turns:_kt,liveStartedAt:_kl,liveHasOutput:_ko,liveTaskId:_ki,cache:E!=null&&T!=null&&$!=null?{read:E,write:I,fresh:T,hitPercent:$}:null,...A?{compacting:!0}:{},onCompact:S?()=>i("/compact",[]):void 0,onCompactShown:S&&a?()=>Nxe(a):void 0,onDiscoverCommands:l,onBreakdown:b,speed:v,...k?{switchCompact:k}:{}}:null,[k,v,y,w,j,R,N,S,A,E,I,T,$,i,l,b,a,_kt,_kl,_ko,_ki])',
      'const _kt=Array.isArray(r)?r.length+(o&&e&&(!e.taskId||!r.some(L=>L&&L.taskId===e.taskId))?1:0):0,_kl=typeof e?.startedAt=="number"&&e.startedAt>0?e.startedAt:null,_ko=!!(e&&(e.text||e.reasoning));return d.useMemo(()=>y?w?{percent:0,usedTokens:0,compacted:!0,turns:_kt,liveStartedAt:_kl,liveHasOutput:_ko,onDiscoverCommands:l,onBreakdown:b,speed:v}:{percent:j??0,usedTokens:R??0,windowTokens:N,turns:_kt,liveStartedAt:_kl,liveHasOutput:_ko,cache:E!=null&&T!=null&&$!=null?{read:E,write:I,fresh:T,hitPercent:$}:null,...A?{compacting:!0}:{},onCompact:S?()=>i("/compact",[]):void 0,onCompactShown:S&&a?()=>Nxe(a):void 0,onDiscoverCommands:l,onBreakdown:b,speed:v,...k?{switchCompact:k}:{}}:null,[k,v,y,w,j,R,N,S,A,E,I,T,$,i,l,b,a,_kt,_kl,_ko])',
      'return d.useMemo(()=>y?w?{percent:0,usedTokens:0,compacted:!0,onDiscoverCommands:l,onBreakdown:b,speed:v}:{percent:j??0,usedTokens:R??0,windowTokens:N,cache:E!=null&&T!=null&&$!=null?{read:E,write:I,fresh:T,hitPercent:$}:null,...A?{compacting:!0}:{},onCompact:S?()=>i("/compact",[]):void 0,onCompactShown:S&&a?()=>Nxe(a):void 0,onDiscoverCommands:l,onBreakdown:b,speed:v,...k?{switchCompact:k}:{}}:null,[k,v,y,w,j,R,N,S,A,E,I,T,$,i,l,b,a])',
    ],
    replace:
      'const _kt=Array.isArray(r)?r.length+(o&&e&&(!e.taskId||!r.some(L=>L&&L.taskId===e.taskId))?1:0):0,_kl=typeof e?.startedAt=="number"&&e.startedAt>0?e.startedAt:null,_ko=!!(e&&(e.text||e.reasoning)),_ki=typeof e?.taskId=="string"&&e.taskId?e.taskId:null,_ke=e?kitsuneEstimateTokens(e.text,e.reasoning):0,_ku=e?.usage??null,_ktf=typeof e?.ttfbMs=="number"&&Number.isFinite(e.ttfbMs)&&e.ttfbMs>=0?e.ttfbMs:null;return d.useMemo(()=>y?w?{percent:0,usedTokens:0,compacted:!0,turns:_kt,liveStartedAt:_kl,liveHasOutput:_ko,liveTaskId:_ki,liveEstTokens:_ke,liveUsage:_ku,liveTtfbMs:_ktf,onDiscoverCommands:l,onBreakdown:b,speed:v}:{percent:j??0,usedTokens:R??0,windowTokens:N,turns:_kt,liveStartedAt:_kl,liveHasOutput:_ko,liveTaskId:_ki,liveEstTokens:_ke,liveUsage:_ku,liveTtfbMs:_ktf,cache:E!=null&&T!=null&&$!=null?{read:E,write:I,fresh:T,hitPercent:$}:null,...A?{compacting:!0}:{},onCompact:S?()=>i("/compact",[]):void 0,onCompactShown:S&&a?()=>Nxe(a):void 0,onDiscoverCommands:l,onBreakdown:b,speed:v,...k?{switchCompact:k}:{}}:null,[k,v,y,w,j,R,N,S,A,E,I,T,$,i,l,b,a,_kt,_kl,_ko,_ki,_ke,_ku,_ktf])',
    already: 'turns:_kt,liveStartedAt:_kl,liveHasOutput:_ko,liveTaskId:_ki,liveEstTokens:_ke,liveUsage:_ku,liveTtfbMs:_ktf',
  });

  // 3h. Agent Dispatch Composer Integrations:
  //     - Lazy declarations right before `Dde` (`AgentDispatchPickerBadge` + `AgentDispatchToolbarControl`)
  //     - Compact status pill (`AgentDispatchPickerBadge`) on left agent rows in `Eb`
  //     - Clean migration removing cramped v1 `AgentDispatchPickerBar` from desktop `Dde` and mobile `Ide`
  //     - Direct 1-click segmented toggle (`AgentDispatchToolbarControl`) right next to Thinking Effort `Une`
  s = patchOnce(s, f, {
    label: 'declare lazy AgentDispatch components before Dde (v3: Badge + ToolbarControl + LiveBanner)',
    find: [
      '/*kitsune-dispatch-picker-v2*/const kitsuneDispatchBadgeLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchPickerBadge}))),kitsuneDispatchToolbarLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchToolbarControl})));function Dde({rows:e,sourceRow:n,cascadePos:s,leaving:a=!1,t:r}){',
      '/*kitsune-dispatch-picker-v1*/const kitsuneDispatchBadgeLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchPickerBadge}))),kitsuneDispatchBarLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchPickerBar})));function Dde({rows:e,sourceRow:n,cascadePos:s,leaving:a=!1,t:r}){',
      'function Dde({rows:e,sourceRow:n,cascadePos:s,leaving:a=!1,t:r}){',
    ],
    replace:
      '/*kitsune-dispatch-picker-v3*/const kitsuneDispatchBadgeLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchPickerBadge}))),kitsuneDispatchToolbarLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchToolbarControl}))),kitsuneDispatchLiveLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchLiveBanner})));function Dde({rows:e,sourceRow:n,cascadePos:s,leaving:a=!1,t:r}){',
    already: '/*kitsune-dispatch-picker-v3*/',
  });
  s = patchOnce(s, f, {
    label: 'mount AgentDispatchPickerBadge in Eb left agent row',
    find: [
      'return t.jsxs(yr,{selected:$.id===a,mark:!1,row:`agent:${$.id}`,onClick:()=>{$.id!==a&&r($.id)},children:[t.jsx(qt,{brand:$.id,size:k,surface:"composer-menu"}),t.jsx("span",{"data-sheet-choice":m?"":void 0,className:M("min-w-0 truncate",$.id===a?void 0:"text-fg"),children:Nt($.id).label}),t.jsxs("span",{className:"ml-auto flex shrink-0 items-center gap-1.5",children:[t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsuneDispatchBadgeLazy,{agentId:$.id,selected:$.id===a,locale:oe.getState().locale})}),L&&t.jsx("span",{className:M("shrink-0 whitespace-nowrap text-[10.5px]",$.id===a?"text-[var(--brand-cta-ink)] opacity-80":"text-fg-5"),children:L})]})]},$.id)',
      'return t.jsxs(yr,{selected:$.id===a,mark:!1,row:`agent:${$.id}`,onClick:()=>{$.id!==a&&r($.id)},children:[t.jsx(qt,{brand:$.id,size:k,surface:"composer-menu"}),t.jsx("span",{"data-sheet-choice":m?"":void 0,className:M("min-w-0 truncate",$.id===a?void 0:"text-fg"),children:Nt($.id).label}),L&&t.jsx("span",{className:M("ml-auto shrink-0 whitespace-nowrap text-[10.5px]",$.id===a?"text-[var(--brand-cta-ink)] opacity-80":"text-fg-5"),children:L})]},$.id)',
    ],
    replace:
      'return t.jsxs(yr,{selected:$.id===a,mark:!1,row:`agent:${$.id}`,onClick:()=>{$.id!==a&&r($.id)},children:[t.jsx(qt,{brand:$.id,size:k,surface:"composer-menu"}),t.jsx("span",{"data-sheet-choice":m?"":void 0,className:M("min-w-0 truncate",$.id===a?void 0:"text-fg"),children:Nt($.id).label}),t.jsxs("span",{className:"ml-auto flex shrink-0 items-center gap-1",children:[t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsuneDispatchBadgeLazy,{agentId:$.id,selected:$.id===a,locale:oe.getState().locale})}),L&&t.jsx("span",{className:M("shrink-0 whitespace-nowrap text-[10.5px]",$.id===a?"text-[var(--brand-cta-ink)] opacity-80":"text-fg-5"),children:L})]})]},$.id)',
    already:
      'className:"ml-auto flex shrink-0 items-center gap-1",children:[t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsuneDispatchBadgeLazy,{agentId:$.id,selected:$.id===a,locale:oe.getState().locale})})',
  });
  s = patchOnce(s, f, {
    label: 'strip legacy AgentDispatchPickerBar from Dde right pane (migrated to Composer toolbar)',
    find:
      't.jsx("div",{ref:p,className:M("min-h-0 flex-1 overflow-y-auto pb-1",f&&"hidden"),children:t.jsx(Eb,{...e,cascadeStep:"model",query:i,activeModel:c,sheet:!1})}),!f&&t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsuneDispatchBarLazy,{agentId:e.agent,locale:oe.getState().locale,onConfigure:()=>{e.setCascadeStep("closed"),St("dispatch.open",e.agent)}})})]})]})}',
    replace:
      't.jsx("div",{ref:p,className:M("min-h-0 flex-1 overflow-y-auto pb-1",f&&"hidden"),children:t.jsx(Eb,{...e,cascadeStep:"model",query:i,activeModel:c,sheet:!1})})]})]})}',
    already:
      't.jsx("div",{ref:p,className:M("min-h-0 flex-1 overflow-y-auto pb-1",f&&"hidden"),children:t.jsx(Eb,{...e,cascadeStep:"model",query:i,activeModel:c,sheet:!1})})]})]})}',
  });
  s = patchOnce(s, f, {
    label: 'strip legacy AgentDispatchPickerBar from Ide mobile sheet (migrated to Composer toolbar)',
    find:
      't.jsx("div",{"data-sheet-step":"forward",children:t.jsx(Eb,{...Q,cascadeStep:"model",sheet:!0})},r),t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsuneDispatchBarLazy,{agentId:r,locale:oe.getState().locale,onConfigure:()=>{s("closed"),St("dispatch.open",r)}})})]})}',
    replace:
      't.jsx("div",{"data-sheet-step":"forward",children:t.jsx(Eb,{...Q,cascadeStep:"model",sheet:!0})},r)]})}',
    already:
      't.jsx("div",{"data-sheet-step":"forward",children:t.jsx(Eb,{...Q,cascadeStep:"model",sheet:!0})},r)]})}',
  });
  s = patchOnce(s, f, {
    label: 'mount AgentDispatchToolbarControl right after Thinking Effort (Une) in Composer toolbar',
    find: 't.jsx(Une,{current:g,options:v,onSelect:k,label:n("hub.selectEffort"),t:n,speed:Ji}),',
    replace:
      't.jsx(Une,{current:g,options:v,onSelect:k,label:n("hub.selectEffort"),t:n,speed:Ji}),p&&t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsuneDispatchToolbarLazy,{agentId:p,locale:li,BrandIcon:qt,onOpenDispatch:()=>{St("dispatch.open",p)}})}),/*kitsune-dispatch-toolbar-v1*/',
    already: '/*kitsune-dispatch-toolbar-v1*/',
  });

  // 3h1a. Strip legacy v1 AgentDispatchLiveBanner mount below the composer card (before footer).
  if (s.includes('/*kitsune-plugin-modal-host-v1*/') && !s.includes('/*kitsune-dispatch-live-v1*/')) {
    stats.already += 1;
  } else {
    s = patchOnce(s, f, {
      label: 'strip legacy v1 AgentDispatchLiveBanner mount below composer card',
      find:
        'toast:vn,t:n})]})]}),/*kitsune-dispatch-live-v1*/Se&&t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsuneDispatchLiveLazy,{sessionKey:Se,agentId:p??null,locale:li,BrandIcon:qt,onOpenSession:k=>{St("dispatch.openSession",k)}})}),!Bn&&t.jsxs("div",{className:"kitsune-composer-footer kitsune-composer-footer-v5","data-composer":"session-git",',
      replace:
        'toast:vn,t:n})]})]}),!Bn&&t.jsxs("div",{className:"kitsune-composer-footer kitsune-composer-footer-v5","data-composer":"session-git",',
      already:
        'toast:vn,t:n})]})]}),!Bn&&t.jsxs("div",{className:"kitsune-composer-footer kitsune-composer-footer-v5","data-composer":"session-git",',
    });
  }

  // 3h1b. Mount AgentDispatchLiveBanner directly ABOVE the main chat composer card (`data-composer="root"`)
  //       so the collaboration drawer expands upward while the composer + footer stay pinned at bottom.
  s = patchOnce(s, f, {
    label: 'mount AgentDispatchLiveBanner directly above composer card (v2)',
    find: [
      '/*kitsune-dispatch-live-v3*/Se&&t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsuneDispatchLiveLazy,{sessionKey:Se,agentId:p??null,locale:li,BrandIcon:qt,SwarmCard:nq,tFn:n,onOpenSession:k=>{St("dispatch.openSession",k)}})}),t.jsxs("div",{ref:ta,"data-composer":"root",',
      't.jsxs("div",{ref:ta,"data-composer":"root",',
    ],
    replace:
      '/*kitsune-dispatch-live-v2*/Se&&t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsuneDispatchLiveLazy,{sessionKey:Se,agentId:p??null,locale:li,BrandIcon:qt,onOpenSession:k=>{St("dispatch.openSession",k)}})}),t.jsxs("div",{ref:ta,"data-composer":"root",',
    already: '/*kitsune-dispatch-live-v2*/',
  });
  s = patchOnce(s, f, {
    label: 'avoid clipping live KSwarm posts by turn start timestamp in Ob streaming nq card',
    find: [
      '/*kitsune-kswarm-stream-dedup-v1*/J.filter(W=>globalThis.__kitsuneKswarmDock?.swarmId!==W.id).map(W=>t.jsx(nq,{swarmId:W.id,title:W.title,members:W.members,live:!0,t:s,startedAt:a?.startedAt??G,trailing:t.jsxs(t.Fragment,{children:[t.jsx(Kw,{rounds:[T],t:s}),N]}),onHold:S,from:W.members.some(et=>et?.kind==="kswarm"||(typeof et?.id=="string"&&et.id.startsWith("kswarm:")))?null:G},`swarm:${W.id}`)),',
      'J.map(W=>t.jsx(nq,{swarmId:W.id,title:W.title,members:W.members,live:!0,t:s,startedAt:a?.startedAt??G,trailing:t.jsxs(t.Fragment,{children:[t.jsx(Kw,{rounds:[T],t:s}),N]}),onHold:S,from:G},`swarm:${W.id}`)),',
    ],
    replace:
      '/*kitsune-kswarm-stream-window-v1*/J.map(W=>t.jsx(nq,{swarmId:W.id,title:W.title,members:W.members,live:!0,t:s,startedAt:a?.startedAt??G,trailing:t.jsxs(t.Fragment,{children:[t.jsx(Kw,{rounds:[T],t:s}),N]}),onHold:S,from:W.members.some(et=>et?.kind==="kswarm"||(typeof et?.id=="string"&&et.id.startsWith("kswarm:")))?null:G},`swarm:${W.id}`)),',
    already: '/*kitsune-kswarm-stream-window-v1*/',
  });

  // 3h2. Native Left-Aligned Collapsible <dispatch-result> & <dispatch-check> Card in u2 (covers both live & settled turns).
  //      Calls Mk() and oe(...) inside a dedicated hook-safe wrapper component `kitsuneDispatchResultWrap`
  //      so u2 NEVER violates Rules of Hooks when switching between txe, lxe, and our card.
  s = patchOnce(s, f, {
    label: 'render <dispatch-result> and <dispatch-check> wakeups via lazy AgentDispatchResultCard in u2 (v2)',
    find: [
      '/*kitsune-dispatch-result-v1*/const kitsuneDispatchResultLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchResultCard})));function kitsuneDispatchResultWrap(e){const n=Mk(),s=oe(a=>a.locale),a=d.useCallback(r=>Dw(r,e.t||(o=>o)),[e.t]),r=t.jsx(lxe,{...e});return t.jsx(d.Suspense,{fallback:r,children:t.jsx(kitsuneDispatchResultLazy,{text:e.text,locale:s,BrandIcon:qt,Markdown:Ed,formatDuration:Pf,copyText:a,liveTitles:n,onOpenSession:e.onOpenSession,fallback:r})})}function u2(e){const n=pw(e.text);return n?t.jsx(txe,{action:n,t:e.t}):typeof e.text=="string"&&/<dispatch-result\\b/.test(e.text)?t.jsx(kitsuneDispatchResultWrap,{...e}):t.jsx(lxe,{...e})}',
      'function u2(e){const n=pw(e.text);return n?t.jsx(txe,{action:n,t:e.t}):t.jsx(lxe,{...e})}',
    ],
    replace:
      '/*kitsune-dispatch-result-v2*/const kitsuneDispatchResultLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchResultCard})));function kitsuneDispatchResultWrap(e){const n=Mk(),s=oe(a=>a.locale),a=d.useCallback(r=>Dw(r,e.t||(o=>o)),[e.t]),r=t.jsx(lxe,{...e});return t.jsx(d.Suspense,{fallback:r,children:t.jsx(kitsuneDispatchResultLazy,{text:e.text,locale:s,BrandIcon:qt,Markdown:Ed,formatDuration:Pf,copyText:a,liveTitles:n,onOpenSession:e.onOpenSession,fallback:r})})}function u2(e){const n=pw(e.text);return n?t.jsx(txe,{action:n,t:e.t}):typeof e.text=="string"&&/<dispatch-(?:result|check)\\b/.test(e.text)?t.jsx(kitsuneDispatchResultWrap,{...e}):t.jsx(lxe,{...e})}',
    already: '/*kitsune-dispatch-result-v2*/',
  });

  // 3i. Fork-Style Sidebar Session Tree for Dispatched Child Sessions (`WP`, `sje`, `Ki`):
  //     1) `WP`: expose `running` live indicator & auto-open once when a child starts running (respecting manual collapse)
  //     2) `sje`: CSS curved L-elbow fork connectors (`kx-tree-kids`, `kx-tree-kid`, `data-last`, `--kx-tree-y`)
  //     3) `Ki`: suppress misleading `已释放` & strip legacy leading `⚡ ` on spawned sub-sessions (`_isSub`),
  //        preserving invariant React hook call order on `wo(...)`
  //     4) `Ki`: native CLI `BrandIcon` (`qt`, size 13) + live corner status dot (`kx-sub-brand` / `kx-sub-dot`),
  //        always-visible parent disclosure chevron (`kx-tree-toggle`, zero overlap with status dot),
  //        and compact clickable fork-count + chevron pill (`kx-tree-pill`) visible in BOTH collapsed & expanded states.
  s = patchOnce(s, f, {
    label: 'upgrade WP tree node with live running signal and 1-time auto-expand',
    find: 'function WP({list:e,section:n,row:s,kids:a,renderHead:r,renderKid:o,fork:i,forceOpen:l=!1,depth:c,t:u}){const h=_7(e,s.sessionKey)||l,f=z7(e,n),m=d.useMemo(()=>$m(a),[a]),x=d.useMemo(()=>F7(s,a),[s,a]),b=d.useMemo(()=>K7(s,a,x),[s,a,x]),v=d.useMemo(()=>$m(a.filter(N=>x.has(N.sessionKey))),[a,x]),g=d.useMemo(()=>$m(a.filter(N=>!x.has(N.sessionKey))),[a,x]),k=x.size+1,y=d.useMemo(()=>i?a.filter(N=>i.branched.has(N.sessionKey)).length:0,[i,a]),w=d.useMemo(()=>VM(i?B7(i,s.sessionKey):a),[i,s.sessionKey,a]),j={open:h,kids:a.length,alert:m,segs:k,agents:b,subs:a.length-x.size-y,forks:y,segAlert:v,subAlert:g,along:w,onToggle:()=>f(s.sessionKey,a.length,m,k,"arrow",c)},R=i?i.under.get(s.sessionKey)??[]:a;return t.jsxs(t.Fragment,{children:[r(s,j,c>0),h&&t.jsx(sje,{kids:R,segments:x,step:c<tje?"ml-[21px]":nje,renderKid:(N,S)=>{const A=i?.below.get(N.sessionKey);return!i||!A||S?o(N,S):t.jsx(WP,{list:e,section:n,row:N,kids:A,renderHead:r,renderKid:o,fork:i,forceOpen:l,depth:c+1,t:u})},t:u})]})}',
    replace:
      '/*kitsune-tree-wp-v1*/const kitsuneTreeAutoOpen=new Set;function WP({list:e,section:n,row:s,kids:a,renderHead:r,renderKid:o,fork:i,forceOpen:l=!1,depth:c,t:u}){const h=_7(e,s.sessionKey)||l,f=z7(e,n),m=d.useMemo(()=>$m(a),[a]),x=d.useMemo(()=>F7(s,a),[s,a]),b=d.useMemo(()=>K7(s,a,x),[s,a,x]),v=d.useMemo(()=>$m(a.filter(N=>x.has(N.sessionKey))),[a,x]),g=d.useMemo(()=>$m(a.filter(N=>!x.has(N.sessionKey))),[a,x]),k=x.size+1,y=d.useMemo(()=>i?a.filter(N=>i.branched.has(N.sessionKey)).length:0,[i,a]),w=d.useMemo(()=>VM(i?B7(i,s.sessionKey):a),[i,s.sessionKey,a]),_kxRun=d.useMemo(()=>a.some(N=>{const _st=Xo(N);return _st==="running"||_st==="starting"}),[a]);d.useEffect(()=>{if(!_kxRun||h)return;const _ak=`${e}\\0${s.sessionKey}`;if(kitsuneTreeAutoOpen.has(_ak))return;kitsuneTreeAutoOpen.add(_ak),f(s.sessionKey,a.length,m,k,"auto",c)},[_kxRun,h,e,s.sessionKey,f,a.length,m,k,c]);const j={open:h,kids:a.length,alert:m,running:_kxRun,segs:k,agents:b,subs:a.length-x.size-y,forks:y,segAlert:v,subAlert:g,along:w,onToggle:()=>{kitsuneTreeAutoOpen.add(`${e}\\0${s.sessionKey}`),f(s.sessionKey,a.length,m,k,"arrow",c)}},R=i?i.under.get(s.sessionKey)??[]:a;return t.jsxs(t.Fragment,{children:[r(s,j,c>0),h&&t.jsx(sje,{kids:R,segments:x,step:c<tje?"ml-[21px]":nje,renderKid:(N,S)=>{const A=i?.below.get(N.sessionKey);return!i||!A||S?o(N,S):t.jsx(WP,{list:e,section:n,row:N,kids:A,renderHead:r,renderKid:o,fork:i,forceOpen:l,depth:c+1,t:u})},t:u})]})}',
    already: '/*kitsune-tree-wp-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'upgrade sje tree kids container to CSS curved fork-style connectors',
    find: 'function sje({kids:e,segments:n,step:s,renderKid:a,t:r}){const o=JA(e,eje),l=oe(c=>c.density)==="simple"?19:16;return t.jsxs("div",{role:"group","data-session-tree-kids":"",children:[o.visible.map((c,u)=>{const p=u===o.visible.length-1&&o.remaining===0;return t.jsxs("div",{"data-session-tree-kid":"",className:M("relative",s),children:[t.jsx("span",{"aria-hidden":"true",className:M("pointer-events-none absolute left-[-7px] top-0 w-px bg-[var(--edge-default)]",!p&&"bottom-0"),style:p?{height:l}:void 0}),t.jsx("span",{"aria-hidden":"true",className:"pointer-events-none absolute left-[-7px] h-px w-3 bg-[var(--edge-default)]",style:{top:l}}),a(c,n.has(c.sessionKey))]},c.sessionKey)}),(o.remaining>0||o.expanded)&&t.jsx("div",{className:s,children:t.jsx(Zl,{remaining:o.remaining,expanded:o.expanded,onMore:o.showMore,onCollapse:o.collapse,t:r})})]})}',
    replace:
      '/*kitsune-tree-sje-v1*/function sje({kids:e,segments:n,step:s,renderKid:a,t:r}){const o=JA(e,eje),l=oe(c=>c.density)==="simple"?19:16;return t.jsxs("div",{role:"group","data-session-tree-kids":"",className:"kx-tree-kids",style:{"--kx-tree-y":`${l}px`},children:[o.visible.map((c,u)=>{const p=u===o.visible.length-1&&o.remaining===0;return t.jsx("div",{"data-session-tree-kid":"","data-last":p?"":void 0,className:M("relative kx-tree-kid",s),children:a(c,n.has(c.sessionKey))},c.sessionKey)}),(o.remaining>0||o.expanded)&&t.jsx("div",{className:s,children:t.jsx(Zl,{remaining:o.remaining,expanded:o.expanded,onMore:o.showMore,onCollapse:o.collapse,t:r})})]})}',
    already: '/*kitsune-tree-sje-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'detect spawned sub-session (_isSub) and strip legacy bolt prefix from title in Ki',
    find: 'I=!!e.forkedFrom,T=A||e.sessionKey.split(":")[1]?.slice(0,16)||"",$=l?Nt(e.agent).shortLabel:null,',
    replace:
      'I=!!e.forkedFrom,_isSub=!!(e.spawned||e.spawnedFrom),_rawT=A||e.sessionKey.split(":")[1]?.slice(0,16)||"",T=_isSub?_rawT.replace(/^⚡\\s*/,"")||_rawT:_rawT,$=l?Nt(e.agent).shortLabel:null,/*kitsune-tree-title-v1*/',
    already: '/*kitsune-tree-title-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'suppress ecoReleased label on spawned sub-sessions in Ki without altering hook order',
    find: 'se=wo(ce=>ce.sleeping.has(e.sessionKey))&&(X==null||X==="done"),ie=se?x("session.ecoReleased"):Yo(e.updatedAt),ee=se?x("session.ecoReleasedHint"):void 0,',
    replace:
      '_eco=wo(ce=>ce.sleeping.has(e.sessionKey)),se=!_isSub&&_eco&&(X==null||X==="done"),ie=se?x("session.ecoReleased"):Yo(e.updatedAt),ee=se?x("session.ecoReleasedHint"):void 0,/*kitsune-tree-eco-v1*/',
    already: '/*kitsune-tree-eco-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'make parent tree disclosure chevron always visible and clickable in Ki',
    find: 'i&&!V&&t.jsx("button",{type:"button","data-session-tree-toggle":"","aria-expanded":i.open,"aria-label":fe,title:fe,className:"pointer-events-none absolute left-[3px] top-[var(--row-lead)] z-[1] flex h-[calc(var(--row-py)*2+18px)] w-4 items-center justify-center rounded text-fg-4 opacity-0 transition-opacity duration-[var(--session-actions-duration)] hover:text-fg-1 group-hover:opacity-100 group-data-[actions-ready=true]:pointer-events-auto focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:duration-0",onClick:ce=>{ce.stopPropagation(),i.onToggle()},children:t.jsx(tn,{size:11,strokeWidth:2.4,"aria-hidden":"true",className:M("transition-transform duration-150",i.open&&"rotate-90")})})',
    replace:
      'i&&!V&&t.jsx("button",{type:"button","data-session-tree-toggle":"","aria-expanded":i.open,"aria-label":fe,title:fe,className:"kx-tree-toggle pointer-events-auto absolute left-[3px] top-[var(--row-lead)] z-[1] flex h-[calc(var(--row-py)*2+18px)] w-4 items-center justify-center rounded text-fg-4 opacity-55 transition-[opacity,color,background-color] duration-150 hover:text-fg-1 hover:opacity-100 focus-visible:opacity-100",onClick:ce=>{ce.stopPropagation(),i.onToggle()},children:t.jsx(tn,{size:11,strokeWidth:2.3,"aria-hidden":"true",className:M("transition-transform duration-150",i.open&&"rotate-90")})})/*kitsune-tree-toggle-v1*/',
    already: '/*kitsune-tree-toggle-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'render bare native CLI BrandIcon + active-only corner dot for spawned sub-sessions in Ki without overlapping parent chevron',
    find: '!V&&t.jsx("span",{className:M("-ml-[14px] flex w-1.5 shrink-0 justify-center",i&&"transition-opacity duration-[var(--session-actions-duration)] group-hover:opacity-0 group-has-[[data-session-tree-toggle]:focus-visible]:opacity-0"),children:l&&!te?t.jsx(qt,{brand:e.agent,size:11,className:"max-w-none shrink-0 opacity-85"}):t.jsx(Fye,{row:e,tone:X,stateLabel:te?.label??null,dotClass:te?.className??null,t:x})})',
    replace:
      '!V&&(i?_isSub?t.jsxs("span",{className:"kx-sub-brand","data-sub-tone":X&&X!=="done"?X:"idle",title:te?`${Nt(e.agent).label} · ${te.label}`:Nt(e.agent).label,children:[t.jsx(qt,{brand:e.agent,size:13,className:"max-w-none shrink-0 opacity-90"}),X&&X!=="done"&&t.jsx("span",{className:M("kx-sub-dot",vh[X]),"aria-hidden":"true"})]}):te?t.jsx("span",{role:"img","aria-label":te.label,title:te.label,className:M("size-[6px] shrink-0 rounded-full",te.className)}):null:_isSub?t.jsx("span",{className:"-ml-[14px] flex w-[13px] shrink-0 items-center justify-center",children:t.jsxs("span",{className:"kx-sub-brand","data-sub-tone":X&&X!=="done"?X:"idle",title:te?`${Nt(e.agent).label} · ${te.label}`:Nt(e.agent).label,children:[t.jsx(qt,{brand:e.agent,size:13,className:"max-w-none shrink-0 opacity-90"}),X&&X!=="done"&&t.jsx("span",{className:M("kx-sub-dot",vh[X]),"aria-hidden":"true"})]})}):t.jsx("span",{className:"-ml-[14px] flex w-1.5 shrink-0 justify-center",children:l&&!te?t.jsx(qt,{brand:e.agent,size:11,className:"max-w-none shrink-0 opacity-85"}):t.jsx(Fye,{row:e,tone:X,stateLabel:te?.label??null,dotClass:te?.className??null,t:x})}))/*kitsune-tree-brand-v1*/',
    already: '/*kitsune-tree-brand-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'render understated clickable fork-count + chevron toggle in both collapsed and expanded tree states in Ki',
    find: 'i&&!i.open&&t.jsxs("span",{"data-session-tree-count":"",title:Ne?`${le} · ${Ne}`:le,className:M("flex items-center gap-1 font-sans text-meta whitespace-nowrap tabular-nums",P),children:[ke&&t.jsx(gC,{alert:ke}),i.segs>1&&t.jsxs("span",{"aria-hidden":"true","data-session-tree-segs":"",className:"flex items-center gap-1",children:[t.jsx("span",{className:"flex items-center gap-[3px]",children:i.agents.map(ce=>t.jsx(qt,{brand:ce,size:11,className:"max-w-none shrink-0 opacity-85"},ce))}),i.segs]}),i.segs>1&&(i.subs>0||i.forks>0)&&t.jsx("span",{"aria-hidden":"true",className:"text-fg-6",children:"·"}),Ie&&t.jsx(gC,{alert:Ie}),i.subs>0&&t.jsxs("span",{"aria-hidden":"true","data-session-tree-kids-count":"",className:"flex items-center gap-[2px]",children:[t.jsx(nc,{size:11,strokeWidth:2.2}),i.subs]}),i.forks>0&&t.jsxs("span",{"aria-hidden":"true","data-session-tree-forks-count":"",className:"flex items-center gap-[2px]",children:[t.jsx(J7,{size:11,strokeWidth:2.2}),i.forks]}),t.jsx(Dt,{"aria-hidden":"true",size:12,className:"hidden shrink-0 pointer-coarse:block"}),t.jsx("span",{className:"sr-only",children:Ne?`${le} · ${Ne}`:le})]}),i&&i.open&&t.jsx("span",{"data-session-tree-count":"","aria-hidden":"true",className:M("hidden items-center pointer-coarse:flex",P),children:t.jsx(Ck,{size:12})}),',
    replace:
      'i&&t.jsxs("span",{"data-session-tree-count":"","data-tree-open":i.open?"":void 0,"data-tree-running":i.running?"":void 0,title:Ne?`${le} · ${Ne}`:fe||le,className:M("kx-tree-pill",i.open&&"is-open",i.running&&"is-running",i.alert&&`is-${i.alert}`),children:[ke&&t.jsx(gC,{alert:ke}),i.segs>1&&t.jsxs("span",{"aria-hidden":"true","data-session-tree-segs":"",className:"flex items-center gap-1",children:[t.jsx("span",{className:"flex items-center gap-[3px]",children:i.agents.map(ce=>t.jsx(qt,{brand:ce,size:11,className:"max-w-none shrink-0 opacity-85"},ce))}),i.segs]}),i.segs>1&&(i.subs>0||i.forks>0)&&t.jsx("span",{"aria-hidden":"true",className:"opacity-45",children:"·"}),Ie&&t.jsx(gC,{alert:Ie}),!Ie&&!ke&&i.running&&t.jsx("span",{"aria-hidden":"true",className:"kx-tree-pill-dot"}),i.segs>1?(i.subs>0||i.forks>0)&&t.jsxs("span",{"aria-hidden":"true","data-session-tree-kids-count":"",className:"inline-flex items-center gap-[2.5px]",children:[t.jsx(J7,{size:10,strokeWidth:2.1}),i.subs+i.forks]}):t.jsxs("span",{"aria-hidden":"true","data-session-tree-kids-count":"",className:"inline-flex items-center gap-[2.5px]",children:[t.jsx(J7,{size:10,strokeWidth:2.1}),i.kids]}),t.jsx(tn,{"aria-hidden":"true",size:9,strokeWidth:2.3,className:M("kx-tree-pill-chev",i.open&&"rotate-90")}),t.jsx("span",{className:"sr-only",children:Ne?`${le} · ${Ne}`:fe||le})]}),/*kitsune-tree-pill-v1*/',
    already: '/*kitsune-tree-pill-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'show quiet inline multi-turn badge for reused spawned sub-sessions in Ki before timestamp',
    find: '/*kitsune-tree-pill-v1*/r?t.jsx("span",{className:M("font-sans text-meta",P),children:r}):pe&&t.jsx("span",{title:ee,className:M("font-mono text-meta tabular-nums",P),children:ie}),',
    replace:
      '/*kitsune-tree-pill-v1*/_isSub&&(e.numTurns??0)>1&&t.jsx("span",{"data-sub-turns":e.numTurns,title:x("hub.turnsN").replace("{n}",String(e.numTurns)),className:"kx-sub-turns text-[10px] font-mono text-fg-5 tabular-nums shrink-0",children:oe.getState().locale==="zh-CN"?`${e.numTurns}轮`:`${e.numTurns}t`}),/*kitsune-tree-turns-v1*/r?t.jsx("span",{className:M("font-sans text-meta",P),children:r}):pe&&t.jsx("span",{title:ee,className:M("font-mono text-meta tabular-nums",P),children:ie}),',
    already: '/*kitsune-tree-turns-v1*/',
  });

  // 3j. Native Plugin Pack Panels & One-Click Model Sync (`cwe`, `vwe`, `Jwe`, `nC`):
  //     1) Declare lazy `PluginPackCardAction` and `PluginPackDrawerSection` from `./kitsune-extras-ui.js`.
  //     2) Attach `panelMeta` in `cwe`, render `PluginPackCardAction` inside enabled pack cards (`vwe`).
  //     3) Pass `client` + `toast` through `Jwe` into `cwe` and `nC`, and mount `PluginPackDrawerSection`
  //        near the top of `nC` detail drawer right before `包含` (`Contains`).
  s = patchOnce(s, f, {
    label: 'declare lazy PluginPackPanel components before cwe',
    find: 'function cwe(e,n,s){',
    replace:
      '/*kitsune-plugin-panel-lazy-v1*/const kitsunePluginPackCardLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.PluginPackCardAction}))),kitsunePluginPackDrawerLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.PluginPackDrawerSection})));function cwe(e,n,s){',
    already: '/*kitsune-plugin-panel-lazy-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'attach panelMeta on installed plugin pack card rows in cwe',
    find: 'onOpen:()=>e.open(o.id)}})}function dwe(',
    replace:
      '/*kitsune-plugin-panel-cwe-v1*/panelMeta:{pluginId:o.id,enabled:o.installed&&o.enabled,client:e.client,toast:e.toast},onOpen:()=>e.open(o.id)}})}function dwe(',
    already: '/*kitsune-plugin-panel-cwe-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'mount PluginPackCardAction inside enabled plugin pack cards in vwe',
    find: 'n.below!==void 0&&t.jsx("div",{className:"relative -mx-3.5 -mb-3 mt-2.5 overflow-hidden rounded-b-[10px]",children:n.below})]})});',
    replace:
      'n.below!==void 0&&t.jsx("div",{className:"relative -mx-3.5 -mb-3 mt-2.5 overflow-hidden rounded-b-[10px]",children:n.below}),/*kitsune-plugin-panel-vwe-v1*/n.panelMeta&&n.panelMeta.enabled&&t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsunePluginPackCardLazy,{pluginId:n.panelMeta.pluginId,enabled:n.panelMeta.enabled,locale:a,client:n.panelMeta.client,toast:n.panelMeta.toast})})]})});',
    already: '/*kitsune-plugin-panel-vwe-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'expose client and toast on Jwe and pass them to nC detail drawer',
    find: 'installFrom:x,overlays:B=>t.jsxs(t.Fragment,{children:[w&&t.jsx(nC,{row:w,',
    replace:
      '/*kitsune-plugin-panel-jwe-v1*/client:e,toast:s,installFrom:x,overlays:B=>t.jsxs(t.Fragment,{children:[w&&t.jsx(nC,{client:e,toast:s,row:w,',
    already: '/*kitsune-plugin-panel-jwe-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'accept client and toast props in nC plugin detail drawer',
    find: 'function nC({row:e,matrix:n,locale:s,home:a,workspaces:r,progress:o,anchor:i,onClose:l,actions:c,preview:u}){',
    replace:
      '/*kitsune-plugin-panel-nc-sig-v1*/function nC({row:e,matrix:n,locale:s,home:a,workspaces:r,progress:o,anchor:i,onClose:l,actions:c,preview:u,client:kxClient,toast:kxToast}){',
    already: '/*kitsune-plugin-panel-nc-sig-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'mount PluginPackDrawerSection at top of nC detail drawer before Contains',
    find: 't.jsxs("div",{className:"min-h-0 flex-1 overflow-y-auto px-6 pt-1.5",children:[t.jsx(_x,{title:C(s,"包含","Contains","含まれる内容"),',
    replace:
      't.jsxs("div",{className:"min-h-0 flex-1 overflow-y-auto px-6 pt-1.5",children:[/*kitsune-plugin-panel-nc-body-v1*/!u&&t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsunePluginPackDrawerLazy,{pluginId:e.id,installed:e.installed,enabled:!!(e.installed&&e.enabled),locale:s,client:kxClient,toast:kxToast,onEnable:!k&&e.installed&&!e.enabled?()=>c.onSetEnabled(!0):void 0})}),t.jsx(_x,{title:C(s,"包含","Contains","含まれる内容"),',
    already: '/*kitsune-plugin-panel-nc-body-v1*/',
  });

  // 3k. Live Plugin Account & Quota HUD (Composer footer left pill + Model picker group badge):
  //     1) Declare lazy `PluginPackComposerQuotaPill` (hook-safe `ir()` client wrapper),
  //        `PluginPackPickerQuotaBadge`, and `PluginPackPanelModalHost` right before `Dde`.
  //     2) Idempotently strip legacy `/*kitsune-plugin-quota-toolbar-v1*/` from the inner toolbar
  //        when upgrading v1.2.10 bundles.
  //     3) Mount singleton `kitsunePluginPanelModalHostWrap` right outside `!Bn` so mobile sheet
  //        mode still has a modal host, and mount `kitsunePluginQuotaPillWrap` with
  //        `renderModalHost:!1` inside `.kitsune-foot-left` right after `kitsuneLeftQuota`.
  //     4) Mount picker group badge inside `Eb`'s `data-key-group` header `jo` children.
  s = patchOnce(s, f, {
    label: 'declare lazy PluginPackQuotaHud and modal host components before Dde (v2)',
    find: [
      'kitsuneDispatchLiveLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchLiveBanner})));/*kitsune-plugin-quota-lazy-v1*/const kitsunePluginQuotaPillLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.PluginPackComposerQuotaPill}))),kitsunePluginPickerQuotaLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.PluginPackPickerQuotaBadge})));function kitsunePluginQuotaPillWrap(e){const n=ir()?.client??null;return t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsunePluginQuotaPillLazy,{...e,client:n})})}function Dde({rows:e,sourceRow:n,cascadePos:s,leaving:a=!1,t:r}){',
      'kitsuneDispatchLiveLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchLiveBanner})));function Dde({rows:e,sourceRow:n,cascadePos:s,leaving:a=!1,t:r}){',
    ],
    replace:
      'kitsuneDispatchLiveLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchLiveBanner})));/*kitsune-plugin-quota-lazy-v2*/const kitsunePluginQuotaPillLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.PluginPackComposerQuotaPill}))),kitsunePluginPickerQuotaLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.PluginPackPickerQuotaBadge}))),kitsunePluginPanelModalHostLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.PluginPackPanelModalHost})));function kitsunePluginQuotaPillWrap(e){const n=ir()?.client??null;return t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsunePluginQuotaPillLazy,{...e,client:n})})}function kitsunePluginPanelModalHostWrap(e){const n=ir()?.client??null;return n?t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsunePluginPanelModalHostLazy,{...e,client:n})}):null}function Dde({rows:e,sourceRow:n,cascadePos:s,leaving:a=!1,t:r}){',
    already: '/*kitsune-plugin-quota-lazy-v2*/',
  });
  s = patchOnce(s, f, {
    label: 'strip legacy PluginPackComposerQuotaPill mount from Composer toolbar (moved to footer)',
    find: '/*kitsune-dispatch-toolbar-v1*/t.jsx(kitsunePluginQuotaPillWrap,{agentId:p??null,modelId:x??null,models:m,routeLabel:Ta??null,busy:!!o,locale:li,toast:vn}),/*kitsune-plugin-quota-toolbar-v1*/I&&$&&t.jsx(uS,',
    replace: '/*kitsune-dispatch-toolbar-v1*/I&&$&&t.jsx(uS,',
    already: '/*kitsune-dispatch-toolbar-v1*/I&&$&&t.jsx(uS,',
  });
  s = patchOnce(s, f, {
    label: 'mount singleton PluginPackPanelModalHost outside !Bn footer gate for sheet-mode safety',
    find: 'toast:vn,t:n})]})]}),!Bn&&t.jsxs("div",{className:"kitsune-composer-footer kitsune-composer-footer-v5","data-composer":"session-git",',
    replace:
      'toast:vn,t:n})]})]}),/*kitsune-plugin-modal-host-v1*/t.jsx(kitsunePluginPanelModalHostWrap,{locale:li,toast:vn}),!Bn&&t.jsxs("div",{className:"kitsune-composer-footer kitsune-composer-footer-v5","data-composer":"session-git",',
    already: '/*kitsune-plugin-modal-host-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'mount PluginPackComposerQuotaPill inside .kitsune-foot-left after kitsuneLeftQuota',
    find: 't.jsx(kitsuneLeftQuota,{agent:p,model:x,t:n}),t.jsx(DW,{sessionKey:Se??null})',
    replace:
      't.jsx(kitsuneLeftQuota,{agent:p,model:x,t:n}),/*kitsune-plugin-quota-footer-v1*/t.jsx(kitsunePluginQuotaPillWrap,{agentId:p??null,modelId:x??null,models:m,routeLabel:Ta??null,busy:!!o,locale:li,toast:vn,renderModalHost:!1}),t.jsx(DW,{sessionKey:Se??null})',
    already: '/*kitsune-plugin-quota-footer-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'mount PluginPackPickerQuotaBadge inside Eb data-key-group header',
    find: 'Ij(K.origin,x)&&t.jsx("span",{className:"ml-1.5 font-normal normal-case text-fg-5",children:Ij(K.origin,x)}),z&&t.jsx("span",{className:"ml-1.5 font-normal normal-case text-[var(--th-warn)]",children:x("hub.keyOffline")})]}),t.jsx("div",{className:z?"opacity-55":void 0,children:R6(K.models)',
    replace:
      'Ij(K.origin,x)&&t.jsx("span",{className:"ml-1.5 font-normal normal-case text-fg-5",children:Ij(K.origin,x)}),z&&t.jsx("span",{className:"ml-1.5 font-normal normal-case text-[var(--th-warn)]",children:x("hub.keyOffline")}),/*kitsune-plugin-quota-picker-v1*/t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsunePluginPickerQuotaLazy,{providerId:K.id,providerName:K.name,locale:oe.getState().locale,onClosePicker:()=>n("closed")})})]}),t.jsx("div",{className:z?"opacity-55":void 0,children:R6(K.models)',
    already: '/*kitsune-plugin-quota-picker-v1*/',
  });

  // 3l. Hide synthetic Agent Dispatch background jobs (dispatch:*, dispatch-dag:*, dispatch-handoff:*)
  //     from chat-stream background-job cards (Fhe, Khe, gI/gfe, and Ob's Fhe gate) while keeping
  //     Zfe (composer Stop button) and XO/bS (sidebar running dot) 100% untouched.
  s = patchOnce(s, f, {
    label: 'define _isKdJob helper before Fhe for chat-stream background job filtering',
    find: 'Fhe=d.memo(',
    replace:
      '/*kitsune-bg-filter-v1*/_isKdJob=e=>typeof e?.id=="string"&&(e.id.startsWith("dispatch:")||e.id.startsWith("dispatch-dag:")||e.id.startsWith("dispatch-handoff:")),Fhe=d.memo(',
    already: '/*kitsune-bg-filter-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'filter synthetic dispatch jobs in Fhe (data-bg-jobs-head)',
    find: 'I=tu(n),T=Ik(n);if(!I.length||!T)return null;',
    replace: 'I=tu(n).filter(x=>!_isKdJob(x)),T=Ik(I);if(!I.length||!T)return null;',
    already: 'I=tu(n).filter(x=>!_isKdJob(x)),T=Ik(I);if(!I.length||!T)return null;',
  });
  s = patchOnce(s, f, {
    label: 'filter synthetic dispatch jobs in Khe (data-bg-jobs-tail)',
    find: 'const b=tu(s),v=Ik(s);if(!b.length||!v)return null;',
    replace: 'const b=tu(s).filter(x=>!_isKdJob(x)),v=Ik(b);if(!b.length||!v)return null;',
    already: 'const b=tu(s).filter(x=>!_isKdJob(x)),v=Ik(b);if(!b.length||!v)return null;',
  });
  s = patchOnce(s, f, {
    label: 'filter synthetic dispatch jobs in gI live status badge and gfe drawer',
    find: 'I=tu(p),T=!A||A.kind==="idle"?M8(b,{agent:e,transport:k?.transport,startedAt:n,backgroundBusy:I.length>0}):null,$=I.length>0?Ik(p):null,',
    replace:
      'I=tu(p).filter(x=>!_isKdJob(x)),T=!A||A.kind==="idle"?M8(b,{agent:e,transport:k?.transport,startedAt:n,backgroundBusy:I.length>0}):null,$=I.length>0?Ik(I):null,',
    already: 'I=tu(p).filter(x=>!_isKdJob(x)),T=!A||A.kind==="idle"?M8(b,{agent:e,transport:k?.transport,startedAt:n,backgroundBusy:I.length>0}):null,$=I.length>0?Ik(I):null,',
  });
  s = patchOnce(s, f, {
    label: 'filter synthetic dispatch jobs in Ob Fhe render gate so turn footer stays visible',
    find: 'q=D&&tu(w).length>0&&zp({snap:T,stopped:$,upstreamNote:k});',
    replace: 'q=D&&tu(w).some(x=>!_isKdJob(x))&&zp({snap:T,stopped:$,upstreamNote:k});',
    already: 'q=D&&tu(w).some(x=>!_isKdJob(x))&&zp({snap:T,stopped:$,upstreamNote:k});',
  });

  // 3m. Hide the expanded `/kswarm` coordinator playbook from chat bubbles and
  //     mid-turn guidance notes: show only the user's goal (`/kswarm <goal>`).
  s = patchOnce(s, f, {
    label: 'collapse kswarm playbook in mid-turn guidance note (uxe)',
    find: 'children:t.jsx(Ow,{text:e.origin?Si(e.origin)?MI(e.text,e.origin):Fb(e.text,e.origin,n):e.text})',
    replace:
      'children:t.jsx(Ow,{text:kitsuneKswarmDisplayText(e.origin?Si(e.origin)?MI(e.text,e.origin):Fb(e.text,e.origin,n):e.text)})',
    already: 'children:t.jsx(Ow,{text:kitsuneKswarmDisplayText(e.origin?',
  });
  s = patchOnce(s, f, {
    label: 'collapse kswarm playbook in user message bubble',
    find: 'children:[t.jsx(Ow,{text:W}),Q&&!X&&t.jsx("span",{className:"text-fg-5",children:"…"})]',
    replace:
      'children:[t.jsx(Ow,{text:kitsuneKswarmDisplayText(J)!==J?kitsuneKswarmDisplayText(J):W}),Q&&!X&&kitsuneKswarmDisplayText(J)===J&&t.jsx("span",{className:"text-fg-5",children:"…"})]',
    already: 'children:[t.jsx(Ow,{text:kitsuneKswarmDisplayText(J)!==J?kitsuneKswarmDisplayText(J):W})',
  });
  s = patchOnce(s, f, {
    label: 'suppress expand toggle for collapsed kswarm bubble',
    find: 'Q=!!P&&(P.length>Yme||O>Zme),',
    replace: 'Q=!!P&&kitsuneKswarmDisplayText(J)===J&&(P.length>Yme||O>Zme),',
    already: 'Q=!!P&&kitsuneKswarmDisplayText(J)===J&&(P.length>Yme||O>Zme),',
  });

  // 3n. Built-in `kitsune` wire compatibility mirror (`AX`, `EX`, `_E`, `Mp`)
  s = patchOnce(s, f, {
    label: 'add kitsune to AX wire protocol map',
    find: 'const AX={claude:"anthropic-messages",pi:"anthropic-messages",gui:"chat-completions",codex:"responses",dsh:"anthropic-messages",gemini:"google",antigravity:"google",kimi:"chat-completions",qwen:"chat-completions",zcode:"anthropic-messages",grok:"responses",opencode:"anthropic-messages"},',
    replace:
      'const AX={kitsune:"chat-completions",claude:"anthropic-messages",pi:"anthropic-messages",gui:"chat-completions",codex:"responses",dsh:"anthropic-messages",gemini:"google",antigravity:"google",kimi:"chat-completions",qwen:"chat-completions",zcode:"anthropic-messages",grok:"responses",opencode:"anthropic-messages"},',
    already: 'const AX={kitsune:"chat-completions",',
  });
  s = patchOnce(s, f, {
    label: 'add kitsune to EX and _E multi-protocol wire set',
    find: 'EX={claude:["chat-completions","responses"],pi:["chat-completions","responses"],gui:["anthropic-messages","responses"],codex:["chat-completions"],dsh:[],gemini:[],antigravity:[],kimi:[],qwen:[],zcode:[],grok:[],opencode:[]},_E=new Set(["zcode","opencode"]);',
    replace:
      'EX={kitsune:[],claude:["chat-completions","responses"],pi:["chat-completions","responses"],gui:["anthropic-messages","responses"],codex:["chat-completions"],dsh:[],gemini:[],antigravity:[],kimi:[],qwen:[],zcode:[],grok:[],opencode:[]},_E=new Set(["kitsune","zcode","opencode"]);',
    already: 'EX={kitsune:[],',
  });
  s = patchOnce(s, f, {
    label: 'add kitsune to Mp provider compatibility map',
    find: 'const Mp={claude:["anthropic","openai-compatible"],codex:["openai","openai-compatible"],gemini:["google"],antigravity:["google","openai","openai-compatible"],pi:["anthropic","openai-compatible"],gui:["anthropic","openai-compatible"],dsh:["anthropic"],kimi:["openai-compatible"],qwen:["openai-compatible"],zcode:["anthropic","openai","openai-compatible"],opencode:["anthropic","openai","openai-compatible"],grok:[]};',
    replace:
      'const Mp={kitsune:["anthropic","openai","openai-compatible"],claude:["anthropic","openai-compatible"],codex:["openai","openai-compatible"],gemini:["google"],antigravity:["google","openai","openai-compatible"],pi:["anthropic","openai-compatible"],gui:["anthropic","openai-compatible"],dsh:["anthropic"],kimi:["openai-compatible"],qwen:["openai-compatible"],zcode:["anthropic","openai","openai-compatible"],opencode:["anthropic","openai","openai-compatible"],grok:[]};',
    already: 'const Mp={kitsune:["anthropic","openai","openai-compatible"],',
  });

  // 3o. Composer 5-mode Permission Selector (`eS`, `Ace`, `Ece` + mobile route bar)
  //     Ordered safest -> highest privilege with standard risk-gradient colors & escalating shield icons:
  //     plan (green/lock) -> auto (blue/check) -> acceptEdits (yellow/pencil) -> workspace (orange/>_) -> bypassPermissions (red/bolt)
  const PERM_ES_V1 = [
    '/*kitsune-perm-ui-v1*/',
    'function kitsuneNormPermMode(e){return e==="full"?"bypassPermissions":e==="workspace"||e==="auto"||e==="bypassPermissions"?e:"workspace"}',
    'function kitsunePermOptions(loc){const zh=loc==="zh-CN",ja=loc==="ja";return[',
    '{id:"workspace",tone:"workspace",label:zh?"工作区":ja?"ワークスペース":"Workspace",desc:zh?"工作区内自动执行，越界或高危操作前询问":ja?"ワークスペース内は自動実行、範囲外や高リスク操作は確認":"Auto-approved inside workspace; asks before outside-workspace or risky actions"},',
    '{id:"auto",tone:"auto",label:zh?"自动":ja?"自動":"Auto",desc:zh?"只读自动放行，修改文件、执行命令或高危操作前询问":ja?"読み取りは自動許可、編集・コマンド・高リスク操作は確認":"Reads auto-approved; asks before edits, shell commands, or risky actions"},',
    '{id:"bypassPermissions",tone:"full",label:zh?"全权限":ja?"フル権限":"Full",desc:zh?"所有操作自动执行，不再逐条确认":ja?"すべての操作を確認なしで自動実行":"All actions auto-approved without confirmation"}',
    ']}',
    'function kitsunePermTitle(loc){return loc==="zh-CN"?"权限模式":loc==="ja"?"権限モード":"Permission mode"}',
    'function kitsunePermShield({mode:e,className:n}){return t.jsxs("svg",{width:"12",height:"12",viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:"2",strokeLinecap:"round",strokeLinejoin:"round",className:n,"aria-hidden":"true",children:[t.jsx("path",{d:"M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"}),e==="bypassPermissions"?t.jsx("path",{d:"M13 8l-3 5h4l-3 4"}):e==="workspace"?t.jsx("path",{d:"M9 12l2 2 4-4"}):t.jsx("path",{d:"M12 8v4m0 4h.01"})]})}',
    'function kitsunePermCheck({className:e}){return t.jsx("svg",{width:"13",height:"13",viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:"2.4",strokeLinecap:"round",strokeLinejoin:"round",className:e,"aria-hidden":"true",children:t.jsx("polyline",{points:"20 6 9 17 4 12"})})}',
    'function eS({rung:e,onRung:n,t:s,placement:a="controls"}){',
    'const{open:r,setOpen:o,ref:i}=qf(),l=un()==="sheet",c=yn(r,_a),loc=oe(p=>p.locale);',
    'if(!e||l!==(a==="route"))return null;',
    'const m=kitsuneNormPermMode(e),opts=kitsunePermOptions(loc),cur=opts.find(p=>p.id===m)||opts[0],title=kitsunePermTitle(loc),aria=`${title}: ${cur.label}`;',
    'return l?t.jsx(Ece,{mode:m,options:opts,current:cur,title,label:aria,onRung:n,t:s}):',
    't.jsxs("div",{className:"relative shrink-0","data-composer-approval":m,ref:i,children:[',
    't.jsxs("button",{type:"button","data-composer-btn":"approval","aria-label":aria,"aria-expanded":r,title:`${title}: ${cur.label} — ${cur.desc}`,onClick:()=>o(p=>!p),className:M(fc,"kitsune-perm-pill",`is-${cur.tone}`,"gap-1 px-2 transition-[color,background-color,border-color] duration-[var(--dur-2)]"),children:[',
    't.jsx(kitsunePermShield,{mode:m,className:"h-3 w-3 shrink-0"}),',
    't.jsx("span",{className:"kitsune-perm-lbl",children:cur.label}),',
    't.jsx("svg",{width:"10",height:"10",viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:"2",strokeLinecap:"round",strokeLinejoin:"round",className:"h-2.5 w-2.5 shrink-0 opacity-65","aria-hidden":"true",children:t.jsx("polyline",{points:"6 9 12 15 18 9"})})',
    ']}),',
    'c.mounted&&t.jsx(Ace,{mode:m,options:opts,title,onSelect:n?v=>{n(v),o(!1)}:void 0,leaving:c.leaving,t:s})',
    ']})}',
  ].join('');
  const PERM_ES_REPLACE = [
    '/*kitsune-perm-ui-v2*/',
    'function kitsuneNormPermMode(e){return e==="plan"||e==="read-only"||e==="readonly"?"plan":e==="auto"||e==="ask"||e==="default"?"auto":e==="acceptEdits"||e==="accept-edits"||e==="auto-edit"?"acceptEdits":e==="workspace"?"workspace":e==="bypassPermissions"||e==="full"?"bypassPermissions":"workspace"}',
    'function kitsunePermOptions(loc){const zh=loc==="zh-CN",ja=loc==="ja";return[',
    '{id:"plan",tone:"plan",label:zh?"只读规划":ja?"読み取り専用":"Read-only",desc:zh?"仅读取、搜索与分析，禁止修改文件和执行命令":ja?"読み取りと検索のみ許可し、編集やコマンド実行は禁止":"Inspect and analyze only; file edits and shell commands blocked"},',
    '{id:"auto",tone:"auto",label:zh?"询问确认":ja?"確認あり":"Ask",desc:zh?"只读自动放行，修改文件、执行命令或 GUI 操作前询问":ja?"読み取りは自動許可、編集・コマンド・GUI 操作前に確認":"Reads auto-approved; asks before edits, shell commands, or GUI"},',
    '{id:"acceptEdits",tone:"edit",label:zh?"自动编辑":ja?"自動編集":"Auto Edit",desc:zh?"工作区内修改文件自动放行，执行命令、越界或 GUI 前询问":ja?"ワークスペース内の編集は自動許可、コマンド・範囲外・GUI は確認":"Workspace file edits auto; asks before shell, outside paths, or GUI"},',
    '{id:"workspace",tone:"workspace",label:zh?"工作区":ja?"ワークスペース":"Workspace",desc:zh?"工作区内读写与安全命令自动执行，越界、高危或 GUI 前询问":ja?"ワークスペース内の読み書きと安全なコマンドを自動実行":"Workspace edits & safe shell auto; asks before outside, risky, or GUI"},',
    '{id:"bypassPermissions",tone:"full",label:zh?"全权限":ja?"フル権限":"Full",desc:zh?"所有操作自动执行，不再逐条确认（高危）":ja?"すべての操作を確認なしで自動実行（高リスク）":"All actions auto-approved without confirmation (high risk)"}',
    ']}',
    'function kitsunePermTitle(loc){return loc==="zh-CN"?"权限模式":loc==="ja"?"権限モード":"Permission mode"}',
    'function kitsunePermShield({mode:e,className:n}){return t.jsxs("svg",{width:"12",height:"12",viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:"2",strokeLinecap:"round",strokeLinejoin:"round",className:n,"aria-hidden":"true",children:[t.jsx("path",{d:"M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"}),e==="plan"?t.jsxs(t.Fragment,{children:[t.jsx("rect",{x:"9",y:"11",width:"6",height:"4.8",rx:"1"}),t.jsx("path",{d:"M10.2 11V9.6a1.8 1.8 0 0 1 3.6 0V11"})]}):e==="auto"?t.jsx("path",{d:"M9 12l2 2 4-4"}):e==="acceptEdits"?t.jsx("path",{d:"M14.2 8.8l1.5 1.5-5.2 5.2-2 .5.5-2 5.2-5.2z"}):e==="workspace"?t.jsxs(t.Fragment,{children:[t.jsx("path",{d:"M8.5 9.8l2.5 2.2-2.5 2.2"}),t.jsx("path",{d:"M12.5 14.2h3"})]}):t.jsx("path",{d:"M13 7.5l-3.2 5h4.2l-3 4.5"})]})}',
    'function kitsunePermCheck({className:e}){return t.jsx("svg",{width:"13",height:"13",viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:"2.4",strokeLinecap:"round",strokeLinejoin:"round",className:e,"aria-hidden":"true",children:t.jsx("polyline",{points:"20 6 9 17 4 12"})})}',
    'function eS({rung:e,onRung:n,t:s,placement:a="controls"}){',
    'const{open:r,setOpen:o,ref:i}=qf(),l=un()==="sheet",c=yn(r,_a),loc=oe(p=>p.locale);',
    'if(!e||l!==(a==="route"))return null;',
    'const m=kitsuneNormPermMode(e),opts=kitsunePermOptions(loc),cur=opts.find(p=>p.id===m)||opts[3]||opts[0],title=kitsunePermTitle(loc),aria=`${title}: ${cur.label}`;',
    'return l?t.jsx(Ece,{mode:m,options:opts,current:cur,title,label:aria,onRung:n,t:s}):',
    't.jsxs("div",{className:"relative shrink-0","data-composer-approval":m,ref:i,children:[',
    't.jsxs("button",{type:"button","data-composer-btn":"approval","aria-label":aria,"aria-expanded":r,title:`${title}: ${cur.label} — ${cur.desc}`,onClick:()=>o(p=>!p),className:M(fc,"kitsune-perm-pill",`is-${cur.tone}`,"gap-1 px-2 transition-[color,background-color,border-color] duration-[var(--dur-2)]"),children:[',
    't.jsx(kitsunePermShield,{mode:m,className:"h-3 w-3 shrink-0"}),',
    't.jsx("span",{className:"kitsune-perm-lbl",children:cur.label}),',
    't.jsx("svg",{width:"10",height:"10",viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:"2",strokeLinecap:"round",strokeLinejoin:"round",className:"h-2.5 w-2.5 shrink-0 opacity-65","aria-hidden":"true",children:t.jsx("polyline",{points:"6 9 12 15 18 9"})})',
    ']}),',
    'c.mounted&&t.jsx(Ace,{mode:m,options:opts,title,onSelect:n?v=>{n(v),o(!1)}:void 0,leaving:c.leaving,t:s})',
    ']})}',
  ].join('');
  const PERM_ACE_V1 = [
    '/*kitsune-perm-ace-v1*/',
    'function Ace({mode:e,options:opts,title,onSelect:n,leaving:a=!1,t:s}){',
    'return t.jsxs("div",{"data-composer-approval-popover":"",role:"menu",className:M("absolute bottom-full left-0 z-[200] mb-1.5 w-[280px] overflow-hidden rounded-xl border border-edge bg-[var(--th-dropdown)] shadow-lg",a?"animate-menu-up-out":"animate-menu-up"),children:[',
    't.jsx("div",{className:"border-b border-edge-subtle px-3 py-2",children:t.jsx("div",{className:"text-[11.5px] font-semibold text-fg-2",children:title})}),',
    't.jsx("div",{className:"p-1.5 space-y-0.5",children:(opts||[]).map(opt=>{const active=opt.id===e;return t.jsxs("button",{type:"button",role:"menuitemradio","aria-checked":active,"data-composer-btn":`approval-${opt.id}`,"data-perm-option":opt.id,disabled:!n,onClick:()=>n?.(opt.id),className:M("kitsune-perm-opt",`is-${opt.tone}`,active&&"is-active"),children:[',
    't.jsx("span",{className:"kitsune-perm-opt-ic",children:t.jsx(kitsunePermShield,{mode:opt.id,className:"h-3.5 w-3.5"})}),',
    't.jsxs("span",{className:"min-w-0 flex-1 text-left",children:[t.jsx("span",{className:"block text-[12px] font-medium leading-tight text-fg",children:opt.label}),t.jsx("span",{className:"mt-0.5 block text-[10.5px] leading-snug text-fg-4",children:opt.desc})]}),',
    'active&&t.jsx(kitsunePermCheck,{className:"ml-1 mt-0.5 shrink-0 text-[var(--brand-cta)]"})',
    ']},opt.id)})}),',
    't.jsx("div",{className:"border-t border-edge-subtle px-3 py-1.5 text-[10.5px] leading-relaxed text-fg-5",children:s("composer.approvalScopeNote")})',
    ']})}',
  ].join('');
  const PERM_ACE_V2 = [
    '/*kitsune-perm-ace-v2*/',
    'function Ace({mode:e,options:opts,title,onSelect:n,leaving:a=!1,t:s}){',
    'return t.jsxs("div",{"data-composer-approval-popover":"",role:"menu",className:M("absolute bottom-full left-0 z-[200] mb-1.5 w-[304px] overflow-hidden rounded-xl border border-edge bg-[var(--th-dropdown)] shadow-lg",a?"animate-menu-up-out":"animate-menu-up"),children:[',
    't.jsx("div",{className:"border-b border-edge-subtle px-3 py-2",children:t.jsx("div",{className:"text-[11.5px] font-semibold text-fg-2",children:title})}),',
    't.jsx("div",{className:"p-1.5 space-y-0.5",children:(opts||[]).map(opt=>{const active=opt.id===e;return t.jsxs("button",{type:"button",role:"menuitemradio","aria-checked":active,"data-composer-btn":`approval-${opt.id}`,"data-perm-option":opt.id,disabled:!n,onClick:()=>n?.(opt.id),className:M("kitsune-perm-opt",`is-${opt.tone}`,active&&"is-active"),children:[',
    't.jsx("span",{className:"kitsune-perm-opt-ic",children:t.jsx(kitsunePermShield,{mode:opt.id,className:"h-3.5 w-3.5"})}),',
    't.jsxs("span",{className:"min-w-0 flex-1 text-left",children:[t.jsx("span",{className:"kitsune-perm-opt-title block text-[12px] font-medium leading-tight text-fg",children:opt.label}),t.jsx("span",{className:"mt-0.5 block text-[10.5px] leading-snug text-fg-4",children:opt.desc})]}),',
    'active&&t.jsx(kitsunePermCheck,{className:"ml-1 mt-0.5 shrink-0 text-[var(--brand-cta)]"})',
    ']},opt.id)})}),',
    't.jsx("div",{className:"border-t border-edge-subtle px-3 py-1.5 text-[10.5px] leading-relaxed text-fg-5",children:s("composer.approvalScopeNote")})',
    ']})}',
  ].join('');
  const PERM_ACE_V3 = [
    '/*kitsune-perm-ace-v3*/',
    'function Ace({mode:e,options:opts,title,onSelect:n,leaving:a=!1,t:s}){',
    'return t.jsxs("div",{"data-composer-approval-popover":"",role:"menu",className:M("kitsune-perm-popover absolute bottom-full left-0 z-[200] mb-1.5 overflow-hidden rounded-xl border border-edge bg-[var(--th-dropdown)] shadow-lg",a?"animate-menu-up-out":"animate-menu-up"),children:[',
    't.jsx("div",{className:"border-b border-edge-subtle px-3 py-2",children:t.jsx("div",{className:"text-[11.5px] font-semibold text-fg-2",children:title})}),',
    't.jsx("div",{className:"kitsune-perm-list p-1.5 space-y-0.5",children:(opts||[]).map(opt=>{const active=opt.id===e;return t.jsxs("button",{type:"button",role:"menuitemradio","aria-checked":active,"data-composer-btn":`approval-${opt.id}`,"data-perm-option":opt.id,disabled:!n,onClick:()=>n?.(opt.id),className:M("kitsune-perm-opt",`is-${opt.tone}`,active&&"is-active"),children:[',
    't.jsx("span",{className:"kitsune-perm-opt-ic",children:t.jsx(kitsunePermShield,{mode:opt.id,className:"h-3.5 w-3.5"})}),',
    't.jsxs("span",{className:"min-w-0 flex-1 text-left",children:[t.jsx("span",{className:"kitsune-perm-opt-title block text-[12px] font-medium leading-tight text-fg",children:opt.label}),t.jsx("span",{className:"mt-0.5 block text-[10.5px] leading-snug text-fg-4",children:opt.desc})]}),',
    'active&&t.jsx(kitsunePermCheck,{className:"ml-1 mt-0.5 shrink-0 text-[var(--brand-cta)]"})',
    ']},opt.id)})}),',
    't.jsx("div",{className:"border-t border-edge-subtle px-3 py-1.5 text-[10.5px] leading-relaxed text-fg-5",children:s("composer.approvalScopeNote")})',
    ']})}',
  ].join('');
  const PERM_ACE_REPLACE = [
    '/*kitsune-perm-ace-v4*/',
    'function Ace({mode:e,options:opts,title,onSelect:n,leaving:a=!1}){',
    'return t.jsxs("div",{"data-composer-approval-popover":"",role:"menu",className:M("kitsune-perm-popover absolute bottom-full left-0 z-[200] mb-1.5 overflow-hidden rounded-xl border border-edge bg-[var(--th-dropdown)] shadow-lg",a?"animate-menu-up-out":"animate-menu-up"),children:[',
    't.jsx("div",{className:"border-b border-edge-subtle px-3 py-2",children:t.jsx("div",{className:"text-[11.5px] font-semibold text-fg-2",children:title})}),',
    't.jsx("div",{className:"kitsune-perm-list p-1.5 space-y-0.5",children:(opts||[]).map(opt=>{const active=opt.id===e;return t.jsxs("button",{type:"button",role:"menuitemradio","aria-checked":active,"data-composer-btn":`approval-${opt.id}`,"data-perm-option":opt.id,disabled:!n,onClick:()=>n?.(opt.id),className:M("kitsune-perm-opt",`is-${opt.tone}`,active&&"is-active"),children:[',
    't.jsx("span",{className:"kitsune-perm-opt-ic",children:t.jsx(kitsunePermShield,{mode:opt.id,className:"h-3.5 w-3.5"})}),',
    't.jsx("span",{className:"kitsune-perm-opt-title min-w-0 flex-1 truncate text-left text-[12.5px] font-medium leading-tight text-fg",children:opt.label}),',
    'active&&t.jsx(kitsunePermCheck,{className:"ml-1 shrink-0 text-[var(--brand-cta)]"})',
    ']},opt.id)})})',
    ']})}',
  ].join('');
  const PERM_ECE_V1 = [
    '/*kitsune-perm-ece-v1*/',
    'function Ece({mode:m,options:opts,current:cur,title,label:e,onRung:n,t:s}){',
    'const[a,r]=d.useState(!1);',
    'return t.jsxs(t.Fragment,{children:[',
    't.jsxs("button",{type:"button","data-composer-btn":"route-approval","data-composer-approval":m,"aria-label":e,"aria-expanded":a,onClick:o=>{o.stopPropagation(),Sn(Sr),r(!0)},className:"flex shrink-0 items-center gap-1 text-fg-4",children:[',
    't.jsx(kitsunePermShield,{mode:m,className:"h-[13px] w-[13px] shrink-0"}),',
    't.jsx("span",{className:"text-[11.5px] font-medium",children:cur?.label||m})',
    ']}),',
    't.jsxs(Ps,{open:a,onClose:()=>r(!1),title,children:[',
    '(opts||[]).map(opt=>t.jsx(Sd,{"data-composer-btn":`approval-${opt.id}`,icon:t.jsx(kitsunePermShield,{mode:opt.id,className:"h-4 w-4"}),label:opt.label,sub:opt.desc,trailing:opt.id===m?t.jsx(kitsunePermCheck,{className:"ml-auto shrink-0 text-[var(--brand-cta)]"}):void 0,onClick:()=>{Sn(Sr),r(!1),n?.(opt.id)}},opt.id)),',
    't.jsx("p",{className:"px-4 pt-2 pb-3 text-[11px] text-fg-5",children:s("composer.approvalScopeNote")})',
    ']})]})}',
  ].join('');
  const PERM_ECE_V2 = [
    '/*kitsune-perm-ece-v2*/',
    'function Ece({mode:m,options:opts,current:cur,title,label:e,onRung:n,t:s}){',
    'const[a,r]=d.useState(!1);',
    'return t.jsxs(t.Fragment,{children:[',
    't.jsxs("button",{type:"button","data-composer-btn":"route-approval","data-composer-approval":m,"aria-label":e,"aria-expanded":a,onClick:o=>{o.stopPropagation(),Sn(Sr),r(!0)},className:M("flex shrink-0 items-center gap-1 kitsune-perm-route",cur?`is-${cur.tone}`:"text-fg-4"),children:[',
    't.jsx(kitsunePermShield,{mode:m,className:"h-[13px] w-[13px] shrink-0"}),',
    't.jsx("span",{className:"text-[11.5px] font-medium",children:cur?.label||m})',
    ']}),',
    't.jsxs(Ps,{open:a,onClose:()=>r(!1),title,children:[',
    '(opts||[]).map(opt=>t.jsx(Sd,{"data-composer-btn":`approval-${opt.id}`,icon:t.jsx("span",{className:M("kitsune-perm-route",`is-${opt.tone}`),children:t.jsx(kitsunePermShield,{mode:opt.id,className:"h-4 w-4"})}),label:opt.label,sub:opt.desc,trailing:opt.id===m?t.jsx(kitsunePermCheck,{className:"ml-auto shrink-0 text-[var(--brand-cta)]"}):void 0,onClick:()=>{Sn(Sr),r(!1),n?.(opt.id)}},opt.id)),',
    't.jsx("p",{className:"px-4 pt-2 pb-3 text-[11px] text-fg-5",children:s("composer.approvalScopeNote")})',
    ']})]})}',
  ].join('');
  const PERM_ECE_REPLACE = [
    '/*kitsune-perm-ece-v3*/',
    'function Ece({mode:m,options:opts,current:cur,title,label:e,onRung:n}){',
    'const[a,r]=d.useState(!1);',
    'return t.jsxs(t.Fragment,{children:[',
    't.jsxs("button",{type:"button","data-composer-btn":"route-approval","data-composer-approval":m,"aria-label":e,"aria-expanded":a,onClick:o=>{o.stopPropagation(),Sn(Sr),r(!0)},className:M("flex shrink-0 items-center gap-1 kitsune-perm-route",cur?`is-${cur.tone}`:"text-fg-4"),children:[',
    't.jsx(kitsunePermShield,{mode:m,className:"h-[13px] w-[13px] shrink-0"}),',
    't.jsx("span",{className:"text-[11.5px] font-medium",children:cur?.label||m})',
    ']}),',
    't.jsx(Ps,{open:a,onClose:()=>r(!1),title,children:(opts||[]).map(opt=>t.jsx(Sd,{"data-composer-btn":`approval-${opt.id}`,icon:t.jsx("span",{className:M("kitsune-perm-route",`is-${opt.tone}`),children:t.jsx(kitsunePermShield,{mode:opt.id,className:"h-4 w-4"})}),label:opt.label,trailing:opt.id===m?t.jsx(kitsunePermCheck,{className:"ml-auto shrink-0 text-[var(--brand-cta)]"}):void 0,onClick:()=>{Sn(Sr),r(!1),n?.(opt.id)}},opt.id))})',
    ']})}',
  ].join('');

  if (s.includes('/*kitsune-perm-ui-v1*/')) {
    s = patchOnce(s, f, {
      label: 'upgrade composer eS permission pill from v1 (3-mode) to v2 (5-mode risk gradient)',
      find: PERM_ES_V1,
      replace: PERM_ES_REPLACE,
      already: '/*kitsune-perm-ui-v2*/',
    });
  } else {
    s = patchFunctionOnce(s, f, {
      label: 'upgrade composer eS permission pill to always-visible 5-mode selector',
      startPrefix: 'function eS({rung:e,onRung:n,t:s,placement:a="controls"}){',
      replace: PERM_ES_REPLACE,
      already: '/*kitsune-perm-ui-v2*/',
    });
  }
  if (
    s.includes('/*kitsune-perm-ace-v3*/') ||
    s.includes('/*kitsune-perm-ace-v2*/') ||
    s.includes('/*kitsune-perm-ace-v1*/')
  ) {
    s = patchOnce(s, f, {
      label: 'upgrade composer Ace permission popover to v4 (compact label-only 5-mode menu)',
      find: [PERM_ACE_V3, PERM_ACE_V2, PERM_ACE_V1],
      replace: PERM_ACE_REPLACE,
      already: '/*kitsune-perm-ace-v4*/',
    });
  } else {
    s = patchFunctionOnce(s, f, {
      label: 'upgrade composer Ace permission popover to compact 5-mode menu',
      startPrefix: 'function Ace({onBypass:e,leaving:n=!1,t:s}){',
      replace: PERM_ACE_REPLACE,
      already: '/*kitsune-perm-ace-v4*/',
    });
  }
  if (s.includes('/*kitsune-perm-ece-v2*/') || s.includes('/*kitsune-perm-ece-v1*/')) {
    s = patchOnce(s, f, {
      label: 'upgrade composer Ece mobile permission sheet to v3 (compact label-only 5-mode selector)',
      find: [PERM_ECE_V2, PERM_ECE_V1],
      replace: PERM_ECE_REPLACE,
      already: '/*kitsune-perm-ece-v3*/',
    });
  } else {
    s = patchFunctionOnce(s, f, {
      label: 'upgrade composer Ece mobile permission sheet to compact 5-mode selector',
      startPrefix: 'function Ece({label:e,onRung:n,t:s}){',
      replace: PERM_ECE_REPLACE,
      already: '/*kitsune-perm-ece-v3*/',
    });
  }
  s = patchOnce(s, f, {
    label: 'show eS permission control on mobile route bar for any truthy approvalMode',
    find: 'tail:jt==="auto"?t.jsx(eS,{rung:jt,onRung:S,t:n,placement:"route"}):I&&I.length>1&&$?t.jsx(uS,{modes:I,current:T??null,onSelect:$,t:n,placement:"route"}):null,',
    replace:
      'tail:jt?t.jsx(eS,{rung:jt,onRung:S,t:n,placement:"route"}):I&&I.length>1&&$?t.jsx(uS,{modes:I,current:T??null,onSelect:$,t:n,placement:"route"}):null,',
    already:
      'tail:jt?t.jsx(eS,{rung:jt,onRung:S,t:n,placement:"route"}):I&&I.length>1&&$?t.jsx(uS,{modes:I,current:T??null,onSelect:$,t:n,placement:"route"}):null,',
  });
  s = patchOnce(s, f, {
    label: 'allow kitsune in empty-state onOpenTui',
    find: 'onOpenTui:v&&(ne==="claude"||ne==="codex")?ye=>v(ne,{model:ee,effort:he,launch:ye}):void 0',
    replace:
      'onOpenTui:v&&(ne==="claude"||ne==="codex"||ne==="kitsune")?ye=>v(ne,{model:ee,effort:he,launch:ye}):void 0',
    already:
      'onOpenTui:v&&(ne==="claude"||ne==="codex"||ne==="kitsune")?ye=>v(ne,{model:ee,effort:he,launch:ye}):void 0',
  });

  // 3p. Real-data HomeUsageHeatmap in zge() plain welcome state (replaces fake V4 runtime heatmap)
  s = patchOnce(s, f, {
    label: 'declare lazy HomeUsageHeatmap and hook-safe wrapper before zge()',
    find: 'function zge({compact:e,workdir:n,workspaceCount:s,',
    replace:
      '/*kitsune-home-heatmap-v1*/const kitsuneHomeHeatmapLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.HomeUsageHeatmap})));function kitsuneHomeHeatmapWrap({compact:e,phone:k,workdir:v}){const c=ir()?.client??null,loc=oe(J=>J.locale),th=oe(J=>J.theme);return t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsuneHomeHeatmapLazy,{client:c,locale:loc,theme:th,BrandIcon:qt,compact:e,phone:k,workdir:v})})}function zge({compact:e,workdir:n,workspaceCount:s,',
    already: '/*kitsune-home-heatmap-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'make zge welcome container scrollable so real heatmap never clips on short windows',
    find: 'return t.jsx("div",{"data-theme-area":"welcome",className:S?"flex h-full overflow-auto":"flex h-full items-center justify-center",children:t.jsx("div",{className:M("animate-in-fade w-full min-w-0 px-4",S?"m-auto py-6 text-left":M("text-center",k?"space-y-3":"space-y-2")),',
    replace:
      '/*kitsune-home-scroll-v1*/return t.jsx("div",{"data-theme-area":"welcome",className:S?"flex h-full overflow-auto":"flex h-full overflow-y-auto",children:t.jsx("div",{className:M("animate-in-fade w-full min-w-0 px-4",S?"m-auto py-6 text-left":M("m-auto py-4 text-center",k?"space-y-3":"space-y-2")),',
    already: '/*kitsune-home-scroll-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'mount real-data HomeUsageHeatmap in zge() plain welcome branch',
    find: 't.jsxs(t.Fragment,{children:[t.jsx(qt,{brand:"jay",size:e?32:48,className:"mx-auto opacity-90"}),t.jsx("div",{className:M("max-w-[min(300px,100%)] mx-auto",k?"m-sub text-fg-4":"text-[13px] font-medium text-fg-3"),children:p("hub.welcomeTitle")}),t.jsx(sX,{dir:v,phone:k})]})',
    replace: '/*kitsune-home-heatmap-mount-v1*/t.jsx(kitsuneHomeHeatmapWrap,{compact:e,phone:k,workdir:v})',
    already: '/*kitsune-home-heatmap-mount-v1*/',
  });

  // Usage stats HUD: turn==session labeling, live t/s real usage, friendly context-breakdown error.
  s = patchUsageStatsRenderer(s, f, { patchOnce, stats });

  return s;
});

// ---------------------------------------------------------------------------
// 4. Patch index-Y0VoBNNF.css (append Option A+ v5 composer footer HUD styles)
// ---------------------------------------------------------------------------
const CSS_MARKER = '/* === Kitsune Composer Footer UI (patch-ui v5) === */';
const CSS_BLOCK = `
${CSS_MARKER}
.kitsune-ctx-orange{color:#f97316}
@keyframes kitsune-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.45;transform:scale(.82)}}
[data-tour="composer"]>.transcript-col:has(.kitsune-composer-footer){padding-bottom:16px}
.kitsune-composer-footer{margin-top:8px;display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:26px;min-width:0}
.kitsune-foot-left{display:flex;align-items:center;gap:6px;min-width:0;flex:1 1 auto}
.kitsune-foot-right{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex:0 0 auto}
.kitsune-foot-left>[data-tooltip-anchor],.kitsune-foot-right>[data-tooltip-anchor]{display:inline-flex;align-items:center;flex-shrink:0}
.kitsune-foot-left>[data-composer="workspace-readout"]{height:24px;padding:0;gap:6px;min-width:0}
.kitsune-foot-left [data-composer-workspace-open],.kitsune-foot-left [data-composer="session-checkouts"]>button,.kitsune-foot-left [data-composer-btn="workspace"],.kitsune-foot-left [data-composer-btn="checkout"]{margin:0;height:24px;min-height:24px;border-radius:6px;border:1px solid var(--edge-default);background:color-mix(in oklab,var(--th-control-bg) 62%,transparent);padding:0 7px;font-size:11px;line-height:1;transition:border-color .15s ease,background-color .15s ease,color .15s ease}
.kitsune-foot-left [data-composer-workspace-open]:hover,.kitsune-foot-left [data-composer="session-checkouts"]>button:hover,.kitsune-foot-left [data-composer-btn="workspace"]:hover,.kitsune-foot-left [data-composer-btn="checkout"]:hover{border-color:var(--edge-strong);background:var(--layer-hover);color:var(--th-fg-2)}
.kitsune-foot-left [data-composer="session-checkouts"]{gap:6px}
.kitsune-foot-left [data-composer="session-checkouts"]>span[aria-hidden="true"]:first-child{display:none}
.kitsune-foot-left>div.relative{height:24px}
.kitsune-pill{display:inline-flex;align-items:center;height:24px;border-radius:6px;border:1px solid var(--edge-default);background:color-mix(in oklab,var(--th-control-bg) 62%,transparent);color:var(--th-fg-3);font-size:11px;line-height:1;padding:0;margin:0;cursor:pointer;user-select:none;flex-shrink:0;transition:border-color .15s ease,background-color .15s ease,color .15s ease}
.kitsune-pill:hover{border-color:var(--edge-strong);background:var(--layer-hover);color:var(--th-fg-2)}
.kitsune-pill:focus-visible{outline:none;box-shadow:0 0 0 2px var(--focus-ring)}
.kitsune-left-quota{padding:0 7px;gap:6px}
.kitsune-left-quota.is-warn{border-color:var(--th-badge-warn-border);background:var(--th-badge-warn-bg)}
.kitsune-left-quota.is-err{border-color:var(--th-badge-err-border);background:var(--th-badge-err-bg)}
.kitsune-lq-win{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.kitsune-lq-tag{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:10.5px;color:var(--th-fg-4)}
.kitsune-lq-pct{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--th-ok)}
.kitsune-lq-pct.is-warn{color:var(--th-warn)}
.kitsune-lq-pct.is-err{color:var(--th-err)}
.kitsune-lq-track{display:inline-block;width:22px;height:3.5px;border-radius:999px;background:color-mix(in oklab,var(--th-fg-4) 22%,transparent);overflow:hidden;flex-shrink:0}
.kitsune-lq-fill{display:block;height:100%;border-radius:999px;transition:width .2s ease}
.kitsune-lq-fill.is-ok{background:var(--th-ok)}
.kitsune-lq-fill.is-warn{background:var(--th-warn)}
.kitsune-lq-fill.is-err{background:var(--th-err)}
.kitsune-lq-dot{display:none;width:5px;height:5px;border-radius:999px;flex-shrink:0;background:var(--th-ok)}
.kitsune-lq-dot.is-warn{background:var(--th-warn)}
.kitsune-lq-dot.is-err{background:var(--th-err)}
.kitsune-lq-sep{width:1px;height:11px;background:var(--edge-subtle);flex-shrink:0}
.kitsune-hud-capsule{overflow:hidden}
.kitsune-hud-seg{display:inline-flex;align-items:center;gap:4px;height:100%;padding:0 7px;white-space:nowrap;font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-variant-numeric:tabular-nums;font-size:11px}
.kitsune-hud-seg+.kitsune-hud-seg{border-left:1px solid var(--edge-subtle)}
.kitsune-hud-val{font-weight:600;color:var(--th-fg-2)}
.kitsune-hud-unit,.kitsune-hud-lbl{font-family:var(--font-sans,system-ui,sans-serif);font-size:10.5px;font-weight:400;color:var(--th-fg-4)}
.kitsune-hud-unit{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace)}
.kitsune-bolt-ic{color:var(--th-info);flex-shrink:0}
.kitsune-live-dot{width:6px;height:6px;border-radius:999px;background:var(--th-ok);box-shadow:0 0 0 2px color-mix(in oklab,var(--th-ok) 24%,transparent);animation:kitsune-pulse 1.4s ease-in-out infinite;flex-shrink:0}
.kitsune-hud-seg.is-ctx.is-tier-warn{background:var(--th-badge-warn-bg)}
.kitsune-hud-seg.is-ctx.is-tier-orange{background:color-mix(in oklab,#f97316 14%,transparent)}
.kitsune-hud-seg.is-ctx.is-tier-err{background:var(--th-badge-err-bg)}
.kitsune-pop-card{border-radius:10px}
.kitsune-pop-title{font-size:12.5px;font-weight:600;line-height:1.25;color:var(--th-fg)}
.kitsune-qpop{display:flex;flex-direction:column;font-size:11.5px;color:var(--th-fg-3)}
.kitsune-qpop-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px 9px;border-bottom:1px solid var(--edge-subtle)}
.kitsune-qpop-title-grp{display:flex;align-items:center;gap:6px;min-width:0}
.kitsune-plan-badge{display:inline-flex;align-items:center;padding:1px 5px;border-radius:4px;border:1px solid transparent;font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:9.5px;font-weight:700;letter-spacing:.04em;line-height:14px;text-transform:uppercase;white-space:nowrap}
.kitsune-plan-badge.is-ultra{color:var(--th-badge-accent-text);background:var(--th-badge-accent-bg);border-color:var(--th-badge-accent-border)}
.kitsune-plan-badge.is-pro{color:var(--th-badge-info-text);background:var(--th-badge-info-bg);border-color:var(--th-badge-info-border)}
.kitsune-plan-badge.is-max{color:var(--th-badge-warn-text);background:var(--th-badge-warn-bg);border-color:var(--th-badge-warn-border)}
.kitsune-plan-badge.is-free,.kitsune-plan-badge.is-other{color:var(--th-badge-muted-text);background:var(--th-badge-muted-bg);border-color:var(--th-badge-muted-border)}
.kitsune-qpop-acct{max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:2px 7px;border-radius:999px;border:1px solid var(--edge-subtle);background:color-mix(in oklab,var(--th-control-bg) 52%,transparent);font-size:10px;line-height:1.3;color:var(--th-fg-4)}
.kitsune-qpop-body{display:flex;flex-direction:column;gap:11px;padding:10px 12px}
.kitsune-qpop-win{display:flex;flex-direction:column;gap:5px}
.kitsune-qpop-wrow{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
.kitsune-qpop-wname{font-size:11.5px;font-weight:500;color:var(--th-fg-2)}
.kitsune-qpop-wrem{display:inline-flex;align-items:baseline;gap:4px}
.kitsune-qpop-wrem-lbl{font-size:10.5px;color:var(--th-fg-4)}
.kitsune-qpop-wrem-val{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-variant-numeric:tabular-nums;font-size:12px;font-weight:600;color:var(--th-ok)}
.kitsune-qpop-wrem-val.is-warn{color:var(--th-warn)}
.kitsune-qpop-wrem-val.is-err{color:var(--th-err)}
.kitsune-qpop-track{width:100%;height:5px;border-radius:999px;background:color-mix(in oklab,var(--th-fg-4) 18%,transparent);overflow:hidden}
.kitsune-qpop-fill{height:100%;border-radius:999px;transition:width .2s ease}
.kitsune-qpop-fill.is-ok{background:var(--th-ok)}
.kitsune-qpop-fill.is-warn{background:var(--th-warn)}
.kitsune-qpop-fill.is-err{background:var(--th-err)}
.kitsune-qpop-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-variant-numeric:tabular-nums;font-size:10px;color:var(--th-fg-5)}
.kitsune-qpop-warn{padding:6px 8px;border-radius:6px;border:1px solid var(--th-badge-err-border);background:var(--th-badge-err-bg);color:var(--th-badge-err-text);font-size:10.5px;line-height:1.35}
.kitsune-qpop-foot{display:flex;align-items:center;justify-content:space-between;width:100%;padding:8px 12px;border:none;border-top:1px solid var(--edge-subtle);background:transparent;color:var(--th-fg-4);font-size:11px;cursor:pointer;transition:background-color .15s ease,color .15s ease}
.kitsune-qpop-foot:hover{background:var(--layer-hover);color:var(--th-fg-2)}
.kitsune-qpop-foot-l{display:inline-flex;align-items:center;gap:6px}
.kitsune-qpop-chev{font-size:13px;line-height:1;color:var(--th-fg-5)}
.kitsune-hpop{display:flex;flex-direction:column;min-height:0;overflow-y:auto;font-size:11.5px;color:var(--th-fg-3)}
.kitsune-hpop-hd{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 13px 9px;border-bottom:1px solid var(--edge-subtle)}
.kitsune-hpop-hd-l{min-width:0;flex:1}
.kitsune-hpop-sub{margin-top:2px;font-size:10.5px;color:var(--th-fg-5);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kitsune-hpop-compact{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border-radius:6px;border:1px solid var(--edge-default);background:color-mix(in oklab,var(--th-control-bg) 68%,transparent);color:var(--th-fg-2);font-size:11px;font-weight:500;cursor:pointer;flex-shrink:0;transition:border-color .15s ease,background-color .15s ease}
.kitsune-hpop-compact:hover:not(:disabled){border-color:var(--edge-strong);background:var(--layer-hover);color:var(--th-fg)}
.kitsune-hpop-compact:disabled{opacity:.55;cursor:default}
.kitsune-hpop-sec{display:flex;flex-direction:column;gap:7px;padding:10px 13px;border-bottom:1px solid var(--edge-subtle)}
.kitsune-hpop-sec:last-child{border-bottom:none}
.kitsune-hpop-ctx-top{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
.kitsune-hpop-ctx-tok{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-variant-numeric:tabular-nums;font-size:13.5px;color:var(--th-fg)}
.kitsune-hpop-ctx-win{font-size:12px;font-weight:400;color:var(--th-fg-5)}
.kitsune-hpop-ctx-num{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-variant-numeric:tabular-nums;font-size:13px;font-weight:600}
.kitsune-hpop-bar{position:relative;padding:2px 0}
.kitsune-hpop-track{width:100%;height:6px;border-radius:999px;background:color-mix(in oklab,var(--th-fg-4) 18%,transparent);overflow:hidden}
.kitsune-hpop-fill{height:100%;border-radius:999px;transition:width .2s ease}
.kitsune-hpop-tick{position:absolute;top:0;bottom:0;width:1.5px;border-radius:1px;background:var(--th-err);opacity:.7;pointer-events:none}
.kitsune-hpop-ctx-bot{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:10.5px;color:var(--th-fg-5)}
.kitsune-use{gap:6px}
.kitsune-use-row{display:grid;grid-template-columns:minmax(0,1fr) 76px 76px;align-items:center;column-gap:10px;font-size:11.5px;line-height:1.3;color:var(--th-fg-3)}
.kitsune-use-row>span+span{text-align:right}
.kitsune-use-row.is-head{font-size:10.5px;color:var(--th-fg-5)}
.kitsune-use-lbl{display:inline-flex;align-items:center;gap:6px;min-width:0;white-space:nowrap}
.kitsune-use-num{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-variant-numeric:tabular-nums;font-weight:500;color:var(--th-fg-2);white-space:nowrap}
.kitsune-use-num.is-empty{color:var(--th-fg-5)}
.kitsune-use-row.is-total .kitsune-use-lbl{font-weight:600;color:var(--th-fg)}
.kitsune-use-row.is-total .kitsune-use-num{font-size:14px;font-weight:600;color:var(--th-fg)}
.kitsune-use-row.is-sub{font-size:10.5px;color:var(--th-fg-5)}
.kitsune-use-row.is-sub .kitsune-use-lbl{padding-left:12px}
.kitsune-use-row.is-sub .kitsune-use-num{color:var(--th-fg-4)}
.kitsune-use-row.is-rule{margin-top:2px;padding-top:7px;border-top:1px solid var(--edge-subtle)}
.kitsune-cache-bar{display:flex;gap:2px;height:5px;width:100%;margin:1px 0 3px;border-radius:999px;overflow:hidden;background:color-mix(in oklab,var(--th-fg-4) 14%,transparent)}
.kitsune-cb{min-width:3px;border-radius:999px}
.kitsune-cb.is-ok{background:var(--th-ok)}
.kitsune-cb.is-info{background:var(--th-info)}
.kitsune-cb.is-muted{background:var(--th-fg-5)}
.kitsune-cb.is-accent{background:var(--th-accent)}
.kitsune-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.kitsune-stat{display:flex;flex-direction:column;gap:3px;min-width:0}
.kitsune-stat-lbl,.kitsune-stat-sub{font-size:10.5px;color:var(--th-fg-5);white-space:nowrap}
.kitsune-stat-val{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-variant-numeric:tabular-nums;font-size:13.5px;font-weight:600;line-height:1.2;color:var(--th-fg);white-space:nowrap}
.kitsune-stat-val small{margin-left:3px;font-size:10px;font-weight:400;color:var(--th-fg-5)}
.kitsune-stat-val.is-ok{color:var(--th-ok)}
.kitsune-stat-val.is-warn{color:var(--th-warn)}
.kitsune-stat-val.is-err{color:var(--th-err)}
.kitsune-hpop-ctx-bot strong{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-variant-numeric:tabular-nums;font-weight:600;color:var(--th-fg-2)}
.kitsune-txt-warn{color:var(--th-warn)}
.kitsune-dot{width:6px;height:6px;border-radius:999px;flex-shrink:0}
.kitsune-dot.is-ok{background:var(--th-ok)}
.kitsune-dot.is-info{background:var(--th-info)}
.kitsune-dot.is-muted{background:var(--th-fg-5)}
.kitsune-dot.is-accent{background:var(--th-accent)}
.kitsune-hpop-bd{display:flex;flex-direction:column}
.kitsune-hpop-bd-btn{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:8px 13px;border:none;background:transparent;color:var(--th-fg-4);font-size:11px;text-align:left;cursor:pointer;transition:background-color .15s ease,color .15s ease}
.kitsune-hpop-bd-btn:hover{background:var(--layer-hover);color:var(--th-fg-2)}
.kitsune-hpop-bd-msg{padding:8px 13px;font-size:11px;color:var(--th-fg-4)}
.kitsune-hpop-bd-err{display:flex;align-items:center;gap:8px;padding:8px 13px;font-size:11px;color:var(--th-err)}
.kitsune-hpop-bd-panel{padding:8px 13px 10px}
.kitsune-hpop-bd-act{padding:2px 6px;border-radius:4px;border:none;background:transparent;color:var(--th-fg-3);font-size:11px;cursor:pointer}
.kitsune-hpop-bd-act:hover:not(:disabled){background:var(--layer-hover);color:var(--th-fg)}
.kitsune-hpop-bd-act:disabled{opacity:.55;cursor:default}
@container session-pane (max-width:1039px){
.kitsune-lq-track{display:none}
.kitsune-hud-lbl{display:none}
.kitsune-foot-left [data-composer-workspace-open] span.truncate{max-width:110px}
}
@container session-pane (max-width:759px){
.kitsune-lq-win:not(.is-tightest),.kitsune-lq-sep{display:none}
.kitsune-lq-dot{display:inline-block}
.kitsune-hud-seg.is-cache,.kitsune-hud-unit{display:none}
.kitsune-foot-left [data-composer-workspace-open] span.truncate{max-width:84px}
}
@container session-pane (max-width:539px){
.kitsune-hud-seg.is-speed,.kitsune-hud-seg.is-cache{display:none}
.kitsune-hud-seg.is-ctx{border-left:none}
.kitsune-lq-tag{display:none}
}
.lite-quota-cell:not(.is-full){padding:8px 9px}
.lite-quota-foot.is-split{gap:4px;font-variant-numeric:tabular-nums;margin-top:1px}
.lite-quota-cd{font-size:10px;line-height:1.2;color:var(--th-fg-4);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.lite-quota-clock{font-size:10px;line-height:1.2;color:var(--th-fg-3);font-weight:500;white-space:nowrap;flex-shrink:0;margin-left:auto}
.lite-quota-reset{font-variant-numeric:tabular-nums}
:root{--kitsune-titlebar-h:env(titlebar-area-height,0px)}
html[data-os="win"] body>:is([data-modal-viewport],[data-spaces-dialog],[data-table-viewer="desk"],[data-visual-viewer],[data-chat-dl-viewer],.fixed.inset-0:has(>[role="dialog"]),.fixed.inset-0:has(>[role="alertdialog"])){padding-top:max(16px,calc(var(--kitsune-titlebar-h) + 10px))!important;padding-bottom:max(16px,0px)}
html[data-os="win"] body>:is([data-modal-viewport],[data-spaces-dialog],[data-table-viewer="desk"],[data-visual-viewer],[data-chat-dl-viewer],.fixed.inset-0:has(>[role="dialog"]),.fixed.inset-0:has(>[role="alertdialog"]))>:is([role="dialog"],[role="alertdialog"]){max-height:calc(100vh - var(--kitsune-titlebar-h) - 26px)!important}
html[data-os="win"] body>:is([data-vault-panel],[data-card-compare]){padding-top:var(--kitsune-titlebar-h)!important}
[data-composer-approval]{display:inline-flex!important;align-items:center}
.kitsune-perm-popover{width:196px;max-width:calc(100vw - 24px)}
.kitsune-perm-list{max-height:min(320px,calc(100vh - 140px));overflow-y:auto}
.kitsune-perm-pill{font-size:11.5px;font-weight:500;color:var(--th-fg-3)}
.kitsune-perm-pill:hover{background:var(--panel-hover,var(--layer-hover))}
.kitsune-perm-pill.is-plan,.kitsune-perm-route.is-plan{color:var(--th-ok)}
.kitsune-perm-pill.is-auto,.kitsune-perm-route.is-auto{color:var(--th-info)}
.kitsune-perm-pill.is-edit,.kitsune-perm-route.is-edit{color:var(--th-warn)}
.kitsune-perm-pill.is-workspace,.kitsune-perm-route.is-workspace{color:var(--th-act,#f97316)}
.kitsune-perm-pill.is-full,.kitsune-perm-route.is-full{color:var(--th-err)}
.kitsune-perm-pill.is-full:hover{background:color-mix(in oklab,var(--th-err) 12%,transparent)}
.kitsune-perm-opt{display:flex;align-items:center;gap:8px;width:100%;padding:6px 8px;border:none;border-radius:8px;background:transparent;cursor:pointer;transition:background-color .14s ease}
.kitsune-perm-opt:hover:not(:disabled){background:var(--layer-hover)}
.kitsune-perm-opt.is-active{background:color-mix(in oklab,var(--brand-cta) 10%,transparent)}
.kitsune-perm-opt.is-full.is-active{background:color-mix(in oklab,var(--th-err) 12%,transparent)}
.kitsune-perm-opt-ic{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:6px;flex-shrink:0;color:var(--th-fg-3);background:color-mix(in oklab,var(--th-control-bg) 70%,transparent)}
.kitsune-perm-opt.is-plan .kitsune-perm-opt-ic{color:var(--th-ok);background:color-mix(in oklab,var(--th-ok) 14%,transparent)}
.kitsune-perm-opt.is-auto .kitsune-perm-opt-ic{color:var(--th-info);background:color-mix(in oklab,var(--th-info) 14%,transparent)}
.kitsune-perm-opt.is-edit .kitsune-perm-opt-ic{color:var(--th-warn);background:color-mix(in oklab,var(--th-warn) 14%,transparent)}
.kitsune-perm-opt.is-workspace .kitsune-perm-opt-ic{color:var(--th-act,#f97316);background:color-mix(in oklab,var(--th-act,#f97316) 14%,transparent)}
.kitsune-perm-opt.is-full .kitsune-perm-opt-ic{color:var(--th-err);background:color-mix(in oklab,var(--th-err) 15%,transparent)}
.kitsune-perm-opt.is-full .kitsune-perm-opt-title{color:var(--th-err)}
@container session-pane (max-width:419px){[data-composer-approval] .kitsune-perm-lbl{display:none}}
`;

const worklogCss = readWorklogCss();
const extrasCss = readExtrasCss();
const v4DesignCss = buildV4DesignCss();

editRendererFile('assets/index-Y0VoBNNF.css', (s) => {
  const withoutBlocks = stripV4CssBlock(stripWorklogCssBlock(stripExtrasCssBlock(s)));
  let prevIdx = -1;
  for (const prevMarker of [
    CSS_MARKER,
    '/* === Kitsune Composer Footer UI (patch-ui v4) === */',
    '/* === Kitsune Composer Footer UI (patch-ui v3) === */',
    '/* === Kitsune Composer Footer UI (patch-ui v2) === */',
    '/* === Kitsune Composer Footer UI (patch-ui) === */',
  ]) {
    const idx = withoutBlocks.indexOf(prevMarker);
    if (idx !== -1) {
      prevIdx = idx;
      break;
    }
  }
  const baseRaw = prevIdx !== -1 ? withoutBlocks.slice(0, prevIdx).trimEnd() : withoutBlocks.trimEnd();
  const base = patchOnce(baseRaw, 'assets/index-Y0VoBNNF.css', {
    label: 'delete .mx-col-space CSS and tighten .mx-col-head bottom margin',
    find: '.mx-col-head{flex-shrink:0;align-items:center;gap:8px;height:44px;margin:8px 0 20px;padding:0 10px 0 20px;display:flex;position:relative}.mx-col-space{white-space:nowrap;min-width:0;display:flex;position:absolute;top:38px;left:20px;right:14px;overflow:hidden}',
    replace:
      '.mx-col-head{flex-shrink:0;align-items:center;gap:8px;height:44px;margin:8px 0 8px;padding:0 10px 0 20px;display:flex;position:relative}',
    already:
      '.mx-col-head{flex-shrink:0;align-items:center;gap:8px;height:44px;margin:8px 0 8px;padding:0 10px 0 20px;display:flex;position:relative}',
  });
  const withFooter = base + '\n' + CSS_BLOCK;
  const withWorklog = spliceWorklogCss(withFooter, worklogCss);
  const withExtras = spliceExtrasCss(withWorklog, extrasCss);
  const next = spliceV4Css(withExtras, v4DesignCss);
  if (next === s) {
    stats.already += 1;
    return s;
  }
  stats.applied += 1;
  return next;
});

// ---------------------------------------------------------------------------
// 4b. Kitsune V4 Settings Explanatory Copy Removal & Provider baseURL hiding
// ---------------------------------------------------------------------------
editRendererFile('assets/locked-section-Dwrh7pYh.js', (s, f) =>
  patchV4LockedSection(s, f, { patchOnce, stats }),
);
editRendererFile('assets/triage-pending-lCQ0IVcJ.js', (s, f) =>
  patchV4TriagePending(s, f, { patchOnce, stats }),
);
editRendererFile(
  'assets/index-BcOibvcg.js',
  (s, f) => patchV4IndexJa(s, f, { patchOnce, stats }),
  { optionalInSandbox: true },
);
editRendererFile('assets/back-link-CjrrYOzb.js', (s, f) =>
  patchV4BackLink(s, f, { patchOnce, stats }),
);
editRendererFile(
  'assets/file-shell-CW3wt3fQ.js',
  (s, f) => patchV4AppearanceNotes(s, f, { stats }),
  { optionalInSandbox: true },
);
editRendererFile(
  'assets/i18n-ja-gfgBqKsF.js',
  (s, f) => patchV4AppearanceNotes(s, f, { stats }),
  { optionalInSandbox: true },
);
editRendererFile(
  'assets/settings-modal-CejBoFnQ.js',
  (s, f) => patchV4SettingsModal(s, f, { patchOnce }),
  { optionalInSandbox: true },
);
editRendererFile(
  'assets/x-Ct5o8Icf.js',
  (s, f) => patchV4PhosphorLucide(s, f, root, { stats }),
  { optionalInSandbox: true },
);
editRendererFile(
  'assets/triage-live-board-DcMj1ZyG.js',
  (s, f) => patchV4TriageLiveBoard(s, f, root, { patchOnce }),
  { optionalInSandbox: true },
);
editRendererFile(
  'index.html',
  (s, f) => patchV4IndexHtml(s, f, { patchOnce }),
  { optionalInSandbox: true },
);

// ---------------------------------------------------------------------------
// 5. Refresh vendor/renderer/integrity.json and vendor/manifest.json
//    Upserts worklog-ui.js & kitsune-extras-ui.js and hashes modified files.
// ---------------------------------------------------------------------------
if (verifyAll || changedFiles.size > 0 || upsertRendererFiles.length > 0) {
  const { integrityUpdated, manifestUpdated } = refreshRendererManifests({
    vendorDir,
    changedRendererFiles: [...changedFiles],
    upsertRendererFiles,
    verifyAll,
  });
  if (integrityUpdated > 0) {
    console.log(`[patch-ui] updated integrity.json (${integrityUpdated} entries refreshed)`);
  }
  if (manifestUpdated > 0) {
    console.log(`[patch-ui] updated manifest.json (${manifestUpdated} entries refreshed)`);
  }
}

console.log(
  `[patch-ui] done: filesChanged=${stats.filesChanged}, applied=${stats.applied}, already=${stats.already}`,
);
