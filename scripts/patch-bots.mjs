// scripts/patch-bots.mjs
// 独立补丁模块：恢复本地单人模式下的真实机器人 / 助手（BOT）功能，同时清除真人成员与邀请入口。
//
// 真实阻塞点（均已从真实产物核实）：
// 1. desktop-app-*.js:
//    pD() 中的 useEffect 把 ["chats","contacts","automations","network","apps"] 强制 setTab("tasks")，
//    导致打开 BOT 页面（contacts）或点「发消息」与 BOT 私信对话（chats）都会被立刻弹回会话页。
// 2. reading-zoom-*.js:
//    - B1 持久化白名单缺少 "docs","contacts","chats"
//    - eu/ZE 可钉白名单缺少 "contacts"，所以既不能进「更多」菜单也无法钉到左栏
//    - m.tab.contacts 文案为「成员 / Members」，改为「机器人 / Bots」
//    - eD/tD 中混入真人 members 列表与邀请/云附着 CTA；yF() 中 contacts 图标红点读取真人申请数 ug()
// 3. desktop-app-*.js 的 I4/xj/y4 仍挂载真人邀请页 n4、真人详情页 C4、真人在线图 b4，逐一移除。
// 4. desktop-app-*.js 的 la() 用 e==="comms"&&s!==!0 隐藏了 8 渠道 IM 机器人配置页（飞书/微信/Telegram/
//    Slack/Discord/钉钉/企业微信/QQ）；本地非托管模式（!n）且后端默认未传 --no-im，直接放开设置入口。
// 5. Round 2（#11/#12/#13）：
//    - reading-zoom-*.js: yF() 机器人图标 rd -> gO；pF() / dg() 物理停用协作空间横幅与跳转（保留 chatPersonal）
//    - desktop-app-*.js: rP.contacts 图标 ek -> ex；移除 y4() XA、O_ [data-messenger-cloud-card]、pP()、
//      z8()、F8()、notify attach 分支、ca()、T8() cloud.attach 命令、data-pair-attach、n7() 远程访问/手机配对、
//      menu.spaceSettings 死入口（设置 › 网络 的同时运行会话与运行规则完全保留）
//    - triage-pending-*.js: aUt 启用 built-in kitsune（不启用 echo）；wJ / cOn 物理移除云端「额度来源」下拉
//      （wJ 保留 za / chat.assistants.jay.chatOnly 内联提示；保存时维持省略 credit 以免未登录被 pVt 拒绝）
//    - server-main.cjs: Svc 启用 "kitsune":vQ（不启用 echo；不改 agents.json / make-agents.mjs）

const RZ_RE = /^assets[\\/]reading-zoom-[^\\/]+\.js$/;
const DA_RE = /^assets[\\/]desktop-app-[^\\/]+\.js$/;
const JA_RE = /^assets[\\/]i18n-ja-[^\\/]+\.js$/;
const TP_RE = /^assets[\\/]triage-pending-[^\\/]+\.js$/;
const SM_RE = /(^|[\\/])server-main\.cjs$/;

export const BOTS_PATCH_MARKER = '/*kitsune-bots-v1*/';

