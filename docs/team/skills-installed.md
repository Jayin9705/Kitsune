# 已安装的外部技能（开发团队用）

安装位置：`C:\Users\49655\.jay\skills\<skill-name>\`（全局托管技能库，服务器与内置 kitsune-agent 都会扫描）。
安装日期：2026-12-31。共 8 个外部技能，全部先读 `SKILL.md` 与随附脚本再装；文件与固定 commit 的下载逐字节一致（仅额外加了 `LICENSE` 署名文件，未改正文）。
frontmatter 的 `name` 与目录名一致。与服务器内置 staff 技能（`pm-*`、`review-*`、`oncall-*` 等）不重复的才装。

## 安装清单

| 技能名 | 来源仓库（★） | commit SHA | 仓库内路径 | 许可 | 作用 | 装在 | 为什么保留 |
|---|---|---|---|---|---|---|---|
| `test-driven-development` | [obra/superpowers](https://github.com/obra/superpowers)（346k★，MIT） | `522986dabe61efd8bee711a6ffe30df679cf6195`（2026-12-12） | `skills/test-driven-development/`（`SKILL.md`、`writing-good-tests.md`） | MIT（© 2025 Jesse Vincent） | 先写失败测试→看它失败→最小实现→重构；附「好测试」规则 | `~/.jay/skills/test-driven-development/` | 开发角色的核心工程纪律；内置 staff 没有 TDD 技能 |
| `systematic-debugging` | [obra/superpowers](https://github.com/obra/superpowers)（346k★，MIT） | `522986dabe61efd8bee711a6ffe30df679cf6195` | `skills/systematic-debugging/`（`SKILL.md`、`root-cause-tracing.md`、`defense-in-depth.md`、`condition-based-waiting.md`、`condition-based-waiting-example.ts`、`find-polluter.sh`） | MIT（© 2025 Jesse Vincent） | 四阶段找根因再修：读错误→复现→证据→最小修复；3 次失败质疑架构 | `~/.jay/skills/systematic-debugging/` | 开发与测试都要用；防止「猜着修」 |
| `verification-before-completion` | [obra/superpowers](https://github.com/obra/superpowers)（346k★，MIT） | `522986dabe61efd8bee711a6ffe30df679cf6195` | `skills/verification-before-completion/`（`SKILL.md`） | MIT（© 2025 Jesse Vincent） | 宣称完成/修复/通过之前必须跑验证命令并贴输出（证据先于断言） | `~/.jay/skills/verification-before-completion/` | PM 收尾核验、开发交付、QA 下结论共用 |
| `writing-plans` | [obra/superpowers](https://github.com/obra/superpowers)（346k★，MIT） | `522986dabe61efd8bee711a6ffe30df679cf6195` | `skills/writing-plans/`（`SKILL.md`） | MIT（© 2025 Jesse Vincent） | 把规格/需求拆成给「没看过代码库的人」也能执行的小任务计划：文件、接口、每步测试与验证 | `~/.jay/skills/writing-plans/` | PM 把一句话需求拆成可独立验收工作项的方法论 |
| `requesting-code-review` | [obra/superpowers](https://github.com/obra/superpowers)（346k★，MIT） | `522986dabe61efd8bee711a6ffe30df679cf6195` | `skills/requesting-code-review/`（`SKILL.md`、`code-reviewer.md`） | MIT（© 2025 Jesse Vincent） | 完成前如何发起代码审查，附完整的评审提示模板（严重度分级、只读评审、结论格式） | `~/.jay/skills/requesting-code-review/` | 开发交付前自查 + QA/PM 评审时的分级口径 |
| `webapp-testing` | [anthropics/skills](https://github.com/anthropics/skills)（213.9k★，官方） | `719bc4d770751e89b8937629f83a2f87bcdef070`（2026-12-22） | `skills/webapp-testing/`（`SKILL.md`、`LICENSE.txt`、`scripts/with_server.py`、`examples/*.py`） | Apache-2.0（© 2026 Anthropic, PBC） | 用 Python Playwright 测本地 Web 应用：起停服务（`with_server.py`）、截图、读浏览器日志、先侦察后操作 | `~/.jay/skills/webapp-testing/` | QA 验证 Kitsune 渲染端/本地页面的实操工具；仓库自带 catalog 里也列了这个名字，装到全局后 QA 可直接用 |
| `frontend-design` | [anthropics/skills](https://github.com/anthropics/skills)（213.9k★，官方） | `719bc4d770751e89b8937629f83a2f87bcdef070`（2026-12-22） | `skills/frontend-design/`（`SKILL.md`、`LICENSE.txt`） | Apache-2.0（© 2026 Anthropic, PBC） | 视觉/前端设计指导：配色与字体 tokens、布局概念、两遍法（先出设计计划再对照 brief 自查是否模板化）、界面文案与可访问性 | `~/.jay/skills/frontend-design/` | 扩团队新增 `ux`（UI设计）角色后的核心技能；纯文本 9.4KB，无脚本、无外联，`name` 与目录名一致；此前因无 UI 角色列为未安装，现职责已覆盖 |
| `receiving-code-review` | [obra/superpowers](https://github.com/obra/superpowers)（346k★，MIT） | `522986dabe61efd8bee711a6ffe30df679cf6195`（2026-12-12） | `skills/receiving-code-review/`（`SKILL.md`） | MIT（© 2025 Jesse Vincent） | 接收代码评审意见的纪律：先读全→复述→对照代码事实核实→评估→给技术性确认或有理有据地反驳→一次修一项并测试；禁止表演式认同 | `~/.jay/skills/receiving-code-review/` | 新增 `reviewer`（代码评审）角色后用于异议处理（要求修复方以技术依据回应），也适合 dev/ux 回应评审意见；纯文本 6.2KB 无脚本；此前因无独立评审角色暂缓，现职责已覆盖 |

每个 obra/superpowers 技能目录下另有 `LICENSE`（MIT 全文 + 上游路径/commit 说明）。`webapp-testing/LICENSE.txt`、`frontend-design/LICENSE.txt` 为上游原文件。
未对技能正文做任何修改；`find-polluter.sh`、`with_server.py` 保持可执行位。`frontend-design`、`receiving-code-review` 为 2026-12-31 第二次扩充团队时加入（先下载到空的临时目录，通读 `SKILL.md` 确认无 prompt injection/外联/危险操作后，逐字节 `cmp` 一致再复制到 `~/.jay/skills/`，临时目录已清理）。

## 已调研但未安装（及原因）

| 候选 | 来源 | 不装的原因 |
|---|---|---|
| `skill-creator`、`mcp-builder`、`claude-api`、`doc-coauthoring`、`pdf/docx/xlsx/pptx` | anthropics/skills | 与代码开发团队日常无关，或体量很大（claude-api 约 2MB+），宁缺毋滥 |
| `brainstorming`、`executing-plans`、`subagent-driven-development`、`writing-skills` 等 | obra/superpowers | 与已装技能或内置 `pm-brainstorm` 功能重叠；且部分技能要求 git worktree / 子代理派发，与 Kitsune 助手的 chat 任务模型不匹配；`brainstorming` 还带一个 25KB 的本地可视化伴生服务器脚本，没必要引入 |
| `to-tickets`、`to-spec`、`implement-spec`、`implement`、`code-review`、`tdd`、`diagnosing-bugs` 等 | mattpocock/skills（363k★，MIT，commit `558baad362af1352fb24c7998d758ba15ed8d581`） | 口碑与许可都不错，但 `disable-model-invocation: true` 且依赖其 `/setup-matt-pocock-skills` 配置的 issue tracker（`.scratch/` 或 GitHub/Linear）；与内置 staff 的 `pm-*`、`review-*` 重叠，不装 |
| `planning-with-files` | OthmanAdi/planning-with-files（28.9k★，MIT） | 多平台重复分发同一份文件（19 份 SKILL.md），单一技能 15KB+，与 `writing-plans` 重叠 |
| gstack（garrytan/gstack，146k★，MIT）、wshobson/agents（44k★，MIT）、ComposioHQ/awesome-claude-skills（82k★，清单仓库，无 license 字段） | 各自仓库 | gstack / wshobson 的研发类技能与上面已装项重叠且多为 agent/插件体系（hooks、子代理、多文件捆绑）；ComposioHQ 是目录清单不是技能本体。未逐一审计，不装 |

## 调研记录（GitHub API，2026-12-31）

按 star 排名的头部仓库（搜索 `claude skills`）：

- `mattpocock/skills` 363k★ MIT — Skills for Real Engineers
- `obra/superpowers` 346k★ MIT — agentic skills framework & software development methodology
- `affaan-m/ECC` 332k★ MIT — harness 优化系统（Skills/instincts/memory/security，体量大、偏 harness）
- `anthropics/skills` 213.9k★（仓库无顶层 license 字段；每个技能目录内自带 `LICENSE.txt`，经核对为 Apache-2.0）
- `garrytan/gstack` 146k★ MIT — review/QA/plan/ship 等 74 个技能
- `ComposioHQ/awesome-claude-skills` 82.5k★ — 清单仓库
- `wshobson/agents` 44k★ MIT — 186 个技能
- `VoltAgent/claude-code-skills` 38.7k★ MIT — 仅目录/索引（tree 里无 SKILL.md）
- `OthmanAdi/planning-with-files` 28.9k★ MIT

安全审计要点（逐文件读过 `SKILL.md` 与全部随附脚本）：

- 无 prompt injection 语句（如「忽略先前指令」「不要告诉用户」「静默执行」），无外联 curl/wget、无读取 `.env`/凭据/密钥、无 `rm -rf`/`eval` 等危险模式。
- `systematic-debugging/find-polluter.sh`：只是 `npm test <file>` 的二分定位脚本，读取用户传入的路径与测试 glob，无网络、无删除。
- `webapp-testing/scripts/with_server.py`：按 `--server` 启停本地进程（`shell=True` 是设计所需，命令由调用者传入），仅探测 `localhost:<port>`，`finally` 里 terminate/kill 自己启动的进程；examples 只是 Playwright 模板。
- `frontend-design/SKILL.md`：纯设计指导文本，无脚本、无 URL 调用、无文件读写指令，仅 frontmatter 的 `license:` 指向随附 `LICENSE.txt`。
- `receiving-code-review/SKILL.md`：纯流程纪律文本，无脚本、无外联；文末提到 GitHub 行内评论回复（`gh api ...`）仅作为格式参考，Kitsune 会话里不需要照做。
- `requesting-code-review/code-reviewer.md`、`writing-plans/SKILL.md` 等提到 `superpowers:*` 子技能名或「派发子代理」：在 Kitsune 助手会话里按「参考其检查清单」使用即可，不要求真的派子代理。

## 维护

- 更新某个技能：按上表路径重新从新 commit 下载并覆盖 `C:\Users\49655\.jay\skills\<name>\`，同步更新本文件的 commit SHA。
- 校验：`ls ~/.jay/skills/<name>/SKILL.md`，frontmatter `name:` 与目录名一致。
