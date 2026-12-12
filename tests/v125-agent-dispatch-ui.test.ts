import { transformSync } from 'esbuild';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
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
  normalizeDispatchDiff,
  normalizeDispatchProgress,
  normalizeDispatchState,
  normalizeMissionBoard,
  normalizePermissionTier,
  resolveTargetEfforts,
} from '../src/extras/agentDispatchStore';
import { formatToolbarShortAlias, formatToolbarTargetLabel } from '../src/extras/AgentDispatchPicker';
import {
  formatDockSummary,
  formatShortToolName,
  getMissionChecklistProgress,
  getMissionRound,
  LIVE_COPY,
  resolveMissionTaskWorker,
  summarizeTaskTitle,
} from '../src/extras/AgentDispatchLiveBanner';
import { applyRoleTemplatePreset } from '../src/extras/AgentDispatchStage';
import {
  AgentDispatchResultCard,
  formatBatchHeaderSummary,
  parseDispatchCheckMessage,
  parseDispatchResultMessage,
  unescapeXmlAttr,
} from '../src/extras/AgentDispatchResultCard';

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
    expect(
      formatDispatchTargetTag(
        { ...agSummary.primaryTarget!, model: 'profile:share:vibe-acct1:deepseek-v4-1-flash-1017' },
        agSummary.agentLabels,
        '默认模型',
      ),
    ).toBe('Vibe 编码手 · deepseek-v4-1-flash-1017');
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

