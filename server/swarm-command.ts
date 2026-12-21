import {
  formatDispatchModelLabel,
  type DispatchAgentOption,
  type DispatchTargetConfig,
  type KswarmHostCommand,
} from '../shared/dispatch-types';

export const KSWARM_COMMAND_NAME = 'kswarm';

export const KSWARM_HOST_COMMAND: Readonly<KswarmHostCommand> = Object.freeze({
  name: KSWARM_COMMAND_NAME,
  description: 'Cross-CLI multi-agent swarm orchestration (coexists with AGY native /swarm)',
  source: 'host',
});

const KSWARM_LEADING_RE = /^\/kswarm(?:\s+([\s\S]*)|$)/i;
const BOARD_MENTION_RE =
  /(?:^|[^\w.%+-])@([a-zA-Z][a-zA-Z0-9_-]*)(?![a-zA-Z0-9_-]|\/|\.[a-zA-Z0-9])/g;
const SWARM_TIMESTAMP_RE = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)/;
const ROLE_PREAMBLE_RE =
  /^(?:(?:working\s+dir(?:ectory)?|cwd|工作目录|role|角色)\s*[:：][^\n]*(?:\n|$)|(?:(?:you\s+are|you're|your\s+role\s+is|read-only|important)\b|你是|你的角色是|只读|注意|重要)[^.!?。！？\n]*[.!?。！？:：]?)\s*/i;
const TASK_LABEL_SPLIT_RE =
  /(?:^|[\n.!?。！？])[ \t>*_-]*(?:your\s+(?:task|job|assignment|goal|focus)\s*(?:is\s+to\b|is\b|[:：])|(?:task|assignment)s?\s*[:：]|(?:你的)?任务\s*(?:是|[:：]))\s*(?=\S)/i;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Format an epoch ms timestamp as AGY's local `YYYY-MM-DD HH:MM:SS` string.
 */
export function formatSwarmTimestamp(ms = Date.now()): string {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now());
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/**
 * Parse AGY's `YYYY-MM-DD HH:MM:SS` timestamp back to epoch ms (exact match to vendor `pas()`).
 */
export function parseSwarmTimestamp(time: string | null | undefined): number | undefined {
  const match = SWARM_TIMESTAMP_RE.exec(time ?? '');
  if (!match) return undefined;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  const ms = new Date(year, month - 1, day, hour, minute, second).getTime();
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * Sanitize a worker alias or taskId into an AGY-style lowercase member name.
 */
export function sanitizeSwarmMemberName(raw: string, fallback = 'worker'): string {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 32);
  if (cleaned && /^[a-z0-9]/.test(cleaned)) {
    return cleaned;
  }
  const fb = String(fallback || 'worker')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 24);
  return fb || 'worker';
}

/**
 * Derive a concise task label for `plan.json`, skipping leading Chinese/English role preambles.
 */
export function summarizeSwarmTaskTitle(rawTask: string, maxLen = 80): string {
  if (typeof rawTask !== 'string') return '';
  let text = rawTask
    .replace(/\r\n?/g, '\n')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .trim();
  const explicitTask = TASK_LABEL_SPLIT_RE.exec(text);
  if (explicitTask) {
    text = text.slice(explicitTask.index + explicitTask[0].length).trim();
  } else {
    for (let i = 0; i < 6; i += 1) {
      const next = text.replace(ROLE_PREAMBLE_RE, '').trimStart();
      if (next === text) break;
      text = next;
    }
  }
  const lines = text
    .split('\n')
    .map((line) =>
      line
        .trim()
        .replace(/^#{1,6}\s+/, '')
        .replace(/^(?:[-*+•]\s+|\d+[.)、]\s+)/, '')
        .replace(/[*_`~]/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean);
  let chosen = lines[0] ?? '';
  for (const line of lines) {
    if (!ROLE_PREAMBLE_RE.test(line)) {
      chosen = line;
      break;
    }
  }
  chosen = chosen.replace(/[.。:：]+$/, '').trim();
  if (!chosen) return '';
  return chosen.length <= maxLen ? chosen : `${chosen.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export type ParsedKswarmCommand =
  | { matched: true; argument: string }
  | { matched: false };

/**
 * Parse a leading `/kswarm` (case-insensitive) slash command.
 * Requires whitespace or end-of-string immediately after `/kswarm`.
 * Leaves `/swarm`, `/kswarming`, and normal prompts unmatched.
 */
export function parseKswarmCommand(prompt: string): ParsedKswarmCommand {
  if (typeof prompt !== 'string') return { matched: false };
  const trimmedStart = prompt.trimStart();
  const match = KSWARM_LEADING_RE.exec(trimmedStart);
  if (!match) return { matched: false };
  return {
    matched: true,
    argument: (match[1] ?? '').trim(),
  };
}

/**
 * Extract case-insensitive `@alias` mentions and `@all` broadcast flag from board text.
 * Ignores email addresses (e.g. `user@example.com`) and scoped package names (`@types/node`).
 */
export function extractBoardMentions(text: string): { toAliases: string[]; all: boolean } {
  if (typeof text !== 'string' || !text.includes('@')) {
    return { toAliases: [], all: false };
  }
  const seen = new Set<string>();
  const toAliases: string[] = [];
  let all = false;
  BOARD_MENTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = BOARD_MENTION_RE.exec(text)) !== null) {
    const alias = match[1]?.toLowerCase();
    if (!alias) continue;
    if (alias === 'all') {
      all = true;
      continue;
    }
    if (!seen.has(alias)) {
      seen.add(alias);
      toAliases.push(alias);
    }
  }
  return { toAliases, all };
}

function allocateUniqueToken(base: string, usedLower: Set<string>, fallbackSuffix: string): string {
  const cleanBase = base.trim();
  if (!usedLower.has(cleanBase.toLowerCase())) {
    usedLower.add(cleanBase.toLowerCase());
    return cleanBase;
  }
  let candidate = `${cleanBase}${fallbackSuffix}`;
  let idx = 2;
  while (usedLower.has(candidate.toLowerCase())) {
    candidate = `${cleanBase}${fallbackSuffix}-${idx++}`;
  }
  usedLower.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Build the hybrid `/kswarm` worker pool:
 * - Priority 1: keep all explicitly configured `enabled` runnable targets verbatim.
 * - Priority 2: auto-append installed, runnable, signed-in agents not already covered by
 *   a configured target (and include `brainAgent` itself if installed & runnable so the
 *   coordinator can shard parallel work to itself via `fresh: true`).
 * Ensures unique case-insensitive aliases and IDs.
 */
export function mergeSwarmWorkerPool(params: {
  brainAgent: string;
  configuredTargets: DispatchTargetConfig[];
  availableAgents: DispatchAgentOption[];
  runnableIds: ReadonlySet<string>;
}): DispatchTargetConfig[] {
  const cleanBrain = String(params.brainAgent || '').trim().toLowerCase();
  const runnableIds = params.runnableIds;
  const result: DispatchTargetConfig[] = [];
  const usedAliases = new Set<string>();
  const usedIds = new Set<string>();
  const coveredAgents = new Set<string>();

  for (const target of params.configuredTargets || []) {
    if (!target || !target.enabled) continue;
    const agentId = String(target.agent || '').trim().toLowerCase();
    if (!agentId || !runnableIds.has(agentId)) continue;
    const alias = String(target.alias || agentId).trim() || agentId;
    const id = String(target.id || `cfg-${agentId}`).trim() || `cfg-${agentId}`;
    const preserved: DispatchTargetConfig = {
      ...target,
      id,
      alias,
      agent: agentId,
      enabled: true,
    };
    result.push(preserved);
    usedAliases.add(alias.toLowerCase());
    usedIds.add(id.toLowerCase());
    coveredAgents.add(agentId);
  }

  for (const opt of params.availableAgents || []) {
    if (!opt || !opt.installed || !opt.runnable) continue;
    const agentId = String(opt.id || '').trim().toLowerCase();
    if (!agentId || !runnableIds.has(agentId)) continue;
    if (coveredAgents.has(agentId)) continue;

    // For other CLIs, require signedIn === true to avoid auto-adding clearly unauthenticated
    // workers that would fail immediately. The active brain CLI itself is already running and
    // usable for self-sharding (with `fresh: true`).
    if (agentId !== cleanBrain && opt.signedIn !== true) continue;

    const id = allocateUniqueToken(`kswarm-auto-${agentId}`, usedIds, '');
    const alias = allocateUniqueToken(agentId, usedAliases, '-auto');
    result.push({
      id,
      alias,
      agent: agentId,
      model: null,
      effort: null,
      roleNote: 'auto-discovered installed CLI worker',
      enabled: true,
      roleTemplate: 'general',
    });
    coveredAgents.add(agentId);
  }

  return result;
}

/**
 * Format a concise bilingual usage message when the user enters bare `/kswarm`.
 */
export function buildKswarmUsageMessage(pool: DispatchTargetConfig[]): string {
  const aliases = pool.map((t) => t.alias);
  const poolLine =
    aliases.length > 0
      ? `可用 worker 别名 / Available workers (${aliases.length}): ${aliases.join(', ')}`
      : '当前未检测到可用 worker CLI / No ready worker CLI detected yet (请在 Agent Dispatch 中启用目标或先登录至少一个 CLI)。';
  return [
    '用法 / Usage: /kswarm <任务描述>',
    '示例 / Example: /kswarm 排查并修复登录页样式问题，并补全测试',
    poolLine,
    '提示 / Note: /kswarm 为 Kitsune 跨 CLI 协同编排，Antigravity 原生 /swarm 保持独立不受影响。',
  ].join('\n');
}

/**
 * Build the concise coordinator playbook injected for a `/kswarm <goal>` turn.
 */
export function buildKswarmCoordinatorPrompt(params: {
  goal: string;
  brainAgent: string;
  pool: DispatchTargetConfig[];
  maxConcurrency: number;
}): string {
  const cleanBrain = String(params.brainAgent || '').trim().toLowerCase() || 'coordinator';
  const maxConc = Math.max(1, Math.round(params.maxConcurrency || 4));
  const poolLines =
    params.pool.length > 0
      ? params.pool.map((t) => {
          const source = t.id.startsWith('kswarm-auto-') ? 'auto' : 'configured';
          const model = formatDispatchModelLabel(t.model) || 'default';
          const parts = [
            `alias="${t.alias}"`,
            `agent="${t.agent}"`,
            `source="${source}"`,
            `model="${model}"`,
          ];
          if (t.effort) parts.push(`effort="${t.effort}"`);
          if (t.roleTemplate && t.roleTemplate !== 'general') {
            parts.push(`role="${t.roleTemplate}"`);
          }
          const note = t.roleNote ? ` — ${t.roleNote}` : '';
          return `- ${parts.join(' ')}${note}`;
        })
      : ['- (no ready worker aliases detected; handle directly or ask user to configure/sign in a CLI)'];

  return [
    `<kswarm-session coordinator="${cleanBrain}" maxConcurrency="${maxConc}">`,
    'You are the coordinator for a Kitsune cross-CLI `/kswarm` orchestration run.',
    'Playbook:',
    '- Split the goal into independent, non-overlapping file ownership slices (never assign two concurrent workers to edit the same file).',
    `- Call \`dispatch_agent\` in parallel (up to maxConcurrency=${maxConc}). Provide a short descriptive worker alias in \`taskId\` (e.g. \`verify-audit\`, \`graph-review\`), explicit \`claimedFiles\`, \`dependsOn\` (for sequential stages), and \`verifyCommand\` where relevant. Use \`fresh: true\` for concurrent parallel instances of the same alias (including sharding to \`${cleanBrain}\`).`,
    process.platform === 'win32'
      ? '- Host shell is Windows `cmd.exe`: in `verifyCommand`, never use POSIX-only tools (`tail`, `head`, `grep`, `cat`); prefer `node -e` or cross-platform commands.'
      : '- Host shell is `/bin/sh`: keep `verifyCommand` portable and fast.',
    '- Start each worker `task` prompt with a concise actionable title line (NOT a multi-sentence role preamble).',
    '- For non-trivial code changes, add a dedicated verifier/review task with `dependsOn` pointing to the implementation tasks.',
    '- Use `post_board_note` to record the mission plan, decisions, file claims, and coordination references with `@alias`, `@all`, `[done]`, and `#seq` (e.g., `#1`). Workers share the blackboard via `read_board_notes` / `post_board_note`.',
    '- Never poll, sleep, or loop checking worker status. End your turn right after dispatching — Kitsune wakes you automatically via the Wait-All barrier (`<dispatch-result>`, or immediately on error) and `<dispatch-check>`.',
    '- On mid-swarm user steers: act immediately on redirects (`steer_dispatched_worker` / `stop_dispatched_worker` / `dispatch_agent`), or reply minimally when the user says no reply is needed, then end the round so Kitsune continues holding until workers finish.',
    '- On wake, inspect results, use `steer_dispatched_worker` / `stop_dispatched_worker` if needed, integrate verified changes, and present a concise final summary.',
    '- Security: never escalate permissions; workers inherit your permission tier and cannot recursively call `dispatch_agent` or `/kswarm`.',
    '- Note: `/kswarm` is Kitsune cross-CLI orchestration and remains separate from Antigravity native `/swarm`.',
    'Available workers:',
    ...poolLines,
    '</kswarm-session>',
    '',
    '<kswarm-goal>',
    params.goal.trim(),
    '</kswarm-goal>',
  ].join('\n');
}
