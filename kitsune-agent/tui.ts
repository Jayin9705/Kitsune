import readline from 'node:readline';
import {
  DEFAULT_AUTO_COMPACT_PERCENT,
  KITSUNE_AGENT_DISPLAY_NAME,
  KITSUNE_AGENT_VERSION,
  normalizeReasoningEffort,
  normalizeWireProtocol,
  resolveWireProtocol,
  validateModelConfig,
} from './config';
import { KitsuneAgent } from './loop';
import { normalizePermissionMode } from './permissions';
import { resolveSessionsDir, SessionStore } from './session';
import { executeLoadSkill } from './skills';
import type { AgentEvent, PermissionDecision, PermissionRequest } from './types';
import { contentToPlainText } from './types';

export interface TuiOptions {
  agent: KitsuneAgent;
  sessionsDir?: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  env?: NodeJS.ProcessEnv;
}

function makeStyle(useColor: boolean) {
  const wrap = (code: string) => (text: string) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);
  return {
    bold: wrap('1'),
    dim: wrap('2'),
    italic: wrap('3'),
    red: wrap('31'),
    green: wrap('32'),
    yellow: wrap('33'),
    blue: wrap('34'),
    magenta: wrap('35'),
    cyan: wrap('36'),
    gray: wrap('90'),
  };
}

function maskApiKey(key: string): string {
  if (!key) return '(none)';
  if (key.length <= 8) return '***';
  return `${key.slice(0, 4)}***${key.slice(-3)}`;
}

