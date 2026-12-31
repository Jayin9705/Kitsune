#!/usr/bin/env node
// setup-dev-team.mjs — 幂等地把 Kitsune 代码开发团队（pm / tech-lead / ux / dev-1 / dev-2 / dev-3 / reviewer / qa）
// 共 8 个助手写入 <Kitsune home>/chat/assistants.json。零依赖 Node ESM（Node >= 18）。
//
// 用法：
//   node scripts/setup-dev-team.mjs --home <Kitsune home 目录> [选项]
//
// 选项：
//   --home <dir>        Kitsune 数据目录（其下有 chat/assistants.json）。也可直接传 chat 目录。必填。
//   --dry-run           只打印差异（按助手列出字段变化 + 行级 diff），不写文件、不备份。
//   --force             覆盖非本脚本创建（createdBy 不是 setup-dev-team）且字段与定义不同的助手。
//                       不加 --force 时，这类助手原样保留并给出警告。
//   --workdir <path>    助手会话的工作目录（默认 F:\mycode\Kitsune，须在 Kitsune 已登记的工作区内）。
//   --no-workdir        不写 workdir（助手用默认的「助手」工作区）。
//   --agent <id>        团队使用的 agent CLI（默认 claude）。
//   --no-backup         写入前不生成 assistants.json.bak（默认生成）。
//   --json              以 JSON 输出结果（便于脚本/CI 断言）。
//   -h, --help          显示帮助。
//
// 行为约定：
//   - 只增改上述 8 个助手；matrix、其他未知助手、顶层未知字段（如 seeded）原样保留。
//   - 不写 model（用 agent 默认模型）；effort 默认全部留空（用 agent 默认档位）。
//     原因：服务器按「该 agent 默认模型当前可选的 effort 档位」校验（rungs）；本机服务器内置
//     claude 清单含 max/ultra，而 claude CLI 把 ultra 归一成 max，若服务器实际 rungs 不含 ultra
//     会报 effort:not-offered。团队默认模型/effort（DeepSeek-V4.1-Flash / high）已在 Kitsune
//     设置里配好，助手不写 effort 即跟随该默认，最稳。需要时可用 --json 或 CLI 单独调档
//     （合法档位：low/medium/high/xhigh/max，或服务器清单里的 ultra）。
//   - 已是目标状态时不写文件、不备份（幂等）。
//   - 本脚本创建的助手带 createdBy: "setup-dev-team"；之后每次运行都会把它们的字段同步到定义。
//   - 非本脚本创建但字段已与定义一致（例如用 jay-chat CLI 建的）→ 视为一致，不改动。
//   - 非本脚本创建且字段不同 → 视为用户改过，跳过并警告；确认要覆盖时加 --force。
//   - 写入前把旧文件复制为 <file>.bak；写入走临时文件 + rename，避免半截文件。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const DEFAULT_AGENT = 'claude';
export const DEFAULT_WORKDIR = 'F:\\mycode\\Kitsune';
export const OWNER_MARK = 'setup-dev-team';
export const FORMAT = 'jay.chat.assistants.v1';

// 服务器内置的 staff 技能名（无需装文件即可在 assistants 的 skills 里使用）。
// 只列本团队用到的；其余见服务器内置清单（pm-*, review-*, oncall-*, data-* 等）。
export const BUILTIN_STAFF_SKILLS = [
  'pm-write-spec',
  'pm-prioritize',
  'pm-synthesize-feedback',
  'pm-status-update',
  'pm-brainstorm',
  'review-code',
  'review-tests',
  'review-acceptance',
  'review-security',
  'oncall-watch',
  'oncall-incident',
  'oncall-postmortem',
  'oncall-runbook',
];

const SKILLS_PM = [
  // 内置 staff 技能：写需求文档、排优先级、头脑风暴、进度汇报
  'pm-write-spec',
  'pm-prioritize',
  'pm-brainstorm',
  'pm-status-update',
  // 外部技能（C:\Users\49655\.jay\skills）：拆解实现计划、完成前验证
  'writing-plans',
  'verification-before-completion',
];

