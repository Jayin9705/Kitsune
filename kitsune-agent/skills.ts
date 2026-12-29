import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SkillEntry, ToolDefinition, ToolResult } from './types';

export interface DiscoveredContext {
  instructions: Array<{ filePath: string; label: string; content: string }>;
  skills: SkillEntry[];
}

const MAX_INSTRUCTION_BYTES = 24 * 1024;
const MAX_USER_INSTRUCTION_BYTES = 8 * 1024;
const MAX_SKILL_BODY_BYTES = 48 * 1024;
const USER_INSTRUCTION_SUFFIX = ' (user)';

function isUserInstructionLabel(label: string): boolean {
  return label.endsWith(USER_INSTRUCTION_SUFFIX);
}

function isExistingFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isExistingDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Parses minimal YAML frontmatter from a SKILL.md file (zero external dependencies).
 */
export function parseSkillFrontmatter(raw: string): {
  name?: string;
  description?: string;
  body: string;
} {
  const normalized = raw.replace(/^\uFEFF/, '');
  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return { body: normalized };
  }
  const fm = match[1];
  const body = match[2];
  const lines = fm.split(/\r?\n/);

  let name: string | undefined;
  let description: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    let val = kv[2].trim();

    if (val === '|' || val === '>' || val === '|-' || val === '>-') {
      const folded: string[] = [];
      while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1])) {
        i++;
        folded.push(lines[i].trim());
      }
      val = folded.join(val.startsWith('>') ? ' ' : '\n').trim();
    } else if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }

    if (key === 'name' && val) name = val;
    if (key === 'description' && val) description = val;
  }

  return { name, description, body };
}

function fallbackSkillDescription(body: string): string {
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('<!--'));
  for (const line of lines) {
    const clean = line.replace(/^#+\s*/, '').trim();
    if (clean) return clean.slice(0, 180);
  }
  return 'On-demand skill instructions.';
}

function safeRealpath(p: string): string | null {
  try {
    const resolved = fs.realpathSync(p);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  } catch {
    return null;
  }
}

function resolveDirentKind(parentDir: string, entry: fs.Dirent): 'dir' | 'file' | 'other' {
  if (entry.isDirectory()) return 'dir';
  if (entry.isFile()) return 'file';
  // On Windows, directory junctions (e.g. ~/.agents/skills/*) and symlinks report
  // isDirectory() === false and isSymbolicLink() === true. Follow them safely via statSync.
  if (entry.isSymbolicLink()) {
    try {
      const st = fs.statSync(path.join(parentDir, entry.name));
      if (st.isDirectory()) return 'dir';
      if (st.isFile()) return 'file';
    } catch {
      // Broken symlink / unreadable target
    }
  }
  return 'other';
}

function scanSkillsInDir(
  dir: string,
  source: SkillEntry['source'],
  seenNames: Set<string>,
  out: SkillEntry[],
): void {
  if (!isExistingDir(dir)) return;

  const visitedRealDirs = new Set<string>();

  const visit = (curr: string, depth: number) => {
    if (depth > 3) return;
    const realKey = safeRealpath(curr);
    if (!realKey || visitedRealDirs.has(realKey)) return;
    visitedRealDirs.add(realKey);

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(curr, { withFileTypes: true });
    } catch {
      return;
    }

    // Check SKILL.md directly in curr (supports symlinked SKILL.md files)
    const skillMd = entries.find(
      (e) =>
        e.name.toLowerCase() === 'skill.md' && resolveDirentKind(curr, e) === 'file',
    );
    if (skillMd) {
      const filePath = path.join(curr, skillMd.name);
      try {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = parseSkillFrontmatter(raw);
        const name = (parsed.name || path.basename(curr)).trim();
        const key = name.toLowerCase();
        if (name && !seenNames.has(key)) {
          seenNames.add(key);
          out.push({
            name,
            description: (parsed.description || fallbackSkillDescription(parsed.body)).slice(0, 220),
            filePath,
            source,
          });
        }
      } catch {
        // Ignore unreadable skill files
      }
      return;
    }

    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      if (resolveDirentKind(curr, entry) !== 'dir') continue;
      visit(path.join(curr, entry.name), depth + 1);
    }
  };

  visit(dir, 0);
}

/**
 * Discovers workspace instruction files (`AGENTS.md`, `CLAUDE.md`, `KITSUNE.md`)
 * and `SKILL.md` skills across workspace, Kitsune data dirs, and user skill directories.
 */
