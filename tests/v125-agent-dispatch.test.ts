import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PERMISSION_TIERS,
  PERMISSION_TIER_RANK,
  formatDispatchModelLabel,
  type DispatchStateResponse,
} from '../shared/dispatch-types';
import {
  DISPATCH_DISABLED_NOTICE,
  DISPATCH_TOOL_NAME,
  INSPECT_WORKER_TOOL_NAME,
  POST_BOARD_NOTE_TOOL_NAME,
  READ_BOARD_NOTES_TOOL_NAME,
  RESET_WORKER_TOOL_NAME,
  RUNNABLE_DISPATCH_AGENT_IDS,
  STEER_WORKER_TOOL_NAME,
  STOP_WORKER_TOOL_NAME,
  buildDispatchPolicyPrompt,
  createAgentDispatchService,
  extractChangedFilesFromToolCalls,
  inferBrainPermissionTier,
  mapTierToDriverPolicy,
  minPermissionTier,
  mountAgentDispatch,
  normalizeDispatchCatalog,
  sanitizeCliDispatchConfig,
  truncateReplyHeadTail,
  type AgentDispatchHonoAppLike,
  type AgentDispatchHostLike,
  type AgentDispatchRouteContext,
  type BrainPermissionContext,
  type DispatchTurnSnapshotLike,
} from '../server/agent-dispatch';

const repoRoot = path.resolve(__dirname, '..');
const serverMainPath = path.join(repoRoot, 'vendor', 'server-main.cjs');

function extractBalancedBlock(source: string, startIdx: number): string {
  const openBrace = source.indexOf('{', startIdx);
  if (openBrace < 0) throw new Error(`No opening brace after index ${startIdx}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inRegex = false;
  let inRegexClass = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;
  let prevNonWs = '{';
  for (let i = openBrace; i < source.length; i++) {
    const ch = source[i];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && source[i + 1] === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && (inSingle || inDouble || inTemplate || inRegex)) {
      escaped = true;
      continue;
    }
    if (inRegex) {
      if (inRegexClass) {
        if (ch === ']') inRegexClass = false;
      } else if (ch === '[') {
        inRegexClass = true;
      } else if (ch === '/') {
        inRegex = false;
        prevNonWs = '/';
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
        prevNonWs = "'";
      }
      continue;
    }
    if (inDouble) {
      if (ch === '"') {
        inDouble = false;
        prevNonWs = '"';
      }
      continue;
    }
    if (inTemplate) {
      if (ch === '`') {
        inTemplate = false;
        prevNonWs = '`';
      }
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && '(=,:[!&|?{};~+-*%^<>'.includes(prevNonWs)) {
      inRegex = true;
      inRegexClass = false;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      continue;
    }
    if (ch === '{') {
      depth += 1;
      prevNonWs = '{';
    } else if (ch === '}') {
      depth -= 1;
      prevNonWs = '}';
      if (depth === 0) return source.slice(startIdx, i + 1);
    } else if (!/\s/.test(ch)) {
      prevNonWs = ch;
    }
  }
  throw new Error(`Unbalanced block starting at ${startIdx}`);
}

function createFakeHonoApp() {
  const routes = new Map<string, (c: AgentDispatchRouteContext) => Promise<unknown> | unknown>();
  const app: AgentDispatchHonoAppLike = {
    get: (p, h) => {
      routes.set(`GET ${p}`, h);
    },
    post: (p, h) => {
      routes.set(`POST ${p}`, h);
    },
  };
  async function invoke(
    method: 'GET' | 'POST',
    routePath: string,
    opts?: { query?: Record<string, string>; body?: unknown; rawText?: string },
  ): Promise<{ status: number; data: unknown }> {
    const handler = routes.get(`${method} ${routePath}`);
    if (!handler) throw new Error(`Route not found: ${method} ${routePath}`);
    let outStatus = 200;
    let outData: unknown = null;
    const ctx: AgentDispatchRouteContext = {
      req: {
        query: (name) => opts?.query?.[name],
        text: async () =>
          opts?.rawText !== undefined
            ? opts.rawText
            : opts?.body !== undefined
              ? JSON.stringify(opts.body)
              : '',
      },
      json: (data, status = 200) => {
        outStatus = status;
        outData = data;
        return { status, data };
      },
    };
    await handler(ctx);
    return { status: outStatus, data: outData };
  }
  return { app, invoke };
}

function createMockHost(
  overrides: Partial<AgentDispatchHostLike> & { enableClientRefDedup?: boolean } = {},
) {
  const { enableClientRefDedup = false, ...hostOverrides } = overrides;
  const settledListeners = new Set<(key: string, tid: string | null, failure: unknown) => void>();
  const sessionListeners = new Set<(key: string) => void>();
  const snapshots = new Map<string, DispatchTurnSnapshotLike>();
  const lastSettled = new Map<string, DispatchTurnSnapshotLike>();
  const agentModeOverrides = new Map<string, string>();
  const titleOverrides = new Map<string, string>();
  const userStoppedTurns = new Map<string, string>();
  const oneShotSessions = new Set<string>();
  const liveTaskIds = new Map<string, string>();
  const recentPrompts = new Map<string, { sessionKey: string; taskId: string; queued: boolean }>();
  const promptCalls: Array<{ req: Record<string, unknown>; opts?: { presetSessionId?: string } }> = [];
  const originNotes: Array<{ sessionKey: string; taskId: string; origin: Record<string, unknown> }> = [];
  const spawnedPromptCalls: Array<Record<string, unknown>> = [];
  const adoptedCalls: Array<Record<string, unknown>> = [];
  const stoppedKeys: string[] = [];
  let sessionsChangedCount = 0;

  let taskSeq = 0;

  const host: AgentDispatchHostLike = {
    workdir: 'D:\\repo\\demo',
    agentCards: [
      { id: 'antigravity', label: 'Antigravity', installed: true, capabilities: { resume: true } },
      { id: 'vibe', label: 'Mistral Vibe', installed: true, capabilities: { resume: true } },
      { id: 'claude', label: 'Claude Code', installed: true, capabilities: { resume: true } },
      { id: 'codex', label: 'Codex', installed: false, capabilities: { resume: true } },
      { id: 'gemini', label: 'Gemini CLI', installed: true, capabilities: null },
      { id: 'gui', label: 'GUI', installed: true, capabilities: {} },
    ],
    accountPool: (agent) => (agent === 'vibe' || agent === 'antigravity' ? [{ id: 'acc-1' }] : []),
    agentModeOverrides,
    titleOverrides,
    userStoppedTurns,
    oneShotSessions,
    lastSettledByKey: lastSettled,
    liveTaskId: (key) => liveTaskIds.get(key) ?? null,
    snapshotFor: (key) => (snapshots.has(key) ? { snapshot: snapshots.get(key) } : null),
    onTurnSettled: (cb) => {
      settledListeners.add(cb);
      return () => settledListeners.delete(cb);
    },
    onSession: (cb) => {
      sessionListeners.add(cb);
      return () => sessionListeners.delete(cb);
    },
    prompt: async (req, opts) => {
      const ref = typeof req.clientRef === 'string' ? req.clientRef : '';
      if (enableClientRefDedup && ref && recentPrompts.has(ref)) {
        return recentPrompts.get(ref)!;
      }
      promptCalls.push({ req, opts });
      const agent = String(req.agent || (typeof req.sessionKey === 'string' ? req.sessionKey.split(':')[0] : 'vibe'));
      const sessionKey =
        typeof req.sessionKey === 'string' && req.sessionKey
          ? req.sessionKey
          : `${agent}:${opts?.presetSessionId || 'auto'}`;
      const taskId = `task-${++taskSeq}`;
      const receipt = { sessionKey, taskId, queued: false };
      if (enableClientRefDedup && ref) {
        recentPrompts.set(ref, receipt);
      }
      snapshots.set(sessionKey, { taskId, phase: 'streaming', text: '' });
      liveTaskIds.set(sessionKey, taskId);
      return receipt;
    },
    noteTurnOrigin: (sessionKey, taskId, origin) => {
      originNotes.push({ sessionKey, taskId, origin });
    },
    noteSpawnedPrompt: async (req) => {
      spawnedPromptCalls.push(req);
      return { reports: false };
    },
    scheduleSessionsChanged: () => {
      sessionsChangedCount += 1;
    },
    stopSession: (sessionKey) => {
      stoppedKeys.push(sessionKey);
      liveTaskIds.delete(sessionKey);
      const prev = snapshots.get(sessionKey);
      if (prev) {
        snapshots.set(sessionKey, { ...prev, phase: 'idle' });
      }
    },
    messaging: () => ({
      adoptSpawned: async (args) => {
        adoptedCalls.push(args);
        return { ok: true };
      },
    }),
    ...hostOverrides,
  };

  function emitSettled(
    sessionKey: string,
    taskId: string,
    snap: Partial<DispatchTurnSnapshotLike>,
    failure: unknown = null,
  ) {
    const full: DispatchTurnSnapshotLike = {
      taskId,
      phase: 'done',
      text: '',
      ...snap,
    };
    liveTaskIds.delete(sessionKey);
    snapshots.set(sessionKey, full);
    lastSettled.set(sessionKey, full);
    for (const cb of [...sessionListeners]) cb(sessionKey);
    for (const cb of [...settledListeners]) cb(sessionKey, taskId, failure);
  }

  return {
    host,
    promptCalls,
    originNotes,
    spawnedPromptCalls,
    adoptedCalls,
    stoppedKeys,
    snapshots,
    lastSettled,
    liveTaskIds,
    userStoppedTurns,
    oneShotSessions,
    agentModeOverrides,
    settledListeners,
    getSessionsChangedCount: () => sessionsChangedCount,
    emitSettled,
  };
}

const tempDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete globalThis.__kitsuneAgentDispatch;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

// ============================================================================
// 1. Strict Permission Inheritance Engine (All 12 CLIs x 4 Tiers)
// ============================================================================

describe('Permission Inheritance Engine (Brain -> Worker, NEVER Escalate)', () => {
  it('covers all 13 runnable CLIs across all 4 tiers without ever escalating effectiveTier', () => {
    expect(RUNNABLE_DISPATCH_AGENT_IDS).toHaveLength(13);
    for (const agent of RUNNABLE_DISPATCH_AGENT_IDS) {
      for (const tier of PERMISSION_TIERS) {
        const policy = mapTierToDriverPolicy(agent, tier);
        expect(policy.agent).toBe(agent);
        expect(policy.requestedTier).toBe(tier);
        expect(
          PERMISSION_TIER_RANK[policy.effectiveTier],
          `${agent} at ${tier} escalated to ${policy.effectiveTier}`,
        ).toBeLessThanOrEqual(PERMISSION_TIER_RANK[tier]);
      }
    }
  });

  it('maps exact native driver enforcement knobs per CLI', () => {
    // Claude
    expect(mapTierToDriverPolicy('claude', 'read-only').claudePermissionMode).toBe('plan');
    expect(mapTierToDriverPolicy('claude', 'ask').claudePermissionMode).toBe('default');
    expect(mapTierToDriverPolicy('claude', 'workspace-edit').claudePermissionMode).toBe('acceptEdits');
    expect(mapTierToDriverPolicy('claude', 'full-access').claudePermissionMode).toBe('bypassPermissions');

    // Codex
    expect(mapTierToDriverPolicy('codex', 'read-only')).toMatchObject({
      codexParams: { approvalPolicy: 'never', sandbox: 'read-only' },
      fullAccess: false,
    });
    expect(mapTierToDriverPolicy('codex', 'ask')).toMatchObject({
      codexParams: { approvalPolicy: 'on-request', sandbox: 'workspace-write' },
      fullAccess: false,
    });
    expect(mapTierToDriverPolicy('codex', 'workspace-edit')).toMatchObject({
      codexParams: { approvalPolicy: 'never', sandbox: 'workspace-write' },
      fullAccess: false,
    });
    expect(mapTierToDriverPolicy('codex', 'full-access')).toMatchObject({
      codexParams: { approvalPolicy: 'on-request', sandbox: 'danger-full-access' },
      fullAccess: true,
    });

    // Antigravity
    expect(mapTierToDriverPolicy('antigravity', 'read-only').extraArgs).toEqual(['--mode', 'plan']);
    expect(mapTierToDriverPolicy('antigravity', 'ask').extraArgs).toEqual(['--mode', 'default']);
    expect(mapTierToDriverPolicy('antigravity', 'workspace-edit').extraArgs).toEqual([
      '--mode',
      'accept-edits',
    ]);
    expect(mapTierToDriverPolicy('antigravity', 'full-access').extraArgs).toEqual([]);

    // Mistral Vibe
    expect(mapTierToDriverPolicy('vibe', 'read-only').mode).toBe('plan');
    expect(mapTierToDriverPolicy('vibe', 'ask').mode).toBe('default');
    expect(mapTierToDriverPolicy('vibe', 'workspace-edit').mode).toBe('accept-edits');
    expect(mapTierToDriverPolicy('vibe', 'full-access').mode).toBe('auto-approve');

    // OpenCode / Kimi / Grok / ZCode / Qwen / CodeBuddy / Pi / DSH
    expect(mapTierToDriverPolicy('opencode', 'read-only')).toMatchObject({
      opencodeReadOnlyConfig: true,
      fullAccess: false,
    });
    expect(mapTierToDriverPolicy('opencode', 'workspace-edit')).toMatchObject({
      fullAccess: false,
      effectiveTier: 'ask',
    });
    expect(mapTierToDriverPolicy('kimi', 'read-only')).toMatchObject({
      fullAccess: false,
      mode: 'plan',
    });
    expect(mapTierToDriverPolicy('kimi', 'workspace-edit')).toMatchObject({
      fullAccess: false,
      mode: 'default',
      effectiveTier: 'ask',
    });
    expect(mapTierToDriverPolicy('kimi', 'full-access')).toMatchObject({
      fullAccess: true,
      mode: 'yolo',
    });
    expect(mapTierToDriverPolicy('grok', 'read-only')).toMatchObject({ fullAccess: false });
    expect(mapTierToDriverPolicy('grok', 'read-only').promptConstraint).toContain('READ-ONLY');
    expect(mapTierToDriverPolicy('zcode', 'workspace-edit')).toMatchObject({
      fullAccess: false,
      effectiveTier: 'ask',
    });
    expect(mapTierToDriverPolicy('qwen', 'read-only').extraArgs).toEqual(['--approval-mode', 'plan']);
    expect(mapTierToDriverPolicy('qwen', 'workspace-edit').extraArgs).toEqual([
      '--approval-mode',
      'auto-edit',
    ]);
    expect(mapTierToDriverPolicy('qwen', 'full-access').extraArgs).toEqual(['--approval-mode', 'yolo']);
    expect(mapTierToDriverPolicy('codebuddy', 'ask').autoApprove).toBe(false);
    expect(mapTierToDriverPolicy('codebuddy', 'full-access').autoApprove).toBe(true);
    expect(mapTierToDriverPolicy('pi', 'read-only').promptConstraint).toContain('READ-ONLY');
    expect(mapTierToDriverPolicy('dsh', 'workspace-edit').promptConstraint).toContain('WORKSPACE-EDIT');
  });

  it('infers brain permission tier accurately including restrictions & permissionCap ceiling', () => {
    expect(inferBrainPermissionTier({ agent: 'claude', approvalMode: 'bypassPermissions' })).toBe(
      'full-access',
    );
    expect(inferBrainPermissionTier({ agent: 'claude', approvalMode: 'auto' })).toBe('ask');
    expect(
      inferBrainPermissionTier({ agent: 'claude', approvalMode: 'bypassPermissions', agentMode: 'plan' }),
    ).toBe('read-only');
    expect(inferBrainPermissionTier({ agent: 'codex', approvalMode: 'auto' })).toBe('workspace-edit');
    expect(inferBrainPermissionTier({ agent: 'vibe', vibePermissionMode: 'accept-edits' })).toBe(
      'workspace-edit',
    );
    expect(inferBrainPermissionTier({ agent: 'vibe', vibePermissionMode: 'auto-approve' })).toBe(
      'full-access',
    );
    expect(inferBrainPermissionTier({ agent: 'vibe', vibePermissionMode: '' })).toBe('ask');
    expect(inferBrainPermissionTier({ agent: 'antigravity' })).toBe('full-access');
    expect(inferBrainPermissionTier({ agent: 'antigravity', agentMode: 'plan' })).toBe('read-only');

    // Restrictions always dominate
    expect(
      inferBrainPermissionTier({ agent: 'antigravity', sideQuestion: true }),
    ).toBe('read-only');
    expect(
      inferBrainPermissionTier({ agent: 'claude', approvalMode: 'bypassPermissions', judgement: true }),
    ).toBe('read-only');
    expect(
      inferBrainPermissionTier({
        agent: 'claude',
        approvalMode: 'bypassPermissions',
        publicPermissions: 'workspace',
      }),
    ).toBe('workspace-edit');
    expect(
      inferBrainPermissionTier({
        agent: 'antigravity',
        permissionCap: 'workspace-edit',
      }),
    ).toBe('workspace-edit');
    expect(minPermissionTier('read-only', 'full-access')).toBe('read-only');
    expect(minPermissionTier('full-access', 'ask')).toBe('ask');
  });
});

// ============================================================================
// 2. HTTP API, Installed-Only State, Config Persistence & Catalog Normalization
// ============================================================================

describe('Agent Dispatch HTTP API, Installed-Only State & Catalog Normalization', () => {
  it('returns default-OFF state with strictly installed runnable CLIs and tracks uninstalled references', async () => {
    const homeDir = makeTmpDir('kitsune-ad-api-');
    const mock = createMockHost();
    const { app, invoke } = createFakeHonoApp();
    const mounted = mountAgentDispatch({
      app,
      host: mock.host,
      homeDir,
      getPermissionContext: (agent) => ({
        approvalMode: agent === 'claude' ? 'auto' : 'bypassPermissions',
        vibePermissionMode: 'accept-edits',
      }),
    });

    try {
      const res = await invoke('GET', '/api/agent-dispatch/state');
      expect(res.status).toBe(200);
      const state = res.data as DispatchStateResponse;
      expect(state.ok).toBe(true);
      expect(state.enabledCount).toBe(0);
      // Only installed runnable CLIs (antigravity, vibe, claude) — excludes codex (not installed), gemini (null caps), gui
      expect(state.agents.map((a) => a.id)).toEqual(['claude', 'antigravity', 'vibe']);
      expect(state.agents.find((a) => a.id === 'claude')?.currentPermissionTier).toBe('ask');
      expect(state.agents.find((a) => a.id === 'vibe')?.currentPermissionTier).toBe('workspace-edit');
      expect(state.agents.find((a) => a.id === 'antigravity')?.currentPermissionTier).toBe('full-access');
      expect(state.agents.find((a) => a.id === 'vibe')?.signedIn).toBe(true);
      expect(state.agents.find((a) => a.id === 'claude')?.signedIn).toBe(false);

      // Save config referencing both installed (vibe) and uninstalled (codex) target
      // (legacy `timeoutSec` in payload is silently ignored without error)
      const saveRes = await invoke('POST', '/api/agent-dispatch/config', {
        body: {
          agent: 'antigravity',
          config: {
            enabled: true,
            triggerMode: 'on-demand',
            reuseSession: true,
            timeoutSec: 240,
            targets: [
              {
                id: 'vibe-ds',
                alias: 'vibe-deepseek',
                agent: 'vibe',
                model: 'deepseek-v4-1-flash-1017',
                effort: 'high',
                roleNote: 'Fast coding & tests',
                enabled: true,
              },
              {
                id: 'codex-1',
                alias: 'codex-worker',
                agent: 'codex',
                model: 'gpt-5',
                effort: null,
                roleNote: 'Uninstalled example',
                enabled: true,
              },
            ],
          },
        },
      });
      expect(saveRes.status).toBe(200);
      const saved = saveRes.data as DispatchStateResponse;
      expect(saved.enabledCount).toBe(1);
      expect(saved.uninstalledReferenced).toEqual(['codex']);
      expect('timeoutSec' in saved.config.byAgent.antigravity).toBe(false);
      expect(fs.existsSync(path.join(homeDir, 'agent-dispatch.json'))).toBe(true);
    } finally {
      mounted.dispose();
    }
  });

  it('normalizes model catalogs (effortByModel string[] & object[]) and supports refresh=1', async () => {
    const homeDir = makeTmpDir('kitsune-ad-cat-');
    let getCatalogCalls = 0;
    let atomCalls = 0;
    const mock = createMockHost({
      getCatalog: async (agent) => {
        getCatalogCalls += 1;
        return {
          models: [
            { id: 'deepseek-v4-1-flash-1017', label: 'DeepSeek V4.1 Flash' },
            { id: 'codestral-2508', label: 'Codestral 2508' },
          ],
          defaultModel: 'deepseek-v4-1-flash-1017',
          effortByModel: {
            'deepseek-v4-1-flash-1017': ['low', 'high'],
            'codestral-2508': [{ id: 'none', label: 'Off', default: true }],
          },
          defaultEffort: 'high',
          agent,
        };
      },
    });
    const { app, invoke } = createFakeHonoApp();
    const mounted = mountAgentDispatch({
      app,
      host: mock.host,
      homeDir,
      atomRunner: {
        call: async () => {
          atomCalls += 1;
          return {
            ok: true,
            frames: [
              {
                type: 'catalog',
                models: [{ id: 'zai-glm-5-4', label: 'GLM-5.4' }],
                defaultModel: 'zai-glm-5-4',
                effortByModel: { 'zai-glm-5-4': [{ id: 'max', label: 'Max', default: true }] },
              },
            ],
          };
        },
      },
    });

    try {
      const r1 = await invoke('GET', '/api/agent-dispatch/models', { query: { agent: 'vibe' } });
      expect(r1.status).toBe(200);
      expect(r1.data).toMatchObject({
        ok: true,
        agent: 'vibe',
        defaultModel: 'deepseek-v4-1-flash-1017',
        defaultEffort: 'high',
        effortByModel: {
          'deepseek-v4-1-flash-1017': [
            { id: 'low', label: 'low' },
            { id: 'high', label: 'high' },
          ],
          'codestral-2508': [{ id: 'none', label: 'Off', default: true }],
        },
      });
      // Cached second call does not re-hit host.getCatalog
      await invoke('GET', '/api/agent-dispatch/models', { query: { agent: 'vibe' } });
      expect(getCatalogCalls).toBe(1);

      // refresh=1 bypasses cache and uses atomRunner
      const r3 = await invoke('GET', '/api/agent-dispatch/models', {
        query: { agent: 'vibe', refresh: '1' },
      });
      expect(atomCalls).toBe(1);
      expect((r3.data as { defaultModel: string }).defaultModel).toBe('zai-glm-5-4');
    } finally {
      mounted.dispose();
    }

    // Pure normalizer check
    const norm = normalizeDispatchCatalog('codex', {
      models: ['gpt-5'],
      effort: ['low', 'medium', 'high'],
    });
    expect(norm.effortByModel['gpt-5']).toHaveLength(3);
  });

  it('deduplicates concurrent in-flight getModelsCatalog calls and rejects empty-filter reset-worker with 400 even when empty', async () => {
    const homeDir = makeTmpDir('kitsune-ad-dedup-');
    let hostCatalogCalls = 0;
    const mock = createMockHost({
      getCatalog: async () => {
        hostCatalogCalls += 1;
        await new Promise((r) => setTimeout(r, 40));
        return {
          models: [{ id: 'mistral-large-4-0', label: 'Mistral Large 4' }],
          defaultModel: 'mistral-large-4-0',
        };
      },
    });
    const { app, invoke } = createFakeHonoApp();
    const mounted = mountAgentDispatch({ app, host: mock.host, homeDir });
    try {
      const [c1, c2, c3] = await Promise.all([
        invoke('GET', '/api/agent-dispatch/models', { query: { agent: 'vibe' } }),
        invoke('GET', '/api/agent-dispatch/models', { query: { agent: 'vibe' } }),
        invoke('GET', '/api/agent-dispatch/models', { query: { agent: 'vibe' } }),
      ]);
      expect(hostCatalogCalls).toBe(1);
      expect(c1.status).toBe(200);
      expect((c2.data as { defaultModel: string }).defaultModel).toBe('mistral-large-4-0');
      expect((c3.data as { models: unknown[] }).models).toHaveLength(1);

      // Empty filter on POST /api/agent-dispatch/reset-worker must return 400 even with 0 active workers
      const emptyReset = await invoke('POST', '/api/agent-dispatch/reset-worker', { body: {} });
      expect(emptyReset.status).toBe(400);
      expect(emptyReset.data).toMatchObject({ ok: false });

      // Valid filter with 0 matching workers returns 200 { ok: true, removed: 0 }
      const validReset = await invoke('POST', '/api/agent-dispatch/reset-worker', {
        body: { parentSessionKey: 'antigravity:nonexistent' },
      });
      expect(validReset.status).toBe(200);
      expect(validReset.data).toMatchObject({ ok: true, removed: 0, workers: [] });
    } finally {
      mounted.dispose();
    }
  });
});