export async function runTui(opts: TuiOptions): Promise<void> {
  const { agent } = opts;
  const input = opts.input ?? process.stdin;
  const output = opts.output ?? process.stdout;
  const env = opts.env ?? process.env;
  const sessionsDir = opts.sessionsDir ?? resolveSessionsDir(env);

  const isTty = Boolean((output as NodeJS.WriteStream).isTTY);
  const useColor = isTty && !env.NO_COLOR;
  const s = makeStyle(useColor);

  const write = (text: string) => {
    output.write(text);
  };
  const writeln = (text = '') => {
    output.write(`${text}\n`);
  };

  // Unified line queue on a single readline interface prevents stdin races between prompt & [y/n/a]
  const rl = readline.createInterface({
    input,
    output: isTty ? output : undefined,
    terminal: isTty,
    crlfDelay: Infinity,
  });

  const lineQueue: string[] = [];
  let lineWaiter: ((line: string | null) => void) | null = null;
  let closed = false;
  let turnRunning = false;
  let awaitingPermission = false;
  let inThinking = false;
  let inText = false;

  const flushStreamNewlines = () => {
    if (inThinking || inText) {
      writeln('');
      inThinking = false;
      inText = false;
    }
  };

  rl.on('line', (line) => {
    if (lineWaiter) {
      const resolve = lineWaiter;
      lineWaiter = null;
      resolve(line);
      return;
    }
    const trimmed = line.trim();
    if (turnRunning && !awaitingPermission && trimmed && !trimmed.startsWith('/')) {
      if (agent.enqueueSteer(trimmed) !== false) {
        flushStreamNewlines();
        writeln(s.cyan(`[steer queued] ${trimmed}`));
        return;
      }
    }
    lineQueue.push(line);
  });

  rl.on('close', () => {
    closed = true;
    if (lineWaiter) {
      const resolve = lineWaiter;
      lineWaiter = null;
      resolve(null);
    }
  });

  const nextLine = (promptText: string, signal?: AbortSignal): Promise<string | null> => {
    if (promptText) write(promptText);
    if (lineQueue.length > 0) {
      return Promise.resolve(lineQueue.shift()!);
    }
    if (closed) return Promise.resolve(null);
    return new Promise((resolve) => {
      const onAbort = () => {
        if (lineWaiter === wrapped) {
          lineWaiter = null;
          resolve(null);
        }
      };
      const wrapped = (line: string | null) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(line);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      lineWaiter = wrapped;
    });
  };

  let lastSigintAt = 0;

  const onSigint = () => {
    if (turnRunning) {
      writeln(`\n${s.yellow('Cancelling current turn...')}`);
      agent.cancel();
      return;
    }
    const now = Date.now();
    if (now - lastSigintAt < 2000) {
      writeln('');
      rl.close();
      return;
    }
    lastSigintAt = now;
    writeln(`\n${s.dim('(Press Ctrl+C again or type /exit to quit)')}`);
    write(s.cyan('kitsune> '));
  };
  process.on('SIGINT', onSigint);

  // Connect MCP servers (including bundled Computer Use if available)
  await agent.initMcp();

  // Startup banner
  const cfg = agent.getConfig();
  const validation = validateModelConfig(cfg);
  const mcpStatus = agent.mcp.getStatus();
  const connectedMcp = mcpStatus.filter((m) => m.connected);
  const discovered = agent.getDiscoveredContext();

  writeln('');
  writeln(
    `${s.bold(s.cyan(`${KITSUNE_AGENT_DISPLAY_NAME} Agent`))} ${s.dim(`v${KITSUNE_AGENT_VERSION}`)}  ${s.gray(`session ${agent.getSession().id}`)}`,
  );
  writeln(`${s.dim('Workspace:')}  ${agent.getWorkspaceRoot()}`);
  writeln(`${s.dim('Permission:')} ${s.bold(agent.permissions.getMode())}`);
  if (validation.ok) {
    const wire = resolveWireProtocol(cfg, env);
    const effortTag = cfg.reasoningEffort ? ` ${s.cyan(`effort:${cfg.reasoningEffort}`)}` : '';
    writeln(
      `${s.dim('Model:')}      ${s.green(cfg.model)} ${s.dim(`[${wire}]`)}${effortTag} ${s.gray(cfg.baseUrl)}`,
    );
  } else {
    writeln(
      `${s.dim('Model:')}      ${s.yellow('(not configured)')} — run ${s.bold('/model <id> <base-url> [api-key] [openai|anthropic]')}`,
    );
  }
  const autoPct = cfg.autoCompactPercent ?? DEFAULT_AUTO_COMPACT_PERCENT;
  writeln(
    `${s.dim('Compact:')}    ${autoPct > 0 ? `auto at ${autoPct}%` : 'auto-compact off'}${cfg.contextWindow ? s.dim(` (window ${cfg.contextWindow.toLocaleString('en-US')})`) : ''}`,
  );
  if (connectedMcp.length > 0) {
    writeln(
      `${s.dim('MCP:')}        ${connectedMcp.map((m) => `${m.name} (${m.toolCount})`).join(', ')}`,
    );
  }
  if (discovered.skills.length > 0 || discovered.instructions.length > 0) {
    writeln(
      `${s.dim('Context:')}    ${discovered.instructions.length} instruction file(s), ${discovered.skills.length} skill(s)`,
    );
  }
  writeln(
    s.dim('Commands: /help  /status  /model  /effort  /perm plan|auto|acceptEdits|workspace|full  /tools  /mcp  /compact  /clear  /resume  /exit'),
  );
  writeln('');

  // Streaming event renderer
  const unsub = agent.onEvent((ev: AgentEvent) => {
    switch (ev.type) {
      case 'thinking_delta':
        if (!inThinking) {
          if (inText) {
            writeln('');
            inText = false;
          }
          write(s.gray('[thinking] '));
          inThinking = true;
        }
        write(s.dim(ev.text));
        break;

      case 'text_delta':
        if (inThinking) {
          writeln('');
          inThinking = false;
        }
        inText = true;
        write(ev.text);
        break;

      case 'tool_call_start':
        flushStreamNewlines();
        writeln(`${s.blue('●')} ${s.bold(ev.title)}`);
        break;

      case 'tool_call_update':
        if (ev.status === 'completed' || ev.status === 'failed' || ev.status === 'denied') {
          const icon =
            ev.status === 'completed'
              ? s.green('✓')
              : ev.status === 'denied'
                ? s.yellow('⊘')
                : s.red('✗');
          const preview = ev.result
            ? contentToPlainText(ev.result.content)
                .split(/\r?\n/)
                .find((l) => l.trim().length > 0) ?? ''
            : '';
          const clipped = preview.length > 100 ? `${preview.slice(0, 100)}...` : preview;
          writeln(
            `  ${icon} ${s.dim(ev.title ?? ev.name)}${clipped ? `  ${s.gray(clipped)}` : ''}`,
          );
        }
        break;

      case 'info':
        flushStreamNewlines();
        writeln(s.dim(`[info] ${ev.message}`));
        break;

      case 'compaction_start':
        flushStreamNewlines();
        writeln(
          s.yellow(
            `[compact] ${ev.trigger === 'auto' ? 'Auto-compacting' : 'Compacting'} context (~${ev.beforeTokens.toLocaleString('en-US')} tokens)...`,
          ),
        );
        break;

      case 'compaction_end':
        flushStreamNewlines();
        writeln(
          s.green(
            `[compact] Done (${ev.beforeCount} -> ${ev.afterCount} msgs, ~${ev.beforeTokens.toLocaleString('en-US')} -> ~${ev.afterTokens.toLocaleString('en-US')} tokens).`,
          ),
        );
        break;

      case 'compaction_failed':
        flushStreamNewlines();
        writeln(s.yellow(`[compact] ${ev.error}`));
        break;

      case 'steer_taken':
        flushStreamNewlines();
        writeln(s.dim(`[steer applied] ${ev.text}`));
        break;

      case 'turn_end':
        flushStreamNewlines();
        if (ev.stopReason === 'error' && ev.error && validateModelConfig(agent.getConfig()).ok) {
          writeln(`${s.red('Error:')} ${ev.error}`);
        } else if (ev.stopReason === 'cancelled') {
          writeln(s.yellow('[cancelled]'));
        }
        break;

      default:
        break;
    }
  });

  const permissionHandler = async (
    req: PermissionRequest,
    signal?: AbortSignal,
  ): Promise<PermissionDecision> => {
    awaitingPermission = true;
    try {
      flushStreamNewlines();
      const badge = req.destructive
        ? s.red('[DESTRUCTIVE ACTION APPROVAL]')
        : s.yellow('[Permission Required]');
      writeln(`\n${s.bold(badge)} ${s.bold(req.title ?? req.summary)}`);
      writeln(`  ${s.dim('Reason:')} ${req.reason}`);
      const ans = await nextLine(
        s.yellow('  Allow? [y]es / [a]lways (session) / [n]o: '),
        signal,
      );
      const cleaned = (ans ?? '').trim().toLowerCase();
      if (cleaned === 'y' || cleaned === 'yes') return 'allow';
      if (cleaned === 'a' || cleaned === 'always') return 'allow_always';
      return 'deny';
    } finally {
      awaitingPermission = false;
    }
  };

  const handleSlashCommand = async (rawLine: string): Promise<'continue' | 'exit'> => {
    const parts = rawLine.trim().split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const args = parts.slice(1);

    switch (cmd) {
      case '/exit':
      case '/quit':
      case '/q':
        return 'exit';

      case '/help':
      case '/?':
        writeln(
          [
            s.bold('Slash Commands:'),
            '  /help                                        Show this help',
            '  /status                                      Show session, model, context, usage, MCP, and skill status',
            '  /model [id] [base-url] [api-key] [wire]      Show or configure model & API endpoint',
            '  /effort [off|minimal|low|medium|high|xhigh|max] Show or set reasoning effort level',
            '  /perm [plan|auto|acceptEdits|workspace|full] Show or switch permission mode',
            '  /tools                                       List available built-in, skill, and MCP tools',
            '  /mcp                                         Show MCP server connection status',
            '  /skills [show <name> [file] | reload]        List, inspect, or reload instructions and skills',
            '  /compact                                     Compact older conversation turns',
            '  /clear                                       Clear current session messages',
            '  /resume [session-id]                         List saved sessions or resume one by ID',
            '  /exit                                        Exit Kitsune TUI',
          ].join('\n'),
        );
        return 'continue';

      case '/status': {
        const cur = agent.getConfig();
        const wire = resolveWireProtocol(cur, env);
        const sess = agent.getSession();
        const meta = sess.getMeta();
        const ctxTokens = agent.getCurrentContextTokens();
        const threshold = agent.getAutoCompactThreshold();
        const usage = agent.getUsage();
        const mcpStatuses = agent.mcp.getStatus();
        const disc = agent.getDiscoveredContext();

        const ctxLine = threshold
          ? `~${ctxTokens.toLocaleString('en-US')} / ${threshold.window.toLocaleString('en-US')} tokens (${((ctxTokens / threshold.window) * 100).toFixed(1)}%) — compact threshold ${threshold.thresholdTokens.toLocaleString('en-US')} (${threshold.percent}%)`
          : cur.contextWindow
            ? `~${ctxTokens.toLocaleString('en-US')} / ${cur.contextWindow.toLocaleString('en-US')} tokens (${((ctxTokens / cur.contextWindow) * 100).toFixed(1)}%) — auto-compact off`
            : `~${ctxTokens.toLocaleString('en-US')} tokens — auto-compact off`;

        const usageExtras: string[] = [];
        if (usage.reasoningTokens) {
          usageExtras.push(`reasoning=${usage.reasoningTokens.toLocaleString('en-US')}`);
        }
        if (usage.cacheReadTokens) {
          usageExtras.push(`cacheRead=${usage.cacheReadTokens.toLocaleString('en-US')}`);
        }
        if (usage.cacheWriteTokens) {
          usageExtras.push(`cacheWrite=${usage.cacheWriteTokens.toLocaleString('en-US')}`);
        }
        const usageExtraStr = usageExtras.length > 0 ? ` ${s.dim(`[${usageExtras.join(', ')}]`)}` : '';

        const mcpLine =
          mcpStatuses.length === 0
            ? s.dim('none')
            : `${mcpStatuses.filter((m) => m.connected).length}/${mcpStatuses.length} connected (${mcpStatuses
                .map((m) => `${m.name}: ${m.connected ? `${m.toolCount} tools` : 'disconnected'}`)
                .join(', ')})`;

        const wireTag = cur.wire === 'auto' ? `auto->${wire}` : cur.wire;
        const modelLine = cur.model
          ? `${s.green(cur.model)} ${s.dim(`[wire:${wireTag} | effort:${cur.reasoningEffort ?? 'default'}]`)}`
          : `${s.yellow('(not configured)')} ${s.dim(`[wire:${wireTag} | effort:${cur.reasoningEffort ?? 'default'}]`)}`;

        writeln(
          [
            s.bold('Session Status:'),
            `  ${s.dim('Session:')}    ${sess.id} ${s.dim(`(${meta.messageCount} messages)`)}`,
            `  ${s.dim('Workspace:')}  ${agent.getWorkspaceRoot()}`,
            `  ${s.dim('CWD:')}        ${agent.getCwd()}`,
            `  ${s.dim('Permission:')} ${s.bold(agent.permissions.getMode())}`,
            `  ${s.dim('Model:')}      ${modelLine}`,
            `  ${s.dim('Context:')}    ${ctxLine}`,
            `  ${s.dim('Usage:')}      total=${usage.totalTokens.toLocaleString('en-US')} (in=${usage.inputTokens.toLocaleString('en-US')}, out=${usage.outputTokens.toLocaleString('en-US')})${usageExtraStr}`,
            `  ${s.dim('MCP:')}        ${mcpLine}`,
            `  ${s.dim('Loaded:')}     ${disc.instructions.length} instruction file(s), ${disc.skills.length} skill(s)`,
          ].join('\n'),
        );
        return 'continue';
      }

      case '/model': {
        if (args.length === 0) {
          const cur = agent.getConfig();
          const wire = resolveWireProtocol(cur, env);
          writeln(
            [
              `${s.dim('Model:')}    ${cur.model || s.yellow('(not set)')}`,
              `${s.dim('Base URL:')} ${cur.baseUrl || s.yellow('(not set)')}`,
              `${s.dim('API Key:')}  ${maskApiKey(cur.apiKey)}`,
              `${s.dim('Wire:')}     ${cur.wire} ${s.dim(`(resolved: ${wire})`)}`,
              `${s.dim('Effort:')}   ${cur.reasoningEffort || s.dim('(default)')}`,
            ].join('\n'),
          );
          return 'continue';
        }
        const [model, baseUrl, apiKey, wire] = args;
        agent.updateConfig({
          model,
          ...(baseUrl ? { baseUrl } : {}),
          ...(apiKey ? { apiKey } : {}),
          ...(wire ? { wire: normalizeWireProtocol(wire) } : {}),
        });
        const next = agent.getConfig();
        const check = validateModelConfig(next);
        if (check.ok) {
          writeln(
            `${s.green('Model updated:')} ${next.model} [${resolveWireProtocol(next, env)}] @ ${next.baseUrl}`,
          );
        } else {
          writeln(s.yellow(check.message ?? 'Model config incomplete.'));
        }
        return 'continue';
      }

      case '/effort': {
        if (args.length === 0) {
          const cur = agent.getConfig().reasoningEffort;
          writeln(`Current reasoning effort: ${s.bold(cur ?? '(default)')}`);
          writeln(s.dim('Available: off | minimal | low | medium | high | xhigh | max | default'));
          return 'continue';
        }
        const raw = args[0].trim().toLowerCase();
        if (raw === 'default' || raw === 'clear' || raw === 'unset') {
          agent.updateConfig({ reasoningEffort: undefined });
          writeln(`Reasoning effort cleared (model default).`);
          return 'continue';
        }
        const parsed = normalizeReasoningEffort(raw);
        if (!parsed) {
          writeln(s.yellow(`Invalid effort "${args[0]}". Use: off | minimal | low | medium | high | xhigh | max | default`));
          return 'continue';
        }
        agent.updateConfig({ reasoningEffort: parsed });
        writeln(`Reasoning effort set to: ${s.bold(s.green(parsed))}`);
        return 'continue';
      }

      case '/perm':
      case '/mode': {
        if (args.length === 0) {
          writeln(`Current permission mode: ${s.bold(agent.permissions.getMode())}`);
          writeln(
            s.dim(
              'Available: plan (只读规划) | auto (询问确认) | acceptEdits (自动编辑) | workspace (工作区) | full (全权限)',
            ),
          );
          return 'continue';
        }
        const nextMode = normalizePermissionMode(args[0], agent.permissions.getMode());
        agent.setPermissionMode(nextMode);
        writeln(`Permission mode set to: ${s.bold(s.green(nextMode))}`);
        return 'continue';
      }

      case '/tools': {
        const tools = agent.getTools();
        writeln(s.bold(`Available Tools (${tools.length}):`));
        for (const t of tools) {
          const tag = t.serverName ? `mcp:${t.serverName}` : t.source ?? 'builtin';
          writeln(`  ${s.cyan(t.name)} ${s.dim(`[${t.category} | ${tag}]`)}`);
        }
        return 'continue';
      }

      case '/mcp': {
        const statuses = agent.mcp.getStatus();
        if (statuses.length === 0) {
          writeln(s.dim('No MCP servers configured.'));
        } else {
          writeln(s.bold(`MCP Servers (${statuses.length}):`));
          for (const st of statuses) {
            const state = st.connected
              ? s.green(`connected (${st.toolCount} tools)`)
              : s.red(`disconnected${st.error ? `: ${st.error}` : ''}`);
            writeln(
              `  ${st.name} ${s.dim(`[${st.transport}${st.isComputerUse ? ', computer-use' : ''}]`)} — ${state}`,
            );
          }
        }
        return 'continue';
      }

      case '/skills': {
        const sub = args[0]?.trim().toLowerCase();
        if (sub === 'reload' || sub === 'refresh') {
          agent.refreshContext();
          const refreshed = agent.getDiscoveredContext();
          writeln(
            s.green(
              `Reloaded: ${refreshed.instructions.length} instruction file(s), ${refreshed.skills.length} skill(s).`,
            ),
          );
          return 'continue';
        }
        if (args.length > 0) {
          const isVerb = sub === 'show' || sub === 'load' || sub === 'view';
          const skillName = isVerb ? args[1] : args[0];
          const skillFile = isVerb ? args[2] : args[1];
          if (!skillName) {
            writeln(s.yellow('Usage: /skills [show <name> [file] | reload]'));
            return 'continue';
          }
          const res = executeLoadSkill(
            skillName,
            agent.getDiscoveredContext().skills,
            skillFile,
          );
          const text = contentToPlainText(res.content);
          writeln(res.isError ? s.red(text) : text);
          return 'continue';
        }
        const ctx = agent.getDiscoveredContext();
        writeln(s.bold('Project Instructions:'));
        if (ctx.instructions.length === 0) {
          writeln(s.dim('  (none)'));
        } else {
          for (const inst of ctx.instructions) {
            writeln(`  ${inst.label} ${s.gray(inst.filePath)}`);
          }
        }
        writeln(s.bold(`Skills (${ctx.skills.length}):`));
        if (ctx.skills.length === 0) {
          writeln(s.dim('  (none)'));
        } else {
          for (const sk of ctx.skills) {
            writeln(`  ${s.cyan(sk.name)} ${s.dim(`(${sk.source})`)} — ${sk.description}`);
          }
          writeln(s.dim('Tip: /skills show <name> [file]  |  /skills reload'));
        }
        return 'continue';
      }

      case '/compact': {
        const focus = args.join(' ').trim() || undefined;
        await agent.compactContext('manual', { focus });
        return 'continue';
      }

      case '/clear': {
        const a = agent as unknown as { clearSession?: () => void };
        if (typeof a.clearSession === 'function') {
          a.clearSession();
        } else {
          agent.getSession().clearMessages();
        }
        writeln(s.green('Cleared conversation history.'));
        return 'continue';
      }

      case '/resume': {
        if (args.length === 0) {
          const list = SessionStore.list(sessionsDir, { limit: 15 });
          if (list.length === 0) {
            writeln(s.dim('No saved sessions found.'));
          } else {
            writeln(s.bold('Recent Sessions:'));
            for (const item of list) {
              const dt = new Date(item.updatedAt).toISOString().slice(0, 16).replace('T', ' ');
              writeln(
                `  ${s.cyan(item.id)}  ${s.dim(dt)}  (${item.messageCount} msgs)  ${item.title ?? ''}`,
              );
            }
            writeln(s.dim('Run /resume <session-id> to load a session.'));
          }
          return 'continue';
        }
        const targetId = args[0];
        const loaded = SessionStore.load(targetId, sessionsDir);
        if (!loaded) {
          writeln(s.red(`Session not found: ${targetId}`));
          return 'continue';
        }
        agent.replaceSession(loaded);
        const meta = loaded.getMeta();
        if (meta.permissionMode) agent.permissions.setMode(meta.permissionMode);
        if (meta.model) agent.updateConfig({ model: meta.model });
        writeln(
          s.green(
            `Resumed session ${loaded.id} (${meta.messageCount} messages, ~${meta.estimatedTokens} tokens).`,
          ),
        );
        return 'continue';
      }

      default:
        writeln(s.yellow(`Unknown command: ${cmd}. Type /help for available commands.`));
        return 'continue';
    }
  };

  try {
    while (!closed || lineQueue.length > 0) {
      const line = await nextLine(s.cyan('kitsune> '));
      if (line === null) break;
      const trimmed = line.trim();
      if (!trimmed) continue;

      if (trimmed.startsWith('/')) {
        const action = await handleSlashCommand(trimmed);
        if (action === 'exit') break;
        continue;
      }

      turnRunning = true;
      try {
        const result = await agent.runTurn(trimmed, { permissionHandler });
        const meta = agent.getSession().getMeta();
        if (result.usage.totalTokens > 0) {
          writeln(
            s.dim(
              `[tokens: in=${result.usage.inputTokens} out=${result.usage.outputTokens} | session ~${meta.estimatedTokens}]`,
            ),
          );
        }
        writeln('');
      } finally {
        turnRunning = false;
      }
    }
  } finally {
    process.off('SIGINT', onSigint);
    unsub();
    rl.close();
    await agent.close();
  }
}
