import { transformSync } from 'esbuild';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DispatchAgentOption, DispatchStateResponse } from '../shared/dispatch-types';
import { resetExtrasServerCache } from '../src/extras/api';
import {
  agentDispatchApi,
  agentDispatchStore,
  createNewDispatchTarget,
  formatDispatchTargetTag,
  getAgentDispatchSummary,
  normalizeCliDispatchConfig,
  normalizeCustomPrompt,
  normalizeDispatchCatalog,
  normalizeDispatchState,
  normalizePermissionTier,
  resolveTargetEfforts,
} from '../src/extras/agentDispatchStore';
import { formatToolbarShortAlias } from '../src/extras/AgentDispatchPicker';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const liveVendorDir = path.join(root, 'vendor');
const liveRendererDir = path.join(liveVendorDir, 'renderer');

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function copyFileIfExists(src: string, dst: string): void {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function makeSampleState(): DispatchStateResponse {
  return {
    ok: true,
    config: {
      version: 1,
      byAgent: {
        antigravity: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            {
              id: 'tgt-vibe-1',
              alias: 'Vibe 编码手',
              agent: 'vibe',
              model: 'deepseek-chat',
              effort: 'high',
              roleNote: '快速写代码与跑测试',
              enabled: true,
            },
            {
              id: 'tgt-missing-1',
              alias: 'Old Grok',
              agent: 'grok',
              model: 'grok-code',
              effort: null,
              roleNote: '',
              enabled: true,
            },
          ],
        },
        claude: {
          enabled: false,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            {
              id: 'tgt-codex-1',
              alias: 'Codex',
              agent: 'codex',
              model: 'gpt-5-codex',
              effort: 'medium',
              roleNote: '',
              enabled: true,
            },
          ],
        },
      },
    },
    agents: [
      {
        id: 'antigravity',
        label: 'Antigravity',
        installed: true,
        signedIn: true,
        runnable: true,
        currentPermissionTier: 'full-access',
      },
      {
        id: 'vibe',
        label: 'Mistral Vibe',
        installed: true,
        signedIn: true,
        runnable: true,
        currentPermissionTier: 'workspace-edit',
      },
      {
        id: 'claude',
        label: 'Claude Code',
        installed: true,
        signedIn: true,
        runnable: true,
        currentPermissionTier: 'ask',
      },
      {
        id: 'codex',
        label: 'Codex',
        installed: true,
        signedIn: true,
        runnable: true,
        currentPermissionTier: 'read-only',
      },
    ],
    uninstalledReferenced: ['grok'],
    workers: [
      {
        parentSessionKey: 'antigravity:parent-1',
        parentAgent: 'antigravity',
        slotKey: 'tgt-vibe-1',
        targetId: 'tgt-vibe-1',
        targetAlias: 'Vibe 编码手',
        workerSessionKey: 'vibe:worker-1',
        workerAgent: 'vibe',
        workerModel: 'deepseek-chat',
        inheritedTier: 'full-access',
        turns: 3,
        createdAt: 1_700_000_000_000,
        lastUsedAt: 1_700_000_060_000,
        status: 'idle',
      },
    ],
    enabledCount: 1,
  };
}

