# kitsune 内置智能体 vs 主流开源 coding agent：最小化改进清单

> 调研日期：2026-12-31。范围：只读 `F:\mycode\Kitsune\kitsune-agent\*.ts`（9,525 行，13 个文件）＋联网读取主流项目 README/官方文档（未深挖其源码）。
> 约束：kitsune 定位为「极简、零外部运行时依赖、单文件打包 `vendor/kitsune-agent/cli.cjs`」（esbuild 打包，见 `scripts/build-kitsune-agent.mjs`）。所有建议均按此约束筛选：≤ ~150 行、零新依赖、不破坏单文件打包、有可执行验收。

## 1. 现状能力梳理（带证据）

**入口与协议**
- 三种入口：ACP JSON-RPC stdio 服务（`acp.ts:157 AcpServer`，`handleRequest` 在 `acp.ts:305`）、交互式 TUI（`tui.ts:48 runTui`）、一次性 `-p/--print`（`cli.ts:312-347`）；参数解析 `cli.ts:42 parseCliArgs`。
- ACP：`initialize` 声明 `loadSession`、`resume/close`、`image:true`（`acp.ts:319-339`）；`session/new|load|resume|close|set_model|set_mode|set_config_option|cancel|prompt|ping` 全覆盖；中途 `session/prompt` 自动转 steer（`acp.ts:537-586`）；`/compact [focus]` 由宿主直接处理不入历史（`acp.ts:603-656`）；权限走 `session/request_permission`（`acp.ts:658-691`）。
- 模型：`openai` / `anthropic` / `auto` 三态（`config.ts:49-63`，`resolveWireProtocol` `config.ts:306-339`）；不内置任何默认模型/Key（`config.ts:165-300`）；7 档推理强度 `off|minimal|low|medium|high|xhigh|max`（`config.ts:11-19`），OpenAI 线 `reasoning_effort`、Anthropic 线 `thinking.budget_tokens`，被代理拒绝时自动降级（`llm.ts:757-820`、`llm.ts:1047-1060`）；瞬态错误 3 次退避重试＋`Retry-After`（`llm.ts:294-330`）；DeepSeek `reasoning_content` 多轮回传（`llm.ts:422-425`）。

**工具（`tools.ts:951-1079` 共 8 个内置 + `load_skill` + MCP）**
- `read_file`（行号、`start_line/end_line`、二进制检测、UTF-8/UTF-16/GB18030、图片 base64，`tools.ts:224-292`）、`write_file`（`294`）、`edit_file`（单块精确替换、唯一匹配/`replace_all`、CRLF 适配、拒绝非 UTF-8 写回，`309-357`）、`list_dir`、`glob`（自实现 glob→RegExp，`176`）、`search`（优先 ripgrep，缺省纯 Node 回退，`474-681`）、`shell`（PowerShell `-EncodedCommand`/POSIX `/bin/sh`，超时、输出截断、进程树查杀、`cd` 跟踪，`683-836`）、`web_fetch`（HTML 去标签、字节上限，`858-949`）。
- 没有：todo/plan、apply_patch/多块编辑、web_search、subagent/task、后台 shell、LSP 诊断、checkpoint/undo、hooks/自定义命令。
- MCP：stdio + streamable HTTP（`mcp.ts:422`、`741`），`McpManager`（`959`）统一索引；无 Computer Use 工具时自动挂载内置 Computer Use MCP（`loop.ts:487-520`、`mcp.ts:202 resolveBundledComputerUseConfig`）；只映射 tools，未接 resources/prompts。

**技能与指令**
- 发现顺序：workspace（`.kitsune/skills`、`.agents/skills`、`.claude/skills`、`skills`）> kitsune（`KITSUNE_SKILLS_DIRS` 等）> user（`~/.kitsune|.jay|.agents|.claude/skills`）> builtin（`skills.ts:186-314`），支持 Windows junction/符号链接与环检测。
- 指令文件：项目级 `AGENTS.md / CLAUDE.md / KITSUNE.md / .kitsune/AGENTS.md / .claude/CLAUDE.md`（24KB 上限）＋用户全局（`~/.kitsune`、`~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md` 等，8KB 上限）（`skills.ts:195-262`）；仅启动/`/skills reload` 时读取，无自动写入。
- 内置技能实际 **9 个**（非任务描述的 8 个）：`kitsune-self`、`computer-use`、`code-review`、`debug-and-verify`、`git-workflow`、`skill-creator`、`needs-user`、`stop-redundant-reverification`、`deepseek-1214-optimization`（`skills.ts:317-586`）。`load_skill` 支持读取 skill 目录内 `references/` 伴生文件并防越界（`skills.ts:698-823`）。