// ============================================================================
// 3. Subagent Async Dispatch, Reuse, Live Permissions, Anti-Recursion & Bug Fixes
// ============================================================================

describe('Agent Dispatch Execution: Subagent Async Dispatch, Reuse, Live Permissions & Bug Fixes', () => {
  it('enforces default-OFF, injects ultra-crisp cache-safe policy prompt, dispatches non-blocking, reuses session with unique clientRef, updates live permissions, and blocks recursion', async () => {
    const homeDir = makeTmpDir('kitsune-ad-exec-');
    // Enable real Kitsune clientRef LRU dedup simulation to prove Turn 2 & post-reset NEVER collide!
    const mock = createMockHost({ enableClientRefDedup: true });
    const permState: Record<string, BrainPermissionContext> = {
      antigravity: { agentMode: null }, // full-access initially
    };
    const suppressed: string[] = [];

    const svc = createAgentDispatchService({
      host: mock.host,
      homeDir,
      suppressTitle: (k) => suppressed.push(k),
      getPermissionContext: (agent) => permState[agent] ?? {},
    });

    try {
      const parentKey = 'antigravity:parent-1';

      // Default OFF: zero tools, zero policy prompt, MCP signature '0'
      expect(svc.getTools(parentKey)).toEqual([]);
      expect(svc.getPolicyPrompt('antigravity', parentKey, true)).toEqual({ system: '', prefix: '' });
      expect(svc.getMcpSignature('antigravity', parentKey)).toBe('0');

      // Enable dispatch for antigravity -> vibe (legacy 'on-demand' upgrades cleanly to 'active')
      const savedAgy = await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'on-demand',
          reuseSession: true,
          customPrompt: '  Prefer Vibe for TypeScript edits and test runs.  ',
          targets: [
            {
              id: 'vibe-fast',
              alias: 'vibe-deepseek',
              agent: 'vibe',
              model: 'deepseek-v4-1-flash-1017',
              effort: 'high',
              roleNote: 'Write code and run tests',
              enabled: true,
            },
          ],
        },
      });
      expect(savedAgy.config.byAgent.antigravity.triggerMode).toBe('active');
      expect(savedAgy.config.byAgent.antigravity.customPrompt).toBe(
        'Prefer Vibe for TypeScript edits and test runs.',
      );
      expect('timeoutSec' in savedAgy.config.byAgent.antigravity).toBe(false);

      // Policy prompt: ultra-crisp async rules on turn 1; turn 2 empty (zero cache bust!)
      const p1 = svc.getPolicyPrompt('antigravity', parentKey, true);
      expect(p1.system).toBe('');
      expect(p1.prefix).toContain('<agent-dispatch mode="active">');
      expect(p1.prefix).toContain('Async: `dispatch_agent` returns immediately.');
      expect(p1.prefix).toContain('Do NOT poll or sleep.');
      expect(p1.prefix).toContain('alias="vibe-deepseek"');
      expect(p1.prefix).toContain('<custom-dispatch-rules>');
      expect(p1.prefix).toContain('Prefer Vibe for TypeScript edits and test runs.');
      expect(svc.getPolicyPrompt('antigravity', parentKey, false)).toEqual({ system: '', prefix: '' });
      expect(svc.getMcpSignature('antigravity', parentKey)).toMatch(/^1-[0-9a-f]{8}$/);

      // Claude keeps identical system prompt across steady-state turns for prompt-cache stability
      await svc.saveConfig({
        agent: 'claude',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            {
              id: 'vibe-fast',
              alias: 'vibe-deepseek',
              agent: 'vibe',
              model: 'deepseek-v4-1-flash-1017',
              effort: null,
              roleNote: '',
              enabled: true,
            },
          ],
        },
      });
      const claudeT1 = svc.getPolicyPrompt('claude', 'claude:c1', true);
      const claudeT2 = svc.getPolicyPrompt('claude', 'claude:c1', false);
      expect(claudeT1.system).toContain('<agent-dispatch mode="active">');
      expect(claudeT1.prefix).toBe('');
      expect(claudeT2).toEqual(claudeT1);

      // Tools exposed to brain: async description, NO timeoutSec in schema, isLongTool -> false
      const tools = svc.getTools(parentKey);
      expect(tools.map((t) => t.name)).toEqual([
        DISPATCH_TOOL_NAME,
        INSPECT_WORKER_TOOL_NAME,
        STEER_WORKER_TOOL_NAME,
        STOP_WORKER_TOOL_NAME,
        RESET_WORKER_TOOL_NAME,
        POST_BOARD_NOTE_TOOL_NAME,
        READ_BOARD_NOTES_TOOL_NAME,
      ]);
      expect(tools[0].description).toContain('Async delegate');
      expect(tools[0].description).toContain('Returns immediately');
      expect((tools[0].inputSchema.properties as Record<string, unknown>).timeoutSec).toBeUndefined();
      expect(svc.handlesTool(DISPATCH_TOOL_NAME)).toBe(true);
      expect(svc.isLongTool(DISPATCH_TOOL_NAME)).toBe(false);
      expect(svc.isLongTool(RESET_WORKER_TOOL_NAME)).toBe(false);

      // Turn 1 dispatch -> returns IMMEDIATELY with status: "dispatched" (non-blocking!)
      const res1 = await svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'vibe-deepseek', task: 'Implement feature A', context: 'Plan decided' },
        parentKey,
      );
      expect(res1.ok).toBe(true);
      const body1 = JSON.parse(res1.message);
      expect(mock.promptCalls).toHaveLength(1);
      const req1 = mock.promptCalls[0];
      expect(req1.opts?.presetSessionId).toBeTruthy();
      expect(req1.req.sessionKey).toBeUndefined();
      expect(req1.req.agentMode).toBe('auto-approve'); // inherited full-access!
      // Native two-stage naming: placeholder title + clean raw task opening (NO context/permission prefixes!)
      expect(req1.req.naming).toEqual({ title: 'vibe-deepseek', opening: 'Implement feature A' });
      expect(String(req1.req.clientRef)).toMatch(/^dispatch:vibe-fast:[0-9a-f-]{36}$/);

      const workerKey1 = `vibe:${req1.opts!.presetSessionId}`;
      expect(body1).toMatchObject({
        status: 'dispatched',
        workerSessionKey: workerKey1,
        taskId: 'task-1',
        target: 'vibe-deepseek',
        agent: 'vibe',
        model: 'deepseek-v4-1-flash-1017',
        inheritedTier: 'full-access',
        reused: false,
        turns: 0,
      });

      // Fresh spawn calls noteSpawnedPrompt (sidebar nesting, via: 'dispatch', quiet: true) and NEVER adoptSpawned!
      expect(mock.spawnedPromptCalls).toHaveLength(1);
      expect(mock.spawnedPromptCalls[0]).toMatchObject({
        from: parentKey,
        sessionKey: workerKey1,
        taskId: 'task-1',
        via: 'dispatch',
        quiet: true,
      });
      expect(mock.getSessionsChangedCount()).toBe(1);
      expect(mock.adoptedCalls).toHaveLength(0);

      // Native session auto-naming is NOT suppressed for dispatched worker sessions
      expect(suppressed).toEqual([]);
      expect(svc.isDelegatedWorker(workerKey1)).toBe(true);
      expect(svc.getPermissionTier('vibe', req1.opts!.presetSessionId)).toBe('full-access');
      expect(svc.getVibeMode(req1.opts!.presetSessionId)).toBe('auto-approve');

      // STRICT ANTI-RECURSION: worker ONLY receives shared blackboard tools (ZERO dispatch/control tools),
      // ZERO prompt, MCP sig '0', and dispatch tool call rejected!
      expect(svc.getTools(workerKey1).map((t) => t.name)).toEqual([
        POST_BOARD_NOTE_TOOL_NAME,
        READ_BOARD_NOTES_TOOL_NAME,
      ]);
      expect(svc.getPolicyPrompt('vibe', workerKey1, true)).toEqual({ system: '', prefix: '' });
      expect(svc.getMcpSignature('vibe', workerKey1)).toBe('0');
      const recRes = await svc.callTool(DISPATCH_TOOL_NAME, { task: 'recurse' }, workerKey1);
      expect(recRes.ok).toBe(false);
      expect(recRes.message).toContain('recursion');

      // Settle Turn 1 with realistic Kitsune JSON-string toolCalls + flat stat + usage -> wakes idle parent!
      mock.emitSettled(workerKey1, 'task-1', {
        text: 'Implemented feature A cleanly.',
        usage: { sessionTotals: { input: 1200, output: 300, cachedInput: 800 } },
        toolCalls: [
          {
            name: 'Edit',
            input: JSON.stringify({ file_path: 'src/a.ts' }),
            stat: { added: 15, removed: 3 },
          },
          {
            name: 'Write',
            input: { file_path: 'src/b.ts' },
          },
        ],
      });

      // Wait for async parent wakeup turn (50ms settle delay)
      await vi.waitFor(() => expect(mock.promptCalls).toHaveLength(2));
      const wakeup1 = mock.promptCalls[1];
      expect(wakeup1.req.sessionKey).toBe(parentKey);
      expect(wakeup1.req.origin).toBe('agent');
      expect(wakeup1.req.noQueue).toBe(true);
      expect(wakeup1.req.model).toBeUndefined();
      expect(wakeup1.req.effort).toBeUndefined();
      expect(String(wakeup1.req.clientRef)).toMatch(/^dispatch-report:[0-9a-f-]{36}$/);
      expect(String(wakeup1.req.prompt)).toContain(`workerSessionKey="${workerKey1}"`);
      expect(String(wakeup1.req.prompt)).toContain('status="completed"');
      expect(String(wakeup1.req.prompt)).toContain('reused="false"');
      expect(String(wakeup1.req.prompt)).toContain('turns="1"');
      expect(String(wakeup1.req.prompt)).toContain('src/a.ts (+15/-3), src/b.ts');
      expect(String(wakeup1.req.prompt)).toContain('in=1200 out=300 cached=800');
      expect(String(wakeup1.req.prompt)).toContain('Implemented feature A cleanly.');
      // Clean noteTurnOrigin on parent wakeup (NO ⚡ prefix!)
      const parentOrigin1 = mock.originNotes.find((o) => o.sessionKey === parentKey);
      expect(parentOrigin1?.origin).toMatchObject({
        kind: 'session',
        fromKey: workerKey1,
        fromTitle: 'vibe-deepseek',
        initiator: 'agent',
        authorRole: 'agent',
      });
      // Finish parent's wakeup turn so parent returns to idle
      mock.emitSettled(parentKey, 'task-2', { text: 'Reviewed Turn 1.' });

      // Live permission downgrade on brain (antigravity switches to 'plan' -> read-only!)
      permState.antigravity = { agentMode: 'plan' };

      // Turn 2 dispatch (fresh: false) -> REUSES workerKey1 with UNIQUE clientRef & UPDATED read-only tier!
      const res2 = await svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'vibe-deepseek', task: 'Review feature A' },
        parentKey,
      );
      expect(res2.ok).toBe(true);
      const body2 = JSON.parse(res2.message);
      expect(mock.promptCalls).toHaveLength(3);
      const req2 = mock.promptCalls[2];
      expect(req2.opts?.presetSessionId).toBeUndefined();
      expect(req2.req.sessionKey).toBe(workerKey1);
      expect(req2.req.naming).toBeUndefined(); // Reused turn does not overwrite existing session title
      expect(req2.req.clientRef).not.toBe(req1.req.clientRef); // Bug 1 fix: unique clientRef!
      expect(req2.req.agentMode).toBe('plan'); // live re-evaluated downgrade!
      expect(svc.getPermissionTier('vibe', workerKey1)).toBe('read-only');
      expect(svc.getVibeMode(workerKey1)).toBe('plan');
      expect(body2).toMatchObject({
        status: 'dispatched',
        workerSessionKey: workerKey1,
        taskId: 'task-3', // New taskId (NOT Turn 1's task-1!)
        reused: true,
        turns: 1,
        inheritedTier: 'read-only',
      });
      // Reused turn does NOT re-call noteSpawnedPrompt
      expect(mock.spawnedPromptCalls).toHaveLength(1);

      // Settle Turn 2 -> parent wakes with Turn 2's reply (NOT Turn 1's reply!)
      mock.emitSettled(workerKey1, 'task-3', { text: 'Turn 2 review: looks good.' });
      await vi.waitFor(() => expect(mock.promptCalls).toHaveLength(4));
      const wakeup2 = mock.promptCalls[3];
      expect(wakeup2.req.sessionKey).toBe(parentKey);
      expect(String(wakeup2.req.prompt)).toContain('reused="true"');
      expect(String(wakeup2.req.prompt)).toContain('turns="2"');
      expect(String(wakeup2.req.prompt)).toContain('Turn 2 review: looks good.');
      expect(String(wakeup2.req.prompt)).not.toContain('Implemented feature A cleanly.');
      mock.emitSettled(parentKey, 'task-4', { text: 'Done.' });

      // Reset via MCP tool -> next call allocates a NEW workerSessionKey with UNIQUE clientRef (Bug 2 fix!)
      const resetRes = await svc.callTool(
        RESET_WORKER_TOOL_NAME,
        { target: 'vibe-deepseek' },
        parentKey,
      );
      expect(resetRes.ok).toBe(true);
      expect(JSON.parse(resetRes.message).removed).toBe(1);

      const res3 = await svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'vibe-deepseek', task: 'Fresh task after reset' },
        parentKey,
      );
      expect(res3.ok).toBe(true);
      expect(mock.promptCalls).toHaveLength(5);
      const req3 = mock.promptCalls[4];
      expect(req3.req.clientRef).not.toBe(req1.req.clientRef);
      expect(req3.req.clientRef).not.toBe(req2.req.clientRef);
      const workerKey3 = `vibe:${req3.opts!.presetSessionId}`;
      expect(workerKey3).not.toBe(workerKey1);
      expect(JSON.parse(res3.message)).toMatchObject({
        status: 'dispatched',
        workerSessionKey: workerKey3,
        taskId: 'task-5',
        reused: false,
      });
      expect(mock.spawnedPromptCalls).toHaveLength(2);
      mock.emitSettled(workerKey3, 'task-5', { text: 'Fresh done.' });
      await vi.waitFor(() => expect(mock.promptCalls).toHaveLength(6));
      expect(String(mock.promptCalls[5].req.prompt)).toContain('Fresh done.');
      expect(mock.adoptedCalls).toHaveLength(0);
    } finally {
      svc.dispose();
    }

    // Verify persistence across service restart (anti-recursion + reuse survives reboot!)
    const svcReloaded = createAgentDispatchService({ host: mock.host, homeDir });
    try {
      const persisted = svcReloaded.listWorkers('antigravity:parent-1');
      expect(persisted).toHaveLength(1);
      expect(svcReloaded.isDelegatedWorker(persisted[0].workerSessionKey)).toBe(true);
    } finally {
      svcReloaded.dispose();
    }
  });

  it('reconciles receipt.sessionKey cleanly on both fresh and reused dispatches (never leaves ghost session keys)', async () => {
    const homeDir = makeTmpDir('kitsune-ad-reconcile-');
    const suppressed: string[] = [];
    let promptIdx = 0;
    const mock = createMockHost({
      prompt: async (req, opts) => {
        mock.promptCalls.push({ req, opts });
        promptIdx += 1;
        if (req.sessionKey === 'antigravity:p-rec') {
          const tid = `parent-task-${promptIdx}`;
          mock.snapshots.set('antigravity:p-rec', { taskId: tid, phase: 'streaming', text: '' });
          mock.liveTaskIds.set('antigravity:p-rec', tid);
          return { sessionKey: 'antigravity:p-rec', taskId: tid };
        }
        // Call 1 (fresh): host ignores presetSessionId and returns a different sessionKey
        if (!req.sessionKey) {
          const realKey = 'vibe:host-assigned-1';
          mock.snapshots.set(realKey, { taskId: 't-fresh-1', phase: 'streaming', text: '' });
          return { sessionKey: realKey, taskId: 't-fresh-1' };
        }
        // Call 2 (reused): simulate Kitsune `enr` mapping native sessionKey -> managed sessionKey
        const managedKey = 'vibe:managed-rebound-2';
        mock.snapshots.set(managedKey, { taskId: 't-reused-2', phase: 'streaming', text: '' });
        return { sessionKey: managedKey, taskId: 't-reused-2' };
      },
    });
    const svc = createAgentDispatchService({
      host: mock.host,
      homeDir,
      suppressTitle: (k) => suppressed.push(k),
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 'vibe-1', alias: 'Vibe', agent: 'vibe', model: null, effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      // Fresh dispatch where host returns vibe:host-assigned-1 instead of vibe:<presetSessionId>
      const r1 = await svc.callTool(DISPATCH_TOOL_NAME, { task: 'Step 1' }, 'antigravity:p-rec');
      expect(r1.ok).toBe(true);
      expect(JSON.parse(r1.message).workerSessionKey).toBe('vibe:host-assigned-1');
      // ZERO ghost key in listWorkers, and native auto-naming is NOT suppressed!
      expect(svc.listWorkers('antigravity:p-rec').map((w) => w.workerSessionKey)).toEqual([
        'vibe:host-assigned-1',
      ]);
      expect(suppressed).toEqual([]);
      expect(mock.originNotes[0]).toMatchObject({ sessionKey: 'vibe:host-assigned-1', taskId: 't-fresh-1' });
      expect(mock.spawnedPromptCalls[0]).toMatchObject({ sessionKey: 'vibe:host-assigned-1', taskId: 't-fresh-1' });

      // Settle on real reconciled key
      mock.emitSettled('vibe:host-assigned-1', 't-fresh-1', { text: 'Fresh reconciled OK' });
      await vi.waitFor(() => expect(mock.promptCalls).toHaveLength(2));
      expect(String(mock.promptCalls[1].req.prompt)).toContain('Fresh reconciled OK');
      mock.emitSettled('antigravity:p-rec', 'parent-task-2', { text: 'ack' });

      // Reused dispatch where host maps vibe:host-assigned-1 -> vibe:managed-rebound-2
      const r2 = await svc.callTool(DISPATCH_TOOL_NAME, { task: 'Step 2' }, 'antigravity:p-rec');
      expect(r2.ok).toBe(true);
      expect(JSON.parse(r2.message)).toMatchObject({
        workerSessionKey: 'vibe:managed-rebound-2',
        reused: true,
      });
      expect(svc.listWorkers('antigravity:p-rec').map((w) => w.workerSessionKey)).toEqual([
        'vibe:managed-rebound-2',
      ]);
      expect(svc.isDelegatedWorker('vibe:managed-rebound-2')).toBe(true);

      mock.emitSettled('vibe:managed-rebound-2', 't-reused-2', { text: 'Reused reconciled OK' });
      await vi.waitFor(() => expect(mock.promptCalls).toHaveLength(4));
      expect(String(mock.promptCalls[3].req.prompt)).toContain('Reused reconciled OK');
    } finally {
      svc.dispose();
    }
  });

  it('coalesces parallel worker wakeups while parent is busy, handles retry backoff, drops reports on user-stopped parent, handles fast-path & reset cancellation, and cleans up on dispose', async () => {
    const homeDir = makeTmpDir('kitsune-ad-async-');
    let parentTransientFails = 0;
    const mock = createMockHost({
      enableClientRefDedup: true,
      prompt: async (req, opts) => {
        if (req.sessionKey === 'antigravity:p-retry' && parentTransientFails < 2) {
          parentTransientFails += 1;
          if (parentTransientFails === 1) {
            return { sessionKey: 'antigravity:p-retry', taskId: '', busy: true };
          }
          throw new Error('此会话正在开始另一轮，请稍后发送。');
        }
        mock.promptCalls.push({ req, opts });
        const agent = String(req.agent || String(req.sessionKey || 'vibe').split(':')[0]);
        const sessionKey =
          typeof req.sessionKey === 'string' && req.sessionKey
            ? req.sessionKey
            : `${agent}:${opts?.presetSessionId || 'auto'}`;
        const taskId = `t-${mock.promptCalls.length}`;
        if (String(req.prompt || '').includes('FAST_PATH_TASK')) {
          // Simulate a sub-1ms synchronous turn settling BEFORE host.prompt resolves
          mock.snapshots.set(sessionKey, { taskId, phase: 'done', text: 'Instant fast-path reply' });
          mock.lastSettled.set(sessionKey, { taskId, phase: 'done', text: 'Instant fast-path reply' });
          return { sessionKey, taskId };
        }
        mock.snapshots.set(sessionKey, { taskId, phase: 'streaming', text: '' });
        mock.liveTaskIds.set(sessionKey, taskId);
        return { sessionKey, taskId };
      },
    });
    const svc = createAgentDispatchService({ host: mock.host, homeDir });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 'claude-1', alias: 'Claude', agent: 'claude', model: 'sonnet', effort: null, roleNote: '', enabled: true },
            { id: 'vibe-1', alias: 'Vibe', agent: 'vibe', model: 'deepseek', effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      // 1) Parallel fan-out while parent is BUSY (streaming) -> reports buffer & coalesce into ONE wakeup on parent settle!
      const pBusy = 'antigravity:p-busy';
      mock.snapshots.set(pBusy, { taskId: 'p-turn-1', phase: 'streaming', text: '' });
      mock.liveTaskIds.set(pBusy, 'p-turn-1');

      const d1 = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Claude', task: 'Write store' }, pBusy)).message);
      const d2 = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'Write tests' }, pBusy)).message);
      // Parallel fresh: true on same target does NOT clobber running Claude reusable slot!
      const d3 = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Claude', task: 'Parallel audit', fresh: true }, pBusy)).message);
      expect(d3.workerSessionKey).not.toBe(d1.workerSessionKey);
      expect(svc.listWorkers(pBusy)).toHaveLength(3);

      // Non-fresh call to already-running Claude returns status: 'busy'
      const busyRes = await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Claude', task: 'Blocked' }, pBusy);
      expect(busyRes.ok).toBe(false);
      expect(JSON.parse(busyRes.message).status).toBe('busy');

      // d1 and d2 settle while parent is still busy (d3 still running!)
      mock.emitSettled(d1.workerSessionKey, d1.taskId, { text: 'Store written' });
      mock.emitSettled(d2.workerSessionKey, d2.taskId, { text: 'Tests written' });
      await new Promise((r) => setTimeout(r, 90));
      // Parent is still busy -> ZERO wakeup calls fired yet!
      expect(mock.promptCalls.filter((c) => c.req.sessionKey === pBusy)).toHaveLength(0);

      // Parent settles while d3 is STILL running -> Wait-All Barrier HOLDS [d1, d2] until d3 also settles!
      mock.emitSettled(pBusy, 'p-turn-1', { text: 'Waiting for workers...' });
      await new Promise((r) => setTimeout(r, 110));
      expect(mock.promptCalls.filter((c) => c.req.sessionKey === pBusy)).toHaveLength(0);

      // Now d3 settles -> ONE single combined coalesced wakeup containing d1, d2, AND d3 (zero intermediate wakeups!),
      // and parallel d3 auto-evicts without clobbering d1's reusable slot!
      mock.emitSettled(d3.workerSessionKey, d3.taskId, { text: 'Audit complete' });
      await vi.waitFor(() =>
        expect(mock.promptCalls.filter((c) => c.req.sessionKey === pBusy)).toHaveLength(1),
      );
      const combinedWakeup = mock.promptCalls.find((c) => c.req.sessionKey === pBusy)!;
      const combinedText = String(combinedWakeup.req.prompt);
      expect(combinedText).toContain('target="Claude"');
      expect(combinedText).toContain('Store written');
      expect(combinedText).toContain('target="Vibe"');
      expect(combinedText).toContain('Tests written');
      expect(combinedText).toContain('Audit complete');
      expect(combinedText).not.toContain('<dispatch-pending');
      expect(svc.listWorkers(pBusy).map((w) => w.workerSessionKey).sort()).toEqual(
        [d1.workerSessionKey, d2.workerSessionKey].sort(),
      );
      expect(svc.isDelegatedWorker(d3.workerSessionKey)).toBe(true);

      // 2) User-stopped parent: drop buffered reports so we NEVER wake a user-stopped parent!
      //    (a) Via failure { stoppedByUser: true } / Interrupted by user
      const pStop = 'antigravity:p-stopped';
      mock.snapshots.set(pStop, { taskId: 'p-stop-1', phase: 'streaming', text: '' });
      mock.liveTaskIds.set(pStop, 'p-stop-1');
      const dStop = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'Work' }, pStop)).message);
      mock.emitSettled(dStop.workerSessionKey, dStop.taskId, { text: 'Should be dropped' });
      await new Promise((r) => setTimeout(r, 80));
      mock.userStoppedTurns.set(pStop, 'p-stop-1');
      mock.emitSettled(pStop, 'p-stop-1', { error: 'Interrupted by user.' }, { stoppedByUser: true });
      await new Promise((r) => setTimeout(r, 120));
      expect(mock.promptCalls.filter((c) => c.req.sessionKey === pStop)).toHaveLength(0);

      //    (b) Real Kitsune behavior: LDt returns failure = null when userStoppedTurns matches taskId!
      const pStop2 = 'antigravity:p-stopped-real';
      mock.snapshots.set(pStop2, { taskId: 'p-stop-2', phase: 'streaming', text: '' });
      mock.liveTaskIds.set(pStop2, 'p-stop-2');
      const dStop2 = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'Work 2' }, pStop2)).message);
      mock.emitSettled(dStop2.workerSessionKey, dStop2.taskId, { text: 'Also dropped' });
      await new Promise((r) => setTimeout(r, 80));
      mock.userStoppedTurns.set(pStop2, 'p-stop-2');
      mock.emitSettled(pStop2, 'p-stop-2', { text: '' }, null);
      await new Promise((r) => setTimeout(r, 120));
      expect(mock.promptCalls.filter((c) => c.req.sessionKey === pStop2)).toHaveLength(0);

      // 2c) Parent with active interactive approval/ask_user prompt (`interactions.length > 0`) is treated as busy
      const pInteract = 'antigravity:p-interact';
      mock.snapshots.set(pInteract, {
        taskId: 'p-int-1',
        phase: 'done',
        text: '',
        interactions: [{ promptId: 'ask-1', kind: 'ask_user', title: 'Confirm?' }],
      });
      const dInt = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'Work int' }, pInteract)).message);
      mock.emitSettled(dInt.workerSessionKey, dInt.taskId, { text: 'Wait for interaction' });
      await new Promise((r) => setTimeout(r, 100));
      expect(mock.promptCalls.filter((c) => c.req.sessionKey === pInteract)).toHaveLength(0);
      // Once interaction clears and parent settles, buffered report delivers cleanly
      mock.emitSettled(pInteract, 'p-int-1', { text: 'Answered', interactions: [] });
      await vi.waitFor(() =>
        expect(mock.promptCalls.filter((c) => c.req.sessionKey === pInteract)).toHaveLength(1),
      );

      // 3) resetWorker cancels running worker AND prevents late settlement from waking parent,
      //    AND prunes already-buffered undelivered reports from reset workers!
      const pCancel = 'antigravity:p-cancel';
      const dCancel = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'Cancel me' }, pCancel)).message);
      await svc.resetWorker({ workerSessionKey: dCancel.workerSessionKey });
      expect(mock.stoppedKeys).toContain(dCancel.workerSessionKey);
      mock.emitSettled(dCancel.workerSessionKey, dCancel.taskId, { text: 'Late ghost completion' });
      await new Promise((r) => setTimeout(r, 100));
      expect(mock.promptCalls.filter((c) => c.req.sessionKey === pCancel)).toHaveLength(0);

      // Prune buffered report while parent is busy
      const pPrune = 'antigravity:p-prune';
      mock.snapshots.set(pPrune, { taskId: 'p-prune-1', phase: 'streaming', text: '' });
      mock.liveTaskIds.set(pPrune, 'p-prune-1');
      const dPrune = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'Prune buffered' }, pPrune)).message);
      mock.emitSettled(dPrune.workerSessionKey, dPrune.taskId, { text: 'Buffered then reset' });
      await vi.waitFor(() => expect(svc.listWorkers(pPrune)[0]?.status).toBe('idle'));
      await svc.resetWorker({ workerSessionKey: dPrune.workerSessionKey });
      mock.emitSettled(pPrune, 'p-prune-1', { text: 'Parent done' });
      await new Promise((r) => setTimeout(r, 100));
      expect(mock.promptCalls.filter((c) => c.req.sessionKey === pPrune)).toHaveLength(0);

      // 3b) Worker error with Kitsune LDt failure object renders clean error text (never [object Object])
      const pErr = 'antigravity:p-err';
      const dErr = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'Fail cleanly' }, pErr)).message);
      mock.emitSettled(dErr.workerSessionKey, dErr.taskId, { text: '' }, { error: 'Quota exceeded', incomplete: false, text: null });
      await vi.waitFor(() =>
        expect(mock.promptCalls.filter((c) => c.req.sessionKey === pErr)).toHaveLength(1),
      );
      const errPrompt = String(mock.promptCalls.find((c) => c.req.sessionKey === pErr)!.req.prompt);
      expect(errPrompt).toContain('status="error"');
      expect(errPrompt).toContain('Error: Quota exceeded');
      expect(errPrompt).not.toContain('[object Object]');

      // 4) Fast-path race check: synchronous completion inside host.prompt still wakes parent!
      const pFast = 'antigravity:p-fast';
      await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'FAST_PATH_TASK' }, pFast);
      await vi.waitFor(() =>
        expect(mock.promptCalls.filter((c) => c.req.sessionKey === pFast)).toHaveLength(1),
      );
      expect(String(mock.promptCalls.find((c) => c.req.sessionKey === pFast)!.req.prompt)).toContain(
        'Instant fast-path reply',
      );

      // 5) Transient busy + directDispatching retry backoff (300ms -> 600ms -> succeeds!)
      const pRetry = 'antigravity:p-retry';
      const dRetry = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'Retry me' }, pRetry)).message);
      mock.emitSettled(dRetry.workerSessionKey, dRetry.taskId, { text: 'Delivered after backoff' });
      await vi.waitFor(
        () => expect(mock.promptCalls.filter((c) => c.req.sessionKey === pRetry)).toHaveLength(1),
        { timeout: 3000 },
      );
      expect(parentTransientFails).toBe(2);
      expect(String(mock.promptCalls.find((c) => c.req.sessionKey === pRetry)!.req.prompt)).toContain(
        'Delivered after backoff',
      );

      // 6) Schedule a pending delivery right before dispose() -> timer must be cancelled and NEVER fire!
      const pDisposed = 'antigravity:p-disposed';
      const dDisposed = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'Before dispose' }, pDisposed)).message);
      mock.emitSettled(dDisposed.workerSessionKey, dDisposed.taskId, { text: 'Must not fire post-dispose' });
    } finally {
      svc.dispose();
    }

    await new Promise((r) => setTimeout(r, 120));
    expect(mock.promptCalls.filter((c) => c.req.sessionKey === 'antigravity:p-disposed')).toHaveLength(0);
    // dispose() unsubscribes onTurnSettled cleanly
    expect(mock.settledListeners.size).toBe(0);
  });

  it('extracts changed files across all Kitsune toolCall formats (JSON string, truncated JSON, flat stat, apply_patch, unified diff, summary, subAgents) and ignores legacy timeoutSec', () => {
    const files = extractChangedFilesFromToolCalls(
      [
        // Legacy stat.files accumulation
        { name: 'Edit', stat: { files: [{ path: 'a.ts', added: 3, removed: 1 }] } },
        { name: 'Edit', stat: { files: [{ path: 'a.ts', added: 2, removed: 0 }] } },
        // Object input
        { name: 'Write', input: { path: 'b.ts' } },
        // Non-mutation Read ignored
        { name: 'Read', input: { path: 'ignored.ts' } },
        // Claude JSON-string input + flat stat.{added, removed}
        {
          name: 'Write',
          status: 'done',
          input: JSON.stringify({ file_path: 'src/store.js', content: 'export const x = 1;' }),
          stat: { added: 42, removed: 0 },
        },
        // Truncated JSON string (Kitsune tTi) with Windows escaped backslashes + flat stat
        {
          name: 'edit_file',
          status: 'done',
          input: '{"file_path":"D:\\\\repo\\\\src\\\\win.ts","old_string":"a","new_string":"very long truncated...',
          stat: { added: 5, removed: 2 },
        },
        // Codex fileChange / apply_patch with *** Add/Update/Move to/Delete File:
        {
          name: 'fileChange',
          status: 'done',
          input:
            '*** Begin Patch\n*** Add File: src/cli.js\n+console.log(1)\n*** Update File: src/store.js\n@@ -1 +1 @@\n-a\n+b\n*** Move to File: src/moved.js\n*** End Patch',
          stat: { added: 10, removed: 1 },
        },
        // Unified diff +++ b/ fallback (ignores /dev/null)
        {
          name: 'apply_patch',
          input: '--- a/src/diff.ts\n+++ b/src/diff.ts\n@@ -1 +1 @@\n-old\n+new\n+++ /dev/null\n',
        },
        // call.summary fallback
        {
          name: 'write_to_file',
          input: '',
          summary: 'Write src/from-summary.ts (+8 -1)',
          stat: { added: 8, removed: 1 },
        },
        // Prose summary with no file path is ignored
        {
          name: 'replace_file_content',
          input: '',
          summary: 'Updated several things',
        },
        // Failed & running tool calls are strictly skipped
        {
          name: 'Write',
          status: 'failed',
          input: JSON.stringify({ file_path: 'src/failed.ts' }),
          stat: { added: 99, removed: 0 },
        },
        {
          name: 'Edit',
          status: 'running',
          input: JSON.stringify({ file_path: 'src/running.ts' }),
        },
        // Normalized tool name (search_replace) with TargetFile
        {
          name: 'search_replace',
          input: JSON.stringify({ TargetFile: 'src/vibe.py' }),
          stat: { added: 3, removed: 3 },
        },
      ],
      [
        {
          tools: [
            {
              name: 'multi_replace_file_content',
              status: 'done',
              input: JSON.stringify({ filePath: 'src/subagent.ts' }),
              stat: { added: 7, removed: 2 },
            },
          ],
        },
      ],
    );

    expect(files).toEqual([
      { path: 'a.ts', added: 5, removed: 1 },
      { path: 'b.ts' },
      { path: 'src/store.js', added: 52, removed: 1 },
      { path: 'D:\\repo\\src\\win.ts', added: 5, removed: 2 },
      { path: 'src/cli.js', added: 10, removed: 1 },
      { path: 'src/moved.js', added: 10, removed: 1 },
      { path: 'src/diff.ts' },
      { path: 'src/from-summary.ts', added: 8, removed: 1 },
      { path: 'src/vibe.py', added: 3, removed: 3 },
      { path: 'src/subagent.ts', added: 7, removed: 2 },
    ]);

    const pA = buildDispatchPolicyPrompt(
      [
        { id: 'b', alias: 'B', agent: 'vibe', model: null, effort: null, roleNote: '', enabled: true },
        { id: 'a', alias: 'A', agent: 'claude', model: 'sonnet', effort: 'high', roleNote: 'Review', enabled: true },
      ],
      '  Always run unit tests after edits.  ',
    );
    const pB = buildDispatchPolicyPrompt(
      [
        { id: 'a', alias: 'A', agent: 'claude', model: 'sonnet', effort: 'high', roleNote: 'Review', enabled: true },
        { id: 'b', alias: 'B', agent: 'vibe', model: null, effort: null, roleNote: '', enabled: true },
      ],
      'Always run unit tests after edits.',
    );
    expect(pA).toBe(pB);
    expect(pA).toContain('<agent-dispatch mode="active">');
    expect(pA).toContain('<custom-dispatch-rules>\nAlways run unit tests after edits.\n</custom-dispatch-rules>');
    const pBase = buildDispatchPolicyPrompt([
      { id: 'a', alias: 'A', agent: 'claude', model: 'sonnet', effort: 'high', roleNote: 'Review', enabled: true },
    ]);
    expect(pBase).not.toContain('<custom-dispatch-rules>');
    expect(pBase.length).toBeLessThan(1150);
    expect(pA.length).toBeLessThan(1350);

    // Sanitizer upgrades legacy on-demand, trims & clamps customPrompt at 2000 chars, and silently ignores legacy timeoutSec
    const longPrompt = 'x'.repeat(2500);
    const sanitized = sanitizeCliDispatchConfig({
      enabled: true,
      triggerMode: 'on-demand',
      timeoutSec: 600,
      customPrompt: `  ${longPrompt}  `,
      targets: [],
    });
    expect(sanitized.triggerMode).toBe('active');
    expect(sanitized.customPrompt).toHaveLength(2000);
    expect('timeoutSec' in sanitized).toBe(false);

    // Loading legacy agent-dispatch.json with timeoutSec on disk succeeds silently
    const legacyDir = makeTmpDir('kitsune-ad-legacy-');
    fs.writeFileSync(
      path.join(legacyDir, 'agent-dispatch.json'),
      JSON.stringify({
        version: 1,
        byAgent: {
          antigravity: {
            enabled: true,
            triggerMode: 'on-demand',
            reuseSession: true,
            timeoutSec: 300,
            targets: [{ id: 't1', alias: 'Claude', agent: 'claude', model: null, effort: null, roleNote: '', enabled: true }],
          },
        },
      }),
      'utf8',
    );
    const legacySvc = createAgentDispatchService({ homeDir: legacyDir, registerGlobalBridge: false });
    try {
      const loaded = legacySvc.loadConfig();
      expect(loaded.byAgent.antigravity.enabled).toBe(true);
      expect(loaded.byAgent.antigravity.triggerMode).toBe('active');
      expect('timeoutSec' in loaded.byAgent.antigravity).toBe(false);
    } finally {
      legacySvc.dispose();
    }
  });

  it('handles mid-session toggle transitions (OFF->ON->edit->OFF->ON) with zero steady-state cache busting across all drivers', async () => {
    const homeDir = makeTmpDir('kitsune-ad-toggle-');
    const mock = createMockHost();
    const svc = createAgentDispatchService({ host: mock.host, homeDir });

    try {
      const agyKey = 'antigravity:sess-toggle';
      const codexKey = 'codex:sess-toggle';
      const claudeKey = 'claude:sess-toggle';

      // Start OFF on Turn 1 & Turn 2 -> 0 bytes, MCP sig '0'
      expect(svc.getPolicyPrompt('antigravity', agyKey, true)).toEqual({ system: '', prefix: '' });
      expect(svc.getPolicyPrompt('antigravity', agyKey, false)).toEqual({ system: '', prefix: '' });
      expect(svc.getMcpSignature('antigravity', agyKey)).toBe('0');
      expect(svc.getPolicyPrompt('codex', codexKey, true)).toEqual({ system: '', prefix: '' });

      // Toggle ON mid-session at Turn 3 (isFirstTurn = false!) for Antigravity & Codex
      const mkCfg = (enabled: boolean, model = 'deepseek-v4-1-flash-1017', customPrompt = '') => ({
        enabled,
        triggerMode: 'active' as const,
        reuseSession: true,
        customPrompt,
        targets: [
          {
            id: 'vibe-1',
            alias: 'Vibe',
            agent: 'vibe',
            model,
            effort: 'high',
            roleNote: 'Fast coding',
            enabled: true,
          },
        ],
      });
      await svc.saveConfig({ agent: 'antigravity', config: mkCfg(true) });
      await svc.saveConfig({ agent: 'codex', config: mkCfg(true) });

      // Turn 3 (OFF -> ON): injects active policy ONCE in prefix (system stays '' even for Codex!)
      const agyT3 = svc.getPolicyPrompt('antigravity', agyKey, false);
      expect(agyT3.system).toBe('');
      expect(agyT3.prefix).toContain('<agent-dispatch mode="active">');
      const codexT3 = svc.getPolicyPrompt('codex', codexKey, false);
      expect(codexT3.system).toBe('');
      expect(codexT3.prefix).toContain('<agent-dispatch mode="active">');

      const sigOn1 = svc.getMcpSignature('antigravity', agyKey);
      expect(sigOn1).toMatch(/^1-[0-9a-f]{8}$/);

      // Turn 4 (steady-state ON): 0 bytes injected -> 100% KV cache preserved!
      expect(svc.getPolicyPrompt('antigravity', agyKey, false)).toEqual({ system: '', prefix: '' });
      expect(svc.getPolicyPrompt('codex', codexKey, false)).toEqual({ system: '', prefix: '' });
      expect(svc.getMcpSignature('antigravity', agyKey)).toBe(sigOn1);

      // Turn 5 (customPrompt edit only -> on:A -> on:B): re-injects policy ONCE with custom rules, MCP sig stays stable
      await svc.saveConfig({ agent: 'antigravity', config: mkCfg(true, 'deepseek-v4-1-flash-1017', 'Always write tests.') });
      const agyT5 = svc.getPolicyPrompt('antigravity', agyKey, false);
      expect(agyT5.system).toBe('');
      expect(agyT5.prefix).toContain('Always write tests.');
      expect(svc.getMcpSignature('antigravity', agyKey)).toBe(sigOn1);
      // Turn 6 steady-state again -> 0 bytes
      expect(svc.getPolicyPrompt('antigravity', agyKey, false)).toEqual({ system: '', prefix: '' });

      // Turn 7 (target model change -> MCP sig changes so tools/list refreshes!)
      await svc.saveConfig({ agent: 'antigravity', config: mkCfg(true, 'codestral-2508', 'Always write tests.') });
      const sigOn2 = svc.getMcpSignature('antigravity', agyKey);
      expect(sigOn2).toMatch(/^1-[0-9a-f]{8}$/);
      expect(sigOn2).not.toBe(sigOn1);
      expect(svc.getPolicyPrompt('antigravity', agyKey, false).prefix).toContain('model="codestral-2508"');

      // Turn 8 (toggle ON -> OFF): emits 1-line disabled notice ONCE, MCP sig flips back to '0'
      await svc.saveConfig({ agent: 'antigravity', config: mkCfg(false) });
      expect(svc.getMcpSignature('antigravity', agyKey)).toBe('0');
      expect(svc.getPolicyPrompt('antigravity', agyKey, false)).toEqual({
        system: '',
        prefix: DISPATCH_DISABLED_NOTICE,
      });
      // Turn 9 (steady-state OFF): 0 bytes
      expect(svc.getPolicyPrompt('antigravity', agyKey, false)).toEqual({ system: '', prefix: '' });

      // Turn 10 (toggle OFF -> ON again): injects active policy ONCE again!
      await svc.saveConfig({ agent: 'antigravity', config: mkCfg(true) });
      expect(svc.getPolicyPrompt('antigravity', agyKey, false).prefix).toContain('<agent-dispatch mode="active">');

      // Claude lifecycle: byte-identical system on steady-state, prefix on mid-session customPrompt change, disabled notice ONCE on OFF
      await svc.saveConfig({ agent: 'claude', config: mkCfg(true) });
      const cT1 = svc.getPolicyPrompt('claude', claudeKey, true);
      expect(cT1.system).toContain('<agent-dispatch mode="active">');
      expect(cT1.prefix).toBe('');
      expect(svc.getPolicyPrompt('claude', claudeKey, false)).toEqual(cT1);
      await svc.saveConfig({ agent: 'claude', config: mkCfg(true, 'deepseek-v4-1-flash-1017', 'Keep diffs minimal.') });
      const cT3 = svc.getPolicyPrompt('claude', claudeKey, false);
      expect(cT3.system).toContain('Keep diffs minimal.');
      expect(cT3.prefix).toContain('Keep diffs minimal.');
      const cT4 = svc.getPolicyPrompt('claude', claudeKey, false);
      expect(cT4.system).toContain('Keep diffs minimal.');
      expect(cT4.prefix).toBe('');
      await svc.saveConfig({ agent: 'claude', config: mkCfg(false) });
      expect(svc.getPolicyPrompt('claude', claudeKey, false)).toEqual({
        system: '',
        prefix: DISPATCH_DISABLED_NOTICE,
      });
      expect(svc.getPolicyPrompt('claude', claudeKey, false)).toEqual({ system: '', prefix: '' });
    } finally {
      svc.dispose();
    }
  });

  it('maintains worker list hygiene: evicts superseded & non-reusable settled workers while preserving anti-recursion, and reset-worker returns global workers', async () => {
    const homeDir = makeTmpDir('kitsune-ad-hygiene-');
    const mock = createMockHost();
    const { app, invoke } = createFakeHonoApp();
    const mounted = mountAgentDispatch({ app, host: mock.host, homeDir });
    const svc = mounted.service;

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            {
              id: 'vibe-1',
              alias: 'Vibe',
              agent: 'vibe',
              model: 'deepseek-v4-1-flash-1017',
              effort: null,
              roleNote: '',
              enabled: true,
            },
          ],
        },
      });

      // 1) Parent A Turn 1 -> workerA1; fresh: true -> workerA2 evicts superseded idle workerA1 from listWorkers()
      const rA1 = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { task: 'Task A1' }, 'antigravity:parent-A')).message);
      const workerA1 = rA1.workerSessionKey;
      mock.emitSettled(workerA1, rA1.taskId, { text: 'done A1' });
      await vi.waitFor(() => expect(svc.listWorkers('antigravity:parent-A')[0]?.status).toBe('idle'));
      expect(svc.listWorkers()).toHaveLength(1);

      const rA2 = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { task: 'Task A2', fresh: true }, 'antigravity:parent-A')).message);
      const workerA2 = rA2.workerSessionKey;
      expect(workerA2).not.toBe(workerA1);
      mock.emitSettled(workerA2, rA2.taskId, { text: 'done A2' });
      await vi.waitFor(() => expect(svc.listWorkers('antigravity:parent-A')[0]?.status).toBe('idle'));

      // Only workerA2 in listWorkers(), yet workerA1 is STILL recognized as a delegated worker!
      expect(svc.listWorkers().map((w) => w.workerSessionKey)).toEqual([workerA2]);
      expect(svc.isDelegatedWorker(workerA1)).toBe(true);
      expect(svc.getMcpSignature('vibe', workerA1)).toBe('0');

      // 2) Parent B creates workerB1 -> total 2 workers globally
      const rB1 = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { task: 'Task B1' }, 'antigravity:parent-B')).message);
      const workerB1 = rB1.workerSessionKey;
      mock.emitSettled(workerB1, rB1.taskId, { text: 'done B1' });
      await vi.waitFor(() => expect(svc.listWorkers('antigravity:parent-B')[0]?.status).toBe('idle'));
      expect(svc.listWorkers()).toHaveLength(2);

      // 3) POST /api/agent-dispatch/reset-worker for parent-A must return GLOBAL workers (still containing workerB1!)
      const resetHttp = await invoke('POST', '/api/agent-dispatch/reset-worker', {
        body: { parentSessionKey: 'antigravity:parent-A' },
      });
      expect(resetHttp.status).toBe(200);
      expect(resetHttp.data).toMatchObject({ ok: true, removed: 1 });
      const returnedWorkers = (resetHttp.data as { workers: Array<{ workerSessionKey: string }> }).workers;
      expect(returnedWorkers.map((w) => w.workerSessionKey)).toEqual([workerB1]);
      expect(svc.isDelegatedWorker(workerA2)).toBe(true);

      // 4) reuseSession: false -> visible while running, auto-evicted once settled, anti-recursion preserved
      await svc.saveConfig({
        agent: 'claude',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: false,
          customPrompt: '',
          targets: [
            {
              id: 'vibe-ephemeral',
              alias: 'Vibe Ephemeral',
              agent: 'vibe',
              model: null,
              effort: null,
              roleNote: '',
              enabled: true,
            },
          ],
        },
      });
      const rEph = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { task: 'One-shot task' }, 'claude:parent-C')).message);
      const workerEph = rEph.workerSessionKey;
      // Running ephemeral worker is visible in listWorkers()
      expect(svc.listWorkers('claude:parent-C').map((w) => w.workerSessionKey)).toEqual([workerEph]);
      mock.emitSettled(workerEph, rEph.taskId, { text: 'one-shot done' });
      // Once settled, non-reusable worker is evicted from listWorkers() while anti-recursion stays active!
      await vi.waitFor(() => expect(svc.listWorkers('claude:parent-C')).toEqual([]));
      expect(svc.isDelegatedWorker(workerEph)).toBe(true);
    } finally {
      mounted.dispose();
    }

    // Verify knownWorkerKeys survives restart so evicted/reset workers NEVER regain dispatch tools
    const svcReloaded = createAgentDispatchService({ host: mock.host, homeDir });
    try {
      expect(svcReloaded.listWorkers()).toHaveLength(1);
      const rawDisk = JSON.parse(fs.readFileSync(path.join(homeDir, 'agent-dispatch-workers.json'), 'utf8'));
      expect(Array.isArray(rawDisk.knownWorkerKeys)).toBe(true);
      expect(rawDisk.knownWorkerKeys.length).toBeGreaterThanOrEqual(4);
      for (const k of rawDisk.knownWorkerKeys) {
        expect(svcReloaded.isDelegatedWorker(k)).toBe(true);
      }
    } finally {
      svcReloaded.dispose();
    }
  });
});