describe('v1.2.5 agentDispatchStore & simple-CORS HTTP client', () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    agentDispatchStore.reset();
    resetExtrasServerCache();
    vi.restoreAllMocks();
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = originalWindow;
    }
    globalThis.fetch = originalFetch;
  });

  it('uses simple-CORS GET/POST (?token= auth, ZERO custom POST headers) and syncs subscribers', async () => {
    let liveState = makeSampleState();

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/agent-dispatch/state') && init?.method === 'GET') {
        return new Response(JSON.stringify(liveState), { status: 200 });
      }
      if (url.includes('/api/agent-dispatch/config') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as {
          agent?: string;
          config?: DispatchStateResponse['config']['byAgent'][string];
        };
        if (body.agent && body.config) {
          liveState = {
            ...liveState,
            config: {
              version: 1,
              byAgent: { ...liveState.config.byAgent, [body.agent]: body.config },
            },
            enabledCount: Object.values({
              ...liveState.config.byAgent,
              [body.agent]: body.config,
            }).filter((c) => c.enabled).length,
          };
        }
        return new Response(JSON.stringify(liveState), { status: 200 });
      }
      if (url.includes('/api/agent-dispatch/models') && init?.method === 'GET') {
        return new Response(
          JSON.stringify({
            ok: true,
            agent: 'vibe',
            models: [
              { id: 'deepseek-chat', label: 'DeepSeek Chat' },
              { id: 'devstral-2', label: 'Devstral 2' },
            ],
            defaultModel: 'deepseek-chat',
            effortByModel: {
              'deepseek-chat': [
                { id: 'low', label: 'Low' },
                { id: 'high', label: 'High', default: true },
                { id: 'xhigh', label: 'XHigh', unavailable: true },
              ],
            },
            defaultEffort: 'high',
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/agent-dispatch/reset-worker') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as { workerSessionKey?: string };
        const nextWorkers = liveState.workers.filter((w) => w.workerSessionKey !== body.workerSessionKey);
        const removed = liveState.workers.length - nextWorkers.length;
        liveState = { ...liveState, workers: nextWorkers };
        return new Response(JSON.stringify({ ok: true, removed, workers: nextWorkers }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    (globalThis as Record<string, unknown>).window = {
      jay: {
        getServerInfo: async () => ({ phase: 'ready', url: 'http://127.0.0.1:4899', token: 'tok-ad-999' }),
      },
    };
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const notifications: number[] = [];
    const unsubscribe = agentDispatchStore.subscribe(() => {
      notifications.push(agentDispatchStore.getSnapshot().state?.enabledCount ?? -1);
    });

    // Load once + verify TTL dedup skips redundant network call
    const st1 = await agentDispatchStore.load();
    const st2 = await agentDispatchStore.load();
    expect(st1.agents).toHaveLength(4);
    expect(st2).toBe(st1);
    const stateGets = fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/agent-dispatch/state'));
    expect(stateGets).toHaveLength(1);
    expect(String(stateGets[0][0])).toBe('http://127.0.0.1:4899/api/agent-dispatch/state?token=tok-ad-999');

    // Save config -> verify POST has ZERO custom headers and store notifies listeners immediately
    const updated = await agentDispatchStore.saveAgentConfig('claude', {
      enabled: true,
      triggerMode: 'active',
      reuseSession: true,
      customPrompt: 'Prefer Codex for large refactors.',
      targets: [
        {
          id: 'tgt-codex-1',
          alias: 'Codex',
          agent: 'codex',
          model: 'gpt-5-codex',
          effort: 'medium',
          roleNote: 'Refactor',
          enabled: true,
        },
      ],
    });
    expect(updated.enabledCount).toBe(2);
    expect(agentDispatchStore.getSnapshot().state?.config.byAgent.claude?.customPrompt).toBe(
      'Prefer Codex for large refactors.',
    );

    // 1-click toggleAgentEnabled flips ON -> OFF atomically with optimistic update
    const toggledOff = await agentDispatchStore.toggleAgentEnabled('claude');
    expect(toggledOff.config.byAgent.claude?.enabled).toBe(false);
    expect(toggledOff.enabledCount).toBe(1);
    const toggledOn = await agentDispatchStore.toggleAgentEnabled('claude', true);
    expect(toggledOn.config.byAgent.claude?.enabled).toBe(true);
    expect(toggledOn.config.byAgent.claude?.triggerMode).toBe('active');
    expect(toggledOn.enabledCount).toBe(2);

    const configPost = fetchMock.mock.calls.find(
      ([u, init]) => String(u).includes('/api/agent-dispatch/config') && init?.method === 'POST',
    );
    expect(configPost).toBeDefined();
    expect(String(configPost?.[0])).toBe('http://127.0.0.1:4899/api/agent-dispatch/config?token=tok-ad-999');
    expect(configPost?.[1]?.headers).toBeUndefined();
    expect(typeof configPost?.[1]?.body).toBe('string');

    // Models catalog fetch + cache + refresh=1
    const cat1 = await agentDispatchStore.loadModels('vibe', false);
    const cat2 = await agentDispatchStore.loadModels('vibe', false);
    expect(cat1.models.map((m) => m.id)).toEqual(['deepseek-chat', 'devstral-2']);
    expect(cat2).toBe(cat1);
    expect(resolveTargetEfforts(cat1, 'deepseek-chat').map((e) => e.id)).toEqual(['low', 'high']);

    await agentDispatchStore.loadModels('vibe', true);
    const modelGets = fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/agent-dispatch/models'));
    expect(modelGets).toHaveLength(2);
    expect(String(modelGets[0][0])).toContain('agent=vibe');
    expect(String(modelGets[0][0])).toContain('refresh=0');
    expect(String(modelGets[1][0])).toContain('refresh=1');

    // Reset worker -> verify simple-CORS POST and immediate global workers list replacement
    liveState = {
      ...liveState,
      workers: [
        ...liveState.workers,
        {
          parentSessionKey: 'claude:parent-2',
          parentAgent: 'claude',
          slotKey: 'tgt-codex-1',
          targetId: 'tgt-codex-1',
          targetAlias: 'Codex',
          workerSessionKey: 'codex:worker-2',
          workerAgent: 'codex',
          workerModel: 'gpt-5-codex',
          inheritedTier: 'ask',
          turns: 1,
          createdAt: 1_700_000_010_000,
          lastUsedAt: 1_700_000_070_000,
          status: 'idle',
        },
      ],
    };
    const resetRes = await agentDispatchStore.resetWorker({ workerSessionKey: 'vibe:worker-1' });
    expect(resetRes.removed).toBe(1);
    expect(agentDispatchStore.getSnapshot().state?.workers.map((w) => w.workerSessionKey)).toEqual(['codex:worker-2']);

    const resetPost = fetchMock.mock.calls.find(
      ([u, init]) => String(u).includes('/api/agent-dispatch/reset-worker') && init?.method === 'POST',
    );
    expect(resetPost?.[1]?.headers).toBeUndefined();
    expect(notifications.length).toBeGreaterThanOrEqual(3);

    unsubscribe();
  });

  it('rolls back optimistic toggleAgentEnabled state cleanly if POST fails', async () => {
    const baseState = makeSampleState();
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/agent-dispatch/state') && init?.method === 'GET') {
        return new Response(JSON.stringify(baseState), { status: 200 });
      }
      if (url.includes('/api/agent-dispatch/config') && init?.method === 'POST') {
        return new Response(JSON.stringify({ error: 'disk full' }), { status: 500 });
      }
      return new Response('not found', { status: 404 });
    });

    (globalThis as Record<string, unknown>).window = {
      jay: {
        getServerInfo: async () => ({ phase: 'ready', url: 'http://127.0.0.1:4899', token: 'tok-rollback' }),
      },
    };
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await agentDispatchStore.load(true);
    expect(agentDispatchStore.getSnapshot().state?.config.byAgent.claude?.enabled).toBe(false);

    const seenEnabled: boolean[] = [];
    const off = agentDispatchStore.subscribe(() => {
      seenEnabled.push(Boolean(agentDispatchStore.getSnapshot().state?.config.byAgent.claude?.enabled));
    });

    await expect(agentDispatchStore.toggleAgentEnabled('claude')).rejects.toThrow('disk full');
    // Optimistically flipped to true, then rolled back to false on failure
    expect(seenEnabled).toEqual([true, false]);
    expect(agentDispatchStore.getSnapshot().state?.config.byAgent.claude?.enabled).toBe(false);
    expect(agentDispatchStore.getSnapshot().error).toBe('disk full');
    off();
  });

  it('normalizes malformed payloads, silently ignores legacy timeoutSec, and computes accurate picker/stage summaries & target drafts', () => {
    expect(normalizePermissionTier('full-access')).toBe('full-access');
    expect(normalizePermissionTier('bogus', 'read-only')).toBe('read-only');

    const normCfg = normalizeCliDispatchConfig({
      enabled: true,
      reuseSession: false,
      timeoutSec: 300, // legacy field must be silently ignored
      customPrompt: `  ${'A'.repeat(2500)}  `,
      targets: [
        { id: 't1', alias: 'Fast', agent: 'vibe', model: 'deepseek-chat', effort: '', roleNote: 'code', enabled: true },
        { id: 't1', alias: 'Dup', agent: 'codex', enabled: true }, // duplicate id pruned
        { agent: '' }, // invalid agent pruned
      ],
    });
    expect(normCfg.targets).toHaveLength(1);
    expect(normCfg.targets[0].effort).toBeNull();
    expect(normCfg.triggerMode).toBe('active');
    expect(normCfg.customPrompt).toHaveLength(2000);
    expect('timeoutSec' in normCfg).toBe(false);
    expect(normalizeCustomPrompt('  hello  ')).toBe('hello');
    expect(normalizeCustomPrompt(null)).toBe('');

    const emptyNorm = normalizeDispatchState({});
    expect(emptyNorm).toEqual({
      ok: true,
      config: { version: 1, byAgent: {} },
      agents: [],
      uninstalledReferenced: [],
      workers: [],
      enabledCount: 0,
    });

    const normCat = normalizeDispatchCatalog({
      agent: 'vibe',
      models: [{ id: 'm1', label: 'Model 1' }, { id: 'm1', label: 'Dup' }],
      effortByModel: { m1: ['low', { id: 'high', label: 'High' }] },
    });
    expect(normCat.models).toHaveLength(1);
    expect(normCat.effortByModel.m1.map((e) => e.id)).toEqual(['low', 'high']);

    // Picker & stage summary logic
    const state = makeSampleState();
    const agSummary = getAgentDispatchSummary(state, 'antigravity');
    expect(agSummary.enabled).toBe(true);
    expect(agSummary.isActive).toBe(true);
    // Uninstalled 'grok' target is excluded from activeTargets
    expect(agSummary.activeTargets.map((t) => t.id)).toEqual(['tgt-vibe-1']);
    expect(formatDispatchTargetTag(agSummary.primaryTarget!, agSummary.agentLabels, '默认模型')).toBe(
      'Vibe 编码手 · deepseek-chat',
    );
    expect(formatToolbarShortAlias(agSummary.primaryTarget!, agSummary.agentLabels)).toBe('Vibe 编码手');
    expect(
      formatToolbarShortAlias({ ...agSummary.primaryTarget!, alias: '' }, agSummary.agentLabels),
    ).toBe('Mistral Vibe');

    const claudeSummary = getAgentDispatchSummary(state, 'claude');
    expect(claudeSummary.enabled).toBe(false);
    expect(claudeSummary.isActive).toBe(false);

    // Target creation prefers a different unused installed CLI and disambiguates duplicate aliases
    const installed: DispatchAgentOption[] = state.agents;
    const t1 = createNewDispatchTarget(installed, [], 'antigravity');
    expect(t1.agent).toBe('vibe');
    expect(t1.alias).toBe('Mistral Vibe');
    const t2 = createNewDispatchTarget(installed, [t1], 'antigravity');
    expect(t2.agent).toBe('claude');
    expect(t2.id).not.toBe(t1.id);

    // Explicitly check direct API helper exists
    expect(typeof agentDispatchApi.getWorkers).toBe('function');
  });
});

