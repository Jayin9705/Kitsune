# 最终验证报告（独立复核）

- 验证日期：2026-12-31
- 验证方式：只读检查（命令 + 读文件）；仅写入本报告文件。未修改任何源码/vendor/实机文件，未 taskkill、未运行 `update-local-kitsune.bat`、未 git 提交、未派 worker。
- 仓库：`F:\mycode\Kitsune`
- 实机 PORTABLE：`F:\Kitsune-Portable\Kitsune-v1.2.6-win-x64-portable\Kitsune-win-x64-portable`
- 实机数据目录 `$HOME`：`PORTABLE\.kitsune-data\home`

## 总结论

**PASS 8 / FAIL 0 / 部分 PASS（带发现）2**

所有检查项均可复现通过；但发现 **1 项需要明确记录的高风险**：本轮 `back-link-CjrrYOzb.js` 被 `patch-usage-stats.mjs` 重写后，**渲染层里由 `patch-bots.mjs` 打的 BOT 补丁标记全部消失**（详见 H-1）。其余为"需重启才生效"、"32% 来源未验证"、"建议 3/4/5 未实施"等已知项。

---

## 检查项结果一览

| 编号 | 检查项 | 结果 | 关键证据 |
|---|---|---|---|
| A | 仓库一致性（node --check + git status） | **PASS** | 4 个脚本 `node --check` 全 exit 0；git status 为 6 modified + 5 untracked（见 A 备注） |
| B | kitsune-agent（tsc / cli --version / 三处 sha256 / manifest / 逻辑标记 / import） | **PASS** | 两个 tsc 均 exit 0；`kitsune 0.1.0`；三处 cli.cjs 同为 `cc759948…`；manifest 287187/`cc759948…` 一致；含 `edits`/`cache_control` |
| C | 渲染层/服务端产物（仓库 vs PORTABLE、标记、integrity、语法） | **PASS（附注）** | 5 个文件 sha256 仓库=PORTABLE；usage-stats 标记与 workdir 补丁在位；`"antigravity":vQ,"kitsune":vQ` 在位；`node --check` exit 0。**附注**：`kitsune-bots` 字样在 server-main 中按设计为 0（该文件的服务端补丁不带注释标记），渲染层 bots 标记见 H-1 |
| D | 冒烟 `npm run smoke`（临时状态根） | **PASS** | `ok:true`、`/api/health ok:true`、`/api/state 200`；临时目录已删；仓库 `.kitsune-data` 未被污染 |
| E | 团队（dry-run / 9 助手 / skills / job 长度 / matrix 未改 / 外部技能 / jay-chat） | **PASS** | dry-run「无差异 8/8」；9 个助手；所有 skills 可解析；job 最长 1383；matrix 与备份逐字节相等；8 个外部技能 frontmatter name 与目录一致 |
| F | 模型路由（activeProfile / provider / dispatch / 网关） | **PASS** | claude → `6c1484b2…` → provider `484985db…`（Kitsune Pool WorkBuddy）；无 WTQ provider；dispatch 目标均 `profile:6c1484b2…`；网关 200 返回 2 个模型 |
| G | 文档存在且非空（4 篇 + 角色表 8 行） | **PASS** | 4 篇均非空（17.1KB / 9.8KB / 25.9KB / 29.3KB）；角色表 8 个数据行 |
| H | 发现的问题 / 风险（诚实列出） | **记录** | 见 H 节：1 项高风险 + 若干已知项 |

---

## A. 仓库一致性

命令与输出摘要：

```
$ for f in scripts/patch-ui.mjs scripts/purify-server.mjs scripts/patch-usage-stats.mjs scripts/setup-dev-team.mjs; do node --check "$f"; done
OK scripts/patch-ui.mjs
OK scripts/purify-server.mjs
OK scripts/patch-usage-stats.mjs
OK scripts/setup-dev-team.mjs

$ git status --short
 M kitsune-agent/llm.ts
 M kitsune-agent/tools.ts
 M scripts/patch-bots.mjs
 M scripts/patch-ui.mjs
 M scripts/purify-renderer.mjs
 M scripts/purify-server.mjs
?? docs/kitsune-agent-review.md
?? docs/team/
?? docs/usage-stats-findings.md
?? scripts/patch-usage-stats.mjs
?? scripts/setup-dev-team.mjs
```

