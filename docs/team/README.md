# Kitsune 代码开发团队（PM + 技术负责人 + UI 设计 + 开发×3 + 代码评审 + 测试）

用 Kitsune 聊天（`$HOME/chat`）的「助手（assistants）」机制组一支开发团队：产品经理拆需求，技术负责人出方案与拆分，开发/UI 设计实现，代码评审独立把关，测试逐条核对。
定义写在实机 `$HOME/chat/assistants.json`（`$HOME` = `F:\Kitsune-Portable\Kitsune-v1.2.6-win-x64-portable\Kitsune-win-x64-portable\.kitsune-data\home`），
由 `scripts/setup-dev-team.mjs` 幂等生成；外部技能装在 `C:\Users\49655\.jay\skills\`（清单见 [skills-installed.md](skills-installed.md)）。

## 角色表

| id（uid） | name | agent | skills | 一句话职责 |
|---|---|---|---|---|
| `pm`（ai-pm） | 产品经理 | claude | `pm-write-spec`, `pm-prioritize`, `pm-brainstorm`, `pm-status-update`, `writing-plans`, `verification-before-completion` | 把一句话需求拆成可独立验收的工作项（验收标准/优先级/依赖/文件归属），`chat_start_task` 分派，跟踪，收尾逐条核验给「通过/打回」 |
| `tech-lead`（ai-tech-lead） | 技术负责人 | claude | `writing-plans`, `systematic-debugging`, `verification-before-completion`, `requesting-code-review`, `review-code`, `review-security`, `review-tests` | 接 PM 的工作项出技术方案与任务拆分（模块边界/接口与数据契约/文件归属/依赖顺序/风险与回滚），定编码约定与验收技术口径，裁决开发间接口争议，收尾做集成把关并把技术结论交回 PM；不抢开发的实现工作（紧急修复除外） |
| `ux`（ai-ux） | UI设计 | claude | `frontend-design`, `webapp-testing`, `verification-before-completion`, `systematic-debugging`, `review-code` | 负责界面/交互/视觉与前端实现质量：需求评审给交互流程、布局、各状态（空态/加载/错误/禁用）、组件与样式规范、可访问性与文案；前端类工作项由 ux 主导或与 dev 协作实现，交付前用真实界面/截图核对 |
| `dev-1`（ai-dev-1） | 开发工程师1 | claude | `test-driven-development`, `systematic-debugging`, `verification-before-completion`, `requesting-code-review`, `review-code`, `review-tests` | 接工作项，读 PRINCIPLES.md 与现有代码，最小改动实现，跑测试/构建/类型检查并如实汇报 |
| `dev-2`（ai-dev-2） | 开发工程师2 | claude | 同 dev-1 | 同 dev-1（人数只为并行） |
| `dev-3`（ai-dev-3） | 开发工程师3 | claude | 同 dev-1 | 同 dev-1（人数只为并行） |
| `reviewer`（ai-reviewer） | 代码评审 | claude | `review-code`, `review-security`, `review-tests`, `review-acceptance`, `requesting-code-review`, `receiving-code-review` | 独立评审每个工作项的 diff（不写业务代码）：缺陷优先，按 P0~P3 分级给「通过 / 打回 + 具体缺口」，打回后复核修复；管代码与设计质量（静态+推理） |
| `qa`（ai-qa） | 测试工程师 | claude | `webapp-testing`, `systematic-debugging`, `verification-before-completion`, `review-tests`, `review-acceptance`, `review-code` | 按验收标准逐条核对，设计并执行边界/回归/异常场景，输出可复现步骤+预期 vs 实际+证据+通过/不通过与缺陷分级；不替开发改业务代码；管运行行为与验收标准（动态验证） |

- 八个助手都设了 `workdir = F:\mycode\Kitsune`（已确认在实机 `setting.json` 的 `workspaces` 里，`F:\mycode` 也在其中），**未设 `model` / `effort`**（用 agent 默认）。
  - `model` 不写：跟随团队 agent 默认模型（实机已切到 Kitsune Pool WorkBuddy 的 DeepSeek-V4.1-Flash，x0.00 计费）。
  - `effort` 不写：跟随默认档位（团队默认 effort 为 `high`）。claude 在服务器内置清单里可选 `low/medium/high/xhigh/max/ultra`，但 `ultra` 在 claude CLI 里会被归一成 `max`，服务器又按「当前模型实际可选档位（rungs）」校验，写错会报 `effort:not-offered` 导致整次写入被拒；而任务里给 reviewer/qa 设 `xhigh` 会让它们偏离团队统一的 `high` 默认。所以**全部留空最稳**，需要单独调档时再用 CLI `assistants set <id> --effort high|xhigh|max`（提交前先确认该模型可选档位）。
- `matrix`（Jay Bot，agent=antigravity）保持原样不动；`createdBy: "setup-dev-team"` 标记本脚本创建的条目。
- 服务器内置的 120 个 staff 技能名（`pm-*`、`review-*`、`oncall-*`、`data-*` 等）无需装文件即可用；外部技能只有 8 个（见 [skills-installed.md](skills-installed.md)），不与内置重复。

## 团队协作流程

```
PM 拆解 → tech-lead 方案/拆分 → dev / ux 实现 → reviewer 代码评审 → qa 验收 → PM 收尾核验
             ↑                                        │打回            │不通过
             └──────────── 争议裁决 ──────────────────┴──── 修复后回到对应环节（评审/验收）