export function discoverInstructionsAndSkills(opts: {
  workspaceRoot: string;
  env?: NodeJS.ProcessEnv;
  extraSkillDirs?: string[];
  homeDir?: string;
}): DiscoveredContext {
  const env = opts.env ?? process.env;
  const workspaceRoot = path.resolve(opts.workspaceRoot);

  // 1. Instruction files (workspace project instructions + independent user-global instructions)
  const projectCandidates: Array<{ full: string; label: string }> = [
    { full: path.join(workspaceRoot, 'AGENTS.md'), label: 'AGENTS.md' },
    { full: path.join(workspaceRoot, 'CLAUDE.md'), label: 'CLAUDE.md' },
    { full: path.join(workspaceRoot, 'KITSUNE.md'), label: 'KITSUNE.md' },
    { full: path.join(workspaceRoot, '.kitsune', 'AGENTS.md'), label: '.kitsune/AGENTS.md' },
    { full: path.join(workspaceRoot, '.claude', 'CLAUDE.md'), label: '.claude/CLAUDE.md' },
  ];

  const home = opts.homeDir ? path.resolve(opts.homeDir) : os.homedir();
  const userCandidates: Array<{ full: string; label: string }> = [];
  if (env.KITSUNE_DISABLE_USER_INSTRUCTIONS !== '1') {
    const kitsuneUserDir = env.KITSUNE_HOME?.trim() || path.join(home, '.kitsune');
    userCandidates.push(
      { full: path.join(kitsuneUserDir, 'AGENTS.md'), label: `.kitsune/AGENTS.md${USER_INSTRUCTION_SUFFIX}` },
      { full: path.join(kitsuneUserDir, 'CLAUDE.md'), label: `.kitsune/CLAUDE.md${USER_INSTRUCTION_SUFFIX}` },
      { full: path.join(kitsuneUserDir, 'KITSUNE.md'), label: `.kitsune/KITSUNE.md${USER_INSTRUCTION_SUFFIX}` },
      { full: path.join(home, '.claude', 'CLAUDE.md'), label: `.claude/CLAUDE.md${USER_INSTRUCTION_SUFFIX}` },
      { full: path.join(home, '.codex', 'AGENTS.md'), label: `.codex/AGENTS.md${USER_INSTRUCTION_SUFFIX}` },
    );
    if (env.KITSUNE_DATA_DIR?.trim()) {
      userCandidates.push(
        {
          full: path.join(env.KITSUNE_DATA_DIR.trim(), 'AGENTS.md'),
          label: `$KITSUNE_DATA_DIR/AGENTS.md${USER_INSTRUCTION_SUFFIX}`,
        },
        {
          full: path.join(env.KITSUNE_DATA_DIR.trim(), 'KITSUNE.md'),
          label: `$KITSUNE_DATA_DIR/KITSUNE.md${USER_INSTRUCTION_SUFFIX}`,
        },
      );
    }
  }

  const instructions: DiscoveredContext['instructions'] = [];
  const seenFiles = new Set<string>();

  const loadInstructionGroup = (
    candidates: Array<{ full: string; label: string }>,
    maxBytes: number,
  ) => {
    let totalBytes = 0;
    for (const item of candidates) {
      const full = path.resolve(item.full);
      if (!isExistingFile(full)) continue;
      const key = process.platform === 'win32' ? full.toLowerCase() : full;
      if (seenFiles.has(key)) continue;
      seenFiles.add(key);
      try {
        let content = fs.readFileSync(full, 'utf8').trim();
        if (!content) continue;
        const remaining = maxBytes - totalBytes;
        if (remaining <= 200) break;
        if (content.length > remaining) {
          content = `${content.slice(0, remaining)}\n...[truncated]`;
        }
        totalBytes += content.length;
        instructions.push({ filePath: full, label: item.label, content });
      } catch {
        // ignore
      }
    }
  };

  loadInstructionGroup(projectCandidates, MAX_INSTRUCTION_BYTES);
  if (userCandidates.length > 0) {
    loadInstructionGroup(userCandidates, MAX_USER_INSTRUCTION_BYTES);
  }

  // 2. Skills discovery
  const skills: SkillEntry[] = [];
  const seenNames = new Set<string>();

  const workspaceSkillDirs = [
    path.join(workspaceRoot, '.kitsune', 'skills'),
    path.join(workspaceRoot, '.agents', 'skills'),
    path.join(workspaceRoot, '.claude', 'skills'),
    path.join(workspaceRoot, 'skills'),
  ];
  for (const d of workspaceSkillDirs) {
    scanSkillsInDir(d, 'workspace', seenNames, skills);
  }

  const kitsuneSkillDirs: string[] = [];
  // Multi-root list (path.delimiter separated) injected by the Kitsune host
  // from session `skillRoots` (skill packs / selected skills / assistant skills).
  if (env.KITSUNE_SKILLS_DIRS) {
    for (const part of env.KITSUNE_SKILLS_DIRS.split(path.delimiter)) {
      const trimmed = part.trim();
      if (trimmed) kitsuneSkillDirs.push(trimmed);
    }
  }
  if (env.KITSUNE_SKILLS_DIR) kitsuneSkillDirs.push(env.KITSUNE_SKILLS_DIR);
  if (env.KITSUNE_DATA_DIR) kitsuneSkillDirs.push(path.join(env.KITSUNE_DATA_DIR, 'skills'));
  if (env.JAY_HOME) kitsuneSkillDirs.push(path.join(env.JAY_HOME, 'skills'));
  for (const d of kitsuneSkillDirs) {
    scanSkillsInDir(d, 'kitsune', seenNames, skills);
  }

  const userSkillDirs = [
    path.join(home, '.kitsune', 'skills'),
    path.join(home, '.jay', 'skills'),
    path.join(home, '.agents', 'skills'),
    path.join(home, '.claude', 'skills'),
    ...(opts.extraSkillDirs ?? []),
  ];
  for (const d of userSkillDirs) {
    scanSkillsInDir(d, 'user', seenNames, skills);
  }

  // 3. Built-in skills (always available, even on a fresh install with no other agents)
  for (const builtin of BUILTIN_SKILLS) {
    const key = builtin.name.toLowerCase();
    if (seenNames.has(key)) continue;
    seenNames.add(key);
    skills.push({ ...builtin });
  }

  return { instructions, skills };
}