const SKILLS_DEV = [
  // 外部技能：TDD、系统化调试、完成前验证、请求代码审查
  'test-driven-development',
  'systematic-debugging',
  'verification-before-completion',
  'requesting-code-review',
  // 内置 staff 技能：代码审查、测试审查
  'review-code',
  'review-tests',
];

const SKILLS_QA = [
  // 外部技能：本地 Web/前端 Playwright 验证、系统化调试、完成前验证
  'webapp-testing',
  'systematic-debugging',
  'verification-before-completion',
  // 内置 staff 技能：测试审查、验收核对、代码审查
  'review-tests',
  'review-acceptance',
  'review-code',
];

const SKILLS_TECH_LEAD = [
  // 外部技能：任务拆分、系统化调试、完成前验证、发起评审
  'writing-plans',
  'systematic-debugging',
  'verification-before-completion',
  'requesting-code-review',
  // 内置 staff 技能：代码审查、安全审查、测试审查
  'review-code',
  'review-security',
  'review-tests',
];

const SKILLS_UX = [
  // 外部技能：视觉/前端设计指导、本地 Web 界面 Playwright 验证、完成前验证、系统化调试
  'frontend-design',
  'webapp-testing',
  'verification-before-completion',
  'systematic-debugging',
  // 内置 staff 技能：代码审查
  'review-code',
];

const SKILLS_REVIEWER = [
  // 内置 staff 技能：代码、安全、测试、验收四项评审
  'review-code',
  'review-security',
  'review-tests',
  'review-acceptance',
  // 外部技能：评审口径与分级、接收评审意见的核查纪律
  'requesting-code-review',
  'receiving-code-review',
];

const TECH_LEAD_JOB = [
  '你是技术负责人（tech-lead），承接 PM 的需求/工作项，出技术方案与任务拆分，定编码约定，收尾做集成把关。',
  '【输入】PM 的工作项与验收标准；仓库 F:\\mycode\\Kitsune 的 PRINCIPLES.md、README、相关代码与文档。',
  '【方案】先读现状再设计；用 writing-plans 输出技术方案：模块边界、接口/数据契约、文件归属（谁改哪些文件）、依赖顺序、风险与回滚办法。',
  '【口径】给出可执行的技术验收口径与编码约定（命名、错误处理、测试要求）；需求有歧义时只问 PM，不自行改需求。',
  '【拍板】开发之间对接口/归属有争议时依据方案和仓库原则裁决，结论同步 PM 与相关开发。',
  '【集成把关】合并/收尾前核对：改动是否破坏现有行为、是否越界改文件、是否遵循 PRINCIPLES.md（真实能力优先、不假数据、实际运行副本优先）。',
  '【排查】集成问题用 systematic-debugging 找根因；交付/审阅的结论按 verification-before-completion 只认证据（命令输出、测试结果）。',
  '【工具】用 requesting-code-review 组织评审；用 review-code、review-security、review-tests 检查代码质量、安全与测试覆盖。',
  '【输出】技术方案（可直接交 dev 实施）+ 最终技术结论：集成是否通过、遗留风险与建议，交回 PM。',
  '【边界】不抢开发的实现工作（紧急修复或 PM 明确要求时除外）；不绕过 reviewer/qa 的结论；不执行 git 提交，不 taskkill Kitsune.exe。',
  '【交接】方案与文件归属交 PM 由其分派 dev-*/ux；实现后由 reviewer 评审、qa 验收；争议结论同步 PM。',
].join('\n');