describe('v1.2.5 parseDispatchResultMessage parser (single, Wait-All batch, XML unescape & prose safety)', () => {
  it('parses single <dispatch-result> block with Changed files (incl. binary), Usage, XML-unescaped attrs, and Markdown reply', () => {
    const raw = [
      '<dispatch-result target="Codex &amp; &quot;QA&quot; &lt;1&gt; &apos;v2&apos;" agent="codex" model="profile:share:vibe-mxc:deepseek-v4-1-flash-1017" workerSessionKey="codex:wk-101" status="completed" reused="true" turns="3" durationMs="70000">',
      'Changed files: src/app.ts (+42/-7), assets/logo.png (+0/-0, binary), docs/README.md',
      'Usage: in=12400 out=980 cached=8200 total=13380',
      '## Summary',
      '- Updated **header** layout cleanly.',
      '</dispatch-result>',
    ].join('\n');

    const parsed = parseDispatchResultMessage(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.pending).toBeNull();
    expect(parsed!.items).toHaveLength(1);

    const item = parsed!.items[0];
    expect(item.target).toBe('Codex & "QA" <1> \'v2\'');
    expect(item.agent).toBe('codex');
    expect(item.model).toBe('profile:share:vibe-mxc:deepseek-v4-1-flash-1017');
    expect(item.workerSessionKey).toBe('codex:wk-101');
    expect(item.status).toBe('completed');
    expect(item.reused).toBe(true);
    expect(item.turns).toBe(3);
    expect(item.durationMs).toBe(70000);
    expect(item.error).toBeNull();
    expect(item.changedFiles).toEqual([
      { path: 'src/app.ts', added: 42, removed: 7 },
      { path: 'assets/logo.png', added: 0, removed: 0, binary: true },
      { path: 'docs/README.md' },
    ]);
    expect(item.usage).toEqual({
      raw: 'in=12400 out=980 cached=8200 total=13380',
      inputTokens: 12400,
      outputTokens: 980,
      cachedInputTokens: 8200,
      totalTokens: 13380,
    });
    expect(item.reply).toBe('## Summary\n- Updated **header** layout cleanly.');

    // Single-pass XML unescape must never double-unescape `&amp;lt;`
    expect(unescapeXmlAttr('&amp;lt;&quot;&apos;&gt;')).toBe('&lt;"\'>');
  });

  it('parses Wait-All multi-worker batches + optional <dispatch-pending> trailer and error items', () => {
    const raw = [
      '<dispatch-result target="Vibe UI" agent="vibe" model="devstral-2" workerSessionKey="vibe:w1" status="completed" reused="false" turns="1" durationMs="14200">',
      'Changed files: src/styles.css (+18/-4)',
      'Styled the hero section.',
      '</dispatch-result>',
      '',
      '<dispatch-result target="Claude Tests" agent="claude" workerSessionKey="claude:w2" status="error" reused="true" turns="2" durationMs="8500">',
      'Error: Process exited with code 1',
      'Failing test details here.',
      '</dispatch-result>',
      '',
      '<dispatch-pending running="1">1 other worker(s) still running; Kitsune will wake you when they finish.</dispatch-pending>',
    ].join('\n');

    const parsed = parseDispatchResultMessage(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.items).toHaveLength(2);
    expect(parsed!.items[0]).toMatchObject({
      target: 'Vibe UI',
      agent: 'vibe',
      status: 'completed',
      reused: false,
      turns: 1,
      durationMs: 14200,
      reply: 'Styled the hero section.',
    });
    expect(parsed!.items[1]).toMatchObject({
      target: 'Claude Tests',
      agent: 'claude',
      status: 'error',
      reused: true,
      turns: 2,
      error: 'Process exited with code 1',
      reply: 'Failing test details here.',
    });
    expect(parsed!.pending).toEqual({
      running: 1,
      message: '1 other worker(s) still running; Kitsune will wake you when they finish.',
    });
  });

  it('never truncates when a worker quotes </dispatch-result> inline, standalone in prose, or inside fenced code blocks', () => {
    const raw = [
      '<dispatch-result target="Codex" agent="codex" workerSessionKey="codex:quote-1" status="completed" reused="false" turns="1" durationMs="5000">',
      'Inline mention of </dispatch-result> should stay intact.',
      '',
      'Standalone line in prose:',
      '</dispatch-result>',
      'More prose after the quoted closing tag.',
      '',
      '```xml',
      '<dispatch-result target="Example" agent="vibe">',
      'sample',
      '</dispatch-result>',
      '',
      '<dispatch-result target="Example2" agent="codex">',
      'sample 2',
      '</dispatch-result>',
      '```',
      '',
      'Final verification complete.',
      '</dispatch-result>',
    ].join('\n');

    const parsed = parseDispatchResultMessage(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.items).toHaveLength(1);
    expect(parsed!.items[0].reply).toContain('Inline mention of </dispatch-result> should stay intact.');
    expect(parsed!.items[0].reply).toContain('More prose after the quoted closing tag.');
    expect(parsed!.items[0].reply).toContain('<dispatch-result target="Example2" agent="codex">');
    expect(parsed!.items[0].reply).toContain('Final verification complete.');

    // Completed worker whose reply starts with "Error: " should keep it in reply, not misclassify as failure
    const completedWithErrorLine = [
      '<dispatch-result target="Codex" agent="codex" workerSessionKey="codex:ok-1" status="completed" reused="false" turns="1" durationMs="1200">',
      'Error: handled cleanly by retry logic',
      '</dispatch-result>',
    ].join('\n');
    const parsedOk = parseDispatchResultMessage(completedWithErrorLine);
    expect(parsedOk?.items[0].status).toBe('completed');
    expect(parsedOk?.items[0].error).toBeNull();
    expect(parsedOk?.items[0].reply).toBe('Error: handled cleanly by retry logic');

    // Unclosed fenced code block before true closing tag at EOF still parses safely
    const unclosedFence = [
      '<dispatch-result target="Codex" agent="codex" workerSessionKey="codex:fence-1" status="completed" reused="false" turns="1" durationMs="1000">',
      '```ts',
      'const x = 1;',
      '</dispatch-result>',
    ].join('\n');
    const parsedFence = parseDispatchResultMessage(unclosedFence);
    expect(parsedFence?.items).toHaveLength(1);
    expect(parsedFence?.items[0].reply).toBe('```ts\nconst x = 1;');
  });

  it('returns null for malformed, truncated, or mixed prose messages so UI safely falls back to native lxe', () => {
    expect(parseDispatchResultMessage('')).toBeNull();
    expect(parseDispatchResultMessage('Why did <dispatch-result> render raw XML?')).toBeNull();
    expect(
      parseDispatchResultMessage(
        '<dispatch-result target="Codex" agent="codex" workerSessionKey="codex:1" status="completed">\nTruncated output without closing tag',
      ),
    ).toBeNull();
    expect(
      parseDispatchResultMessage(
        '<dispatch-result target="Codex" agent="codex" workerSessionKey="codex:1" status="completed">\nOK\n</dispatch-result>\nUnexpected trailing user text',
      ),
    ).toBeNull();
    expect(parseDispatchResultMessage('<dispatch-result>\nNo attrs\n</dispatch-result>')).toBeNull();
    expect(
      parseDispatchResultMessage('<dispatch-result target="unclosed>\nBad attr\n</dispatch-result>'),
    ).toBeNull();
  });

  it('renders single-worker card, Wait-All multi-worker batch card (zh/en/ja), and malformed fallback cleanly via React SSR', () => {
    const MockBrand = ({ brand, size }: { brand: string; size?: number }) =>
      React.createElement('span', { 'data-mock-brand': brand, 'data-size': size });

    const singleXml = [
      '<dispatch-result target="Codex" agent="codex" model="profile:share:vibe-acct:deepseek-v4-1-flash-1017" workerSessionKey="codex:wk-9" status="completed" reused="true" turns="3" durationMs="70000">',
      'Changed files: src/app.ts (+42/-7), src/icon.png (+0/-0, binary)',
      'Usage: in=4000 out=600 cached=2500',
      '## Done',
      'Implemented the Solaris card layout cleanly.',
      '</dispatch-result>',
    ].join('\n');

    const singleHtml = renderToStaticMarkup(
      React.createElement(AgentDispatchResultCard, {
        text: singleXml,
        locale: 'zh-CN',
        BrandIcon: MockBrand,
        liveTitles: new Map([['codex:wk-9', 'Solaris 展示页样式']]),
        onOpenSession: () => {},
        fallback: React.createElement('div', { 'data-fallback-bubble': '' }, 'fallback'),
      }),
    );

    expect(singleHtml).toContain('data-dispatch-result-card=""');
    expect(singleHtml).toContain('data-dispatch-result-count="1"');
    expect(singleHtml).toContain('data-mock-brand="codex"');
    expect(singleHtml).toContain('Solaris 展示页样式');
    expect(singleHtml).toContain('Codex');
    expect(singleHtml).toContain('完成');
    expect(singleHtml).toContain('deepseek-v4-1-flash-1017');
    expect(singleHtml).not.toContain('profile:share:');
    expect(singleHtml).toContain('第 3 轮');
    expect(singleHtml).toContain('+42');
    expect(singleHtml).toContain('-7');
    expect(singleHtml).toContain('2 文件');
    expect(singleHtml).toContain('1m10s');
    expect(singleHtml).toContain('查看子会话');
    expect(singleHtml).toContain('data-dispatch-open-session="codex:wk-9"');
    expect(singleHtml).toContain('Done');
    expect(singleHtml).not.toContain('data-fallback-bubble');

    const batchXml = [
      '<dispatch-result target="Vibe UI" agent="vibe" workerSessionKey="vibe:w1" status="completed" reused="false" turns="1" durationMs="12000">',
      'Changed files: src/a.css (+10/-2)',
      'UI done.',
      '</dispatch-result>',
      '',
      '<dispatch-result target="Claude QA" agent="claude" workerSessionKey="claude:w2" status="error" reused="true" turns="2" durationMs="5000">',
      'Error: Test failed',
      '</dispatch-result>',
      '',
      '<dispatch-pending running="1">1 other worker(s) still running</dispatch-pending>',
    ].join('\n');

    const batchEnHtml = renderToStaticMarkup(
      React.createElement(AgentDispatchResultCard, {
        text: batchXml,
        locale: 'en',
        BrandIcon: MockBrand,
        onOpenSession: () => {},
      }),
    );
    expect(batchEnHtml).toContain('data-dispatch-result-count="2"');
    expect(batchEnHtml).toContain('Dispatch Summary · 1 done · 1 failed · 1 running');
    expect(batchEnHtml).toContain('Done');
    expect(batchEnHtml).toContain('Failed');
    expect(batchEnHtml).toContain('Turn 2');
    expect(batchEnHtml).toContain('View Sub-session');
    expect(batchEnHtml).toContain('data-dispatch-pending="1"');

    const batchJaHtml = renderToStaticMarkup(
      React.createElement(AgentDispatchResultCard, {
        text: batchXml,
        locale: 'ja',
      }),
    );
    expect(batchJaHtml).toContain('連携実行結果 · 1 完了 · 1 失敗 · 1 実行中');
    expect(batchJaHtml).toContain('失敗');

    const fallbackHtml = renderToStaticMarkup(
      React.createElement(AgentDispatchResultCard, {
        text: 'User question mentioning <dispatch-result> inline',
        locale: 'zh-CN',
        fallback: React.createElement('div', { 'data-fallback-bubble': 'native' }, 'native bubble'),
      }),
    );
    expect(fallbackHtml).toContain('data-fallback-bubble="native"');
    expect(fallbackHtml).not.toContain('data-dispatch-result-card');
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
    expect(stageSrc).toContain('formatDispatchModelLabel');
    expect(stageSrc).toContain("n > 1 ? `已复用 ${n} 轮` : '1 轮'");
    expect(stageSrc).toContain("n > 1 ? `Reused ${n} turns` : '1 turn'");
    expect(stageSrc).toContain('pendingPayloadRef.current');
    expect(stageSrc).toContain('void agentDispatchStore.saveAgentConfig(pending.agentId, pending.config).catch(() => {})');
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

    const resultCardSrc = fs.readFileSync(
      path.join(root, 'src', 'extras', 'AgentDispatchResultCard.tsx'),
      'utf8',
    );
    expect(resultCardSrc).toContain('export function parseDispatchResultMessage');
    expect(resultCardSrc).toContain('export function AgentDispatchResultCard');
    expect(resultCardSrc).toContain('formatDispatchModelLabel');
    expect(resultCardSrc).toContain('data-dispatch-result-card');
    expect(resultCardSrc).toContain('data-dispatch-open-session');
    expect(resultCardSrc).toContain('查看子会话');
    expect(resultCardSrc).toContain('协同执行完成');
    expect(resultCardSrc).toContain('Dispatch Complete');
    expect(resultCardSrc).toContain('連携実行完了');

    const indexSrc = fs.readFileSync(path.join(root, 'src', 'extras', 'index.tsx'), 'utf8');
    expect(indexSrc).toContain('export function AgentDispatchStage');
    expect(indexSrc).toContain('export function AgentDispatchPickerBadge');
    expect(indexSrc).toContain('export function AgentDispatchToolbarControl');
    expect(indexSrc).toContain('export function AgentDispatchResultCard');
    expect(indexSrc).toContain('<ExtrasErrorBoundary silent fallback={props.fallback}>');
    expect(indexSrc).not.toContain('AgentDispatchPickerBar');

    const cssSrc = fs.readFileSync(path.join(root, 'src', 'extras', 'extras.css'), 'utf8').replace(/\r\n/g, '\n');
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
    // Native left-aligned collapsible <dispatch-result> card CSS
    expect(cssSrc).toContain('.ad-rc-card');
    expect(cssSrc).toContain('max-width: 720px;');
    expect(cssSrc).toContain('align-self: flex-start;');
    expect(cssSrc).toContain('.ad-rc-batch-hd');
    expect(cssSrc).toContain('.ad-rc-open-btn');
    expect(cssSrc).toContain('.ad-rc-pending');
    expect(cssSrc).toContain('display: inline-block;\n  vertical-align: middle;\n  box-sizing: border-box;');
    expect(cssSrc).toContain('max-width: min(170px, 100%);');
    expect(cssSrc).toContain('flex-wrap: wrap;\n  row-gap: 6px;');
    expect(cssSrc).toContain('flex-shrink: 0;\n  margin-left: auto;');
    expect(cssSrc).toContain('.kx-sub-turns');
  });

  it('protects ALL overlays/drawers/portals from Windows titleBarOverlay overlap across all 4 CSS targets', () => {
    const worklogCss = fs.readFileSync(path.join(root, 'src', 'worklog', 'worklog.css'), 'utf8');
    expect(worklogCss).toContain('padding: max(20px, calc(env(titlebar-area-height, 0px) + 12px)) 20px 20px;');
    expect(worklogCss).toContain('padding: calc(env(titlebar-area-height, 0px) + 10px) 10px 10px;');
    expect(worklogCss).toContain('calc(100vh - env(titlebar-area-height, 0px) - 32px)');
    expect(worklogCss).toContain('height: calc(100vh - env(titlebar-area-height, 0px) - 20px);');

    const extrasCss = fs.readFileSync(path.join(root, 'src', 'extras', 'extras.css'), 'utf8');
    expect(extrasCss).toContain('padding: max(20px, calc(env(titlebar-area-height, 0px) + 12px)) 20px 20px;');
    expect(extrasCss).toContain('max-height: min(86vh, 760px, calc(100vh - env(titlebar-area-height, 0px) - 32px));');

    const rebuiltCss = fs.readFileSync(path.join(root, 'src', 'styles.css'), 'utf8');
    expect(rebuiltCss).toContain('padding: max(28px, calc(env(titlebar-area-height, 0px) + 12px)) 28px 28px;');
    expect(rebuiltCss).toContain('max-height: min(82vh, calc(100vh - env(titlebar-area-height, 0px) - 40px));');

    const patchUiSrc = fs.readFileSync(path.join(root, 'scripts', 'patch-ui.mjs'), 'utf8');
    expect(patchUiSrc).toContain(':root{--kitsune-titlebar-h:env(titlebar-area-height,0px)}');
    expect(patchUiSrc).toContain('html[data-os="win"] body>:is([data-modal-viewport],[data-spaces-dialog],[data-table-viewer="desk"],[data-visual-viewer],[data-chat-dl-viewer],.fixed.inset-0:has(>[role="dialog"]),.fixed.inset-0:has(>[role="alertdialog"]))');
    expect(patchUiSrc).toContain('padding-top:max(16px,calc(var(--kitsune-titlebar-h) + 10px))!important');
    expect(patchUiSrc).toContain('max-height:calc(100vh - var(--kitsune-titlebar-h) - 26px)!important');
    expect(patchUiSrc).toContain('html[data-os="win"] body>:is([data-vault-panel],[data-card-compare]){padding-top:var(--kitsune-titlebar-h)!important}');

    // HTML file preview IPC stub returns structured error object (never null)
    const ipcSrc = fs.readFileSync(path.join(root, 'electron', 'ipc.ts'), 'utf8');
    expect(ipcSrc).toContain("'jay:browser:grant-file': { error: 'unsupported' },");
    expect(ipcSrc).not.toContain("'jay:browser:grant-file': null,");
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
        'assets/browser-shell-ySQ-EQV8.js',
        'assets/media-stream-jQAMA3zy.js',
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
      expect(exportedNames.has('AgentDispatchResultCard')).toBe(true);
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

      // 4) desktop-app-CxaLn7oG.js: dispatch.open + dispatch.openSession commands + AgentDispatchStage mount (BrandIcon:Yn)
      const daSrc = fs.readFileSync(path.join(sandboxAssets, 'desktop-app-CxaLn7oG.js'), 'utf8');
      expect(daSrc).toContain('/*kitsune-dispatch-stage-v3*/');
      expect(daSrc).not.toContain('/*kitsune-dispatch-stage-v1*/');
      expect(daSrc).toContain('Fe("dispatch.openSession",');
      expect(daSrc).toContain('import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchStage}))');
      expect(daSrc).toContain('BrandIcon:Yn,onOpenSettings:o,onOpenSession:r');
      expect(daSrc).toContain('extensions:t.jsx(pA,{size:12}),dispatch:t.jsxs("svg",{width:12,height:12,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:2,strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":!0,children:[t.jsx("path",{d:"m16 3 4 4-4 4"})');
      expect(daSrc).toContain('Fe("dispatch.open",');
      expect(daSrc).toContain('window.__kitsuneDispatchFocus');
      expect(daSrc).toContain('kitsune:dispatch-open');
      expect(daSrc).toContain(':f==="dispatch"?t.jsx(kitsuneDispatchStage,{}):');
      expect(daSrc).toContain('workspaces:null,network:null,extensions:null,dispatch:null};');
      expect(daSrc).toContain('e.tab==="dispatch"?n("m.tab.dispatch"):');

      // 5) back-link-CjrrYOzb.js: left badge kept, cramped PickerBar stripped from Dde & Ide, ToolbarControl mounted after Une, HUD v8 + spike-free live streaming TPS + live dispatch banner above composer card
      const blSrc = fs.readFileSync(path.join(sandboxAssets, 'back-link-CjrrYOzb.js'), 'utf8');
      expect(blSrc).toContain('/*kitsune-ui-v8*/');
      expect(blSrc).not.toContain('/*kitsune-ui-v7*/');
      expect(blSrc).not.toContain('/*kitsune-ui-v6*/');
      expect(blSrc).toContain('/*kitsune-dispatch-live-v2*/');
      expect(blSrc).not.toContain('/*kitsune-dispatch-live-v1*/');
      expect(blSrc.indexOf('/*kitsune-dispatch-live-v2*/')).toBeLessThan(blSrc.indexOf('"data-composer":"root"'));
      expect(blSrc).toContain('turns:_kt,liveStartedAt:_kl,liveHasOutput:_ko,liveTaskId:_ki');
      expect(blSrc).toContain('/*kitsune-dispatch-picker-v3*/');
      expect(blSrc).not.toContain('/*kitsune-dispatch-picker-v1*/');
      expect(blSrc).toContain('import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchLiveBanner}))');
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
      // 5c) <dispatch-result> hook-safe u2 wrapper + sidebar multi-turn badge
      expect(blSrc).toContain('/*kitsune-dispatch-result-v2*/');
      expect(blSrc).toContain('import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchResultCard}))');
      expect(blSrc).toContain('function kitsuneDispatchResultWrap(e){const n=Mk(),s=oe(a=>a.locale)');
      expect(blSrc).toContain('BrandIcon:qt,Markdown:Ed,formatDuration:Pf,copyText:a,liveTitles:n,onOpenSession:e.onOpenSession,fallback:r');
      expect(blSrc).toContain('function u2(e){const n=pw(e.text);return n?t.jsx(txe,{action:n,t:e.t}):typeof e.text=="string"&&/<dispatch-(?:result|check)\\b/.test(e.text)?t.jsx(kitsuneDispatchResultWrap,{...e}):t.jsx(lxe,{...e})}');
      expect(blSrc).toContain('/*kitsune-tree-turns-v1*/');
      expect(blSrc).toContain('_isSub&&(e.numTurns??0)>1&&t.jsx("span",{"data-sub-turns":e.numTurns');
      expect(blSrc).toContain('kx-sub-turns text-[10px] font-mono text-fg-5 tabular-nums shrink-0');

      // 5d) Local HTML file preview fixes (browser-shell null guard + rc & L_n fallthrough to /api/page Xit/g2)
      const tpSrc = fs.readFileSync(path.join(sandboxAssets, 'triage-pending-lCQ0IVcJ.js'), 'utf8');
      expect(tpSrc).toContain('pe=!1,/*kitsune-html-preview-ln-v1*/');
      expect(tpSrc).not.toContain('pe=$&&!!ne&&!Re&&A0(e)&&(b?!dI(b.content):!!v),');

      const bsSrc = fs.readFileSync(path.join(sandboxAssets, 'browser-shell-ySQ-EQV8.js'), 'utf8');
      expect(bsSrc).toContain('const n=await o.grantFile({root:r,path:e,remote:!!t});return!n||"error"in n?null:');
      expect(bsSrc).not.toContain('const n=await o.grantFile({root:r,path:e,remote:!!t});return"error"in n?null:');

      const msSrc = fs.readFileSync(path.join(sandboxAssets, 'media-stream-jQAMA3zy.js'), 'utf8');
      expect(msSrc).toContain(
        'if(!1&&p&&me&&i==="preview"&&Ut(e)&&!(_&&Ja(M)))return t.jsx(Za,{path:e,fileName:s,text:_?M:"",browser:me,reloadKey:V+o});',
      );

      // 6) index-Y0VoBNNF.css: streamlined ad-* + fork-tree kx-tree-* + result-card ad-rc-* + Windows titleBarOverlay rules
      const cssSrc = fs.readFileSync(path.join(sandboxAssets, 'index-Y0VoBNNF.css'), 'utf8');
      expect(cssSrc).toContain('--kitsune-titlebar-h:env(titlebar-area-height,0px)');
      expect(cssSrc).toContain('html[data-os="win"] body>:is([data-modal-viewport],[data-spaces-dialog],[data-table-viewer="desk"],[data-visual-viewer],[data-chat-dl-viewer],.fixed.inset-0:has(>[role="dialog"]),.fixed.inset-0:has(>[role="alertdialog"]))');
      expect(cssSrc).toContain('max-height:calc(100vh - var(--kitsune-titlebar-h) - 26px)!important');
      const wlStart = cssSrc.indexOf('/*kitsune-worklog-css-start*/');
      const wlEnd = cssSrc.indexOf('/*kitsune-worklog-css-end*/');
      expect(wlEnd).toBeGreaterThan(wlStart);
      expect(cssSrc.slice(wlStart, wlEnd)).toContain('env(titlebar-area-height,0px)');
      const extStart = cssSrc.indexOf('/*kitsune-extras-css-start*/');
      const extEnd = cssSrc.indexOf('/*kitsune-extras-css-end*/');
      expect(extEnd).toBeGreaterThan(extStart);
      const extBlock = cssSrc.slice(extStart, extEnd);
      expect(extBlock).toContain('.ad-stage');
      expect(extBlock).toContain('.ad-picker-badge');
      expect(extBlock).toContain('.ad-tb-pill');
      expect(extBlock).toContain('.ad-textarea');
      expect(extBlock).toContain('.ad-rc-card');
      expect(extBlock).toContain('.kx-sub-turns');
      expect(extBlock).toContain('env(titlebar-area-height,0px)');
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
      expect(() => transformSync(tpSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(bsSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(msSrc, { loader: 'js', format: 'esm' })).not.toThrow();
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
        'assets/triage-pending-lCQ0IVcJ.js',
        'assets/browser-shell-ySQ-EQV8.js',
        'assets/media-stream-jQAMA3zy.js',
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

  it('parses & renders <dispatch-check> supervision cards, normalizes live progress, and mounts AgentDispatchLiveBanner', () => {
    const checkXml = [
      '<dispatch-check target="Vibe Coder" agent="vibe" model="deepseek-chat" workerSessionKey="vibe:w-9" reason="error_loop" elapsedMs="42000" correctionRounds="1" maxCorrectionRounds="2">',
      'Trigger: Worker hit 3 consecutive failed tool calls.',
      'Phase: streaming',
      'Active tool: run_command (npx vitest run) [running]',
      'Recent tools: edit_file:src/a.ts[done], run_command:vitest[failed]',
      'Changed files: src/a.ts (+10/-2)',
      'Latest output: FAIL tests/a.test.ts',
      'Action: Verify if the worker is progressing correctly.',
      '</dispatch-check>',
    ].join('\n');

    const parsed = parseDispatchCheckMessage(checkXml);
    expect(parsed).not.toBeNull();
    expect(parsed!.checks).toHaveLength(1);
    const chk = parsed!.checks[0];
    expect(chk.target).toBe('Vibe Coder');
    expect(chk.reason).toBe('error_loop');
    expect(chk.elapsedMs).toBe(42000);
    expect(chk.correctionRounds).toBe(1);
    expect(chk.activeTool).toContain('run_command');
    expect(chk.changedFiles).toEqual([{ path: 'src/a.ts', added: 10, removed: 2 }]);
    expect(chk.latestOutput).toBe('FAIL tests/a.test.ts');

    // Mixed prose must return null so fallback renders safely
    expect(parseDispatchCheckMessage(`Hello ${checkXml}`)).toBeNull();

    // SSR render of AgentDispatchResultCard for <dispatch-check>
    const html = renderToStaticMarkup(
      React.createElement(AgentDispatchResultCard, {
        text: checkXml,
        locale: 'zh-CN',
        onOpenSession: () => {},
      }),
    );
    expect(html).toContain('data-dispatch-check-card=""');
    expect(html).toContain('data-dispatch-check-reason="error_loop"');
    expect(html).toContain('连续出错');
    expect(html).toContain('Vibe Coder');
    expect(html).toContain('查看子会话');

    // Progress payload normalizer
    const prog = normalizeDispatchProgress(
      {
        ok: true,
        parentSessionKey: 'antigravity:p1',
        runningCount: 1,
        workers: [
          {
            workerSessionKey: 'vibe:w-9',
            parentSessionKey: 'antigravity:p1',
            targetId: 't1',
            targetAlias: 'Vibe Coder',
            workerAgent: 'vibe',
            workerModel: 'deepseek-chat',
            inheritedTier: 'workspace-edit',
            status: 'running',
            phase: 'streaming',
            turns: 1,
            correctionRounds: 1,
            startedAt: 1000,
            elapsedMs: 12000,
            lastActivityAt: 12000,
            activeTool: { name: 'edit_file', status: 'running', summary: 'src/a.ts' },
            recentTools: [{ name: 'edit_file', status: 'running', summary: 'src/a.ts' }],
            toolCallCount: 1,
            changedFilesCount: 1,
            changedFiles: [{ path: 'src/a.ts', added: 10, removed: 2 }],
            textPreview: 'Editing src/a.ts',
            pendingInteraction: null,
            alert: 'stalled',
            alertDetail: 'No activity for 90s',
            error: null,
          },
        ],
      },
      'antigravity:p1',
    );
    expect(prog.runningCount).toBe(1);
    expect(prog.workers[0].alert).toBe('stalled');
    expect(prog.workers[0].activeTool?.name).toBe('edit_file');

    // Exports & patch-ui wiring checks
    const indexSrc = fs.readFileSync(path.join(root, 'src', 'extras', 'index.tsx'), 'utf8');
    expect(indexSrc).toContain('export function AgentDispatchLiveBanner');
    const patchSrc = fs.readFileSync(path.join(root, 'scripts', 'patch-ui.mjs'), 'utf8');
    expect(patchSrc).toContain('kitsuneDispatchLiveLazy');
    expect(patchSrc).toContain('/*kitsune-dispatch-live-v2*/');
    expect(patchSrc).toContain('t.jsxs("div",{ref:ta,"data-composer":"root",');
    expect(patchSrc).toContain('dispatch.openSession');
    expect(patchSrc).toContain('/<dispatch-(?:result|check)\\\\b/');
  });

  it('supports v2 control-plane APIs (SSE push + fallback, steer, interact, diff, board), new normalizers, mojibake-free copy, role templates & batch summaries', async () => {
    const originalWindow = globalThis.window;
    const originalFetch = globalThis.fetch;
    const originalEventSource = globalThis.EventSource;

    try {
      // 1) Mojibake-free LIVE_COPY & dock summary formatting
      const allStrings: string[] = [];
      for (const loc of ['zh-CN', 'en', 'ja'] as const) {
        const c = LIVE_COPY[loc];
        allStrings.push(
          c.dockTasks(2),
          c.dockRunning(1),
          c.dockPendingApproval(1),
          c.dockAllDone,
          c.dockFailed(1),
          c.approveOnce,
          c.approveTurn,
          c.reject,
          c.steerPlaceholder,
          c.tabWorkers,
          c.tabBoard,
          c.statusSuperseded,
          c.taskStatusLabels.superseded,
          c.boardSupersededBy('Codex'),
          c.verifyLabels.passed,
          c.verifyLabels.failed,
        );
      }
      for (const s of allStrings) {
        expect(s).not.toContain('\uFFFD');
        expect(s).not.toMatch(/[Ãâåæçèéêë]{2,}/);
      }
      expect(formatDockSummary(3, 2, 1, 0, LIVE_COPY['zh-CN'])).toBe('3 任务 · 2 运行 · 1 待审批');
      expect(formatDockSummary(2, 0, 0, 0, LIVE_COPY['zh-CN'])).toBe('2 任务 · 已完成');
      expect(formatDockSummary(2, 0, 0, 2, LIVE_COPY['zh-CN'])).toBe('2 任务 · 2 失败');

      // 2) Batch header summary accurately distinguishes completed / failed / running (never "0/2 完成" when errored)
      expect(formatBatchHeaderSummary(0, 2, 0, 2, 'zh-CN')).toBe('协同执行汇总 · 2 失败');
      expect(formatBatchHeaderSummary(1, 1, 1, 2, 'zh-CN')).toBe('协同执行汇总 · 1 已完成 · 1 失败 · 1 运行中');
      expect(formatBatchHeaderSummary(2, 0, 0, 2, 'zh-CN')).toBe('协同执行完成 · 2 个执行器');

      // 3) Verify badge parsing & SSR rendering in AgentDispatchResultCard
      const verifiedXml = [
        '<dispatch-result target="Tester" agent="vibe" workerSessionKey="vibe:w-v1" status="completed" verify="passed" turns="1" durationMs="4200">',
        'Changed files: src/a.ts (+5/-1)',
        'All tests green.',
        '</dispatch-result>',
      ].join('\n');
      const parsedVerified = parseDispatchResultMessage(verifiedXml);
      expect(parsedVerified?.items[0].verify).toBe('passed');
      const verifiedHtml = renderToStaticMarkup(
        React.createElement(AgentDispatchResultCard, { text: verifiedXml, locale: 'zh-CN' }),
      );
      expect(verifiedHtml).toContain('data-dispatch-verify="passed"');
      expect(verifiedHtml).toContain('验证通过');

      // 4) Toolbar multi-target Auto(N) label & Role Template presets
      const state = makeSampleState();
      const t1 = state.config.byAgent.antigravity.targets[0];
      const t2 = state.config.byAgent.claude.targets[0];
      expect(formatToolbarTargetLabel([t1], { vibe: 'Mistral Vibe' })).toBe('Vibe 编码手');
      expect(formatToolbarTargetLabel([t1, t2], { vibe: 'Mistral Vibe', codex: 'Codex' })).toBe('Auto (2)');

      const reviewerPreset = applyRoleTemplatePreset(t1, 'reviewer', 'zh-CN');
      expect(reviewerPreset.roleTemplate).toBe('reviewer');
      expect(reviewerPreset.permissionCap).toBe('read-only');
      expect(reviewerPreset.roleNote).toContain('只读');
      const testerPreset = applyRoleTemplatePreset(t1, 'tester', 'en');
      expect(testerPreset.roleTemplate).toBe('tester');
      expect(testerPreset.verifyCommand).toBe('npm test');

      // 5) New config / progress / diff / board normalizers
      const cfgNorm = normalizeCliDispatchConfig({
        enabled: true,
        maxConcurrency: 20, // clamped to 12
        verifyCommand: '  npx tsc --noEmit  ',
        targets: [
          {
            id: 't-role',
            alias: 'QA',
            agent: 'vibe',
            roleTemplate: 'tester',
            verifyCommand: 'npm test',
            isolateWorktree: true,
            enabled: true,
          },
        ],
      });
      expect(cfgNorm.maxConcurrency).toBe(12);
      expect(cfgNorm.verifyCommand).toBe('npx tsc --noEmit');
      expect(cfgNorm.supervisionMode).toBe('watchdog');
      expect(cfgNorm.targets[0].roleTemplate).toBe('tester');
      expect(cfgNorm.targets[0].verifyCommand).toBe('npm test');
      expect(cfgNorm.targets[0].isolateWorktree).toBe(true);

      const progNorm = normalizeDispatchProgress(
        {
          parentSessionKey: 'claude:p1',
          workers: [
            {
              workerSessionKey: 'vibe:w1',
              parentSessionKey: 'claude:p1',
              workerAgent: 'vibe',
              status: 'running',
              recentOutputLines: ['line 1', 'line 2'],
              pendingInteractionDetail: {
                id: 'int-1',
                kind: 'command',
                title: 'Run npm test',
                detail: 'Execute unit suite',
              },
              verifyResult: { status: 'passed', command: 'npm test', exitCode: 0 },
            },
          ],
          recentWorkers: [
            {
              workerSessionKey: 'codex:w2',
              parentSessionKey: 'claude:p1',
              workerAgent: 'codex',
              status: 'idle',
              lastStatus: 'completed',
              lastCompletedAt: 1_700_000_000_000,
              lastSummary: 'Finished refactor',
            },
          ],
          deadLetters: [
            { id: 'dl-1', workerSessionKey: 'vibe:w3', targetAlias: 'Vibe', error: 'timeout', failedAt: 1000 },
          ],
        },
        'claude:p1',
      );
      expect(progNorm.pendingApprovalCount).toBe(1);
      expect(progNorm.workers[0].recentOutputLines).toEqual(['line 1', 'line 2']);
      expect(progNorm.workers[0].pendingInteractionDetail?.id).toBe('int-1');
      expect(progNorm.workers[0].verifyResult?.status).toBe('passed');
      expect(progNorm.recentWorkers).toHaveLength(1);
      expect(progNorm.deadLetters).toHaveLength(1);

      const diffNorm = normalizeDispatchDiff(
        {
          workerSessionKey: 'vibe:w1',
          files: [{ path: 'src/a.ts', status: 'M', additions: 3, deletions: 1, patch: '+const a = 1;\n-const a = 0;' }],
          source: 'git',
        },
        'vibe:w1',
      );
      expect(diffNorm.totalAdditions).toBe(3);
      expect(diffNorm.totalDeletions).toBe(1);
      expect(diffNorm.files[0].patch).toContain('+const a = 1;');

      const boardNorm = normalizeMissionBoard(
        {
          parentSessionKey: 'claude:p1',
          tasks: [
            {
              taskId: 'task-2',
              targetAlias: 'Tester',
              status: 'blocked',
              dependsOn: ['task-1'],
              task: 'Run tests',
            },
          ],
          notes: [{ id: 'n1', seq: 1, author: 'Coder', kind: 'decision', text: 'Use SSE' }],
        },
        'claude:p1',
      );
      expect(boardNorm.tasks[0].dependsOn).toEqual(['task-1']);
      expect(boardNorm.notes[0].kind).toBe('decision');

      // 6) API methods + SSE subscribeProgressEvents with fallback
      const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/agent-dispatch/steer') && init?.method === 'POST') {
          expect(init.headers).toBeUndefined();
          return new Response(JSON.stringify({ ok: true, workerSessionKey: 'vibe:w1' }), { status: 200 });
        }
        if (url.includes('/api/agent-dispatch/interact') && init?.method === 'POST') {
          expect(init.headers).toBeUndefined();
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.includes('/api/agent-dispatch/diff') && init?.method === 'GET') {
          return new Response(
            JSON.stringify({
              ok: true,
              workerSessionKey: 'vibe:w1',
              files: [{ path: 'src/a.ts', status: 'M', additions: 2, deletions: 0, patch: '+ok' }],
              totalAdditions: 2,
              totalDeletions: 0,
              source: 'git',
            }),
            { status: 200 },
          );
        }
        if (url.includes('/api/agent-dispatch/board') && init?.method === 'GET') {
          return new Response(
            JSON.stringify({ ok: true, parentSessionKey: 'claude:p1', tasks: [], notes: [] }),
            { status: 200 },
          );
        }
        if (url.includes('/api/agent-dispatch/progress') && init?.method === 'GET') {
          return new Response(
            JSON.stringify({ ok: true, parentSessionKey: 'claude:p1', runningCount: 0, workers: [] }),
            { status: 200 },
          );
        }
        return new Response('not found', { status: 404 });
      });

      (globalThis as Record<string, unknown>).window = {
        jay: {
          getServerInfo: async () => ({ phase: 'ready', url: 'http://127.0.0.1:4899', token: 'tok-v2' }),
        },
      };
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const steerRes = await agentDispatchApi.steerWorker({
        parentSessionKey: 'claude:p1',
        workerSessionKey: 'vibe:w1',
        instruction: 'Focus on tests',
      });
      expect(steerRes.ok).toBe(true);

      const interactRes = await agentDispatchApi.interactWorker({
        parentSessionKey: 'claude:p1',
        workerSessionKey: 'vibe:w1',
        decision: 'approve',
      });
      expect(interactRes.ok).toBe(true);

      const diffRes = await agentDispatchApi.getWorkerDiff('vibe:w1');
      expect(diffRes.totalAdditions).toBe(2);

      const boardRes = await agentDispatchApi.getMissionBoard('claude:p1');
      expect(boardRes.parentSessionKey).toBe('claude:p1');

      // Mock EventSource to verify SSE delivery
      const sseListeners: Record<string, Array<(ev: MessageEvent) => void>> = {};
      let closedCount = 0;
      class MockEventSource {
        url: string;
        onmessage: ((ev: MessageEvent) => void) | null = null;
        onopen: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(url: string) {
          this.url = url;
          setTimeout(() => {
            this.onopen?.();
            const payload = JSON.stringify({
              ok: true,
              parentSessionKey: 'claude:p1',
              runningCount: 1,
              workers: [
                {
                  workerSessionKey: 'vibe:sse-1',
                  parentSessionKey: 'claude:p1',
                  workerAgent: 'vibe',
                  status: 'running',
                },
              ],
            });
            for (const fn of sseListeners.progress ?? []) {
              fn({ data: payload } as MessageEvent);
            }
          }, 5);
        }
        addEventListener(type: string, fn: (ev: MessageEvent) => void) {
          (sseListeners[type] ||= []).push(fn);
        }
        close() {
          closedCount += 1;
        }
      }
      (globalThis as Record<string, unknown>).EventSource = MockEventSource;

      const received: number[] = [];
      const unsub = agentDispatchApi.subscribeProgressEvents('claude:p1', (res) => {
        received.push(res.runningCount);
      });
      await new Promise((r) => setTimeout(r, 30));
      unsub();
      expect(received).toContain(1);
      expect(closedCount).toBeGreaterThanOrEqual(1);

      // 7) CSS classes for new drawer/approval/steer/diff/board/roles exist
      const cssSrc = fs.readFileSync(path.join(root, 'src', 'extras', 'extras.css'), 'utf8');
      expect(cssSrc).toContain('.ad-live-drawer');
      expect(cssSrc).toContain('.ad-approval-bar');
      expect(cssSrc).toContain('.ad-steer-row');
      expect(cssSrc).toContain('.ad-diff-panel');
      expect(cssSrc).toContain('.ad-board-list');
      expect(cssSrc).toContain('.ad-role-pills');
    } finally {
      resetExtrasServerCache();
      if (originalWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = originalWindow;
      }
      globalThis.fetch = originalFetch;
      if (originalEventSource === undefined) {
        delete (globalThis as Record<string, unknown>).EventSource;
      } else {
        (globalThis as Record<string, unknown>).EventSource = originalEventSource;
      }
    }
  });

  it('summarizes prompt walls and oversized command tool names for a compact checklist UI', () => {
    const hugeTask = [
      '## **Mission:** Implement the registry sync',
      '',
      '```ts',
      'const apiResponse = await fetch("/never-render-this-code-block");',
      '```',
      '',
      '- force the stale cache refresh',
      '- run the focused test file',
    ].join('\n');
    const title = summarizeTaskTitle(hugeTask);
    expect(title).toBe('Mission: Implement the registry sync');
    expect(summarizeTaskTitle('<task>  **Read the large prompt wall** </task>')).toBe('Read the large prompt wall');
    expect(summarizeTaskTitle('1. ship the numbered task')).toBe('ship the numbered task');
    expect(summarizeTaskTitle('   ')).toBe('');

    const giant = `编码 ${'仓库结构 '.repeat(900)}`;
    const clamped = summarizeTaskTitle(giant, 24);
    expect(Array.from(clamped)).toHaveLength(24);
    expect(clamped.endsWith('…')).toBe(true);
    expect(clamped).not.toContain('仓库结构'.repeat(20));

    const tasks = [
      { taskId: 'task-1', parentSessionKey: 'claude:p1', targetAlias: 'Coder', status: 'completed' as const, dependsOn: [], task: 'Implement parser', createdAt: 1, updatedAt: 1 },
      { taskId: 'task-2', parentSessionKey: 'claude:p1', targetAlias: 'Tester', status: 'running' as const, dependsOn: ['task-1'], task: 'Run tests', createdAt: 2, updatedAt: 2 },
      { taskId: 'task-3', parentSessionKey: 'claude:p1', targetAlias: 'Reviewer', status: 'pending' as const, dependsOn: ['task-2'], task: 'Review diff', createdAt: 3, updatedAt: 3 },
    ];
    expect(getMissionChecklistProgress(tasks)).toEqual({
      total: 3,
      completed: 1,
      active: 1,
      failed: 0,
      superseded: 0,
      percent: 33,
      round: 1,
    });
    expect(resolveMissionTaskWorker(tasks[1], [{
      workerSessionKey: 'vibe:w2', taskId: 'task-2', correctionRounds: 1, status: 'running',
    }] as any)?.workerSessionKey).toBe('vibe:w2');
    expect(
      getMissionRound(
        {
          activeWorkers: [{ workerSessionKey: 'vibe:w2', status: 'running', correctionRounds: 2 }] as any,
          recentWorkers: [],
        },
      ),
    ).toBe(3);
    expect(
      getMissionRound(
        {
          activeWorkers: [{ workerSessionKey: 'vibe:w3', status: 'idle', correctionRounds: 0 }] as any,
          recentWorkers: [{ workerSessionKey: 'codex:w4', correctionRounds: 3 }] as any,
        },
      ),
    ).toBe(4);

    expect(formatShortToolName('bash: find /f/... && head -50 ...')).toBe('bash');
    expect(formatShortToolName('shell: Run shell: find ...')).toBe('shell');
    expect(formatShortToolName('Read: Read C:/long-path')).toBe('Read');
    expect(formatShortToolName(`${'veryLongToolName'.repeat(4)}: args`)).toBe('veryLongToolNam…');

    const bannerSrc = fs.readFileSync(path.join(root, 'src', 'extras', 'AgentDispatchLiveBanner.tsx'), 'utf8');
    expect(bannerSrc).toContain('data-dispatch-board-progress');
    expect(bannerSrc).toContain('data-dispatch-task-detail');
    expect(bannerSrc).toContain('data-dispatch-details-toggle');
    expect(bannerSrc).toContain('data-dispatch-steer-toggle');
    expect(bannerSrc).not.toContain('<div className="ad-board-task-txt">{task.summary || task.error || task.task}</div>');

    const cssSrc = fs.readFileSync(path.join(root, 'src', 'extras', 'extras.css'), 'utf8');
    for (const selector of [
      '.ad-board-progress',
      '.ad-board-bar',
      '.ad-board-row',
      '.ad-board-idx',
      '.ad-board-title',
      '.ad-board-row-meta',
      '.ad-live-row-meta',
    ]) {
      expect(cssSrc).toContain(selector);
    }
    expect(cssSrc).toMatch(/\.ad-board-title\s*\{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s);
  });
});
