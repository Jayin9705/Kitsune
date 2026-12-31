// Local single-user owner patch (独立模块).
// Target: vendor/renderer/assets/triage-pending-*.js (renderer 源)
// 范围:
//  1. 负责人/人员选择组件 fc: 物理删除「不指定（待认领）」、搜索框、外部人/其他人行代码,
//     仅通过纯模型函数生成「当前登录本人」(store me.uid) 单一选项; 无身份时直接返回明确禁用阻断视图.
//  2. 负责人提交通道 V0 / QUn(手机端): 默认本人; 无身份/其他人一律 toast 阻断且不提交;
//     未分配(!owner)调 vp(client,room,seq) 认领(3参), 已有他人负责人调 o1(client,room,seq,me) 指派(4参);
//     删除 V0 中的 VUn 交接弹层构造与 QUn 中的 xot 交接步骤构造.
//  3. 人类成员/协作者管理与邀请组件 KL、向他人交接弹层 VUn(均与 AI 机器人/会话无共用):
//     物理删除函数原体改为最小无 UI 组件, 并删除 triage 中全部 KL/VUn 入口构造.
// 不做: 不改 AI 机器人/会话链接(gE)/本人身份/历史任务数据/patch-ui/vendor; 不用 false&& 留坏死 UI.

const TARGET_RE = /^triage-pending-[^/\\]+\.js$/i;

function defaultPatchOnce(src, fileLabel, { label, find, replace, already }) {
  if (already && typeof already === 'string' && src.includes(already)) {
    return src;
  }
  const candidates = Array.isArray(find) ? find : [find];
  for (const needle of candidates) {
    if (typeof needle !== 'string' || !needle.length) {
      throw new Error(`[patch-local-owner] Invalid find (must be non-empty string) in ${fileLabel}: ${label}`);
    }
    const idx = src.indexOf(needle);
    if (idx === -1) continue;
    if (src.indexOf(needle, idx + needle.length) !== -1) {
      throw new Error(`[patch-local-owner] Anchor matched multiple times in ${fileLabel}: ${label}`);
    }
    return src.slice(0, idx) + replace + src.slice(idx + needle.length);
  }
  throw new Error(`[patch-local-owner] Anchor not found in ${fileLabel}: ${label}`);
}

function extractExactFunction(src, header) {
  const start = src.indexOf(header);
  if (start === -1) return header;
  if (src.indexOf(header, start + header.length) !== -1) {
    throw new Error(`[patch-local-owner] Function header matched multiple times: ${header.slice(0, 48)}`);
  }
  let i = src.indexOf('(', start);
  if (i === -1) return header;
  let pDepth = 0;
  let inStr = null;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (ch === '\\') { i++; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue; }
    if (ch === '(') pDepth++;
    else if (ch === ')') {
      pDepth--;
      if (pDepth === 0) { i++; break; }
    }
  }
  while (i < src.length && /\s/.test(src[i])) i++;
  if (src[i] !== '{') return header;

  let bDepth = 0;
  let inRe = false;
  let inClass = false;
  let inLineComment = false;
  let inBlockComment = false;
  let prev = '';
  const tplBraces = [];
  const rePrev = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '\n', '+', '-', '*', '%', '^', '~', '<', '>']);
  for (; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];
    if (inLineComment) { if (ch === '\n') inLineComment = false; continue; }
    if (inBlockComment) { if (ch === '*' && next === '/') { inBlockComment = false; i++; } continue; }
    if (inStr) {
      if (ch === '\\') { i++; continue; }
      if (inStr === '`' && ch === '$' && next === '{') {
        tplBraces.push(bDepth);
        bDepth++;
        inStr = null;
        prev = '{';
        i++;
        continue;
      }
      if (ch === inStr) { inStr = null; prev = ch; }
      continue;
    }
    if (inRe) {
      if (ch === '\\') { i++; continue; }
      if (ch === '[') { inClass = true; continue; }
      if (ch === ']') { inClass = false; continue; }
      if (ch === '/' && !inClass) { inRe = false; prev = '/'; }
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i++; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; prev = ch; continue; }
    if (ch === '/' && (rePrev.has(prev) || /\b(?:return|throw|case|in|of|typeof|void|delete)\s*$/.test(src.slice(Math.max(0, i - 8), i)))) {
      inRe = true;
      continue;
    }
    if (ch === '{') {
      bDepth++;
    } else if (ch === '}') {
      bDepth--;
      if (tplBraces.length && tplBraces[tplBraces.length - 1] === bDepth) {
        tplBraces.pop();
        inStr = '`';
        continue;
      }
      if (bDepth === 0) return src.slice(start, i + 1);
    }
    if (!/\s/.test(ch)) prev = ch;
  }
  return header;
}

