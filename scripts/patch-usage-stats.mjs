// scripts/patch-usage-stats.mjs
// 独立幂等补丁模块：修正「上下文与用量」弹窗 / 底部状态条 / 上下文明细报错的展示与最小服务端缺陷。
// 详见 docs/usage-stats-findings.md（A/B/C/D 四节）。
//
// 目标文件：
//   1) vendor/renderer/assets/back-link-*.js（渲染层）
//      - kitsuneSummarizeTraffic: 当「本轮」(turnId 分组) 覆盖了会话全部行时标记 turnCoincides
//        （本会话 184 条用量事实共用同一个 turnId=kswarm trigger_task_id，导致 本轮==本会话）
//      - HUD 表头/合计行：turnCoincides 时显示「本轮累计」并在 title 说明口径
//      - HUD 缓存段：turnCoincides 时 title/aria 标为「会话缓存命中率」
//      - HUD 实时 t/s：有真实 liveUsage.outputTokens 时优先用真实值（kitsuneLiveTokenCount）
//      - 上下文明细错误：stderr 为 "No conversation found with session ID: …" 时给出友好提示
//   2) vendor/server-main.cjs（服务端）
//      - ZZr(): contextBreakdown 的 workdir 优先用 sessionStore 记录的原始 workdir (g4.workdir)，
//        避免用运行期 workdirForSession 的漂移值（F:\mycode\Kitsune）起 `claude --resume` 子进程，
//        因 cwd slug 不匹配 transcript 目录而 exit 1 "No conversation found with session ID"。
//
// 用法（由集成者在 scripts/patch-ui.mjs / scripts/purify-server.mjs 里调用，见文档）：
//   import { patchUsageStatsRenderer, patchUsageStatsServer, apply } from './patch-usage-stats.mjs';
//   s = patchUsageStatsRenderer(s, relPath, { patchOnce, stats });
//   src = patchUsageStatsServer(src, 'server-main.cjs', { patchOnce });
//   apply(src, relPath, { patchOnce }) 会自动按 relPath 分派。

export const USAGE_STATS_MARKER = '/*kitsune-usage-stats-v1*/';

const RENDERER_RE = /^assets[\\/]back-link-[^\\/]+\.js$/;
const SERVER_RE = /(^|[\\/])server-main\.cjs$/;

/** 默认 patchOnce（与 patch-ui.mjs / patch-bots.mjs 签名一致）。 */
function defaultPatchOnce(src, fileLabel, { label, find, replace, already }) {
  if (already && typeof already === 'string' && src.includes(already)) return src;
  const candidates = Array.isArray(find) ? find : [find];
  for (const needle of candidates) {
    if (typeof needle !== 'string' || !needle.length) {
      throw new Error(`[patch-usage-stats] invalid find in ${fileLabel}: ${label}`);
    }
    const idx = src.indexOf(needle);
    if (idx === -1) continue;
    if (src.indexOf(needle, idx + needle.length) !== -1) {
      throw new Error(`[patch-usage-stats] anchor matched multiple times in ${fileLabel}: ${label}`);
    }
    return src.slice(0, idx) + replace + src.slice(idx + needle.length);
  }
  throw new Error(`[patch-usage-stats] anchor not found in ${fileLabel}: ${label}`);
}

function callPatchOnce(patchOnce, src, relPath, opts) {
  const fn = typeof patchOnce === 'function' ? patchOnce : defaultPatchOnce;
  return fn(src, relPath, opts);
}