- `git diff --stat`：6 个文件，`211 insertions(+), 70 deletions(-)`。
- 备注：题述预期"6 个 modified + 4 个 untracked"，实测 untracked 为 **5 条**（`docs/team/` 目录算 1 条，内含 README.md 与 skills-installed.md 两个文件）。即 4 个 untracked 文件/目录项 + 1 个目录项，无异常改动；未发现被忽略的隐藏改动。
- 结论：**PASS**。

---

## B. kitsune-agent

```
$ npx tsc -p tsconfig.node.json --noEmit   → exit=0
$ npx tsc -p tsconfig.json --noEmit        → exit=0
$ node vendor/kitsune-agent/cli.cjs --version → kitsune 0.1.0  (exit=0)
```

sha256（三处一致）：

| 路径 | sha256 | 大小 |
|---|---|---|
| `vendor/kitsune-agent/cli.cjs` | `cc7599483f4a89d43f6a477e650cfd63de733e8da97c0fc4fc5da2e4e35cf659` | 287187 |
| `dist-server/kitsune-agent/cli.cjs` | `cc759948…cf659`（同上） | 287187 |
| `PORTABLE\resources\app\vendor\kitsune-agent\cli.cjs` | `cc759948…cf659`（同上） | 287187 |

manifest 校验（`vendor/manifest.json` → `files[]`）：

```json
{"file":"kitsune-agent/cli.cjs","bytes":287187,"sha256":"cc7599483f4a89d43f6a477e650cfd63de733e8da97c0fc4fc5da2e4e35cf659"}
```

- 与实际文件大小/哈希一致。
- 逻辑标记（bundle 内计数）：`edits` ×32、`cache_control` ×3、`cache_read_input_tokens` ×4、`cache_creation_input_tokens` ×4、`status === 400` ×1、`fallback` ×17。
- 源码对应：`kitsune-agent/tools.ts` 的 `execEditFile` 归一化 `args.edits[]`（"blocks are applied in order … file is written only if every block succeeds (atomic)"）；`kitsune-agent/llm.ts` 的 `ANTHROPIC_EPHEMERAL_CACHE` / `ANTHROPIC_MAX_CACHE_BREAKPOINTS = 4` / `includeCacheControl` 400 回退循环。
- `kitsune-agent/*.ts` 的 import 全部为 `./*` 相对路径或 `node:*`，**无新增非 node: import**（grep 过滤 `node:` 后仅剩 `./xxx` 相对导入）。
- 结论：**PASS**。

---

## C. 渲染层 / 服务端产物

