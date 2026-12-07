// Idempotent UI upgrade script for Kitsune workbench renderer.
// Applies:
//   A. Composer footer layout (v4):
//      1. Context indicator -> right-aligned circular ring + percentage with 4-tier color rules
//         (<50% green, 50-75% yellow, 75-85% orange, >85% red), keeping compact popover intact.
//      2. Cache hit rate & output speed stats centered in the composer footer bar with live refresh.
//      3. Right-side icon-rail account quota display ([data-rail-tool="quota"]) removed.
//      4. Left-side current account REMAINING quota placed next to the workspace/folder selector.
//   B. Work Log (工作日志) module replacement for the legacy "事项" (`items`) tab:
//      1. Replaces `m.tab.items`, `m.tab.itemsBar`, `chat.tab.items` i18n labels (zh/en/ja).
//      2. Swaps left-rail icon to `book-open` (`Vw` / `P7`) and clears legacy item badges.
//      3. Lazy-mounts `WorklogSidebar` in `reading-zoom-qwdZ1T5c.js` (`b$`) and `WorklogStage`
//         in `desktop-app-CxaLn7oG.js` (`HR`) from `./worklog-ui.js` (deduped against React 19).
//      4. Builds `worklog-ui.js` (when `src/worklog/index.tsx` exists), injects marker-bounded
//         `src/worklog/worklog.css` into `index-Y0VoBNNF.css`, and upserts `worklog-ui.js` into
//         `vendor/renderer/integrity.json` and `vendor/manifest.json`.
//
// Safe to run repeatedly (`node scripts/patch-ui.mjs` or `--verify`).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildWorklogUi,
  readWorklogCss,
  refreshWorklogManifests,
  spliceWorklogCss,
  stripWorklogCssBlock,
  WORKLOG_ENTRY,
  WORKLOG_UI_REL,
} from './build-worklog-ui.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendorDir = path.join(root, 'vendor');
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