// ============================================================================
// 4. purify-server.mjs Idempotency + All 8 Mistral Vibe Fixes & Dispatch Hooks
// ============================================================================

describe('purify-server.mjs: 100% Idempotency, All 8 Mistral Vibe Bug Fixes & Agent Dispatch Hooks', () => {
  let patchedSrc = '';

  it('patches vendor/server-main.cjs cleanly (Pass 1), is 100% idempotent (Pass 2), and passes vm.Script', async () => {
    const modPath = '../scripts/purify-server.mjs';
    const mod = (await import(modPath)) as {
      purifyServerMainContent: (
        src: string,
        targetVersion?: string,
      ) => { src: string; changed: boolean; report: Record<string, unknown> };
    };
    const original = fs.readFileSync(serverMainPath, 'utf8');
    const pass1 = mod.purifyServerMainContent(original);
    patchedSrc = pass1.src;

    const expectedKeys = [
      // Vibe 8 fixes
      'vibeWarmDriver',
      'vibeHostDriverRef',
      'vibeHostReleaseIdleWarm',
      'vibeMcpBkc',
      'vibeAskUsersWrap',
      'vibeEnsureConfigHardened',
      'vibeApplySelectionHardened',
      'vibeUsageTotalsFix',
      'vibeProxyAwareModelsFetch',
      'vibeThinkingProbeEnsureConfig',
      'vibePersistNativeIds',
      'vibeAccountEnvRegex',
      'vibeModelsEnvRegex',
      // Agent Dispatch runtime hooks
      'worklogMount',
      'dispatchPermContext',
      'dispatchPermClaude',
      'dispatchPermCodexThread',
      'dispatchPermCodexFull',
      'dispatchPermAntigravity',
      'dispatchPermScr',
      'dispatchPermKimiMode',
      'dispatchPermZcode',
      'dispatchPermQwen',
      'dispatchPermCodebuddy',
      'dispatchPolicyPrompt',
      'dispatchMcpList',
      'dispatchMcpCall',
      'dispatchMcpKeepalive',
      'dispatchMcpCancel',
      'dispatchMcpSigBdr',
      'dispatchAgyHandshakeFacts',
      'dispatchPiEnv',
      'dispatchDshEnv',
      'dispatchDeleteSession',
      'dispatchParentBackgroundJobs',
      'dispatchParentStop',
      // Telemetry fixes
      'ttfbExpose',
      'telemetryRunnerTtfbField',
      'telemetryRunnerTtfbCapture',
      'telemetryUveTtfbAndModelMs',
      'telemetryOmiLmiTtfb',
      'telemetryListCallsMainTtfb',
      'telemetryBbtLastStep',
      'telemetrySneSpent',
      'telemetrySneStepThought',
      'telemetryNbtUsageThought',
      'telemetryFaeReportCalls',
      'telemetryFaeTurnUsage',
      'telemetryAcLongTurnTotal',
    ];
    for (const k of expectedKeys) {
      expect(['patched', 'already-patched'], `report.${k}`).toContain(pass1.report[k]);
    }

    // Pass 2 idempotency
    const pass2 = mod.purifyServerMainContent(pass1.src);
    expect(pass2.changed).toBe(false);
    expect(pass2.src).toBe(pass1.src);
    for (const k of expectedKeys) {
      expect(pass2.report[k], `pass2.report.${k}`).toBe('already-patched');
    }

    // Syntax check on full bundle
    expect(() => new vm.Script(pass1.src, { filename: 'v125-server-main.cjs' })).not.toThrow();
  });

  it('verifies Vibe Fix #1/#2/#7: warmMax, handshakeFacts, no VIBE_ACTIVE_MODEL eviction, BKc + askUsers.wrap, thinking probe ensureConfig', () => {
    expect(patchedSrc).toContain('warmMax:liteVibeWarmMax,reapChildGroups:true,cancelSettleMs:5e3');
    expect(patchedSrc).toContain('handshakeFacts(input){');
    expect(patchedSrc).toContain('this["vibeDriver"]=j10["vibe"]');
    expect(patchedSrc).toContain(
      'a10==="vibe"?await this["vibeDriver"]?.["releaseIdleWarm"]("agent update"):a10==="kitsune"&&await this["kitsuneDriver"]?.["releaseIdleWarm"]("agent update")',
    );
    expect(patchedSrc).toContain(
      'BKc=new Set(["kitsune","grok","opencode","kimi","zcode","antigravity","codebuddy","vibe"])',
    );
    expect(patchedSrc).toContain('b10["askUsers"]["wrap"](a10["vibe"])');
    expect(patchedSrc).toContain(
      'if (selectedModel && typeof liteVibeEnsureModelInConfig === "function") liteVibeEnsureModelInConfig(env.VIBE_HOME, selectedModel);',
    );

    // Ensure _vibeEnv no longer injects VIBE_ACTIVE_MODEL into spawn env
    const drvIdx = patchedSrc.indexOf('function makeMistralVibeDriver(command,log){');
    const drvBlock = extractBalancedBlock(patchedSrc, drvIdx);
    expect(drvBlock).not.toContain('VIBE_ACTIVE_MODEL');

    // Execute liteVibeWarmMax in VM
    const warmIdx = patchedSrc.indexOf('function liteVibeWarmMax(){');
    const warmBlock = extractBalancedBlock(patchedSrc, warmIdx);
    const runWarm = (env: Record<string, string | undefined>) =>
      vm.runInNewContext(`${warmBlock}; liteVibeWarmMax();`, {
        process: { env },
        S8: () => 2,
      });
    expect(runWarm({})).toBe(2);
    expect(runWarm({ JAY_VIBE_WARM: '0' })).toBe(0);
    expect(runWarm({ JAY_VIBE_WARM_MAX: '3' })).toBe(3);
  });

  it('verifies Vibe Fix #3: liteVibeEnsureModelInConfig handles CRLF, BOM, comments, section scoping & cold native cache', () => {
    const idx = patchedSrc.indexOf('function liteVibeEnsureModelInConfig(');
    const block = extractBalancedBlock(patchedSrc, idx);
    const fn = vm.runInNewContext(`${block}; liteVibeEnsureModelInConfig`, {
      require,
      process,
      liteStripWinLongPath: (s: string) => s,
      liteVibeCache: null, // cold boot!
      liteVibeLastNativeIds: new Set(['mistral-large-4-0']),
    }) as (dir: string, modelId: string) => boolean;

    const dir = makeTmpDir('kitsune-vibe-fix3-');
    const cfgPath = path.join(dir, 'config.toml');

    // Cold cache must still skip known built-in native models & persisted native IDs
    expect(fn(dir, 'devstral-2')).toBe(false);
    expect(fn(dir, 'mistral-large-4-0')).toBe(false);

    // BOM + CRLF + [[providers]] with same name must NOT prevent adding [[models]]
    fs.writeFileSync(
      cfgPath,
      '\uFEFF[[providers]]\r\nname = "deepseek-v4-1-flash-1017"\r\n\r\n[[models]]\r\nname = "codestral-2508" # existing\r\nalias = "codestral-2508"\r\n',
      'utf8',
    );
    // Existing CRLF + comment entry inside [[models]] must NOT duplicate
    expect(fn(dir, 'codestral-2508')).toBe(false);
    // Same name only in [[providers]] MUST be added to [[models]]
    expect(fn(dir, 'deepseek-v4-1-flash-1017')).toBe(true);
    // Re-running after write is idempotent even with CRLF
    expect(fn(dir, 'deepseek-v4-1-flash-1017')).toBe(false);
    const finalToml = fs.readFileSync(cfgPath, 'utf8');
    expect(finalToml.match(/alias = "deepseek-v4-1-flash-1017"/g)).toHaveLength(1);
    expect(finalToml.startsWith('\uFEFF')).toBe(false);
  });

  it('verifies Vibe config.toml inline models = [...] handling, mixed-file auto-healing, deduplication, thinking preservation & _vibeEnv heal hook', () => {
    const idx = patchedSrc.indexOf('function liteVibeEnsureModelInConfig(');
    const block = extractBalancedBlock(patchedSrc, idx);
    const makeFn = (opts?: { lastNativeIds?: Set<string> | null; cacheNativeIds?: Set<string> | null }) =>
      vm.runInNewContext(`${block}; liteVibeEnsureModelInConfig`, {
        require,
        process,
        liteStripWinLongPath: (s: string) => s,
        liteVibeCache: opts?.cacheNativeIds ? { _nativeIds: opts.cacheNativeIds } : null,
        liteVibeLastNativeIds: opts?.lastNativeIds ?? null,
      }) as (dir: string, modelId?: string) => boolean;

    const fn = makeFn({ lastNativeIds: new Set(['probe-native-model']) });

    // 1) Cold-boot built-in native models (including Vibe 3.1.4 mistral-large-4-0 & mistral-medium-3.5) + persisted native IDs
    const cleanDir = makeTmpDir('kitsune-vibe-native-');
    expect(fn(cleanDir, 'mistral-large-4-0')).toBe(false);
    expect(fn(cleanDir, 'mistral-medium-3.5')).toBe(false);
    expect(fn(cleanDir, 'probe-native-model')).toBe(false);
    expect(fn(cleanDir, '')).toBe(false);
    expect(fs.existsSync(path.join(cleanDir, 'config.toml'))).toBe(false);

    // 2) Exact production crash: mixed inline models = [...] + [[models]] auto-heals even for empty/native modelId
    const mixedDir = makeTmpDir('kitsune-vibe-mixed-');
    const mixedCfg = path.join(mixedDir, 'config.toml');
    fs.writeFileSync(
      mixedCfg,
      [
        'models = [',
        '    { thinking = "high", alias = "mistral-large-4-0" },',
        ']',
        '',
        '[[models]]',
        'name = "mistral-large-4-0"',
        'provider = "mistral"',
        'alias = "mistral-large-4-0"',
        '',
      ].join('\n'),
      'utf8',
    );
    expect(fn(mixedDir, '')).toBe(true); // heals even with empty modelId!
    expect(fn(mixedDir, 'mistral-large-4-0')).toBe(false); // 100% idempotent after heal
    expect(fn(mixedDir, '')).toBe(false);
    const healedExact = fs.readFileSync(mixedCfg, 'utf8');
    expect(healedExact).not.toMatch(/^\s*models\s*=\s*\[/m);
    expect(healedExact.match(/^\[\[models\]\]/gm)).toHaveLength(1);
    expect(healedExact).toContain('name = "mistral-large-4-0"');
    expect(healedExact).toContain('provider = "mistral"');
    expect(healedExact).toContain('alias = "mistral-large-4-0"');
    expect(healedExact).toContain('thinking = "high"');

    // 3) Mixed file also heals when called directly with a native modelId (e.g. cold boot dispatch)
    fs.writeFileSync(
      mixedCfg,
      '\uFEFFmodels = [\r\n    { thinking = "high", alias = "mistral-large-4-0" },\r\n]\r\n\r\n[[models]]\r\nname = "mistral-large-4-0"\r\nprovider = "mistral"\r\nalias = "mistral-large-4-0"\r\n',
      'utf8',
    );
    expect(fn(mixedDir, 'mistral-large-4-0')).toBe(true);
    expect(fn(mixedDir, 'mistral-large-4-0')).toBe(false);
    const healedFromNative = fs.readFileSync(mixedCfg, 'utf8');
    expect(healedFromNative.startsWith('\uFEFF')).toBe(false);
    expect(healedFromNative).not.toMatch(/^\s*models\s*=\s*\[/m);
    expect(healedFromNative.match(/^\[\[models\]\]/gm)).toHaveLength(1);
    expect(healedFromNative).toContain('thinking = "high"');

    // 4) Clean inline models = [...] keeps valid file untouched for native or already-complete models,
    //    and converts cleanly to [[models]] (preserving root keys & later sections!) when adding a new model
    const inlineDir = makeTmpDir('kitsune-vibe-inline-');
    const inlineCfg = path.join(inlineDir, 'config.toml');
    const inlineSrc = [
      'active_model = "mistral-large-4-0"',
      'models = [',
      '    # user overrides',
      '    { thinking = "high", alias = "mistral-medium-3.5" }, # native partial override',
      '    { name = "codestral-2508", provider = "mistral", alias = "codestral-2508", thinking_levels = ["low", "high"] },',
      ']',
      'theme = "auto"',
      '',
      '[tools.bash]',
      'allowlist = ["git"]',
      '',
    ].join('\r\n');
    fs.writeFileSync(inlineCfg, '\uFEFF' + inlineSrc, 'utf8');

    // Native model & already-complete inline model must be clean no-ops
    expect(fn(inlineDir, 'mistral-medium-3.5')).toBe(false);
    expect(fn(inlineDir, 'codestral-2508')).toBe(false);

    // Adding a brand-new non-native model converts inline -> [[models]] without corrupting root keys
    expect(fn(inlineDir, 'deepseek-v4-1-flash-1017')).toBe(true);
    expect(fn(inlineDir, 'deepseek-v4-1-flash-1017')).toBe(false); // idempotent!
    const converted = fs.readFileSync(inlineCfg, 'utf8');
    expect(converted.startsWith('\uFEFF')).toBe(false);
    expect(converted).not.toMatch(/^\s*models\s*=\s*\[/m);
    expect(converted.match(/^\[\[models\]\]/gm)).toHaveLength(3);
    // Root keys MUST remain above [tools.bash] and above [[models]] (valid TOML root scoping!)
    expect(converted.indexOf('active_model = "mistral-large-4-0"')).toBeLessThan(converted.indexOf('[tools.bash]'));
    expect(converted.indexOf('theme = "auto"')).toBeLessThan(converted.indexOf('[tools.bash]'));
    expect(converted.indexOf('[tools.bash]')).toBeLessThan(converted.indexOf('[[models]]'));
    // Native partial override keeps thinking = "high" and must NOT synthesize a bogus name = "mistral-medium-3.5"
    expect(converted).toContain('alias = "mistral-medium-3.5"\nthinking = "high"');
    expect(converted).not.toContain('name = "mistral-medium-3.5"');
    // Existing custom inline entry preserved including nested array
    expect(converted).toContain('thinking_levels = ["low", "high"]');
    // Newly added model present once
    expect(converted).toContain('name = "deepseek-v4-1-flash-1017"\nprovider = "mistral"\nalias = "deepseek-v4-1-flash-1017"');

    // 5) Single-line inline entry for a non-native model missing name/provider gets completed & converted
    const partialCustomDir = makeTmpDir('kitsune-vibe-partial-');
    const partialCustomCfg = path.join(partialCustomDir, 'config.toml');
    fs.writeFileSync(partialCustomCfg, 'models = [{ thinking = "medium", alias = "codestral-2508" }]\n', 'utf8');
    expect(fn(partialCustomDir, 'codestral-2508')).toBe(true);
    expect(fn(partialCustomDir, 'codestral-2508')).toBe(false);
    const completedCustom = fs.readFileSync(partialCustomCfg, 'utf8');
    expect(completedCustom).not.toMatch(/^\s*models\s*=\s*\[/m);
    expect(completedCustom.match(/^\[\[models\]\]/gm)).toHaveLength(1);
    expect(completedCustom).toContain('name = "codestral-2508"');
    expect(completedCustom).toContain('provider = "mistral"');
    expect(completedCustom).toContain('alias = "codestral-2508"');
    expect(completedCustom).toContain('thinking = "medium"');

    // 6) Empty inline models = [] converts cleanly without mixed syntax
    const emptyArrDir = makeTmpDir('kitsune-vibe-empty-arr-');
    const emptyArrCfg = path.join(emptyArrDir, 'config.toml');
    fs.writeFileSync(emptyArrCfg, 'models = []\n', 'utf8');
    expect(fn(emptyArrDir, 'codestral-2508')).toBe(true);
    expect(fn(emptyArrDir, 'codestral-2508')).toBe(false);
    const fromEmptyArr = fs.readFileSync(emptyArrCfg, 'utf8');
    expect(fromEmptyArr).not.toMatch(/^\s*models\s*=\s*\[/m);
    expect(fromEmptyArr.match(/^\[\[models\]\]/gm)).toHaveLength(1);
    expect(fromEmptyArr).toContain('alias = "codestral-2508"');

    // 7) Complex corrupted file: preserves custom provider (first-defined-wins), keeps distinct aliases
    //    sharing the same name separate, preserves comments before next section, and adds new model in one pass
    const complexDir = makeTmpDir('kitsune-vibe-complex-');
    const complexCfg = path.join(complexDir, 'config.toml');
    fs.writeFileSync(
      complexCfg,
      [
        'models = [',
        '    { name = "devstral", provider = "llamacpp", alias = "local-dev", thinking = "high", note = "a, b } ] # ok" },',
        '    { name = "mistral-vibe-cli-latest", provider = "mistral", alias = "fast", temperature = 0.0 },',
        ']',
        '',
        '[[models]]',
        'name = "local-dev"',
        'provider = "mistral"',
        'alias = "local-dev"',
        '',
        '[[models]]',
        'name = "mistral-vibe-cli-latest"',
        'provider = "mistral"',
        'alias = "creative"',
        'temperature = 0.9',
        '',
        '# Provider table comment',
        '[[providers]]',
        'name = "llamacpp"',
        'api_base = "http://127.0.0.1:8080/v1"',
        '',
      ].join('\n'),
      'utf8',
    );
    expect(fn(complexDir, 'zai-glm-5-4')).toBe(true);
    expect(fn(complexDir, 'zai-glm-5-4')).toBe(false);
    const healedComplex = fs.readFileSync(complexCfg, 'utf8');
    expect(healedComplex).not.toMatch(/^\s*models\s*=\s*\[/m);
    // 4 distinct models: local-dev (deduped!), fast, creative (NOT merged with fast!), zai-glm-5-4
    expect(healedComplex.match(/^\[\[models\]\]/gm)).toHaveLength(4);
    expect(healedComplex).toContain('name = "devstral"\nprovider = "llamacpp"\nalias = "local-dev"\nthinking = "high"\nnote = "a, b } ] # ok"');
    expect(healedComplex).toContain('alias = "fast"');
    expect(healedComplex).toContain('alias = "creative"');
    expect(healedComplex).toContain('alias = "zai-glm-5-4"');
    expect(healedComplex).toContain('# Provider table comment\n[[providers]]');

    // 8) Duplicate top-level models = [...] declarations also auto-heal cleanly
    const dupInlineDir = makeTmpDir('kitsune-vibe-dup-inline-');
    const dupInlineCfg = path.join(dupInlineDir, 'config.toml');
    fs.writeFileSync(
      dupInlineCfg,
      'models = [{ thinking = "high", alias = "mistral-large-4-0" }]\nmodels = [{ name = "mistral-large-4-0", provider = "mistral", alias = "mistral-large-4-0" }]\n',
      'utf8',
    );
    expect(fn(dupInlineDir, '')).toBe(true);
    expect(fn(dupInlineDir, '')).toBe(false);
    const healedDup = fs.readFileSync(dupInlineCfg, 'utf8');
    expect(healedDup).not.toMatch(/^\s*models\s*=\s*\[/m);
    expect(healedDup.match(/^\[\[models\]\]/gm)).toHaveLength(1);
    expect(healedDup).toContain('thinking = "high"');

    // 9) makeMistralVibeDriver._vibeEnv heals corrupted config.toml even when input.model is absent/empty
    const drvIdx = patchedSrc.indexOf('function makeMistralVibeDriver(command,log){');
    const drvBlock = extractBalancedBlock(patchedSrc, drvIdx);
    const envHealDir = makeTmpDir('kitsune-vibe-env-heal-');
    const envHealCfg = path.join(envHealDir, 'config.toml');
    fs.writeFileSync(
      envHealCfg,
      'models = [{ thinking = "high", alias = "mistral-large-4-0" }]\n\n[[models]]\nname = "mistral-large-4-0"\nprovider = "mistral"\nalias = "mistral-large-4-0"\n',
      'utf8',
    );
    const driver = vm.runInNewContext(`${block}\n${drvBlock}\nmakeMistralVibeDriver("vibe-acp", () => {})`, {
      require,
      process,
      Ww: class { constructor(_cfg: unknown) {} },
      Cf: () => ({ env: {} }),
      liteVibeActiveEnv: () => ({ VIBE_HOME: envHealDir }),
      liteVibeWarmMax: () => 1,
      liteVibeConfigMtime: () => null,
      liteVibeApplySelection: async () => {},
      liteStripWinLongPath: (s: string) => s,
      liteVibeCache: null,
      liteVibeLastNativeIds: null,
      z8: () => ({}),
    }) as { _vibeEnv: (input?: { model?: string }) => Record<string, string> };
    driver._vibeEnv({});
    const envHealedText = fs.readFileSync(envHealCfg, 'utf8');
    expect(envHealedText).not.toMatch(/^\s*models\s*=\s*\[/m);
    expect(envHealedText.match(/^\[\[models\]\]/gm)).toHaveLength(1);
    expect(envHealedText).toContain('thinking = "high"');
  });

  it('verifies Vibe Fix #4/#5/#6/#8: applySelection (warm WeakMap, non-thinking skip, stale mode, dispatch hook), usageUpdate without cachedTokens, proxy we, .env regex', async () => {
    // Fix #4: liteVibeApplySelection
    const selIdx = patchedSrc.indexOf('async function liteVibeApplySelection(');
    const selBlock = extractBalancedBlock(patchedSrc, selIdx);
    const rpcCalls: Array<{ configId: string; value: string }> = [];
    const client = {
      request: async (_m: string, params: { configId: string; value: string }) => {
        rpcCalls.push({ configId: params.configId, value: params.value });
        return {
          result: {
            configOptions: [
              { id: 'model', category: 'model', currentValue: params.configId === 'model' ? params.value : 'codestral-2508', options: [{ value: 'codestral-2508' }] },
              { id: 'mode', category: 'mode', currentValue: params.configId === 'mode' ? params.value : 'default', options: [{ value: 'plan' }, { value: 'default' }, { value: 'auto-approve' }] },
            ],
          },
        };
      },
    };

    const liteVibeMenu = (session: any, kind: string) => {
      const opt = session?.configOptions?.find((o: any) => o.category === kind);
      if (!opt) return null;
      return {
        configId: opt.id,
        current: opt.currentValue,
        models: opt.options.map((o: any) => ({ id: o.value })),
      };
    };

    const openSelMap = new WeakMap();
    const applyFn = vm.runInNewContext(`${selBlock}; liteVibeApplySelection`, {
      liteVibeOpenSelection: openSelMap,
      liteVibeMenu,
      me: () => ({ vibePermissionMode: 'stale-removed-mode' }),
      console: { warn: () => {} },
      globalThis: {
        __kitsuneAgentDispatch: {
          getVibeMode: (sid: string) => (sid === 'worker-1' ? 'plan' : null),
        },
      },
    }) as (c: any, sid: string, input: any, session: any) => Promise<void>;

    const initialSession = {
      configOptions: [
        { id: 'model', category: 'model', currentValue: 'codestral-2508', options: [{ value: 'codestral-2508' }] },
        { id: 'mode', category: 'mode', currentValue: 'default', options: [{ value: 'plan' }, { value: 'default' }, { value: 'auto-approve' }] },
      ],
    };

    // Stale vibePermissionMode + non-thinking model with effort='high' -> neither throws!
    await expect(
      applyFn(client, 'sess-1', { model: 'codestral-2508', effort: 'high' }, initialSession),
    ).resolves.toBeUndefined();
    expect(rpcCalls).toHaveLength(0);
    expect(openSelMap.get(client)).toMatchObject({ sessionId: 'sess-1' });

    // Warm reuse (session === null) recovers openSelection WeakMap + applies dispatch permission override ('plan')!
    await applyFn(
      client,
      'sess-1',
      { kernelSessionId: 'worker-1', model: 'codestral-2508', agentMode: 'auto-approve', effort: 'high' },
      null,
    );
    expect(rpcCalls).toEqual([{ configId: 'mode', value: 'plan' }]);

    // Fix #5: liteVibeUsageUpdate without cachedTokens still emits sessionTotals
    const usageIdx = patchedSrc.indexOf('function liteVibeUsageUpdate(');
    const usageBlock = extractBalancedBlock(patchedSrc, usageIdx);
    const emitted: unknown[] = [];
    const usageFn = vm.runInNewContext(`${usageBlock}; liteVibeUsageUpdate`, {}) as (
      u: any,
      s: any,
      emit: (e: any) => void,
    ) => void;
    usageFn(
      { sessionUpdate: 'usage_update', _meta: { promptTokens: 500, completionTokens: 120, totalTokens: 620 } },
      {},
      (e) => emitted.push(e),
    );
    expect(emitted).toEqual([
      {
        type: 'usage',
        usage: {
          sessionTokenTotal: 620,
          sessionTotals: { input: 500, output: 120, cachedInput: 0, cachedIncluded: true },
        },
      },
    ]);

    // Fix #6: liteVibeFetchMistralApiModels uses proxy-aware `we` when present
    const fetchIdx = patchedSrc.indexOf('async function liteVibeFetchMistralApiModels(');
    const fetchBlock = extractBalancedBlock(patchedSrc, fetchIdx);
    let usedProxyWe = false;
    const fetchFn = vm.runInNewContext(`${fetchBlock}; liteVibeFetchMistralApiModels`, {
      require,
      AbortController,
      setTimeout,
      clearTimeout,
      liteVibeReadKeyAndBaseFromEnv: () => ({ apiKey: 'msk-1', apiBase: 'https://api.mistral.ai', vibeDir: '' }),
      liteVibeParseMistralModelsPayload: () => [{ id: 'codestral-2508', label: 'Codestral 2508' }],
      liteVibeMergeModels: (a: any[]) => a,
      we: async () => {
        usedProxyWe = true;
        return { ok: true, json: async () => ({ data: [] }) };
      },
      fetch: async () => {
        throw new Error('should have used proxy-aware we');
      },
    }) as (env: Record<string, string>) => Promise<unknown[]>;
    await fetchFn({});
    expect(usedProxyWe).toBe(true);

    // Fix #8: liteReadVibeKeyForAccount parses BOM + export + CRLF
    const keyIdx = patchedSrc.indexOf('function liteReadVibeKeyForAccount(');
    const keyBlock = extractBalancedBlock(patchedSrc, keyIdx);
    const acctDir = makeTmpDir('kitsune-vibe-env-');
    fs.mkdirSync(path.join(acctDir, '.vibe'), { recursive: true });
    fs.writeFileSync(
      path.join(acctDir, '.vibe', '.env'),
      '\uFEFFexport MISTRAL_API_KEY="msk-crlf-999"\r\n',
      'utf8',
    );
    const readKeyFn = vm.runInNewContext(`${keyBlock}; liteReadVibeKeyForAccount`, {
      require,
      liteGenericAccountDir: () => acctDir,
    }) as (acct: { id: string; kind: string }) => string | null;
    expect(readKeyFn({ id: 'v1', kind: 'home' })).toBe('msk-crlf-999');

    // Verify Host.infoToRow parent backgroundJobs projection & Host.stopSession cascade hook
    expect(patchedSrc).toContain(
      '_kdj=globalThis["__kitsuneAgentDispatch"]?.["getBackgroundJobsForParent"]?.(b10["sessionKey"])',
    );
    expect(patchedSrc).toContain(
      'globalThis["__kitsuneAgentDispatch"]?.["onParentStopped"]?.(a10)',
    );
  });

  it('verifies Layer-2 MCP signature hooks (Bdr &dp=, FAe.handshakeFacts, pi/dsh env) and Hub.runNow {system, prefix} consumption', async () => {
    // 1) Bdr appends &dp=<sig> to built-in jay MCP URL
    const bdrIdx = patchedSrc.indexOf('function Bdr(a10,b10){');
    const bdrBlock = extractBalancedBlock(patchedSrc, bdrIdx);
    const runBdr = async (sig: string) => {
      const factory = vm.runInNewContext(`${bdrBlock}; Bdr`, {
        TKc: new Set(),
        RKc: new Set(),
        PKc: new Set(),
        MKc: async () => false,
        Bvi: (u: string) => u,
        Dvi: (u: string) => u,
        Nvi: (u: string) => u,
        Ovi: (u: string) => u,
        Lvi: (u: string) => u,
        Fvi: (u: string) => u,
        PS: () => false,
        mU: () => false,
        EDt: (u: string) => u,
        LLt: () => undefined,
        xDt: () => null,
        Hvi: (u: string) => u,
        XCe: () => undefined,
        nPe: () => false,
        Uvi: (u: string) => `${u}?sf=0`,
        globalThis: {
          __kitsuneAgentDispatch: {
            getMcpSignature: () => sig,
          },
        },
      }) as (getUrl: () => string, hasMsg: () => boolean) => (a: string, s: string | null) => Promise<Array<{ url: string }>>;
      const fn = factory(() => 'http://127.0.0.1:9999/mcp', () => false);
      return fn('antigravity', 'antigravity:s1');
    };
    expect((await runBdr('0'))[0].url).toBe('http://127.0.0.1:9999/mcp?sf=0&dp=0');
    expect((await runBdr('1-deadbeef'))[0].url).toBe('http://127.0.0.1:9999/mcp?sf=0&dp=1-deadbeef');

    // 2) FAe.handshakeFacts + pi/dsh KITSUNE_DISPATCH_SIG + Hub.runNow {system, prefix}
    expect(patchedSrc).toContain(
      '["handshakeFacts"](a10){let _sk=a10?.["kernelSessionId"]?"antigravity:"+a10["kernelSessionId"]:null,_ds=globalThis["__kitsuneAgentDispatch"]?.["getMcpSignature"]?.("antigravity",_sk)??"0";return{"dispatchSig":_ds}}',
    );
    expect(patchedSrc).toContain(
      '"KITSUNE_DISPATCH_SIG":globalThis["__kitsuneAgentDispatch"]?.["getMcpSignature"]?.("pi",d10??null)??"0"',
    );
    expect(patchedSrc).toContain(
      '"KITSUNE_DISPATCH_SIG":globalThis["__kitsuneAgentDispatch"]?.["getMcpSignature"]?.("dsh",d10??null)??"0"',
    );
    expect(patchedSrc).toContain(
      '_dp=globalThis["__kitsuneAgentDispatch"]?.["getPolicyPrompt"]?.(q5,z6,!F10||S5["freshNative"]),_dps=typeof _dp=="string"?(q5==="claude"?_dp:""):(_dp?.["system"]||""),_dpp=typeof _dp=="string"?(q5!=="claude"?_dp:""):(_dp?.["prefix"]||"")',
    );
    expect(patchedSrc).toContain(
      'TZs(b10),this["forgetMessagingTarget"](b10),globalThis["__kitsuneAgentDispatch"]?.["onSessionDeleted"]?.(b10);',
    );
  });

  it('verifies telemetry fixes in VM: uve() ttfbMs+modelMs, LMi() first-call ttfbMs, AC() turnTotal long-context guard, bbt/Sne/FAe single-step vs turnTotals, and Vibe per-turn delta turnUsage', async () => {
    // 1) uve(): persists ttfbMs AND preserves modelMs alongside turnTotals!
    const uveIdx = patchedSrc.indexOf('function uve(b10){');
    const uveBlock = extractBalancedBlock(patchedSrc, uveIdx);
    const uveFn = vm.runInNewContext(`${uveBlock}; uve`, {
      bGe: (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.round(n) : 0),
      q0t: -1,
    }) as (arg: Record<string, unknown>) => Record<string, unknown>;

    const uveRow = uveFn({
      sessionId: 'sess-1',
      agent: 'antigravity',
      turnId: 'turn-1',
      startedAt: 1_700_000_000_000,
      model: 'gemini-4-neon',
      ttfbMs: 842.6,
      usage: {
        inputTokens: 6000,
        cachedInputTokens: 194000,
        outputTokens: 4300,
        cachedInputIncluded: false,
        turnTotals: { input: 169100, output: 4300, cachedInput: 5300000 },
        reasoningTokens: 2500,
        modelMs: 97000,
      },
      workspace: 'D:\\repo',
      userId: null,
      accountId: null,
    });
    expect(uveRow).toMatchObject({
      durationMs: 97000,
      ttfbMs: 843,
      input: 169100,
      output: 4300,
      cacheRead: 5300000,
      reasoning: 2500,
      turnTotal: true,
    });

    // 2) LMi(): attaches ttfbMs to the first call of the turn
    const lmiIdx = patchedSrc.indexOf('function LMi(b10,c10,d10,_tf){');
    const lmiBlock = extractBalancedBlock(patchedSrc, lmiIdx);
    const writtenRows: Array<Record<string, unknown>> = [];
    const lmiFn = vm.runInNewContext(`${lmiBlock}; LMi`, {
      G7e: new Map(),
      ki: () => '/tmp',
      mGe: (_dir: string, rows: Array<Record<string, unknown>>) => {
        writtenRows.push(...rows);
        return rows.length;
      },
    }) as (k: string, s: number, rows: Array<Record<string, unknown>>, tf?: number) => number;
    lmiFn(
      'claude:s1',
      1000,
      [
        { id: 'c1', model: 'claude-sonnet', input: 100, output: 50, cacheRead: 0, cacheWrite: 0, durationMs: 1200 },
        { id: 'c2', model: 'claude-sonnet', input: 200, output: 80, cacheRead: 0, cacheWrite: 0, durationMs: 1500 },
      ],
      635.4,
    );
    expect(writtenRows).toHaveLength(2);
    expect(writtenRows[0].ttfbMs).toBe(635);
    expect(writtenRows[1].ttfbMs).toBeUndefined();

    // 3) AC(): skips 2x long-context pricing tier on multi-step turnTotal: true rows
    const yrcIdx = patchedSrc.indexOf('function yRc(a10,b10,c10){');
    const yrcBlock = extractBalancedBlock(patchedSrc, yrcIdx);
    const arcIdx = patchedSrc.indexOf('function ARc(a10,b10){');
    const arcBlock = extractBalancedBlock(patchedSrc, arcIdx);
    const acIdx = patchedSrc.indexOf('function AC(b10,f10=qv()){');
    const acBlock = extractBalancedBlock(patchedSrc, acIdx);
    const acFn = vm.runInNewContext(`${yrcBlock};${arcBlock};${acBlock}; AC`, {
      qv: () => [
        {
          pattern: /sonnet-4-5/i,
          price: {
            input: 3,
            output: 15,
            cacheRead: 0.3,
            cacheWrite5m: 3.75,
            cacheWrite1h: 6,
            long: { overTokens: 200_000, input: 6, output: 22.5, cacheRead: 0.6, cacheWrite5m: 7.5, cacheWrite1h: 12 },
          },
        },
      ],
      gRc: { usd: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }) as (row: Record<string, unknown>) => { usd: number; input: number; output: number; cacheRead: number };

    const singleLong = acFn({
      model: 'claude-sonnet-4-5',
      input: 100_000,
      cacheRead: 5_000_000,
      cacheWrite: 0,
      output: 10_000,
      turnTotal: false,
    });
    const multiStepTurn = acFn({
      model: 'claude-sonnet-4-5',
      input: 100_000,
      cacheRead: 5_000_000,
      cacheWrite: 0,
      output: 10_000,
      turnTotal: true,
    });
    // Single 5.1M request triggers long tier ($6/$22.5/$0.6), multi-step turnTotal skips it ($3/$15/$0.3)!
    expect(singleLong.input).toBeCloseTo(0.6, 5);
    expect(multiStepTurn.input).toBeCloseTo(0.3, 5);
    expect(multiStepTurn.cacheRead).toBeCloseTo(1.5, 5);
    expect(singleLong.cacheRead).toBeCloseTo(3.0, 5);

    // 4) bbt.lastStep + Sne.step thought_tokens + FAe.turnUsage
    const bbtIdx = patchedSrc.indexOf('bbt=class{');
    const bbtBlock = extractBalancedBlock(patchedSrc, bbtIdx);
    const BbtCtor = vm.runInNewContext(`const ${bbtBlock}; bbt`, {
      Kw: class {
        read() {
          return [
            { type: 'PLANNER_RESPONSE', input_tokens: 100_000, output_tokens: 1000, cache_read_tokens: 2_000_000, step_index: 1 },
            { type: 'PLANNER_RESPONSE', input_tokens: 6_200, output_tokens: 500, cache_read_tokens: 194_000, step_index: 2 },
          ];
        }
        skipToEnd() {}
        startAt() {}
      },
      Nos: (c: any) => c.input_tokens + c.cache_read_tokens,
    }) as new (p: string) => any;
    const bbtInst = new BbtCtor('x');
    bbtInst.read();
    expect(bbtInst.input).toBe(106_200);
    expect(bbtInst.output).toBe(1500);
    expect(bbtInst.cached).toBe(2_194_000);
    expect(bbtInst.lastStep).toEqual({ input: 6200, output: 500, cached: 194_000 });

    const sneIdx = patchedSrc.indexOf('Sne=class{');
    const sneBlock = extractBalancedBlock(patchedSrc, sneIdx);
    const SneCtor = vm.runInNewContext(`const ${sneBlock}; Sne`, {
      Kw: class {
        read() {
          return [];
        }
        callsOf() {
          return [];
        }
      },
      eJa: () => 1000,
      bj: () => 'hello',
      vne: (s: string) => s,
      aqe: 1000,
    }) as new (...args: unknown[]) => any;
    const sneInst = new SneCtor({ tools: [] }, 'c1', 'p1', 'f1', () => '', () => ({}));
    sneInst.step({
      type: 'PLANNER_RESPONSE',
      input_tokens: 500,
      output_tokens: 120,
      cache_read_tokens: 4000,
      thought_tokens: 340,
      content: 'hi',
    });
    expect(sneInst.spent).toEqual({ input: 500, output: 120, cached: 4000, thought: 340 });

    // Execute FAe.turnUsage directly in VM for both normal multi-step turn and swarm turn
    const faeTurnIdx = patchedSrc.indexOf('["turnUsage"](b10,e3){');
    const faeTurnBody = extractBalancedBlock(patchedSrc, faeTurnIdx);
    const faeModelMsIdx = patchedSrc.indexOf('["modelMs"](a10,b10){');
    const faeModelMsBody = extractBalancedBlock(patchedSrc, faeModelMsIdx);
    const faeHarness = vm.runInNewContext(`({ ${faeModelMsBody}, ${faeTurnBody} })`, {
      Los: () => 200_200,
      z8: (st: any, u: any) => ({
        inputTokens: u?.inputTokens ?? null,
        outputTokens: u?.outputTokens ?? null,
        cachedInputTokens: u?.cachedReadTokens ?? null,
        contextUsedTokens: st.contextUsed ?? null,
        contextWindowTokens: st.contextWindow ?? null,
        turnOutputTokens: u?.outputTokens ?? null,
      }),
    }) as { turnUsage: (st: any, u: any) => any; records: WeakMap<object, any> };
    faeHarness.records = new WeakMap();

    const stNormal = { contextUsed: 200_200, contextWindow: 1_048_576 };
    faeHarness.records.set(stNormal, {
      agyUsed: true,
      calls: {
        read: () => false,
        steps: [1, 2],
        input: 106_200,
        output: 1500,
        cached: 2_194_000,
        lastStep: { input: 6200, output: 500, cached: 194_000 },
        modelMs: () => 24_500,
      },
      callTimes: () => new Map([[1, 12000], [2, 12500]]),
      conversation: 'conv-1',
      swarm: { usage: () => ({ input: 0, output: 0, cached: 0, thought: 0 }) },
    });
    const resNormal = faeHarness.turnUsage(stNormal, {
      inputTokens: 106_200,
      outputTokens: 1500,
      cachedReadTokens: 2_194_000,
      thoughtTokens: 900,
    });
    expect(resNormal.inputTokens).toBe(6200);
    expect(resNormal.cachedInputTokens).toBe(194_000);
    expect(resNormal.turnTotals).toEqual({ input: 106_200, output: 1500, cachedInput: 2_194_000 });
    expect(resNormal.modelMs).toBe(24_500);
    expect(resNormal.reasoningTokens).toBe(900);

    const stSwarm = { contextUsed: 200_200, contextWindow: 1_048_576 };
    faeHarness.records.set(stSwarm, {
      agyUsed: true,
      calls: {
        read: () => false,
        steps: [1],
        input: 6200,
        output: 500,
        cached: 194_000,
        lastStep: { input: 6200, output: 500, cached: 194_000 },
        modelMs: () => 8000,
      },
      callTimes: () => new Map([[1, 8000]]),
      conversation: 'conv-2',
      swarm: { usage: () => ({ input: 50_000, output: 12_000, cached: 500_000, thought: 4200 }) },
    });
    const resSwarm = faeHarness.turnUsage(stSwarm, {
      inputTokens: 6200,
      outputTokens: 500,
      cachedReadTokens: 194_000,
      thoughtTokens: 300,
    });
    expect(resSwarm.inputTokens).toBe(6200);
    expect(resSwarm.cachedInputTokens).toBe(194_000);
    expect(resSwarm.turnTotals).toEqual({ input: 56_200, output: 12_500, cachedInput: 694_000 });
    expect(resSwarm.reasoningTokens).toBe(4500);
    expect(resSwarm.modelMs).toBeUndefined();

    // 5) Mistral Vibe makeMistralVibeDriver: per-turn delta turnUsage + sessionTotals preserved + modelMs
    const vibeDrvIdx = patchedSrc.indexOf('function makeMistralVibeDriver(command,log){');
    const vibeDrvBlock = extractBalancedBlock(patchedSrc, vibeDrvIdx);
    const vibeUsageIdx = patchedSrc.indexOf('function liteVibeUsageUpdate(');
    const vibeUsageBlock = extractBalancedBlock(patchedSrc, vibeUsageIdx);

    let fakeNow = 10_000;
    const vibeDriver = vm.runInNewContext(
      `${vibeUsageBlock}; ${vibeDrvBlock}; makeMistralVibeDriver("vibe-acp", () => {})`,
      {
        Ww: class {
          constructor(_cfg: any) {}
          onNotification() {}
        },
        Date: { now: () => fakeNow },
        Cf: () => ({ env: {} }),
        liteVibeActiveEnv: () => ({}),
        liteVibeWarmMax: () => 1,
        liteVibeConfigMtime: () => null,
        liteVibeApplySelection: async () => {},
        z8: (st: any, u: any) => ({
          inputTokens: u?.inputTokens ?? null,
          outputTokens: u?.outputTokens ?? null,
          cachedInputTokens: u?.cachedReadTokens ?? null,
          contextUsedTokens: st.contextUsed ?? null,
          contextWindowTokens: st.contextWindow ?? null,
          turnOutputTokens: u?.outputTokens ?? null,
        }),
      },
    ) as any;

    // Turn 1: cumulative promptTokens=1000, completionTokens=200, cachedTokens=300
    const vState1: any = { contextUsed: 1000, contextWindow: 128_000 };
    await vibeDriver.applySelection({}, 'vibe-s1', { kernelSessionId: 'vibe:k1' }, null, vState1);
    fakeNow += 400; // TTFT
    vibeDriver.onNotification('session/update', { update: { sessionUpdate: 'agent_message_chunk' } }, vState1, new Set(), { emit: () => {} });
    fakeNow += 2000; // streaming duration
    vibeDriver.onNotification(
      'session/update',
      { update: { sessionUpdate: 'usage_update', _meta: { promptTokens: 1000, completionTokens: 200, cachedTokens: 300, totalTokens: 1200 } } },
      vState1,
      new Set(),
      { emit: () => {} },
    );
    const vOut1 = vibeDriver.turnUsage(vState1, null);
    expect(vOut1.turnTotals).toEqual({ input: 700, output: 200, cachedInput: 300 });
    expect(vOut1.sessionTotals).toEqual({ input: 1000, output: 200, cachedInput: 300, cachedIncluded: true });
    expect(vOut1.modelMs).toBe(2000);

    // Turn 2 on same session: cumulative promptTokens=2500, completionTokens=500, cachedTokens=1100
    const vState2: any = { contextUsed: 2500, contextWindow: 128_000 };
    fakeNow += 1000;
    await vibeDriver.applySelection({}, 'vibe-s1', { kernelSessionId: 'vibe:k1' }, null, vState2);
    fakeNow += 300;
    vibeDriver.onNotification('session/update', { update: { sessionUpdate: 'agent_message_chunk' } }, vState2, new Set(), { emit: () => {} });
    fakeNow += 3000;
    vibeDriver.onNotification(
      'session/update',
      { update: { sessionUpdate: 'usage_update', _meta: { promptTokens: 2500, completionTokens: 500, cachedTokens: 1100, totalTokens: 3000 } } },
      vState2,
      new Set(),
      { emit: () => {} },
    );
    const vOut2 = vibeDriver.turnUsage(vState2, null);
    // Exact delta: dInRaw = 1500, dCache = 800 -> uncached = 700; dOut = 300! Zero cumulative O(N^2) inflation!
    expect(vOut2.turnTotals).toEqual({ input: 700, output: 300, cachedInput: 800 });
    expect(vOut2.sessionTotals).toEqual({
      input: 2500,
      output: 500,
      cachedInput: 1100,
      cachedIncluded: true,
      turnStart: { input: 1000, output: 200, cachedInput: 300 },
    });
    expect(vOut2.modelMs).toBe(3000);

    // 6) Runner (bB.applyEvent): unconditional firstByteAt / ttfbMs capture on tool-first & reasoning turns
    const applyEvIdx = patchedSrc.indexOf('["applyEvent"](a10){if(!(this["finished"]');
    const applyEvBody = extractBalancedBlock(patchedSrc, applyEvIdx);
    let runnerNow = 50_000;
    const gState: Record<string, any> = {};
    const runnerObj = vm.runInNewContext(`({ ${applyEvBody} })`, {
      Date: { now: () => runnerNow },
      globalThis: gState,
      aKa: () => {},
      rL: () => 'running',
    }) as any;
    Object.assign(runnerObj, {
      finished: false,
      firstByteAt: null,
      sessionKey: 'antigravity:sess-ttft',
      taskId: 'task-ttft-1',
      snapshot: { startedAt: 49_250, text: '', reasoning: '', toolCalls: [] },
      appendedText: '',
      appendedReasoning: '',
      touched: [] as string[],
      touch(k: string) {
        this.touched.push(k);
      },
      publish() {},
      publishAppend() {},
    });
    // Tool-first turn captures TTFT = 750ms immediately without analyticsTracker!
    runnerObj.applyEvent({ type: 'tool', call: { id: 'tc-1', name: 'Read' } });
    expect(runnerObj.firstByteAt).toBe(50_000);
    expect(runnerObj.snapshot.ttfbMs).toBe(750);
    expect(gState.__kitsuneTtfb.byTurn.get('task-ttft-1')).toBe(750);
    expect(gState.__kitsuneTtfb.bySess.get('sess-ttft')).toBe(750);
    // Subsequent text event does NOT overwrite firstByteAt / ttfbMs
    runnerNow = 53_000;
    runnerObj.applyEvent({ type: 'text', delta: 'Hello' });
    expect(runnerObj.snapshot.ttfbMs).toBe(750);
  });
});

// ============================================================================
// 5. Optimizations #1-#3 & Proactive Latent Bug Fixes
// ============================================================================

describe('Agent Dispatch Optimizations: Strict Reuse, Auto-Naming, Wait-All Barrier, Lifecycle & Internal Guards', () => {
  it('formats model labels cleanly while preserving raw internal model IDs for host.prompt execution', async () => {
    // Pure formatDispatchModelLabel checks
    expect(formatDispatchModelLabel('profile:share:vibe-mxcruo37sqc:deepseek-v4-1-flash-1017')).toBe(
      'deepseek-v4-1-flash-1017',
    );
    expect(formatDispatchModelLabel('share:acct-42:gpt-5.4')).toBe('gpt-5.4');
    expect(formatDispatchModelLabel('profile:custom-1:claude-opus-4-6:200k')).toBe('claude-opus-4-6:200k');
    expect(formatDispatchModelLabel('claude-sonnet-4-6')).toBe('claude-sonnet-4-6');
    expect(formatDispatchModelLabel(null)).toBe('');
    expect(formatDispatchModelLabel(undefined)).toBe('');
    expect(formatDispatchModelLabel('   ')).toBe('');

    const homeDir = makeTmpDir('kitsune-ad-model-label-');
    const mock = createMockHost();
    const svc = createAgentDispatchService({ host: mock.host, homeDir });
    const rawSharedModel = 'profile:share:vibe-mxcruo37sqc:deepseek-v4-1-flash-1017';
    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            {
              id: 'vibe-shared',
              alias: 'Vibe Shared',
              agent: 'vibe',
              model: rawSharedModel,
              effort: 'high',
              roleNote: 'Shared model coding',
              enabled: true,
            },
          ],
        },
      });

      const parentKey = 'antigravity:p-model';
      const prompt = svc.getPolicyPrompt('antigravity', parentKey, true);
      expect(prompt.prefix).toContain('model="deepseek-v4-1-flash-1017"');
      expect(prompt.prefix).not.toContain('profile:share:');

      const tools = svc.getTools(parentKey);
      expect(tools[0].description).toContain('model=deepseek-v4-1-flash-1017');
      expect(tools[0].description).not.toContain('profile:share:');

      // Strict single-slot reuse wording: NEVER encourages fresh: true for "unrelated work"
      expect(prompt.prefix.toLowerCase()).not.toContain('unrelated work');
      const freshDesc = String(
        ((tools[0].inputSchema.properties as Record<string, Record<string, unknown>>).fresh || {}).description,
      );
      expect(freshDesc.toLowerCase()).not.toContain('unrelated work');
      expect(freshDesc).toContain('concurrent parallel instances');

      const res = await svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'Vibe Shared', task: 'Build dashboard widget' },
        parentKey,
      );
      expect(res.ok).toBe(true);
      const parsed = JSON.parse(res.message);
      expect(parsed.model).toBe('deepseek-v4-1-flash-1017');
      // Raw internal model ID MUST still be sent to host.prompt!
      expect(mock.promptCalls[0].req.model).toBe(rawSharedModel);

      mock.emitSettled(parsed.workerSessionKey, parsed.taskId, { text: 'Widget built.' });
      await vi.waitFor(() => expect(mock.promptCalls).toHaveLength(2));
      const wakeupPrompt = String(mock.promptCalls[1].req.prompt);
      expect(wakeupPrompt).toContain('model="deepseek-v4-1-flash-1017"');
      expect(wakeupPrompt).not.toContain('profile:share:');
    } finally {
      svc.dispose();
    }
  });

  it('passes clean raw task in naming.opening (without permission prefix or context) and never calls suppressTitle', async () => {
    const homeDir = makeTmpDir('kitsune-ad-naming-');
    const suppressed: string[] = [];
    const mock = createMockHost({
      agentCards: [
        { id: 'antigravity', label: 'Antigravity', installed: true, capabilities: { resume: true } },
        { id: 'pi', label: 'Pi', installed: true, capabilities: { resume: true } },
      ],
    });
    const svc = createAgentDispatchService({
      host: mock.host,
      homeDir,
      suppressTitle: (k) => suppressed.push(k),
      getPermissionContext: () => ({ agentMode: 'plan' }), // Forces READ_ONLY_PROMPT_CONSTRAINT on `pi`!
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 'pi-1', alias: 'Pi Auditor', agent: 'pi', model: null, effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      const res = await svc.callTool(
        DISPATCH_TOOL_NAME,
        {
          target: 'Pi Auditor',
          task: 'Audit authentication token expiry logic',
          context: 'Extra context that must not pollute naming.opening',
        },
        'antigravity:p-name',
      );
      expect(res.ok).toBe(true);
      expect(suppressed).toEqual([]);
      expect(mock.promptCalls).toHaveLength(1);
      const req = mock.promptCalls[0].req;
      expect(String(req.prompt)).toContain('[Permission Policy: READ-ONLY]');
      expect(String(req.prompt)).toContain('## Context');
      expect(req.naming).toEqual({
        title: 'Pi Auditor',
        opening: 'Audit authentication token expiry logic',
      });
    } finally {
      svc.dispose();
    }
  });

  it('evicts idle cached worker slots when reuseSession toggles true -> false in saveConfig', async () => {
    const homeDir = makeTmpDir('kitsune-ad-reuse-toggle-');
    const mock = createMockHost();
    const svc = createAgentDispatchService({ host: mock.host, homeDir });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 'vibe-1', alias: 'Vibe', agent: 'vibe', model: null, effort: null, roleNote: '', enabled: true },
            { id: 'claude-1', alias: 'Claude', agent: 'claude', model: null, effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      const parentKey = 'antigravity:p-reuse-toggle';
      const d1 = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'Idle task' }, parentKey)).message);
      const d2 = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Claude', task: 'Running task' }, parentKey)).message);
      mock.emitSettled(d1.workerSessionKey, d1.taskId, { text: 'Idle done' });
      await vi.waitFor(() =>
        expect(svc.listWorkers(parentKey).find((w) => w.workerSessionKey === d1.workerSessionKey)?.status).toBe('idle'),
      );
      expect(svc.listWorkers(parentKey)).toHaveLength(2);

      // Toggle reuseSession true -> false: idle d1 is immediately evicted; running d2 remains visible until settled
      const nextState = await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: false,
          customPrompt: '',
          targets: [
            { id: 'vibe-1', alias: 'Vibe', agent: 'vibe', model: null, effort: null, roleNote: '', enabled: true },
            { id: 'claude-1', alias: 'Claude', agent: 'claude', model: null, effort: null, roleNote: '', enabled: true },
          ],
        },
      });
      expect(nextState.workers.map((w) => w.workerSessionKey)).toEqual([d2.workerSessionKey]);
      expect(svc.isDelegatedWorker(d1.workerSessionKey)).toBe(true);

      // Once d2 settles under reuseSession: false, it is also auto-evicted cleanly!
      mock.emitSettled(d2.workerSessionKey, d2.taskId, { text: 'Running done' });
      await vi.waitFor(() => expect(svc.listWorkers(parentKey)).toEqual([]));
      expect(svc.isDelegatedWorker(d2.workerSessionKey)).toBe(true);
    } finally {
      svc.dispose();
    }
  });

  it('implements Wait-All Batch Barrier: 3 parallel workers produce 1 single combined wakeup with zero intermediate wakeups', async () => {
    const homeDir = makeTmpDir('kitsune-ad-waitall-');
    const mock = createMockHost({
      agentCards: [
        { id: 'antigravity', label: 'Antigravity', installed: true, capabilities: { resume: true } },
        { id: 'claude', label: 'Claude Code', installed: true, capabilities: { resume: true } },
        { id: 'codex', label: 'Codex', installed: true, capabilities: { resume: true } },
        { id: 'vibe', label: 'Mistral Vibe', installed: true, capabilities: { resume: true } },
      ],
    });
    const svc = createAgentDispatchService({ host: mock.host, homeDir });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 'claude-1', alias: 'Claude Code', agent: 'claude', model: null, effort: null, roleNote: '', enabled: true },
            { id: 'codex-1', alias: 'Codex', agent: 'codex', model: null, effort: null, roleNote: '', enabled: true },
            { id: 'vibe-1', alias: 'Mistral Vibe', agent: 'vibe', model: null, effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      const parentKey = 'antigravity:p-waitall';
      const w1 = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Claude Code', task: 'Part 1' }, parentKey)).message);
      const w2 = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Codex', task: 'Part 2' }, parentKey)).message);
      const w3 = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Mistral Vibe', task: 'Part 3' }, parentKey)).message);

      // Worker 1 finishes -> held! Zero parent wakeups!
      mock.emitSettled(w1.workerSessionKey, w1.taskId, { text: 'Part 1 complete' });
      await new Promise((r) => setTimeout(r, 110));
      expect(mock.promptCalls.filter((c) => c.req.sessionKey === parentKey)).toHaveLength(0);

      // Worker 2 finishes -> still held! Zero parent wakeups!
      mock.emitSettled(w2.workerSessionKey, w2.taskId, { text: 'Part 2 complete' });
      await new Promise((r) => setTimeout(r, 110));
      expect(mock.promptCalls.filter((c) => c.req.sessionKey === parentKey)).toHaveLength(0);

      // Worker 3 finishes -> ONE single coalesced wakeup with ALL 3 reports and NO <dispatch-pending>!
      mock.emitSettled(w3.workerSessionKey, w3.taskId, { text: 'Part 3 complete' });
      await vi.waitFor(() =>
        expect(mock.promptCalls.filter((c) => c.req.sessionKey === parentKey)).toHaveLength(1),
      );
      const wakePrompt = String(mock.promptCalls.find((c) => c.req.sessionKey === parentKey)!.req.prompt);
      expect(wakePrompt.match(/<dispatch-result /g)).toHaveLength(3);
      expect(wakePrompt).toContain('Part 1 complete');
      expect(wakePrompt).toContain('Part 2 complete');
      expect(wakePrompt).toContain('Part 3 complete');
      expect(wakePrompt).not.toContain('<dispatch-pending');
    } finally {
      svc.dispose();
    }
  });

  it('wakes parent immediately on worker error (smart error escape hatch) and delivers remaining sibling follow-up cleanly', async () => {
    const homeDir = makeTmpDir('kitsune-ad-error-wake-');
    const mock = createMockHost();
    const svc = createAgentDispatchService({ host: mock.host, homeDir });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 'claude-1', alias: 'Claude', agent: 'claude', model: null, effort: null, roleNote: '', enabled: true },
            { id: 'vibe-1', alias: 'Vibe', agent: 'vibe', model: null, effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      const parentKey = 'antigravity:p-err-escape';
      const wA = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Claude', task: 'Task A' }, parentKey)).message);
      const wB = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'Task B' }, parentKey)).message);
      const wC = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'Task C', fresh: true }, parentKey)).message);

      // wA completes cleanly -> held because wB & wC are still running
      mock.emitSettled(wA.workerSessionKey, wA.taskId, { text: 'A succeeded' });
      await new Promise((r) => setTimeout(r, 100));
      expect(mock.promptCalls.filter((c) => c.req.sessionKey === parentKey)).toHaveLength(0);

      // wB fails -> smart error escape hatch wakes parent IMMEDIATELY with [wA, wB] + running="1"!
      mock.emitSettled(wB.workerSessionKey, wB.taskId, { text: '' }, { error: 'Provider 503' });
      await vi.waitFor(() =>
        expect(mock.promptCalls.filter((c) => c.req.sessionKey === parentKey)).toHaveLength(1),
      );
      const firstWake = mock.promptCalls.filter((c) => c.req.sessionKey === parentKey)[0];
      const firstText = String(firstWake.req.prompt);
      expect(firstText).toContain('A succeeded');
      expect(firstText).toContain('status="error"');
      expect(firstText).toContain('Error: Provider 503');
      expect(firstText).toContain('<dispatch-pending running="1">');

      // Parent settles its error-handling turn, then slow sibling wC finishes -> clean follow-up wakeup!
      const parentTaskId = mock.liveTaskIds.get(parentKey)!;
      mock.emitSettled(parentKey, parentTaskId, { text: 'Noted B error, waiting on C.' });
      mock.emitSettled(wC.workerSessionKey, wC.taskId, { text: 'C finished late' });
      await vi.waitFor(() =>
        expect(mock.promptCalls.filter((c) => c.req.sessionKey === parentKey)).toHaveLength(2),
      );
      const secondText = String(mock.promptCalls.filter((c) => c.req.sessionKey === parentKey)[1].req.prompt);
      expect(secondText).toContain('C finished late');
      expect(secondText).not.toContain('<dispatch-pending');
    } finally {
      svc.dispose();
    }
  });

  it('guards concurrent dispatch launches with pendingLaunchCountByParent and unblocks on launch failure', async () => {
    const homeDir = makeTmpDir('kitsune-ad-launch-race-');
    let failSecondLaunch = false;
    let releaseSlowWorkdir: (() => void) | null = null;
    let workdirCalls = 0;

    const mock = createMockHost({
      workdirForSession: async () => {
        workdirCalls += 1;
        if (workdirCalls === 2 || workdirCalls === 4) {
          await new Promise<void>((resolve) => {
            releaseSlowWorkdir = resolve;
          });
        }
        return 'D:\\repo\\demo';
      },
      prompt: async (req, opts) => {
        if (failSecondLaunch && String(req.prompt || '').includes('SLOW_FAIL')) {
          throw new Error('Spawn failure');
        }
        mock.promptCalls.push({ req, opts });
        const agent = String(req.agent || String(req.sessionKey || 'vibe').split(':')[0]);
        const sessionKey =
          typeof req.sessionKey === 'string' && req.sessionKey
            ? req.sessionKey
            : `${agent}:${opts?.presetSessionId || 'auto'}`;
        const taskId = `lt-${mock.promptCalls.length}`;
        if (String(req.prompt || '').includes('FAST_SIBLING')) {
          mock.snapshots.set(sessionKey, { taskId, phase: 'done', text: 'Fast sibling done' });
          mock.lastSettled.set(sessionKey, { taskId, phase: 'done', text: 'Fast sibling done' });
          return { sessionKey, taskId };
        }
        mock.snapshots.set(sessionKey, { taskId, phase: 'streaming', text: '' });
        mock.liveTaskIds.set(sessionKey, taskId);
        return { sessionKey, taskId };
      },
    });
    const svc = createAgentDispatchService({ host: mock.host, homeDir });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 'claude-1', alias: 'Claude', agent: 'claude', model: null, effort: null, roleNote: '', enabled: true },
            { id: 'vibe-1', alias: 'Vibe', agent: 'vibe', model: null, effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      // (a) Fast sibling finishes while slow sibling is still awaiting workdirForSession -> held until BOTH finish!
      const p1 = 'antigravity:p-race-ok';
      const fastPromise = svc.callTool(DISPATCH_TOOL_NAME, { target: 'Claude', task: 'FAST_SIBLING A' }, p1);
      const slowPromise = svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'Slow sibling B' }, p1);
      await fastPromise;
      await new Promise((r) => setTimeout(r, 110));
      // Still 0 parent wakeups while slow sibling is launching!
      expect(mock.promptCalls.filter((c) => c.req.sessionKey === p1)).toHaveLength(0);

      releaseSlowWorkdir!();
      const slowRes = JSON.parse((await slowPromise).message);
      await new Promise((r) => setTimeout(r, 100));
      // Still 0 parent wakeups while slow sibling is running!
      expect(mock.promptCalls.filter((c) => c.req.sessionKey === p1)).toHaveLength(0);

      mock.emitSettled(slowRes.workerSessionKey, slowRes.taskId, { text: 'Slow sibling done' });
      await vi.waitFor(() => expect(mock.promptCalls.filter((c) => c.req.sessionKey === p1)).toHaveLength(1));
      const raceWake = String(mock.promptCalls.find((c) => c.req.sessionKey === p1)!.req.prompt);
      expect(raceWake).toContain('Fast sibling done');
      expect(raceWake).toContain('Slow sibling done');

      // (b) Slow sibling FAILS during host.prompt -> finally decrements pendingLaunchCount and immediately unblocks fast sibling!
      failSecondLaunch = true;
      const p2 = 'antigravity:p-race-fail';
      const fastPromise2 = svc.callTool(DISPATCH_TOOL_NAME, { target: 'Claude', task: 'FAST_SIBLING C' }, p2);
      const slowPromise2 = svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'SLOW_FAIL D' }, p2);
      await fastPromise2;
      await new Promise((r) => setTimeout(r, 100));
      expect(mock.promptCalls.filter((c) => c.req.sessionKey === p2)).toHaveLength(0);

      releaseSlowWorkdir!();
      const failRes = await slowPromise2;
      expect(failRes.ok).toBe(false);
      await vi.waitFor(() => expect(mock.promptCalls.filter((c) => c.req.sessionKey === p2)).toHaveLength(1));
      expect(String(mock.promptCalls.find((c) => c.req.sessionKey === p2)!.req.prompt)).toContain('Fast sibling done');
    } finally {
      svc.dispose();
    }
  });

  it('prevents Wait-All deadlocks in resetWorker and handles onSessionDeleted for child, parent, and sibling unblock', async () => {
    const homeDir = makeTmpDir('kitsune-ad-lifecycle-');
    const mock = createMockHost();
    const svc = createAgentDispatchService({ host: mock.host, homeDir });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 'claude-1', alias: 'Claude', agent: 'claude', model: null, effort: null, roleNote: '', enabled: true },
            { id: 'vibe-1', alias: 'Vibe', agent: 'vibe', model: null, effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      // 1) resetWorker deadlock prevention: A completes (buffered), B is reset -> parent immediately wakes with A!
      const pReset = 'antigravity:p-reset-unblock';
      const rA = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Claude', task: 'A work' }, pReset)).message);
      const rB = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'B stuck' }, pReset)).message);
      mock.emitSettled(rA.workerSessionKey, rA.taskId, { text: 'A buffered result' });
      await new Promise((r) => setTimeout(r, 100));
      expect(mock.promptCalls.filter((c) => c.req.sessionKey === pReset)).toHaveLength(0);

      await svc.resetWorker({ workerSessionKey: rB.workerSessionKey });
      await vi.waitFor(() =>
        expect(mock.promptCalls.filter((c) => c.req.sessionKey === pReset)).toHaveLength(1),
      );
      const resetWakeText = String(mock.promptCalls.find((c) => c.req.sessionKey === pReset)!.req.prompt);
      expect(resetWakeText).toContain('A buffered result');
      expect(resetWakeText).not.toContain('B stuck');

      // 2) onSessionDeleted(idleWorker): evicts zombie cached slot so next dispatch creates a fresh session!
      const pZombie = 'antigravity:p-zombie';
      const z1 = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'First run' }, pZombie)).message);
      mock.emitSettled(z1.workerSessionKey, z1.taskId, { text: 'Done 1' });
      await vi.waitFor(() => expect(mock.promptCalls.filter((c) => c.req.sessionKey === pZombie)).toHaveLength(1));
      mock.emitSettled(pZombie, mock.liveTaskIds.get(pZombie)!, { text: 'ack' });
      expect(svc.listWorkers(pZombie)).toHaveLength(1);

      globalThis.__kitsuneAgentDispatch!.onSessionDeleted(z1.workerSessionKey);
      expect(svc.listWorkers(pZombie)).toEqual([]);
      expect(svc.isDelegatedWorker(z1.workerSessionKey)).toBe(true); // Anti-recursion preserved

      const z2 = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'Second run' }, pZombie)).message);
      expect(z2.reused).toBe(false);
      expect(z2.workerSessionKey).not.toBe(z1.workerSessionKey);

      // 3) onSessionDeleted(runningChild): cancels without spurious wakeup AND unblocks buffered sibling!
      const pChildDel = 'antigravity:p-child-del';
      const cA = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Claude', task: 'Sibling A' }, pChildDel)).message);
      const cB = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'Sibling B deleted' }, pChildDel)).message);
      mock.emitSettled(cA.workerSessionKey, cA.taskId, { text: 'Sibling A buffered' });
      await new Promise((r) => setTimeout(r, 100));
      expect(mock.promptCalls.filter((c) => c.req.sessionKey === pChildDel)).toHaveLength(0);

      svc.onSessionDeleted(cB.workerSessionKey);
      // Late settlement from stopTurnAndAwaitExit on deleted cB must NOT produce spurious report!
      mock.emitSettled(cB.workerSessionKey, cB.taskId, { error: 'Interrupted by user' });
      await vi.waitFor(() =>
        expect(mock.promptCalls.filter((c) => c.req.sessionKey === pChildDel)).toHaveLength(1),
      );
      const childDelWake = String(mock.promptCalls.find((c) => c.req.sessionKey === pChildDel)!.req.prompt);
      expect(childDelWake).toContain('Sibling A buffered');
      expect(childDelWake).not.toContain('Interrupted by user');

      // 4) onSessionDeleted(parentSession): evicts child workers, stops running children, drops pending reports!
      const pDel = 'antigravity:p-parent-del';
      const dRun = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Claude', task: 'Orphan worker' }, pDel)).message);
      const dDone = JSON.parse((await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Vibe', task: 'Buffered worker' }, pDel)).message);
      mock.emitSettled(dDone.workerSessionKey, dDone.taskId, { text: 'Buffered before parent deleted' });
      await vi.waitFor(() =>
        expect(svc.listWorkers(pDel).find((w) => w.workerSessionKey === dDone.workerSessionKey)?.status).toBe('idle'),
      );

      svc.onSessionDeleted(pDel);
      expect(svc.listWorkers(pDel)).toEqual([]);
      expect(mock.stoppedKeys).toContain(dRun.workerSessionKey);

      // Late settlement of orphaned worker must NEVER wake deleted parent!
      mock.emitSettled(dRun.workerSessionKey, dRun.taskId, { text: 'Late orphan reply' });
      await new Promise((r) => setTimeout(r, 120));
      expect(mock.promptCalls.filter((c) => c.req.sessionKey === pDel)).toHaveLength(0);
    } finally {
      svc.dispose();
    }
  });

  it('guards internal background sessions (oneShotSessions, sideQuestion, judgement) from prompt & MCP tool injection', async () => {
    const homeDir = makeTmpDir('kitsune-ad-internal-guard-');
    const mock = createMockHost();
    const svc = createAgentDispatchService({
      host: mock.host,
      homeDir,
      getPermissionContext: (_agent, sessionId) => {
        if (sessionId === 'side-1') return { sideQuestion: true };
        if (sessionId === 'judge-1') return { judgement: true };
        return {};
      },
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 'vibe-1', alias: 'Vibe', agent: 'vibe', model: null, effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      // Normal user session receives tools, policy prompt, and active MCP signature
      const normalKey = 'antigravity:normal-1';
      expect(svc.getTools(normalKey)).toHaveLength(7);
      expect(svc.getPolicyPrompt('antigravity', normalKey, true).prefix).toContain('<agent-dispatch mode="active">');
      expect(svc.getMcpSignature('antigravity', normalKey)).toMatch(/^1-[0-9a-f]{8}$/);

      // 1) oneShotSessions (会话自动起名 / 工作日志 AI 总结)
      const oneShotKey = 'antigravity:oneshot-title-1';
      mock.oneShotSessions.add(oneShotKey);
      expect(svc.getTools(oneShotKey)).toEqual([]);
      expect(svc.getPolicyPrompt('antigravity', oneShotKey, true)).toEqual({ system: '', prefix: '' });
      expect(svc.getMcpSignature('antigravity', oneShotKey)).toBe('0');
      expect(svc.getMcpSignature('antigravity', 'oneshot-title-1')).toBe('0');
      expect((await svc.callTool(DISPATCH_TOOL_NAME, { task: 'nope' }, oneShotKey)).ok).toBe(false);

      // 2) sideQuestion
      const sideKey = 'antigravity:side-1';
      expect(svc.getTools(sideKey)).toEqual([]);
      expect(svc.getPolicyPrompt('antigravity', sideKey, true)).toEqual({ system: '', prefix: '' });
      expect(svc.getMcpSignature('antigravity', sideKey)).toBe('0');
      expect(svc.getMcpSignature('antigravity', 'side-1')).toBe('0');
      expect((await svc.callTool(DISPATCH_TOOL_NAME, { task: 'nope' }, sideKey)).ok).toBe(false);

      // 3) judgement
      const judgeKey = 'antigravity:judge-1';
      expect(svc.getTools(judgeKey)).toEqual([]);
      expect(svc.getPolicyPrompt('antigravity', judgeKey, true)).toEqual({ system: '', prefix: '' });
      expect(svc.getMcpSignature('antigravity', judgeKey)).toBe('0');
      expect(svc.getMcpSignature('antigravity', 'judge-1')).toBe('0');
      expect((await svc.callTool(RESET_WORKER_TOOL_NAME, {}, judgeKey)).ok).toBe(false);
    } finally {
      svc.dispose();
    }
  });
});