const FC_HEADER = 'function fc({room:e,picked:t,onPick:n,single:s=!1,nobody:a,fixed:r={},publish:i=null}){';
const V0_HEADER = 'function V0({room:e,seq:t,owner:n,anchor:s,onClose:a,onPick:r,raised:i=!1}){';
const QUN_HEADER = 'function QUn({room:e,seq:t,owner:n,onPick:s,pick:a,onClose:r}){';
const VUN_HEADER = 'function VUn({room:e,seq:t,to:n,anchor:s,onClose:a}){';
const KL_HEADER = 'function KL({room:e,seq:t,owner:n,people:s,collaborators:a,anchor:r,adding:i=!1,canAdd:l,onClose:c}){';

const FC_REPLACE =
  'function __kitsuneLocalOwnerModel(me,inside,outside,nobody){const uid=typeof me==="string"?me.trim():"";if(!uid)return{blocked:!0,allowed:[],outside:[],allowNobody:!1};return{blocked:!1,allowed:[uid],outside:[],allowNobody:!1}}\n' +
  'function __kitsuneLocalOwnerSubmit(me,owner,picked){const uid=typeof me==="string"?me.trim():"";if(!uid)return{ok:!1,reason:"no-identity"};if(picked&&picked!==uid)return{ok:!1,reason:"other-forbidden"};const target=picked??uid;if(target===owner)return{ok:!0,action:"noop",owner:target};return owner?{ok:!0,action:"assign",owner:target}:{ok:!0,action:"claim",owner:target}}\n' +
  'function fc({room:e,picked:t,onPick:n,single:s=!1,nobody:a,fixed:r={},publish:i=null}){' +
  'const{store:l,t:c,chrome:d}=W(),u=d==="phone",h=K(l,P=>P.people),f=K(l,P=>P.me?.uid??null),m=!!i&&xt(e)==="dm",' +
  '{inside:__in,outside:__out}=jUn(e,m),__mx=__kitsuneLocalOwnerModel(f,__in,__out,a),' +
  'T=P=>typeof t=="string"||t===null?t===P:P!==null&&t.has(P),' +
  'C=(P,R,E,O,I)=>{const z=T(R);return o.jsxs("button",{type:"button",disabled:!!I,"aria-pressed":s?void 0:z,onClick:()=>n(R),' +
  'className:k("tap flex w-full items-center text-left transition-colors duration-[var(--dur-1)] disabled:cursor-default",u?"min-h-[52px] gap-3 px-4":"min-h-8 gap-2 rounded-md px-2 hover:bg-layer-hover"),' +
  '...u?{"data-press":"row"}:{},"data-chat-person-row":R??"",children:[E,o.jsx("span",{className:"min-w-0 flex-1",children:o.jsx("span",{className:k("block truncate",u?"m-body":"text-row",I?"text-fg-3":"text-fg"),children:O})}),' +
  'I?o.jsx("span",{className:k("shrink-0 text-fg-4",u?"m-sub":"text-meta"),children:I}):s?z&&o.jsx(le,{name:"check",size:u?18:13,stroke:2.4,className:"shrink-0 text-[var(--brand-cta-ink)]"}):o.jsx("span",{className:k("grid shrink-0 place-items-center rounded-full transition-colors duration-[var(--dur-1)]",u?"size-[22px]":"size-4",z?"bg-[var(--brand-fill)] text-[var(--brand-fill-fg)]":"border-[1.5px] border-[var(--edge-strong)]"),children:z&&o.jsx(le,{name:"check",size:u?13:10,stroke:3})})]},P)};' +
  'if(__mx.blocked)return o.jsx("div",{className:k("text-fg-4",u?"m-sub px-4 py-6 text-center":"px-2 py-3 text-dense"),role:"alert","aria-disabled":"true","data-local-owner-blocked":"no-identity","data-chat-people-rows":"",children:"未识别到当前登录身份，不能选择负责人"});' +
  'return o.jsx("div",{className:"flex flex-col","data-chat-people-rows":"",children:__mx.allowed.map(P=>C(P,P,o.jsx(_t,{uid:P,size:u?32:20}),F(c("chat.item.owner.me"),{name:Je(P,h,void 0,c)}),r[P]))})}';