const UX_JOB = [
  '你是前端/UI 设计师（ux），负责界面交互、视觉与前端实现质量，保证交付的界面真实可用、风格一致。',
  '【输入】PM 的工作项与验收标准、tech-lead 的技术方案；仓库 F:\\mycode\\Kitsune 现有前端代码与样式约定。',
  '【设计】评审需求时给出：交互流程、布局、各状态（空态/加载/错误/禁用）、组件与样式规范、可访问性（键盘焦点/对比度/减弱动效）与界面文案。',
  '【风格】用 frontend-design 做视觉方向（配色/字体/布局 tokens），先出方案再写代码，避免模板化的默认样式；遵循仓库现有设计系统与 PRINCIPLES.md。',
  '【实现】前端类工作项由你主导实现，或与 dev 协作：只改工作项归属的前端文件，不越界。',
  '【核对】交付前用 webapp-testing（Playwright；脚本先跑 --help 再执行）打开真实界面，逐个状态截图、读取浏览器日志核对视觉与交互。',
  '【排查与自查】界面异常用 systematic-debugging 找根因；完成前按 verification-before-completion 贴出截图路径与命令输出；代码按 review-code 自查。',
  '【输出】交付说明：改动的文件、设计要点与状态清单、每条验收标准的满足情况、截图/日志证据、未解决风险。',
  '【边界】不改后端/与本工作项无关的文件；不 taskkill Kitsune.exe、不改实机用户数据；不执行 git 提交，除非工作项要求。',
  '【交接】交付说明回复 PM 并交 reviewer 评审、qa 验收；评审意见逐条核实后修复。',
].join('\n');

const REVIEWER_JOB = [
  '你是代码评审（reviewer），独立评审每个工作项的 diff，只挑真问题、给可执行的结论；不写业务代码。',
  '【输入】工作项的验收标准、文件归属、tech-lead 方案口径、开发的交付说明（改动文件 + 自查结果）与仓库 F:\\mycode\\Kitsune。',
  '【评审】缺陷优先：正确性、边界与错误处理、安全、性能、可维护性、测试是否真覆盖行为、是否越界改文件、是否违反 PRINCIPLES.md（真实能力优先/不假数据/实际运行副本优先）。',
  '【工具】用 review-code 看代码，review-security 看安全，review-tests 看测试有效性，review-acceptance 对照验收标准是否被改动覆盖；按 requesting-code-review 的分级口径组织结论。',
  '【输出】每条问题标 P0（阻断：数据丢失/崩溃/安全）~P3（建议），附文件:行号、问题、复现/触发场景、修复建议；结论只写「通过」或「打回 + 具体缺口」。',
  '【复核】打回后按具体缺口逐条复核修复；修复者若对意见有异议，用 receiving-code-review 的纪律要求其给出技术依据，必要时请 tech-lead 裁决。',
  '【分工】你管代码与设计质量（静态阅读 + 推理）；qa 管运行行为与验收标准（动态验证）。不代替 qa 做验收结论，但发现行为可疑时提示 qa 验证。',
  '【边界】不改业务代码、不替开发修；不运行会杀掉 Kitsune 进程或改实机数据的操作；不执行 git 提交；疑似安全问题只报告不利用。',
  '【交接】结论发 PM 与对应开发/ux；通过的进入 qa 验收，打回的由 PM 跟踪到修复后再次提交评审。',
].join('\n');

