import fs from 'node:fs';
import path from 'node:path';
import type {
  PermissionDecision,
  PermissionMode,
  PermissionPromptHandler,
  PermissionRequest,
  ToolCategory,
} from './types';

export interface PermissionEvaluation {
  action: 'allow' | 'ask' | 'deny';
  reason?: string;
  request?: PermissionRequest;
}

/**
 * Normalizes permission mode strings across Kitsune UI, ACP, CLI flags, and aliases
 * into the canonical 5-tier modes: `plan` | `auto` | `acceptEdits` | `workspace` | `full`.
 */
export function normalizePermissionMode(
  raw: string | undefined | null,
  fallback: PermissionMode = 'workspace',
): PermissionMode {
  const val = String(raw ?? '').trim().toLowerCase();
  if (!val) return fallback;
  if (
    val === 'plan' ||
    val === 'read-only' ||
    val === 'readonly' ||
    val === '只读' ||
    val === '只读规划'
  ) {
    return 'plan';
  }
  if (
    val === 'auto' ||
    val === 'ask' ||
    val === 'default' ||
    val === 'suggest' ||
    val === 'standard' ||
    val === '询问' ||
    val === '询问确认' ||
    val === '自动'
  ) {
    return 'auto';
  }
  if (
    val === 'acceptedits' ||
    val === 'accept-edits' ||
    val === 'accept_edits' ||
    val === 'auto-edit' ||
    val === 'autoedit' ||
    val === 'auto_edit' ||
    val === 'edit' ||
    val === '自动编辑'
  ) {
    return 'acceptEdits';
  }
  if (
    val === 'workspace' ||
    val === 'workspace-write' ||
    val === 'workspace_write' ||
    val === 'workspace-edit' ||
    val === 'work' ||
    val === '工作区'
  ) {
    return 'workspace';
  }
  if (
    val === 'full' ||
    val === 'full-access' ||
    val === 'full_access' ||
    val === 'full-auto' ||
    val === 'auto-approve' ||
    val === 'bypass' ||
    val === 'bypasspermissions' ||
    val === 'bypass-permissions' ||
    val === 'yolo' ||
    val === 'danger-full-access' ||
    val === 'all' ||
    val === '全权限'
  ) {
    return 'full';
  }
  return fallback;
}

const DESTRUCTIVE_SHELL_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern:
      /\brm\b(?=[^\n;|&]*\s(?:-[a-z]*r|--recursive\b))(?=[^\n;|&]*\s(?:-[a-z]*f|--force\b))/i,
    reason: 'Recursive forced deletion (rm -rf)',
  },
  {
    pattern: /\b(remove-item|ri|del|erase|rd|rmdir)\b[^\n]*(-recurse|-force|\/s\b|\/q\b)/i,
    reason: 'Recursive or forced file deletion',
  },
  {
    pattern:
      /\bformat(?:\.com)?\s+[a-z]:|\bdd\s+if=|\b(?:format-volume|clear-disk|mkfs(?:\.[a-z0-9]+)?|diskpart|fdisk|wipefs)\b/i,
    reason: 'Disk or filesystem formatting command',
  },
  {
    pattern: /\b(shutdown|reboot|halt|poweroff|stop-computer|restart-computer)\b/i,
    reason: 'System shutdown/reboot command',
  },
  {
    pattern: /\bgit\s+(?:reset\s+--hard|clean\s+-[a-z]*f|push\s+.*(?:--force|-f\b))/i,
    reason: 'Destructive git operation',
  },
  {
    // Case-sensitive: `-d` only deletes merged branches
    pattern: /\bgit\s+branch\s+-D\b/,
    reason: 'Destructive git operation',
  },
  {
    pattern: /\b(reg\s+delete|bcdedit|net\s+user|icacls\s+.*\/grant|takeown|chmod\s+-R\s+777)\b/i,
    reason: 'System privilege or registry modification',
  },
  {
    pattern: /\b(curl|wget|iwr|invoke-webrequest|invoke-restmethod)\b[^\n]*\|\s*(sh|bash|zsh|pwsh|powershell|iex|invoke-expression)\b/i,
    reason: 'Piping remote download directly into a shell',
  },
];

export function detectDestructiveShellCommand(command: string): string | null {
  for (const item of DESTRUCTIVE_SHELL_PATTERNS) {
    if (item.pattern.test(command)) return item.reason;
  }
  return null;
}

