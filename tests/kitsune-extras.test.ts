import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  discoverInstructionsAndSkills,
  executeLoadSkill,
  formatInstructionsAndSkillsPrompt,
  KitsuneAgent,
  parseCliArgs,
  resolveModelConfig,
  runCli,
  runTui,
  SessionStore,
} from '../kitsune-agent/index';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // ignore transient Windows cleanup locks
      }
    }
  }
});

function makeSseResponse(events: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of events) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function makeGatedSseResponse(
  initialEvents: string[],
  finalEvents: string[],
  gate: Promise<void>,
  signal?: AbortSignal,
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let finished = false;
      const onAbort = () => {
        if (finished) return;
        finished = true;
        try {
          controller.error(new DOMException('Aborted', 'AbortError'));
        } catch {
          // ignore
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      for (const chunk of initialEvents) {
        controller.enqueue(encoder.encode(chunk));
      }
      void gate.then(() => {
        if (finished) return;
        finished = true;
        signal?.removeEventListener('abort', onAbort);
        for (const chunk of finalEvents) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      });
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

describe('kitsune-agent user instructions & built-in skill extras', () => {
  it('discovers user-level instruction files in priority order, respects disable flag & independent 8KB budget, and formats User Instructions section', () => {
    const ws = makeTempDir('kitsune-user-inst-ws-');
    const fakeHome = makeTempDir('kitsune-user-inst-home-');

    fs.writeFileSync(path.join(ws, 'AGENTS.md'), 'Project rule: follow repo conventions.', 'utf8');

    const kitsuneDir = path.join(fakeHome, '.kitsune');
    const claudeDir = path.join(fakeHome, '.claude');
    const codexDir = path.join(fakeHome, '.codex');
    fs.mkdirSync(kitsuneDir, { recursive: true });
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.mkdirSync(codexDir, { recursive: true });

    fs.writeFileSync(path.join(kitsuneDir, 'AGENTS.md'), 'User rule 1: kitsune agents.', 'utf8');
    fs.writeFileSync(path.join(kitsuneDir, 'CLAUDE.md'), 'User rule 2: kitsune claude.', 'utf8');
    fs.writeFileSync(path.join(claudeDir, 'CLAUDE.md'), 'User rule 3: 请用简体中文和大白话回复。', 'utf8');
    fs.writeFileSync(path.join(codexDir, 'AGENTS.md'), 'User rule 4: codex agents.', 'utf8');

    const ctx = discoverInstructionsAndSkills({
      workspaceRoot: ws,
      env: {},
      homeDir: fakeHome,
    });

    const labels = ctx.instructions.map((i) => i.label);
    expect(labels).toEqual([
      'AGENTS.md',
      '.kitsune/AGENTS.md (user)',
      '.kitsune/CLAUDE.md (user)',
      '.claude/CLAUDE.md (user)',
      '.codex/AGENTS.md (user)',
    ]);
    const claudeEntry = ctx.instructions.find((i) => i.label === '.claude/CLAUDE.md (user)');
    expect(claudeEntry).toBeDefined();
    expect(claudeEntry?.filePath).toBe(path.resolve(claudeDir, 'CLAUDE.md'));
    expect(claudeEntry?.content).toContain('简体中文');

    // Prompt places User Instructions after Project Instructions and before Available Skills
    const prompt = formatInstructionsAndSkillsPrompt(ctx);
    const projectIdx = prompt.indexOf('### Project Instructions (AGENTS.md)');
    const userIdx = prompt.indexOf('### User Instructions (.claude/CLAUDE.md (user))');
    const skillsIdx = prompt.indexOf('### Available Skills');
    expect(projectIdx).toBeGreaterThanOrEqual(0);
    expect(userIdx).toBeGreaterThan(projectIdx);
    expect(skillsIdx).toBeGreaterThan(userIdx);

    // KITSUNE_DISABLE_USER_INSTRUCTIONS=1 skips all user-level instructions
    const disabledCtx = discoverInstructionsAndSkills({
      workspaceRoot: ws,
      env: { KITSUNE_DISABLE_USER_INSTRUCTIONS: '1' },
      homeDir: fakeHome,
    });
    expect(disabledCtx.instructions.map((i) => i.label)).toEqual(['AGENTS.md']);
    const disabledPrompt = formatInstructionsAndSkillsPrompt(disabledCtx);
    expect(disabledPrompt).not.toContain('### User Instructions');

    // Independent 8KB user budget: exhausted 24KB project budget does NOT starve user instructions,
    // and oversized user instructions truncate at ~8KB without affecting project budget.
    const budgetWs = makeTempDir('kitsune-budget-ws-');
    const budgetHome = makeTempDir('kitsune-budget-home-');
    fs.writeFileSync(path.join(budgetWs, 'AGENTS.md'), 'P'.repeat(26 * 1024), 'utf8');
    fs.mkdirSync(path.join(budgetHome, '.claude'), { recursive: true });
    fs.writeFileSync(
      path.join(budgetHome, '.claude', 'CLAUDE.md'),
      'U'.repeat(12 * 1024),
      'utf8',
    );
    const budgetCtx = discoverInstructionsAndSkills({
      workspaceRoot: budgetWs,
      env: {},
      homeDir: budgetHome,
    });
    const projInst = budgetCtx.instructions.find((i) => i.label === 'AGENTS.md');
    const userInst = budgetCtx.instructions.find((i) => i.label === '.claude/CLAUDE.md (user)');
    expect(projInst).toBeDefined();
    expect(projInst?.content).toContain('...[truncated]');
    expect(projInst!.content.length).toBeGreaterThan(20 * 1024);
    expect(userInst).toBeDefined();
    expect(userInst?.content).toContain('...[truncated]');
    expect(userInst!.content.length).toBeLessThanOrEqual(8 * 1024 + 32);
    expect(userInst!.content.length).toBeGreaterThan(7 * 1024);
  });

  it('includes updated anti-fragmentation, bundle/chunk, and user-rule clauses in stop-redundant-reverification', () => {
    const ws = makeTempDir('kitsune-skill-builtin-');
    const fakeHome = makeTempDir('kitsune-skill-home-');
    const ctx = discoverInstructionsAndSkills({
      workspaceRoot: ws,
      env: { KITSUNE_DISABLE_USER_INSTRUCTIONS: '1' },
      homeDir: fakeHome,
    });
    const loaded = executeLoadSkill('stop-redundant-reverification', ctx.skills);
    expect(loaded.isError).toBe(false);
    const text = loaded.content[0].type === 'text' ? loaded.content[0].text : '';
    expect(text).toContain('碎片脚本');
    expect(text).toContain('编译产物');
    expect(text).toContain('bundle');
    expect(text).toContain('chunk');
    expect(text).toContain('~/.claude/CLAUDE.md');
    expect(text).toContain('大白话');
  });
});

describe('kitsune-agent config prefix parsing & CLI flags', () => {
  it('strips openai:/anthropic: prefix in resolveModelConfig and infers wire only when wire is auto', () => {
    const anth = resolveModelConfig({ model: 'anthropic:claude-x', env: {} });
    expect(anth.model).toBe('claude-x');
    expect(anth.wire).toBe('anthropic');

    const oai = resolveModelConfig({ model: 'openai:gpt-x', env: {} });
    expect(oai.model).toBe('gpt-x');
    expect(oai.wire).toBe('openai');

    const fromEnv = resolveModelConfig({
      env: { KITSUNE_MODEL: 'anthropic:claude-sonnet-4', ANTHROPIC_API_KEY: 'sk-ant-test' },
    });
    expect(fromEnv.model).toBe('claude-sonnet-4');
    expect(fromEnv.wire).toBe('anthropic');
    expect(fromEnv.baseUrl).toBe('https://api.anthropic.com');

    // Explicit wire overrides prefix inference while still stripping the prefix from model ID
    const explicitWire = resolveModelConfig({
      model: 'anthropic:claude-x',
      wire: 'openai',
      env: {},
    });
    expect(explicitWire.model).toBe('claude-x');
    expect(explicitWire.wire).toBe('openai');
  });

  it('parses --continue / -c, warns on unknown flags without exiting, and documents new options in --help', async () => {
    expect(parseCliArgs(['--continue']).continueLatest).toBe(true);
    expect(parseCliArgs(['-c']).continueLatest).toBe(true);
    expect(parseCliArgs([]).continueLatest).toBe(false);

    let stderrOut = '';
    const stderrSpy = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation(((chunk: string | Uint8Array) => {
        stderrOut += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
        return true;
      }) as typeof process.stderr.write);

    const parsed = parseCliArgs(['--totally-unknown-opt', 'hello-pos']);
    expect(parsed.positional).toEqual(['hello-pos']);
    expect(stderrOut).toContain('--totally-unknown-opt');
    stderrSpy.mockRestore();

    let stdoutOut = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      stdoutOut += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stdout.write);

    const code = await runCli(['--help']);
    expect(code).toBe(0);
    expect(stdoutOut).toContain('--continue, -c');
    expect(stdoutOut).toContain('minimal');
  });

  it('restores latest session and meta.model on --continue when model is not provided via CLI or env', async () => {
    const ws = makeTempDir('kitsune-cli-cont-ws-');
    const sessionsDir = makeTempDir('kitsune-cli-cont-sess-');
    const saved = new SessionStore({
      id: 'ks_continue_demo',
      cwd: ws,
      sessionsDir,
      model: 'restored-cli-model',
      permissionMode: 'acceptEdits',
    });
    saved.appendMessage({ role: 'user', content: 'previous turn' });

    const envKeys = [
      'KITSUNE_SESSION_DIR',
      'KITSUNE_MODEL',
      'KITSUNE_AGENT_MODEL',
      'OPENAI_MODEL',
      'ANTHROPIC_MODEL',
      'LLM_MODEL',
      'KITSUNE_API_BASE_URL',
      'KITSUNE_BASE_URL',
      'OPENAI_BASE_URL',
      'ANTHROPIC_BASE_URL',
      'KITSUNE_API_KEY',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
    ] as const;
    const savedEnv: Record<string, string | undefined> = {};
    for (const k of envKeys) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    process.env.KITSUNE_SESSION_DIR = sessionsDir;

    let stderrOut = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      stderrOut += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stderr.write);

    try {
      // With restored meta.model, validation should only report missing base URL and API key (not model)
      const code = await runCli(['--continue', '--cwd', ws, '--no-computer-use', '-p', 'ping']);
      expect(code).toBe(1);
      expect(stderrOut).toContain('base URL');
      expect(stderrOut).not.toContain('no configured model');

      // Empty cwd with no saved session warns and falls back to new session (missing model too)
      stderrOut = '';
      const emptyWs = makeTempDir('kitsune-cli-cont-empty-');
      const code2 = await runCli(['-c', '--cwd', emptyWs, '--no-computer-use', '-p', 'ping']);
      expect(code2).toBe(1);
      expect(stderrOut).toContain('No previous session found');
      expect(stderrOut).toContain('no configured model');
    } finally {
      for (const k of envKeys) {
        if (savedEnv[k] === undefined) delete process.env[k];
        else process.env[k] = savedEnv[k];
      }
    }
  });
});

describe('kitsune-agent TUI /status, /clear, /resume, and mid-turn steer', () => {
  it('displays one-screen /status summary and lists /status in banner and /help', async () => {
    const ws = makeTempDir('kitsune-tui-status-ws-');
    const sessionsDir = makeTempDir('kitsune-tui-status-sess-');
    fs.writeFileSync(path.join(ws, 'AGENTS.md'), 'Keep answers concise.', 'utf8');

    const agent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'demo-status-model',
        baseUrl: 'http://127.0.0.1:18080/v1',
        apiKey: 'local-key',
        wire: 'openai',
        reasoningEffort: 'minimal',
        contextWindow: 100_000,
        autoCompactPercent: 80,
      },
      sessionsDir,
      autoAttachComputerUse: false,
      env: { KITSUNE_DISABLE_USER_INSTRUCTIONS: '1' },
    });

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let out = '';
    stdout.on('data', (c: Buffer) => {
      out += c.toString('utf8');
    });

    const done = runTui({ agent, sessionsDir, input: stdin, output: stdout, env: { NO_COLOR: '1' } });
    stdin.write('/status\n/help\n/exit\n');
    stdin.end();
    await done;

    // Startup banner & /help mention /status
    expect(out).toContain('Commands: /help  /status');
    expect(out).toContain('  /status ');
    // /status details
    expect(out).toContain('Session Status:');
    expect(out).toContain(agent.getSession().id);
    expect(out).toContain(agent.getWorkspaceRoot());
    expect(out).toContain(agent.getCwd());
    expect(out).toContain('Permission:');
    expect(out).toContain('workspace');
    expect(out).toContain('demo-status-model');
    expect(out).toContain('wire:openai');
    expect(out).toContain('effort:minimal');
    expect(out).toContain('100,000 tokens');
    expect(out).toContain('80,000 (80%)');
    expect(out).toContain('Usage:');
    expect(out).toContain('MCP:');
    expect(out).toContain('1 instruction file(s)');
    expect(out).toContain('skill(s)');
  });

  it('uses agent.clearSession() in /clear when available and falls back to clearMessages() otherwise', async () => {
    const ws = makeTempDir('kitsune-tui-clear-ws-');
    const sessionsDir = makeTempDir('kitsune-tui-clear-sess-');

    // Case 1: agent exposes clearSession()
    const agentWithClear = new KitsuneAgent({
      cwd: ws,
      config: { model: '', baseUrl: '', apiKey: '', wire: 'auto' },
      sessionsDir,
      autoAttachComputerUse: false,
      env: { KITSUNE_DISABLE_USER_INSTRUCTIONS: '1' },
    });
    agentWithClear.getSession().appendMessage({ role: 'user', content: 'hello' });
    const clearSpy = vi.fn(() => {
      agentWithClear.getSession().clearMessages();
    });
    (agentWithClear as unknown as { clearSession: () => void }).clearSession = clearSpy;

    const stdin1 = new PassThrough();
    const stdout1 = new PassThrough();
    const done1 = runTui({
      agent: agentWithClear,
      sessionsDir,
      input: stdin1,
      output: stdout1,
      env: { NO_COLOR: '1' },
    });
    stdin1.write('/clear\n/exit\n');
    stdin1.end();
    await done1;

    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(agentWithClear.getSession().getMessages()).toHaveLength(0);

    // Case 2: fallback when clearSession is absent
    const agentNoClear = new KitsuneAgent({
      cwd: ws,
      config: { model: '', baseUrl: '', apiKey: '', wire: 'auto' },
      sessionsDir,
      autoAttachComputerUse: false,
      env: { KITSUNE_DISABLE_USER_INSTRUCTIONS: '1' },
    });
    agentNoClear.getSession().appendMessage({ role: 'user', content: 'to-be-cleared' });
    const clearMessagesSpy = vi.spyOn(agentNoClear.getSession(), 'clearMessages');
    const wrappedAgent = Object.create(agentNoClear, {
      clearSession: { value: undefined },
    }) as KitsuneAgent;

    const stdin2 = new PassThrough();
    const stdout2 = new PassThrough();
    const done2 = runTui({
      agent: wrappedAgent,
      sessionsDir,
      input: stdin2,
      output: stdout2,
      env: { NO_COLOR: '1' },
    });
    stdin2.write('/clear\n/exit\n');
    stdin2.end();
    await done2;

    expect(clearMessagesSpy).toHaveBeenCalledTimes(1);
    expect(agentNoClear.getSession().getMessages()).toHaveLength(0);
  });

  it('syncs meta.model on /resume while preserving other model config fields', async () => {
    const ws = makeTempDir('kitsune-tui-resume-ws-');
    const sessionsDir = makeTempDir('kitsune-tui-resume-sess-');

    const saved = new SessionStore({
      id: 'ks_resume_model_test',
      cwd: ws,
      sessionsDir,
      model: 'resumed-model-42',
      permissionMode: 'acceptEdits',
    });
    saved.appendMessage({ role: 'user', content: 'saved prompt' });

    const agent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'initial-model',
        baseUrl: 'http://127.0.0.1:18080/v1',
        apiKey: 'keep-secret',
        wire: 'openai',
        reasoningEffort: 'high',
      },
      sessionsDir,
      autoAttachComputerUse: false,
      env: { KITSUNE_DISABLE_USER_INSTRUCTIONS: '1' },
    });

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let out = '';
    stdout.on('data', (c: Buffer) => {
      out += c.toString('utf8');
    });

    const done = runTui({ agent, sessionsDir, input: stdin, output: stdout, env: { NO_COLOR: '1' } });
    stdin.write('/resume ks_resume_model_test\n/exit\n');
    stdin.end();
    await done;

    expect(out).toContain('Resumed session ks_resume_model_test');
    const cfg = agent.getConfig();
    expect(cfg.model).toBe('resumed-model-42');
    expect(cfg.baseUrl).toBe('http://127.0.0.1:18080/v1');
    expect(cfg.apiKey).toBe('keep-secret');
    expect(cfg.wire).toBe('openai');
    expect(cfg.reasoningEffort).toBe('high');
    expect(agent.permissions.getMode()).toBe('acceptEdits');
  });

  it('routes mid-turn TUI input to enqueueSteer without letting permission prompts consume it', async () => {
    const ws = makeTempDir('kitsune-tui-steer-ws-');
    const sessionsDir = makeTempDir('kitsune-tui-steer-sess-');

    let releaseStep1!: () => void;
    const step1Gate = new Promise<void>((resolve) => {
      releaseStep1 = resolve;
    });

    const capturedRequests: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
    let callNum = 0;
    const fetchImpl: typeof fetch = async (_url, init) => {
      callNum++;
      const payload = JSON.parse(String(init?.body ?? '{}'));
      capturedRequests.push(payload);

      if (callNum === 1) {
        return makeGatedSseResponse(
          [
            `data: ${JSON.stringify({
              choices: [{ delta: { content: 'Starting write...' } }],
            })}\n\n`,
          ],
          [
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_write_1',
                        function: {
                          name: 'write_file',
                          arguments: JSON.stringify({ path: 'steered.txt', content: 'hello-steer' }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            })}\n\n`,
            'data: [DONE]\n\n',
          ],
          step1Gate,
          init?.signal ?? undefined,
        );
      }

      return makeSseResponse([
        `data: ${JSON.stringify({
          choices: [{ delta: { content: 'Steered completion ok.' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 80, completion_tokens: 12, total_tokens: 92 },
        })}\n\n`,
        'data: [DONE]\n\n',
      ]);
    };

    const agent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'test-model',
        baseUrl: 'http://127.0.0.1:19999/v1',
        apiKey: 'local-key',
        wire: 'openai',
      },
      permissionMode: 'auto',
      sessionsDir,
      autoAttachComputerUse: false,
      env: { KITSUNE_DISABLE_USER_INSTRUCTIONS: '1' },
      fetchImpl,
    });
    const steerSpy = vi.spyOn(agent, 'enqueueSteer');

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let out = '';
    stdout.on('data', (c: Buffer) => {
      out += c.toString('utf8');
    });

    const tuiDone = runTui({
      agent,
      sessionsDir,
      input: stdin,
      output: stdout,
      env: { NO_COLOR: '1' },
    });

    // Wait for initial prompt, then start a turn
    await waitFor(() => out.includes('kitsune> '));
    stdin.write('create steered.txt\n');

    // Wait until step 1 is mid-stream, then inject mid-turn steer
    await waitFor(() => out.includes('Starting write...'));
    stdin.write('also keep output short\n');
    await waitFor(() => out.includes('[steer queued]'));

    expect(steerSpy).toHaveBeenCalledWith('also keep output short');

    // Release step 1 so write_file triggers permission prompt
    releaseStep1();
    await waitFor(() => out.includes('Allow? [y]es / [a]lways (session) / [n]o:'));

    // Permission prompt must still be waiting (did NOT consume steer text as 'deny')
    expect(fs.existsSync(path.join(ws, 'steered.txt'))).toBe(false);
    stdin.write('y\n');

    // Wait for step 2 final response after tool execution + steer drain
    await waitFor(() => out.includes('Steered completion ok.'));
    stdin.write('/exit\n');
    stdin.end();
    await tuiDone;

    expect(fs.readFileSync(path.join(ws, 'steered.txt'), 'utf8')).toBe('hello-steer');
    expect(capturedRequests).toHaveLength(2);
    const step2Messages = capturedRequests[1].messages;
    const hasSteerMessage = step2Messages.some(
      (m) => m.role === 'user' && String(m.content).includes('also keep output short'),
    );
    expect(hasSteerMessage).toBe(true);
  });
});