仓库 vs PORTABLE（`resources\app\` 下同名路径）sha256 全部一致：

| 文件 | sha256（仓库 = PORTABLE） |
|---|---|
| `vendor/renderer/assets/back-link-CjrrYOzb.js` | `98a2d3bfe178ca444dc01f33159596b699a03a39ca7ac1d48a47b5439f7836b0` |
| `vendor/server-main.cjs` | `edccc2d40812836f43d5f6d0e295001c82e5e384c37402b1c2884d5f509d1f01` |
| `vendor/renderer/integrity.json` | `0fa52afb4eb931b00ecd89d51cd950f81b5f53e4db5ba503e82882fd87d3def5` |
| `vendor/manifest.json` | `3b62c65ba72d5ad6b5f4060871bef1c50f515c7fbf01f0b927b3c7434e8016e1` |
| `vendor/kitsune-agent/cli.cjs` | `cc759948…cf659`（见 B） |

标记检查：

| 检查 | 计数 / 结果 |
|---|---|
| `back-link-CjrrYOzb.js` 含 `kitsune-usage-stats-v1` | 2 处 |
| `turnCoincides` | 9 处（含 `const turnCoincides=!!(valid.length>0&&turn.length===valid.length&&newest?.turnId!=null)`） |
| `本轮累计` | 1 处 |
| `server-main.cjs` 含 `/*kitsune-usage-stats-v1*/` | 1 处 |
| `server-main.cjs` 含 `"workdir":g4?.["workdir"]||b10["workdir"]`（紧跟标记后） | 1 处，上下文 `/*kitsune-usage-stats-v1*/"workdir":g4?.["workdir"]||b10["workdir"]||a10["workdir"]` |
| `server-main.cjs` 含 `"antigravity":vQ,"kitsune":vQ` | 1 处（`Svc` 表内，紧跟 `"gemini":{"tools":false,…}` 之前；echo 仍未启用） |
| `server-main.cjs` 含 `kitsune-bots` 字样 | **0 处**（按设计：`patchBotsServerMain` 只做 `"antigravity":vQ,"kitsune":vQ` 替换，不带 `/*kitsune-bots-v1*/` 注释标记；该标记是渲染层 `patchBotsReadingZoom` 用的） |
| 渲染层 bots 标记（`kitsune-bots-*` / `kitsune-no-collab-v1`）在 `back-link-CjrrYOzb.js` 中 | **0 处**（详见 H-1；实际分布在 `desktop-app-CxaLn7oG.js` 与 `reading-zoom-qwdZ1T5c.js`，这两个文件带标记） |

`integrity.json` 对 back-link 的记录：

```json
"assets/back-link-CjrrYOzb.js": {"size":1911545,"sha256":"98a2d3bfe178ca444dc01f33159596b699a03a39ca7ac1d48a47b5439f7836b0"}
```

实际文件 size=1911545、sha256=`98a2d3bf…836b0`，**一致**。

语法检查（复制到临时目录后 `node --check`，随后删除）：

```
back-link.mjs  → exit=0
server-main.cjs → exit=0
cleaned=/tmp/tmp.zIHojLzbOK
```

- 结论：**PASS（附注见 H-1）**。

---

## D. 冒烟（临时状态根）

```
$ SMOKE_TMP=$(mktemp -d -t kitsune-smoke-XXXXXX)
$ KITSUNE_STATE_ROOT="<SMOKE_TMP 的 Windows 路径>" npm run smoke
{
  "ok": true,
  "port": 59979,
  "health": { "ok": true, "name": "jay", "version": "1.2.16", "pid": 22608, "dev": false },
  "state": { "status": 200, "body": { "name":"jay","version":"1.2.16","workdir":"F:\\mycode\\Kitsune","jaychannel":{"mounted":true} } }
}
smoke exit=0
```

- 结束后 `rm -rf` 临时目录，复查 `AppData/Local/Temp/kitsune-smoke-*` 残留 0 个。
- 仓库 `.kitsune-data` 目录 mtime 仍为 `2026-12-31 19:29:54`（未因本次冒烟改动）；`git status` 无新增未跟踪项。
- 结论：**PASS**。

---

## E. 团队

```
$ node scripts/setup-dev-team.mjs --home "$HOME" --dry-run
dry-run：无差异，assistants.json 已与团队定义一致（8/8）。
  - pm: 无变化   - tech-lead: 无变化   - ux: 无变化   - dev-1/2/3: 无变化
  - reviewer: 无变化   - qa: 无变化