/** Built-in concise, high-signal skills shipped inside the `kitsune` agent itself. */
export const BUILTIN_SKILLS: SkillEntry[] = [
  {
    name: 'kitsune-self',
    description:
      'Self-configuration, accurate chat vs TUI commands, permission matrix, context/effort troubleshooting, and skill/MCP discovery order for the built-in Kitsune agent.',
    filePath: '(builtin)/kitsune-self/SKILL.md',
    source: 'builtin',
    body: `# Kitsune Agent Reference & Troubleshooting

## Runtime & Model Config (no default model or key)
- Kitsune ships with **zero bundled model or API key**. If requests fail with missing config, tell the user where to set it:
  1. Kitsune UI: \`Settings -> Model Providers\` (or sync a local gateway), then select a model in the composer.
  2. TUI: \`/model <id> [base-url] [api-key] [openai|anthropic]\`.
  3. CLI / Env: \`KITSUNE_MODEL\`, \`KITSUNE_API_BASE_URL\` (or \`KITSUNE_BASE_URL\` / \`OPENAI_BASE_URL\` / \`ANTHROPIC_BASE_URL\`), \`KITSUNE_API_KEY\` (optional for loopback URLs), \`KITSUNE_API_PROTOCOL=openai|anthropic|auto\`.
- **Wire gotcha**: OpenAI-compatible gateways serving Claude model names stay on \`openai\` wire in \`auto\` mode; only set \`anthropic\` for real \`/v1/messages\` endpoints.

## Chat (ACP) vs TUI/CLI Commands
- **Chat composer**: only \`/compact [focus]\` is a slash command; model, effort, permission mode, and compaction threshold are controlled by the composer UI / Settings.
- **TUI/CLI**: \`/help\`, \`/status\`, \`/model\`, \`/effort\`, \`/perm plan|auto|acceptEdits|workspace|full\`, \`/tools\`, \`/mcp\`, \`/skills [show <name> [file] | reload]\`, \`/compact [focus]\`, \`/clear\`, \`/resume [id]\`, \`/exit\`.

## Permission Modes (safest -> highest privilege)
- **plan**: read-only (\`read\`/\`network\`/\`skill\` allowed; mutations and shell denied).
- **auto**: ask-before-acting (read/search/network/skill allowed; writes, shell, MCP, and GUI ask).
- **acceptEdits**: inside-workspace reads & file edits auto-approved; shell commands, outside paths, MCP, and GUI ask.
- **workspace** (default): inside-workspace reads/writes/safe shell auto-approved; outside-workspace paths, destructive shell, GUI (\`computer_use\`), and external MCP tools ask first.
- **full**: everything auto-approved (including outside-workspace edits, shell, and GUI).
- On denial, do **not** retry the same call in a loop — explain the blocked action and ask the user whether to approve or switch mode.

## Context, Effort & Compaction
- Context gauge reflects the **single-request** context tokens (not cumulative session spend).
- Default auto-compaction triggers at **85%** (configurable via \`KITSUNE_AUTO_COMPACT_PERCENT\` or Settings; \`0\`/\`off\` disables); overflow errors trigger one emergency compact + retry.
- Reasoning effort (\`off|minimal|low|medium|high|xhigh|max\`) automatically falls back (\`xhigh/max\` -> \`high\` -> omitted) if a proxy rejects it.

## Skill & MCP Discovery
- Skill precedence: **workspace** (\`.kitsune/skills\`, \`.agents/skills\`, \`.claude/skills\`, \`skills\`) > **kitsune** (\`KITSUNE_SKILLS_DIRS\`, \`KITSUNE_SKILLS_DIR\`, \`KITSUNE_DATA_DIR/skills\`, \`JAY_HOME/skills\`) > **user** (\`~/.kitsune/skills\`, \`~/.jay/skills\`, \`~/.agents/skills\`, \`~/.claude/skills\`) > **builtin**.
- Windows directory junctions and symlinks are followed safely (with cycle detection).
- Use \`load_skill\` with \`name\` for \`SKILL.md\`, and optional \`file\` (e.g. \`references/guide.md\`) to read companion files inside that skill folder without leaving the workspace boundary.
- If a newly added skill is missing in TUI, run \`/skills reload\`.
- Computer Use attaches via host \`jay\` MCP when present, or auto-attaches bundled \`vendor/gui\` + \`computer-use-uia-helper.exe\` in standalone mode (disable with \`--no-computer-use\` or \`KITSUNE_DISABLE_COMPUTER_USE=1\`).
`,
  },
  {
    name: 'computer-use',
    description:
      'Pitfall-first guide for operating browsers, desktop apps, and Electron apps via Computer Use MCP (`computer_repl` / `computer_repl_reset`). Load before GUI automation.',
    filePath: '(builtin)/computer-use/SKILL.md',
    source: 'builtin',
    body: `# Computer Use Pitfalls

Read the API reference returned by the first \`computer_repl\` call for exact verbs. This skill covers the mistakes agents actually make.

## 1. Choose the Right Browser Connection
- \`extension\`: user's own browser with their existing logins and open tabs. **Never silently fall back** to \`managed\` if \`extension\` is disconnected — tell the user instead, because \`managed\` has none of their logins.
- \`managed\`: isolated browser profile for testing your own pages, scraping public content, or tasks needing no user account.
- \`embedded\`: workbench side-panel page when the user wants to watch beside chat.

## 2. Tabs, Blocks & Pauses
- If a tab the user mentions is not in \`computer.surfaces()\`, do **not** guess IDs or reopen its URL in a new tab (loses state). Ask the user to share/grant that tab, then list surfaces again.
- **Paused / declined / blocked** means stop immediately. Never retry in a loop and never route around a blocked site using another URL or browser.

## 3. Desktop & Electron Apps
- Missing OS permission (macOS Accessibility / Screen Recording, Windows UIA helper unavailable) is **not** an empty app — stop and tell the user exactly what permission or helper is missing.
- Ask before bringing an app to the front or hijacking focus/clipboard if the user may be working.
- Electron CDP attaches only to an **already-running** app with \`--remote-debugging-port=<port>\`. Installed apps do not expose it; never relaunch the user's app or scan ports.

## 4. Coding Mistakes in \`computer_repl\`
- **Return values instead of throwing**: avoid \`if (total !== "$30") throw ...\` — throwing discards all observed values. Return the values and judge them in your next turn.
- **Never pre-arm \`dialog({ answer: "accept" })\`** before clicking — it blindly accepts a confirmation dialog you have not read.
- **New tabs**: links with \`target="_blank"\` or \`window.open\` spawn a new tab named in the action output; \`w\` stays on the old tab. Bind the returned tab ID explicitly.
- **Unexpected sign-in page**: stop and report it (a lost session may be the bug) instead of signing in from code. Never type passwords/2FA or bypass CAPTCHAs (load \`needs-user\`).

## 5. Cleanup & Stuck Runtime
- Leave tabs you opened open unless asked to close them. Never close sign-in/2FA pages or \`(user's)\` tabs without explicit confirmation.
- Call \`await w.release()\` when finished with a target. If another session holds it, wait or pick another target — do **not** reset to steal the lock.
- Use \`computer_repl_reset\` only when the **JS runtime** is corrupted/stuck or a reconnect left stale handles; then rebind via \`computer.surfaces()\`. Do not reset just to retry a click or reload a page.
`,
  },
  {
    name: 'code-review',
    description:
      'Perform a read-only, defect-first code review of uncommitted changes, a commit, or a base-branch diff and return severity-ranked actionable findings. Use only when reviewing code.',
    filePath: '(builtin)/code-review/SKILL.md',
    source: 'builtin',
    body: `# Code Review (Defect-First)

Stay **read-only**: do not edit files, commit, push, or fix code unless explicitly asked after review.

## 1. Determine Scope & Gather Diff
- Project rules: read applicable \`AGENTS.md\` / \`CLAUDE.md\` / \`KITSUNE.md\` first.
- Uncommitted changes: \`git status --short\` and \`git diff\` (check both unstaged and \`git diff --cached\`).
- Base-branch review: find merge base (\`git merge-base HEAD <base-ref>\`) and inspect \`git diff <merge-base>\` — not a raw tip-to-tip diff.
- Single commit: \`git show --stat <sha>\` then \`git show <sha>\`.
- Read enough surrounding code and callers (via \`read_file\` / \`search\`) to verify every suspected bug.

## 2. What Counts as a Finding
Report an issue **only** if all hold:
- Meaningful impact on correctness, security, data integrity, performance, or maintainability.
- Discrete, actionable, and introduced by the reviewed change.
- Concrete failing scenario or call path verified in code.

Skip speculative edge cases, pre-existing unrelated issues, and style nits that do not obscure intent.

## 3. Output Format
Present findings **first**, ordered by severity:
\`[P1] Imperative defect title — path/to/file.ts:line\`
Follow each with one short paragraph explaining the scenario and why it breaks. Keep line ranges tight.

Severities:
- \`P0\`: critical breakage, data loss, or severe security hole.
- \`P1\`: urgent bug likely to hit normal users.
- \`P2\`: real defect worth fixing in this change.
- \`P3\`: low-impact issue still worth fixing.

If nothing qualifies, write \`No findings.\` (do not invent issues). Finish with a brief overall verdict and note any material test gaps or unverified paths.
`,
  },
  {
    name: 'debug-and-verify',
    description:
      'Systematic root-cause debugging and verification workflow for bugs, failing tests, builds, and Windows/PowerShell issues. Use when diagnosing or fixing defects.',
    filePath: '(builtin)/debug-and-verify/SKILL.md',
    source: 'builtin',
    body: `# Debug & Verify

1. **Reproduce first**: run the narrowest failing command/test and read the full error, stack trace, and exit code before editing.
2. **Trace the real path**: locate the source with \`search\` / \`glob\` / \`read_file\`, check callers and config, and confirm which artifact actually runs (source vs built bundle vs installed portable copy).
3. **Fix the root cause**: make the smallest targeted \`edit_file\` change that fixes the cause. Do not mask errors with empty catches, skipped tests, weakened assertions, or speculative workarounds.
4. **Stop blind retries**: if the same fix/command fails twice, pause and re-check assumptions instead of looping.
5. **Verify proportionate to risk**: re-run the failing test/repro, then relevant typecheck/build/smoke checks. Report exact commands and pass/fail outcomes — never claim unrun checks passed.

## Windows / PowerShell Gotchas
- Windows PowerShell 5.1 does not support \`&&\` or \`||\` — chain with \`;\` and check \`$LASTEXITCODE\`.
- Avoid POSIX flags (\`head -n\`, \`tail -n\`, \`rm -rf\`, \`grep\`); use built-in tools or PowerShell cmdlets.
- Watch for \`ELECTRON_RUN_AS_NODE=1\` leaking into Electron launches (unset before starting GUI apps).
- Directory junctions report \`isDirectory() === false, isSymbolicLink() === true\` in Node \`Dirent\` — verify with \`statSync\` when traversing.
- Check line endings (CRLF vs LF) before trusting giant diffs; use \`edit_file\` cleanly.
`,
  },
  {
    name: 'git-workflow',
    description:
      'Safe Git inspection, staging, commit, and branching workflow (including Windows CRLF checks and avoiding destructive ops). Use before committing or managing branches.',
    filePath: '(builtin)/git-workflow/SKILL.md',
    source: 'builtin',
    body: `# Git Workflow

1. **Inspect before mutating**: run \`git status --short\`, \`git diff --stat\`, and \`git log -n 5 --oneline\` to match repo style and catch unrelated user edits.
2. **Filter fake CRLF noise on Windows**: if a whole file shows modified with zero semantic changes, verify with \`git diff --ignore-cr-at-eol\`.
3. **Stage explicit paths only**: prefer \`git add <file1> <file2>\` over blind \`git add -A\` so \`.env\`, secrets, logs, build trash, or unrelated edits never slip in.
4. **Keep commits clean and scoped**: review \`git diff --cached\` before committing; write a short imperative subject matching repo history.
5. **Respect safety gates**: never run \`reset --hard\`, \`clean -f\`, \`branch -D\`, force-push, rebase, or \`--amend\` on shared commits without explicit user approval. Never bypass hooks with \`--no-verify\` — fix the failure instead.
6. **Report accurately**: summarize branch, commit hash (if created), changed files, and any uncommitted files intentionally left untouched.
`,
  },
  {
    name: 'skill-creator',
    description:
      'Create or update concise, high-signal SKILL.md skills for Kitsune with progressive disclosure and optional references/scripts. Use when authoring or refactoring skills.',
    filePath: '(builtin)/skill-creator/SKILL.md',
    source: 'builtin',
    body: `# Skill Creator (Kitsune)

Assume the model is already capable. Include **only** non-obvious guidance, invariants, failure modes, and workflow steps that actually change decisions. Cut generic advice and filler.

## Structure
\`\`\`text
<skill-name>/
|-- SKILL.md          # Required: YAML frontmatter (name, description) + short body
|-- references/       # Optional: deep docs loaded on demand via load_skill(name, file)
|-- scripts/          # Optional: repeatable deterministic helpers
\`-- assets/           # Optional: templates or output files
\`\`\`

## Where to Save for Kitsune Discovery
- Repo-specific (shared with team): \`<workspace>/.kitsune/skills/<skill-name>/SKILL.md\` (also recognizes \`.agents/skills\`, \`.claude/skills\`, \`skills\`).
- Personal global: \`~/.kitsune/skills/<skill-name>/SKILL.md\` (also scans \`~/.jay/skills\`, \`~/.agents/skills\`, \`~/.claude/skills\`).

## Progressive Disclosure Rules
1. **Frontmatter (\`name\`, \`description\`)** is always in the system prompt — keep it short, concrete, and discriminating (state what it does, when to use it, and when *not* to).
2. **\`SKILL.md\` body** stays tight and actionable (prefer < ~100 lines); push large schemas, examples, or edge-case playbooks into \`references/*.md\`.
3. **Scripts** hold fragile or repeated commands — run them to verify behavior.
4. Do not duplicate tool docs, READMEs, or policies already enforced elsewhere.

## Checklist
- Lowercase kebab-case \`name\` matching the folder name.
- Valid \`---\` YAML frontmatter with \`name\` and \`description\`.
- No broken links or unverified scripts.
- After saving, run \`/skills reload\` in TUI (or start a new chat session) and verify \`load_skill\` loads it cleanly.
`,
  },
  {
    name: 'needs-user',
    description:
      'Safe handoff protocol when a task requires human action: OS permissions, admin passwords, logins, 2FA/hardware keys, CAPTCHAs, or OAuth/device-code links.',
    filePath: '(builtin)/needs-user/SKILL.md',
    source: 'builtin',
    body: `# Handing Off Human-Only Steps

First classify the blocker:

1. **On-screen step (only the user can do it here)**: OS permission dialog, admin/UAC prompt, keyring unlock, website/app sign-in, 2FA/passkey, or CAPTCHA / anti-bot check.
   - Surface the relevant window or page first when safe so the user sees where to act.
   - Tell the user **exactly** which app/window/tab, what action to take, why it is needed, and what you will do next once finished.
   - Stop and wait for the user to confirm.
2. **Link or device-code step (user can open on any device)**: OAuth URL, device code, SSO/approval link.
   - Put the complete URL (and code, if any) clearly at the top of your reply, keep any waiting command clean or clearly labeled, and stop the turn.

## Hard Safety Rules
- **Never ask for or accept passwords, OTP codes, or secrets in chat**, and never type them on the user's behalf into unknown prompts.
- **Never solve, click through, wait out, script around, or bypass any CAPTCHA, "verify you are human", or anti-bot gate.** Stop and let the user complete it directly.
- **Verify after handoff**: when the user says done, confirm the blocker is actually cleared (dialog gone, session logged in, command advanced) before continuing. If it is still blocked, report what you observe instead of retrying blindly.
`,
  },
  {
    name: 'stop-redundant-reverification',
    description:
      'Anti-overthinking & single-pass execution discipline: act immediately once confirmed, batch calls, run standard checks once, and ask directly on ambiguity.',
    filePath: '(builtin)/stop-redundant-reverification/SKILL.md',
    source: 'builtin',
    body: `# 禁止过度思考与反复验证（高效单遍执行规范）

无论排查 Bug 还是做小功能改动（改样式/CSS、加交互、改文案、小修小补），一旦定位到目标节点或根因，**立刻动手修改并交付**，严禁为了“更保险”而反复考古、反复验证或长篇推演。

## 核心规则
1. **按任务大小匹配思考量**：小改动每轮只用 3–5 句简短想清楚就动手，严禁单轮长篇反复推演。
2. **最小必要读取（不考古）**：
   - 常规语言/框架/CSS/SQL 写法直接按常识写，**禁止为了确认常规语法或找先例去全库 grep、翻编译产物（bundle/chunk）或翻无关历史文档**。
   - 现有脚本/工具先看 \`--help\` 或手册直接用，**禁止分多次通读几百行工具源码**。
   - 找不到的文档或文件最多搜 1 次即止，禁止换着目录反复找。
3. **合并命令/脚本，拒绝碎片化**：能用 1 轮并行工具调用（同时 \`read_file\` / \`search\` / \`glob\`）或 1 条合并命令/脚本完成的查询与修改，合并着做；拒绝把一次查询或修改拆成十几个一次性临时碎片脚本反复来回调用。
4. **定位即动手，验证严格只走一遍**：
   - 定位到修改点或根因后立刻改；
   - 常规交付流程（修改 → 构建/类型检查/测试或回读校验）**严格只走 1 遍**，无异常直接交付；
   - **禁止**换角度反复验证同一结论、反复 \`git diff\` 或重复回读未改动的文件；只有证据冲突或首次校验失败时才重新排查。
5. **遇权限/环境/方案边界模糊直接问**：不确定是否允许改生产环境或不确定两个方案选哪个时，不要翻历史记录自己猜——用 1–2 句直白的话直接请用户确认（或先完成安全部分后请用户拍板）。
6. **优先遵守用户个人规则**：若用户规则文件（如 \`~/.claude/CLAUDE.md\`）规定了回复语言或表达风格（例如简体中文、大白话），优先遵守。
`,
  },
  {
    name: 'deepseek-1214-optimization',
    description:
      'Best-practice execution and prompt tuning for DeepSeek-V4.1-Flash-1214 (DS1214 / deepseek-flash): parallel tool calling, proportional thinking, 1M context-rot control, prefix caching, and long-horizon coding/GUI workflows.',
    filePath: '(builtin)/deepseek-1214-optimization/SKILL.md',
    source: 'builtin',
    body: `# DeepSeek-V4.1-Flash-1214 (DS1214) Agent 优化指南

针对 **DeepSeek-V4.1-Flash-1214**（\`deepseek-flash\` / \`DS1214\`）的架构特点（原生并行工具调用、1M 上下文、思考模式 \`reasoning_content\`、高性价比 KV 前缀缓存与 Computer Use 长程执行）制定的高效执行规范：

## 1. 压榨原生并行工具调用（Parallel Tool Calling）
- **核心收益**：DS1214 原生强化了单轮并行工具调用，能将多文件探索耗时压缩近一半。
- **执行要求**：需要读多个文件、搜多个符号或查多个目录时，**在同一轮一次性并行发起**所有互不依赖的 \`read_file\` / \`search\` / \`glob\` / \`list_dir\`，禁止“读一个等一轮再读下一个”的串行拖延。
- 优先使用内置 \`read_file\`（单次最多 800 行）、\`search\`（ripgrep）、\`glob\`、\`list_dir\`，减少不必要的 \`shell\` 包装调用。

## 2. 思考深度按需匹配（Proportional Thinking）
- 简单改样式、改文案、明确单点修复：保持简短思考（配合 \`effort=low/medium\`），快速收敛直接动手。
- 复杂架构重构、并发/边界 Bug、跨模块排查：配合 \`effort=high/xhigh/max\` 在思考中一次推演边界条件后直接给出干净补丁。
- 禁止无意义循环自证：遵循单遍验证原则，构建/单测通过即收尾交付。

## 3. 1M 上下文防退化与 KV 前缀缓存保护
- **警惕 Context Rot**：尽管 DS1214 支持 1M 上下文，真实编码任务超过 ~400k–780k tokens 时注意力仍会下降（官方 Claude Code 推荐自动压缩窗口约 \`786432\`）。读取大文件优先用 \`search\` 定位行号再按区间 \`read_file\`，避免把无关大输出塞进历史。
- **阶段性压缩**：长程任务在完成一个完整子阶段后，如上下文已偏大可主动 \`/compact\` 或依赖 85% 自动压缩，并在压缩摘要中保留关键文件路径、已改内容和未完成项。
- **前缀缓存命中率（>90%）**：不要在会话中途频繁修改静态规则文件（\`AGENTS.md\` / \`CLAUDE.md\`）；Kitsune 已保持静态 System Prompt 前缀并自动在当前工具调用轮内回传 \`reasoning_content\`（跨旧用户轮次自动省略以省 token）。

## 4. 采样与工具闭环规范
- 思考模式下保持默认采样（不强行覆盖低 temperature），避免打断推理多样性。
- 编码闭环：**并行摸底 → 精准 \`edit_file\` → 单遍运行构建/测试验证 → 简洁汇报结果与文件路径**。
- Computer Use / 桌面自动化闭环：先截屏/快照确认状态 → 精准操作 → 复核界面变化，遇登录/2FA/验证码立即交由用户处理。
`,
  },
];

