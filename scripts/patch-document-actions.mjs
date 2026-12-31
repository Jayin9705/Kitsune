// scripts/patch-document-actions.mjs
// 独立补丁模块：把会话消息菜单「记为事项」改成真正「保存为文档」，并保证创建后刷新/打开文档列表。
// 只修改 scripts/patch-document-actions.mjs 归属的文件；由集成 worker 在 patch-ui 里调用。
//
// 真实链路（vendor/renderer/assets/triage-pending-*.js，已从真实源码切出核实）：
//   菜单项 chat.item.capture.menu -> Cot({room,message,onClose}) -> 弹窗 v5（任务/事项创建）
//   文档创建 API：wO(client,{kind:"page",title,text}) -> 帧 {type:"spaceDocCreate"} -> 服务端 q5.create()
//   文档列表刷新：JV(client)（async） -> Xd(client,{kinds:["page","table","collection"],limit:500})
//                 -> 帧 {type:"spaceDocsList",query:{kinds:["page","table","collection"],limit:500}}
//                 -> yO(client,docs) + ya.setState({docs,folders,root,loaded:!0,failed:!1,listTick+1})
//                 -> 失败时内部 catch 置 {loaded:!0,failed:!0}（不抛错，需外部检测 listTick/failed）
//   打开文档：us() 返回模块级 gw（由 L6s 注册，**不是 React hook**），有 openDoc(id,snap)；
//             兜底 ya.getState().openDoc(id,snap)（不假设存在，缺失要报错）
//   React hook 只有 W()（= p.useContext(Mse)），必须在组件顶层调用。
//   布局：真实 Cot 中 phone 分支 o.jsx(v5,{layout:"sheet"}) 外面没有 wce；
//         desktop 分支外面已经包了一层 o.jsx(wce,{...})。所以 desktop 分支整体替换成
//         KitsuneSaveDocDialog（自带一层 wce），不能只换 children 否则嵌套两个 dialog。
//   列表空标题：真实测试文档 cc48747d95 title=""（磁盘数据不动），在 JV 里对 docs 做展示层
//              标题归一化，空标题回退「未命名文档」并保留原 id 可检索；query 已含 "page"，不改。

export const PATCH_MARKER = '/*kitsune-doc-actions-v1*/';
export const APPLICABLE_RE = /^assets[\\/]triage-pending-[^\\/]+\.js$/;

/** 纯函数：构造 spaceDocCreate 的真实 payload（page 文档），标题为空时兜底。 */
export function buildDocCreatePayload(title, text) {
  const t = String(title ?? '').replace(/\s+/g, ' ').trim() || '未命名文档';
  return { kind: 'page', title: t, text: String(text ?? '') };
}

