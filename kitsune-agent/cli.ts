import path from 'node:path';
import { AcpServer } from './acp';
import {
  KITSUNE_AGENT_NAME,
  KITSUNE_AGENT_VERSION,
  normalizeAutoCompactPercent,
  normalizeMaxSteps,
  normalizeReasoningEffort,
  normalizeWireProtocol,
  resolveModelConfig,
  validateModelConfig,
} from './config';
import { KitsuneAgent } from './loop';
import { loadMcpConfigFile } from './mcp';
import { normalizePermissionMode } from './permissions';
import { resolveSessionsDir, SessionStore } from './session';
import { runTui } from './tui';
import type { McpServerConfig, PermissionMode, ReasoningEffort, WireProtocol } from './types';

export interface ParsedCliArgs {
  acp: boolean;
  version: boolean;
  help: boolean;
  cwd: string;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  wire?: WireProtocol;
  effort?: ReasoningEffort;
  autoCompactPercent?: number;
  maxSteps?: number;
  perm?: PermissionMode;
  resume?: string;
  continueLatest: boolean;
  sessionId?: string;
  mcpConfigPath?: string;
  noComputerUse: boolean;
  printPrompt?: string;
  positional: string[];
}

export function parseCliArgs(argv: string[], cwd: string = process.cwd()): ParsedCliArgs {
  const res: ParsedCliArgs = {
    acp: false,
    version: false,
    help: false,
    cwd: path.resolve(cwd),
    continueLatest: false,
    noComputerUse: false,
    positional: [],
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];

    if (arg === 'acp' && i === 0) {
      res.acp = true;
      continue;
    }
    switch (arg) {
      case '--acp':
        res.acp = true;
        break;
      case '--version':
      case '-v':
      case '-V':
        res.version = true;
        break;
      case '--help':
      case '-h':
        res.help = true;
        break;
      case '--cwd':
      case '-C': {
        const v = next();
        if (v) res.cwd = path.resolve(v);
        break;
      }
      case '--model':
      case '-m':
        res.model = next();
        break;
      case '--base-url':
      case '--api-base':
        res.baseUrl = next();
        break;
      case '--api-key':
        res.apiKey = next();
        break;
      case '--wire':
      case '--protocol': {
        const v = next();
        if (v) res.wire = normalizeWireProtocol(v);
        break;
      }
      case '--effort':
      case '--reasoning-effort': {
        const v = next();
        if (v) res.effort = normalizeReasoningEffort(v);
        break;
      }
      case '--auto-compact':
      case '--auto-compact-percent': {
        const v = next();
        if (v !== undefined) res.autoCompactPercent = normalizeAutoCompactPercent(v);
        break;
      }
      case '--max-steps': {
        const v = next();
        if (v !== undefined) res.maxSteps = normalizeMaxSteps(v);
        break;
      }
      case '--perm':
      case '--permission-mode':
      case '--mode': {
        const v = next();
        if (v) res.perm = normalizePermissionMode(v);
        break;
      }
      case '--resume':
      case '--session':
        res.resume = next();
        break;
      case '--continue':
      case '-c':
        res.continueLatest = true;
        break;
      case '--session-id':
        res.sessionId = next();
        break;
      case '--mcp-config':
        res.mcpConfigPath = next();
        break;
      case '--no-computer-use':
        res.noComputerUse = true;
        break;
      case '--print':
      case '-p':
        res.printPrompt = next() ?? '';
        break;
      case '--':
        for (let j = i + 1; j < argv.length; j++) {
          res.positional.push(argv[j]);
        }
        i = argv.length;
        break;
      default:
        if (arg.startsWith('-') && arg !== '-') {
          process.stderr.write(`[kitsune] Warning: unknown option "${arg}" (ignored).\n`);
        } else {
          res.positional.push(arg);
        }
        break;
    }
  }

  return res;
}