function editRendererFile(relPath, fn) {
  const full = path.join(rendererDir, relPath);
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
// Custom helper components injected into back-link-CjrrYOzb.js
// ---------------------------------------------------------------------------
const INJECTED_HELPERS = [
  '/*kitsune-ui-v4*/',
  'const kitsuneDtFmt=new Map,kitsuneAccReq=new WeakMap,kitsuneUsageTs=new WeakMap;',
  'function kitsuneFmtDuration(secs){',
  'if(!Number.isFinite(secs)||secs<=0)return"";',
  'const mins=Math.max(1,Math.round(secs/60));',
  'if(mins<60)return`${mins}m`;',
  'const hrs=Math.floor(mins/60),rm=mins%60;',
  'if(hrs<24)return rm?`${hrs}h ${rm}m`:`${hrs}h`;',
  'const days=Math.floor(hrs/24),rh=hrs%24;',
  'return rh?`${days}d ${rh}h`:`${days}d`;',
  '}',
  'function kitsuneFmtResetAt(ms,zh,ja){',
  'if(!Number.isFinite(ms)||ms<=0)return"";',
  'const loc=zh?"zh-CN":ja?"ja-JP":"en-US";',
  'let fmt=kitsuneDtFmt.get(loc);',
  'if(!fmt){fmt=new Intl.DateTimeFormat(loc,{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:!1});kitsuneDtFmt.set(loc,fmt);}',
  'return fmt.format(ms);',
  '}',
  'const kitsuneLeftQuotaInner=d.memo(function kitsuneLeftQuotaInner({client:e,agent:n,model:s,t:a}){',
  'const r=fy(e),o=oe(k=>k.usage.find(y=>y.agent===n)??null),i=oe(k=>k.locale),l=i==="zh-CN",c=i==="ja";',
  'd.useEffect(()=>{if(!e||!n||r[n])return;let q=kitsuneAccReq.get(e);if(q&&q.has(n))return;try{e.post({type:"listAccounts"});if(!q){q=new Set;kitsuneAccReq.set(e,q);}q.add(n);}catch{}},[e,n,r]);',
  'const f=r[n]??null,m=f?.accounts?.find(k=>k.current)??f?.accounts?.[0]??null;',
  'const x=m?.usage?.ok?m.usage:o?.ok?o:f?.defaultUsage?.ok?f.defaultUsage:null;',
  'const b=d.useMemo(()=>{',
  'if(!x?.ok)return[];',
  'const k=vA(x,s??null),raw=k?[k.short,k.long].filter(Boolean):(x.windows??[]).filter(y=>y&&y.usedPercent!=null&&y.label!=="Extra").slice(0,2);',
  'if(!raw.length)return[];',
  'const cap=x.capturedAt?Date.parse(x.capturedAt):NaN;',
  'let anc=Number.isFinite(cap)&&cap>0?cap:kitsuneUsageTs.get(x);',
  'if(anc==null){anc=Date.now();kitsuneUsageTs.set(x,anc);}',
  'return raw.map(w=>{',
  'const rms=w.resetAt?Date.parse(w.resetAt):NaN;',
  'const hasAt=Number.isFinite(rms)&&rms>0;',
  'const ras=typeof w.resetAfterSeconds=="number"&&Number.isFinite(w.resetAfterSeconds)&&w.resetAfterSeconds>0?w.resetAfterSeconds:null;',
  'const ems=hasAt?rms:ras!=null?anc+ras*1e3:NaN;',
  'return{w,hasAt,rms:hasAt?rms:NaN,ems};',
  '});',
  '},[x,s]);',
  'const hasWin=b.length>0;',
  'const[u,p]=d.useState(()=>Date.now());',
  'd.useEffect(()=>{if(!hasWin)return;p(Date.now());const k=setInterval(()=>p(Date.now()),6e4);return()=>clearInterval(k)},[hasWin]);',
  'if(!hasWin)return null;',
  'const v=m?cc(m):Nt(n)?.label||n;',
  'return t.jsx("button",{type:"button","data-composer-left-quota":n,className:"kitsune-left-quota",onClick:k=>{k.stopPropagation(),St("settings.open","agents")},children:b.map((item,y)=>{',
  'const k=item.w,ems=item.ems,j=Number.isFinite(ems)&&ems>0&&ems<=u;',
  'const R=j?0:Math.max(0,Math.min(100,Number(k.usedPercent)||0));',
  'const N=Math.max(0,Math.min(100,Math.round((100-R)*10)/10));',
  'const S=Number.isInteger(N)?`${N}%`:`${N.toFixed(1)}%`;',
  'const A=N<=15?"err":N<=35?"warn":"ok";',
  'const secs=Number.isFinite(ems)&&ems>u?Math.round((ems-u)/1e3):null;',
  'const cd=secs!=null&&secs>0?kitsuneFmtDuration(secs):"";',
  'const E=cd||k.label||"";',
  'const I=[k.label?tJ(k.label,a):"",k.detail||""].filter(Boolean).join(" ");',
  'const T=item.hasAt&&item.rms>u?kitsuneFmtResetAt(item.rms,l,c):"";',
  'const $=l?`${v}${I?" · "+I:""} · 剩余 ${S}${T?" · "+T+" 重置":cd?" · "+cd+" 后重置":""}`:c?`${v}${I?" · "+I:""} · 残り ${S}${T?" · "+T+" リセット":cd?" · "+cd:""}`:`${v}${I?" · "+I:""} · ${S} remaining${T?" · resets "+T:cd?" · resets in "+cd:""}`;',
  'return t.jsxs("span",{className:"kitsune-lq-cell","data-quota-rem":A,"data-quota-win":k.label||String(y),title:$,children:[',
  't.jsx("span",{className:`kitsune-lq-pct is-${A}`,children:S}),',
  't.jsx("span",{className:"kitsune-lq-track","aria-hidden":"true",children:t.jsx("span",{className:`kitsune-lq-fill is-${A}`,style:{width:`${N}%`}})}),',
  't.jsx("span",{className:"kitsune-lq-reset",children:E})',
  ']},`${k.label||y}-${y}`);',
  '})});',
  '});',
  'const kitsuneLeftQuota=d.memo(function kitsuneLeftQuota({agent:e,model:n,t:s}){',
  'const a=ir()?.client??null;',
  'return a&&e?t.jsx(kitsuneLeftQuotaInner,{client:a,agent:e,model:n,t:s}):null;',
  '});',
  'const kitsuneComposerStats=d.memo(function kitsuneComposerStats({gauge:e,busy:n,sessionKey:s,t:a}){',
  'const[r,o]=d.useState(null);',
  'const q=oe(k=>k.locale),zh=q==="zh-CN",ja=q==="ja";',
  'const i=e?.speed?.load??null,l=e?.usedTokens??0,c=e?.cache?.read??-1,u=e?.cache?.fresh??-1;',
  'const seqRef=d.useRef(0);',
  'const stRef=d.useRef({key:void 0,load:null,busy:void 0,lastAt:0,timer:null,switched:!0});',
  'd.useEffect(()=>()=>{seqRef.current+=1;if(stRef.current.timer){clearTimeout(stRef.current.timer);stRef.current.timer=null;}},[]);',
  'd.useEffect(()=>{',
  'const st=stRef.current;',
  'const keyChanged=st.key!==s,loadChanged=st.load!==i,wasBusy=st.busy;',
  'st.key=s;st.load=i;st.busy=n;',
  'if(!i){seqRef.current+=1;if(st.timer){clearTimeout(st.timer);st.timer=null;}st.lastAt=0;st.switched=!0;o(null);return;}',
  'const fire=clearNonKnown=>{',
  'st.timer=null;',
  'st.lastAt=Date.now();',
  'const req=++seqRef.current;',
  'i().then(f=>{',
  'if(seqRef.current!==req)return;',
  'if(f&&f.state==="known"){st.switched=!1;o(f);}',
  'else if(clearNonKnown||st.switched||(f&&f.state==="none")){o(null);}',
  '},()=>{',
  'if(seqRef.current!==req)return;',
  'if(clearNonKnown||st.switched)o(null);',
  '});',
  '};',
  'if(keyChanged){',
  'seqRef.current+=1;',
  'if(st.timer){clearTimeout(st.timer);st.timer=null;}',
  'st.lastAt=0;st.switched=!0;o(null);',
  'st.timer=setTimeout(()=>fire(!0),400);',
  'return;',
  '}',
  'if(loadChanged){',
  'seqRef.current+=1;',
  'if(st.timer){clearTimeout(st.timer);st.timer=null;}',
  'st.timer=setTimeout(()=>fire(st.switched),400);',
  'return;',
  '}',
  'if(n){',
  'if(st.timer)return;',
  'const rem=wasBusy===!0?2500-(Date.now()-st.lastAt):2500;',
  'st.timer=setTimeout(()=>fire(!1),rem>0?rem:2500);',
  'return;',
  '}',
  'if(st.timer){clearTimeout(st.timer);st.timer=null;}',
  'st.timer=setTimeout(()=>fire(wasBusy===!0?!1:st.switched),400);',
  '},[i,s,n,l,c,u]);',
  'const p=e&&!e.compacted&&e.cache?e.cache:null;',
  'const h=r&&r.state==="known"?r:null;',
  'if(!p&&!h)return t.jsx("div",{className:"kitsune-composer-stats","data-composer-stats":""});',
  'const f=p?`${a("hub.contextCacheHit")} ${u6(p.hitPercent)} · ${a("hub.contextCacheRead")} ${Ts(p.read)}${p.write!=null&&p.write>0?` · ${a("hub.contextCacheWrite")} ${Ts(p.write)}`:""} · ${a("hub.contextCacheFresh")} ${Ts(p.fresh)}\\n${a("hub.contextCacheHint")}`:"";',
  'const m=h?`${a("hub.contextSpeedLatest")} ${y4(h.latest)} ${a("hub.contextSpeedUnit")} · ${a("hub.contextSpeedAverage")} ${y4(h.average)}\\n${a("hub.contextSpeedHint")}`:"";',
  'const tip=[f,m].filter(Boolean).join("\\n")||void 0;',
  'const spLbl=zh?"输出":ja?"出力":"Output",avgLbl=zh?"均值":ja?"平均":"avg";',
  'const segs=[];',
  'if(p){',
  'if(p.hitPercent!=null)segs.push(t.jsxs("span",{className:"kitsune-cs-item","data-composer-cache":"",title:f||void 0,children:[t.jsx("span",{className:"kitsune-cs-lbl",children:a("hub.contextCacheHit")})," ",t.jsx("span",{className:"kitsune-cs-val",children:u6(p.hitPercent)})]},"hit"));',
  'if(p.read!=null)segs.push(t.jsxs("span",{className:"kitsune-cs-sub",title:f||void 0,children:[a("hub.contextCacheRead")," ",t.jsx("span",{className:"kitsune-cs-num",children:Ts(p.read)})]},"read"));',
  'if(p.write!=null&&p.write>0)segs.push(t.jsxs("span",{className:"kitsune-cs-sub",title:f||void 0,children:[a("hub.contextCacheWrite")," ",t.jsx("span",{className:"kitsune-cs-num",children:Ts(p.write)})]},"write"));',
  'if(p.fresh!=null)segs.push(t.jsxs("span",{className:"kitsune-cs-sub",title:f||void 0,children:[a("hub.contextCacheFresh")," ",t.jsx("span",{className:"kitsune-cs-num",children:Ts(p.fresh)})]},"fresh"));',
  '}',
  'if(h){',
  'if(h.latest!=null)segs.push(t.jsxs("span",{className:"kitsune-cs-item","data-composer-speed":"",title:m||void 0,children:[t.jsx("span",{className:"kitsune-cs-lbl",children:spLbl})," ",t.jsxs("span",{className:"kitsune-cs-val",children:[y4(h.latest)," ",a("hub.contextSpeedUnit")]})]},"spd"));',
  'if(h.average!=null)segs.push(t.jsxs("span",{className:"kitsune-cs-sub",title:m||void 0,children:[avgLbl," ",t.jsx("span",{className:"kitsune-cs-num",children:y4(h.average)})]},"avg"));',
  '}',
  'if(!segs.length)return t.jsx("div",{className:"kitsune-composer-stats","data-composer-stats":""});',
  'const kids=[];',
  'for(let idx=0;idx<segs.length;idx++){if(idx>0)kids.push(t.jsx("span",{className:"kitsune-cs-sep","aria-hidden":"true",children:" · "},`sep-${idx}`));kids.push(segs[idx]);}',
  'return t.jsx("div",{className:"kitsune-composer-stats","data-composer-stats":"",title:tip,children:t.jsx("div",{className:"kitsune-cs-line",children:kids})});',
  '});',
].join('');

// ---------------------------------------------------------------------------
// 0. Build Work Log UI ESM bundle (vendor/renderer/assets/worklog-ui.js)
// ---------------------------------------------------------------------------
const upsertRendererFiles = [];
if (fs.existsSync(WORKLOG_ENTRY)) {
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

// ---------------------------------------------------------------------------
// 1. Patch triage-pending-lCQ0IVcJ.js (ATs context color + chat.tab.items i18n)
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
  return s;
});

