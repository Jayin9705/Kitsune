import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DispatchAgentOption, DispatchTargetConfig } from '../shared/dispatch-types';
import { DispatchBlackboard, DispatchTaskGraph } from '../server/agent-dispatch-graph';
import {
  createAgentDispatchService,
  DISPATCH_TOOL_NAME,
  POST_BOARD_NOTE_TOOL_NAME,
  READ_BOARD_NOTES_TOOL_NAME,
  RUNNABLE_DISPATCH_AGENT_IDS,
  summarizeUsage,
  type AgentDispatchHostLike,
  type KswarmDriverEvent,
  type KswarmDriverLike,
  type KswarmDriverRunInput,
  type KswarmSteerFn,
} from '../server/agent-dispatch';
import {
  buildKswarmCoordinatorPrompt,
  buildKswarmUsageMessage,
  extractBoardMentions,
  formatSwarmTimestamp,
  KSWARM_COMMAND_NAME,
  KSWARM_HOST_COMMAND,
  mergeSwarmWorkerPool,
  parseKswarmCommand,
  parseSwarmTimestamp,
  summarizeSwarmTaskTitle,
} from '../server/swarm-command';

const tmpDirs: string[] = [];

function makeTmpDir(prefix = 'kitsune-kswarm-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

describe('parseKswarmCommand', () => {
  it('matches lowercase and mixed-case /kswarm with arguments, bare, and multiline goals', () => {
    expect(parseKswarmCommand('/kswarm fix login bug')).toEqual({
      matched: true,
      argument: 'fix login bug',
    });
    expect(parseKswarmCommand('/Kswarm   refactor auth')).toEqual({
      matched: true,
      argument: 'refactor auth',
    });
    expect(parseKswarmCommand('/KSWARM\nline 1\nline 2')).toEqual({
      matched: true,
      argument: 'line 1\nline 2',
    });
    expect(parseKswarmCommand('/kswarm')).toEqual({
      matched: true,
      argument: '',
    });
    expect(parseKswarmCommand('/kswarm   ')).toEqual({
      matched: true,
      argument: '',
    });
    expect(parseKswarmCommand('  /kswarm trimmed start')).toEqual({
      matched: true,
      argument: 'trimmed start',
    });
  });

  it('does not match /swarm, /kswarming, or mid-sentence text', () => {
    expect(parseKswarmCommand('/swarm do something')).toEqual({ matched: false });
    expect(parseKswarmCommand('/kswarming test')).toEqual({ matched: false });
    expect(parseKswarmCommand('please run /kswarm later')).toEqual({ matched: false });
    expect(parseKswarmCommand('hello world')).toEqual({ matched: false });
    expect(parseKswarmCommand('')).toEqual({ matched: false });
  });
});

describe('mergeSwarmWorkerPool', () => {
  const runnableIds = new Set<string>(['claude', 'codex', 'kimi', 'qwen', 'dsh']);

  it('preserves configured enabled targets first, auto-appends signed-in CLIs, excludes uninstalled/unsigned/non-runnable, avoids alias collisions, and includes brain self-shard', () => {
    const configuredTargets: DispatchTargetConfig[] = [
      {
        id: 'cfg-coder',
        alias: 'codex',
        agent: 'claude',
        model: 'claude-sonnet-4',
        effort: 'high',
        roleNote: 'configured primary coder',
        roleTemplate: 'coder',
        verifyCommand: 'npm test',
        permissionCap: 'workspace-edit',
        isolateWorktree: true,
        enabled: true,
      },
      {
        id: 'cfg-disabled',
        alias: 'disabled-kimi',
        agent: 'kimi',
        model: null,
        effort: null,
        roleNote: 'disabled',
        enabled: false,
      },
      {
        id: 'cfg-invalid',
        alias: 'bad',
        agent: 'gemini',
        model: null,
        effort: null,
        roleNote: 'not runnable',
        enabled: true,
      },
    ];

    const availableAgents: DispatchAgentOption[] = [
      {
        id: 'claude',
        label: 'Claude',
        installed: true,
        signedIn: true,
        runnable: true,
        currentPermissionTier: 'workspace-edit',
      },
      {
        id: 'codex',
        label: 'Codex',
        installed: true,
        signedIn: true,
        runnable: true,
        currentPermissionTier: 'workspace-edit',
      },
      {
        id: 'kimi',
        label: 'Kimi',
        installed: true,
        signedIn: false,
        runnable: true,
        currentPermissionTier: 'ask',
      },
      {
        id: 'qwen',
        label: 'Qwen',
        installed: false,
        signedIn: true,
        runnable: true,
        currentPermissionTier: 'ask',
      },
      {
        id: 'gemini',
        label: 'Gemini',
        installed: true,
        signedIn: true,
        runnable: false,
        currentPermissionTier: 'ask',
      },
      {
        id: 'dsh',
        label: 'DSH',
        installed: true,
        signedIn: false,
        runnable: true,
        currentPermissionTier: 'ask',
      },
    ];

    const pool = mergeSwarmWorkerPool({
      brainAgent: 'dsh',
      configuredTargets,
      availableAgents,
      runnableIds,
    });

    // Priority 1: configured enabled target preserved verbatim
    expect(pool[0]).toEqual(configuredTargets[0]);

    // Auto-discovered codex gets disambiguated alias because configured target owns "codex"
    const autoCodex = pool.find((t) => t.id === 'kswarm-auto-codex');
    expect(autoCodex).toBeDefined();
    expect(autoCodex?.alias).toBe('codex-auto');
    expect(autoCodex?.agent).toBe('codex');
    expect(autoCodex?.roleNote).toBe('auto-discovered installed CLI worker');
    expect(autoCodex?.roleTemplate).toBe('general');

    // Brain CLI itself (dsh) is included even when signedIn === false (already running)
    const autoDsh = pool.find((t) => t.id === 'kswarm-auto-dsh');
    expect(autoDsh).toBeDefined();
    expect(autoDsh?.alias).toBe('dsh');

    // claude already covered by configured target, kimi unsigned non-brain, qwen uninstalled, gemini non-runnable
    expect(pool.some((t) => t.id === 'kswarm-auto-claude')).toBe(false);
    expect(pool.some((t) => t.agent === 'kimi')).toBe(false);
    expect(pool.some((t) => t.agent === 'qwen')).toBe(false);
    expect(pool.some((t) => t.agent === 'gemini')).toBe(false);

    // Unique case-insensitive aliases
    const lowerAliases = pool.map((t) => t.alias.toLowerCase());
    expect(new Set(lowerAliases).size).toBe(lowerAliases.length);
  });

  it('builds bilingual usage message and coordinator playbook with goal and worker pool', () => {
    const pool: DispatchTargetConfig[] = [
      {
        id: 'kswarm-auto-codex',
        alias: 'codex',
        agent: 'codex',
        model: null,
        effort: null,
        roleNote: 'auto-discovered installed CLI worker',
        enabled: true,
        roleTemplate: 'general',
      },
    ];
    const usage = buildKswarmUsageMessage(pool);
    expect(usage).toContain('/kswarm');
    expect(usage).toContain('codex');
    expect(usage).toContain('/swarm');

    const prompt = buildKswarmCoordinatorPrompt({
      goal: 'Ship feature X with tests',
      brainAgent: 'claude',
      pool,
      maxConcurrency: 3,
    });
    expect(prompt).toContain('maxConcurrency="3"');
    expect(prompt).toContain('dispatch_agent');
    expect(prompt).toContain('fresh: true');
    expect(prompt).toContain('post_board_note');
    expect(prompt).toContain('verify-audit');
    expect(prompt).toContain('concise actionable title line');
    expect(prompt).toContain('[done]');
    expect(prompt).toContain('mid-swarm user steers');
    expect(prompt).toContain('steer_dispatched_worker');
    expect(prompt).toContain('<kswarm-goal>\nShip feature X with tests\n</kswarm-goal>');
    expect(prompt).toContain('source="auto"');
  });

  it('strips role preambles in summarizeSwarmTaskTitle and round-trips AGY timestamps', () => {
    expect(
      summarizeSwarmTaskTitle('你是 Kitsune 项目的只读代码审查员。工作目录：D:\\foo\n排查 verify-gate 失败根因'),
    ).toBe('排查 verify-gate 失败根因');
    expect(
      summarizeSwarmTaskTitle('You are a read-only auditor. Working dir: /repo\nAudit graph cycle handling'),
    ).toBe('Audit graph cycle handling');

    const fixed = new Date(2026, 11, 21, 10, 5, 9).getTime();
    const formatted = formatSwarmTimestamp(fixed);
    expect(formatted).toBe('2026-12-21 10:05:09');
    expect(parseSwarmTimestamp(formatted)).toBe(fixed);
    expect(parseSwarmTimestamp('not-a-timestamp')).toBeUndefined();
  });
});

describe('extractBoardMentions', () => {
  it('extracts lowercase unique aliases, detects @all, and ignores emails and scoped packages', () => {
    expect(extractBoardMentions('Hi @Coder and @CODER, cc @reviewer-2 and @all!')).toEqual({
      toAliases: ['coder', 'reviewer-2'],
      all: true,
    });
    const emailAddr = ['user', 'example.invalid'].join('@');
    expect(extractBoardMentions(`Email ${emailAddr} or check @types/node`)).toEqual({
      toAliases: [],
      all: false,
    });
    expect(extractBoardMentions('请 @qwen 跟进，参考 #1，完了通知 @claude。')).toEqual({
      toAliases: ['qwen', 'claude'],
      all: false,
    });
  });
});

describe('DispatchBlackboard JSONL persistence', () => {
  it('persists notes across reload, survives malformed lines, populates @alias metadata, and compacts on clear', () => {
    const homeDir = makeTmpDir('kitsune-board-jsonl-');
    const boardPath = path.join(homeDir, 'agent-dispatch-board.jsonl');
    const board1 = new DispatchBlackboard({ homeDir });

    const n1 = board1.postNote({
      parentSessionKey: 'claude:p1',
      author: 'coordinator',
      kind: 'decision',
      text: `Assign @Codex to server and notify @all once #1 passes (${['owner', 'example.invalid'].join('@')})`,
      files: ['server/a.ts'],
    });
    expect(n1.seq).toBe(1);
    expect(n1.toAliases).toEqual(['codex']);
    expect(n1.all).toBe(true);

    board1.postNote({
      parentSessionKey: 'claude:p2',
      author: 'coordinator',
      kind: 'note',
      text: 'Other session note for @kimi',
    });

    // Inject malformed JSONL line to verify resilience
    fs.appendFileSync(boardPath, '{not valid json\n\n{"seq": 9}\n', 'utf8');

    const board2 = new DispatchBlackboard({ homeDir });
    const p1Notes = board2.readNotes('claude:p1');
    expect(p1Notes).toHaveLength(1);
    expect(p1Notes[0].text).toContain('@Codex');
    expect(p1Notes[0].toAliases).toEqual(['codex']);
    expect(p1Notes[0].all).toBe(true);
    expect(p1Notes[0].files).toEqual(['server/a.ts']);

    const n2 = board2.postNote({
      parentSessionKey: 'claude:p1',
      author: 'codex',
      kind: 'note',
      text: 'Done with #1',
    });
    expect(n2.seq).toBe(2);

    // Clear p1 compacts JSONL file so p1 does not reappear after reload while p2 remains
    board2.clear('claude:p1');
    const board3 = new DispatchBlackboard({ homeDir });
    expect(board3.readNotes('claude:p1')).toEqual([]);
    expect(board3.readNotes('claude:p2')).toHaveLength(1);
    expect(fs.readFileSync(boardPath, 'utf8')).not.toContain('claude:p1');
    expect(fs.readFileSync(boardPath, 'utf8')).not.toContain('{not valid json');
  });
});

describe('createAgentDispatchService /kswarm lifecycle', () => {
  function makeHost(opts?: {
    withCards?: boolean;
    onPrompt?: AgentDispatchHostLike['prompt'];
  }) {
    const workdir = makeTmpDir('kitsune-kswarm-wd-');
    const promptCalls: Array<{ req: Record<string, unknown>; opts?: { presetSessionId?: string } }> = [];
    let taskSeq = 0;

    const host: AgentDispatchHostLike = {
      workdir,
      agentCards: opts?.withCards === false
        ? []
        : [
            { id: 'claude', label: 'Claude', installed: true },
            { id: 'codex', label: 'Codex', installed: true },
            { id: 'qwen', label: 'Qwen', installed: true },
          ],
      cliRows: async () => [
        { id: 'claude', label: 'Claude', installed: true },
        { id: 'codex', label: 'Codex', installed: true },
        { id: 'qwen', label: 'Qwen', installed: true },
      ],
      accountPool: (agent) => (agent === 'qwen' ? [] : [{ id: `${agent}-acct` }]),
      prompt: async (req, pOpts) => {
        promptCalls.push({ req, opts: pOpts });
        if (opts?.onPrompt) return opts.onPrompt(req, pOpts);
        const id = pOpts?.presetSessionId ?? `w-${++taskSeq}`;
        return { sessionKey: `${String(req.agent)}:${id}`, taskId: `task-${++taskSeq}` };
      },
      workdirForSession: async () => workdir,
      syncWorkdirForSession: () => workdir,
      snapshotFor: () => null,
      stopSession: () => {},
      onTurnSettled: () => () => {},
      onSession: () => () => {},
    };

    return { host, workdir, promptCalls };
  }

  it('exposes /kswarm host command for all 12 runnable CLIs and keeps unknown CLIs empty', () => {
    const homeDir = makeTmpDir('kitsune-kswarm-home-');
    const { host } = makeHost();
    const service = createAgentDispatchService({ host, homeDir, registerGlobalBridge: false });
    try {
      expect(RUNNABLE_DISPATCH_AGENT_IDS).toHaveLength(12);
      for (const id of RUNNABLE_DISPATCH_AGENT_IDS) {
        expect(service.getHostCommands(id)).toEqual([KSWARM_HOST_COMMAND]);
        expect(service.getHostCommands(id)[0].name).toBe(KSWARM_COMMAND_NAME);
      }
      expect(service.getHostCommands('antigravity')).toEqual([KSWARM_HOST_COMMAND]);
      expect(service.getHostCommands('dsh')).toEqual([KSWARM_HOST_COMMAND]);
      expect(service.getHostCommands('kimi')).toEqual([KSWARM_HOST_COMMAND]);
      expect(service.getHostCommands('qwen')).toEqual([KSWARM_HOST_COMMAND]);
      expect(service.getHostCommands('gemini')).toEqual([]);
      expect(service.getHostCommands('unknown-cli')).toEqual([]);
    } finally {
      service.dispose();
    }
  });

  it('keeps zero overhead on normal sessions and ignores /swarm', async () => {
    const homeDir = makeTmpDir('kitsune-kswarm-normal-');
    const { host } = makeHost();
    const service = createAgentDispatchService({ host, homeDir, registerGlobalBridge: false });
    try {
      expect(service.getMcpSignature('claude', 'claude:s-normal')).toBe('0');
      expect(service.getTools('claude:s-normal')).toEqual([]);
      expect(service.getPolicyPrompt('claude', 'claude:s-normal', true)).toEqual({
        system: '',
        prefix: '',
      });
      expect(await service.expandSwarmPrompt('antigravity', 'antigravity:a1', '/swarm native task')).toEqual({
        handled: false,
      });
      expect(await service.expandSwarmPrompt('claude', 'claude:s-normal', 'normal question')).toEqual({
        handled: false,
      });
      expect(service.getMcpSignature('claude', 'claude:s-normal')).toBe('0');
    } finally {
      service.dispose();
    }
  });

  it('activates /kswarm even when dispatch enabled=false, dispatches auto-discovered CLI, enforces anti-recursion, and cleans up on delete', async () => {
    const homeDir = makeTmpDir('kitsune-kswarm-lifecycle-');
    const { host, promptCalls } = makeHost();
    const service = createAgentDispatchService({ host, homeDir, registerGlobalBridge: false });
    try {
      const parentKey = 'claude:p-swarm';

      // Bare /kswarm returns usage hint without activating session
      const bare = await service.expandSwarmPrompt('claude', parentKey, '/kswarm');
      expect(bare.handled).toBe(true);
      expect(bare.error).toContain('/kswarm');
      expect(bare.error).toContain('codex');
      expect(service.getMcpSignature('claude', parentKey)).toBe('0');

      // /kswarm <goal> activates session even though cliCfg.enabled === false
      const expanded = await service.expandSwarmPrompt('claude', parentKey, '/Kswarm fix tests in parallel');
      expect(expanded.handled).toBe(true);
      expect(expanded.activate).toBe(true);
      expect(expanded.prompt).toContain('<kswarm-goal>\nfix tests in parallel\n</kswarm-goal>');

      const sig = service.getMcpSignature('claude', parentKey);
      expect(sig).toMatch(/^1-[0-9a-f]{8}$/);
      expect(service.getMcpSignature('claude', 'p-swarm')).toBe(sig);

      const toolNames = service.getTools(parentKey).map((t) => t.name);
      expect(toolNames).toContain(DISPATCH_TOOL_NAME);
      expect(toolNames).toContain(POST_BOARD_NOTE_TOOL_NAME);
      expect(toolNames).toContain(READ_BOARD_NOTES_TOOL_NAME);

      const policy = service.getPolicyPrompt('claude', parentKey, true);
      expect(policy.system).toContain('alias="codex"');
      expect(policy.system).not.toContain('alias="qwen"');

      // Dispatch an auto-discovered signed-in CLI worker (codex)
      const dispatchRes = await service.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'codex', task: 'Run unit tests', taskId: 't-codex' },
        parentKey,
      );
      expect(dispatchRes.ok).toBe(true);
      const parsedDispatch = JSON.parse(dispatchRes.message) as {
        status: string;
        workerSessionKey: string;
        agent: string;
      };
      expect(parsedDispatch.status).toBe('dispatched');
      expect(parsedDispatch.agent).toBe('codex');
      expect(promptCalls).toHaveLength(1);
      expect(promptCalls[0].req.agent).toBe('codex');

      // Anti-recursion: delegated worker cannot call /kswarm or dispatch_agent
      const workerKey = parsedDispatch.workerSessionKey;
      const workerSwarm = await service.expandSwarmPrompt('codex', workerKey, '/kswarm nested');
      expect(workerSwarm.handled).toBe(true);
      expect(workerSwarm.error).toContain('recursively');

      // Worker can post to persistent blackboard with @alias mention
      const postRes = await service.callTool(
        POST_BOARD_NOTE_TOOL_NAME,
        { kind: 'note', text: 'Ping @claude finished #1' },
        workerKey,
      );
      expect(postRes.ok).toBe(true);
      const boardFile = path.join(homeDir, 'agent-dispatch-board.jsonl');
      expect(fs.existsSync(boardFile)).toBe(true);
      expect(fs.readFileSync(boardFile, 'utf8')).toContain('"toAliases":["claude"]');

      // Session deletion cleans up swarmSessions and reverts MCP signature to '0'
      service.onSessionDeleted(parentKey);
      expect(service.getMcpSignature('claude', parentKey)).toBe('0');
      expect(service.getTools(parentKey)).toEqual([]);
      expect(fs.readFileSync(boardFile, 'utf8')).not.toContain(parentKey);
    } finally {
      service.dispose();
    }
  });

  it('supports Turn-1 activation when sessionKey is unknown at expandSwarmPrompt time and cold cliRows fallback', async () => {
    const homeDir = makeTmpDir('kitsune-kswarm-turn1-');
    const { host } = makeHost({ withCards: false });
    const service = createAgentDispatchService({ host, homeDir, registerGlobalBridge: false });
    try {
      const expanded = await service.expandSwarmPrompt('claude', null, '/kswarm bootstrap');
      expect(expanded.handled).toBe(true);
      expect(expanded.activate).toBe(true);
      expect(expanded.prompt).toContain('alias="codex"');

      // Before activateSwarmSession, brand-new session is inactive
      expect(service.getMcpSignature('claude', 'claude:new-1')).toBe('0');

      // Once Turn-1 sessionKey is created, hook activates it
      service.activateSwarmSession('claude:new-1');
      expect(service.getMcpSignature('claude', 'claude:new-1')).toMatch(/^1-[0-9a-f]{8}$/);
      expect(service.getTools('claude:new-1').map((t) => t.name)).toContain(DISPATCH_TOOL_NAME);

      const prog = service.getLiveProgress('claude:new-1');
      expect(prog.isSwarm).toBe(true);
      expect(prog.swarmId).toBeTruthy();
    } finally {
      service.dispose();
    }
  });

  it('persists AGY-schema kswarm store, hides ephemeral workers in oneShotSessions, skips noteSpawnedPrompt & persistWorkersToDisk, cleans up on settle, and caps recentTools at 8', async () => {
    const homeDir = makeTmpDir('kitsune-kswarm-agy-store-');
    const workdir = makeTmpDir('kitsune-kswarm-agy-wd-');
    const oneShotSessions = new Set<string>();
    const oneShotAtPrompt = new Map<string, boolean>();
    const spawnedCalls: Record<string, unknown>[] = [];
    const deletedKeys: string[] = [];
    const pushedParents: string[] = [];
    const promptCalls: Array<{ req: Record<string, unknown>; opts?: { presetSessionId?: string } }> = [];
    const settleListeners = new Set<(sessionKey: string, taskId: string | null, failure: unknown) => void>();
    const snapshots = new Map<string, Record<string, unknown>>();
    const lastSettledByKey = new Map<string, Record<string, unknown>>();
    let seq = 0;

    const host: AgentDispatchHostLike = {
      workdir,
      oneShotSessions,
      lastSettledByKey: lastSettledByKey as unknown as AgentDispatchHostLike['lastSettledByKey'],
      agentCards: [
        { id: 'claude', label: 'Claude', installed: true },
        { id: 'codex', label: 'Codex', installed: true },
      ],
      accountPool: () => [{ id: 'acct-1' }],
      prompt: async (req, pOpts) => {
        promptCalls.push({ req, opts: pOpts });
        const agent = String(req.agent);
        const sid = pOpts?.presetSessionId ?? `w-${++seq}`;
        const sk = `${agent}:${sid}`;
        const tid = `task-${++seq}`;
        oneShotAtPrompt.set(sk, oneShotSessions.has(sk));
        const tenTools = Array.from({ length: 10 }, (_, idx) => ({
          id: `tc-${idx + 1}`,
          name: `Tool${idx + 1}`,
          status: idx === 9 ? 'running' : 'done',
          summary: `step ${idx + 1}`,
        }));
        snapshots.set(sk, {
          phase: 'streaming',
          taskId: tid,
          toolCalls: tenTools,
          text: `working on ${tid}`,
          usage: { totalTokens: 1234 },
        });
        return { sessionKey: sk, taskId: tid };
      },
      noteSpawnedPrompt: async (req) => {
        spawnedCalls.push(req);
      },
      deleteSession: async (sk) => {
        deletedKeys.push(sk);
        service.onSessionDeleted(sk);
      },
      pushKswarmSnapshot: (sk) => {
        pushedParents.push(sk);
      },
      workdirForSession: async () => workdir,
      syncWorkdirForSession: () => workdir,
      snapshotFor: (sk) => {
        const snap = snapshots.get(sk);
        return snap ? { snapshot: snap as never } : null;
      },
      stopSession: () => {},
      onTurnSettled: (cb) => {
        settleListeners.add(cb);
        return () => settleListeners.delete(cb);
      },
      onSession: () => () => {},
    };

    const service = createAgentDispatchService({ host, homeDir, registerGlobalBridge: false });
    const parentKey = 'claude:p-agy';
    const parentTaskId = 'parent-turn-1';
    snapshots.set(parentKey, { phase: 'streaming', taskId: parentTaskId, startedAt: Date.now() });

    try {
      // Non-kswarm session does NOT carry isSwarm
      expect(service.getLiveProgress('claude:ordinary').isSwarm).toBeUndefined();

      const expanded = await service.expandSwarmPrompt(
        'claude',
        parentKey,
        '/kswarm Audit verification gates and board flow',
      );
      expect(expanded.handled).toBe(true);

      const progActive = service.getLiveProgress(parentKey);
      expect(progActive.isSwarm).toBe(true);
      const swarmId = progActive.swarmId!;
      expect(swarmId).toBeTruthy();

      const dispatchRes = await service.callTool(
        DISPATCH_TOOL_NAME,
        {
          target: 'codex',
          taskId: 'verify-audit',
          task: '你是 Kitsune 项目的只读审查员。工作目录：D:\\foo\n检查 verify-gate 并汇报结论',
        },
        parentKey,
      );
      expect(dispatchRes.ok).toBe(true);
      const { workerSessionKey, taskId } = JSON.parse(dispatchRes.message) as {
        workerSessionKey: string;
        taskId: string;
      };

      // Hidden in oneShotSessions BEFORE host.prompt + background: true + no naming + no noteSpawnedPrompt
      expect(oneShotAtPrompt.get(workerSessionKey)).toBe(true);
      expect(oneShotSessions.has(workerSessionKey)).toBe(true);
      expect(promptCalls[0].req.background).toBe(true);
      expect(promptCalls[0].req.naming).toBeUndefined();
      expect(spawnedCalls).toHaveLength(0);
      expect(pushedParents).toContain(parentKey);

      // Ephemeral worker is NEVER persisted to agent-dispatch-workers.json
      const workersFile = path.join(homeDir, 'agent-dispatch-workers.json');
      if (fs.existsSync(workersFile)) {
        expect(fs.readFileSync(workersFile, 'utf8')).not.toContain(workerSessionKey);
      }

      // Ephemeral worker in oneShotSessions still gets ONLY blackboard tools (anti-recursion airtight)
      expect(service.getTools(workerSessionKey).map((t) => t.name).sort()).toEqual([
        POST_BOARD_NOTE_TOOL_NAME,
        READ_BOARD_NOTES_TOOL_NAME,
      ]);

      // summarizeLiveTools raises recentTools cap from 4 to 8
      const liveProg = service.getLiveProgress(parentKey);
      const workerProg = liveProg.workers.find((w) => w.workerSessionKey === workerSessionKey);
      expect(workerProg?.recentTools).toHaveLength(8);
      expect(workerProg?.recentTools[0].name).toBe('Tool3');
      expect(workerProg?.recentTools[7].name).toBe('Tool10');

      // Worker posts a board note (mirrored into AGY board.jsonl using member alias)
      const noteRes = await service.callTool(
        POST_BOARD_NOTE_TOOL_NAME,
        { kind: 'note', text: 'Found root cause, cc @coordinator #1' },
        workerSessionKey,
      );
      expect(noteRes.ok).toBe(true);

      // Verify live subAgents emission shape (exact Nbt / gSe contract)
      const liveSubs = service.getKswarmSubAgents(parentKey, { taskId: parentTaskId });
      expect(liveSubs).toHaveLength(1);
      expect(liveSubs![0]).toMatchObject({
        id: `kswarm:${swarmId}:verify-audit`,
        kind: 'kswarm',
        description: 'verify-audit',
        status: 'running',
        swarm: {
          id: swarmId,
          member: 'verify-audit',
          waiting: false,
          done: false,
        },
      });
      expect(liveSubs![0].tools).toHaveLength(10);

      // Settle worker cleanly
      const settledSnap = {
        phase: 'done',
        taskId,
        toolCalls: (snapshots.get(workerSessionKey)?.toolCalls as unknown[]).slice(0, 8),
        text: 'Root cause identified in verify-gate quoting.',
        usage: { totalTokens: 2048 },
      };
      snapshots.set(workerSessionKey, settledSnap);
      lastSettledByKey.set(workerSessionKey, settledSnap);
      for (const cb of settleListeners) cb(workerSessionKey, taskId, null);

      await new Promise((resolve) => setTimeout(resolve, 60));

      // Ephemeral worker cleaned up via deleteSession & removed from oneShotSessions after snapshot
      expect(deletedKeys).toContain(workerSessionKey);
      expect(oneShotSessions.has(workerSessionKey)).toBe(false);

      // Check AGY-schema files on disk under <homeDir>/kswarms/<safeParentKey>/<swarmId>/
      const kswarmsRoot = path.join(homeDir, 'kswarms');
      const safeParents = fs.readdirSync(kswarmsRoot);
      expect(safeParents).toHaveLength(1);
      const runDir = path.join(kswarmsRoot, safeParents[0], swarmId);
      const swarmJson = JSON.parse(fs.readFileSync(path.join(runDir, 'swarm.json'), 'utf8')) as Record<string, unknown>;
      expect(swarmJson).toMatchObject({
        version: 1,
        backend: 'local',
        swarm_id: swarmId,
        parent_session_key: parentKey,
        trigger_task_id: parentTaskId,
      });

      const membersJson = JSON.parse(fs.readFileSync(path.join(runDir, 'members.json'), 'utf8')) as {
        title: string;
        members: Record<string, Record<string, unknown>>;
      };
      expect(membersJson.members.coordinator.role).toBe('coordinator');
      expect(membersJson.members['verify-audit']).toMatchObject({
        conversation_id: workerSessionKey,
        role: 'worker',
        desired_state: 'WAITING',
        phase: 'WAITING',
        wake_mode: 'mentions',
        agent: 'codex',
        workspace_mode: 'inherit',
        killed: false,
      });

      const planJson = JSON.parse(fs.readFileSync(path.join(runDir, 'plan.json'), 'utf8')) as {
        goal: { title: string; line: string | null };
        tasks: Record<string, string>;
        threads: Array<{ id: string; tasks: string[] }>;
      };
      expect(planJson.tasks['verify-audit']).toBe('检查 verify-gate 并汇报结论');
      expect(planJson.threads.some((t) => t.tasks.includes('verify-audit'))).toBe(true);

      const logLines = fs.readFileSync(path.join(runDir, 'logs', 'verify-audit.jsonl'), 'utf8').trim().split('\n');
      expect(logLines.length).toBeGreaterThanOrEqual(2);
      const settledLog = JSON.parse(logLines[logLines.length - 1]) as Record<string, unknown>;
      expect(settledLog).toMatchObject({
        event: 'settled',
        status: 'done',
        done: true,
        total_tokens: 2048,
      });

      // readKswarmBoard exact mas payload shape + incremental afterSeq
      const board = service.readKswarmBoard(parentKey, swarmId, 0);
      expect(board).not.toBeNull();
      expect(board!.truncated).toBe(false);
      expect(board!.members).toEqual([{ name: 'verify-audit', killed: false, helper: false }]);
      expect(board!.posts.length).toBe(3); // brief + worker board note + [done]
      expect(board!.posts[0]).toMatchObject({ seq: 1, agent: 'coordinator', brief: true });
      expect(board!.posts[0].at).toBeTypeOf('number');
      expect(board!.posts[1]).toMatchObject({ seq: 2, agent: 'verify-audit' });
      expect(board!.posts[2].text).toContain('[done]');
      expect(service.readKswarmBoard(parentKey, swarmId, 2)?.posts.map((p) => p.seq)).toEqual([3]);

      // decorateHistoryTurns appends subAgents + segments without mutating input
      const rawTurns = [{ taskId: parentTaskId, startedAt: Date.now() - 1000, segments: [] }];
      const decorated = service.decorateHistoryTurns(parentKey, rawTurns) as Array<Record<string, unknown>>;
      expect(rawTurns[0]).not.toHaveProperty('subAgents');
      expect(decorated[0].subAgents).toHaveLength(1);
      expect((decorated[0].subAgents as Array<Record<string, unknown>>)[0]).toMatchObject({
        id: `kswarm:${swarmId}:verify-audit`,
        kind: 'kswarm',
        status: 'done',
        totalTokens: 2048,
        swarm: { id: swarmId, member: 'verify-audit', done: true },
      });
      expect(decorated[0].segments).toEqual([{ kind: 'agents', ids: [`kswarm:${swarmId}:verify-audit`] }]);
    } finally {
      service.dispose();
    }

    // Reload service from disk and verify isSwarm, swarmId, board & history survive restart!
    const reloaded = createAgentDispatchService({ host, homeDir, registerGlobalBridge: false });
    try {
      const rp = reloaded.getLiveProgress(parentKey);
      expect(rp.isSwarm).toBe(true);
      expect(rp.swarmId).toBeTruthy();
      expect(reloaded.readKswarmBoard(parentKey, rp.swarmId!, 0)?.posts.length).toBe(3);
      const dec = reloaded.decorateHistoryTurns(parentKey, [{ taskId: parentTaskId }]) as Array<Record<string, unknown>>;
      expect(dec[0].subAgents).toHaveLength(1);
    } finally {
      reloaded.dispose();
    }
  });

  it('fixes DAG bugs: rejects duplicate active taskId, cascades stopped to blocked dependents, and keeps downstream blocked on failed verifyCommand', async () => {
    const graph = new DispatchTaskGraph();
    const p = 'claude:dag-fixes';
    graph.addTask({ parentSessionKey: p, taskId: 'step-a', targetAlias: 'codex', task: 'Step A' });
    graph.markRunning(p, 'step-a', 'codex:w-a');
    expect(() =>
      graph.addTask({ parentSessionKey: p, taskId: 'step-a', targetAlias: 'codex', task: 'Overwrite' }),
    ).toThrow(/already exists with active status "running"/);

    graph.addTask({
      parentSessionKey: p,
      taskId: 'step-b',
      targetAlias: 'claude',
      task: 'Step B',
      dependsOn: ['step-a'],
    });
    graph.addTask({
      parentSessionKey: p,
      taskId: 'step-c',
      targetAlias: 'claude',
      task: 'Step C',
      dependsOn: ['step-b'],
    });
    expect(graph.getTask(p, 'step-b')?.status).toBe('blocked');
    expect(graph.getTask(p, 'step-c')?.status).toBe('blocked');

    // Stopping step-a cascades `stopped` transitively to step-b and step-c.
    graph.markSettled(p, 'step-a', { status: 'stopped', error: 'Cancelled' });
    expect(graph.getTask(p, 'step-b')?.status).toBe('stopped');
    expect(graph.getTask(p, 'step-c')?.status).toBe('stopped');
    expect(graph.getReadyTasks(p)).toEqual([]);

    // Re-adding after terminal `stopped` is permitted.
    expect(
      graph.addTask({ parentSessionKey: p, taskId: 'step-a', targetAlias: 'codex', task: 'Retry A' }).status,
    ).toBe('pending');

    // Integration: failed verifyCommand marks DAG task `failed` and does NOT unlock downstream.
    const homeDir = makeTmpDir('kitsune-dag-verify-fail-');
    const workdir = makeTmpDir('kitsune-dag-verify-wd-');
    const settleListeners = new Set<(sk: string, tid: string | null, failure: unknown) => void>();
    const snapshots = new Map<string, Record<string, unknown>>();
    const promptCalls: Array<{ req: Record<string, unknown> }> = [];
    let seq = 0;

    const host: AgentDispatchHostLike = {
      workdir,
      agentCards: [
        { id: 'claude', label: 'Claude', installed: true },
        { id: 'codex', label: 'Codex', installed: true },
      ],
      accountPool: () => [{ id: 'acct' }],
      prompt: async (req, pOpts) => {
        promptCalls.push({ req });
        const sk = `${String(req.agent)}:${pOpts?.presetSessionId ?? `w-${++seq}`}`;
        const tid = `t-${++seq}`;
        snapshots.set(sk, { phase: 'streaming', taskId: tid });
        return { sessionKey: sk, taskId: tid };
      },
      workdirForSession: async () => workdir,
      syncWorkdirForSession: () => workdir,
      snapshotFor: (sk) => (snapshots.get(sk) ? { snapshot: snapshots.get(sk) as never } : null),
      stopSession: () => {},
      onTurnSettled: (cb) => {
        settleListeners.add(cb);
        return () => settleListeners.delete(cb);
      },
      onSession: () => () => {},
    };

    const svc = createAgentDispatchService({ host, homeDir, registerGlobalBridge: false });
    try {
      const parentKey = 'claude:p-verify-dag';
      await svc.expandSwarmPrompt('claude', parentKey, '/kswarm Verify gate DAG test');
      const d1 = await svc.callTool(
        DISPATCH_TOOL_NAME,
        {
          target: 'codex',
          taskId: 'build-step',
          task: 'Build step with failing verify',
          verifyCommand: 'node -e "process.exit(3)"',
        },
        parentKey,
      );
      const { workerSessionKey, taskId } = JSON.parse(d1.message) as {
        workerSessionKey: string;
        taskId: string;
      };
      const d2 = await svc.callTool(
        DISPATCH_TOOL_NAME,
        {
          target: 'claude',
          taskId: 'deploy-step',
          task: 'Deploy after build',
          dependsOn: ['build-step'],
        },
        parentKey,
      );
      expect(JSON.parse(d2.message).status).toBe('blocked');

      // Worker exits cleanly, but verifyCommand exits 3!
      snapshots.set(workerSessionKey, { phase: 'done', taskId, text: 'Looks done!' });
      for (const cb of settleListeners) cb(workerSessionKey, taskId, null);

      const waitEnd = Date.now() + 3000;
      while (Date.now() < waitEnd) {
        const b = svc.getMissionBoard(parentKey);
        if (b.tasks.find((t) => t.taskId === 'build-step')?.status === 'failed') break;
        await new Promise((r) => setTimeout(r, 30));
      }

      const board = svc.getMissionBoard(parentKey);
      expect(board.tasks.find((t) => t.taskId === 'build-step')?.status).toBe('failed');
      expect(board.tasks.find((t) => t.taskId === 'build-step')?.verifyResult?.status).toBe('failed');
      // Downstream MUST stay blocked (never launched!).
      expect(board.tasks.find((t) => t.taskId === 'deploy-step')?.status).toBe('blocked');
      expect(promptCalls.filter((c) => String(c.req.prompt).includes('Deploy after build'))).toHaveLength(0);
    } finally {
      svc.dispose();
    }
  });
});