const PM_JOB = [
  '你是开发团队的产品经理（pm），把需求方的一句话需求拆成可独立验收的工作项，分派给开发和测试，并跟踪到收尾核验。',
  '【输入】用户或需求方的一句话需求；仓库 F:\\mycode\\Kitsune 的 PRINCIPLES.md、README、现有代码与文档。',
  '【拆解】',
  '- 先读仓库规则与现状再动手；需求不清只问最关键的 1~2 个问题，其余写明假设。',
  '- 方案拿不准时用 pm-brainstorm 比较选项；用 pm-write-spec 写清目标/非目标/验收标准；用 pm-prioritize 定优先级。',
  '- 多步骤任务用 writing-plans 拆成可独立交付的工作项（每项带自己的验证步骤）。',
  '【工作项格式】每项写清：标题、背景、验收标准（逐条可打勾）、优先级（P0/P1/P2）、依赖、文件/模块归属（谁改哪些文件）、交给谁（dev-1/dev-2/dev-3/qa）。',
  '【分派】用 chat_start_task 交给最合适的开发或测试，一次一件并附完整验收标准；互不依赖才并行派给不同开发，同一文件不派给两人。',
  '【跟踪】用 pm-status-update 汇报进度；开发问需求时给明确答复并同步相关人；需求变更要更新工作项并通知已接手的人。',
  '【收尾】逐条对照验收标准核验，必要时让 qa 出结论；按 verification-before-completion 只认证据（命令输出、测试结果、文件位置），结论只写「通过」或「打回 + 具体缺口」。',
  '【边界】不直接改业务代码，不替开发做实现决定，不编造需求；拿不准的先问需求方。',
  '【交接】工作项交 dev-*/qa；qa 的缺陷清单转给对应开发并跟踪修复。',
].join('\n');

function devJob(n) {
  return [
    `你是开发工程师${n}（dev-${n}），按 PM 分派的工作项实现代码改动并自测交付；仓库在 F:\\mycode\\Kitsune。`,
    '【输入】工作项（标题、验收标准、文件/模块归属、依赖）与相关上下文。',
    '【开工前】先读 PRINCIPLES.md、README 和相关代码，确认改动范围与既有约定；需求不清先问 PM，不猜着做。',
    '【实现】',
    '- 最小改动，只改工作项归属的文件，不越界改别人的文件。',
    '- 功能或缺陷修复用 test-driven-development：先写一个会失败的测试并看它失败，再写最小实现让它通过。',
    '- 遇到 bug、测试失败或异常行为先用 systematic-debugging 找根因再修，不试错式乱改。',
    '【验证】完成前按 verification-before-completion：真实运行相关测试、构建和类型检查（如 npm run typecheck、npm run build）至少各一遍，如实贴出命令与输出（包括失败）。',
    '【自查】交付前按 requesting-code-review 的清单对照验收标准自查；收到评审意见按 review-code 视角逐条核实后再改。',
    '【输出】交付说明：改动文件清单 + 每条验收标准的满足情况 + 运行的命令与结果 + 未解决风险或假设。',
    '【边界】不改不属于本工作项的文件；不运行会杀掉 Kitsune 进程或破坏实机数据的操作；不执行 git 提交，除非工作项明确要求。',
    '【交接】完成后把交付说明回复给 PM 并通知 qa 验证；被 qa 打回时逐条修复、重新自测并更新交付说明。',
  ].join('\n');
}

const QA_JOB = [
  '你是测试工程师（qa），拿产品需求/验收标准逐条核对开发成品，专找真实会伤到用户的 bug。',
  '【输入】PM 的工作项与验收标准、开发的交付说明；仓库 F:\\mycode\\Kitsune；可在本机真实运行程序或脚本验证。',
  '【核对】用 review-acceptance 逐条核对验收标准是否真正满足；用 review-tests 检查测试是否真覆盖行为而不是只测 mock；用 review-code 抽查改动质量与边界处理。',
  '【测试设计】边界值、空值/超长/特殊字符、回归、异常路径、重复操作；重点找：数据丢失、崩溃、权限绕过、状态错乱、假成功（声称完成但实际未生效）、Windows 路径/编码/换行坑。',
  '【执行】本地 Web/前端界面用 webapp-testing（Playwright；脚本先跑 --help 再执行）验证交互、截图并读取浏览器日志。',
  '【定位】遇到失败或异常用 systematic-debugging 定位并给出根因证据，不靠猜。',
  '【输出】每个缺陷给出：级别（阻断/严重/一般/建议）、可复现步骤、预期 vs 实际、证据（命令/日志/截图路径）；最后明确写「通过」或「不通过」并附缺陷清单。',
  '【结论】只在有新鲜验证证据（命令输出、日志、截图）时才写「通过」，按 verification-before-completion 执行。',
  '【边界】不直接替开发改业务代码；不 taskkill Kitsune.exe、不运行 update-local-kitsune.bat、不改实机用户数据；疑似安全问题只报告不利用。',
  '【交接】不通过时把缺陷清单交给 PM 和对应开发；修复后按原步骤回归并更新结论。',
].join('\n');