function formatHelp(): string {
  return [
    `${KITSUNE_AGENT_NAME} ${KITSUNE_AGENT_VERSION} — Minimalist built-in agent for Kitsune`,
    '',
    'Usage:',
    '  kitsune [options]                  Start interactive TUI mode',
    '  kitsune acp | kitsune --acp        Start ACP JSON-RPC 2.0 stdio server',
    '  kitsune -p "<prompt>" [options]    Run a single non-interactive turn and exit',
    '',
    'Options:',
    '  --cwd <dir>                        Working directory (default: current directory)',
    '  --model <id>                       Model ID (no default model bundled)',
    '  --base-url <url>                   API base URL',
    '  --api-key <key>                    API key',
    '  --wire <openai|anthropic|auto>     Wire protocol (default: auto)',
    '  --effort <off|minimal|low|medium|high|xhigh|max>',
    '                                     Reasoning effort level',
    '  --auto-compact <1-100|off>         Auto-compaction threshold % (default: 85)',
    '  --max-steps <n|0|unlimited>        Max tool-loop steps per turn (default: 0 = unlimited)',
    '  --perm <plan|auto|acceptEdits|workspace|full>  Permission mode (default: workspace)',
    '  --resume <id>                      Resume a saved JSONL session',
    '  --continue, -c                     Resume the latest saved session for this cwd',
    '  --session-id <id>                  Use a specific new session ID',
    '  --mcp-config <path>                Load external MCP servers from JSON file',
    '  --no-computer-use                  Disable auto-attaching bundled Computer Use MCP',
    '  --print, -p <prompt>               Non-interactive single-prompt print mode',
    '  --acp                              Run ACP stdio protocol server',
    '  --version, -v                      Print version',
    '  --help, -h                         Show this help',
    '',
    'Environment:',
    '  KITSUNE_MODEL, KITSUNE_API_BASE_URL (or KITSUNE_BASE_URL / OPENAI_BASE_URL / ANTHROPIC_BASE_URL),',
    '  KITSUNE_API_KEY (or OPENAI_API_KEY / ANTHROPIC_API_KEY), KITSUNE_API_PROTOCOL (openai|anthropic|auto),',
    '  KITSUNE_REASONING_EFFORT, KITSUNE_AUTO_COMPACT_PERCENT, KITSUNE_CONTEXT_WINDOW, KITSUNE_MAX_STEPS,',
    '  KITSUNE_PERMISSION_MODE, KITSUNE_SESSION_DIR, JAY_RG_BIN, JAY_GUI_BIN, COMPUTER_USE_WINDOWS_UIA_BIN',
  ].join('\n');
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  const args = parseCliArgs(argv);

  if (args.version) {
    process.stdout.write(`${KITSUNE_AGENT_NAME} ${KITSUNE_AGENT_VERSION}\n`);
    return 0;
  }

  if (args.help) {
    process.stdout.write(`${formatHelp()}\n`);
    return 0;
  }

  let extraMcpServers: McpServerConfig[] = [];
  if (args.mcpConfigPath) {
    try {
      extraMcpServers = loadMcpConfigFile(path.resolve(args.mcpConfigPath));
    } catch (err) {
      process.stderr.write(
        `[kitsune] Failed to load MCP config "${args.mcpConfigPath}": ${err instanceof Error ? err.message : String(err)}\n`,
      );
    }
  }

  const resolvedConfig = resolveModelConfig({
    model: args.model,
    baseUrl: args.baseUrl,
    apiKey: args.apiKey,
    wire: args.wire,
    reasoningEffort: args.effort,
    autoCompactPercent: args.autoCompactPercent,
  });

  const explicitPerm =
    args.perm ??
    (process.env.KITSUNE_PERMISSION_MODE?.trim()
      ? normalizePermissionMode(process.env.KITSUNE_PERMISSION_MODE)
      : undefined);
  const defaultPermMode: PermissionMode = explicitPerm ?? 'workspace';
  const sessionsDir = resolveSessionsDir();

  // 1. ACP JSON-RPC stdio server mode
  if (args.acp) {
    const server = new AcpServer({
      baseConfig: resolvedConfig,
      defaultPermissionMode: defaultPermMode,
      defaultCwd: args.cwd,
      sessionsDir,
      extraMcpServers,
      autoAttachComputerUse: !args.noComputerUse,
      maxSteps: args.maxSteps,
    });
    await server.start();
    return 0;
  }

  // Hydrate or create session
  let session: SessionStore | undefined;
  let resumedSession = false;
  if (args.resume) {
    const loaded = SessionStore.load(args.resume, sessionsDir);
    if (loaded) {
      session = loaded;
      resumedSession = true;
    } else {
      process.stderr.write(`[kitsune] Session "${args.resume}" not found; starting a new session.\n`);
    }
  } else if (args.continueLatest && !args.sessionId) {
    const latest = SessionStore.list(sessionsDir, { cwd: args.cwd, limit: 1 })[0];
    if (latest) {
      const loaded = SessionStore.load(latest.id, sessionsDir);
      if (loaded) {
        session = loaded;
        resumedSession = true;
      }
    }
    if (!session) {
      process.stderr.write(
        `[kitsune] No previous session found for "${args.cwd}"; starting a new session.\n`,
      );
    }
  }
  const effectivePermMode: PermissionMode =
    explicitPerm ?? session?.getMeta().permissionMode ?? 'workspace';
  if (!session && args.sessionId) {
    session = new SessionStore({
      id: args.sessionId,
      cwd: args.cwd,
      sessionsDir,
      model: resolvedConfig.model || undefined,
      permissionMode: effectivePermMode,
    });
  }

  const agent = new KitsuneAgent({
    cwd: args.cwd,
    config: resolvedConfig,
    permissionMode: effectivePermMode,
    session,
    sessionsDir,
    mcpServers: extraMcpServers,
    autoAttachComputerUse: !args.noComputerUse,
    maxSteps: args.maxSteps,
  });

  if (resumedSession && !args.model && !resolvedConfig.model) {
    const restoredModel = session?.getMeta().model;
    if (restoredModel) {
      agent.updateConfig({ model: restoredModel });
    }
  }

  // 2. Non-interactive print mode (`--print` / `-p`)
  if (args.printPrompt !== undefined) {
    const promptText = args.printPrompt || args.positional.join(' ').trim();
    if (!promptText) {
      process.stderr.write('Error: --print requires a prompt.\n');
      await agent.close();
      return 1;
    }

    const validation = validateModelConfig(agent.getConfig());
    if (!validation.ok) {
      process.stderr.write(`${validation.message}\n`);
      await agent.close();
      return 1;
    }

    await agent.initMcp();
    const unsub = agent.onEvent((ev) => {
      if (ev.type === 'text_delta') {
        process.stdout.write(ev.text);
      }
    });
    try {
      const res = await agent.runTurn(promptText);
      if (res.text && !res.text.endsWith('\n')) {
        process.stdout.write('\n');
      }
      if (res.stopReason === 'error') {
        process.stderr.write(`Error: ${res.error ?? 'Turn failed'}\n`);
        return 1;
      }
      return 0;
    } finally {
      unsub();
      await agent.close();
    }
  }

  // 3. Interactive TUI mode
  await runTui({ agent, sessionsDir });
  return 0;
}

// Auto-execute when invoked as main entry script (CJS bundle or direct Node run)
const isMain =
  typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module;

if (isMain) {
  runCli().then(
    (code) => {
      if (code !== 0) process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`[kitsune] Fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    },
  );
}