export function formatInstructionsAndSkillsPrompt(ctx: DiscoveredContext): string {
  const sections: string[] = [];

  const projectInstructions = ctx.instructions.filter((inst) => !isUserInstructionLabel(inst.label));
  const userInstructions = ctx.instructions.filter((inst) => isUserInstructionLabel(inst.label));

  if (projectInstructions.length > 0) {
    const parts = projectInstructions.map(
      (inst) => `### Project Instructions (${inst.label})\n${inst.content}`,
    );
    sections.push(parts.join('\n\n'));
  }

  if (userInstructions.length > 0) {
    const parts = userInstructions.map(
      (inst) => `### User Instructions (${inst.label})\n${inst.content}`,
    );
    sections.push(parts.join('\n\n'));
  }

  if (ctx.skills.length > 0) {
    const catalog = ctx.skills
      .map((s) => `- **${s.name}** (${s.source}): ${s.description}`)
      .join('\n');
    sections.push(
      [
        '### Available Skills',
        'Call `load_skill` with `name` (and optional `file` for bundled `references/` or `scripts/`) only when a skill applies:',
        catalog,
      ].join('\n'),
    );
  }

  return sections.join('\n\n');
}

export const LOAD_SKILL_TOOL_DEFINITION: ToolDefinition = {
  name: 'load_skill',
  description:
    'Load a skill SKILL.md by name, or read a companion file (e.g. "references/api.md") inside that skill directory.',
  category: 'skill',
  source: 'skill',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'The skill name from the available skills catalog.' },
      file: {
        type: 'string',
        description: 'Optional relative path inside the skill directory (e.g. "references/guide.md").',
      },
    },
    required: ['name'],
  },
};