// ---------------------------------------------------------------------------
// Renderer: kitsuneSummarizeTraffic → 标记 turnCoincides
// 原代码（back-link-CjrrYOzb.js，kitsuneSummarizeTraffic 内）：
//   const valid=list.filter(o=>o&&o.usage!=="failed"),newest=valid[0]||null;
//   const turn=newest?valid.filter(o=>o===newest||newest.turnId!=null&&o.turnId===newest.turnId):[];
//   ...
//   const extra={agent:newest?.agent||null,latestTurnId:newest?.turnId??null,...
// 当 valid 全部共享同一 turnId 时 turn 长度 === valid 长度 → 本轮 == 本会话。
// ---------------------------------------------------------------------------
function patchRendererSummary(src, relPath, { patchOnce }) {
  let out = src;
  out = callPatchOnce(patchOnce, out, relPath, {
    label: 'usage-stats-summary-turn-coincides',
    find:
      'const valid=list.filter(o=>o&&o.usage!=="failed"),newest=valid[0]||null;const turn=newest?valid.filter(o=>o===newest||newest.turnId!=null&&o.turnId===newest.turnId):[];',
    replace:
      'const valid=list.filter(o=>o&&o.usage!=="failed"),newest=valid[0]||null;const turn=newest?valid.filter(o=>o===newest||newest.turnId!=null&&o.turnId===newest.turnId):[];' +
      `${USAGE_STATS_MARKER}const turnCoincides=!!(valid.length>0&&turn.length===valid.length&&newest?.turnId!=null);`,
    already: `${USAGE_STATS_MARKER}const turnCoincides=!!(valid.length>0&&turn.length===valid.length&&newest?.turnId!=null);`,
  });
  out = callPatchOnce(patchOnce, out, relPath, {
    label: 'usage-stats-summary-extra-turnCoincides',
    find: 'const extra={agent:newest?.agent||null,latestTurnId:newest?.turnId??null,',
    replace: 'const extra={agent:newest?.agent||null,latestTurnId:newest?.turnId??null,turnCoincides,',
    already: 'const extra={agent:newest?.agent||null,latestTurnId:newest?.turnId??null,turnCoincides,',
  });
  return out;
}

// ---------------------------------------------------------------------------
// Renderer: kitsuneRightHud 里的派生值
// 原代码：
//   const spd=tr&&tr.state==="known"?tr:null,turnU=tr?.turn??null,sessU=tr?.session??null;
//   const isPrevTurn=!!(n&&turnU&&liveTaskId&&tr.latestTurnId!==liveTaskId);
// 追加 turnCoincides 派生；并让 hitPct 在 coincides 时保持同一数值（仅语义标注）。
// ---------------------------------------------------------------------------
function patchRendererHudDerived(src, relPath, { patchOnce }) {
  let out = src;
  out = callPatchOnce(patchOnce, out, relPath, {
    label: 'usage-stats-hud-turn-coincides',
    find: 'const isPrevTurn=!!(n&&turnU&&liveTaskId&&tr.latestTurnId!==liveTaskId);',
    replace:
      'const isPrevTurn=!!(n&&turnU&&liveTaskId&&tr.latestTurnId!==liveTaskId);' +
      `${USAGE_STATS_MARKER}const turnCoincides=!!(tr?.turnCoincides&&turnU&&sessU);`,
    already: `${USAGE_STATS_MARKER}const turnCoincides=!!(tr?.turnCoincides&&turnU&&sessU);`,
  });
  return out;
}

// ---------------------------------------------------------------------------
// Renderer: HUD 表头列名：turnCoincides 时 "本轮" → "本轮累计"
// 原代码：
//   t.jsx("span",{children:isPrevTurn?L("上一轮","前回","Last turn"):L("本轮","今回","This turn")})
// ---------------------------------------------------------------------------
function patchRendererHeaderLabel(src, relPath, { patchOnce }) {
  return callPatchOnce(patchOnce, src, relPath, {
    label: 'usage-stats-hud-header-label',
    find:
      't.jsx("span",{children:isPrevTurn?L("上一轮","前回","Last turn"):L("本轮","今回","This turn")})',
    replace:
      't.jsx("span",{title:turnCoincides?L("本轮内所有调用共用同一 turnId，与“本会话”是同一批数据；下方合计即会话累计","今回の全呼び出しが同じ turnId のためセッション累計と同じ","All calls in this turn share one turnId, so this equals the session total"):void 0,children:isPrevTurn?L("上一轮","前回","Last turn"):turnCoincides?L("本轮累计","今回累計","Turn total"):L("本轮","今回","This turn")})',
    already: 'turnCoincides?L("本轮累计","今回累計","Turn total"):L("本轮","今回","This turn")',
  });
}