const V0_REPLACE =
  'function V0({room:e,seq:t,owner:n,anchor:s,onClose:a,onPick:r,raised:i=!1}){/*local-owner:v0*/' +
  'const{client:l,store:c,t:d,toast:u,chrome:h}=W(),f=K(c,A=>A.me?.uid??null),x=bot(e,r?null:t),b=hce(e,r?null:t),' +
  'w=A=>u(F(d("chat.toast.failed"),{reason:d(`chat.reason.${A}`)}),!1),' +
  '__deny=A=>u(F(d("chat.toast.failed"),{reason:A==="no-identity"?"未识别到当前登录身份，不能设置负责人":"本地单机模式只能指定当前登录的你"}),!1),' +
  'v=A=>{const S=__kitsuneLocalOwnerSubmit(f,n,A);if(!S.ok){__deny(S.reason);return null}if(t===null||S.action==="noop")return null;' +
  'return((S.action==="claim"?vp(l,e,t):o1(l,e,t,S.owner)).then(j=>{j.ok||w(j.reason)}),null)};' +
  'if(h==="phone"&&!i)return o.jsx(QUn,{room:e,seq:t,owner:n,pick:v,onClose:a,...r?{onPick:r}:{}});' +
  'const y=A=>{const S=__kitsuneLocalOwnerSubmit(f,n,A);if(!S.ok){__deny(S.reason);return}if(x(!0,S.owner),r)return r(S.owner);v(S.owner),a()};' +
  'return o.jsx(Yn,{anchor:s,place:"below-start",width:280,maxHeight:440,label:d("chat.item.owner.title"),onClose:()=>{x(!1,null),a()},' +
  'children:o.jsxs("div",{className:"flex min-h-0 flex-col overflow-y-auto p-1.5","data-chat-item-owner-pick":"",' +
  'children:[o.jsx("div",{className:"px-2 pb-1 pt-1 text-dense font-semibold text-fg",children:d("chat.item.owner.title")}),' +
  'o.jsx(fc,{room:e,single:!0,picked:n??f,onPick:y,publish:b})]})})}';

const QUN_REPLACE =
  'function QUn({room:e,seq:t,owner:n,onPick:s,pick:a,onClose:r}){/*local-owner:qun*/' +
  'const{store:i,t:l,toast:u0}=W(),__me=K(i,b=>b.me?.uid??null),d=bot(e,s?null:t),u=hce(e,s?null:t),h=Ss(()=>{d(!1,null),r()}),' +
  'g=b=>{const w=__kitsuneLocalOwnerSubmit(__me,n,b);if(!w.ok){u0(F(l("chat.toast.failed"),{reason:w.reason==="no-identity"?"未识别到当前登录身份，不能设置负责人":"本地单机模式只能指定当前登录的你"}),!1);return}' +
  'if(d(!0,w.owner),s){s(w.owner),h.close();return}a(w.owner),h.close()};' +
  'return o.jsx(jn,{open:h.open,onClose:h.close,title:l("chat.item.owner.title"),children:o.jsx("div",{className:"pb-2",children:o.jsx(fc,{room:e,single:!0,picked:n??__me,onPick:g,publish:u})},"pick")})}';