const MAX_LISTED_SKILL_FILES = 30;
const SKIP_SKILL_SUBDIRS = new Set(['.git', 'node_modules', '__pycache__']);

function listCompanionSkillFiles(skillDir: string, skillMdPath: string): string[] {
  const out: string[] = [];
  const mainKey =
    process.platform === 'win32'
      ? path.resolve(skillMdPath).toLowerCase()
      : path.resolve(skillMdPath);
  const visitedRealDirs = new Set<string>();

  const walk = (curr: string, relBase: string, depth: number) => {
    if (depth > 3 || out.length >= MAX_LISTED_SKILL_FILES) return;
    const realKey = safeRealpath(curr);
    if (!realKey || visitedRealDirs.has(realKey)) return;
    visitedRealDirs.add(realKey);

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(curr, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (out.length >= MAX_LISTED_SKILL_FILES) break;
      if (SKIP_SKILL_SUBDIRS.has(entry.name)) continue;
      const full = path.join(curr, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      const kind = resolveDirentKind(curr, entry);
      if (kind === 'dir') {
        walk(full, rel, depth + 1);
      } else if (kind === 'file') {
        const key = process.platform === 'win32' ? path.resolve(full).toLowerCase() : path.resolve(full);
        if (key === mainKey) continue;
        out.push(rel);
      }
    }
  };

  walk(skillDir, '', 0);
  return out;
}

function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const rootReal = safeRealpath(rootDir);
  const targetReal = safeRealpath(targetPath);
  if (!rootReal || !targetReal) return false;
  if (targetReal === rootReal) return true;
  const sep = process.platform === 'win32' ? '\\' : '/';
  const prefix = rootReal.endsWith(sep) ? rootReal : rootReal + sep;
  return targetReal.startsWith(prefix);
}