**循环与上下文**
- `runTurn`（`loop.ts:663`）：工具调用先串行审批（避免弹窗重叠）、再按相邻非有状态工具分组 `Promise.all` 并行，`shell`/`computer_use` 独占串行（`loop.ts:1082-1110,1145-1157`）。
- 重复调用守卫：相同工具批次连续 3 次告警、5 次硬停（`loop.ts:863-926,1159-1162`）。
- steer：运行中追加输入在下一次 LLM 调用前注入，可跳过排队中的串行工具（`loop.ts:582-600,853-857,1148-1151,1199-1202`；TUI `tui.ts:98-103`）。
- 自动压缩：默认 85% 阈值（`config.ts:6`，`loop.ts:728-742`），模型摘要失败降级为确定性摘要（`session.ts:104-129`），上下文长度报错时应急压缩并重试一次（`loop.ts:770-796`），`/compact [focus]` 手动触发。
- 会话：JSONL 追加（`meta/meta_update/message/compaction`，`session.ts:8-37`），崩溃尾行修复与悬空 tool_call 补齐（`session.ts:427-527`），`--resume/--continue`、`/resume`。

**权限（`permissions.ts`）**
- 5 档 `plan|auto|acceptEdits|workspace|full`（`permissions.ts:21-87,292-461`），`full` 全放行、`plan` 只读；workspace 模式下写/读工作区内自动、越界询问；shell 先做破坏性命令正则检测（`89-132`）与越界路径启发式（`172-246`）；会话级 `allow_always`（破坏性 shell 不记忆）；MCP/GUI 默认询问。
- 注意：这是「策略提示 + 审批」，不是 OS 沙箱。

**强项小结**：零依赖单文件；双 wire + 推理强度降级；5 档权限 + 破坏性命令识别；并行工具批；steer；loop guard；自动压缩 + 应急恢复 + 确定性兜底；会话崩溃修复；skill 多根发现与伴生文件；Computer Use 自动挂载；ACP 完整实现。对「极简」定位而言，这套底座已经比多数开源 agent 的默认核心更完整。

## 2. 对比对象与来源

| 项目 | 读取材料 | 关键特征 |
|---|---|---|
| sst/opencode | README、docs/tools、permissions、agents、commands、plugins、skills、snapshots、compaction、lsp、rules | 工具含 `patch`(多文件 Add/Update/Delete)、`websearch`、`question`、`subagent`、`execute`(Code Mode)；有序权限规则 allow/ask/deny；快照 `/undo` 回滚文件+对话；自定义命令 `.opencode/commands/*.md`；插件；LSP 可选（默认关） |
| openai/codex | README、config-reference、cli/features、subagents、sandbox、AGENTS.md 指南 | `/init` 生成 AGENTS.md（全局→项目分层+override）；`/permissions`、`/review`、resume；subagents 默认开启；web_search（cached/live）；OS 级沙箱（seatbelt/landlock/Windows sandbox）+ 细粒度 `approval_policy`；apply_patch；MCP |
| Aider-AI/aider | README | 仓库地图；每次改动自动 git commit（可 `/undo`）；改动后自动 lint/test 并修复；watch 模式；多编辑格式（whole/diff/udiff） |
| cline/cline | README、apps/cli/README | Plan/Act 双模式；checkpoints + `/undo`；`.clinerules`；skills；MCP；插件/hooks（SDK）；sub-agent/teams；cron 调度；后台终端；自动监控 linter/编译器错误；auto-approve |
| block/goose | README、permissions、subagents、goosehints、hooks、slash-commands、skills、smart-context-management | MCP 扩展为核心；权限模式 全自动/手动/智能 + 单工具权限；80%/225k 自动压缩 + 上下文策略；`.goosehints`；recipes/subagents；插件 hooks；skills；ACP 服务端 |
| badlogic/pi-mono（pi） | README、usage、sessions、compaction、skills、extensions、mcp、prompt-templates、security、how-pi-works、tools/index.ts | 极简 harness：默认工具 read/bash/edit/write(+grep/find/ls)；**无内置权限系统**；**刻意不做 subagent/plan mode**（交给扩展）；TS 扩展（hooks/自定义工具/命令）；skills；prompt templates；会话树 `/tree /fork /clone`；steer；MCP；RPC/SDK |
| All-Hands-AI/OpenHands | README | 平台化控制中心，Docker/VM 沙箱后端，可编排 ACP agents |
| openclaw/openclaw | README 标题/结构 | 个人助理网关，非 coding agent 核心对照（不纳入差异表） |