function patchLocalOwnerForFile(src, relPath, { patchOnce = defaultPatchOnce, stats } = {}) {
  const p = String(relPath || '').replace(/\\/g, '/');
  const base = p.split('/').pop() || '';
  if (!TARGET_RE.test(base)) return src;

  let out = src;
  const usingDefault = patchOnce === defaultPatchOnce;
  const apply = (label, find, replace, already) => {
    const before = out;
    out = patchOnce(out, base, { label, find, replace, already });
    const changed = out !== before;
    if (stats) {
      if (usingDefault) {
        if (changed && typeof stats.applied === 'number') stats.applied += 1;
        if (!changed && typeof stats.already === 'number') stats.already += 1;
      }
      if (changed && typeof stats.patchesApplied === 'number') stats.patchesApplied += 1;
      if (!changed && typeof stats.patchesAlready === 'number') stats.patchesAlready += 1;
    }
  };

  // P1: 替换 fc 为单人本人选择组件(物理删除未指定/搜索/外部人/其他人行, 无身份明确禁用) + 注入纯模型
  apply(
    'fc-self-only-and-block-no-identity',
    extractExactFunction(out, FC_HEADER),
    FC_REPLACE,
    'function __kitsuneLocalOwnerModel(me,inside,outside,nobody){',
  );

  // P2: 替换 V0(默认本人, 按真实 API 签名调用 vp(3参)/o1(4参), 删除 VUn 入口构造与 nobody)
  apply(
    'v0-self-only-and-drop-vun-entry',
    extractExactFunction(out, V0_HEADER),
    V0_REPLACE,
    '/*local-owner:v0*/',
  );

  // P3: 替换 QUn 手机端(默认本人, 阻断无身份/其他人, 删除 xot 交接步骤与 nobody)
  apply(
    'qun-self-only-and-drop-handoff',
    extractExactFunction(out, QUN_HEADER),
    QUN_REPLACE,
    '/*local-owner:qun*/',
  );

  // P4: 删除 VUn(向他人交接弹层, 仅人类, 与 AI 不共用) 函数原体, 改为最小无 UI 组件
  apply(
    'drop-handoff-vun-body',
    extractExactFunction(out, VUN_HEADER),
    'function VUn(/*local-owner-removed*/){return null}',
    'function VUn(/*local-owner-removed*/){return null}',
  );

  // P5: 删除 KL(人类成员/协作者管理与邀请弹层, 与 AI 不共用) 函数原体, 改为最小无 UI 组件
  apply(
    'drop-human-people-manager-kl-body',
    extractExactFunction(out, KL_HEADER),
    'function KL(/*local-owner-removed*/){return null}',
    'function KL(/*local-owner-removed*/){return null}',
  );

  // P6-P9: 删除 triage 中全部 4 处 KL 入口实际构造(保留 AI 会话 gE 等入口)
  apply(
    'drop-kl-entry-chip',
    '{n:s.length})})]}),c&&o.jsx(KL,{room:e,seq:t,owner:n,people:s,...r?{collaborators:r}:{},anchor:c,canAdd:a,onClose:()=>d(null)})]}):null}',
    '{n:s.length})})]})/*local-owner:drop-kl-chip*/]}):null}',
    '/*local-owner:drop-kl-chip*/',
  );

  apply(
    'drop-kl-entry-row',
    'onMoved:Y=>g.openThread(Y.room,Y.seq),onClose:D}),N?.what==="people"&&o.jsx(KL,{room:e,seq:t.seq,owner:C,people:s,collaborators:a,anchor:N.at,canAdd:i,onClose:D})]})}const z="h-6";',
    'onMoved:Y=>g.openThread(Y.room,Y.seq),onClose:D})/*local-owner:drop-kl-row*/]})}const z="h-6";',
    '/*local-owner:drop-kl-row*/',
  );

  apply(
    'drop-kl-entry-detail',
    'onMoved:A=>i.openThread(A.room,A.seq),onClose:b}),(h?.what==="people"||h?.what==="add")&&o.jsx(KL,{room:e,seq:t.seq,owner:l.owner,people:l.people.filter(A=>!l.collab.includes(A)),collaborators:l.collab,anchor:h.at,adding:h.what==="add",canAdd:l.can,onClose:b})]})}function OKn',
    'onMoved:A=>i.openThread(A.room,A.seq),onClose:b})/*local-owner:drop-kl-detail*/]})}function OKn',
    '/*local-owner:drop-kl-detail*/',
  );

  apply(
    'drop-kl-entry-menu',
    'onMoved:Ne=>O.openThread(Ne.room,Ne.seq),onClose:()=>je(null)})),me&&o.jsx(KL,{room:e,seq:t,owner:r,people:l,anchor:me,adding:!0,canAdd:!0,onClose:()=>de(null)}),Te&&o.jsx(gE,',
    'onMoved:Ne=>O.openThread(Ne.room,Ne.seq),onClose:()=>je(null)}))/*local-owner:drop-kl-menu*/,Te&&o.jsx(gE,',
    '/*local-owner:drop-kl-menu*/',
  );

  return out;
}

export { patchLocalOwnerForFile };
export default patchLocalOwnerForFile;