```

1. **PM 拆解**：把一句话需求写成工作项（验收标准逐条可打勾、优先级、依赖、文件/模块归属、交给谁）。涉及多模块、新接口或跨人协作的工作项先交 `tech-lead`。
2. **tech-lead 方案/拆分**：出技术方案（模块边界、接口/数据契约、文件归属、依赖顺序、风险与回滚）、编码约定与技术验收口径；接口有争议时拍板；再把可执行方案交回 PM，由 PM 分派 `dev-*` 或 `ux`。
3. **dev / ux 实现**：`dev-*` 按 TDD 实现并自测；前端/界面类工作项由 `ux` 主导或与 `dev` 协作。交付说明含改动文件、命令/截图证据、每条验收标准的满足情况。
4. **reviewer 代码评审**：对交付说明里的 diff 做缺陷优先评审，输出 P0~P3 分级结论：「通过」或「打回 + 具体缺口」；打回后由 PM 跟踪修复，修复后再次提交 reviewer 复核。
5. **qa 验收**：对通过评审的交付按验收标准动态验证（运行程序/脚本、Playwright 操作真实界面、读日志截图），给「通过 / 不通过 + 缺陷清单」。
6. **PM 收尾核验**：逐条对照验收标准，只认证据（命令输出、测试结果、文件位置），结论只写「通过」或「打回 + 具体缺口」。

**reviewer 与 qa 的分工**

| | reviewer（代码评审） | qa（测试工程师） |
|---|---|---|
| 关注点 | 代码与设计质量：正确性、边界/错误处理、安全、性能、可维护性、测试是否真覆盖行为、是否越界改文件、是否违反 PRINCIPLES.md | 运行行为与验收标准：程序真实跑起来是否满足每条验收标准 |
| 方法 | 静态阅读 diff + 推理 | 动态验证：实际运行命令/程序、Playwright 操作界面、截图、读日志 |
| 结论 | 通过 / 打回 + 具体缺口（P0~P3） | 通过 / 不通过 + 缺陷清单（阻断/严重/一般/建议） |
| 不做什么 | 不写业务代码；不代替 qa 下验收结论 | 不替开发改代码；不单独替代代码评审 |

## 每个角色为什么带这些技能

- **pm**：`pm-brainstorm`/`pm-write-spec`/`pm-prioritize`/`pm-status-update` 是内置 staff 技能，覆盖需求文档、排优先级、方案讨论与进度汇报；`writing-plans` 提供「给没看过代码库的人也能执行」的任务拆解格式（文件、接口、每步测试与验证），正好对应工作项的「验收标准 + 文件归属」；`verification-before-completion` 用于收尾核验时只认新鲜证据。
- **tech-lead**：突出「架构 + 评审 + 安全」，与 dev 的「实现 + 调试」错开。`writing-plans` 用来产出可执行的技术方案与任务拆分；`review-code`/`review-security`/`review-tests` 让他在集成把关时从代码质量、安全、测试覆盖三个角度检查是否破坏现有行为、是否遵循 `PRINCIPLES.md`；`requesting-code-review` 提供评审分级口径和评审提示模板，用于组织评审；`systematic-debugging` 处理集成期问题定位根因；`verification-before-completion` 保证技术结论只认命令/测试证据，不凭感觉说「集成通过」。
- **ux**：`frontend-design`（官方 Anthropic 技能）给视觉方向——配色/字体/布局 tokens、两遍法（先出设计计划再自查是否像模板默认）与文案、动效、可访问性规范，解决「界面做得像模板」的问题；`webapp-testing`（Playwright）让 ux 交付前能真实打开界面逐状态截图核对；`systematic-debugging` 定位界面异常根因；`verification-before-completion` 要求附图/命令证据再说完成；`review-code` 让 ux 的代码改动按评审视角自查。
- **dev-1/2/3**：`test-driven-development`（先写失败测试再最小实现）、`systematic-debugging`（先找根因再修，3 次失败质疑架构）、`verification-before-completion`（宣称完成前必须跑验证命令并贴输出）覆盖「实现—调试—交付」三段；`requesting-code-review` 是交付前自查清单与评审分级口径；内置 `review-code`、`review-tests` 让开发能按评审视角自查、回应评审意见。
- **reviewer**：四个内置评审技能对应四个评审维度——`review-code`（代码质量）、`review-security`（安全）、`review-tests`（测试是否只测 mock/真覆盖行为）、`review-acceptance`（改动是否覆盖验收标准）；`requesting-code-review` 自带完整的只读评审提示模板（严重度分级、结论格式），是 reviewer 的输出口径；`receiving-code-review` 让 reviewer 在面对异议时要求修复方按「先核对代码事实、用技术理由反驳而非表面认同」的纪律回应，减少反复拉扯。
- **qa**：`webapp-testing`（官方 Anthropic 技能，Python Playwright + `with_server.py` 起停本地服务、截图、读浏览器日志）是 Kitsune 渲染端/本地页面的实操验证工具；`systematic-debugging` 用于把可疑现象定位到根因再报缺陷；内置 `review-acceptance` 逐条对照验收标准、`review-tests` 检查测试是否只测 mock、`review-code` 抽查改动；`verification-before-completion` 约束「通过」结论必须有证据。

## 怎么用

### 在聊天里用（实机）

聊天命令：`$HOME/chat/bin/jay-chat.exe`（`$HOME` 指 Kitsune home 目录；Git Bash 直接调用；或 `cmd //c "$(cygpath -w $HOME/chat/bin/jay-chat.cmd)"`）。