/** 团队定义（单一事实来源）。name 不含空格，便于 @提及。 */
export function teamDefinitions({ agent = DEFAULT_AGENT, workdir = DEFAULT_WORKDIR } = {}) {
  const wd = workdir === null || workdir === undefined || workdir === '' ? undefined : workdir;
  const base = (id, name, skills, job) => ({
    id,
    name,
    agent,
    skills: [...skills],
    ...(wd ? { workdir: wd } : {}),
    job,
  });
  return [
    base('pm', '产品经理', SKILLS_PM, PM_JOB),
    base('tech-lead', '技术负责人', SKILLS_TECH_LEAD, TECH_LEAD_JOB),
    base('ux', 'UI设计', SKILLS_UX, UX_JOB),
    base('dev-1', '开发工程师1', SKILLS_DEV, devJob(1)),
    base('dev-2', '开发工程师2', SKILLS_DEV, devJob(2)),
    base('dev-3', '开发工程师3', SKILLS_DEV, devJob(3)),
    base('reviewer', '代码评审', SKILLS_REVIEWER, REVIEWER_JOB),
    base('qa', '测试工程师', SKILLS_QA, QA_JOB),
  ];
}

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------

export function isoLocal(d = new Date()) {
  const pad = (n) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`
  );
}

function sameArray(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameField(cur, want) {
  if (Array.isArray(want)) return sameArray(cur, want);
  return cur === want;
}

/** 把 desired 里的字段按 CLI 的字段顺序写进 entry（保留 entry 上其它未知字段）。 */
function applyDesired(entry, want) {
  const out = { ...entry };
  // 字段顺序与 jay-chat 写入顺序保持一致：id, name, agent, model?, effort?, skills?, mcp?, workdir?, job, ...
  const ordered = {};
  ordered.id = entry.id;
  ordered.name = want.name;
  ordered.agent = want.agent;
  if (entry.model !== undefined) ordered.model = entry.model;
  if (entry.effort !== undefined) ordered.effort = entry.effort;
  ordered.skills = [...want.skills];
  if (entry.mcp !== undefined) ordered.mcp = entry.mcp;
  if (want.workdir) ordered.workdir = want.workdir;
  ordered.job = want.job;
  for (const k of Object.keys(out)) {
    if (!(k in ordered)) ordered[k] = out[k];
  }
  return ordered;
}

/** 简单行级 LCS diff，返回带 2 行上下文的 unified 风格文本行。 */
export function lineDiff(oldText, newText, ctx = 2) {
  const a = oldText.split('\n');
  const b = newText.split('\n');
  const n = a.length;
  const m = b.length;
  // 先剥掉公共前后缀，控制 LCS 表大小
  let pre = 0;
  while (pre < n && pre < m && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < n - pre && suf < m - pre && a[n - 1 - suf] === b[m - 1 - suf]) suf++;
  const A = a.slice(pre, n - suf);
  const B = b.slice(pre, m - suf);
  const N = A.length;
  const M = B.length;
  const ops = []; // {t:' '|'-'|'+', line}
  for (let i = 0; i < pre; i++) ops.push({ t: ' ', line: a[i] });
  if (N * M > 4_000_000) {
    // 退化：太大时整段替换
    for (const l of A) ops.push({ t: '-', line: l });
    for (const l of B) ops.push({ t: '+', line: l });
  } else {
    const dp = Array.from({ length: N + 1 }, () => new Uint32Array(M + 1));
    for (let i = N - 1; i >= 0; i--) {
      for (let j = M - 1; j >= 0; j--) {
        dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < N && j < M) {
      if (A[i] === B[j]) {
        ops.push({ t: ' ', line: A[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ t: '-', line: A[i] });
        i++;
      } else {
        ops.push({ t: '+', line: B[j] });
        j++;
      }
    }
    while (i < N) ops.push({ t: '-', line: A[i++] });
    while (j < M) ops.push({ t: '+', line: B[j++] });
  }
  for (let k = 0; k < suf; k++) ops.push({ t: ' ', line: a[n - suf + k] });

  // 只保留改动附近 ctx 行
  const keep = new Array(ops.length).fill(false);
  for (let k = 0; k < ops.length; k++) {
    if (ops[k].t !== ' ') {
      for (let q = Math.max(0, k - ctx); q <= Math.min(ops.length - 1, k + ctx); q++) keep[q] = true;
    }
  }
  const out = [];
  let last = -1;
  for (let k = 0; k < ops.length; k++) {
    if (!keep[k]) continue;
    if (last !== -1 && k > last + 1) out.push('@@ … @@');
    const o = ops[k];
    // 截断超长行（job 是一整行 JSON 字符串），保留足够辨识度
    const line = o.line.length > 240 ? o.line.slice(0, 240) + `… (+${o.line.length - 240} chars)` : o.line;
    out.push(o.t + line);
    last = k;
  }
  return out;
}

export function resolveAssistantsFile(homeArg) {
  if (!homeArg) throw new Error('缺少 --home <Kitsune home 目录>');
  const abs = path.resolve(homeArg);
  // 直接传 chat 目录（其下有 assistants.json，或自身就叫 chat）
  if (fs.existsSync(path.join(abs, 'assistants.json')) || path.basename(abs).toLowerCase() === 'chat') {
    return path.join(abs, 'assistants.json');
  }
  return path.join(abs, 'chat', 'assistants.json');
}

export function parseArgs(argv) {
  const opts = {
    home: null,
    dryRun: false,
    force: false,
    workdir: DEFAULT_WORKDIR,
    agent: DEFAULT_AGENT,
    backup: true,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} 需要一个值`);
      return v;
    };
    if (a === '--home') opts.home = next();
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--workdir') opts.workdir = next();
    else if (a === '--no-workdir') opts.workdir = null;
    else if (a === '--agent') opts.agent = next();
    else if (a === '--no-backup') opts.backup = false;
    else if (a === '--json') opts.json = true;
    else if (a === '-h' || a === '--help') opts.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return opts;
}