describe('v1.2.5 Agent Dispatch UI component & CSS structure', () => {
  it('implements active-dispatch stage with custom prompt & BrandIcon, Composer toolbar toggle, non-colliding relay icon, and theme-native CSS', () => {
    const stageSrc = fs.readFileSync(path.join(root, 'src', 'extras', 'AgentDispatchStage.tsx'), 'utf8');
    expect(stageSrc).toContain('data-kitsune-dispatch-stage');
    expect(stageSrc).toContain('mx-lent-head drag-region');
    expect(stageSrc).toContain('no-drag');
    expect(stageSrc).toContain('__kitsuneDispatchFocus');
    expect(stageSrc).toContain('kitsune:dispatch-open');
    expect(stageSrc).toContain('BrandIcon?: NativeBrandIconComponent');
    expect(stageSrc).toContain('<BrandIcon brand={agent.id} size={18} />');
    expect(stageSrc).toContain('<BrandIcon brand={selectedAgent.id} size={22} />');
    expect(stageSrc).toContain('<BrandIcon brand={target.agent} size={15} />');
    expect(stageSrc).toContain('<BrandIcon brand={worker.workerAgent} size={14} />');
    // Streamlined stage copy & controls (callout grid, timeout row, and redundant subtitles removed)
    expect(stageSrc).toContain('启用协同调度');
    expect(stageSrc).toContain('data-dispatch-brain-tier={selectedAgent.currentPermissionTier}');
    expect(stageSrc).toContain('自定义派遣提示词（可选）');
    expect(stageSrc).toContain('恢复默认');
    expect(stageSrc).toContain('data-dispatch-custom-prompt');
    expect(stageSrc).toContain('MAX_DISPATCH_CUSTOM_PROMPT_CHARS');
    expect(stageSrc).toContain('rows={2}');
    expect(stageSrc).toContain('同会话复用执行器');
    expect(stageSrc).toContain('同一对话内复用执行器上下文与缓存');
    expect(stageSrc).toContain('添加执行器');
    expect(stageSrc).toContain('查看子会话');
    expect(stageSrc).toContain('重置上下文');
    expect(stageSrc).toContain('暂无复用中的执行器会话');
    expect(stageSrc).not.toContain('ad-info-grid');
    expect(stageSrc).not.toContain('单次委派等待超时');
    expect(stageSrc).not.toContain('ad-seg-btn');
    expect(stageSrc).not.toContain('ad-head-sub');
    expect(stageSrc).not.toContain('ad-brain-sub');
    expect(stageSrc).not.toContain('ShieldIcon');
    expect(stageSrc).not.toContain('SparkIcon');
    expect(stageSrc).not.toContain('DISPATCH_TIMEOUT_PRESETS');
    expect(stageSrc).not.toContain('timeoutSec');
    expect(stageSrc).not.toContain('绝不擅自触发');
    expect(stageSrc).not.toContain('启用按需协同调度');

    const pickerSrc = fs.readFileSync(path.join(root, 'src', 'extras', 'AgentDispatchPicker.tsx'), 'utf8');
    // Non-colliding Lucide bidirectional relay icon (Item #3)
    expect(pickerSrc).toContain('d="m16 3 4 4-4 4"');
    expect(pickerSrc).toContain('d="M4 17h13a4 4 0 0 0 4-4v-1"');
    expect(pickerSrc).not.toContain('cx="12" cy="5"');
    // Picker badge kept; cramped picker bar replaced by Composer toolbar segmented control (Item #4)
    expect(pickerSrc).toContain('data-kitsune-dispatch-badge');
    expect(pickerSrc).toContain('if (!summary.isActive || !summary.primaryTarget) return null;');
    expect(pickerSrc).toContain('AgentDispatchToolbarControl');
    expect(pickerSrc).toContain('data-kitsune-dispatch-toolbar');
    expect(pickerSrc).toContain('data-kitsune-dispatch-toggle');
    expect(pickerSrc).toContain('data-kitsune-dispatch-config');
    expect(pickerSrc).toContain('toggleAgentEnabled(agentId)');
    expect(pickerSrc).toContain('配置协同调度');
    expect(pickerSrc).not.toContain('data-kitsune-dispatch-bar');

    const indexSrc = fs.readFileSync(path.join(root, 'src', 'extras', 'index.tsx'), 'utf8');
    expect(indexSrc).toContain('export function AgentDispatchStage');
    expect(indexSrc).toContain('export function AgentDispatchPickerBadge');
    expect(indexSrc).toContain('export function AgentDispatchToolbarControl');
    expect(indexSrc).not.toContain('AgentDispatchPickerBar');

    const cssSrc = fs.readFileSync(path.join(root, 'src', 'extras', 'extras.css'), 'utf8');
    expect(cssSrc).toContain(':where(.ad-stage, .ad-tb-pill, .ad-picker-badge)');
    expect(cssSrc).toContain('.ad-shell');
    expect(cssSrc).toContain('.ad-brand-box');
    expect(cssSrc).toContain('.ad-textarea');
    expect(cssSrc).toContain('min-height: 54px;');
    expect(cssSrc).toContain('.ad-picker-badge');
    expect(cssSrc).toContain('.ad-tb-pill');
    expect(cssSrc).toContain('.ad-tb-cfg');
    expect(cssSrc).not.toContain('.ad-picker-bar');
    expect(cssSrc).not.toContain('.ad-info-grid');
    expect(cssSrc).not.toContain('.ad-seg');
    expect(cssSrc).not.toContain('.ad-head-sub');
    expect(cssSrc).not.toContain('.ad-brain-sub');
    // Fork-style sidebar session tree CSS
    expect(cssSrc).toContain('.kx-tree-kids');
    expect(cssSrc).toContain('.kx-tree-kid');
    expect(cssSrc).toContain('.kx-sub-brand');
    expect(cssSrc).toContain('.kx-sub-dot');
    expect(cssSrc).toContain('.kx-tree-toggle');
    expect(cssSrc).toContain('.kx-tree-pill');
    expect(cssSrc).toContain('var(--th-sidebar');
    expect(cssSrc).toContain('var(--mx-panel');
    expect(cssSrc).toContain('var(--surface-2)');
    expect(cssSrc).toContain('var(--th-badge-ok-bg');
    expect(cssSrc).toContain('var(--th-badge-warn-bg');
    expect(cssSrc).toContain('var(--th-badge-info-bg');
  });
});