function normalizeForComparison(p: string, platform: NodeJS.Platform = process.platform): string {
  const resolved = path.resolve(p);
  let curr = resolved;
  const tail: string[] = [];
  try {
    while (true) {
      if (fs.existsSync(curr)) {
        const realBase = fs.realpathSync(curr);
        const rebuilt = tail.length > 0 ? path.join(realBase, ...tail.reverse()) : realBase;
        return platform === 'win32' ? rebuilt.toLowerCase() : rebuilt;
      }
      const parent = path.dirname(curr);
      if (parent === curr) break;
      tail.push(path.basename(curr));
      curr = parent;
    }
  } catch {
    // Keep lexical path.resolve fallback
  }
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function isPathInsideWorkspace(
  targetPath: string,
  workspaceRoot: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const rootNorm = normalizeForComparison(workspaceRoot, platform);
  const absTarget = path.isAbsolute(targetPath)
    ? targetPath
    : path.resolve(workspaceRoot, targetPath);
  const targetNorm = normalizeForComparison(absTarget, platform);
  if (targetNorm === rootNorm) return true;
  const sep = platform === 'win32' ? '\\' : '/';
  const rootPrefix = rootNorm.endsWith(sep) ? rootNorm : rootNorm + sep;
  return targetNorm.startsWith(rootPrefix);
}

const OUTSIDE_ENV_NAMES =
  '(?:HOME|HOMEPATH|HOMEDRIVE|USERPROFILE|TEMP|TMP|TMPDIR|(?:LOCAL)?APPDATA|PROGRAMDATA|ALLUSERSPROFILE|' +
  'PROGRAMFILES(?:\\(X86\\))?|PROGRAMW6432|PUBLIC|SYSTEMROOT|SYSTEMDRIVE|WINDIR|ONEDRIVE|XDG_[A-Z_]+)';

/**
 * Locations outside the workspace that a command names without spelling out a path. This is a
 * prompt trigger, not a sandbox: a script can still build any path at run time.
 */
const OUTSIDE_LOCATION_RE = new RegExp(
  [
    `[%!]${OUTSIDE_ENV_NAMES}(?::[^%!]*)?[%!]`,
    `\\$(?:env:)?${OUTSIDE_ENV_NAMES}\\b`,
    `\\$\\{(?:env:)?${OUTSIDE_ENV_NAMES}\\b`,
    `\\benv:\\\\?${OUTSIDE_ENV_NAMES}\\b`,
    `\\bprocess\\.env(?:\\.|\\[\\s*["'\`])${OUTSIDE_ENV_NAMES}\\b`,
    `\\b(?:environ|getenv|GetEnvironmentVariable)\\b[^\\w\\n]{0,4}(?:get\\W{1,3})?${OUTSIDE_ENV_NAMES}\\b`,
    '\\b(?:homedir|tmpdir|expanduser|gettempdir|GetFolderPath|GetTempPath)\\s*\\(',
    '\\bPath\\.home\\s*\\(',
    '\\b(?:powershell|pwsh)(?:\\.exe)?\\b[^\\n;|&]*\\s-e(?:c|nc|ncodedcommand)?\\s',
  ].join('|'),
  'i',
);

/**
 * Conservative heuristic to detect whether a shell command references paths outside the workspace.
 */
export function shellCommandEscapesWorkspace(
  command: string,
  cwd: string,
  workspaceRoot: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!isPathInsideWorkspace(cwd, workspaceRoot, platform)) {
    return true;
  }
  // Follow `cd` through the command and resolve every token containing a `..` segment. Tokens are
  // also checked against the starting cwd because a `cd` may be scoped to a subshell.
  let virtualCwd = cwd;
  let prevToken = '';
  for (const rawToken of command.split(/[\s"'`;&|()<>=]+/)) {
    const token = rawToken.replace(/\\/g, '/');
    const isCdTarget = /^(?:cd|chdir|pushd|set-location|sl)$/i.test(prevToken);
    prevToken = token;
    if (!token || (!isCdTarget && !token.split('/').includes('..'))) continue;
    const fromVirtual = path.resolve(virtualCwd, token);
    if (!isPathInsideWorkspace(fromVirtual, workspaceRoot, platform)) return true;
    if (isCdTarget) {
      virtualCwd = fromVirtual;
    } else if (!isPathInsideWorkspace(path.resolve(cwd, token), workspaceRoot, platform)) {
      return true;
    }
  }
  // Windows absolute paths (e.g. C:\foo, D:/bar) or UNC paths (\\server\share)
  const winPaths = command.match(/(?:[a-zA-Z]:[\\/][^\s"'`;&|<>]+|\\\\[^\s"'`;&|<>]+)/g) ?? [];
  for (const rawPath of winPaths) {
    if (!isPathInsideWorkspace(rawPath, workspaceRoot, platform)) {
      return true;
    }
  }
  // POSIX absolute paths (ignore flags/URLs like http:// and /dev/null)
  if (platform !== 'win32') {
    const posixPaths = command.match(/(?:^|[\s"'`=])(\/[a-zA-Z0-9._-]+(?:\/[^\s"'`;&|<>]*)?)/g) ?? [];
    for (const token of posixPaths) {
      const cleaned = token.trim().replace(/^["'`=]/, '');
      if (cleaned === '/dev/null') continue;
      if (!isPathInsideWorkspace(cleaned, workspaceRoot, platform)) {
        return true;
      }
    }
  }
  if (/(^|[\s"'`=])~(?:[\\/]|(?=\s|$))/.test(command)) {
    return true;
  }
  return OUTSIDE_LOCATION_RE.test(command);
}

export class PermissionManager {
  private mode: PermissionMode;
  private workspaceRoot: string;
  private readonly sessionAlwaysAllow = new Set<string>();
  private readonly platform: NodeJS.Platform;

  constructor(opts: {
    mode?: PermissionMode;
    workspaceRoot: string;
    platform?: NodeJS.Platform;
  }) {
    this.mode = opts.mode ?? 'workspace';
    this.workspaceRoot = path.resolve(opts.workspaceRoot);
    this.platform = opts.platform ?? process.platform;
  }

  getMode(): PermissionMode {
    return this.mode;
  }

  setMode(mode: PermissionMode): void {
    this.mode = mode;
  }

  getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  setWorkspaceRoot(root: string): void {
    this.workspaceRoot = path.resolve(root);
  }

  rememberAlwaysAllow(ruleKey: string): void {
    if (ruleKey) this.sessionAlwaysAllow.add(ruleKey);
  }

  clearSessionApprovals(): void {
    this.sessionAlwaysAllow.clear();
  }

  hasSessionApproval(ruleKey: string): boolean {
    return this.sessionAlwaysAllow.has(ruleKey);
  }

  evaluate(params: {
    toolName: string;
    category: ToolCategory;
    args: Record<string, unknown>;
    cwd?: string;
    paths?: string[];
    serverName?: string;
  }): PermissionEvaluation {
    const { toolName, category, args, serverName } = params;
    const effectiveCwd = params.cwd ? path.resolve(params.cwd) : this.workspaceRoot;
    const paths = (params.paths ?? []).filter((p) => typeof p === 'string' && p.trim().length > 0);

    // `full` mode auto-approves everything.
    if (this.mode === 'full') {
      return { action: 'allow' };
    }

    // Skill metadata/body loading is always read-only and safe.
    if (category === 'skill') {
      return { action: 'allow' };
    }

    // `plan` (read-only) mode allows read/search/network/skill and blocks mutating operations.
    if (this.mode === 'plan') {
      if (category === 'read' || category === 'network') {
        return { action: 'allow' };
      }
      return {
        action: 'deny',
        reason: `Tool "${toolName}" is blocked in read-only "plan" mode.`,
      };
    }

    // Read-only web_fetch is allowed in workspace and auto modes.
    if (category === 'network') {
      return { action: 'allow' };
    }

    const outsidePaths = paths.filter(
      (p) => !isPathInsideWorkspace(p, this.workspaceRoot, this.platform),
    );
    const outsideWorkspace = outsidePaths.length > 0;

    if (category === 'read') {
      // `auto`, `acceptEdits`, and `workspace` modes: reads inside workspace auto; outside workspace asks.
      if (!outsideWorkspace) {
        return { action: 'allow' };
      }
      const ruleKey = `read:outside`;
      if (this.sessionAlwaysAllow.has(ruleKey)) return { action: 'allow' };
      return {
        action: 'ask',
        request: {
          toolName,
          category,
          args,
          reason: `Read path is outside workspace (${outsidePaths[0]})`,
          summary: `${toolName}: ${outsidePaths[0]}`,
          ruleKey,
          paths: outsidePaths,
          outsideWorkspace: true,
        },
      };
    }

    if (category === 'write') {
      if ((this.mode === 'workspace' || this.mode === 'acceptEdits') && !outsideWorkspace) {
        return { action: 'allow' };
      }
      const ruleKey = outsideWorkspace ? 'write:outside' : `write:${toolName}`;
      if (this.sessionAlwaysAllow.has(ruleKey) || this.sessionAlwaysAllow.has('write:*')) {
        return { action: 'allow' };
      }
      const targetDesc = paths[0] ?? '(unknown path)';
      const reason = outsideWorkspace
        ? `Write target is outside workspace (${targetDesc})`
        : `Write operation requires approval in "${this.mode}" mode`;
      return {
        action: 'ask',
        request: {
          toolName,
          category,
          args,
          reason,
          summary: `${toolName}: ${targetDesc}`,
          ruleKey,
          paths,
          outsideWorkspace,
        },
      };
    }

    if (category === 'shell') {
      const command = String(args.command ?? '').trim();
      const destructiveReason = detectDestructiveShellCommand(command);
      const escapes = shellCommandEscapesWorkspace(
        command,
        effectiveCwd,
        this.workspaceRoot,
        this.platform,
      );

      if (this.mode === 'workspace' && !destructiveReason && !escapes) {
        return { action: 'allow' };
      }

      const ruleKey = destructiveReason
        ? 'shell:destructive'
        : escapes
          ? 'shell:outside'
          : 'shell:workspace';
      // Never auto-remember destructive shell commands via broad rules unless explicitly approved for that key
      if (!destructiveReason && this.sessionAlwaysAllow.has(ruleKey)) {
        return { action: 'allow' };
      }

      const reason = destructiveReason
        ? `Potentially destructive shell command: ${destructiveReason}`
        : escapes
          ? 'Shell command accesses paths outside the workspace'
          : `Shell execution requires approval in "${this.mode}" mode`;

      return {
        action: 'ask',
        request: {
          toolName,
          category,
          args,
          reason,
          summary: `shell: ${command.slice(0, 140)}`,
          ruleKey,
          outsideWorkspace: escapes,
          destructive: Boolean(destructiveReason),
        },
      };
    }

    if (category === 'computer_use') {
      const ruleKey = `computer_use:${serverName ?? 'gui'}`;
      if (this.sessionAlwaysAllow.has(ruleKey)) return { action: 'allow' };
      return {
        action: 'ask',
        request: {
          toolName,
          category,
          args,
          reason: `Computer Use / GUI automation requires approval in "${this.mode}" mode`,
          summary: `${toolName} (${serverName ?? 'computer-use'})`,
          ruleKey,
          serverName,
        },
      };
    }

    // External MCP tools
    const ruleKey = `mcp:${serverName ?? toolName}`;
    if (this.sessionAlwaysAllow.has(ruleKey)) return { action: 'allow' };
    return {
      action: 'ask',
      request: {
        toolName,
        category,
        args,
        reason: `MCP tool "${toolName}" requires approval in "${this.mode}" mode`,
        summary: `${toolName}${serverName ? ` (${serverName})` : ''}`,
        ruleKey,
        serverName,
      },
    };
  }

  async checkOrPrompt(
    params: {
      toolName: string;
      category: ToolCategory;
      args: Record<string, unknown>;
      cwd?: string;
      paths?: string[];
      serverName?: string;
    },
    promptHandler?: PermissionPromptHandler,
    signal?: AbortSignal,
  ): Promise<{ allowed: boolean; request?: PermissionRequest; decision?: PermissionDecision }> {
    const evaluation = this.evaluate(params);
    if (evaluation.action === 'allow') {
      return { allowed: true, decision: 'allow' };
    }
    if (evaluation.action === 'deny') {
      return {
        allowed: false,
        decision: 'deny',
        request: {
          toolName: params.toolName,
          category: params.category,
          args: params.args,
          reason: evaluation.reason ?? `Denied by "${this.mode}" mode`,
          summary: `${params.toolName}`,
          ruleKey: `${params.category}:${params.toolName}`,
        },
      };
    }
    const request = evaluation.request!;
    if (!promptHandler) {
      return { allowed: false, request, decision: 'deny' };
    }
    const decision = await promptHandler(request, signal);
    if (decision === 'allow_always') {
      if (!request.destructive) {
        this.rememberAlwaysAllow(request.ruleKey);
      }
      return { allowed: true, request, decision };
    }
    if (decision === 'allow') {
      return { allowed: true, request, decision };
    }
    return { allowed: false, request, decision: 'deny' };
  }
}