// ---------------------------------------------------------------------------
// 2. Patch desktop-app-CxaLn7oG.js (remove right-rail quota + WorklogStage HR)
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
    already: 'r=u.useMemo(()=>t.jsx(Aq,{t:e}),[e])',
  });
  s = patchFunctionOnce(s, f, {
    label: 'replace HR items stage with lazy WorklogStage',
    startPrefix: 'function HR(){const e=le(C=>C.room),',
    afterSuffix: 'const WR=1100;',
    replace: WORKLOG_STAGE_HR,
    already: '/*kitsune-worklog-stage-v1*/',
  });
  return s;
});

// ---------------------------------------------------------------------------
// 2b. Patch reading-zoom-qwdZ1T5c.js (i18n, book-open rail icon, WorklogSidebar b$)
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
    label: 'swap items rail icon to book-open (Vw) and clear legacy badges',
    find: '{id:"items",label:n("m.tab.items"),icon:t.jsx(Hc,{...b}),calls:m.calls,fresh:m.dot}',
    replace: '{id:"items",label:n("m.tab.items"),icon:t.jsx(Vw,{...b}),calls:0,fresh:!1}',
    already: '{id:"items",label:n("m.tab.items"),icon:t.jsx(Vw,{...b}),calls:0,fresh:!1}',
  });
  s = patchOnce(s, f, {
    label: 'replace b$ items sidebar with lazy WorklogSidebar',
    find: 'function b$({active:e}){return t.jsx("div",{className:"mx-items-col","data-mx-items-col":"",children:t.jsx(T0,{active:e,onGo:k$})})}',
    replace: WORKLOG_SIDEBAR_B,
    already: '/*kitsune-worklog-sidebar-v1*/',
  });
  return s;
});