describe('summarizeUsage consistent token accounting across all CLIs', () => {
  it('computes contextUsedTokens + turnOutputTokens instead of inflated Vibe sessionTokenTotal', () => {
    // Mistral Vibe: multi-step cumulative sessionTokenTotal=1.2M vs real context+turnOutput=45.2k
    expect(
      summarizeUsage({
        inputTokens: 12_000,
        outputTokens: 800,
        cachedInputTokens: 30_000,
        cachedInputIncluded: false,
        contextUsedTokens: 42_000,
        turnOutputTokens: 3_200,
        sessionTotals: { input: 1_180_000, output: 20_000, cachedInput: 900_000, cachedIncluded: true },
        sessionTokenTotal: 1_200_000,
      }),
    ).toMatchObject({
      totalTokens: 45_200,
    });

    // Claude (IB): contextUsedTokens + turnOutputTokens (no totalTokens field)
    expect(
      summarizeUsage({
        inputTokens: 1_200,
        outputTokens: 800,
        cachedInputTokens: 25_000,
        cachedInputIncluded: false,
        cacheWriteTokens: 3_000,
        contextUsedTokens: 29_200,
        turnOutputTokens: 1_500,
      }),
    ).toEqual({
      inputTokens: 1_200,
      outputTokens: 800,
      cachedInputTokens: 25_000,
      totalTokens: 30_700,
    });

    // Codex: cachedInputIncluded: true + contextUsedTokens + turnOutputTokens
    expect(
      summarizeUsage({
        inputTokens: 28_000,
        outputTokens: 900,
        cachedInputTokens: 22_000,
        cachedInputIncluded: true,
        contextUsedTokens: 28_000,
        turnOutputTokens: 1_200,
      }),
    ).toEqual({
      inputTokens: 28_000,
      outputTokens: 900,
      cachedInputTokens: 22_000,
      totalTokens: 29_200,
    });

    // DeepSeek (dsh): contextUsedTokens + turnOutputTokens
    expect(
      summarizeUsage({
        inputTokens: 15_000,
        outputTokens: 600,
        cachedInputTokens: 5_000,
        cachedInputIncluded: false,
        contextUsedTokens: 20_000,
        turnOutputTokens: 1_100,
      }),
    ).toEqual({
      inputTokens: 15_000,
      outputTokens: 600,
      cachedInputTokens: 5_000,
      totalTokens: 21_100,
    });
  });

  it('falls back cleanly when contextUsedTokens or context+output are absent', () => {
    // Missing contextUsedTokens, cachedInputIncluded false/omitted -> input + cached + cacheWrite + output
    expect(
      summarizeUsage({
        inputTokens: 1_000,
        cachedInputTokens: 4_000,
        cacheWriteTokens: 500,
        outputTokens: 300,
      }),
    ).toEqual({
      inputTokens: 1_000,
      cachedInputTokens: 4_000,
      outputTokens: 300,
      totalTokens: 5_800,
    });

    // Missing contextUsedTokens, cachedInputIncluded true -> does not double-count cached
    expect(
      summarizeUsage({
        inputTokens: 10_000,
        cachedInputTokens: 7_000,
        cachedInputIncluded: true,
        outputTokens: 400,
      }),
    ).toEqual({
      inputTokens: 10_000,
      cachedInputTokens: 7_000,
      outputTokens: 400,
      totalTokens: 10_400,
    });

    // Context + output both absent -> fallback to totalTokens / sessionTokenTotal
    expect(summarizeUsage({ totalTokens: 2048 })).toEqual({ totalTokens: 2048 });
    expect(summarizeUsage({ sessionTokenTotal: 900 })).toEqual({ totalTokens: 900 });
    expect(summarizeUsage(null)).toBeUndefined();
  });
});