## 3. 差异表

「短板」= 对日常 coding 体验有可感知影响；「极简内值得补」= 在 ≤150 行、零依赖、不破坏打包前提下收益明确。

| 能力 | 主流做法 | kitsune 现状（证据） | 明显短板 | 极简内值得补 | 预估改动量/风险 |
|---|---|---|---|---|---|
| 多块/多文件编辑 | opencode `patch`；cline/claude 多块编辑；aider 多格式 diff | `edit_file` 仅单 `target/replacement`（`tools.ts:309-357,983-1001`） | 是（重复片段需多次往返，易歧义） | **是** | ~50 行 / 低 |
| checkpoint/undo | cline checkpoints+`/undo`；opencode 快照 `/undo`；aider 自动 commit；pi git-checkpoint 扩展 | 无；写/改直接落盘（`tools.ts:294-357`），`session.ts:8-37` 无快照记录，TUI 无撤销命令 | 是（workspace 默认自动改文件，用户无后悔药） | **是** | ~120 行 / 中低 |
| 自定义命令/提示模板 | opencode `.opencode/commands/*.md`；pi prompt templates；goose recipes 命令；codex `/init` | TUI 斜杠命令硬编码（`tui.ts:326-624`），无模板目录 | 中 | **是** | ~90 行 / 低 |
| 项目记忆 AGENTS.md | codex `/init` 生成并分层读取；opencode 嵌套 AGENTS.md；goose `.goosehints` | 已读取多来源（`skills.ts:195-262`），但无 `/init` 写入；嵌套目录不加载 | 中 | 是（随命令模板内置 `/init`） | 含在上项 / 低 |
| Prompt 缓存 | Anthropic 显式 `cache_control`；OpenAI/DeepSeek 自动前缀缓存 | openai 线靠自动前缀（system 前缀稳定，`loop.ts:535`）；anthropic 线 payload 无 `cache_control`（`llm.ts:467-591`） | 中（anthropic 线成本） | **是** | ~30 行 / 低 |
| 并行工具调用 | 多数串行或有限并行 | 相邻无状态工具 `Promise.all`（`loop.ts:1082-1110,1155`） | 否（强项） | — | — |
| 权限/审批 | codex 沙箱+细粒度 approval；opencode 有序规则；goose 3 模式+单工具；pi 无 | 5 档模式 + 破坏性/越界启发式 + 会话记忆（`permissions.ts`） | 否（强项；无沙箱是定位取舍） | 否 | — |
| steer/中途改向 | pi Enter/Alt+Enter；codex steer | 已实现，TUI 与 ACP 均支持（`loop.ts:582,853,1199`） | 否（强项） | — | — |
| 自动压缩 | opencode 保留最近 15k token；goose 80%/225k；pi reserveTokens 16384 | 85% 阈值 + 保留 6 条消息 + 确定性兜底 + 应急重试（`loop.ts:728-796`，`session.ts:302-411`） | 否（强项；按条数而非 token 保留，略粗） | 否 | — |
| 会话恢复/分叉 | pi `/tree /fork /clone`；codex resume；opencode `/undo` 回退对话 | `--resume/--continue`、`/resume`、崩溃修复（`session.ts:414-577`）；无 fork/分支 | 中 | 暂不（rewind 已覆盖主要诉求） | — |
| loop 守卫 | opencode 有重复调用检测；pi 靠用户 | 3 次告警/5 次硬停（`loop.ts:863-926`） | 否（强项） | — | — |
| Skills | 各家均有；opencode/pi 兼容 `.claude/skills` | 4 级发现 + 9 内置 + 伴生文件 + reload（`skills.ts`） | 否（强项） | — | — |
| MCP | 各家均支持 stdio/http；opencode/codex 含 OAuth/资源 | stdio+http、工具映射、自动 Computer Use（`mcp.ts`）；无 resources/prompts/OAuth | 轻微 | 否 | — |
| todo/plan 工具 | codex `update_plan`；cline Plan 模式/Focus Chain；opencode v2 与 pi 已不内置 | 无；`plan` 仅是只读权限档（`permissions.ts:315-323`） | 中低 | 可选（P2） | ~70 行 / 低 |
| subagent/task | opencode `subagent`；codex 默认开启；cline teams；goose subagents；pi 明确不做 | 无 | 否（宿主 kswarm/ACP 可编排；pi 同样取舍） | 否 | — |
| web_search | opencode/codex 内置（需 provider/开关） | 仅 `web_fetch`（`tools.ts:858`） | 轻微（`web_fetch` 可直取文档/API） | 否（需外部 key 或脆弱抓取，违背零依赖/本地优先） | — |
| LSP/诊断 | opencode 可选 LSP；cline 监控 linter | 无 | 轻微 | 否（需拉起语言服务器，重） | — |
| hooks/插件系统 | opencode plugins；goose hooks；cline SDK plugins；pi TS 扩展 | 无（MCP 已是扩展面） | 否（极简定位） | 否 | — |
| 后台 shell/任务 | opencode `background:true`；cline 后台终端 | `shell` 同步超时 60s/上限 300s（`tools.ts:21-22,698-701`） | 中低 | 否（Windows 进程生命周期复杂、易留孤儿进程） | — |
| 沙箱 | codex OS 沙箱；OpenHands 容器 | 权限启发式，非沙箱 | 否（本地优先桌面应用，取舍） | 否 | — |
| 定时/多智能体 | cline schedules/teams；OpenHands automations | 无（宿主 Kitsune 负责调度） | 否 | 否 | — |