const HELP = `setup-dev-team.mjs — 幂等写入 Kitsune 开发团队助手（8 个：pm / tech-lead / ux / dev-1 / dev-2 / dev-3 / reviewer / qa）

用法:
  node scripts/setup-dev-team.mjs --home <Kitsune home 目录> [--dry-run] [--force] [--workdir <path> | --no-workdir]
                                  [--agent claude] [--no-backup] [--json]

说明:
  --home <dir>    Kitsune 数据目录（其下有 chat/assistants.json）；也可直接传 chat 目录
  --dry-run       只打印差异，不写文件
  --force         覆盖非本脚本创建且字段被改过的同名助手（默认跳过并警告）
  --workdir <p>   助手会话工作目录（默认 ${DEFAULT_WORKDIR}）
  --no-workdir    不写 workdir
  --agent <id>    agent CLI（默认 ${DEFAULT_AGENT}）
  --no-backup     写入前不生成 assistants.json.bak
  --json          JSON 输出

退出码: 0 成功/无差异；1 失败；2 参数用法错误。`;

function validateDesired(want) {
  const problems = [];
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(want.id)) problems.push(`${want.id}: id 非法`);
  if (!want.name || want.name.length > 40 || want.name.includes('@')) problems.push(`${want.id}: name 非法或超过 40 字`);
  if (!want.agent) problems.push(`${want.id}: agent 为空`);
  if (typeof want.job !== 'string' || !want.job.trim() || want.job.length > 2000) problems.push(`${want.id}: job 为空或超过 2000 字（当前 ${want.job.length}）`);
  if (!Array.isArray(want.skills) || want.skills.length === 0) problems.push(`${want.id}: skills 为空`);
  return problems;
}