/** 注入的对话框组件源码（使用 triage-pending 模块作用域里已有的标识符）。 */
export const DIALOG_SOURCE =
`${PATCH_MARKER}
function KitsuneSaveDocDialog({room:e,message:m,description:desc,onClose:close}){
const ctx=W(),cl=ctx.client,toast=ctx.toast;
const navTop=us();
const[title,setTitle]=p.useState(()=>{try{return String((bWn(e,m).title||"")).trim()}catch{return""}});
const[text,setText]=p.useState(()=>String(m&&m.text?m.text:""));
const[busy,setBusy]=p.useState(false);
const[err,setErr]=p.useState(null);
const[saved,setSaved]=p.useState(null);
const save=async()=>{
if(busy)return;
const tt=saved?saved.title:((String(title||"").replace(/\\s+/g," ").trim())||"未命名文档");
const body=String(text||"");
setBusy(true);setErr(null);
let res=saved?{ok:true,id:saved.id,snap:saved.snap}:null;
if(!res){
try{res=await wO(cl,{kind:"page",title:tt,text:body})}catch(ex){setBusy(false);setErr("保存失败："+((ex&&ex.message)||"网络错误"));return}
if(!res||!res.ok||!res.id){setBusy(false);setErr("保存失败："+((res&&res.error)||"未知错误"));return}
setSaved({id:res.id,snap:res.snap,title:tt});
}
const gs=()=>typeof ya!=="undefined"&&ya&&ya.getState?ya.getState():null;
const st0=gs(),tick0=st0&&typeof st0.listTick==="number"?st0.listTick:null;
let rf=null;
try{await JV(cl)}catch(ex){rf=(ex&&ex.message)||"列表刷新失败"}
if(!rf){const st1=gs();if(st1&&(st1.failed===!0||(tick0!==null&&typeof st1.listTick==="number"&&st1.listTick===tick0)))rf="列表刷新失败"}
let of=null;
try{const nav=us()||navTop;const st=gs();const opener=nav&&typeof nav.openDoc==="function"?nav.openDoc.bind(nav):(st&&typeof st.openDoc==="function"?st.openDoc.bind(st):null);if(!opener)throw new Error("未找到打开文档的入口");opener(res.id,res.snap!==undefined?res.snap:null)}catch(ex){of=(ex&&ex.message)||"打开失败"}
if(rf||of){
const parts=[];if(rf)parts.push("列表刷新失败");if(of)parts.push("打开失败("+of+")");
setErr("已保存，"+parts.join("、")+"；文档ID："+res.id+"（可在文档页搜索该 ID）");
setBusy(false);return;
}
try{if(toast)toast("已保存为文档："+tt,true)}catch{}
setBusy(false);
if(close)close();
};
const box={display:"block",width:"100%",boxSizing:"border-box",marginBottom:"10px",padding:"8px 10px",borderRadius:"8px",background:"var(--th-rail,#2a2a2a)",color:"inherit",border:"1px solid var(--edge-subtle,#444)",fontSize:"14px",outline:"none"};
const cap={fontSize:"12px",opacity:.7,marginBottom:"4px"};
const bodyJsx=o.jsx("div",{children:[
o.jsx("div",{style:cap,children:"标题"}),
o.jsx("input",{value:title,placeholder:"文档标题",onChange:ev=>setTitle(ev.currentTarget.value),style:{...box,height:"34px"}}),
o.jsx("div",{style:cap,children:"内容"}),
o.jsx("textarea",{value:text,placeholder:"文档内容",rows:8,onChange:ev=>setText(ev.currentTarget.value),style:{...box,minHeight:"140px",resize:"vertical",lineHeight:1.5}}),
err?o.jsx("div",{role:"alert",style:{color:"#ff6b6b",fontSize:"13px",marginBottom:"8px"},children:err}):null,
o.jsx("div",{style:{display:"flex",justifyContent:"flex-end",gap:"8px"},children:[
o.jsx("button",{type:"button",disabled:busy,onClick:close,style:{padding:"6px 14px",borderRadius:"8px",background:"transparent",color:"inherit",border:"1px solid var(--edge-subtle,#444)",cursor:"pointer"},children:"取消"}),
o.jsx("button",{type:"button",disabled:busy,onClick:save,"data-kitsune-save-doc":"",style:{padding:"6px 14px",borderRadius:"8px",background:"#4f8cff",color:"#fff",border:"none",cursor:"pointer",opacity:busy?.6:1},children:busy?"保存中…":(saved?"重试刷新/打开":"保存为文档")})
]})
]});
return o.jsx(wce,{open:!0,onClose:close,title:"保存为文档",description:desc,children:bodyJsx});
}
`;

/** 纯函数：从补丁后的源码里抽出注入组件源码（供行为测试用）。 */
export function extractInjectedDialog(src) {
  const start = src.indexOf(PATCH_MARKER);
  if (start === -1) return null;
  const end = src.indexOf('function Cot(', start);
  if (end === -1) return null;
  return src.slice(start, end);
}