## 4. 最小化改进建议（按优先级排序）

### 建议 1（P0）：`edit_file` 支持 `edits[]` 多块原子编辑
- **理由/证据**：当前只能一次替换一处（`tools.ts:309-357`），模型对同一文件的 3~5 处改动需 3~5 轮调用，任一处歧义就整轮失败；opencode 的 `patch`、cline/claude 的多块编辑都是标配。kitsune 已有「全部匹配才写」的单块语义，扩展为数组几乎零风险。
- **方案**：`edit_file` 入参新增可选 `edits: [{target, replacement, replace_all?}]`；给出 `edits` 时 `target/replacement` 可省。在内存中对原文依次应用：每块必须唯一匹配（或 `replace_all`），任何一块失败则**不落盘**并报 `edits[i] target not found / matched N times`；沿用现有 CRLF 适配与编码校验；返回 `Edited <path> (N replacements)`。仅改 `tools.ts`（schema + `execEditFile`），`loop.ts` 权限/路径提取无需变。
- **验收**：临时文件含 3 处待改文本，一次 `executeBuiltinTool('edit_file', {path, edits:[...]})` 三处全改；第二块故意写错时文件字节不变且 `isError=true`；旧单块调用与 `replace_all` 行为不变；`npm run build:kitsune-agent` 通过且 `vendor/kitsune-agent/cli.cjs` 含 `edits` 逻辑。

### 建议 2（P0）：Anthropic 线启用 prompt caching（`cache_control`）
- **理由/证据**：`formatAnthropicPayload` 的 `system` 是纯字符串、`tools` 无断点（`llm.ts:467-591`），anthropic 线每轮全价重算前缀；而 kitsune 的 system 前缀本就为缓存稳定而设计（`loop.ts:535`），`loop.ts:820-825` 已统计 `cacheRead/cacheWrite`，属于「差一步就吃到收益」。openai 线（含 DeepSeek）是自动前缀缓存，无需改动。
- **方案**：仅 `streamAnthropic` 路径：`system` 改为 `[{type:'text', text, cache_control:{type:'ephemeral'}}]`；`tools` 最后一项加 `cache_control`；最近一条 user/tool 消息的最后一个 content block 加断点（总计 ≤4，符合 Anthropic 上限）。若返回 400/422 且错误含 `cache_control`，去掉断点重试一次（仿照 `llm.ts:1047-1060` 的 thinking 降级）。
- **验收**：本地 mock HTTP 服务（Node `http`）接住 anthropic 请求，断言 body 中 `cache_control` 出现且 ≤4 处、`system` 为块数组；mock 首次返回 400 `cache_control unsupported` 时第二次请求不含该字段并成功返回流；openai 线请求体与现状逐字节一致。

