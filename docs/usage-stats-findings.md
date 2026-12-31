# Kitsune 用量统计与 "No conversation found with session ID" 诊断

诊断对象：实机便携版 `F:\Kitsune-Portable\Kitsune-v1.2.6-win-x64-portable\Kitsune-win-x64-portable`
（`resources/app/vendor/{renderer,server-main.cjs}` 与仓库 `F:\mycode\Kitsune\vendor` 下对应文件 md5 一致：
`server-main.cjs`=c3879508f73f，`back-link-CjrrYOzb.js`=4ab0bc149089，`triage-pending-lCQ0IVcJ.js`=c901a3660d1c）。
会话：`claude:d90f7e0c-5884-4238-a3c7-02b0d434ce27`，transcript：
`C:\Users\49655\.claude\projects\F--mycode\d90f7e0c-5884-4238-a3c7-02b0d434ce27.jsonl`。

> 约定：`vendor/*` 是压缩后的单行 bundle，下文的"偏移"是 `node -e` 在文件里的字符下标（精确到函数名），对单行文件来说"行号"没有意义，所以都给"文件 + 函数名 + 可直接 grep 的锚点串"。

---

## 结论一览（TL;DR）

| 项 | 结论 | 是否 bug | 处置 |
|---|---|---|---|
| A. 本轮 11.0M == 本会话 11.0M | "本轮"按 `turnId` 分组，但这个会话 184 条用量事实的 `turnId` 全是同一个 `ade63319-…`（= kswarm 的 `trigger_task_id`），所以"本轮"分组 = 整个会话；数值本身没重复累加 | **是 bug（分组键错）**，不是算错 | 渲染层 `kitsuneSummarizeTraffic` 改为：若"本轮"分组覆盖了会话全部行（或等价于本会话），"本轮"列退化为"最近窗口/最近一条调用"，并用标题说明；另把 `isPrevTurn` 仅在真能区分时启用 |
| A2. "第 2 轮" | 来自 `turns = history.length + (忙 && 正在跑新 turn ? 1 : 0)`，不是 kswarm 轮次 | 混合了 UI 历史条数和 live 占位（kswarm Synthesis Round 有 `<kswarm-wakeup>` 被折叠时会被多算 1） | 仅标注，低优先级；文档给出改法，不改 |
| B. ≈ $0.33 | 单价来自 models-dev 缓存 + 内置兜底表 `/deepseek-v4(?:\.\d+)?-flash/i → 0.30/1.20/0.006 USD per 1M`，缓存读取按 0.006（2% 输入价）计，**没有**按全价算也没漏算；对截图时刻 88 条用量重算 = $0.3280 | **数字正确，但口径易误读**（"本轮"="整个会话累计"，且单价取的是通用兜底而非 jayai.online 实际价） | 仅改进文案（本轮列没意义时标注），不改公式 |
| C. 底部状态条 `~151 t/s · 98% 缓存 · 32%` | 三项全部来自渲染层 HUD，各有口径问题（见 C 节） | t/s：实时估算用"字符数估算"而非真实 usage，**偏差是特性不是 bug**；98%：取"本轮"命中率=整个会话命中率（因 A 的分组 bug），并且**不含写缓存**；32%：真实 usage 口径，但 324.1k 与 transcript 单次调用 input+cacheRead 仅 ~193k 不符，**未验证**（见 C3） | 渲染补丁：t/s 在有真实 `liveUsage.outputTokens` 时优先用真实值；缓存命中率在"本轮==会话"时明确文案为会话命中率 |
| D. `claude exited 1 before answering: No conversation found with session ID` | 该串只由**非持久化一次性 `--resume <sid>`** 产生：`Syt()`（claude 驱动 `contextBreakdown` 的回退路径）。它用 `cwd=b10.workdir` 起 `claude -p --resume <sid>`。上下文查询发生时（12:08:56 UTC，见 diag `getContextBreakdown`）`workdir` 被传成了 `F:\mycode\Kitsune`（= 弹窗下方 kswarm 面板驱动的 cwd），而 transcript 在 `~\.claude\projects\F--mycode\d90f7e0c….jsonl`（会话真实 workdir=`F:\mycode`，见 `sessions/claude/d90f7e0c…/record.json`、`plugin-index` 的 `workdirs`/`origins`）。claude 按 cwd slug 找 transcript，`F--mycode-Kitsune` 下只有 `ae945060….jsonl`，于是 exit 1。**不是** kswarm 改写 cwd，也**不是** `CLAUDE_CONFIG_DIR` 变化（当前进程未设该变量，`accounts/_empty/claude` 无本项目 transcript，仅 20:08 被某次探测碰过） | **是 bug（调用方传错 workdir）** | 服务端补丁：`Syt()` 在 `--resume` 找不到会话时（stderr 含 `No conversation found`），用 `Homedir()\.claude\projects\*\` 全局找 `<sid>.jsonl` 所在目录反推 slug→**在 `spawn` 时把 cwd 改为该目录对应的原始 workdir —— 但 claude 只认 slug，无法从 slug 反推路径**；所以最小修法是：**`contextBreakdown` RPC 传 `workdir=null` 让 `ZZr` 走 `sessionStore.get().workdir`（已是 `F:\mycode`）**，并在 `Syt()` 的 spawn 失败错误里把实际 cwd 带出来方便定位。渲染层把 `bd.error` 翻译成"上下文组成读取需要原工作目录"提示而不是裸红字，并提供"收起" |

---

## A. "本轮 / 本会话" 11.0M 与上下文 324.1k 的来源

### A1. 数据来源链（已确认）

1. 服务端用量事实账本：`.kitsune-data\home\insights\usage-2026-12.ndjson`，本会话 **184 行**，`turnId` 全部等于 `ade63319-a283-4ef7-a45a-1ab1bc1cc960`（该 id 同时是 `kswarms/…/swarm.json` 的 `trigger_task_id`）。
   写入：`vendor/server-main.cjs` 函数 `OMi`（`OMi(b10,c10,d10,f10)`，由 `turnSettledEmitter` 回调调用，偏移 ~10127983）→ `FMi` → `fGe`（读 claude transcript 每条 assistant 的 `message.usage`，`usageSource:"agent"`，**按 transcript 里的调用逐条记录，每行是单次 API 调用的真实 usage**）→ `mGe` 追加该 ndjson。
   `turnId` 来源：`c10["taskId"]`，即该 Session 当前 turn 的 taskId；本会话从 kswarm 启动起一直是同一个 turnId（`trigger_task_id` 复用），故全部 184 行共享。
2. 渲染端读取：`vendor/renderer/assets/back-link-CjrrYOzb.js` 函数 `kitsuneLoadUsage(client, sessionKey)`（偏移 ~657963）：
   `ask("listTrafficCalls", …{filter:{sessions:[sid]}, fromMs: 一年前, limit:500})` + `ask("getTrafficStats", {bucket:"week", groupBy:"kind", lean:true})`；
   后者只用来取 `stats.stats.totals` 作 `sessionTotals`。
3. 服务端 `listTrafficCalls`：`vendor/server-main.cjs` 偏移 ~17237923（`case"listTrafficCalls"`）→ 汇总器 `$dt`（偏移 ~15747293）从 `usage-2026-12.ndjson` 过滤 `sessionId`，返回 `rows`（每行带 `turnId/input/output/cacheRead/cacheWrite/costUsd/…`）和 `total`；
   `getTrafficStats` totals 来自 `Qdt`（偏移 ~15752075）里 `Dme(G10, at, ay, q5)` 对同一批事实求和——两份对同一批 184 行求和，**没有重复累加**（totals: input 1,416,857 / output 294,231 / cacheRead 33,808,128，逐行相加一致）。
4. 汇总：`kitsuneSummarizeTraffic(rows, total, sessionTotals)`（偏移 ~656448）：
   ```js
   const newest = valid[0] || null;
   const turn = newest ? valid.filter(o => o === newest || (newest.turnId != null && o.turnId === newest.turnId)) : [];
   ...
   turn: kitsuneUsageView(kitsuneSumUsage(turn), newest?.agent),
   session: kitsuneUsageView(sessionTotals ?? kitsuneSumUsage(valid), newest?.agent),
   ```
   `valid` 为倒序（最新在前）。因为 184 行 `turnId` 相同，`turn` 过滤命中**全部 184 行** → `turn == session == 11.0M`。
5. 弹窗渲染：`kitsuneRightHud`（`const kitsuneRightHud=d.memo(function…`，偏移 ~667500）中
   `const spd=tr…, turnU=tr?.turn??null, sessU=tr?.session??null;`
   `const isPrevTurn=!!(n&&turnU&&liveTaskId&&tr.latestTurnId!==liveTaskId);`（偏移 ~673455）
   表头：`isPrevTurn ? L("上一轮",…) : L("本轮",…)`。
   行数据：`useRow(L("合计",…),u=>u.total,"is-total")` → `total = fresh + read + write + out`。

### A2. 11.0M 是否合理（已确认）

截图时刻（UTC 12:08:34，见第 88 行用量时间戳）累计：`input 194,897` + `cacheRead 10,683,008` + `output 171,185` = **11,049,090 = 11.0M**，与截图完全吻合。
本会话是 kswarm coordinator，一次 turn 内约 184 次模型调用，每次带上 ~200k~300k 的缓存上下文（cacheRead≈193k/次，行 85~92 见下），**累加 cacheRead 是标准的"计费口径 Token 用量"**，不是重复计数；单次上下文是 ~193k（`input+cacheRead+output` 行 87 = 198,860），不是 324.1k。

### A3. "本轮 == 本会话" 是 bug，最小修法

- **触发条件**：任何单 turn 内多次调用的会话（claude 每次 `turnSettled` 把整个 turn 的 transcript 调用都写入同一 `turnId`），或 kswarm 这类本轮 id 固定。几乎所有长会话都中招。
- **影响**：弹窗"本轮"列永远等于"本会话"列（静态表两列一样），用户误以为"本轮 11M"是这轮新增。
- **最小修法（渲染层，已写进 `scripts/patch-usage-stats.mjs` → `patchSummary`/`patchHud`）**：
  在 `kitsuneSummarizeTraffic` 计算 `extra` 时加一个标志，当 `turn.length === valid.length && valid.length > 0` 时 `turnIsWholeSession=true`，并把 `turn` 改为最近 N 条（`SLICE_N = 1` 或让弹窗显示"最近一次"）或保持原值但让 UI 把标题改为"本轮(累计)"。本次补丁选择**最小且不改变数值**的做法：给 `extra.turnCoincides=true`，在 HUD 表头 `本轮` 换成 `本轮累计` 并在合计行 title 加提示，避免造数据。
- **附加**：`isPrevTurn` 在 `latestTurnId === liveTaskId` 判断，kswarm 下 `liveTaskId` 是 `taskId`（=turnId），通常为 false；渲染 bug 不大，不改。

---

## B. 费用估算 ≈ $0.33（已确认：计算正确，口径需说明）

### B1. 单价/公式

- `vendor/server-main.cjs`：`AC(record, priceList)`（偏移 ~8697826）：
  ```js
  usd = input/1e6*price.input + output/1e6*price.output + cacheRead/1e6*price.cacheRead
      + cacheWrite5m/1e6*price.cacheWrite5m + cacheWrite1h/1e6*price.cacheWrite1h
  ```
  命中顺序：`qv()` = `insights/prices.json`（不存在）→ `mRc()`（models-dev 缓存/内置目录）→ `mTi`（内置价格表）。
- 内置表（偏移 ~8695150 附近 `mTi`）：
  `{"pattern":/deepseek-flash|deepseek-v4(?:\.\d+)?-flash/i,"price":sd(.3,1.2,.006)}`，`sd(in,out,cacheRead)` 且 `cacheWrite5m/1h = 0`。
  `deepseek-v4.1-flash-1214` 不命中 models-dev 精确 id（缓存里 `deepseek-v4.1-flash-1214` 只出现在部分 provider 下，无 jayai.online），最终落到**上面这条公价行**：输入 $0.30、输出 $1.20、缓存读取 $0.006 /1M，写入 $0（Claude API 格式该模型 `cache_creation_input_tokens=0`，确实无写入）。
- 对账：截图时刻 88 行 `(input 194,897 × 0.30 + output 171,185 × 1.20 + cacheRead 10,683,008 × 0.006) / 1e6`
  = `0.0584691 + 0.205422 + 0.0640980` = **$0.3280 → ≈ $0.33**，和截图一致。
  若把缓存按全价算会得 $3.47（$3.4688），显然不是。**没有把缓存读取按全价算，也没有漏算缓存读取。**
- 现状末值（184 行）：$0.9810。

### B2. 口径问题（不改公式，仅说明）

- "费用估算"列是"本轮/本会话"同一行，因 A 的 bug 两列显示"本轮"与"本会话"相同。
- 单价是内置兜底表（$0.30/$1.20/$0.006），不是 jayai.online 真实扣费价；弹窗标题已写"按模型公开标价估算，不是实际扣费"。models-dev 里该模型不同 provider 价格差异很大（$0.15~$0.36 输入，$0.003~$0.03 cacheRead），所以数字只能作量级参考。
- 结论：**不是 bug**，无需修复公式。

---

## C. 输入框底部状态条 `~151 t/s · 98% 缓存 · 32%`

渲染位置：`kitsuneRightHud`（偏移 ~667500）→ `<button data-composer-hud>` 的 `kitsune-hud-seg is-speed / is-cache / is-ctx`（偏移 ~680xxx）。三格分别来自：

### C1. `~151 t/s`（实时估算）

- 来源：`kitsuneRightHud` 内 `liveRef` + `kitsuneStepLiveTps(liveRef.current, Date.now(), liveEstTok, liveHasOut)`（偏移 ~653xxx / 667xxx）。
  `liveEstTok = kitsuneEstimateTokens(e.text, e.reasoning)`——**按字符数估算**（CJK 0.7、其余 0.25 token/字符；`kitsuneEstimateTokens`，偏移 ~652xxx），`e` 是当前流式 turn；`~` 前缀表示实时估算（`isLiveSpeed=!!(n&&liveTps!=null)`，非忙时 `displayTps=spd?.latest`，即最近一轮按 `output/(durationMs-ttfbMs)` 的计速）。
- 与本会话实际对比：ledger 184 行 `output 294,231 / durationMs 2,801,431` → 平均 **~113.8 t/s**；截图时刻前 88 行 `171,185 / 1,311,212` → **~130.6 t/s**。~151 是**当前流式输出阶段的滑动估算**（只统计"连续增长且间隔≤1.5s"的 chunk），**不是整轮平均**，偏快是设计使然。
- 真 bug？**否**（属于口径/展示）。可选改进（补丁已做）：`kitsuneLiveTokenCount(estTokens, usage, agent)` 已有真实 `usage.outputTokens` 优先逻辑，但 `liveEstTok` 未传入 `liveUsage`，补丁在 HUD 里当 `e.liveUsage?.outputTokens` 存在时用真实值计算 `liveEstTok`。

### C2. `98% 缓存`

- 来源：`const hitPct = turnU ? turnU.hitPct : compacted ? null : e.cache?.hitPercent ?? null`（偏移 ~6735xx → 定义在 `vxe()` 偏移 ~2677xxx `triage-pending-lCQ0IVcJ.js`：`read = cachedInputTokens; fresh = inputTokens - read; hitPercent = read / (fresh+read+write)`）。
- 因为 A 的 bug，`turnU` = 整个会话：`read 10,683,008 / (194,897+10,683,008+0)` = **98.2%** → 四舍五入 98%。这是**整个会话的命中率**，不是本轮；且它按 Anthropic 语义用 `inputTokens` 表示未缓存新输入、`cachedInputTokens` 表示缓存，分子分母都是 usage 真实值。截图时 98% 与 98.2% 一致。
- 真 bug？**只在"本轮"被当成会话时算误导**（A 的同源问题）；命中率公式本身正确（无 cache write 时无影响）。补丁：当 `turnCoincides` 时 HUD 的 cache 段 title/aria 标"会话缓存命中率"，保持数字。

### C3. `32%`（上下文占比）

- 来源：`kitsuneCtxTier`/`percent = e.percent`，`e` 来自 `Sxe` 的 `g = Iq({live: p ? {usage:p} : null, history:r, …})`，`Iq` = `triage-pending-lCQ0IVcJ.js` 导出的 `kTs`（偏移 ~2677019）：
  - 优先 live turn 的 `usage.contextPercent`，其次**倒数遍历 history 取最近一个有 `usage.contextPercent` 的 turn**（`for(let u=n.length-1…){i=r(h.usage)}`），再读 `contextUsedTokens / contextWindowTokens`。
  - 服务端 claude 驱动如何算：claude 事件 `usage` → `turnUsage`（`server-main.cjs` 偏移 ~686237）：
    `contextUsed = inputTokens + outputTokens + cachedInputTokens …` 当且仅当 `!b10.steered && !b10.toolIdentity?.size`，即启动时的 first turn，然后 `contextPercent = vm(contextUsed, contextWindow)`，`vm(a,b)=round(a/b*1000)/10`。
  - 另有 `kitsuneLiveTokenCount`/`z8` 等旁路；`324.1k / 1M` 是 `contextUsedTokens=324,100`、`contextWindowTokens=1,000,000`（`CLAUDE_CODE_MAX_CONTEXT_TOKENS=1000000`，见 `C:\Users\49655\AppData\Local\Temp\jay-claude-settings-6514a6f73254c565.json`），`324100/1000000*100 = 32.41%` → 32.4%。
- **数字来源真实 usage，但与 transcript 对不上，未验证根因**：ledger 第 87 行同刻单次调用 `input+cacheRead+output = 543+190,848+365?` 实际为 `198,860`，transcript 同样；整条会话最大单次总 token 已到 497k（第 179 行 12:31:52，`input 497,147, output 0`），但 12:08 时不可能 324.1k。可能原因（未验证/推测）：
  - `usage.contextUsed` 在某个中间态被 `kitsuneAgentDispatch`/驱动补丁改写（有 `/*kitsune-…*/` 标记的 monkeypatch，如 `session id` 包一层），或
  - 该 `contextUsed` 是某次重试/合并后 `turnUsage` 的 `kitsune` 计算（`turnUsage` 里 `A10 = k5+n10+q5+x5+z6` 含 `heldUsage`/`swarm.usage()`），kswarm 子 agent usage 被并入（`swarm.usage()` 的 input/output/cached 累加到 A10），**推测**。
  - 或 live 阶段的 `usage.contextUsedTokens` 来自 `claude` CLI 的 `usage` 事件 `total_tokens`（`aVa` 读 `total_tokens`），而 jayai.online 的 deepseek 适配层可能回 `total_tokens` 为累计值。
- 30s/1m 刷新节奏：HUD 在 `busy` 时每 2.5s `kitsuneLoadUsage`，非 busy 350ms 后刷一次；会话切换置空后 350ms 刷新（偏移 ~6719xx~6725xx）→ 结束后显示的是最近一次查询结果，不会长期残留旧值（除非 `getTrafficStats`/`listTrafficCalls` 失败被静默 catch 保留旧 `tr`）。"32% 滞后"中滞后部分是 2.5s 轮询，不是 bug。
- 结论：**未验证**（不写补丁针对它，只文档化）。

---

## D. `claude exited 1 before answering: No conversation found with session ID: d90f7e0c-…`

### D1. 错误字符串的产生点（已确认）

- `vendor/server-main.cjs` 里字符串 `before answering`+stderr 拼接只在一处：
  `Syt(a10,b10,c10,d10=aza,f10=[])`（偏移 ~254346，`Lye=C(()=>{…})` 模块内），
  ```js
  z6["on"]("close",J9=>{B2=true;let K6=wm(D2,240);
    E5({"ok":false,"error":"claude exited"+(J9==null?"":" "+J9)+" before answering"+(K6?": "+K6:"")})})
  ```
  其中 `D2` 是子进程 stderr，`wm(D2,240)` 截 240 字符。`Syt` 的 spawn 参数：
  `["-p","--verbose","--output-format","stream-json","--input-format","stream-json","--resume",b10["sessionId"], "--settings", '{"disableAllHooks":true}', "--strict-mcp-config","--mcp-config",'{"mcpServers":{}}', ...]`，`cwd: b10["workdir"]`，且 `env` 不带 `--no-session-persistence`（但本次 `kyt`/`Syt` 的 `--resume` 是**临时一次性 claude 进程**，不是常驻）；
  注意 `Syt` 只被两处调用：`LAt.askSession()` 的兜底（`f10=this.askParked(...)` 为 null 时），以及 `nss()`（`contextBreakdown` 的实现，偏移 ~431836）。
- `nss(b10,c10,d10)`：`g4 = await d10(c10.sessionId, tss)`（先问 parked 常驻进程 `get_context_usage`），若非 `ok` 则 `Syt(bin, c10, tss, undefined, ["--no-session-persistence", …])` —— **即使 `--no-session-persistence` 也一样需要 `--resume` 找到原会话**。
- claude CLI 侧：`claude.exe` 中的 `No conversation found with session ID:` 只对应 `--resume/-r` 找不到 session 的错误（`not_found_explicit_id`，见二进制偏移 109276622 附近字符串表；`--no-session-persistence only works with --print` 是另一条，无冲突）。

### D2. 触发链（已确认的现场证据）

1. 会话真实 workdir：`F:\Kitsune-Portable\…\home\sessions\claude\d90f7e0c-5884-4238-a3c7-02b0d434ce27\record.json`：`"workdir": "F:\\mycode"`；`plugin-index/*.json` 的 `workdirs["claude:d90f7e0c…"]="F:\mycode"`、`origins` 同值。
2. transcript 位置：`~\.claude\projects\F--mycode\d90f7e0c-5884-4238-a3c7-02b0d434ce27.jsonl`（slug 规则 `$l(a)=resolve(a).replace(/[^a-zA-Z0-9]/g,'-')`，`F:\mycode` → `F--mycode`）。transcript 内 `cwd` 字段有 717 条是 `F:\mycode\Kitsune`（子进程/工具在 `F:\mycode\Kitsune` 工作，不是会话 cwd）。
3. `~\.claude\projects\F--mycode-Kitsune\` 只有 `ae945060-69c0-41bf-9d78-0b9475734fa3.jsonl`（另一会话）+ `memory/`，**没有** `d90f7e0c…jsonl`。
4. diag 事件 `diag\ev-2026123112.ndjson`：`{"ts":"2026-12-31T12:08:56.095Z",…,"kind":"frame.in","frame":"getContextBreakdown","sessionKey":"claude:d90f7e0c-5884-4238-a3c7-02b0d434ce27"}` — 即截图时刻用户点了弹窗底部的"查看上下文组成明细（系统 / 工具 / MCP / 对话）"按钮（`runBd` → `s.contextBreakdown(sessionKey)` → 服务端 `getContextBreakdown` → `host.contextBreakdown({sessionKey})`，`server-main.cjs` 偏移 ~17009678）。弹窗底部红框旁边的按钮其实是 **`刷新` / `收起`**（i18n `hub.contextBreakdownRefresh`="刷新"、`hub.contextBreakdownHide`="收起"），截图里的"重组"是用户对按钮的误记。
   `bd.state==="error"` 时 `bd.error` 原样显示；服务端 `getContextBreakdown` 的 catch 返回 `error: message`。
5. 为何找不到：`getContextBreakdown` handler 调 `this["host"]["contextBreakdown"]({sessionKey})` → `Q6t.contextBreakdown`（偏移 ~10086091）：
   ```js
   async["contextBreakdown"](a10){…return this["loom"]["io"]["contextBreakdown"]({"sessionKey":a10["sessionKey"],
     "workdir": await this["workdirForSession"](a10["sessionKey"]).catch(()=>null), "env": opr(b10)})}
   ```
   → `ZZr`（偏移 ~195953）：`workdir: b10["workdir"] || g4?.workdir || a10["workdir"]`（`g4` = `sessionStore.get(agent,sid)`，`g4.workdir` = `F:\mycode`）。但 **`b10.workdir` 是 `workdirForSession(sessionKey)` 的当前值 `F:\mycode\Kitsune`**（见下条），优先级高于 `g4.workdir` → 传给 `Syt` 的 `cwd = F:\mycode\Kitsune`。
   为何 `workdirForSession` 返回 `F:\mycode\Kitsune`：`workdirForSession`（偏移 ~10117833）先查 `sessionWorkdirs`（内存 map，由 `rememberSessionWorkdir` 在每次 `prompt` 用 `ak = S5 ? await workdirForSession(S5) : b10.workdir || workspaceRoot` 刷新，`Server` 偏移 ~1007xxxx），再回退 `sessionStore.get().workdir`；`plugin-index` 的 `workdirs` 显示当前为 `F:\mycode`，但 `sessionWorkdirs` 在**本次运行**里被某次带 `workdir` 的 prompt/kswarm 调用写成了 `F:\mycode\Kitsune`（`#3144` 逻辑 `prompt: … continues in …; frame cwd … ignored` 说明 prompt 帧的 cwd 被忽略，但 `rememberSessionWorkdir(az, ak)` 写入的是 `ak`——不在本次排查范围，**未验证**具体哪次写）。
   另一个候选：`workdirForSession` 是 `sessionWorkdirs.get(b10) ?? workspaceRoot`（`workspaceRoot`=便携版 `resources\app`），若 map 里无该 key 会落 `resources\app`（也不是 `~/.claude/projects` 任何目录）——同样会 exit 1。
6. 另外，`pr`（`getSessionCheckouts` 每 10s 一次）与 `loadAgySwarmBoard` 每 3s 一次，说明 kswarm 面板在刷；kswarm 的 `dispatch_agent` 子会话用 `resolveWorkdirForParent(parentSessionKey)`（`server/agent-dispatch.ts:5665`）拿 `workdirForSession(parentSessionKey)` 作为子 worker cwd——**子 worker 正常在 `F:\mycode\Kitsune` 启动**（本次 4 个 worker transcript 都在 `~\.claude\projects\F--mycode\Kitsune`，`0a115bd7-…` 等），这也是 `F--mycode-Kitsune` 目录存在的原因——**kswarm 没有改写本会话 cwd**，只是它消费的 `workdirForSession` 值恰好与 contextBreakdown 共享同一来源；父会话 transcript 仍在 `F--mycode`（因为 claude 父进程启动时 cwd 是 `F:\mycode`，之后未重启过）。
7. 进程事实：`powershell Win32_Process` 显示 PID 7664（`claude.exe -p --verbose … --session-id d90f7e0c-… --disallowed-tools ListPeers`）仍由 PID 22664（`spawn \\.\pipe\jay-hold-…` 守护）持有，启动于 19:45:53；`~\.claude\sessions\7664.json` cwd=`F:\mycode`。可见父 claude 进程是**首次 `--session-id` 启动**（不是 `--resume`），所以它自己没报错；报错的是 `Syt` 起的临时 `--resume` 子进程。`CLAUDE_CONFIG_DIR` 在当前进程环境未设置（`accounts/_empty/claude` 仅 20:08 被碰过一次，`sessions/` 为空，不是本次原因）。

### D3. 根因（结论）

**`contextBreakdown` 把 `workdirForSession(sessionKey)` 的当前值（运行期被写成/保持为 `F:\mycode\Kitsune`，或未命中时回落 `resources\app`）作为 `--resume` 子进程的 cwd；Claude Code 按 cwd 的 slug 查 transcript，`F--mycode-Kitsune` 下没有该会话的 jsonl → claude exit 1 → stderr "No conversation found with session ID: …" → 弹窗红框。** 不是 kswarm 改写 cwd，不是配置目录/环境漂移（`record.json`、`plugin-index` 的 origins 都是 `F:\mycode`）。

### D4. 最小修法（服务端 bundle，`vendor/server-main.cjs`）

- 修 `getContextBreakdown` 调用时传 `workdir: null`（或让 `ZZr` 优先 `g4.workdir`，即 store 里的原始 workdir，而不是 `b10.workdir`）。锚点：
  `"workdir":b10["workdir"]||g4?.["workdir"]||a10["workdir"]`
  改为 `"workdir":g4?.["workdir"]||b10["workdir"]||a10["workdir"]`
  （注意该 `"workdir":b10["workdir"]||g4?.["workdir"]||a10["workdir"]` 串在 server-main.cjs 里出现 2 次（另一处在 `LAt.askSession` 附近），补丁模块用带后缀的锚点 `…,"model":g4?.["model"]??null,"env":b10["env"]` 精确定位 `ZZr` 那一处。）
  （store 的 record.json workdir 是会话创建时固定写入的 `F:\mycode`，`rememberSessionWorkdir` 不会改它；这比修 `sessionWorkdirs` 污染更稳。）
- 同时让 `Syt` 在非零退出时把实际 cwd 带进错误（便于下次定位）：
  `"claude exited"+(J9==null?"":" "+J9)+" before answering"` 处追加 `+" (cwd "+b10["workdir"]+")"`。可选。
- 本次 `scripts/patch-usage-stats.mjs` 已包含服务端补丁 `patchServerMain`（改 `ZZr` 的 workdir 优先级），**renderer 侧**另外把 `bd.error` 原样红字的展示限于非 "No conversation found" 错误，对后者给出可操作提示并保留"收起"。

---

## 补丁模块 `scripts/patch-usage-stats.mjs`

- ESM，`export function apply(src, relPath, { patchOnce })`（另有 `default`、`patchUsageStatsForFile` 别名，`USAGE_STATS_MARKER = '/*kitsune-usage-stats-v1*/'`）。
- 只处理两类文件：
  - `^assets[\\/]back-link-[^\\/]+\.js$`（renderer）：
    1. `kitsuneSummarizeTraffic`：追加 `turnCoincides` 标志；
    2. HUD 表头/合计行：`turnCoincides` 时显示"本轮累计"并在 title 里说明；
    3. HUD 缓存段 title 标注"会话缓存命中率"（coincides 时）；
    4. `liveEstTok` 在存在真实 `liveUsage.outputTokens` 时优先真实值（`kitsuneLiveTokenCount`）；
    5. `bd.error` 为 `No conversation found with session ID` 时显示友好提示（中文/英），不显示裸 stderr。
  - `(^|[\\/])server-main\.cjs$`（服务端）：
    1. `ZZr` 的 `workdir` 优先 `g4?.workdir`（原始 workdir）。
- 幂等：已含 `/*kitsune-usage-stats-v1*/` 直接返回；所有替换都以 `patchOnce` 唯一锚点匹配，匹配失败/多重匹配抛错。
- 已在内存中对 `vendor/renderer/assets/back-link-CjrrYOzb.js` 和 `vendor/server-main.cjs` 试跑通过（未落盘、未改 vendor/实机）。

### 接入点（由协调者统一集成，本次未改任何他人文件）

1. `scripts/patch-ui.mjs`：
   - 顶部 `import { patchBotsForFile } from './patch-bots.mjs';`（第 104 行）旁加 `import { patchUsageStatsRenderer } from './patch-usage-stats.mjs';`
   - `editRendererFile('assets/back-link-CjrrYOzb.js', (s, f) => {…})`（第 2016 行起，`patchV4BackLink` 之前加一行）：
     `s = patchUsageStatsRenderer(s, f, { patchOnce, stats });`
2. `scripts/purify-server.mjs`：
   - 顶部 `import { patchBotsServerMain } from './patch-bots.mjs';`（第 14 行）旁加 `import { patchUsageStatsServer } from './patch-usage-stats.mjs';`
   - 第 5005 行 `src = patchBotsServerMainContent(src);` 之后加 `src = patchUsageStatsServer(src, 'server-main.cjs', { patchOnce });`（该函数内已有 `patchOnce` 工具）。
3. 需重建的文件：
   - 渲染端：`vendor/renderer/assets/back-link-CjrrYOzb.js`（patch-ui 会刷新 `vendor/renderer/integrity.json` 与 `vendor/manifest.json`）→ `scripts/patch-ui.mjs`。
   - 服务端：`vendor/server-main.cjs` → 运行 `scripts/purify-server.mjs`（或仓库既有 server 构建脚本）。
   - 便携版：把上述两个文件同步到 `resources/app/vendor/`（由 @bot-flow-sync 的同步流程负责，**不要**运行 update-local-kitsune.bat）。

---

## 如何验证修复（不含杀进程步骤）

1. **补丁幂等/命中**（离线，不改 vendor）：
   ```bash
   node -e "import('./scripts/patch-usage-stats.mjs').then(async m=>{
     const fs=await import('node:fs');
     const once=(s,f,{find,replace,already})=>{ if(already&&s.includes(already))throw new Error('already-not-expected'); for(const n of [].concat(find)){const i=s.indexOf(n); if(i<0)continue; if(s.indexOf(n,i+1)>=0)throw new Error('multi '+n); return s.slice(0,i)+replace+s.slice(i+n.length);} throw new Error('miss'); };
     const r=fs.readFileSync('vendor/renderer/assets/back-link-CjrrYOzb.js','utf8');
     const out=m.apply(r,'assets/back-link-CjrrYOzb.js',{patchOnce:once});
     console.log('renderer changed', out!==r, out.includes(m.USAGE_STATS_MARKER));
     const s2=m.apply(out,'assets/back-link-CjrrYOzb.js',{patchOnce:(x)=>x});
     console.log('idempotent', s2===out);
     const sv=fs.readFileSync('vendor/server-main.cjs','utf8');
     const out2=m.apply(sv,'server-main.cjs',{patchOnce:once});
     console.log('server changed', out2!==sv, out2.includes(m.USAGE_STATS_MARKER));
   })"
   ```
2. **语法校验**：对 `out`/`out2` 分别 `new Function(out)`（server 是 CJS，可 `node --check` 临时文件；不要写进 vendor）。或用已有的 `scripts/smoke.mjs`。
3. **实机验证**（同步并重启后端后由用户确认）：
   - 弹窗"本轮/本会话"：当一轮内多次调用时，表头显示"本轮累计"，两列不再被误当"本轮"；数值仍等于 token 账本（`insights/usage-2026-12.ndjson` 按 sessionId 求和，严格一致）。
   - 底部状态条：流式输出时 t/s 采用 `usage.outputTokens`（真实值）；`~` 前缀仍表示实时估算。
   - 上下文：点"查看上下文组成明细"后不再出现 "claude exited 1 before answering: No conversation found…"；若仍失败，错误里会带 `(cwd …)`，确认 cwd 是 `F:\mycode` 即可判定 `workdir` 来源仍不对。
   - 回归：`insights/usage-2026-12.ndjson` 行数不变，`getTrafficStats` totals 不变（补丁不改写账本）。

## 未验证/待后续

- 324.1k 上下文值的真实计算来源（见 C3，推测与 `swarm.usage()`/`heldUsage` 合并或 provider `total_tokens` 有关）。
- `sessionWorkdirs` 被写成 `F:\mycode\Kitsune` 的具体那次调用（见 D2.5，未逐条回放 diag）。