describe('KSwarm universal in-flight turn-hold, mid-swarm steer, Wait-All synthesis & reconciliation', () => {
  function createHoldTestHarness() {
    const homeDir = makeTmpDir('kitsune-kswarm-hold-home-');
    const workdir = makeTmpDir('kitsune-kswarm-hold-wd-');
    const oneShotSessions = new Set<string>();
    const settleListeners = new Set<(sk: string, tid: string | null, failure: unknown) => void>();
    const snapshots = new Map<string, Record<string, unknown>>();
    const lastSettledByKey = new Map<string, Record<string, unknown>>();
    const parentPromptCalls: Record<string, unknown>[] = [];
    const workerPromptCalls: Record<string, unknown>[] = [];
    const stoppedKeys: string[] = [];
    const pushedParents: string[] = [];
    let seq = 0;

    const host: AgentDispatchHostLike = {
      workdir,
      oneShotSessions,
      lastSettledByKey: lastSettledByKey as unknown as AgentDispatchHostLike['lastSettledByKey'],
      agentCards: [
        { id: 'claude', label: 'Claude', installed: true },
        { id: 'codex', label: 'Codex', installed: true },
        { id: 'vibe', label: 'Vibe', installed: true },
      ],
      accountPool: () => [{ id: 'acct-1' }],
      prompt: async (req, pOpts) => {
        if (req.sessionKey && !pOpts?.presetSessionId && !req.agent) {
          parentPromptCalls.push(req);
          return { sessionKey: String(req.sessionKey), taskId: `parent-followup-${++seq}` };
        }
        workerPromptCalls.push(req);
        const agent = String(req.agent);
        const sid = pOpts?.presetSessionId ?? `w-${++seq}`;
        const sk = `${agent}:${sid}`;
        const tid = `wtask-${++seq}`;
        snapshots.set(sk, {
          phase: 'streaming',
          taskId: tid,
          toolCalls: [{ id: 'wt-1', name: 'Read', status: 'running', summary: 'inspecting' }],
          text: '',
          usage: { contextUsedTokens: 8000, turnOutputTokens: 200 },
        });
        return { sessionKey: sk, taskId: tid };
      },
      pushKswarmSnapshot: (sk) => {
        pushedParents.push(sk);
      },
      deleteSession: async (sk) => {
        service.onSessionDeleted(sk);
      },
      workdirForSession: async () => workdir,
      syncWorkdirForSession: () => workdir,
      snapshotFor: (sk) => (snapshots.get(sk) ? { snapshot: snapshots.get(sk) as never } : null),
      liveTaskId: (sk) => {
        const s = snapshots.get(sk);
        return s && s.phase === 'streaming' && typeof s.taskId === 'string' ? s.taskId : null;
      },
      stopSession: (sk) => {
        stoppedKeys.push(sk);
      },
      onTurnSettled: (cb) => {
        settleListeners.add(cb);
        return () => settleListeners.delete(cb);
      },
      onSession: () => () => {},
    };

    const service = createAgentDispatchService({ host, homeDir, registerGlobalBridge: false });

    const settleWorker = (
      workerKey: string,
      workerTaskId: string,
      opts?: { text?: string; error?: string; usage?: Record<string, unknown> },
    ) => {
      const settledSnap: Record<string, unknown> = {
        phase: 'done',
        taskId: workerTaskId,
        toolCalls: [{ id: 'wt-1', name: 'Read', status: 'done', summary: 'inspected' }],
        text: opts?.text ?? `Worker ${workerKey} finished cleanly.`,
        ...(opts?.error ? { error: opts.error } : {}),
        usage: opts?.usage ?? { contextUsedTokens: 12_000, turnOutputTokens: 500 },
      };
      snapshots.set(workerKey, settledSnap);
      lastSettledByKey.set(workerKey, settledSnap);
      for (const cb of settleListeners) {
        cb(workerKey, workerTaskId, opts?.error ? new Error(opts.error) : null);
      }
    };

    return {
      homeDir,
      workdir,
      host,
      service,
      snapshots,
      parentPromptCalls,
      workerPromptCalls,
      stoppedKeys,
      pushedParents,
      settleWorker,
    };
  }

  it('passes non-KSwarm sessions and delegated worker sessions straight through wrapKswarmDriver', async () => {
    const { service } = createHoldTestHarness();
    try {
      const baseDriver: KswarmDriverLike = {
        id: 'claude',
        run: async () => ({ ok: true, text: 'plain' }),
      };

      // Ordinary session -> exact identity pass-through (zero Proxy overhead)
      expect(service.isKswarmSession('claude:normal-1')).toBe(false);
      expect(service.hasKswarmHold('claude:normal-1')).toBe(false);
      expect(service.wrapKswarmDriver('claude:normal-1', 't-1', baseDriver)).toBe(baseDriver);

      // Activate KSwarm on parent, dispatch a worker, verify worker ALSO passes straight through
      const parentKey = 'claude:ks-pass';
      await service.expandSwarmPrompt('claude', parentKey, '/kswarm test pass-through');
      expect(service.isKswarmSession(parentKey)).toBe(true);
      const d = await service.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'codex', taskId: 'w1', task: 'Run check' },
        parentKey,
      );
      const { workerSessionKey } = JSON.parse(d.message) as { workerSessionKey: string };
      expect(service.isKswarmSession(workerSessionKey)).toBe(false);
      expect(service.wrapKswarmDriver(workerSessionKey, 't-w1', baseDriver)).toBe(baseDriver);
      expect(service.wrapKswarmDriver(parentKey, 't-p1', baseDriver)).not.toBe(baseDriver);
    } finally {
      service.dispose();
    }
  });

  it('holds in-flight across Wait-All batch, emits kernel subagent updates, supports mid-hold user steer, merges text/reasoning/usage, and namespaces colliding tool IDs', async () => {
    const {
      service,
      snapshots,
      parentPromptCalls,
      pushedParents,
      settleWorker,
    } = createHoldTestHarness();

    try {
      const parentKey = 'vibe:p-hold-1';
      const parentTaskId = 'turn-hold-1';
      snapshots.set(parentKey, { phase: 'streaming', taskId: parentTaskId, startedAt: Date.now() });
      await service.expandSwarmPrompt('vibe', parentKey, '/kswarm Audit backend and UI in parallel');

      const events: KswarmDriverEvent[] = [];
      const roundInputs: KswarmDriverRunInput[] = [];
      let registeredSteerFn: KswarmSteerFn | null = null;
      const dispatchedWorkers: Array<{ workerSessionKey: string; taskId: string }> = [];
      let roundNum = 0;

      // Simulates a CLI without native mid-round steer (like Vibe) — never calls roundCtx.registerSteer!
      const fakeDriver: KswarmDriverLike = {
        id: 'vibe',
        run: async (input, ctx) => {
          roundNum += 1;
          roundInputs.push({ ...input });

          if (roundNum === 1) {
            ctx.emit({ type: 'session', sessionId: 'vibe-native-sess-1' });
            ctx.emit({ type: 'reasoning', delta: 'Planning parallel split.' });
            ctx.emit({ type: 'reasoningDone' });
            ctx.emit({ type: 'text', delta: 'Dispatching worker-a and worker-b now.' });
            ctx.emit({ type: 'tool', call: { id: 'call-1', name: 'dispatch_agent', status: 'done' } });
            ctx.emit({
              type: 'usage',
              usage: {
                contextUsedTokens: 10_000,
                contextPercent: 5,
                contextWindowTokens: 200_000,
                turnOutputTokens: 120,
                turnTotals: { input: 10_000, output: 120, cachedInput: 0 },
                usageDeltaTokens: 10_120,
                modelMs: 1_100,
              },
            });
            ctx.emit({ type: 'textDone' });

            const d1 = await service.callTool(
              DISPATCH_TOOL_NAME,
              { target: 'codex', taskId: 'worker-a', task: 'Inspect backend' },
              parentKey,
            );
            const d2 = await service.callTool(
              DISPATCH_TOOL_NAME,
              { target: 'claude', taskId: 'worker-b', task: 'Inspect UI' },
              parentKey,
            );
            dispatchedWorkers.push(JSON.parse(d1.message), JSON.parse(d2.message));

            return {
              ok: true,
              text: 'Dispatching worker-a and worker-b now.',
              sessionId: 'vibe-native-sess-1',
              anchor: 'anc-1',
            };
          }

          if (roundNum === 2) {
            // Mid-hold user steer round!
            ctx.emit({ type: 'reasoning', delta: 'Handling user steer.' });
            ctx.emit({ type: 'text', delta: 'Understood, keeping workers focused on tests.' });
            // Colliding tool ID `call-1` MUST be namespaced to `r2:call-1`!
            ctx.emit({ type: 'tool', call: { id: 'call-1', name: 'post_board_note', status: 'running' } });
            ctx.emit({ type: 'tool', call: { id: 'call-1', name: 'post_board_note', status: 'done' } });
            ctx.emit({
              type: 'usage',
              usage: {
                contextUsedTokens: 14_000,
                contextPercent: 7,
                contextWindowTokens: 200_000,
                turnOutputTokens: 80,
                turnTotals: { input: 4_000, output: 80, cachedInput: 10_000 },
                usageDeltaTokens: 14_080,
                modelMs: 700,
              },
            });
            ctx.emit({ type: 'textDone' });
            return { ok: true, text: 'Understood, keeping workers focused on tests.', anchor: 'anc-2' };
          }

          // Round 3: Wait-All Synthesis round!
          ctx.emit({ type: 'reasoning', delta: 'Synthesizing both worker reports.' });
          ctx.emit({ type: 'text', delta: 'All workers completed cleanly. Final summary ready.' });
          ctx.emit({ type: 'tool', call: { id: 'call-1', name: 'read_board_notes', status: 'done' } });
          ctx.emit({
            type: 'usage',
            usage: {
              contextUsedTokens: 22_000,
              contextPercent: 11,
              contextWindowTokens: 200_000,
              turnOutputTokens: 300,
              turnTotals: { input: 8_000, output: 300, cachedInput: 14_000 },
              usageDeltaTokens: 22_300,
              modelMs: 2_200,
            },
          });
          ctx.emit({ type: 'textDone' });
          return {
            ok: true,
            text: 'All workers completed cleanly. Final summary ready.',
            sessionId: 'vibe-native-sess-1',
            anchor: 'anc-3',
          };
        },
      };

      const wrapped = service.wrapKswarmDriver(parentKey, parentTaskId, fakeDriver);
      const ac = new AbortController();
      const turnPromise = wrapped.run(
        {
          prompt: '/kswarm Audit backend and UI in parallel',
          sessionId: null,
          fork: { from: 'x' },
          rewind: { to: 'y' },
        },
        {
          signal: ac.signal,
          emit: (ev) => events.push(ev),
          registerSteer: (fn) => {
            registeredSteerFn = fn;
          },
        },
      );

      // Wait until Round 1 finishes and hold is active
      await new Promise((r) => setTimeout(r, 40));
      expect(roundNum).toBe(1);
      expect(service.hasKswarmHold(parentKey)).toBe(true);
      expect(registeredSteerFn).not.toBeNull();
      // Live hold owns active state -> getBackgroundJobsForParent skips KSwarm workers!
      expect(service.getBackgroundJobsForParent(parentKey)).toBeNull();
      // Direct kernel subagent events emitted (not pushKswarmSnapshot fallback!)
      expect(pushedParents).toHaveLength(0);
      expect(events.filter((e) => e.type === 'subagent').length).toBeGreaterThanOrEqual(2);
      // Premature textDone/reasoningDone suppressed while holding!
      expect(events.some((e) => e.type === 'textDone')).toBe(false);
      expect(events.some((e) => e.type === 'reasoningDone')).toBe(false);

      // Mid-hold user steer while both workers are still running!
      const steerStatus = await registeredSteerFn!('Focus on unit tests, no long reply needed.', [
        { name: 'note.txt' },
      ]);
      expect(steerStatus).toBe('queued');

      await new Promise((r) => setTimeout(r, 40));
      expect(roundNum).toBe(2);
      expect(roundInputs[1]).toMatchObject({
        prompt: 'Focus on unit tests, no long reply needed.',
        sessionId: 'vibe-native-sess-1',
        fork: null,
        rewind: null,
        attachments: [{ name: 'note.txt' }],
      });
      expect(events).toContainEqual({
        type: 'steerTaken',
        text: 'Focus on unit tests, no long reply needed.',
        round: true,
      });
      // Still holding because workers have not finished yet!
      expect(service.hasKswarmHold(parentKey)).toBe(true);
      expect(events.some((e) => e.type === 'textDone')).toBe(false);

      // Settle Worker 1 only -> Wait-All barrier MUST hold (Round 3 must NOT start yet!)
      settleWorker(dispatchedWorkers[0].workerSessionKey, dispatchedWorkers[0].taskId, {
        text: 'Backend audit passed.',
      });
      await new Promise((r) => setTimeout(r, 90));
      expect(roundNum).toBe(2);
      expect(service.hasKswarmHold(parentKey)).toBe(true);

      // Settle Worker 2 -> Wait-All opens -> Round 3 runs in the SAME turn!
      settleWorker(dispatchedWorkers[1].workerSessionKey, dispatchedWorkers[1].taskId, {
        text: 'UI audit passed.',
      });

      const finalRes = await turnPromise;
      expect(finalRes.ok).toBe(true);
      expect(roundNum).toBe(3);
      expect(service.hasKswarmHold(parentKey)).toBe(false);
      // Never spawned a separate parent turn via host.prompt!
      expect(parentPromptCalls).toHaveLength(0);

      // Round 3 received <kswarm-wakeup> containing BOTH workers' <dispatch-result> blocks!
      expect(roundInputs[2].prompt.startsWith('<kswarm-wakeup>\n')).toBe(true);
      expect(roundInputs[2].prompt).toContain('Backend audit passed.');
      expect(roundInputs[2].prompt).toContain('UI audit passed.');
      expect(roundInputs[2].sessionId).toBe('vibe-native-sess-1');
      expect(roundInputs[2].fork).toBeNull();
      expect(roundInputs[2].rewind).toBeNull();

      // Text & reasoning appended cleanly with `\n\n` across all 3 rounds
      expect(finalRes.text).toBe(
        'Dispatching worker-a and worker-b now.\n\nUnderstood, keeping workers focused on tests.\n\nAll workers completed cleanly. Final summary ready.',
      );
      expect(finalRes.reasoning).toBe(
        'Planning parallel split.\n\nHandling user steer.\n\nSynthesizing both worker reports.',
      );
      expect(finalRes.anchor).toBe('anc-3');
      expect(finalRes.sessionId).toBe('vibe-native-sess-1');
      expect(typeof finalRes.heldMs).toBe('number');
      expect(finalRes.heldMs!).toBeGreaterThanOrEqual(0);

      // Colliding tool IDs namespaced consistently across updates within each round
      const toolIds = events
        .filter((e) => e.type === 'tool')
        .map((e) => (e.call as { id: string }).id);
      expect(toolIds).toEqual(['call-1', 'r2:call-1', 'r2:call-1', 'r3:call-1']);

      // Usage merged cleanly: latest context*, summed turnOutputTokens/turnTotals/usageDeltaTokens/modelMs
      expect(finalRes.usage).toMatchObject({
        contextUsedTokens: 22_000,
        contextPercent: 11,
        contextWindowTokens: 200_000,
        turnOutputTokens: 500,
        turnTotals: { input: 22_000, output: 500, cachedInput: 24_000 },
        usageDeltaTokens: 46_500,
        modelMs: 4_000,
      });

      // Deferred textDone/reasoningDone emitted exactly once at final completion
      expect(events.filter((e) => e.type === 'textDone')).toHaveLength(1);
      expect(events.filter((e) => e.type === 'reasoningDone')).toHaveLength(1);
    } finally {
      service.dispose();
    }
  });

  it('supports Wave-2 continuation inside the same turn when Synthesis Round dispatches follow-up workers', async () => {
    const { service, snapshots, settleWorker } = createHoldTestHarness();
    try {
      const parentKey = 'claude:p-wave2';
      const parentTaskId = 'turn-wave2';
      snapshots.set(parentKey, { phase: 'streaming', taskId: parentTaskId, startedAt: Date.now() });
      await service.expandSwarmPrompt('claude', parentKey, '/kswarm Implement then verify');

      let wave1: { workerSessionKey: string; taskId: string } | null = null;
      let wave2: { workerSessionKey: string; taskId: string } | null = null;
      let round = 0;

      const driver: KswarmDriverLike = {
        run: async (input, ctx) => {
          round += 1;
          if (round === 1) {
            ctx.emit({ type: 'session', sessionId: 'cl-s1' });
            ctx.emit({ type: 'text', delta: 'Launching Wave-1 implementer.' });
            const d = await service.callTool(
              DISPATCH_TOOL_NAME,
              { target: 'codex', taskId: 'impl-slice', task: 'Implement feature' },
              parentKey,
            );
            wave1 = JSON.parse(d.message);
            return { ok: true, text: 'Launching Wave-1 implementer.', sessionId: 'cl-s1' };
          }
          if (round === 2) {
            expect(input.prompt).toContain('<kswarm-wakeup>');
            expect(input.prompt).toContain('Wave 1 implemented');
            ctx.emit({ type: 'text', delta: 'Launching Wave-2 verifier.' });
            const d = await service.callTool(
              DISPATCH_TOOL_NAME,
              { target: 'claude', taskId: 'verify-slice', task: 'Verify feature' },
              parentKey,
            );
            wave2 = JSON.parse(d.message);
            return { ok: true, text: 'Launching Wave-2 verifier.', sessionId: 'cl-s1' };
          }
          expect(input.prompt).toContain('<kswarm-wakeup>');
          expect(input.prompt).toContain('Wave 2 verified');
          ctx.emit({ type: 'text', delta: 'Both waves verified and complete.' });
          return { ok: true, text: 'Both waves verified and complete.', sessionId: 'cl-s1' };
        },
      };

      const wrapped = service.wrapKswarmDriver(parentKey, parentTaskId, driver);
      const ac = new AbortController();
      const promise = wrapped.run(
        { prompt: '/kswarm Implement then verify' },
        { signal: ac.signal, emit: () => {} },
      );

      await new Promise((r) => setTimeout(r, 35));
      expect(round).toBe(1);
      expect(wave1).not.toBeNull();
      settleWorker(wave1!.workerSessionKey, wave1!.taskId, { text: 'Wave 1 implemented' });

      await new Promise((r) => setTimeout(r, 60));
      expect(round).toBe(2);
      expect(wave2).not.toBeNull();
      expect(service.hasKswarmHold(parentKey)).toBe(true);
      settleWorker(wave2!.workerSessionKey, wave2!.taskId, { text: 'Wave 2 verified' });

      const res = await promise;
      expect(res.ok).toBe(true);
      expect(round).toBe(3);
      expect(res.text).toBe(
        'Launching Wave-1 implementer.\n\nLaunching Wave-2 verifier.\n\nBoth waves verified and complete.',
      );
      expect(service.hasKswarmHold(parentKey)).toBe(false);
    } finally {
      service.dispose();
    }
  });

  it('settles cleanly on Stop abort, emits final killed/unfinished subagent updates, stops workers, and preserves unconsumedSteers', async () => {
    const { service, snapshots, stoppedKeys } = createHoldTestHarness();
    try {
      const parentKey = 'claude:p-abort';
      const parentTaskId = 'turn-abort';
      snapshots.set(parentKey, { phase: 'streaming', taskId: parentTaskId, startedAt: Date.now() });
      await service.expandSwarmPrompt('claude', parentKey, '/kswarm Long running audit');

      const events: KswarmDriverEvent[] = [];
      let workerKey = '';
      const driver: KswarmDriverLike = {
        run: async (_input, ctx) => {
          ctx.emit({ type: 'text', delta: 'Starting audit worker.' });
          const d = await service.callTool(
            DISPATCH_TOOL_NAME,
            { target: 'codex', taskId: 'slow-audit', task: 'Deep scan' },
            parentKey,
          );
          workerKey = (JSON.parse(d.message) as { workerSessionKey: string }).workerSessionKey;
          return { ok: true, text: 'Starting audit worker.' };
        },
      };

      const wrapped = service.wrapKswarmDriver(parentKey, parentTaskId, driver);
      const ac = new AbortController();
      const promise = wrapped.run(
        { prompt: '/kswarm Long running audit' },
        { signal: ac.signal, emit: (ev) => events.push(ev) },
      );

      await new Promise((r) => setTimeout(r, 35));
      expect(service.hasKswarmHold(parentKey)).toBe(true);

      // Simulate Host.stopSession order: abort signal first, then synchronously call onParentStopped!
      ac.abort();
      const stoppedHandled = service.onParentStopped(parentKey);
      expect(stoppedHandled).toBe(true);

      const res = await promise;
      expect(res.ok).toBe(false);
      expect(res.stopReason).toBe('interrupted');
      expect(res.error).toBe('Interrupted by user.');
      expect(service.hasKswarmHold(parentKey)).toBe(false);
      expect(stoppedKeys).toContain(workerKey);

      // Final killed/unfinished subagent update MUST have been emitted to kernel while hold was alive!
      const subEvents = events
        .filter((e) => e.type === 'subagent')
        .map((e) => e.subagent as Record<string, unknown>);
      const lastSub = subEvents[subEvents.length - 1];
      expect(lastSub).toMatchObject({
        status: 'failed',
        unfinished: true,
        description: 'slow-audit',
      });
    } finally {
      service.dispose();
    }
  });

  it('reconciles interrupted RUNNING KSwarm workers on server startup without touching settled workers, and preserves textAt/backAt in decorateHistoryTurns', async () => {
    const { homeDir, host, service, snapshots, settleWorker } = createHoldTestHarness();
    const parentKey = 'claude:p-restart';
    const parentTaskId = 'turn-restart';
    snapshots.set(parentKey, { phase: 'streaming', taskId: parentTaskId, startedAt: Date.now() });

    let swarmId = '';
    try {
      await service.expandSwarmPrompt('claude', parentKey, '/kswarm Crash recovery check');
      swarmId = service.getLiveProgress(parentKey).swarmId!;

      const d1 = await service.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'codex', taskId: 'finished-worker', task: 'Quick check' },
        parentKey,
      );
      const d2 = await service.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'claude', taskId: 'crashed-worker', task: 'Long check' },
        parentKey,
      );
      const w1 = JSON.parse(d1.message) as { workerSessionKey: string; taskId: string };
      expect(JSON.parse(d2.message).status).toBe('dispatched');

      // Settle only w1; leave w2 RUNNING when process dies!
      settleWorker(w1.workerSessionKey, w1.taskId, { text: 'Finished before restart.' });
      await new Promise((r) => setTimeout(r, 60));
    } finally {
      service.dispose();
    }

    // Boot fresh service on same homeDir (simulating server restart)
    const restarted = createAgentDispatchService({ host, homeDir, registerGlobalBridge: false });
    try {
      const subs = restarted.getKswarmSubAgents(parentKey, { taskId: parentTaskId }) ?? [];
      const finishedSub = subs.find((s) => s.description === 'finished-worker');
      const crashedSub = subs.find((s) => s.description === 'crashed-worker');

      expect(finishedSub).toMatchObject({
        status: 'done',
        swarm: { id: swarmId, member: 'finished-worker', done: true },
      });
      expect(crashedSub).toMatchObject({
        status: 'failed',
        unfinished: true,
        swarm: { id: swarmId, member: 'crashed-worker', done: false, waiting: false },
      });

      // Verify members.json & logs on disk reflect reconciliation
      const kswarmsRoot = path.join(homeDir, 'kswarms');
      const safeParents = fs.readdirSync(kswarmsRoot);
      const runDir = path.join(kswarmsRoot, safeParents[0], swarmId);
      const membersJson = JSON.parse(fs.readFileSync(path.join(runDir, 'members.json'), 'utf8')) as {
        members: Record<string, Record<string, unknown>>;
      };
      expect(membersJson.members['crashed-worker']).toMatchObject({
        phase: 'KILLED',
        killed: true,
      });
      expect(membersJson.members['finished-worker']).toMatchObject({
        phase: 'WAITING',
        killed: false,
      });
      const logLines = fs
        .readFileSync(path.join(runDir, 'logs', 'crashed-worker.jsonl'), 'utf8')
        .trim()
        .split('\n');
      const lastLog = JSON.parse(logLines[logLines.length - 1]) as Record<string, unknown>;
      expect(lastLog).toMatchObject({
        status: 'failed',
        unfinished: true,
        error: 'Interrupted by server restart',
      });

      // Verify decorateHistoryTurns preserves textAt/backAt (including 0) and avoids duplicate agents segment
      const existingTurn = {
        taskId: parentTaskId,
        startedAt: Date.now() - 2000,
        subAgents: [
          {
            id: `kswarm:${swarmId}:finished-worker`,
            kind: 'kswarm',
            textAt: 0,
            backAt: 42,
            status: 'done',
            tools: [],
          },
        ],
        segments: [
          { kind: 'text', from: 0, to: 42 },
          { kind: 'agents', ids: [`kswarm:${swarmId}:finished-worker`] },
        ],
      };
      const decorated = restarted.decorateHistoryTurns(parentKey, [existingTurn]) as Array<
        Record<string, unknown>
      >;
      const decSubs = decorated[0].subAgents as Array<Record<string, unknown>>;
      const decFinished = decSubs.find((s) => s.id === `kswarm:${swarmId}:finished-worker`);
      expect(decFinished?.textAt).toBe(0);
      expect(decFinished?.backAt).toBe(42);
      const decSegs = decorated[0].segments as Array<Record<string, unknown>>;
      const agentSegs = decSegs.filter((s) => s.kind === 'agents');
      expect(agentSegs).toHaveLength(1);
      expect(agentSegs[0].ids).toEqual([
        `kswarm:${swarmId}:finished-worker`,
        `kswarm:${swarmId}:crashed-worker`,
      ]);
    } finally {
      restarted.dispose();
    }
  });

  it('delegates mid-round steer to native driverSteerFn, falls back to queued round if driver rejects, and reports unconsumedSteers on failed round', async () => {
    const { service, snapshots } = createHoldTestHarness();
    try {
      const parentKey = 'claude:p-native-steer';
      const parentTaskId = 'turn-native-steer';
      snapshots.set(parentKey, { phase: 'streaming', taskId: parentTaskId, startedAt: Date.now() });
      await service.expandSwarmPrompt('claude', parentKey, '/kswarm Native steer delegation');

      const nativeSteers: string[] = [];
      const roundPrompts: string[] = [];
      let registeredSteerFn: KswarmSteerFn | null = null;
      let releaseRound1: (() => void) | null = null;
      let rejectNextNativeSteer = false;
      let round = 0;

      const driver: KswarmDriverLike = {
        run: async (input, ctx) => {
          round += 1;
          roundPrompts.push(input.prompt);
          if (round === 1) {
            ctx.registerSteer?.(async (text) => {
              if (rejectNextNativeSteer) return false;
              nativeSteers.push(text);
              return true;
            });
            await new Promise<void>((resolve) => {
              releaseRound1 = resolve;
            });
            return { ok: true, text: 'Round 1 done.', sessionId: 'cl-steer-s1' };
          }
          // Round 2 (fallback queued steer) fails while a 3rd steer is queued -> unconsumedSteers!
          await registeredSteerFn?.('Steer queued during failing round');
          return { ok: false, text: '', error: 'upstream 500', stopReason: 'error' };
        },
      };

      const wrapped = service.wrapKswarmDriver(parentKey, parentTaskId, driver);
      const ac = new AbortController();
      const promise = wrapped.run(
        { prompt: '/kswarm Native steer delegation' },
        {
          signal: ac.signal,
          emit: () => {},
          registerSteer: (fn) => {
            registeredSteerFn = fn;
          },
        },
      );

      await new Promise((r) => setTimeout(r, 20));
      expect(registeredSteerFn).not.toBeNull();

      // While Round 1 is running and native steer accepts -> delegates directly!
      expect(await registeredSteerFn!('Inline native steer')).toBe(true);
      expect(nativeSteers).toEqual(['Inline native steer']);

      // When native steer rejects at round boundary -> falls back to queuing for Round 2!
      rejectNextNativeSteer = true;
      expect(await registeredSteerFn!('Fallback queued steer')).toBe('queued');

      releaseRound1!();
      const res = await promise;
      expect(roundPrompts).toEqual(['/kswarm Native steer delegation', 'Fallback queued steer']);
      expect(res.ok).toBe(false);
      expect(res.error).toBe('upstream 500');
      expect(res.unconsumedSteers).toEqual(['Steer queued during failing round']);
    } finally {
      service.dispose();
    }
  });
});