### 建议 3（P1）：写前检查点 + `/rewind` 回滚
- **理由/证据**：默认 `workspace` 模式对工作区内写/改自动放行（`permissions.ts:357-360`），而 `write_file/edit_file` 直接覆盖（`tools.ts:294-357`），`SessionRecord` 只有 `meta/meta_update/message/compaction`（`session.ts:8-37`），TUI 斜杠命令无撤销（`tui.ts:326-624`）。cline/opencode/aider 都提供 checkpoint 或 git 自动提交作为「自动编辑」的安全网。这是对用户信任感提升最大的一项。
- **方案**：新增 `checkpoints.ts`（~80 行）：`CheckpointStore(sessionId, sessionsDir)`，目录 `<sessionsDir>/<id>.checkpoints/<seq>/`，存 `manifest.json`（`{seq, ts, turn, files:[{path, backup, existed, afterHash}]}`）与写前备份文件。`KitsuneAgent` 在 `executeSingleTool` 对 `category==='write'` 的内置工具调用前调用 `beforeWrite(path)`（同一次 `runTurn` 共享一个 checkpoint 组，仅首次写某文件时备份），写成功后记录 `afterHash`。`/rewind [n]`（TUI）调用 `agent.rewind(n)`：默认最近一组，覆盖还原 `before` 内容、删除原本不存在的文件；若当前文件哈希 ≠ 记录 `afterHash`（用户事后改过），拒绝并提示 `/rewind! n` 强制。仅改 `checkpoints.ts`（新增）、`loop.ts`（~20 行）、`tui.ts`（~20 行）；不写入会话消息流，旧会话无 checkpoint 时安全返回「无可回滚」。
- **风险**：还原覆盖用户后续手工修改——用 `afterHash` 校验兜底；备份占用磁盘——只保留最近 N 组（如 20 组，超出清理最旧）。
- **验收**：TUI 中让 agent `write_file` 新建 a.txt、`edit_file` 改已有 b.txt，执行 `/rewind` 后 a.txt 被删除、b.txt 恢复为改前字节；随后手工改 b.txt 再 `/rewind` 应被拒绝、`/rewind!` 强制生效；`node --test`/脚本验证 `CheckpointStore` 的备份、清理与哈希校验；`npm run build:kitsune-agent` 通过。

### 建议 4（P1）：自定义命令 / 提示模板（`.kitsune/commands/*.md`）+ 内置 `/init`
- **理由/证据**：TUI 斜杠命令全部硬编码（`tui.ts:326-624`），`discoverInstructionsAndSkills` 只扫指令文件与 `SKILL.md`（`skills.ts:186-314`）；用户无法把常用提示固化为 `/review`、`/release` 等。opencode、pi、goose 都有模板/命令机制。同时主流普遍有 `/init` 生成项目 `AGENTS.md`（codex），kitsune 已能读取 `AGENTS.md`（`skills.ts:197`）却没有生成入口。
- **方案**：`skills.ts` 新增 `discoverCommands(workspaceRoot, env)`：扫描 `<workspace>/.kitsune/commands/*.md`、`~/.kitsune/commands/*.md`（可复用 frontmatter 解析取 `description`，正文为模板），放入 `DiscoveredContext.commands`；内置 `BUILTIN_COMMANDS` 含 `init`（探索仓库后写 `AGENTS.md`，只写缺失内容）与 `review`（加载 code-review 技能）。`tui.ts` 在 `handleSlashCommand` 的 `default` 分支前匹配命令名：`$ARGUMENTS`/`$1` 替换后作为普通用户输入走 `runTurn`；`/help` 列出命令。~90 行（skills.ts ~60、tui.ts ~30）。
- **验收**：新建 `.kitsune/commands/summarize.md`（正文 `Summarize $ARGUMENTS concisely.`），TUI 输入 `/summarize src/agent` 实际发送 `Summarize src/agent concisely.`；`/init` 在空仓库生成 `AGENTS.md` 且二次执行不重复覆盖；未知 `/foo` 仍提示 Unknown command；ACP 路径不受影响。