describe('v1.2.5 sandboxed patch-ui.mjs integration (rail tab, stage mount, picker mounts & idempotency)', () => {
  it('patches all 4 renderer bundles + CSS cleanly, validates syntax, syncs manifests, and is 100% idempotent', () => {
    if (!fs.existsSync(liveRendererDir)) return;

    const sandboxVendor = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-v125-dispatch-ui-'));
    const sandboxRenderer = path.join(sandboxVendor, 'renderer');
    const sandboxAssets = path.join(sandboxRenderer, 'assets');

    try {
      copyFileIfExists(path.join(liveVendorDir, 'manifest.json'), path.join(sandboxVendor, 'manifest.json'));
      copyFileIfExists(path.join(liveRendererDir, 'integrity.json'), path.join(sandboxRenderer, 'integrity.json'));

      const filesToCopy = [
        'assets/react-vendor-NrB_b0s1.js',
        'assets/triage-pending-lCQ0IVcJ.js',
        'assets/desktop-app-CxaLn7oG.js',
        'assets/reading-zoom-qwdZ1T5c.js',
        'assets/i18n-ja-D3POLEzl.js',
        'assets/index-BcOibvcg.js',
        'assets/triage-live-board-DcMj1ZyG.js',
        'assets/back-link-CjrrYOzb.js',
        'assets/settings-modal-CejBoFnQ.js',
        'assets/locked-section-Dwrh7pYh.js',
        'assets/index-Y0VoBNNF.css',
        'assets/worklog-ui.js',
      ];
      for (const rel of filesToCopy) {
        copyFileIfExists(path.join(liveRendererDir, rel), path.join(sandboxRenderer, rel));
      }

      const runPatch = (args: string[] = []) =>
        spawnSync(process.execPath, [path.join(root, 'scripts', 'patch-ui.mjs'), ...args], {
          cwd: root,
          env: { ...process.env, KITSUNE_VENDOR_DIR: sandboxVendor },
          encoding: 'utf8',
        });

      const pass1 = runPatch();
      expect(pass1.status, pass1.stderr || pass1.stdout).toBe(0);

      // 1) kitsune-extras-ui.js exports + React 19 deduplication
      const extrasUiSrc = fs.readFileSync(path.join(sandboxAssets, 'kitsune-extras-ui.js'), 'utf8');
      expect(extrasUiSrc).toMatch(/import\{[^}]+\}from"\.\/react-vendor-NrB_b0s1\.js"/);
      const exportMatch = extrasUiSrc.match(/export\{([^}]+)\}/);
      expect(exportMatch).not.toBeNull();
      const exportedNames = new Set(
        (exportMatch?.[1] ?? '')
          .split(',')
          .map((part) => {
            const pieces = part.trim().split(/\s+as\s+/);
            return (pieces[1] ?? pieces[0]).trim();
          })
          .filter(Boolean),
      );
      expect(exportedNames.has('AgentDispatchStage')).toBe(true);
      expect(exportedNames.has('AgentDispatchPickerBadge')).toBe(true);
      expect(exportedNames.has('AgentDispatchToolbarControl')).toBe(true);
      expect(exportedNames.has('AgentDispatchPickerBar')).toBe(false);

      // 2) reading-zoom-qwdZ1T5c.js: 6th rail tab `dispatch` with non-colliding relay icon v3, portable.v4 bump, fold middle sidebar
      const rzSrc = fs.readFileSync(path.join(sandboxAssets, 'reading-zoom-qwdZ1T5c.js'), 'utf8');
      expect(rzSrc).toContain('B1=["tasks","items","docs","workspaces","extensions","dispatch"]');
      expect(rzSrc).toContain('AT=["items","docs","workspaces","extensions","dispatch"]');
      expect(rzSrc).toContain('tu="jay.messenger.rail.portable.v4",vg="jay.messenger.railPins.portable.v4"');
      expect(rzSrc).not.toContain('jay.messenger.rail.portable.v3');
      expect(rzSrc).toContain('/*kitsune-dispatch-rail-icon-v3*/');
      expect(rzSrc).toContain('d:"m16 3 4 4-4 4"');
      expect(rzSrc).not.toContain('/*kitsune-dispatch-rail-icon-v2*/');
      expect(rzSrc).toContain(
        '...p.extensions?[{id:"extensions",label:n("m.tab.extensions"),icon:t.jsx(FS,{size:20})}]:[],{id:"dispatch",label:n("m.tab.dispatch"),icon:t.jsx(kitsuneDispatchRailIcon,{size:20})}]',
      );
      expect(rzSrc).toContain('"m.tab.dispatch":"协同调度"');
      expect(rzSrc).toContain('"m.tab.dispatch":"Agent Dispatch"');
      expect(rzSrc).toContain('apps:"m.tab.apps",dispatch:"m.tab.dispatch"');
      expect(rzSrc).toContain('b=(r==="extensions"||r==="apps"||r==="dispatch")&&!c||BA(g,y,w)');
      expect(rzSrc).toContain('r!=="extensions"&&r!=="apps"&&r!=="dispatch"');

      // 3) i18n-ja-D3POLEzl.js: ja label
      const jaSrc = fs.readFileSync(path.join(sandboxAssets, 'i18n-ja-D3POLEzl.js'), 'utf8');
      expect(jaSrc).toContain('"m.tab.dispatch":"エージェント連携"');

      // 4) desktop-app-CxaLn7oG.js: dispatch.open command + AgentDispatchStage mount (BrandIcon:Yn) + rP relay icon + IP/QR
      const daSrc = fs.readFileSync(path.join(sandboxAssets, 'desktop-app-CxaLn7oG.js'), 'utf8');
      expect(daSrc).toContain('/*kitsune-dispatch-stage-v2*/');
      expect(daSrc).not.toContain('/*kitsune-dispatch-stage-v1*/');
      expect(daSrc).toContain('import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchStage}))');
      expect(daSrc).toContain('BrandIcon:Yn,onOpenSettings:o,onOpenSession:r');
      expect(daSrc).toContain('extensions:t.jsx(pA,{size:12}),dispatch:t.jsxs("svg",{width:12,height:12,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:2,strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":!0,children:[t.jsx("path",{d:"m16 3 4 4-4 4"})');
      expect(daSrc).toContain('Fe("dispatch.open",');
      expect(daSrc).toContain('window.__kitsuneDispatchFocus');
      expect(daSrc).toContain('kitsune:dispatch-open');
      expect(daSrc).toContain(':f==="dispatch"?t.jsx(kitsuneDispatchStage,{}):');
      expect(daSrc).toContain('workspaces:null,network:null,extensions:null,dispatch:null};');
      expect(daSrc).toContain('e.tab==="dispatch"?n("m.tab.dispatch"):');

      // 5) back-link-CjrrYOzb.js: left badge kept, cramped PickerBar stripped from Dde & Ide, ToolbarControl mounted after Une, HUD v6 + liveTaskId
      const blSrc = fs.readFileSync(path.join(sandboxAssets, 'back-link-CjrrYOzb.js'), 'utf8');
      expect(blSrc).toContain('/*kitsune-ui-v6*/');
      expect(blSrc).not.toContain('/*kitsune-ui-v5*/');
      expect(blSrc).toContain('turns:_kt,liveStartedAt:_kl,liveHasOutput:_ko,liveTaskId:_ki');
      expect(blSrc).toContain('/*kitsune-dispatch-picker-v2*/');
      expect(blSrc).not.toContain('/*kitsune-dispatch-picker-v1*/');
      expect(blSrc).toContain('import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchPickerBadge}))');
      expect(blSrc).toContain('import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchToolbarControl}))');
      expect(blSrc).not.toContain('kitsuneDispatchBarLazy');
      expect(blSrc).not.toContain('AgentDispatchPickerBar');
      expect(blSrc).toContain(
        'className:"ml-auto flex shrink-0 items-center gap-1",children:[t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsuneDispatchBadgeLazy,{agentId:$.id,selected:$.id===a,locale:oe.getState().locale})})',
      );
      expect(blSrc).toContain(
        't.jsx(Une,{current:g,options:v,onSelect:k,label:n("hub.selectEffort"),t:n,speed:Ji}),p&&t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsuneDispatchToolbarLazy,{agentId:p,locale:li,BrandIcon:qt,onOpenDispatch:()=>{St("dispatch.open",p)}})}),/*kitsune-dispatch-toolbar-v1*/',
      );
      // 5b) Fork-style sidebar session tree patches in back-link-CjrrYOzb.js
      expect(blSrc).toContain('/*kitsune-tree-wp-v1*/');
      expect(blSrc).toContain('kitsuneTreeAutoOpen');
      expect(blSrc).toContain('/*kitsune-tree-sje-v1*/');
      expect(blSrc).toContain('className:"kx-tree-kids"');
      expect(blSrc).toContain('className:M("relative kx-tree-kid",s)');
      expect(blSrc).toContain('"data-last":p?"":void 0');
      expect(blSrc).toContain('/*kitsune-tree-title-v1*/');
      expect(blSrc).toContain('_isSub=!!(e.spawned||e.spawnedFrom)');
      expect(blSrc).toContain('.replace(/^⚡\\s*/,"")');
      expect(blSrc).toContain('/*kitsune-tree-eco-v1*/');
      expect(blSrc).toContain('_eco=wo(ce=>ce.sleeping.has(e.sessionKey)),se=!_isSub&&_eco');
      expect(blSrc).toContain('/*kitsune-tree-toggle-v1*/');
      expect(blSrc).toContain('className:"kx-tree-toggle pointer-events-auto');
      expect(blSrc).toContain('/*kitsune-tree-brand-v1*/');
      expect(blSrc).toContain('className:"kx-sub-brand"');
      expect(blSrc).toContain('t.jsx(qt,{brand:e.agent,size:13');
      expect(blSrc).toContain('className:M("kx-sub-dot",vh[X])');
      expect(blSrc).toContain('/*kitsune-tree-pill-v1*/');
      expect(blSrc).toContain('className:M("kx-tree-pill",');
      expect(blSrc).toContain('t.jsx(J7,{size:10');
      expect(blSrc).toContain('kx-tree-pill-chev');

      // 6) index-Y0VoBNNF.css: streamlined ad-* + fork-tree kx-tree-* styles spliced inside extras block
      const cssSrc = fs.readFileSync(path.join(sandboxAssets, 'index-Y0VoBNNF.css'), 'utf8');
      const extStart = cssSrc.indexOf('/*kitsune-extras-css-start*/');
      const extEnd = cssSrc.indexOf('/*kitsune-extras-css-end*/');
      expect(extEnd).toBeGreaterThan(extStart);
      const extBlock = cssSrc.slice(extStart, extEnd);
      expect(extBlock).toContain('.ad-stage');
      expect(extBlock).toContain('.ad-picker-badge');
      expect(extBlock).toContain('.ad-tb-pill');
      expect(extBlock).toContain('.ad-textarea');
      expect(extBlock).toContain('.kx-tree-kids');
      expect(extBlock).toContain('.kx-tree-kid');
      expect(extBlock).toContain('.kx-sub-brand');
      expect(extBlock).toContain('.kx-sub-dot');
      expect(extBlock).toContain('.kx-tree-toggle');
      expect(extBlock).toContain('.kx-tree-pill');
      expect(extBlock).not.toContain('.ad-picker-bar');
      expect(extBlock).not.toContain('.ad-info-grid');
      expect(extBlock).not.toContain('.ad-seg-btn');

      // 7) Syntax check every modified bundle with esbuild
      expect(() => transformSync(extrasUiSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(rzSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(jaSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(daSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(blSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(cssSrc, { loader: 'css' })).not.toThrow();

      // 8) Integrity & manifest hashes synced
      const integrity = JSON.parse(fs.readFileSync(path.join(sandboxRenderer, 'integrity.json'), 'utf8')) as {
        files: Record<string, { size: number; sha256: string }>;
      };
      for (const rel of [
        'assets/kitsune-extras-ui.js',
        'assets/reading-zoom-qwdZ1T5c.js',
        'assets/i18n-ja-D3POLEzl.js',
        'assets/desktop-app-CxaLn7oG.js',
        'assets/back-link-CjrrYOzb.js',
        'assets/index-Y0VoBNNF.css',
      ]) {
        const meta = integrity.files[rel];
        expect(meta, `missing integrity entry: ${rel}`).toBeDefined();
        const full = path.join(sandboxRenderer, rel);
        expect(meta.size).toBe(fs.statSync(full).size);
        expect(meta.sha256).toBe(sha256File(full));
      }

      // 9) Pass 2 idempotency check
      const pass2 = runPatch();
      expect(pass2.status, pass2.stderr || pass2.stdout).toBe(0);
      expect(pass2.stdout).toContain('filesChanged=0, applied=0');
    } finally {
      fs.rmSync(sandboxVendor, { recursive: true, force: true });
    }
  });
});