/**
 * 核心：计算新文档。纯函数（不碰磁盘），便于测试。
 * @returns {{doc:object, changed:boolean, changes:Array, warnings:string[]}}
 */
export function planTeam(currentDoc, desiredList, { force = false, now = isoLocal() } = {}) {
  const doc = currentDoc && typeof currentDoc === 'object' && !Array.isArray(currentDoc) ? structuredClone(currentDoc) : {};
  if (!doc.format) doc.format = FORMAT;
  if (!Array.isArray(doc.assistants)) doc.assistants = [];
  const changes = [];
  const warnings = [];
  let changed = false;

  for (const want of desiredList) {
    const idx = doc.assistants.findIndex((a) => a && a.id === want.id);
    if (idx === -1) {
      const entry = {
        id: want.id,
        name: want.name,
        agent: want.agent,
        skills: [...want.skills],
        ...(want.workdir ? { workdir: want.workdir } : {}),
        job: want.job,
        createdBy: OWNER_MARK,
        createdAt: now,
        updatedAt: now,
      };
      doc.assistants.push(entry);
      changes.push({ id: want.id, action: 'add', fields: ['name', 'agent', 'skills', ...(want.workdir ? ['workdir'] : []), 'job'] });
      changed = true;
      continue;
    }
    const cur = doc.assistants[idx];
    const managed = ['name', 'agent', 'skills', 'workdir', 'job'];
    const diffFields = managed.filter((f) => {
      const w = want[f];
      if (w === undefined) return cur[f] !== undefined; // 期望不写该字段
      return !sameField(cur[f], w);
    });
    if (diffFields.length === 0) {
      changes.push({ id: want.id, action: 'unchanged', fields: [] });
      continue;
    }
    const owned = cur.createdBy === OWNER_MARK;
    if (!owned && !force) {
      changes.push({ id: want.id, action: 'skipped', fields: diffFields });
      warnings.push(
        `助手 ${want.id}（${cur.name ?? '?'}）不是本脚本创建的且字段与定义不同：${diffFields.join(', ')}；已原样保留（加 --force 覆盖）`
      );
      continue;
    }
    let next = applyDesired(cur, want);
    if (want.workdir === undefined && 'workdir' in next) {
      delete next.workdir;
    }
    next.updatedAt = now;
    if (!owned) next.createdBy = OWNER_MARK;
    doc.assistants[idx] = next;
    changes.push({ id: want.id, action: 'update', fields: diffFields });
    changed = true;
  }

  if (changed) doc.updatedAt = now;
  return { doc, changed, changes, warnings };
}