// ---------------------------------------------------------------------------
// 2c. Patch Japanese i18n bundles & secondary channels items button (mL)
// ---------------------------------------------------------------------------
editRendererFile('assets/i18n-ja-D3POLEzl.js', (s, f) =>
  patchOnce(s, f, {
    label: 'rename m.tab.items / m.tab.itemsBar to 作業ログ (ja)',
    find: '"m.tab.items":"課題","m.tab.itemsBar":"課題"',
    replace: '"m.tab.items":"作業ログ","m.tab.itemsBar":"作業ログ"',
    already: '"m.tab.items":"作業ログ","m.tab.itemsBar":"作業ログ"',
  }),
);

editRendererFile('assets/index-BcOibvcg.js', (s, f) =>
  patchOnce(s, f, {
    label: 'rename chat.tab.items to 作業ログ (ja)',
    find: '"chat.tab.items":"課題"',
    replace: '"chat.tab.items":"作業ログ"',
    already: '"chat.tab.items":"作業ログ"',
  }),
);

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
// 3. Patch back-link-CjrrYOzb.js (Eh colors, helpers, oS ring + popover, footer bar)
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

  // 3b. Inject kitsuneLeftQuota & kitsuneComposerStats helpers right before oS (upgrades v1/v2/v3 cleanly)
  if (s.includes('/*kitsune-ui-v4*/')) {
    stats.already += 1;
  } else {
    const anchor = 'const Vce=232,Yce=248;function oS(';
    const anchorIdx = s.indexOf(anchor);
    if (anchorIdx === -1) {
      throw new Error(`[patch-ui] anchor not found in ${f}: oS helper injection point`);
    }
    let prevIdx = -1;
    for (const marker of ['/*kitsune-ui-v3*/', '/*kitsune-ui-v2*/', '/*kitsune-ui-v1*/']) {
      const idx = s.indexOf(marker);
      if (idx !== -1 && idx < anchorIdx) {
        prevIdx = idx;
        break;
      }
    }
    if (prevIdx !== -1) {
      s = s.slice(0, prevIdx) + INJECTED_HELPERS + s.slice(anchorIdx);
    } else {
      s = s.slice(0, anchorIdx) + INJECTED_HELPERS + s.slice(anchorIdx);
    }
    stats.applied += 1;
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

  // 3f. Restructure composer footer bar (`data-composer="session-git"`):
  //     Left: folder selector + current account REMAINING quota
  //     Center: single-line cache hit rate + output speed stats
  //     Right: circular context ring + percentage
  s = patchOnce(s, f, {
    label: 'composer footer 3-zone layout (left remaining quota, single-line centered stats, right context ring)',
    find: [
      '!Bn&&t.jsxs("div",{className:"mt-1.5 flex min-h-[30px] min-w-0 items-center gap-2","data-composer":"session-git",children:[t.jsxs("div",{className:"flex shrink-0 items-center gap-2 min-w-0","data-composer-foot-left":"",children:[U?t.jsxs(t.Fragment,{children:[U.onWorkdir&&(U.workspaces.length>0||U.onAddWorkspace)&&t.jsx(sce,{git:U,t:n}),t.jsx(Xne,{git:U,t:n}),U.worktree&&t.jsx(ZN,{armed:U.worktree.armed,busy:U.worktree.busy,onToggle:U.worktree.onToggle,t:n,className:"-ml-1.5"})]}):L?t.jsxs(t.Fragment,{children:[t.jsx(Yne,{workspace:L,checkout:V,...Ze&&J?{onOpen:()=>Ze(J),openLabel:As(n("composer.openWorkspace"),"files.toggle")}:{}}),t.jsx(Zue,{sessionKey:Se??null,busy:o,currentWorkspace:L,currentCheckout:V,currentWorkdir:J??null,t:n})]}):null,t.jsx(kitsuneLeftQuota,{agent:p,model:x,t:n})]}),t.jsx(DW,{sessionKey:Se??null}),t.jsx(kitsuneComposerStats,{gauge:we,busy:o,sessionKey:Se??null,t:n}),t.jsx("div",{className:"flex shrink-0 items-center justify-end","data-composer-foot-right":"",children:t.jsx(oS,{gauge:we,t:n,form:"bar"})})]})',
      '!Bn&&t.jsxs("div",{className:"mt-1.5 flex min-h-[28px] min-w-0 items-center gap-1","data-composer":"session-git",children:[U?t.jsxs(t.Fragment,{children:[U.onWorkdir&&(U.workspaces.length>0||U.onAddWorkspace)&&t.jsx(sce,{git:U,t:n}),t.jsx(Xne,{git:U,t:n}),U.worktree&&t.jsx(ZN,{armed:U.worktree.armed,busy:U.worktree.busy,onToggle:U.worktree.onToggle,t:n,className:"-ml-1.5"})]}):L?t.jsxs(t.Fragment,{children:[t.jsx(Yne,{workspace:L,checkout:V,...Ze&&J?{onOpen:()=>Ze(J),openLabel:As(n("composer.openWorkspace"),"files.toggle")}:{}}),t.jsx(Zue,{sessionKey:Se??null,busy:o,currentWorkspace:L,currentCheckout:V,currentWorkdir:J??null,t:n})]}):null,t.jsx(DW,{sessionKey:Se??null}),t.jsx("div",{className:"ml-auto flex shrink-0",children:t.jsx(oS,{gauge:we,t:n,form:"bar"})})]})',
    ],
    replace:
      '!Bn&&t.jsxs("div",{className:"kitsune-composer-footer","data-composer":"session-git",children:[t.jsxs("div",{className:"kitsune-foot-left","data-composer-foot-left":"",children:[U?t.jsxs(t.Fragment,{children:[U.onWorkdir&&(U.workspaces.length>0||U.onAddWorkspace)&&t.jsx(sce,{git:U,t:n}),t.jsx(Xne,{git:U,t:n}),U.worktree&&t.jsx(ZN,{armed:U.worktree.armed,busy:U.worktree.busy,onToggle:U.worktree.onToggle,t:n,className:"-ml-1.5"})]}):L?t.jsxs(t.Fragment,{children:[t.jsx(Yne,{workspace:L,checkout:V,...Ze&&J?{onOpen:()=>Ze(J),openLabel:As(n("composer.openWorkspace"),"files.toggle")}:{}}),t.jsx(Zue,{sessionKey:Se??null,busy:o,currentWorkspace:L,currentCheckout:V,currentWorkdir:J??null,t:n})]}):null,t.jsx(kitsuneLeftQuota,{agent:p,model:x,t:n}),t.jsx(DW,{sessionKey:Se??null})]}),t.jsx(kitsuneComposerStats,{gauge:we,busy:o,sessionKey:Se??null,t:n}),t.jsx("div",{className:"kitsune-foot-right","data-composer-foot-right":"",children:t.jsx(oS,{gauge:we,t:n,form:"bar"})})]})',
    already: 'className:"kitsune-composer-footer","data-composer":"session-git"',
  });

  return s;
});