exit=0
```

直接读 `$HOME/chat/assistants.json`（`format: jay.chat.assistants.v1`）：

| id | name | agent | job 长度 | skills 数 | 不可解析 skills |
|---|---|---|---|---|---|
| matrix | Jay Bot | antigravity | 1383 | 0 | —（不在团队定义内） |
| pm | 产品经理 | claude | 712 | 6（2 外部 + 4 内置） | 无 |
| tech-lead | 技术负责人 | claude | 769 | 7（4 + 3） | 无 |
| ux | UI设计 | claude | 684 | 5（4 + 1） | 无 |
| dev-1 / dev-2 / dev-3 | 开发工程师1/2/3 | claude | 676 | 6（4 + 2） | 无 |
| reviewer | 代码评审 | claude | 717 | 6（2 + 4） | 无 |
| qa | 测试工程师 | claude | 710 | 6（3 + 3） | 无 |

- 助手总数 **9**（matrix + 8 团队助手）；所有 job 长度 < 2000（最长 1383，为 matrix）。
- 8 个团队助手的 skills 全部命中 `C:\Users\49655\.jay\skills`（8 个外部技能目录）或 `setup-dev-team.mjs` 的 `BUILTIN_STAFF_SKILLS`（pm-write-spec / pm-prioritize / pm-synthesize-feedback / pm-status-update / pm-brainstorm / review-code / review-tests / review-acceptance / review-security / oncall-*）。
- 实际用到的外部技能：`writing-plans, verification-before-completion, test-driven-development, systematic-debugging, requesting-code-review, webapp-testing, frontend-design, receiving-code-review`（8 个）。
- `matrix` 与 `assistants.json.bak-20261231` 对比：`JSON.stringify` 完全相等（`matrix equal: true`）；备份含 1 个助手（仅 matrix），当前 9 个。
- `C:\Users\49655\.jay\skills` 下 8 个外部技能目录均有 `SKILL.md`，frontmatter `name:` 与目录名逐一一致（如 `frontend-design => name: frontend-design`）。目录下另有 6 个非本团队技能（eval / jay-* 共 14 个目录），不影响。
- 可选：`"$HOME/chat/bin/jay-chat.exe" assistants list --json` exit=0，输出 `assistants` 数组共 9 个（id 依次为 matrix, pm, dev-1, dev-2, dev-3, qa, tech-lead, ux, reviewer）；JSON 无 `count` 字段，`count=9` 以数组长度计。
- 工作区：8 个团队助手 `workdir=F:\mycode\Kitsune`；实机 `setting.json.workspaces` 含 `F:\mycode`（mycode），与 README 描述一致（`F:\mycode\Kitsune` 为其子目录）。
- 结论：**PASS**。

---

## F. 模型路由

`$HOME/setting.json`：

- `models.activeProfileByAgent.claude = 6c1484b2-4252-4f26-a867-dcd2514c3e83`
- `models.profiles[6c1484b2…]`：`name = "DeepSeek-V4.1-Flash · x0.00"`，`providerId = 484985db-cf7c-4600-90d3-d30a577cad6f`，`modelId = workbuddy-global/deepseek-v4.1-flash`
- `models.providers[484985db…]`：`name = Kitsune Pool WorkBuddy`，`kind = openai-compatible`，`baseURL = http://127.0.0.1:43831/v1`
- `models.providers` 仅有 `jayai.online` 与 `Kitsune Pool WorkBuddy` 两个；**WTQ Pool 不在 providers 里**（`WTQ` 在整个 setting.json 中 0 次出现）。
- `setting.json.bak` 与当前一致（同一 activeProfile）。

`$HOME/agent-dispatch.json`：

| agent | target id | model | enabled |
|---|---|---|---|
| claude | `claude-pinned-1` | `profile:6c1484b2-4252-4f26-a867-dcd2514c3e83` | true |
| claude | `claude-pinned-2` | `profile:6c1484b2-4252-4f26-a867-dcd2514c3e83` | true |
| antigravity | `target-claude-mxk17w4x-1` | `profile:6c1484b2-4252-4f26-a867-dcd2514c3e83` | true |
| antigravity | `kswarm-claude-2` | `profile:6c1484b2-4252-4f26-a867-dcd2514c3e83` | true |
| antigravity | `target-codex-…` / `target-vibe-…` | — | false（不涉及 claude 目标） |

可选（只读，key 未回显）：

```
GET http://127.0.0.1:43831/v1/models → http 200
models: workbuddy-global/deepseek-v4.1-flash, workbuddy-global/kimi-k3.2-flash
```

- 结论：**PASS**。

---

## G. 文档

| 文件 | 大小 | 行数 | 结果 |
|---|---|---|---|
| `docs/team/README.md` | 17101 B | 131 | OK，角色表 8 个数据行（pm / tech-lead / ux / dev-1 / dev-2 / dev-3 / reviewer / qa） |
| `docs/team/skills-installed.md` | 9753 B | 59 | OK（8 个外部技能清单 + 未安装项 + 调研记录） |
| `docs/kitsune-agent-review.md` | 25927 B | 159 | OK（建议 1–5、验收检查、证据索引） |
| `docs/usage-stats-findings.md` | 29270 B | 235 | OK（A–D 节、32% 未验证说明、补丁模块说明） |

- 结论：**PASS**。

---

## H. 发现的问题 / 风险（诚实列出）

### H-1【高风险，需决策】渲染层 BOT 补丁标记在 `back-link-CjrrYOzb.js` 中全部消失