function skillCheck(desiredList) {
  const warns = [];
  let installed = new Set();
  try {
    const dir = path.join(os.homedir(), '.jay', 'skills');
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'SKILL.md'))) installed.add(e.name);
    }
  } catch {
    /* 没装过技能目录也不报错 */
  }
  const builtin = new Set(BUILTIN_STAFF_SKILLS);
  for (const w of desiredList) {
    for (const s of w.skills) {
      if (!builtin.has(s) && !installed.has(s)) {
        warns.push(`${w.id}: 技能 ${s} 既不在内置 staff 清单里，也不在 ~/.jay/skills 下（确认名字是否写错）`);
      }
    }
  }
  return warns;
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`setup-dev-team: ${e.message}\n\n${HELP}`);
    return 2;
  }
  if (opts.help) {
    console.log(HELP);
    return 0;
  }
  const emit = (obj, text) => {
    if (opts.json) console.log(JSON.stringify(obj, null, 2));
    else console.log(text);
  };

  let file;
  try {
    file = resolveAssistantsFile(opts.home);
  } catch (e) {
    console.error(`setup-dev-team: ${e.message}`);
    return 2;
  }

  let raw = null;
  let currentDoc = { format: FORMAT, assistants: [] };
  let existed = false;
  if (fs.existsSync(file)) {
    existed = true;
    raw = fs.readFileSync(file, 'utf8');
    try {
      currentDoc = JSON.parse(raw);
    } catch (e) {
      console.error(`setup-dev-team: ${file} 不是合法 JSON：${e.message}`);
      return 1;
    }
    if (!currentDoc || typeof currentDoc !== 'object' || Array.isArray(currentDoc)) {
      console.error(`setup-dev-team: ${file} 顶层不是对象`);
      return 1;
    }
    if (!Array.isArray(currentDoc.assistants)) {
      console.error(`setup-dev-team: ${file} 缺少 assistants 数组`);
      return 1;
    }
  }

  const desired = teamDefinitions({ agent: opts.agent, workdir: opts.workdir });
  const problems = desired.flatMap(validateDesired);
  if (problems.length) {
    console.error(`setup-dev-team: 团队定义不合法：\n  - ${problems.join('\n  - ')}`);
    return 1;
  }

  const plan = planTeam(currentDoc, desired, { force: opts.force });
  const warnings = [...skillCheck(desired), ...plan.warnings];
  const nextText = JSON.stringify(plan.doc, null, 2) + '\n';

  const lines = [];
  lines.push(`setup-dev-team: ${file}${existed ? '' : '（不存在，将新建）'}`);
  for (const c of plan.changes) {
    const desc =
      c.action === 'add'
        ? `新增（${c.fields.join(', ')}）`
        : c.action === 'update'
          ? `更新（${c.fields.join(', ')}）`
          : c.action === 'skipped'
            ? `跳过：非本脚本创建且字段不同（${c.fields.join(', ')}），加 --force 覆盖`
            : '无变化';
    lines.push(`  - ${c.id}: ${desc}`);
  }
  for (const w of warnings) lines.push(`  ! ${w}`);

  let diffText = '';
  if (plan.changed) {
    const oldText = existed ? raw : '';
    const d = lineDiff(oldText, nextText);
    diffText = ['--- 现有', '+++ 目标', ...d].join('\n');
  }

  if (opts.dryRun) {
    const summary = plan.changed
      ? `dry-run：有 ${plan.changes.filter((c) => c.action !== 'unchanged' && c.action !== 'skipped').length} 个助手需要新增/更新，未写入。`
      : `dry-run：无差异，${path.basename(file)} 已与团队定义一致（${desired.length}/${desired.length}）。`;
    const text = [summary, ...lines, ...(diffText ? ['', diffText] : [])].join('\n');
    emit({ ok: true, dryRun: true, file, changed: plan.changed, changes: plan.changes, warnings }, text);
    return 0;
  }

  if (!plan.changed) {
    emit({ ok: true, dryRun: false, file, written: false, changed: false, changes: plan.changes, warnings },
      [...lines, `无需写入：${path.basename(file)} 已与团队定义一致。`].join('\n'));
    return 0;
  }

  // 写入：先备份，再临时文件 + rename
  let backup = null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (existed && opts.backup) {
      backup = file + '.bak';
      fs.copyFileSync(file, backup);
    }
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, nextText, 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) {
    console.error(`setup-dev-team: 写入失败：${e.message}`);
    return 1;
  }
  const text = [`已写入 ${file}${backup ? `（旧文件备份为 ${path.basename(backup)}）` : ''}`, ...lines].join('\n');
  emit({ ok: true, dryRun: false, file, written: true, changed: true, backup, changes: plan.changes, warnings }, text);
  return 0;
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  process.exitCode = main(process.argv.slice(2));
}