function findBalancedEnd(str, openIdx, openCh, closeCh) {
  let depth = 0;
  let inStr = null;
  let esc = false;
  let inLine = false;
  let inBlock = false;
  for (let i = openIdx; i < str.length; i += 1) {
    const ch = str[i];
    const next = str[i + 1];
    if (inLine) {
      if (ch === '\n') inLine = false;
      continue;
    }
    if (inBlock) {
      if (ch === '*' && next === '/') {
        inBlock = false;
        i += 1;
      }
      continue;
    }
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLine = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlock = true;
      i += 1;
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

function patchFnViaOnce(src, relPath, patchOnce, { label, startPrefix, afterSuffix, replace, already }) {
  if (already && src.includes(already)) {
    return patchOnce(src, relPath, { label, find: already, replace: already, already });
  }
  const startIdx = src.indexOf(startPrefix);
  if (startIdx === -1) {
    throw new Error(`[patch-bots] function anchor not found in ${relPath}: ${label}`);
  }
  if (src.indexOf(startPrefix, startIdx + startPrefix.length) !== -1) {
    throw new Error(`[patch-bots] function anchor matched multiple times in ${relPath}: ${label}`);
  }
  const parenOpen = src.indexOf('(', startIdx);
  const parenClose = parenOpen !== -1 ? findBalancedEnd(src, parenOpen, '(', ')') : -1;
  const braceOpen = parenClose !== -1 ? src.indexOf('{', parenClose + 1) : -1;
  const braceClose = braceOpen !== -1 ? findBalancedEnd(src, braceOpen, '{', '}') : -1;
  if (braceClose === -1) {
    throw new Error(`[patch-bots] unbalanced function body in ${relPath}: ${label}`);
  }
  if (afterSuffix && !src.startsWith(afterSuffix, braceClose + 1)) {
    throw new Error(`[patch-bots] unexpected suffix after function in ${relPath}: ${label}`);
  }
  const exactFn = src.slice(startIdx, braceClose + 1);
  return patchOnce(src, relPath, { label, find: exactFn, replace, already });
}

export function patchBotsReadingZoom(src, relPath, { patchOnce }) {
  let out = src;

  // 1) B1 持久化 tab 白名单加入 docs / contacts / chats
  out = patchOnce(out, relPath, {
    label: 'bots-rz-b1-allow-docs-contacts-chats',
    find: 'B1=["tasks","items","workspaces","extensions","dispatch"];',
    replace: 'B1=["tasks","items","workspaces","extensions","dispatch","docs","contacts","chats"];',
    already: 'B1=["tasks","items","workspaces","extensions","dispatch","docs","contacts","chats"];',
  });

  // 2) eu / ZE 左栏「更多」菜单可钉白名单加入 contacts（保留 docs，兼容已有各种顺序）
  out = patchOnce(out, relPath, {
    label: 'bots-rz-eu-add-contacts',
    find: [
      'const eu=["items","workspaces","extensions","dispatch","docs"],ZE=new Set(["items","workspaces","extensions","dispatch","docs"]),Ws=["tasks"],QE=[...Ws,...eu],AT=[],ia=[...Ws,...AT],TT=[],yg=["tasks","items","workspaces","extensions","dispatch"]',
      'const eu=["items","workspaces","extensions","dispatch"],ZE=new Set(["items","workspaces","extensions","dispatch"]),Ws=["tasks"],QE=[...Ws,...eu],AT=[],ia=[...Ws,...AT],TT=[],yg=["tasks","items","workspaces","extensions","dispatch"]',
    ],
    replace:
      'const eu=["items","workspaces","extensions","dispatch","docs","contacts"],ZE=new Set(["items","workspaces","extensions","dispatch","docs","contacts"]),Ws=["tasks"],QE=[...Ws,...eu],AT=[],ia=[...Ws,...AT],TT=[],yg=["tasks","items","workspaces","extensions","dispatch"]',
    already: 'const eu=["items","workspaces","extensions","dispatch","docs","contacts"],ZE=new Set(["items","workspaces","extensions","dispatch","docs","contacts"])',
  });

  // 3) yF() 中 contacts 入口红点不读取真人加入申请数 ug()，且双人图标 rd 替换为原生机器人图标 gO
  out = patchOnce(out, relPath, {
    label: 'bots-rz-yf-clear-invite-badge-and-icon',
    find: [
      '{id:"contacts",label:n("m.tab.contacts"),icon:t.jsx(rd,{...b}),calls:u}',
      '{id:"contacts",label:n("m.tab.contacts"),icon:t.jsx(rd,{...b}),calls:0}',
    ],
    replace: '{id:"contacts",label:n("m.tab.contacts"),icon:t.jsx(gO,{...b}),calls:0}',
    already: '{id:"contacts",label:n("m.tab.contacts"),icon:t.jsx(gO,{...b}),calls:0}',
  });

  // 4) 文案：m.tab.contacts 改为 机器人 / Bots，搜索提示去掉「和成员」
  out = patchOnce(out, relPath, {
    label: 'bots-rz-i18n-tab-zh',
    find: '"m.tab.contacts":"成员"',
    replace: '"m.tab.contacts":"机器人"',
    already: '"m.tab.contacts":"机器人"',
  });
  out = patchOnce(out, relPath, {
    label: 'bots-rz-i18n-tab-en',
    find: '"m.tab.contacts":"Members"',
    replace: '"m.tab.contacts":"Bots"',
    already: '"m.tab.contacts":"Bots"',
  });
  out = patchOnce(out, relPath, {
    label: 'bots-rz-i18n-search-zh',
    find: '"m.search.contacts":"搜索助手和成员"',
    replace: '"m.search.contacts":"搜索机器人和助手"',
    already: '"m.search.contacts":"搜索机器人和助手"',
  });
  out = patchOnce(out, relPath, {
    label: 'bots-rz-i18n-search-en',
    find: '"m.search.contacts":"Search assistants and members"',
    replace: '"m.search.contacts":"Search bots and assistants"',
    already: '"m.search.contacts":"Search bots and assistants"',
  });

  // 5) eD() 机器人列表：物理移除真人 people 分组与行渲染，只保留 现在 / 助手市场 / 新建 / 助手列表
  out = patchOnce(out, relPath, {
    label: 'bots-rz-ed-drop-people-list',
    find: 'g=l?[]:$r(r,p,S=>S.name),x=!n,',
    replace: 'g=[],x=!n,',
    already: 'g=[],x=!n,',
  });
  out = patchOnce(out, relPath, {
    label: 'bots-rz-ed-drop-people-rows',
    find: 'g.length>0&&t.jsx(_h,{label:s("m.contacts.people"),n:g.length,shut:j("people"),onToggle:p?null:()=>k("people"),data:"people"}),!j("people")&&g.map(S=>t.jsx(_C,{person:S,on:u.shown(S.uid),onOpen:()=>u.open(S.uid),rank:i?.get(S.uid)??null},S.uid)),',
    replace: `${BOTS_PATCH_MARKER}`,
    already: `${BOTS_PATCH_MARKER}`,
  });

  // 6) tD() 顶部卡片：物理移除 invite / cloud 真人邀请按钮，只保留新建助手/机器人按钮
  out = patchOnce(out, relPath, {
    label: 'bots-rz-td-drop-invite-cta',
    find: 'function tD({phone:e,page:s,compact:n}){const a=Z(),o=cg(),r=ug(),i=dg(),l=_c(),c=F(w=>w.hostState?.spaceTier),d=o??r?.open??null,u=d?"invite":i?"cloud":null;f.useEffect(()=>{u&&L("ui.invite_card",{op:"show",kind:u,pos:"row",...c?{tier:c}:{}})},[u]);const m=d??i,h=()=>{!u||!m||(L("ui.invite_card",{op:"press",action:u==="cloud"?"attach":"manage",kind:u,pos:"row",...c?{tier:c}:{}}),e&&wo(),m())},p=()=>{Nr("new"),e?(wo(),G.getState().openAssist({kind:"new"})):G.getState().openNewAssistant()},y=u==="cloud"?a("m.hero.cloudSub"):r?a("m.invite.asks",{n:r.n}):a("m.now.inviteSub");return t.jsxs(t.Fragment,{children:[l&&t.jsx(ko,{cta:!0,icon:t.jsx(it,{size:16,strokeWidth:2.25}),label:a("m.now.stepNewPress"),sub:a("m.now.addLine"),onPress:p,on:s==="@new",data:"assistant",compact:n}),u&&t.jsx(ko,{cta:!0,icon:t.jsx(Zj,{size:15,strokeWidth:2.25}),label:a(u==="cloud"?"m.now.cloudInvite":"m.invite.title"),sub:y,onPress:h,on:s==="@invite",data:"invite",compact:n})]})}const Lh=',
    replace: 'function tD({phone:e,page:s,compact:n}){/*kitsune-bots-td-v1*/const a=Z(),l=_c(),p=()=>{Nr("new"),e?(wo(),G.getState().openAssist({kind:"new"})):G.getState().openNewAssistant()};return l?t.jsx(ko,{cta:!0,icon:t.jsx(it,{size:16,strokeWidth:2.25}),label:a("m.now.stepNewPress"),sub:a("m.now.addLine"),onPress:p,on:s==="@new",data:"assistant",compact:n}):null}const Lh=',
    already: '/*kitsune-bots-td-v1*/',
  });

  // 7) 物理停用「这台电脑还不是协作空间 / 设为协作空间」顶部横幅 pF() 与跳转动作 dg()（保留 chatPersonal）
  out = patchFnViaOnce(out, relPath, patchOnce, {
    label: 'bots-rz-pf-stub-collab-banner',
    startPrefix: 'function pF(',
    afterSuffix: 'function fF(',
    replace: 'function pF(/*kitsune-no-collab-v1*/){return null}',
    already: 'function pF(/*kitsune-no-collab-v1*/){return null}',
  });
  out = patchFnViaOnce(out, relPath, patchOnce, {
    label: 'bots-rz-dg-stub-collab-action',
    startPrefix: 'function dg(',
    afterSuffix: 'function ug(',
    replace: 'function dg(/*kitsune-no-collab-v1*/){return null}',
    already: 'function dg(/*kitsune-no-collab-v1*/){return null}',
  });

  return out;
}

export function patchBotsDesktopApp(src, relPath, { patchOnce }) {
  let out = src;

  // 1) 核心解除重定向锁：放开 "chats"（与 BOT 私信对话）和 "contacts"（BOT 管理/市场/新建/详情）
  out = patchOnce(out, relPath, {
    label: 'bots-da-allow-chats-and-contacts-tabs',
    find: 'u.useEffect(()=>{["chats","contacts","automations","network","apps"].includes(f)&&V.getState().setTab("tasks")},[f]);',
    replace: 'u.useEffect(()=>{["automations","network","apps"].includes(f)&&V.getState().setTab("tasks")},[f]);/*kitsune-bots-unblock-v1*/',
    already: '/*kitsune-bots-unblock-v1*/',
  });

  // 2) I4() 物理移除真人邀请页路由 @invite -> n4
  out = patchOnce(out, relPath, {
    label: 'bots-da-i4-drop-invite-route',
    find: 'const s=e==="@market"?t.jsx(E4,{}):e==="@discord"?t.jsx(T4,{}):e==="@invite"?t.jsx(n4,{}):e==="@new"&&n?t.jsx(M4,{}):e&&e!=="@new"?t.jsx(xj,{uid:e,onTask:a=>Nn(a.key,{workdir:a.workdir})}):t.jsx(y4,{});',
    replace: 'const s=e==="@market"?t.jsx(E4,{}):e==="@discord"?t.jsx(T4,{}):e==="@new"&&n?t.jsx(M4,{}):e&&e!=="@new"?t.jsx(xj,{uid:e,onTask:a=>Nn(a.key,{workdir:a.workdir})}):t.jsx(y4,{});/*kitsune-bots-no-invite-v1*/',
    already: '/*kitsune-bots-no-invite-v1*/',
  });

  // 3) xj() 非助手 UID 不再回退展示真人详情页 C4
  out = patchOnce(out, relPath, {
    label: 'bots-da-xj-drop-person-card',
    find: 'return i?t.jsx(S4,{info:i,compact:n,onTask:a,manage:o,...s?{onClose:s}:{}},i.uid):t.jsx(C4,{uid:e,compact:n,...s?{onClose:s}:{}},e)}',
    replace: 'return i?t.jsx(S4,{info:i,compact:n,onTask:a,manage:o,...s?{onClose:s}:{}},i.uid):t.jsx(y4,{})}/*kitsune-bots-no-c4-v1*/',
    already: '/*kitsune-bots-no-c4-v1*/',
  });

  // 4) y4() 移除真人在线成员关系图 b4
  out = patchOnce(out, relPath, {
    label: 'bots-da-y4-drop-human-graph',
    find: 'a.length?t.jsx("div",{className:"mx-work-grid mx-stagger",children:a.map(i=>t.jsx(w4,{work:i,info:r.get(i.assistant)??null},`${i.assistant}:${i.room}:${i.thread??""}:${i.forUid}`))}):t.jsx(QA,{}),!o&&t.jsx(b4,{}),t.jsx(j4,{phone:e})]})}',
    replace: 'a.length?t.jsx("div",{className:"mx-work-grid mx-stagger",children:a.map(i=>t.jsx(w4,{work:i,info:r.get(i.assistant)??null},`${i.assistant}:${i.room}:${i.thread??""}:${i.forUid}`))}):t.jsx(QA,{}),t.jsx(j4,{phone:e})]})/*kitsune-bots-no-b4-v1*/}',
    already: '/*kitsune-bots-no-b4-v1*/',
  });

  // 5) 设置页 la()：本地非托管模式（!n）放开 comms（IM 机器人配置：微信/飞书/Telegram/Slack/Discord/钉钉/企业微信/QQ）
  out = patchOnce(out, relPath, {
    label: 'bots-da-enable-comms-settings-local',
    find: 'return e==="comms"&&s!==!0?!1:n&&e==="extensions"&&bt.getState().you?.role==="viewer"?!1:!n||mq.has(e)}',
    replace: 'return e==="comms"&&!n?!0:e==="comms"&&s!==!0?!1:n&&e==="extensions"&&bt.getState().you?.role==="viewer"?!1:!n||mq.has(e)}/*kitsune-bots-comms-v1*/',
    already: '/*kitsune-bots-comms-v1*/',
  });

  // 6) rP.contacts 快速切换/命令面板图标：双人 ek -> 原生机器人 ex (re-exported gO)
  out = patchOnce(out, relPath, {
    label: 'bots-da-rp-bot-icon',
    find: 'contacts:t.jsx(ek,{size:12})',
    replace: 'contacts:t.jsx(ex,{size:12})',
    already: 'contacts:t.jsx(ex,{size:12})',
  });

  // 7) 物理移除 y4() 顶部「这台电脑还不是协作空间」横幅 XA（保留 QA 空态和 j4 助手团队）
  out = patchOnce(out, relPath, {
    label: 'bots-da-y4-drop-xa-banner',
    find: 'n("m.contacts.nowSub")})]}),t.jsx(XA,{}),a.length?',
    replace: 'n("m.contacts.nowSub")})]}),/*kitsune-no-collab-xa-v1*/a.length?',
    already: '/*kitsune-no-collab-xa-v1*/',
  });

  // 8) 物理移除 O_ 中 [data-messenger-cloud-card] 协作空间卡片并停用 pP()
  out = patchOnce(out, relPath, {
    label: 'bots-da-drop-messenger-cloud-card',
    find: ',t.jsxs("div",{className:"mx-empty-card mx-local-card mx-local-foot","data-messenger-cloud-card":"",children:[t.jsx(jk,{size:20,"aria-hidden":!0}),t.jsxs("div",{className:"min-w-0 flex-1",children:[t.jsx("div",{className:"mx-empty-title",children:d("m.local.title")}),t.jsx("p",{className:"mx-empty-body",children:d("m.local.body")})]}),t.jsx(pP,{})]})',
    replace: '/*kitsune-no-collab-card-v1*/',
    already: '/*kitsune-no-collab-card-v1*/',
  });
  out = patchFnViaOnce(out, relPath, patchOnce, {
    label: 'bots-da-stub-pp',
    startPrefix: 'function pP(',
    afterSuffix: 'const mP=',
    replace: 'function pP(/*kitsune-no-collab-pp-v1*/){return null}',
    already: 'function pP(/*kitsune-no-collab-pp-v1*/){return null}',
  });

  // 9) 停用协作空间提醒通知 z8()、手机配对提示 F8()、通知面板 attach 分支
  out = patchFnViaOnce(out, relPath, patchOnce, {
    label: 'bots-da-noop-z8',
    startPrefix: 'function z8(',
    afterSuffix: 'function F8(',
    replace: 'function z8(/*kitsune-no-collab-z8-v1*/){}',
    already: 'function z8(/*kitsune-no-collab-z8-v1*/){}',
  });
  out = patchFnViaOnce(out, relPath, patchOnce, {
    label: 'bots-da-noop-f8',
    startPrefix: 'function F8(',
    afterSuffix: 'const H8=',
    replace: 'function F8(/*kitsune-no-collab-f8-v1*/){}',
    already: 'function F8(/*kitsune-no-collab-f8-v1*/){}',
  });
  out = patchOnce(out, relPath, {
    label: 'bots-da-drop-notify-attach',
    find: 'if(L.kind==="attach")return t.jsxs(mn,{unread:L.unread,face:t.jsx(An,{children:t.jsx(Ji,{size:15})}),title:t.jsx("span",{"data-notify-attach-row":"",children:t.jsx(Gt,{children:C("attach.remindTitle")})}),onDismiss:ze,dismissLabel:se,footer:t.jsx(O,{tone:"secondary",size:"xs","data-notify-attach":"",onClick:()=>{H("notify.item.open",{kind:"attach"}),ze(),y(),ca()},children:C("attach.remindOpen")}),children:[t.jsx("span",{className:"mt-0.5 block text-[12px] leading-[17px] text-fg-4",children:C("attach.remindBody")}),L.machine&&t.jsx(zo,{kind:L.machine.kind,name:L.machine.label})]},L.key);',
    replace: '/*kitsune-no-collab-notify-v1*/',
    already: '/*kitsune-no-collab-notify-v1*/',
  });

  // 10) 停用 ca() 跳转、移除 T8() cloud.attach 命令注册与配对弹窗 data-pair-attach 按钮
  out = patchFnViaOnce(out, relPath, patchOnce, {
    label: 'bots-da-noop-ca',
    startPrefix: 'function ca(',
    afterSuffix: 'function k8(',
    replace: 'function ca(/*kitsune-no-collab-ca-v1*/){}',
    already: 'function ca(/*kitsune-no-collab-ca-v1*/){}',
  });
  out = patchOnce(out, relPath, {
    label: 'bots-da-drop-cloud-attach-cmd',
    find: 'Fe("cloud.attach","Open this computer\'s 设为协作空间 card (空间设置 › 通用); the person flips it",()=>(ca(),{text:"open"})),',
    replace: '/*kitsune-no-collab-t8-v1*/',
    already: '/*kitsune-no-collab-t8-v1*/',
  });
  out = patchOnce(out, relPath, {
    label: 'bots-da-drop-pair-attach',
    find: ',!A&&t.jsx("span",{className:"mt-1 flex",children:t.jsx(O,{variant:"primary",size:"sm",onClick:()=>{n(),ca()},"data-pair-attach":"",children:x("pair.turnOn")})})',
    replace: '/*kitsune-no-collab-pair-v1*/',
    already: '/*kitsune-no-collab-pair-v1*/',
  });

  // 11) 物理移除 n7()（「远程访问」+「手机与设备」块）和 menu.spaceSettings 死入口（保留 设置 › 网络 的并发/运行规则）
  out = patchFnViaOnce(out, relPath, patchOnce, {
    label: 'bots-da-stub-n7',
    startPrefix: 'function n7(',
    afterSuffix: 'const Yd=50;function s7(',
    replace: 'function n7(/*kitsune-no-collab-n7-v1*/){return null}',
    already: 'function n7(/*kitsune-no-collab-n7-v1*/){return null}',
  });
  out = patchOnce(out, relPath, {
    label: 'bots-da-drop-menu-space-settings',
    find: 'ln=u.useMemo(()=>{const W=mt=>()=>{Ze.setOpen(!1),Ue.openSpace("current",mt)};return[{key:"settings",label:p("menu.spaceSettings"),onOpen:W("general")}]},[p])',
    replace: 'ln=/*kitsune-no-collab-space-menu-v1*/[]',
    already: 'ln=/*kitsune-no-collab-space-menu-v1*/[]',
  });

  return out;
}

export function patchBotsJa(src, relPath, { patchOnce }) {
  let out = patchOnce(src, relPath, {
    label: 'bots-ja-i18n-tab',
    find: '"m.tab.contacts":"メンバー"',
    replace: '"m.tab.contacts":"ボット"',
    already: '"m.tab.contacts":"ボット"',
  });
  out = patchOnce(out, relPath, {
    label: 'bots-ja-i18n-search',
    find: '"m.search.contacts":"アシスタントとメンバーを検索"',
    replace: '"m.search.contacts":"ボットとアシスタントを検索"',
    already: '"m.search.contacts":"ボットとアシスタントを検索"',
  });
  return out;
}

export function patchBotsTriagePending(src, relPath, { patchOnce }) {
  let out = src;

  // 1) aUt 启用 built-in kitsune 智能体跑助手会话（保持 echo 禁用）
  out = patchOnce(out, relPath, {
    label: 'bots-tp-aut-add-kitsune',
    find: 'antigravity:Hc,gemini:{tools:!1,skill:!1,reason:"no-session"}',
    replace: 'antigravity:Hc,kitsune:Hc,gemini:{tools:!1,skill:!1,reason:"no-session"}',
    already: 'antigravity:Hc,kitsune:Hc,',
  });

  // 2) wJ 编辑表单：物理移除云端/多人「额度来源」下拉（保留 za / chat.assistants.jay.chatOnly 内联提示；不改保存载荷）
  out = patchOnce(out, relPath, {
    label: 'bots-tp-wj-drop-credit-row',
    find: 'o.jsx(bn,{label:h("chat.assistants.credit"),hint:za??(e&&ba(e.uid)?h("chat.assistants.jay.chatOnly"):void 0),tone:za?"err":"note",data:"credit",children:n?o.jsx(pi,{children:h(`chat.assistants.credit.${N.credit||"auto"}`)}):o.jsx(aa,{phone:g,title:h("chat.assistants.credit"),value:N.credit,options:Q,onChange:ke=>he(Te(ke))})})',
    replace: '(za||e&&ba(e.uid))&&o.jsx("p",{role:za?"alert":void 0,className:`px-3.5 py-2 text-dense leading-snug ${za?"text-[var(--th-err)]":"text-fg-4"}`,"data-chat-staff-note":"credit-removed",children:za??h("chat.assistants.jay.chatOnly")})/*kitsune-bots-no-credit-wj-v1*/',
    already: '/*kitsune-bots-no-credit-wj-v1*/',
  });

  // 3) cOn 新建表单：物理移除云端/多人「额度来源」下拉（不改保存载荷）
  out = patchOnce(out, relPath, {
    label: 'bots-tp-con-drop-credit-row',
    find: ',o.jsx(bn,{label:l("chat.assistants.credit"),data:"credit",children:o.jsx(aa,{phone:h,title:l("chat.assistants.credit"),value:P,options:Ie,onChange:nt=>Ye(nt),disabled:Y})})',
    replace: '/*kitsune-bots-no-credit-con-v1*/',
    already: '/*kitsune-bots-no-credit-con-v1*/',
  });

  return out;
}

export function patchBotsServerMain(src, relPath, { patchOnce }) {
  // 后端 Svc 启用 "kitsune":vQ（保持 echo 禁用；不改 agents.json / make-agents.mjs）
  return patchOnce(src, relPath, {
    label: 'bots-sm-svc-add-kitsune',
    find: '"antigravity":vQ,"gemini":{"tools":false,"skill":false,"reason":"no-session"}',
    replace: '"antigravity":vQ,"kitsune":vQ,"gemini":{"tools":false,"skill":false,"reason":"no-session"}',
    already: '"antigravity":vQ,"kitsune":vQ,',
  });
}

export function patchBotsForFile(src, relPath, ctx) {
  const norm = String(relPath || '').replace(/\\/g, '/');
  if (RZ_RE.test(norm)) return patchBotsReadingZoom(src, relPath, ctx);
  if (DA_RE.test(norm)) return patchBotsDesktopApp(src, relPath, ctx);
  if (JA_RE.test(norm)) return patchBotsJa(src, relPath, ctx);
  if (TP_RE.test(norm)) return patchBotsTriagePending(src, relPath, ctx);
  if (SM_RE.test(norm)) return patchBotsServerMain(src, relPath, ctx);
  return src;
}

export default patchBotsForFile;