```bash
HC="$HOME/chat/bin/jay-chat.exe"     # 实际路径见上
"$HC" assistants list                # 看当前助手
"$HC" assistants list --json         # 机器可读
# 在群里 @ 某个助手（assistant 的 uid 是 ai-<id>；人也可以直接打 @产品经理）
"$HC" post general --mention ai-pm "把 XXX 需求拆一下，交给开发实现并让测试验收"
```

注意：助手之间的互相 @ 会被拒绝（`team-route`），跨角色协作走 `chat_start_task` 任务卡；开发/测试的产出通过任务线程回到 PM。

### 用 jay-chat CLI 重建（实机）

`jay-chat assistants add|set` 支持 `--name --agent --model --effort --skill（可重复或逗号分隔）--mcp --workdir --job --json`，写入格式与缩进同本脚本。逐条：

```bash
"$HC" assistants add pm    --name 产品经理     --agent claude --workdir 'F:\mycode\Kitsune' \
  --skill pm-write-spec --skill pm-prioritize --skill pm-brainstorm --skill pm-status-update \
  --skill writing-plans --skill verification-before-completion --job "$(cat pm.job.txt)"
"$HC" assistants add tech-lead --name 技术负责人 --agent claude --workdir 'F:\mycode\Kitsune' \
  --skill writing-plans --skill systematic-debugging --skill verification-before-completion \
  --skill requesting-code-review --skill review-code --skill review-security --skill review-tests --job "$(cat techlead.job.txt)"
"$HC" assistants add ux    --name UI设计       --agent claude --workdir 'F:\mycode\Kitsune' \
  --skill frontend-design --skill webapp-testing --skill verification-before-completion \
  --skill systematic-debugging --skill review-code --job "$(cat ux.job.txt)"
"$HC" assistants add dev-1 --name 开发工程师1   --agent claude --workdir 'F:\mycode\Kitsune' \
  --skill test-driven-development --skill systematic-debugging --skill verification-before-completion \
  --skill requesting-code-review --skill review-code --skill review-tests --job "$(cat dev1.job.txt)"
# dev-2 / dev-3 同理；reviewer：
"$HC" assistants add reviewer --name 代码评审   --agent claude --workdir 'F:\mycode\Kitsune' \
  --skill review-code --skill review-security --skill review-tests --skill review-acceptance \
  --skill requesting-code-review --skill receiving-code-review --job "$(cat reviewer.job.txt)"
# qa：
"$HC" assistants add qa    --name 测试工程师   --agent claude --workdir 'F:\mycode\Kitsune' \
  --skill webapp-testing --skill systematic-debugging --skill verification-before-completion \
  --skill review-tests --skill review-acceptance --skill review-code --job "$(cat qa.job.txt)"
# 已存在时用 set（同样参数，不带 --name/--agent 则保留原值）；移除用 remove <id>
```