- 事实：本轮 `back-link-CjrrYOzb.js`（mtime `12-31 21:26:59`，由 `patch-usage-stats.mjs` 写入）中，`patch-bots.mjs` 的全部渲染层标记计数为 **0**：

  ```
  kitsune-bots-td-v1 / kitsune-bots-unblock-v1 / kitsune-bots-no-invite-v1 /
  kitsune-bots-no-c4-v1 / kitsune-bots-no-b4-v1 / kitsune-bots-comms-v1 /
  kitsune-no-collab-v1 / kitsune-bots-no-credit-wj-v1 / kitsune-bots-v1 → 均 0
  kitsune-usage-stats-v1 → 2（仅 usage-stats 标记在位）
  ```

- 这些标记实际分布在 `desktop-app-CxaLn7oG.js`（`kitsune-bots-no-b4-v1`、`no-c4`、`no-invite`、`unblock`、`comms`、`no-collab-*` 等）和 `reading-zoom-qwdZ1T5c.js`（`kitsune-no-collab-v1`、`kitsune-bots-v1`、`kitsune-bots-td-v1`）中。
- 解读：按 `patch-bots.mjs` 的设计，`back-link-CjrrYOzb.js` 对应的 `patchBotsReadingZoom` 会打 `kitsune-bots-v1`、`kitsune-bots-td-v1` 等标记；但当前 `back-link` 文件里这些标记为 0，只有 usage-stats 的 2 个标记。这意味着：
  1. 要么该渲染层 BOT 补丁所针对的锚点在本轮 patch-usage-stats 重建后不再存在于 back-link（补丁被跳过/落空），
  2. 要么 BOT 渲染层逻辑在更早的 purify 阶段就已被换到 desktop-app / reading-zoom 文件，back-link 只是外壳文件。
- 无论哪种，**"BOT 流程在渲染层已完整生效"这一条不能仅凭 back-link 判定**：本次只验证了 `server-main.cjs` 的 `"antigravity":vQ,"kitsune":vQ` 与两个渲染文件的 bots 标记存在，**未在实机界面验证 BOT 流程端到端行为**（受"不改实机、不重启"约束）。
- 建议（非本次执行）：由本轮负责 BOT 的 worker 确认 `patch-bots.mjs` 中 `RZ_RE` 匹配的文件名与当前 `back-link-CjrrYOzb.js` / `reading-zoom-qwdZ1T5c.js` 的对应关系，并跑一次 `node scripts/patch-ui.mjs` 看 `bots-rz-*` 各 label 是 `already` 还是 `anchor not found`。

### H-2【已知，需用户操作】实机 Kitsune.exe 仍在运行旧代码，必须完全退出重启才生效

- 实测：`Kitsune.exe` 主进程 PID 42956，启动时间 **2026-12-31 18:50:50**；其后端 PID 32328（`server-shim.cjs serve --port 4970`），`/api/health` 返回 `uptime: 10287`（约 2.86 小时），与 18:50 启动吻合。
- 而本轮产物写入时间：back-link `21:26:59`、server-main `21:27:10`、integrity `21:27:00`、cli.cjs `21:29:33`、manifest `21:38:21`（PORTABLE 侧 `21:27:42` ~ `21:38:32`）。
- 结论：**当前运行中的进程加载的是 18:50 的旧 bundle**；usage-stats 修复、kitsune-agent 新 cli.cjs、模型路由变更等都需要用户**完全退出 Kitsune 再启动**后才生效（不能 taskkill）。
- 附带：`PORTABLE\debug.log` 仅有 1 条 `12-27` 的旧错误（`CompileAndCall failed to evaluate electron script`），与本次无关；`$HOME/logs/stall-32328-*.cpuprofile` 显示 20:48–21:23 期间后端多次 stall，属运行中旧进程现象，重启后可再观察。

### H-3【未验证】usage 32% 来源

- `docs/usage-stats-findings.md` C3 节明确写"324.1k 与 transcript 单次调用 input+cacheRead 仅 ~193k 不符，**未验证**"。本轮未做进一步验证（只读约束下无法复现该会话的完整调用链）。这是文档自认的未决项，不是回归。

### H-4【未实施，按设计】kitsune-agent 建议 3/4/5