/**
 * 对单个文件应用文档保存补丁。
 * @param {string} src 文件内容
 * @param {string} relPath 形如 assets/triage-pending-lCQ0IVcJ.js
 * @param {{patchOnce:Function, stats?:object}} ctx
 */
export function patchDocumentActionsForFile(src, relPath, { patchOnce, stats } = {}) {
  if (typeof src !== 'string' || !APPLICABLE_RE.test(String(relPath || ''))) return src;
  if (typeof patchOnce !== 'function') throw new Error('[doc-actions] patchOnce is required');
  if (src.includes(PATCH_MARKER)) {
    if (stats) stats.already = (stats.already || 0) + 1;
    return src;
  }
  const fileLabel = relPath;
  let out = src;

  // 1) 中文菜单项 / 弹窗标题文案：记为事项 -> 保存为文档
  out = patchOnce(out, fileLabel, {
    label: 'doc-actions-menu-label-zh',
    find: '"chat.item.capture.menu":"记为事项"',
    replace: '"chat.item.capture.menu":"保存为文档"',
    already: '"chat.item.capture.menu":"保存为文档"',
  });
  out = patchOnce(out, fileLabel, {
    label: 'doc-actions-heading-zh',
    find: '"chat.item.capture.heading":"记为事项"',
    replace: '"chat.item.capture.heading":"保存为文档"',
    already: '"chat.item.capture.heading":"保存为文档"',
  });

  // 2) Cot 弹窗（手机 sheet 布局）：外层没有 wce，组件自带一层 wce
  out = patchOnce(out, fileLabel, {
    label: 'doc-actions-cot-phone',
    find: 'r==="phone"?o.jsx(v5,{draftId:h,room:f,layout:"sheet",seed:u,lead:d,onClose:n})',
    replace: 'r==="phone"?o.jsx(KitsuneSaveDocDialog,{room:e,message:t,description:d,onClose:n})',
    already: 'o.jsx(KitsuneSaveDocDialog,{room:e,message:t,description:d,onClose:n})',
  });

  // 3) Cot 弹窗（桌面 dialog 布局）：整体替换外层 wce，避免嵌套两个 dialog
  out = patchOnce(out, fileLabel, {
    label: 'doc-actions-cot-dialog',
    find: ':o.jsx(wce,{open:i,onClose:l,title:a("chat.item.capture.heading"),description:d,children:o.jsx(v5,{draftId:h,room:f,layout:"dialog",seed:u,onClose:l})})',
    replace: ':o.jsx(KitsuneSaveDocDialog,{room:e,message:t,description:d,onClose:l})',
    already: 'o.jsx(KitsuneSaveDocDialog,{room:e,message:t,description:d,onClose:l})',
  });

  // 4) 注入对话框组件（放在 Cot 之前）
  out = patchOnce(out, fileLabel, {
    label: 'doc-actions-dialog-component',
    find: 'function Cot({room:e,message:t,onClose:n}){',
    replace: DIALOG_SOURCE + 'function Cot({room:e,message:t,onClose:n}){',
    already: PATCH_MARKER,
  });

  // 5) 文档列表空标题回退「未命名文档」（展示层归一化，保留原 id，磁盘数据不动）
  out = patchOnce(out, fileLabel, {
    label: 'doc-actions-docs-title-fallback',
    find: 'yO(e,t.docs),ya.setState(n=>({docs:t.docs,folders:t.folders,root:t.root,loaded:!0,failed:!1,listTick:n.listTick+1}))',
    replace: '(()=>{const __kd=t.docs.map(d=>d&&String(d.title||"").trim()?d:{...d,title:"未命名文档"});return yO(e,__kd),ya.setState(n=>({docs:__kd,folders:t.folders,root:t.root,loaded:!0,failed:!1,listTick:n.listTick+1}))})()',
    already: '__kd=t.docs.map',
  });

  return out;
}

export default patchDocumentActionsForFile;