`job` 文本的权威来源是本仓库 `scripts/setup-dev-team.mjs` 里的 `PM_JOB` / `TECH_LEAD_JOB` / `UX_JOB` / `devJob(n)` / `REVIEWER_JOB` / `QA_JOB`，改职责请改脚本再运行，不要在 CLI 里手改（会被下次同步覆盖）。可用 `node -e "import('./scripts/setup-dev-team.mjs').then(m=>process.stdout.write(m.teamDefinitions().find(d=>d.id==='ux').job))" > ux.job.txt` 导出。

> 说明：本次实机写入走的是脚本（字段与 CLI 等价），因为实测 `JAY_CHAT_DIR` 环境变量会被 `jay-chat.exe` 自带的 launcher 配置覆盖而指向实机目录，`--dir` 只在命令后置时生效——直接用 CLI 写入容易误写或写到错误目录。`assistants add` 的 `--skill`（可重复）、`--workdir`、`--job` 已在临时副本上用复制并改写 `jay-chat.launch` 的 exe 验证，产出字段与脚本一致。

### 用脚本重建（推荐，幂等）

```bash
# 在 F:\mycode\Kitsune 下，Node >= 18（实机 v22）
node scripts/setup-dev-team.mjs --home "F:\Kitsune-Portable\Kitsune-v1.2.6-win-x64-portable\Kitsune-win-x64-portable\.kitsune-data\home" --dry-run   # 只打印差异
node scripts/setup-dev-team.mjs --home "<同上>"            # 写入；旧文件备份为 assistants.json.bak
```

- 只增改 `pm/tech-lead/ux/dev-1/dev-2/dev-3/reviewer/qa`（共 8 个）；`matrix`、其他未知助手、顶层 `seeded` 等原样保留；JSON 2 空格缩进、LF、末尾换行，与现有文件一致。
- 幂等：已是目标状态时不写文件、不备份（`--dry-run` 显示「无差异」）。
- 本脚本创建的助手（`createdBy: "setup-dev-team"`）每次运行都会同步到定义；**非本脚本创建且字段不同**的同名助手视为用户改过，默认跳过并警告，确认要覆盖加 `--force`。
- 其他参数：`--workdir <path>`（默认 `F:\mycode\Kitsune`）、`--no-workdir`、`--agent <id>`（默认 `claude`）、`--no-backup`、`--json`。
- 脚本还会检查每个技能名是否在 `~/.jay/skills` 或内置 staff 清单里，写错名字会给出警告。
- 改动角色职责/技能：编辑脚本顶部的 `SKILLS_*` 与 `*_JOB`，再跑一次（或 `--dry-run` 看 diff）。
- 新角色上线：加 `tech-lead`/`ux`/`reviewer` 时 `--dry-run` 只显示这 3 个「新增」，原有 5 个为「无变化」；写入后 `jay-chat assistants list --json` 应显示 `count=9`（matrix + 8 个团队助手）。

## 注意事项

- **agent 只能用已安装的 CLI**：团队用 `claude`（实机 `cli-tools/npm/claude.cmd`，默认模型为 DeepSeek-V4.1-Flash）；`antigravity` 也可用（matrix 在用）。
  **内置 `kitsune` agent 目前不可当助手 agent**：需要实机重启 Kitsune 并启用新后端（补丁后的 server）后才可用；在那之前不要在 `assistants.json` 里把 agent 写成 `kitsune`。
- 服务器写 `assistants.json` 时会校验：agent 必须已安装、model/effort 必须在可选列表里（claude 为 `low/medium/high/xhigh/max/ultra`；服务器按实际模型 rungs 校验，不符报 `effort:not-offered`）、workdir 必须是已登记工作区或其子目录、skills 必须存在于 `~/.jay/skills` 或内置 staff 清单、job 不能为空且不超过 2000 字符。脚本写入后已用 `jay-chat assistants list --json` 验证可读。
- 不要直接手改 `matrix`；不要用 `taskkill Kitsune.exe`、不要运行 `update-local-kitsune.bat`（会杀掉正在跑的会话）。
- 备份文件：`assistants.json.bak-20261231` 是首次扩团队前的手工备份；`assistants.json.bak` 是脚本每次真正写入前自动覆盖的备份（本次扩充前已是 5 人版本）。
- 技能来源与许可详见 [skills-installed.md](skills-installed.md)；上游技能里提到的 `superpowers:*` 子技能或「派发子代理」在 Kitsune 助手会话里按参考清单使用即可，不必照搬。
- 本次未做 git 提交（按要求）。