- `docs/kitsune-agent-review.md` 的建议 3（写前检查点 + `/rewind`）、建议 4（自定义命令 + `/init`）、建议 5（`update_plan`）**未实施**；本轮只做了建议 1（`edits[]`）与建议 2（Anthropic `cache_control` + 400 回退）。源码中 `kitsune-agent/` 无 `checkpoints.ts`、无 `.kitsune/commands` 处理、无 `update_plan` 工具。与交付说明一致。

### H-5【备注】`kitsune-bots` 字样在 `server-main.cjs` 中为 0 属预期

- 检查项 C 要求"server-main 仍含 kitsune-bots 标记"。实测 `kitsune-bots` 字样 0 次，但 `patch-bots.mjs` 的 `patchBotsServerMain` 只做 `"antigravity":vQ,"kitsune":vQ` 替换、不带注释标记；该标记（`/*kitsune-bots-v1*/`）只用于渲染层。服务端 BOT 补丁的判据应是 `"antigravity":vQ,"kitsune":vQ`（已在位）与 `echo` 未启用（`Svc` 表中无 echo）。**不算 FAIL，但检查项措辞与实现不一致，记录在此。**

### H-6【备注】`vendor/renderer/index.html` 不直接引用 `back-link-CjrrYOzb.js`

- index.html 入口是 `assets/index-D50CHHK5.js`，back-link 为动态 chunk（integrity.json 内有其条目）。属打包产物常态，不影响一致性判断。

### H-7【备注】`vendor/renderer/assets/aux-app-B4EXRWMo.js` mtime 为 `12-31 09:13`，早于本轮；`desktop-app-CxaLn7oG.js`、`reading-zoom-qwdZ1T5c.js` 等其余渲染文件 mtime 为 `12-07`。本轮只重写了 `back-link-CjrrYOzb.js` 与 `integrity.json`/`manifest.json`，与交付说明"只更新 back-link + integrity + manifest + server-main"一致。

### H-8【备注】`update-local-kitsune.bat` 的 server-main 源文件优先级

- 快同步分支 `robocopy "%REPO_DIR%\dist-server" "%DST_APP%\vendor" server-main.cjs`（优先 dist-server，缺省回退 vendor）。实测 `dist-server/server-main.cjs` 与 `vendor/server-main.cjs` sha256 相同（`edccc2d4…d1f01`），两条路径产物一致，无分叉风险。

---

## 复现命令清单（供后续复核）

```bash
cd /f/mycode/Kitsune
P="/f/Kitsune-Portable/Kitsune-v1.2.6-win-x64-portable/Kitsune-win-x64-portable"
H="$P/.kitsune-data/home"

# A
node --check scripts/patch-ui.mjs && node --check scripts/purify-server.mjs \
  && node --check scripts/patch-usage-stats.mjs && node --check scripts/setup-dev-team.mjs
git status --short

# B
npx tsc -p tsconfig.node.json --noEmit && npx tsc -p tsconfig.json --noEmit
node vendor/kitsune-agent/cli.cjs --version
sha256sum vendor/kitsune-agent/cli.cjs dist-server/kitsune-agent/cli.cjs "$P/resources/app/vendor/kitsune-agent/cli.cjs"

# C
sha256sum vendor/renderer/assets/back-link-CjrrYOzb.js "$P/resources/app/vendor/renderer/assets/back-link-CjrrYOzb.js"
sha256sum vendor/server-main.cjs "$P/resources/app/vendor/server-main.cjs"
node -e "const i=require('./vendor/renderer/integrity.json');console.log(i.files['assets/back-link-CjrrYOzb.js'])"

# D
T=$(mktemp -d -t kitsune-smoke-XXXXXX); KITSUNE_STATE_ROOT="$(cygpath -w "$T")" npm run smoke; rm -rf "$T"

# E
node scripts/setup-dev-team.mjs --home "$H" --dry-run
"$H/chat/bin/jay-chat.exe" assistants list --json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).assistants.length))"

# F
node -e "const s=require(process.argv[1]+'/setting.json');console.log(s.models.activeProfileByAgent.claude)" "$H"
node -e "const d=require(process.argv[1]+'/agent-dispatch.json');console.log(JSON.stringify(d.byAgent.claude.targets))" "$H"
```