### 建议 5（P2，可选）：轻量 `update_plan`（todo）工具
- **理由/证据**：内置工具仅 8 个（`tools.ts:951-1079`），没有任务清单；codex 有 `update_plan`、cline 有 Plan/Focus Chain，但 opencode v2 与 pi 已刻意不内置，收益取决于模型。若做，必须放在 system prompt 末尾以保持 KV 前缀稳定（`loop.ts:535` 注释的约束）。
- **方案**：`tools.ts` 注册 `update_plan`（`category:'read'`，无路径参数，故 plan 模式也可用且不会触发审批；`extractToolPaths` 返回空）；`loop.ts` 保存 `planItems`，工具返回渲染后的清单，`buildSystemPrompt` 末尾（`discoveredPrompt` 之后）追加当前计划；不落盘或仅在 `meta_update` 存一份。~70 行。
- **验收**：调用后工具结果含状态图标清单、下一轮 system prompt 末尾出现计划、`/status` 不报错；`npm run build:kitsune-agent` 通过。

## 5. 不建议加入的热门功能（保持极简）

| 功能 | 不推荐理由 |
|---|---|
| subagent / task 工具 | 需要子会话、独立上下文、嵌套权限与结果回传，>500 行且显著增加状态复杂度；pi 同样刻意不做；Kitsune 宿主已有 kswarm/ACP 多智能体编排 |
| web_search | 依赖第三方搜索 API key 或脆弱的 HTML 抓取，违背「无默认 Key / 本地优先」；`web_fetch` + `shell`（curl）已能覆盖查文档、取 API |
| hooks / 插件系统 | 引入任意代码执行面与版本兼容负担；MCP（stdio/http）已是足够好的扩展边界，且已自动挂载 Computer Use |
| LSP 诊断 | 需要发现并拉起各语言 language server、管理生命周期；opencode 默认也关闭；`shell` 跑 tsc/ruff 等更通用 |
| OS 沙箱 / 容器 | 属平台层能力，Windows 上实现成本高；现有 5 档权限 + 破坏性/越界启发式符合本地桌面定位 |
| 后台 shell / 任务管理 | 长驻进程在 Windows 上易留孤儿进程，需要通知与回收机制；可先靠 `shell` 超时 300s 与外部终端 |
| 自动 git commit（aider 式） | 会替用户写提交历史，干扰仓库卫生；`git-workflow` 技能已引导模型安全提交 |
| 会话树 / fork（pi `/tree`） | 需要重写 JSONL 为树结构，改动大；`/rewind` + `--resume` 已覆盖多数回退诉求 |
| 记忆自动写入 | 自动把对话结论写进 `AGENTS.md` 易污染项目规则；由 `/init` 或用户显式触发更可控 |
| 定时任务 / 多智能体团队 | 属于宿主 Kitsune 的编排层职责，不应塞进单文件 agent |

## 6. 建议实施顺序 + 每项验收检查

| 顺序 | 项目 | 预估 | 改动文件 | 验收检查（逐条打勾） |
|---|---|---|---|---|
| 1 | 建议 1：`edit_file` `edits[]` 多块原子编辑 | ~50 行 | `tools.ts` | ① 三块一次改成功；② 任一块失配文件零变化且 `isError`；③ 旧单块/`replace_all` 回归通过；④ `npm run build:kitsune-agent` 成功且 `cli.cjs` 更新 |
| 2 | 建议 2：Anthropic `cache_control` + 回退 | ~30 行 | `llm.ts` | ① mock 断言断点 ≤4 且 `system` 为块数组；② 400 回退后成功；③ openai 线请求体不变；④ 打包成功 |
| 3 | 建议 3：写前检查点 + `/rewind` | ~120 行 | 新增 `checkpoints.ts`、`loop.ts`、`tui.ts` | ① 新建文件被删除、修改文件被还原；② `afterHash` 不符时拒绝、`/rewind!` 强制；③ 旧会话无 checkpoint 不报错；④ 保留上限清理生效；⑤ 打包成功 |
| 4 | 建议 4：自定义命令 + 内置 `/init`、`/review` | ~90 行 | `skills.ts`、`tui.ts` | ① `.kitsune/commands/*.md` 的 `$ARGUMENTS` 展开正确；② `/init` 生成 `AGENTS.md` 且幂等；③ 未知命令提示不变；④ `/skills reload` 同步刷新命令；⑤ 打包成功 |
| 5 | 建议 5（可选）：`update_plan` | ~70 行 | `tools.ts`、`loop.ts` | ① 计划渲染与下轮 system prompt 末尾注入；② plan 模式可用不触发审批；③ 打包成功 |