// ---------------------------------------------------------------------------
// 4. Patch index-Y0VoBNNF.css (append composer footer UI styles)
// ---------------------------------------------------------------------------
const CSS_MARKER = '/* === Kitsune Composer Footer UI (patch-ui v3) === */';
const CSS_BLOCK = `
${CSS_MARKER}
.kitsune-ctx-orange{color:#f97316}
[data-tour="composer"]>.transcript-col:has(.kitsune-composer-footer){padding-bottom:18px}
.kitsune-composer-footer{margin-top:10px;display:flex;align-items:center;gap:12px;min-height:30px;min-width:0}
@container session-pane (min-width:1120px){.kitsune-composer-footer{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,auto) minmax(0,1fr);align-items:center;column-gap:12px}}
.kitsune-foot-left{display:flex;align-items:center;gap:10px;min-width:0;flex:0 1 auto}
.kitsune-foot-left>[data-composer="workspace-readout"]{padding-right:0;min-width:0}
.kitsune-foot-right{display:flex;align-items:center;justify-content:flex-end;flex:0 0 auto}
.kitsune-foot-right>[data-tooltip-anchor]{display:inline-flex;align-items:center}
.kitsune-left-quota{display:inline-flex;align-items:center;gap:10px;padding:0 6px;margin:0;min-height:28px;border-radius:6px;border:none;background:transparent;cursor:pointer;flex-shrink:0;transition:background-color .15s ease;user-select:none}
.kitsune-left-quota:hover{background:var(--layer-hover)}
.kitsune-left-quota:focus-visible{outline:none;box-shadow:0 0 0 2px var(--focus-ring)}
.kitsune-lq-cell{display:flex;flex-direction:column;align-items:flex-end;justify-content:center;min-width:44px;gap:2px}
.kitsune-lq-pct{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:10.5px;font-weight:500;line-height:11px;font-variant-numeric:tabular-nums;white-space:nowrap;color:var(--th-fg-2)}
.kitsune-lq-pct.is-warn{color:var(--th-warn,#f59e0b)}
.kitsune-lq-pct.is-err{color:var(--th-err,#ef4444)}
.kitsune-lq-track{display:block;width:100%;height:3px;border-radius:999px;background:color-mix(in oklab,var(--th-fg-4) 22%,transparent);overflow:hidden}
.kitsune-lq-fill{display:block;height:100%;border-radius:999px;transition:width .2s ease}
.kitsune-lq-fill.is-ok{background:color-mix(in oklab,var(--th-ok,#10b981) 82%,var(--th-fg-3))}
.kitsune-lq-fill.is-warn{background:var(--th-warn,#f59e0b)}
.kitsune-lq-fill.is-err{background:var(--th-err,#ef4444)}
.kitsune-lq-reset{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:9.5px;line-height:11px;font-variant-numeric:tabular-nums;white-space:nowrap;color:var(--th-fg-5)}
.kitsune-composer-stats{flex:1 1 0%;min-width:0;max-width:100%;display:flex;flex-direction:row;align-items:center;justify-content:center;padding:0 6px;overflow:hidden;user-select:none}
.kitsune-cs-line{display:block;max-width:100%;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:16px;color:var(--th-fg-4);text-align:center}
.kitsune-cs-item{white-space:nowrap}
.kitsune-cs-lbl{color:var(--th-fg-4)}
.kitsune-cs-val{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-variant-numeric:tabular-nums;color:var(--th-fg-2)}
.kitsune-cs-sub{color:var(--th-fg-5);white-space:nowrap}
.kitsune-cs-num{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-variant-numeric:tabular-nums;color:var(--th-fg-3)}
.kitsune-cs-sep{color:var(--th-fg-6);padding:0 1px}
`;