describe('Agent Dispatch Live Progress, Supervision Watchdog & Steer/Stop Tools', () => {
  it('sanitizes supervision config defaults and clamps checkIntervalSec and maxCorrectionRounds', () => {
    const def = sanitizeCliDispatchConfig({ enabled: true, targets: [] });
    expect(def.supervisionMode).toBe('watchdog');
    expect(def.checkIntervalSec).toBe(90);
    expect(def.maxCorrectionRounds).toBe(2);
    expect(def.maxConcurrency).toBe(4);

    const clamped = sanitizeCliDispatchConfig({
      enabled: true,
      supervisionMode: 'milestone',
      checkIntervalSec: 5,
      maxCorrectionRounds: 99,
      maxConcurrency: 99,
      targets: [],
    });
    expect(clamped.supervisionMode).toBe('milestone');
    expect(clamped.checkIntervalSec).toBe(30);
    expect(clamped.maxCorrectionRounds).toBe(5);
    expect(clamped.maxConcurrency).toBe(12);

    const highClamped = sanitizeCliDispatchConfig({
      enabled: true,
      supervisionMode: 'invalid-mode',
      checkIntervalSec: 9999,
      maxCorrectionRounds: -3,
      maxConcurrency: 0,
      targets: [],
    });
    expect(highClamped.supervisionMode).toBe('watchdog');
    expect(highClamped.checkIntervalSec).toBe(600);
    expect(highClamped.maxCorrectionRounds).toBe(0);
    expect(highClamped.maxConcurrency).toBe(1);
  });

  it('exposes live worker progress via getLiveProgress / HTTP /api/agent-dispatch/progress and inspect_dispatched_worker', async () => {
    const homeDir = makeTmpDir('kitsune-ad-sup-');
    const mock = createMockHost();
    const routes = new Map<string, (c: AgentDispatchRouteContext) => unknown>();
    const app: AgentDispatchHonoAppLike = {
      get: (p, h) => routes.set(`GET ${p}`, h),
      post: (p, h) => routes.set(`POST ${p}`, h),
    };
    const { service: svc, dispose } = mountAgentDispatch({
      app,
      host: mock.host,
      homeDir,
      registerGlobalBridge: false,
      watchdogTickMs: 60_000,
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          supervisionMode: 'milestone',
          checkIntervalSec: 90,
          maxCorrectionRounds: 2,
          targets: [
            { id: 'vibe-1', alias: 'Vibe Coder', agent: 'vibe', model: 'deepseek-chat', effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      const parentKey = 'antigravity:parent-live-1';
      const disp = await svc.callTool(DISPATCH_TOOL_NAME, { task: 'Edit foo.ts and run tests' }, parentKey);
      expect(disp.ok).toBe(true);
      const { workerSessionKey, taskId } = JSON.parse(disp.message);

      // Simulate live worker snapshot with active tool, changed file, and output text
      mock.snapshots.set(workerSessionKey, {
        taskId,
        phase: 'streaming',
        text: 'Reading project files...\nApplying edit to src/foo.ts',
        toolCalls: [
          {
            id: 'tc-1',
            name: 'edit_file',
            status: 'done',
            summary: 'src/foo.ts',
            stat: { files: [{ path: 'src/foo.ts', added: 12, removed: 3 }] },
          },
          {
            id: 'tc-2',
            name: 'run_command',
            status: 'running',
            summary: 'npx vitest run',
          },
        ],
      });

      // 1) Direct service method
      const prog = svc.getLiveProgress(parentKey);
      expect(prog.runningCount).toBe(1);
      expect(prog.workers).toHaveLength(1);
      const w = prog.workers[0];
      expect(w.workerSessionKey).toBe(workerSessionKey);
      expect(w.status).toBe('running');
      expect(w.phase).toBe('streaming');
      expect(w.activeTool?.name).toBe('run_command');
      expect(w.activeTool?.summary).toBe('npx vitest run');
      expect(w.changedFilesCount).toBe(1);
      expect(w.changedFiles[0].path).toBe('src/foo.ts');
      expect(w.textPreview).toContain('Applying edit to src/foo.ts');

      // 2) HTTP route GET /api/agent-dispatch/progress
      const progressHandler = routes.get('GET /api/agent-dispatch/progress');
      expect(progressHandler).toBeDefined();
      let httpPayload: unknown = null;
      await progressHandler!({
        req: { query: (k) => (k === 'parentSessionKey' ? parentKey : undefined), text: async () => '' },
        json: (data) => {
          httpPayload = data;
          return data;
        },
      });
      expect((httpPayload as { runningCount: number }).runningCount).toBe(1);

      // 3) MCP tool inspect_dispatched_worker
      const insp = await svc.callTool(INSPECT_WORKER_TOOL_NAME, { target: 'Vibe Coder' }, parentKey);
      expect(insp.ok).toBe(true);
      const inspBody = JSON.parse(insp.message);
      expect(inspBody.runningCount).toBe(1);
      expect(inspBody.workers[0].activeTool.name).toBe('run_command');
    } finally {
      dispose();
    }
  });

  it('steers a running worker on the same reused session, enforces maxCorrectionRounds, and supports stop_dispatched_worker', async () => {
    const homeDir = makeTmpDir('kitsune-ad-sup-');
    const mock = createMockHost();
    const svc = createAgentDispatchService({
      host: mock.host,
      homeDir,
      registerGlobalBridge: false,
      watchdogTickMs: 60_000,
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          supervisionMode: 'watchdog',
          maxCorrectionRounds: 2,
          targets: [
            { id: 'vibe-1', alias: 'Vibe Coder', agent: 'vibe', model: null, effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      const parentKey = 'antigravity:parent-steer-1';
      const disp = await svc.callTool(DISPATCH_TOOL_NAME, { task: 'Implement parser' }, parentKey);
      expect(disp.ok).toBe(true);
      const { workerSessionKey } = JSON.parse(disp.message);

      // Steer #1 while worker is running -> stops current turn and sends correction on same workerSessionKey
      const steer1 = await svc.callTool(
        STEER_WORKER_TOOL_NAME,
        { workerSessionKey, instruction: 'Use streaming parser instead of regex' },
        parentKey,
      );
      expect(steer1.ok).toBe(true);
      const s1 = JSON.parse(steer1.message);
      expect(s1.status).toBe('steered');
      expect(s1.workerSessionKey).toBe(workerSessionKey);
      expect(s1.correctionRounds).toBe(1);
      expect(mock.stoppedKeys).toContain(workerSessionKey);
      const lastPrompt = mock.promptCalls[mock.promptCalls.length - 1];
      expect(lastPrompt.req.sessionKey).toBe(workerSessionKey);
      expect(String(lastPrompt.req.prompt)).toContain('[Supervisor Correction #1/2]');
      expect(String(lastPrompt.req.prompt)).toContain('Use streaming parser instead of regex');

      // Steer #2 succeeds
      const steer2 = await svc.callTool(
        STEER_WORKER_TOOL_NAME,
        { workerSessionKey, instruction: 'Also handle empty input' },
        parentKey,
      );
      expect(steer2.ok).toBe(true);
      expect(JSON.parse(steer2.message).correctionRounds).toBe(2);

      // Steer #3 hits maxCorrectionRounds ceiling
      const steer3 = await svc.callTool(
        STEER_WORKER_TOOL_NAME,
        { workerSessionKey, instruction: 'One more tweak' },
        parentKey,
      );
      expect(steer3.ok).toBe(false);
      expect(JSON.parse(steer3.message).status).toBe('max_corrections_reached');

      // stop_dispatched_worker cleanly stops running worker without deleting reusable slot
      const stopRes = await svc.callTool(STOP_WORKER_TOOL_NAME, { workerSessionKey }, parentKey);
      expect(stopRes.ok).toBe(true);
      expect(JSON.parse(stopRes.message).stopped).toBe(1);
      expect(svc.getLiveProgress(parentKey).runningCount).toBe(0);
      expect(svc.listWorkers(parentKey).map((w) => w.workerSessionKey)).toContain(workerSessionKey);
    } finally {
      svc.dispose();
    }
  });

  it('does not resurrect a steered worker when the parent is stopped during prompt startup', async () => {
    const homeDir = makeTmpDir('kitsune-ad-steer-stop-race-');
    const mock = createMockHost();
    const svc = createAgentDispatchService({ host: mock.host, homeDir, registerGlobalBridge: false });
    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [{ id: 'vibe-1', alias: 'Vibe Coder', agent: 'vibe', model: null, effort: null, roleNote: '', enabled: true }],
        },
      });
      const parentKey = 'antigravity:parent-steer-stop-race';
      const dispatch = await svc.callTool(DISPATCH_TOOL_NAME, { task: 'Implement parser' }, parentKey);
      const { workerSessionKey } = JSON.parse(dispatch.message);
      const originalPrompt = mock.host.prompt!.bind(mock.host);
      let releasePrompt!: () => void;
      let notifyPromptStarted!: () => void;
      const promptStarted = new Promise<void>((resolve) => { notifyPromptStarted = resolve; });
      const promptGate = new Promise<void>((resolve) => { releasePrompt = resolve; });
      mock.host.prompt = async (req, opts) => {
        if (req.sessionKey === workerSessionKey) {
          notifyPromptStarted();
          await promptGate;
        }
        return originalPrompt(req, opts);
      };

      const steerPromise = svc.callTool(
        STEER_WORKER_TOOL_NAME,
        { workerSessionKey, instruction: 'Correct parser edge case' },
        parentKey,
      );
      await promptStarted;
      expect(svc.onParentStopped(parentKey)).toBe(true);
      releasePrompt();

      const steer = await steerPromise;
      expect(steer.ok).toBe(false);
      expect(JSON.parse(steer.message).status).toBe('aborted');
      expect(mock.stoppedKeys).toContain(workerSessionKey);
      expect(svc.getLiveProgress(parentKey).runningCount).toBe(0);
    } finally {
      svc.dispose();
    }
  });

  it('watchdog detects blocked_interaction, error_loop, and stalled workers and emits <dispatch-check> wakeups to idle parent', async () => {
    const homeDir = makeTmpDir('kitsune-ad-sup-');
    const mock = createMockHost();
    const svc = createAgentDispatchService({
      host: mock.host,
      homeDir,
      registerGlobalBridge: false,
      watchdogTickMs: 60_000,
      stallThresholdMs: 30,
      checkCooldownMs: 0,
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          supervisionMode: 'watchdog',
          maxCorrectionRounds: 2,
          targets: [
            { id: 'vibe-1', alias: 'Vibe Coder', agent: 'vibe', model: 'deepseek-chat', effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      const parentKey = 'antigravity:parent-wd-1';
      const disp = await svc.callTool(DISPATCH_TOOL_NAME, { task: 'Fix failing tests' }, parentKey);
      const { workerSessionKey, taskId } = JSON.parse(disp.message);

      // 1) Consecutive error loop (>=3 failed tool calls) -> fires <dispatch-check reason="error_loop">
      mock.snapshots.set(workerSessionKey, {
        taskId,
        phase: 'streaming',
        text: 'Retrying test...',
        toolCalls: [
          { name: 'run_command', status: 'failed', summary: 'vitest #1' },
          { name: 'run_command', status: 'failed', summary: 'vitest #2' },
          { name: 'run_command', status: 'failed', summary: 'vitest #3' },
        ],
      });
      svc.runWatchdogTick();
      await new Promise((r) => setTimeout(r, 20));
      const checkCall1 = mock.promptCalls.find(
        (c) => c.req.sessionKey === parentKey && String(c.req.prompt).includes('<dispatch-check'),
      );
      expect(checkCall1).toBeDefined();
      expect(String(checkCall1!.req.prompt)).toContain('reason="error_loop"');
      expect(svc.getLiveProgress(parentKey).workers[0].alert).toBe('error_loop');

      // Settle the parent check-in turn so parent becomes idle again before next watchdog tick
      mock.emitSettled(parentKey, mock.host.liveTaskId?.(parentKey) ?? 't-check-1', { text: 'Acknowledged check-in' });

      // 2) Blocked interaction -> fires <dispatch-check reason="blocked_interaction">
      mock.snapshots.set(workerSessionKey, {
        taskId,
        phase: 'streaming',
        text: 'Need permission',
        interactions: [{ promptId: 'p1', kind: 'approval', title: 'Allow rm -rf build?' }],
      });
      svc.runWatchdogTick();
      await new Promise((r) => setTimeout(r, 20));
      const checkCalls = mock.promptCalls.filter(
        (c) => c.req.sessionKey === parentKey && String(c.req.prompt).includes('<dispatch-check'),
      );
      expect(checkCalls.length).toBe(2);
      expect(String(checkCalls[1].req.prompt)).toContain('reason="blocked_interaction"');
      expect(String(checkCalls[1].req.prompt)).toContain('Allow rm -rf build?');
    } finally {
      svc.dispose();
    }
  });
});

describe('Agent Dispatch v1.3.0 Upgrades: Persistent Queue, State Machine, Watchdog Precision, Verify Gate, DAG, Blackboard & SSE/Control HTTP Routes', () => {
  it('requeues on ANY delivery error, moves to dead-letter queue after max retries, and persists/recovers across restarts', async () => {
    const homeDir = makeTmpDir('kitsune-ad-dlq-');
    const parentKey = 'antigravity:parent-dlq-1';
    let failParentDeliveries = true;
    let parentDeliveryAttempts = 0;

    const mock = createMockHost();
    const basePrompt = mock.host.prompt!;
    mock.host.prompt = async (req, opts) => {
      if (req.sessionKey === parentKey) {
        parentDeliveryAttempts += 1;
        if (failParentDeliveries) {
          throw new Error('Unexpected IPC channel closed');
        }
      }
      return basePrompt(req, opts);
    };

    const svc = createAgentDispatchService({
      host: mock.host,
      homeDir,
      registerGlobalBridge: false,
      maxReportDeliveryAttempts: 3,
      reportRetryDelaysMs: [15, 15, 15],
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 'vibe-1', alias: 'Vibe Coder', agent: 'vibe', model: 'deepseek-chat', effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      const disp = await svc.callTool(DISPATCH_TOOL_NAME, { task: 'Do work' }, parentKey);
      const { workerSessionKey, taskId } = JSON.parse(disp.message);
      mock.emitSettled(workerSessionKey, taskId, { text: 'Work finished!' });

      // Wait for 3 attempts -> dead-lettered (NOT dropped silently even though error doesn't match /busy/!)
      await new Promise((r) => setTimeout(r, 220));
      expect(parentDeliveryAttempts).toBe(3);
      const progress = svc.getLiveProgress(parentKey);
      expect(progress.deadLetters).toBeDefined();
      expect(progress.deadLetters!.length).toBe(1);
      expect(progress.deadLetters![0].workerSessionKey).toBe(workerSessionKey);
      expect(progress.deadLetters![0].error).toContain('IPC channel closed');
    } finally {
      svc.dispose();
    }

    // Verify dead-letter persisted to disk and loads on restart
    const svc2 = createAgentDispatchService({
      host: mock.host,
      homeDir,
      registerGlobalBridge: false,
    });
    try {
      const progress2 = svc2.getLiveProgress(parentKey);
      expect(progress2.deadLetters!.length).toBe(1);
      expect(progress2.deadLetters![0].targetAlias).toBe('Vibe Coder');
    } finally {
      svc2.dispose();
    }
  });

  it('enforces strict running -> stopping -> idle state machine, preserves recentWorkers, and enforces maxConcurrency', async () => {
    const homeDir = makeTmpDir('kitsune-ad-sm-');
    const parentKey = 'antigravity:parent-sm-1';
    const observedStatuses: string[] = [];

    const mock = createMockHost();
    // Simulate delayed stop settle (worker stays live for 80ms after stopSession)
    mock.host.stopSession = (sessionKey) => {
      mock.stoppedKeys.push(sessionKey);
      setTimeout(() => {
        mock.liveTaskIds.delete(sessionKey);
        const prev = mock.snapshots.get(sessionKey);
        if (prev) mock.snapshots.set(sessionKey, { ...prev, phase: 'idle' });
      }, 80);
    };

    const svc = createAgentDispatchService({
      host: mock.host,
      homeDir,
      registerGlobalBridge: false,
      stopPollIntervalMs: 15,
      stopSettleTimeoutMs: 500,
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          maxConcurrency: 2,
          targets: [
            { id: 'vibe-1', alias: 'Vibe', agent: 'vibe', model: 'deepseek-chat', effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      const d1 = await svc.callTool(DISPATCH_TOOL_NAME, { task: 'Task 1' }, parentKey);
      expect(d1.ok).toBe(true);
      const w1 = JSON.parse(d1.message).workerSessionKey;

      const d2 = await svc.callTool(DISPATCH_TOOL_NAME, { task: 'Task 2', fresh: true }, parentKey);
      expect(d2.ok).toBe(true);

      // 3rd concurrent worker exceeds maxConcurrency=2 -> rejected cleanly!
      const d3 = await svc.callTool(DISPATCH_TOOL_NAME, { task: 'Task 3', fresh: true }, parentKey);
      expect(d3.ok).toBe(false);
      expect(JSON.parse(d3.message).status).toBe('concurrency_limit');

      // Stop w1 and verify it transitions through 'stopping' before becoming 'idle'
      const stopPromise = svc.stopWorker({ parentSessionKey: parentKey, workerSessionKey: w1 });
      await new Promise((r) => setTimeout(r, 20));
      const midProgress = svc.getLiveProgress(parentKey);
      const midW1 = midProgress.workers.find((w) => w.workerSessionKey === w1);
      if (midW1) observedStatuses.push(midW1.status);
      await stopPromise;

      expect(observedStatuses).toContain('stopping');
      expect(mock.liveTaskIds.has(w1)).toBe(false);
      const afterProgress = svc.getLiveProgress(parentKey);
      expect(afterProgress.recentWorkers?.some((w) => w.workerSessionKey === w1 && w.lastStatus === 'stopped')).toBe(true);
    } finally {
      svc.dispose();
    }
  });

  it('watchdog grants running-tool stall immunity, catches sliding-window error_loop (6/10), and coalesces checks while parent is busy', async () => {
    const homeDir = makeTmpDir('kitsune-ad-wd2-');
    const parentKey = 'antigravity:parent-wd2-1';
    const mock = createMockHost();
    const svc = createAgentDispatchService({
      host: mock.host,
      homeDir,
      registerGlobalBridge: false,
      watchdogTickMs: 60_000,
      stallThresholdMs: 30,
      checkCooldownMs: 0,
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          supervisionMode: 'watchdog',
          targets: [
            { id: 'vibe-1', alias: 'Vibe', agent: 'vibe', model: 'deepseek-chat', effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      const disp = await svc.callTool(DISPATCH_TOOL_NAME, { task: 'Long build' }, parentKey);
      const { workerSessionKey, taskId } = JSON.parse(disp.message);

      // 1) Active running tool -> NOT stalled even after > stallThresholdMs!
      mock.snapshots.set(workerSessionKey, {
        taskId,
        phase: 'streaming',
        text: 'Compiling...',
        toolCalls: [{ name: 'run_command', status: 'running', summary: 'npm run build' }],
      });
      svc.runWatchdogTick();
      await new Promise((r) => setTimeout(r, 50));
      svc.runWatchdogTick();
      expect(svc.getLiveProgress(parentKey).workers[0].alert).toBeNull();

      // 2) Sliding-window error_loop: alternating fail/done (never 3 consecutive!) with 6 failures in last 10
      // Make parent busy so check is COALESCED instead of dropped!
      mock.liveTaskIds.set(parentKey, 'parent-busy-task');
      mock.snapshots.set(parentKey, { taskId: 'parent-busy-task', phase: 'streaming', text: 'Thinking...' });
      mock.snapshots.set(workerSessionKey, {
        taskId,
        phase: 'streaming',
        text: 'Retrying...',
        toolCalls: [
          { name: 'cmd', status: 'failed' },
          { name: 'cmd', status: 'failed' },
          { name: 'cmd', status: 'done' },
          { name: 'cmd', status: 'failed' },
          { name: 'cmd', status: 'failed' },
          { name: 'cmd', status: 'done' },
          { name: 'cmd', status: 'failed' },
          { name: 'cmd', status: 'done' },
          { name: 'cmd', status: 'failed' },
          { name: 'cmd', status: 'done' },
        ],
      });
      svc.runWatchdogTick();
      expect(svc.getLiveProgress(parentKey).workers[0].alert).toBe('error_loop');
      expect(
        mock.promptCalls.some((c) => c.req.sessionKey === parentKey && String(c.req.prompt).includes('<dispatch-check')),
      ).toBe(false);

      // Parent settles -> coalesced <dispatch-check> is drained immediately!
      mock.emitSettled(parentKey, 'parent-busy-task', { text: 'Parent ready' });
      await new Promise((r) => setTimeout(r, 40));
      const checkCall = mock.promptCalls.find(
        (c) => c.req.sessionKey === parentKey && String(c.req.prompt).includes('<dispatch-check'),
      );
      expect(checkCall).toBeDefined();
      expect(String(checkCall!.req.prompt)).toContain('reason="error_loop"');
      expect(String(checkCall!.req.prompt)).toContain('6/10');
    } finally {
      svc.dispose();
    }
  });

  it('runs verification gate on worker settle and preserves head+tail in truncated replies', async () => {
    const homeDir = makeTmpDir('kitsune-ad-ver-');
    const parentKey = 'antigravity:parent-ver-1';
    const mock = createMockHost({ workdir: homeDir });
    const svc = createAgentDispatchService({
      host: mock.host,
      homeDir,
      registerGlobalBridge: false,
    });

    try {
      // Unit test head+tail truncation helper
      const head = 'HEAD_MARKER_START\n' + 'a'.repeat(500);
      const middle = 'm'.repeat(1000);
      const tail = 'z'.repeat(300) + '\nTAIL_MARKER_FINAL_ERROR';
      const truncated = truncateReplyHeadTail(head + middle + tail, 'vibe:w-1', 600);
      expect(truncated).toContain('HEAD_MARKER_START');
      expect(truncated).toContain('TAIL_MARKER_FINAL_ERROR');
      expect(truncated).toContain('truncated');

      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            {
              id: 'vibe-1',
              alias: 'Vibe',
              agent: 'vibe',
              model: 'deepseek-chat',
              effort: null,
              roleNote: '',
              enabled: true,
              verifyCommand: 'node -e "console.log(\'VERIFY_OK_123\')"',
            },
          ],
        },
      });

      const disp = await svc.callTool(DISPATCH_TOOL_NAME, { task: 'Edit and verify' }, parentKey);
      const { workerSessionKey, taskId } = JSON.parse(disp.message);
      mock.emitSettled(workerSessionKey, taskId, { text: 'All done.' });

      const deadline = Date.now() + 3000;
      let reportCall = mock.promptCalls.find(
        (c) => c.req.sessionKey === parentKey && String(c.req.prompt).includes('<dispatch-result'),
      );
      while (!reportCall && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
        reportCall = mock.promptCalls.find(
          (c) => c.req.sessionKey === parentKey && String(c.req.prompt).includes('<dispatch-result'),
        );
      }
      expect(reportCall).toBeDefined();
      expect(String(reportCall!.req.prompt)).toContain('verify="passed"');
      expect(String(reportCall!.req.prompt)).toContain('VERIFY_OK_123');
      expect(svc.getLiveProgress(parentKey).recentWorkers?.[0]?.verifyResult?.status).toBe('passed');
    } finally {
      svc.dispose();
    }
  });

  it('orchestrates DAG dependsOn auto-launch, detects file-claim conflicts, and shares blackboard notes between brain and workers', async () => {
    const homeDir = makeTmpDir('kitsune-ad-dag-');
    const parentKey = 'antigravity:parent-dag-1';
    const mock = createMockHost();
    const svc = createAgentDispatchService({
      host: mock.host,
      homeDir,
      registerGlobalBridge: false,
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 'vibe-1', alias: 'Coder', agent: 'vibe', model: 'deepseek-chat', effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      // Task A launches immediately claiming src/app.ts
      const resA = await svc.callTool(
        DISPATCH_TOOL_NAME,
        { taskId: 'task-a', task: 'Build types', claimedFiles: ['src/app.ts'] },
        parentKey,
      );
      expect(resA.ok).toBe(true);
      const bodyA = JSON.parse(resA.message);
      expect(bodyA.status).toBe('dispatched');
      expect(bodyA.dagTaskId).toBe('task-a');

      // Task B depends on task-a AND also claims src/app.ts -> queued as 'blocked' + file-claim conflict warning!
      const resB = await svc.callTool(
        DISPATCH_TOOL_NAME,
        {
          taskId: 'task-b',
          task: 'Build UI using types',
          dependsOn: ['task-a'],
          claimedFiles: ['src/app.ts'],
          fresh: true,
        },
        parentKey,
      );
      expect(resB.ok).toBe(true);
      const bodyB = JSON.parse(resB.message);
      expect(bodyB.status).toBe('blocked');
      expect(bodyB.fileClaimConflicts).toHaveLength(1);
      expect(bodyB.fileClaimConflicts[0].file).toBe('src/app.ts');
      expect(mock.promptCalls).toHaveLength(1); // Task B has NOT launched yet!

      // Worker A posts a note to shared blackboard (allowed!), while dispatch_agent remains blocked!
      const workerA = bodyA.workerSessionKey;
      const postRes = await svc.callTool(
        POST_BOARD_NOTE_TOOL_NAME,
        { kind: 'decision', text: 'Exported UserDTO from src/app.ts', files: ['src/app.ts'] },
        workerA,
      );
      expect(postRes.ok).toBe(true);
      expect((await svc.callTool(DISPATCH_TOOL_NAME, { task: 'recurse' }, workerA)).ok).toBe(false);

      // Brain reads blackboard notes and sees both the conflict alert and worker's decision note
      const readRes = await svc.callTool(READ_BOARD_NOTES_TOOL_NAME, {}, parentKey);
      expect(readRes.ok).toBe(true);
      const notes = JSON.parse(readRes.message).notes as Array<{ kind: string; text: string }>;
      expect(notes.some((n) => n.kind === 'alert' && n.text.includes('src/app.ts'))).toBe(true);
      expect(notes.some((n) => n.kind === 'decision' && n.text.includes('UserDTO'))).toBe(true);

      // Settle Task A -> Task B automatically unblocks and launches!
      mock.emitSettled(workerA, bodyA.taskId, { text: 'Types ready' });
      await new Promise((r) => setTimeout(r, 80));
      const board = svc.getMissionBoard(parentKey);
      expect(board.tasks.find((t) => t.taskId === 'task-a')?.status).toBe('completed');
      expect(board.tasks.find((t) => t.taskId === 'task-b')?.status).toBe('running');
      expect(mock.promptCalls.some((c) => String(c.req.prompt).includes('Build UI using types'))).toBe(true);
    } finally {
      svc.dispose();
    }
  });

  it('serves new HTTP control & SSE endpoints: /events, /steer-worker, /interact-worker, /diff, /board', async () => {
    const homeDir = makeTmpDir('kitsune-ad-http-');
    const parentKey = 'antigravity:parent-http-1';
    const interactionsReceived: Array<Record<string, unknown>> = [];
    const mock = createMockHost({
      workdir: homeDir,
      respondInteraction: async (args) => {
        interactionsReceived.push(args);
        return { ok: true };
      },
    });
    const fake = createFakeHonoApp();
    let sseHandler: ((c: AgentDispatchRouteContext) => unknown) | null = null;
    const origGet = fake.app.get;
    fake.app.get = (p, h) => {
      if (p === '/api/agent-dispatch/events') sseHandler = h;
      return origGet(p, h);
    };

    const { service: svc, dispose } = mountAgentDispatch({
      app: fake.app,
      host: mock.host,
      homeDir,
      registerGlobalBridge: false,
      sseHeartbeatIntervalMs: 60_000,
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 'vibe-1', alias: 'Vibe', agent: 'vibe', model: 'deepseek-chat', effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      // 1) SSE endpoint streams initial progress + board, then live board event on post_board_note
      expect(sseHandler).toBeTruthy();
      const sseRes = sseHandler!({
        req: { query: (k) => (k === 'parentSessionKey' ? parentKey : undefined), text: async () => '' },
        json: (d, s) => ({ status: s, data: d }),
      }) as Response;
      expect(sseRes).toBeInstanceOf(Response);
      expect(sseRes.headers.get('Content-Type')).toContain('text/event-stream');
      const reader = sseRes.body!.getReader();
      const dec = new TextDecoder();
      const firstChunk = await reader.read();
      expect(dec.decode(firstChunk.value)).toContain('event: progress');

      // Dispatch a worker
      const disp = await svc.callTool(DISPATCH_TOOL_NAME, { task: 'Work on feature' }, parentKey);
      const { workerSessionKey, taskId } = JSON.parse(disp.message);
      mock.snapshots.set(workerSessionKey, {
        taskId,
        phase: 'streaming',
        text: 'Line 1\nLine 2\nLine 3',
        interactions: [{ promptId: 'int-42', kind: 'approval', title: 'Run npm test?' }],
        toolCalls: [{ name: 'Edit', status: 'done', input: { file_path: 'src/demo.ts' }, stat: { added: 5, removed: 1 } }],
      });

      // 2) POST /api/agent-dispatch/interact-worker
      const interRes = await fake.invoke('POST', '/api/agent-dispatch/interact-worker', {
        body: { parentSessionKey: parentKey, workerSessionKey, decision: 'approve' },
      });
      expect(interRes.status).toBe(200);
      expect((interRes.data as { ok: boolean }).ok).toBe(true);
      expect(interactionsReceived).toHaveLength(1);
      expect(interactionsReceived[0]).toMatchObject({
        sessionKey: workerSessionKey,
        interactionId: 'int-42',
        decision: 'approve',
      });

      // 3) POST /api/agent-dispatch/steer-worker
      const steerRes = await fake.invoke('POST', '/api/agent-dispatch/steer-worker', {
        body: { parentSessionKey: parentKey, workerSessionKey, instruction: 'Focus on edge cases' },
      });
      expect(steerRes.status).toBe(200);
      expect((steerRes.data as { ok: boolean }).ok).toBe(true);

      // 4) GET /api/agent-dispatch/diff (falls back cleanly to tool-inferred in non-git temp dir)
      const diffRes = await fake.invoke('GET', '/api/agent-dispatch/diff', {
        query: { workerSessionKey, parentSessionKey: parentKey },
      });
      expect(diffRes.status).toBe(200);
      expect((diffRes.data as { ok: boolean; workerSessionKey: string }).workerSessionKey).toBe(workerSessionKey);

      // 5) GET /api/agent-dispatch/board
      await svc.callTool(POST_BOARD_NOTE_TOOL_NAME, { text: 'Hello board' }, parentKey);
      const boardRes = await fake.invoke('GET', '/api/agent-dispatch/board', {
        query: { parentSessionKey: parentKey },
      });
      expect(boardRes.status).toBe(200);
      const boardData = boardRes.data as { ok: boolean; notes: Array<{ text: string }> };
      expect(boardData.ok).toBe(true);
      expect(boardData.notes.some((n) => n.text === 'Hello board')).toBe(true);

      await reader.cancel();
    } finally {
      dispose();
    }
  });
});