**总体验收基线**（每项完成后都跑）：`npm run build:kitsune-agent` 产出单文件 `vendor/kitsune-agent/cli.cjs`，`node vendor/kitsune-agent/cli.cjs --version` 正常；`node vendor/kitsune-agent/cli.cjs --help` 无新增外部依赖提示；`kitsune-agent/*.ts` 中无新增 `import` 非 `node:` 模块。

> 若只做两项：先做 **建议 1（多块编辑）** 与 **建议 2（Anthropic 缓存）**，二者合计 <90 行、风险最低、当天可验收；若只做一项最有用户感知的，选 **建议 3（checkpoint + `/rewind`）**。

## 7. 关键证据索引（文件:符号/行号）

| 主题 | 位置 |
|---|---|
| 入口与 CLI 参数 | `cli.ts:42 parseCliArgs`、`cli.ts:199 runCli`、`cli.ts:241-253` ACP 分支、`cli.ts:312-347` print 模式 |
| TUI 斜杠命令 | `tui.ts:326 handleSlashCommand`（`/help /status /model /effort /perm /tools /mcp /skills /compact /clear /resume /exit`） |
| ACP 方法 | `acp.ts:305 handleRequest`（`initialize` 319、`session/new` 341、`session/load|resume` 351、`session/set_model` 400、`session/set_mode` 438、`session/set_config_option` 453、`session/prompt` 527、`ping` 805） |
| 内置工具表 | `tools.ts:951 BUILTIN_TOOL_DEFINITIONS`、`tools.ts:1081 executeBuiltinTool` |
| 路径提取（供权限判定） | `tools.ts:39 extractToolPaths` |
| 内置技能表 | `skills.ts:317 BUILTIN_SKILLS`（9 项）；`skills.ts:624 LOAD_SKILL_TOOL_DEFINITION` |
| 指令/技能发现 | `skills.ts:186 discoverInstructionsAndSkills`；`skills.ts:588 formatInstructionsAndSkillsPrompt` |
| 权限评估 | `permissions.ts:248 PermissionManager`、`:292 evaluate`、`:127 detectDestructiveShellCommand`、`:198 shellCommandEscapesWorkspace` |
| Agent 循环 | `loop.ts:149 KitsuneAgent`、`:663 runTurn`、`:728-742` 自动压缩触发、`:863-926` 重复调用守卫、`:1082-1157` 并行分组执行 |
| 系统提示 | `loop.ts:531 buildSystemPrompt`（静态前缀 535 行注释、技能目录 566 行、cwd 后缀 571 行） |
| 压缩 | `loop.ts:301 getAutoCompactThreshold`、`:315 compactContext`；`session.ts:302 compact`、`:104 buildDeterministicCompactionSummary` |
| 会话持久化 | `session.ts:150 SessionStore`、`:414 load`（含崩溃修复）、`:545 list` |
| LLM 协议 | `llm.ts:332 formatOpenAiMessages`、`:467 formatAnthropicPayload`、`:697 streamOpenAi`、`:1015 streamAnthropic`、`:1309 callLlmStream`、`:294 fetchWithRetry` |
| MCP | `mcp.ts:422 McpStdioClient`、`:741 McpHttpClient`、`:959 McpManager`、`:202 resolveBundledComputerUseConfig` |
| 配置 | `config.ts:169 resolveModelConfig`、`:306 resolveWireProtocol`、`:341 validateModelConfig` |
| 打包 | `scripts/build-kitsune-agent.mjs`（esbuild → `vendor/kitsune-agent/cli.cjs`，字节相同则跳过） |

## 8. 调研局限

- 主流项目仅依据 README 与官方文档页（opencode docs、codex developers docs、goose docs、pi `packages/coding-agent/docs`），未逐行核对源码；个别能力（如 codex 的 `update_plan`、opencode v2 是否保留 todo 工具）以文档可见内容为准，可能随版本变化。
- 行号基于当前工作区 `kitsune-agent/*.ts`（文件日期 2026-12-30，git 最新提交 `bbf43d2`）；若源码先行改动，引用行号需重新定位（符号名不变）。
- 未运行任何构建或测试；「验收检查」为实施 worker 应执行的步骤，不是本次已完成的结果。