const worklogCss = readWorklogCss();

editRendererFile('assets/index-Y0VoBNNF.css', (s) => {
  const withoutWorklog = stripWorklogCssBlock(s);
  let prevIdx = -1;
  for (const prevMarker of [
    CSS_MARKER,
    '/* === Kitsune Composer Footer UI (patch-ui v2) === */',
    '/* === Kitsune Composer Footer UI (patch-ui) === */',
  ]) {
    const idx = withoutWorklog.indexOf(prevMarker);
    if (idx !== -1) {
      prevIdx = idx;
      break;
    }
  }
  const base = prevIdx !== -1 ? withoutWorklog.slice(0, prevIdx).trimEnd() : withoutWorklog.trimEnd();
  const withFooter = base + '\n' + CSS_BLOCK;
  const next = spliceWorklogCss(withFooter, worklogCss);
  if (next === s) {
    stats.already += 1;
    return s;
  }
  stats.applied += 1;
  return next;
});

// ---------------------------------------------------------------------------
// 5. Refresh vendor/renderer/integrity.json and vendor/manifest.json
//    Upserts worklog-ui.js and hashes modified files (or all when --verify).
// ---------------------------------------------------------------------------
if (verifyAll || changedFiles.size > 0 || upsertRendererFiles.length > 0) {
  const { integrityUpdated, manifestUpdated } = refreshWorklogManifests({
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