// ---------------------------------------------------------------------------
// Renderer: 合计行 title 追加口径提示（coincides 时）
// 原代码：
//   useRow(L("合计","合計","Total"),null,u=>u.total,"is-total")
// ---------------------------------------------------------------------------
function patchRendererTotalRow(src, relPath, { patchOnce }) {
  return callPatchOnce(patchOnce, src, relPath, {
    label: 'usage-stats-hud-total-row-title',
    find: 'useRow(L("合计","合計","Total"),null,u=>u.total,"is-total")',
    replace:
      'useRow(turnCoincides?L("合计（本轮=会话）","合計（今回=セッション）","Total (turn = session)"):L("合计","合計","Total"),null,u=>u.total,"is-total")',
    already: 'useRow(turnCoincides?L("合计（本轮=会话）"',
  });
}

// ---------------------------------------------------------------------------
// Renderer: 缓存命中率行 title（coincides 时说明为会话口径）
// 原代码：
//   textRow(L("缓存命中率","キャッシュ率","Cache hit rate"),pctText(turnU),pctText(sessU),"is-rule"),
// ---------------------------------------------------------------------------
function patchRendererHitRowTitle(src, relPath, { patchOnce }) {
  return callPatchOnce(patchOnce, src, relPath, {
    label: 'usage-stats-hud-hit-row-title',
    find:
      'textRow(L("缓存命中率","キャッシュ率","Cache hit rate"),pctText(turnU),pctText(sessU),"is-rule")',
    replace:
      'textRow(L("缓存命中率","キャッシュ率","Cache hit rate"),pctText(turnU),pctText(sessU),"is-rule",turnCoincides?L("本轮=本会话（同一 turnId）","今回=セッション（同一 turnId）","Turn = session (same turnId)"):void 0)',
    already: 'turnCoincides?L("本轮=本会话（同一 turnId）"',
  });
}

// ---------------------------------------------------------------------------
// Renderer: 底部状态条缓存段的 aria/title（coincides 时说明是会话命中率）
// 原代码（HUD 按钮）：
//   hasCacheSeg&&t.jsxs("span",{className:"kitsune-hud-seg is-cache","data-composer-cache":"",...
// ---------------------------------------------------------------------------
function patchRendererCacheSegTitle(src, relPath, { patchOnce }) {
  return callPatchOnce(patchOnce, src, relPath, {
    label: 'usage-stats-hud-cache-seg-title',
    find: 't.jsxs("span",{className:"kitsune-hud-seg is-cache","data-composer-cache":"",',
    replace:
      't.jsxs("span",{title:turnCoincides?L("会话缓存命中率（本轮=本会话）","セッションのキャッシュ率（今回=セッション）","Session cache hit rate (turn = session)"):void 0,className:"kitsune-hud-seg is-cache","data-composer-cache":"",',
    already: 't.jsxs("span",{title:turnCoincides?L("会话缓存命中率（本轮=本会话）"',
  });
}

// ---------------------------------------------------------------------------
// Renderer: 实时 t/s 优先用真实 liveUsage.outputTokens
// 原代码（kitsuneRightHud 内）：
//   liveEstTok=e?.liveEstTokens??0,
// 改为：若有真实 usage 输出 token（liveUsage.outputTokens / output），以它和估算取大。
// 注意 liveUsage 来自 Sxe 透传的 e.liveUsage（原样 usage 对象）。
// ---------------------------------------------------------------------------
function patchRendererLiveEst(src, relPath, { patchOnce }) {
  return callPatchOnce(patchOnce, src, relPath, {
    label: 'usage-stats-hud-live-est-tokens',
    find: 'liveEstTok=e?.liveEstTokens??0,',
    replace:
      'liveEstTok=kitsuneLiveTokenCount(e?.liveEstTokens??0,e?.liveUsage??null,e?.liveUsage?.agent??e?.agent??null),',
    already: 'liveEstTok=kitsuneLiveTokenCount(e?.liveEstTokens??0,e?.liveUsage??null',
  });
}

