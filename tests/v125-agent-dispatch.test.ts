import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PERMISSION_TIERS,
  PERMISSION_TIER_RANK,
  type DispatchStateResponse,
} from '../shared/dispatch-types';
import {
  DISPATCH_TOOL_NAME,
  RESET_WORKER_TOOL_NAME,
  RUNNABLE_DISPATCH_AGENT_IDS,
  buildDispatchPolicyPrompt,
  createAgentDispatchService,
  extractChangedFilesFromToolCalls,
  inferBrainPermissionTier,
  mapTierToDriverPolicy,
  minPermissionTier,
  mountAgentDispatch,
  normalizeDispatchCatalog,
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
  let escaped = false;
  for (let i = openBrace; i < source.length; i++) {
    const ch = source[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && (inSingle || inDouble || inTemplate)) {
      escaped = true;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '`') inTemplate = false;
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
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(startIdx, i + 1);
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

function createMockHost(overrides: Partial<AgentDispatchHostLike> = {}) {
  const settledListeners = new Set<(key: string, tid: string | null, failure: unknown) => void>();
  const sessionListeners = new Set<(key: string) => void>();
  const snapshots = new Map<string, DispatchTurnSnapshotLike>();
  const lastSettled = new Map<string, DispatchTurnSnapshotLike>();
  const agentModeOverrides = new Map<string, string>();
  const titleOverrides = new Map<string, string>();
  const promptCalls: Array<{ req: Record<string, unknown>; opts?: { presetSessionId?: string } }> = [];
  const originNotes: Array<{ sessionKey: string; taskId: string; origin: Record<string, unknown> }> = [];
  const adoptedCalls: Array<Record<string, unknown>> = [];
  const stoppedKeys: string[] = [];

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
    lastSettledByKey: lastSettled,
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
      promptCalls.push({ req, opts });
      const agent = String(req.agent || 'vibe');
      const sessionKey =
        typeof req.sessionKey === 'string' && req.sessionKey
          ? req.sessionKey
          : `${agent}:${opts?.presetSessionId || 'auto'}`;
      const taskId = `task-${++taskSeq}`;
      snapshots.set(sessionKey, { taskId, phase: 'running', text: '' });
      return { sessionKey, taskId };
    },
    noteTurnOrigin: (sessionKey, taskId, origin) => {
      originNotes.push({ sessionKey, taskId, origin });
    },
    stopSession: (sessionKey) => {
      stoppedKeys.push(sessionKey);
    },
    messaging: () => ({
      adoptSpawned: async (args) => {
        adoptedCalls.push(args);
        return { ok: true };
      },
    }),
    ...overrides,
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
    snapshots.set(sessionKey, full);
    lastSettled.set(sessionKey, full);
    for (const cb of [...sessionListeners]) cb(sessionKey);
    for (const cb of [...settledListeners]) cb(sessionKey, taskId, failure);
  }

  return {
    host,
    promptCalls,
    originNotes,
    adoptedCalls,
    stoppedKeys,
    snapshots,
    agentModeOverrides,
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
  it('covers all 12 runnable CLIs across all 4 tiers without ever escalating effectiveTier', () => {
    expect(RUNNABLE_DISPATCH_AGENT_IDS).toHaveLength(12);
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
// 3. Session Reuse, Live Permission Inheritance, Anti-Recursion & Hybrid Timeout
// ============================================================================

describe('Agent Dispatch Execution: High-Cache Reuse, Live Permissions, Anti-Recursion & Hybrid Wait', () => {
  it('enforces default-OFF, injects cache-safe policy prompt, reuses worker session, updates live permissions, and blocks recursion', async () => {
    const homeDir = makeTmpDir('kitsune-ad-exec-');
    const mock = createMockHost();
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

      // Default OFF: zero tools, zero policy prompt
      expect(svc.getTools(parentKey)).toEqual([]);
      expect(svc.getPolicyPrompt('antigravity', parentKey, true)).toBe('');

      // Enable dispatch for antigravity -> vibe
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'on-demand',
          reuseSession: true,
          timeoutSec: 180,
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

      // Policy prompt: turn 1 injected for ACP, turn 2 empty (zero cache bust!)
      const p1 = svc.getPolicyPrompt('antigravity', parentKey, true);
      expect(p1).toContain('<agent-dispatch mode="on-demand">');
      expect(p1).toContain('alias="vibe-deepseek"');
      expect(svc.getPolicyPrompt('antigravity', parentKey, false)).toBe('');

      // Claude keeps identical prompt across turns for prompt-cache stability
      await svc.saveConfig({
        agent: 'claude',
        config: {
          enabled: true,
          triggerMode: 'on-demand',
          reuseSession: true,
          timeoutSec: 180,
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
      expect(svc.getPolicyPrompt('claude', 'claude:c1', true)).toBe(
        svc.getPolicyPrompt('claude', 'claude:c1', false),
      );

      // Tools exposed to brain
      const tools = svc.getTools(parentKey);
      expect(tools.map((t) => t.name)).toEqual([DISPATCH_TOOL_NAME, RESET_WORKER_TOOL_NAME]);
      expect(svc.handlesTool(DISPATCH_TOOL_NAME)).toBe(true);
      expect(svc.isLongTool(DISPATCH_TOOL_NAME)).toBe(true);
      expect(svc.isLongTool(RESET_WORKER_TOOL_NAME)).toBe(false);

      // Turn 1 dispatch -> creates worker session
      const call1Promise = svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'vibe-deepseek', task: 'Implement feature A', context: 'Plan decided' },
        parentKey,
      );
      await vi.waitFor(() => expect(mock.promptCalls).toHaveLength(1));
      const req1 = mock.promptCalls[0];
      expect(req1.opts?.presetSessionId).toBeTruthy();
      expect(req1.req.sessionKey).toBeUndefined();
      expect(req1.req.agentMode).toBe('auto-approve'); // inherited full-access!

      const workerKey1 = `vibe:${req1.opts!.presetSessionId}`;
      expect(suppressed).toContain(workerKey1);
      expect(svc.isDelegatedWorker(workerKey1)).toBe(true);
      expect(svc.getPermissionTier('vibe', req1.opts!.presetSessionId)).toBe('full-access');
      expect(svc.getVibeMode(req1.opts!.presetSessionId)).toBe('auto-approve');

      // STRICT ANTI-RECURSION: worker sees ZERO tools, ZERO prompt, and tool call rejected!
      expect(svc.getTools(workerKey1)).toEqual([]);
      expect(svc.getPolicyPrompt('vibe', workerKey1, true)).toBe('');
      const recRes = await svc.callTool(DISPATCH_TOOL_NAME, { task: 'recurse' }, workerKey1);
      expect(recRes.ok).toBe(false);
      expect(recRes.message).toContain('recursion');

      // Settle Turn 1 with toolCalls diff + usage
      mock.emitSettled(workerKey1, 'task-1', {
        text: 'Implemented feature A cleanly.',
        usage: { sessionTotals: { input: 1200, output: 300, cachedInput: 800 } },
        toolCalls: [
          {
            name: 'Edit',
            stat: { files: [{ path: 'src/a.ts', added: 10, removed: 2 }] },
          },
          {
            name: 'Edit',
            stat: { files: [{ path: 'src/a.ts', added: 5, removed: 1 }] },
          },
          {
            name: 'Write',
            input: { file_path: 'src/b.ts' },
          },
        ],
      });

      const res1 = await call1Promise;
      expect(res1.ok).toBe(true);
      const body1 = JSON.parse(res1.message);
      expect(body1).toMatchObject({
        status: 'completed',
        workerSessionKey: workerKey1,
        inheritedTier: 'full-access',
        reused: false,
        turns: 1,
        reply: 'Implemented feature A cleanly.',
        changedFiles: [
          { path: 'src/a.ts', added: 15, removed: 3 },
          { path: 'src/b.ts' },
        ],
        usage: { inputTokens: 1200, outputTokens: 300, cachedInputTokens: 800 },
      });

      // Live permission downgrade on brain (antigravity switches to 'plan' -> read-only!)
      permState.antigravity = { agentMode: 'plan' };

      // Turn 2 dispatch -> REUSES the EXACT same workerSessionKey with UPDATED read-only tier!
      const call2Promise = svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'vibe-deepseek', task: 'Review feature A' },
        parentKey,
      );
      await vi.waitFor(() => expect(mock.promptCalls).toHaveLength(2));
      const req2 = mock.promptCalls[1];
      expect(req2.opts?.presetSessionId).toBeUndefined();
      expect(req2.req.sessionKey).toBe(workerKey1);
      expect(req2.req.agentMode).toBe('plan'); // live re-evaluated downgrade!
      expect(svc.getPermissionTier('vibe', workerKey1)).toBe('read-only');
      expect(svc.getVibeMode(workerKey1)).toBe('plan');

      mock.emitSettled(workerKey1, 'task-2', { text: 'Looks good.' });
      const res2 = await call2Promise;
      expect(res2.ok).toBe(true);
      const body2 = JSON.parse(res2.message);
      expect(body2.workerSessionKey).toBe(workerKey1);
      expect(body2.reused).toBe(true);
      expect(body2.turns).toBe(2);
      expect(body2.inheritedTier).toBe('read-only');

      // Reset via MCP tool -> next call allocates a NEW workerSessionKey
      const resetRes = await svc.callTool(
        RESET_WORKER_TOOL_NAME,
        { target: 'vibe-deepseek' },
        parentKey,
      );
      expect(resetRes.ok).toBe(true);
      expect(JSON.parse(resetRes.message).removed).toBe(1);

      const call3Promise = svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'vibe-deepseek', task: 'Fresh task' },
        parentKey,
      );
      await vi.waitFor(() => expect(mock.promptCalls).toHaveLength(3));
      const workerKey3 = `vibe:${mock.promptCalls[2].opts!.presetSessionId}`;
      expect(workerKey3).not.toBe(workerKey1);
      mock.emitSettled(workerKey3, 'task-3', { text: 'Fresh done.' });
      const res3 = await call3Promise;
      expect(JSON.parse(res3.message).reused).toBe(false);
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

  it('handles hybrid async timeout without killing worker and supports AbortSignal cancellation', async () => {
    const homeDir = makeTmpDir('kitsune-ad-timeout-');
    const mock = createMockHost();
    const svc = createAgentDispatchService({
      host: mock.host,
      homeDir,
      minWaitTimeoutMs: 40,
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'on-demand',
          reuseSession: true,
          timeoutSec: 180,
          targets: [
            {
              id: 'vibe-1',
              alias: 'vibe',
              agent: 'vibe',
              model: 'deepseek-v4-1-flash-1017',
              effort: null,
              roleNote: '',
              enabled: true,
            },
          ],
        },
      });

      // 1) Timeout -> does NOT kill worker, adopts via messaging().adoptSpawned, returns status: running
      const res = await svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'vibe', task: 'Long build', timeoutSec: 0.05 },
        'antigravity:p-timeout',
      );
      expect(res.ok).toBe(true);
      const parsed = JSON.parse(res.message);
      expect(parsed.status).toBe('running');
      expect(mock.stoppedKeys).toEqual([]);
      expect(mock.adoptedCalls).toHaveLength(1);
      expect(mock.adoptedCalls[0].via).toBe(DISPATCH_TOOL_NAME);

      // Background settle later transitions worker back to idle
      mock.emitSettled(parsed.workerSessionKey, 'task-1', { text: 'Finished later' });
      expect(svc.listWorkers('antigravity:p-timeout')[0].status).toBe('idle');

      // 2) AbortSignal -> stops worker cleanly
      const ctrl = new AbortController();
      const abortPromise = svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'vibe', task: 'Cancel me', fresh: true, timeoutSec: 5 },
        'antigravity:p-timeout',
        ctrl.signal,
      );
      await vi.waitFor(() => expect(mock.promptCalls).toHaveLength(2));
      ctrl.abort();
      const abortRes = await abortPromise;
      expect(abortRes.ok).toBe(false);
      expect(JSON.parse(abortRes.message).status).toBe('aborted');
      expect(mock.stoppedKeys).toHaveLength(1);
    } finally {
      svc.dispose();
    }
  });

  it('extracts deduplicated changed files and deterministic sorted policy prompt', () => {
    const files = extractChangedFilesFromToolCalls([
      { name: 'Edit', stat: { files: [{ path: 'a.ts', added: 3, removed: 1 }] } },
      { name: 'Edit', stat: { files: [{ path: 'a.ts', added: 2, removed: 0 }] } },
      { name: 'Write', input: { path: 'b.ts' } },
      { name: 'Read', input: { path: 'ignored.ts' } },
    ]);
    expect(files).toEqual([
      { path: 'a.ts', added: 5, removed: 1 },
      { path: 'b.ts' },
    ]);

    const pA = buildDispatchPolicyPrompt([
      { id: 'b', alias: 'B', agent: 'vibe', model: null, effort: null, roleNote: '', enabled: true },
      { id: 'a', alias: 'A', agent: 'claude', model: 'sonnet', effort: 'high', roleNote: 'Review', enabled: true },
    ]);
    const pB = buildDispatchPolicyPrompt([
      { id: 'a', alias: 'A', agent: 'claude', model: 'sonnet', effort: 'high', roleNote: 'Review', enabled: true },
      { id: 'b', alias: 'B', agent: 'vibe', model: null, effort: null, roleNote: '', enabled: true },
    ]);
    expect(pA).toBe(pB);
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
      'a10==="vibe"&&await this["vibeDriver"]?.["releaseIdleWarm"]("agent update")',
    );
    expect(patchedSrc).toContain(
      'BKc=new Set(["grok","opencode","kimi","zcode","antigravity","codebuddy","vibe"])',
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
  });
});