export function executeLoadSkill(
  name: string,
  skills: SkillEntry[],
  file?: string,
): ToolResult {
  const target = name.trim().toLowerCase();
  if (!target) {
    return { content: [{ type: 'text', text: 'Missing required argument: name' }], isError: true };
  }
  const found = skills.find((s) => s.name.toLowerCase() === target);
  if (!found) {
    const available = skills.map((s) => s.name).join(', ') || '(none)';
    return {
      content: [{ type: 'text', text: `Skill "${name}" not found. Available skills: ${available}` }],
      isError: true,
    };
  }

  const reqFile = typeof file === 'string' ? file.trim() : '';
  if (reqFile) {
    if (typeof found.body === 'string') {
      return {
        content: [
          {
            type: 'text',
            text: `Built-in skill "${found.name}" has no companion file "${reqFile}".`,
          },
        ],
        isError: true,
      };
    }
    if (path.isAbsolute(reqFile) || reqFile.includes('\0')) {
      return {
        content: [{ type: 'text', text: `Invalid companion file path: "${reqFile}" (must be relative to skill directory).` }],
        isError: true,
      };
    }
    const skillDir = path.dirname(found.filePath);
    const resolvedFile = path.resolve(skillDir, reqFile);
    if (!isExistingFile(resolvedFile) || !isPathInsideDir(resolvedFile, skillDir)) {
      const companions = listCompanionSkillFiles(skillDir, found.filePath);
      const hint = companions.length > 0 ? ` Available files: ${companions.join(', ')}` : ' No companion files found.';
      return {
        content: [
          {
            type: 'text',
            text: `Companion file "${reqFile}" not found (or outside skill directory) in "${found.name}".${hint}`,
          },
        ],
        isError: true,
      };
    }
    try {
      const raw = fs.readFileSync(resolvedFile, 'utf8');
      const body =
        raw.length > MAX_SKILL_BODY_BYTES
          ? `${raw.slice(0, MAX_SKILL_BODY_BYTES)}\n...[truncated]`
          : raw;
      return {
        content: [
          {
            type: 'text',
            text: `# Skill: ${found.name} — ${reqFile.replace(/\\/g, '/')}\nPath: ${resolvedFile}\n\n${body}`,
          },
        ],
        isError: false,
      };
    } catch (err) {
      return {
        content: [
          {
            type: 'text',
            text: `Failed to read "${reqFile}" in skill "${found.name}": ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      };
    }
  }

  try {
    const raw =
      typeof found.body === 'string'
        ? found.body
        : fs.readFileSync(found.filePath, 'utf8');
    const parsed = typeof found.body === 'string' ? { body: raw } : parseSkillFrontmatter(raw);
    const cleanBody = parsed.body.trim();
    const body =
      cleanBody.length > MAX_SKILL_BODY_BYTES
        ? `${cleanBody.slice(0, MAX_SKILL_BODY_BYTES)}\n...[truncated]`
        : cleanBody;

    const metaLines = [`# Skill: ${found.name}`, `Source: ${found.source}`, `Path: ${found.filePath}`];
    if (typeof found.body !== 'string') {
      const skillDir = path.dirname(found.filePath);
      const companions = listCompanionSkillFiles(skillDir, found.filePath);
      if (companions.length > 0) {
        metaLines.push(`Directory: ${skillDir}`);
        metaLines.push(
          `Bundled files (${companions.length}${companions.length >= MAX_LISTED_SKILL_FILES ? '+' : ''}): ${companions.join(', ')}`,
        );
        metaLines.push('Tip: call `load_skill` with `name` and `file` to read any bundled file.');
      }
    }

    return {
      content: [
        {
          type: 'text',
          text: `${metaLines.join('\n')}\n\n${body}`,
        },
      ],
      isError: false,
    };
  } catch (err) {
    return {
      content: [
        {
          type: 'text',
          text: `Failed to read skill "${found.name}": ${err instanceof Error ? err.message : String(err)}`,
        },
      ],
      isError: true,
    };
  }
}