// ---------------------------------------------------------------------------
// Renderer: 上下文明细错误——"No conversation found with session ID" 友好化
// 原代码（kitsuneRightHud 内）：
//   bd.state==="error"&&t.jsxs("div",{className:"kitsune-hpop-bd-err",children:[t.jsx("span",{children:bd.error}),
// 改为：把 bd.error 映射成中文提示（保留原始错误在 title）。
// ---------------------------------------------------------------------------
function patchRendererBdError(src, relPath, { patchOnce }) {
  return callPatchOnce(patchOnce, src, relPath, {
    label: 'usage-stats-hud-bd-error-friendly',
    find:
      'bd.state==="error"&&t.jsxs("div",{className:"kitsune-hpop-bd-err",children:[t.jsx("span",{children:bd.error}),',
    replace:
      'bd.state==="error"&&t.jsxs("div",{className:"kitsune-hpop-bd-err",children:[t.jsx("span",{title:bd.error,children:/No conversation found with session ID/i.test(String(bd.error||""))?L("暂时读不到上下文明细：会话工作目录与记录不一致，已改用原工作目录重试（请点刷新）","コンテキスト内訳を読めません：セッションの作業ディレクトリが記録と一致しません（再試行してください）","Could not read context breakdown: session working directory drifted; retry with the original one"):bd.error}),',
    already: '/No conversation found with session ID/i.test(String(bd.error||""))',
  });
}

export function patchUsageStatsRenderer(src, relPath, { patchOnce, stats } = {}) {
  let out = src;
  out = patchRendererSummary(out, relPath, { patchOnce });
  out = patchRendererHudDerived(out, relPath, { patchOnce });
  out = patchRendererHeaderLabel(out, relPath, { patchOnce });
  out = patchRendererTotalRow(out, relPath, { patchOnce });
  out = patchRendererHitRowTitle(out, relPath, { patchOnce });
  out = patchRendererCacheSegTitle(out, relPath, { patchOnce });
  out = patchRendererLiveEst(out, relPath, { patchOnce });
  out = patchRendererBdError(out, relPath, { patchOnce });
  if (out !== src && stats) stats.applied = (stats.applied || 0) + 1;
  return out;
}

// ---------------------------------------------------------------------------
// Server: ZZr() 的 workdir 优先级
// 原代码（vendor/server-main.cjs，ZZr 内）：
//   return f10["contextBreakdown"]({"sessionId":g4?.["nativeSessionId"]||d10,
//     "workdir":b10["workdir"]||g4?.["workdir"]||a10["workdir"], ...})
// 改为：
//   "workdir":g4?.["workdir"]||b10["workdir"]||a10["workdir"]
// g4 是 sessionStore.get(agent,sid) 的 record.json，workdir 在会话创建时固定写入（本会话为 F:\mycode），
// 不会随 sessionWorkdirs / kswarm 的临时 cwd 漂移；claude 按 cwd slug 找 transcript，
// 用漂移值 F:\mycode\Kitsune 会找不到 F--mycode\d90f7e0c….jsonl → exit 1。
// ---------------------------------------------------------------------------
export function patchUsageStatsServer(src, relPath, { patchOnce, stats } = {}) {
  const out = callPatchOnce(patchOnce, src, relPath, {
    label: 'usage-stats-server-breakdown-workdir',
    find: '"workdir":b10["workdir"]||g4?.["workdir"]||a10["workdir"],"model":g4?.["model"]??null,"env":b10["env"]',
    replace: `${USAGE_STATS_MARKER}"workdir":g4?.["workdir"]||b10["workdir"]||a10["workdir"],"model":g4?.["model"]??null,"env":b10["env"]`,
    already: `${USAGE_STATS_MARKER}"workdir":g4?.["workdir"]||b10["workdir"]||a10["workdir"],"model":g4?.["model"]??null,"env":b10["env"]`,
  });
  if (out !== src && stats) stats.applied = (stats.applied || 0) + 1;
  return out;
}

/** 通用分派：按 relPath 选择渲染层或服务端补丁。 */
export function apply(src, relPath, { patchOnce, stats } = {}) {
  const norm = String(relPath || '').replace(/\\/g, '/');
  if (RENDERER_RE.test(norm)) return patchUsageStatsRenderer(src, relPath, { patchOnce, stats });
  if (SERVER_RE.test(norm)) return patchUsageStatsServer(src, relPath, { patchOnce, stats });
  return src;
}

export default apply;
