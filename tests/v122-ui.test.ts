import { transformSync } from 'esbuild';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatBytes,
  modelShareApi,
  modelShareStore,
  normalizeLocale,
  normalizeUpdateStatus,
  parseVersionFromTitle,
  resetExtrasServerCache,
  titleGenApi,
  updaterApi,
} from '../src/extras/api';
import {
  buildShareRulePayload,
  formatContextWindow,
  getRuleEffectiveModelCount,
  isRuleActivelySharing,
  resolveEffectiveBridgeMode,
} from '../src/extras/ModelShareModal';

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

describe('v1.2.2 extras API wrapper (updater IPC + simple-CORS title-gen HTTP)', () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    resetExtrasServerCache();
    vi.restoreAllMocks();
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = originalWindow;
    }
    globalThis.fetch = originalFetch;
  });

  it('normalizes UpdateStatus shapes, downloaded alias, progress bounds, and helpers', () => {
    expect(parseVersionFromTitle('Kitsune v1.2.2')).toBe('1.2.2');
    expect(parseVersionFromTitle('v1.3.0-beta.1')).toBe('1.3.0-beta.1');
    expect(parseVersionFromTitle('')).toBe('');

    expect(formatBytes(25.14 * 1024 * 1024)).toBe('25.1 MB');
    expect(formatBytes(173 * 1024 * 1024)).toBe('173 MB');
    expect(formatBytes(512 * 1024)).toBe('512 KB');
    expect(formatBytes(0)).toBe('');

    expect(normalizeLocale('zh-CN')).toBe('zh-CN');
    expect(normalizeLocale('en-US')).toBe('en');
    expect(normalizeLocale('ja')).toBe('ja');
    expect(normalizeLocale(undefined)).toBe('zh-CN');

    const downloaded = normalizeUpdateStatus(
      { phase: 'downloaded', currentVersion: '1.2.1', latestVersion: '1.2.2', progress: 140, canAutoApply: true },
      '1.2.1',
    );
    expect(downloaded).toMatchObject({
      phase: 'ready',
      currentVersion: '1.2.1',
      latestVersion: '1.2.2',
      progress: 100,
      canAutoApply: true,
      autoCheckOnStart: true,
      mirrorPrefix: '',
    });

    expect(normalizeUpdateStatus(false)).toBeNull();
    expect(normalizeUpdateStatus({ phase: 'bogus' })).toBeNull();
  });

  it('routes updaterApi calls cleanly through window.jay RPC and push subscription', async () => {
    const pushListeners: Array<(payload: unknown) => void> = [];
    const setUpdateMembership = vi.fn(async (req: { action: string; autoCheckOnStart?: boolean; mirrorPrefix?: string }) => ({
      phase: req.action === 'check' ? 'available' : 'idle',
      currentVersion: '1.2.2',
      latestVersion: req.action === 'check' ? '1.2.3' : undefined,
      canAutoApply: true,
      autoCheckOnStart: req.autoCheckOnStart ?? true,
      mirrorPrefix: req.mirrorPrefix ?? '',
    }));
    const openReleasesPage = vi.fn();
    const relaunch = vi.fn();
    const onUpdateStatus = vi.fn((cb: (payload: unknown) => void) => {
      pushListeners.push(cb);
      return () => {
        const idx = pushListeners.indexOf(cb);
        if (idx >= 0) pushListeners.splice(idx, 1);
      };
    });

    (globalThis as Record<string, unknown>).window = {
      jay: {
        setUpdateMembership,
        openReleasesPage,
        relaunch,
        onUpdateStatus,
      },
    };

    const initial = await updaterApi.getStatus('1.2.2');
    expect(initial.phase).toBe('idle');
    expect(setUpdateMembership).toHaveBeenCalledWith({ action: 'status' });

    const checked = await updaterApi.check('1.2.2');
    expect(checked.phase).toBe('available');
    expect(checked.latestVersion).toBe('1.2.3');

    const saved = await updaterApi.setConfig({ autoCheckOnStart: false, mirrorPrefix: 'https://gh-proxy.com/' }, '1.2.2');
    expect(saved?.autoCheckOnStart).toBe(false);
    expect(saved?.mirrorPrefix).toBe('https://gh-proxy.com/');

    const received: string[] = [];
    const off = updaterApi.subscribe((st) => received.push(st.phase));
    for (const fn of pushListeners) {
      fn({ phase: 'downloading', currentVersion: '1.2.2', progress: 42, canAutoApply: true });
    }
    expect(received).toEqual(['downloading']);
    off();
    expect(pushListeners.length).toBe(0);

    updaterApi.openReleasesPage();
    expect(openReleasesPage).toHaveBeenCalledTimes(1);

    updaterApi.relaunch();
    expect(relaunch).toHaveBeenCalledTimes(1);
  });

  it('uses simple-CORS POST (no custom headers, ?token= query auth) for /api/title-gen/config', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/title-gen/config') && init?.method === 'GET') {
        return new Response(
          JSON.stringify({
            enabled: true,
            agentId: '',
            modelId: '',
            resolvedAgent: 'antigravity',
            resolvedModel: 'gemini-3-flash',
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/title-gen/config') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            ok: true,
            config: {
              enabled: body.enabled ?? true,
              agentId: body.agentId ?? '',
              modelId: body.modelId ?? '',
              resolvedAgent: (body.agentId as string) || 'antigravity',
              resolvedModel: (body.modelId as string) || 'gemini-3-flash',
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/worklog/agents')) {
        return new Response(
          JSON.stringify({
            agents: [{ id: 'antigravity', label: 'Antigravity', installed: true, version: '1.2.0' }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/worklog/models')) {
        return new Response(
          JSON.stringify({
            agentId: 'antigravity',
            models: [{ id: 'gemini-3-flash', label: 'Gemini 3 Flash' }],
            defaultModel: 'gemini-3-flash',
            effort: '',
            effortByModel: {},
            refreshedAt: '2026-12-08T00:00:00Z',
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    });

    (globalThis as Record<string, unknown>).window = {
      jay: {
        getServerInfo: async () => ({ phase: 'ready', url: 'http://127.0.0.1:4888', token: 'tok-test-123' }),
      },
    };
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const cfg = await titleGenApi.getConfig();
    expect(cfg.enabled).toBe(true);
    expect(cfg.resolvedAgent).toBe('antigravity');

    const agents = await titleGenApi.getAgents();
    expect(agents).toHaveLength(1);
    expect(agents[0].id).toBe('antigravity');

    const catalog = await titleGenApi.getModels('antigravity', true);
    expect(catalog.models[0].id).toBe('gemini-3-flash');

    const updated = await titleGenApi.saveConfig({ enabled: true, agentId: 'antigravity', modelId: 'gemini-3-flash' });
    expect(updated.agentId).toBe('antigravity');
    expect(updated.modelId).toBe('gemini-3-flash');

    const postCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(postCall).toBeDefined();
    expect(String(postCall?.[0])).toBe('http://127.0.0.1:4888/api/title-gen/config?token=tok-test-123');
    // Crucial: ZERO custom headers so file:// Origin: null never triggers CORS OPTIONS preflight
    expect(postCall?.[1]?.headers).toBeUndefined();
    expect(typeof postCall?.[1]?.body).toBe('string');

    const modelsCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/api/worklog/models'));
    expect(String(modelsCall?.[0])).toContain('agent=antigravity');
    expect(String(modelsCall?.[0])).toContain('refresh=1');
    expect(String(modelsCall?.[0])).toContain('token=tok-test-123');
  });

  it('uses simple-CORS GET/POST (?token= query auth, zero custom headers) for /api/model-share/* and syncs modelShareStore', async () => {
    modelShareStore.reset();

    const statePayload = {
      accounts: [
        {
          accountId: 'vibe-acct-01',
          sourceAgent: 'vibe',
          sourceAgentLabel: 'Vibe',
          label: 'Vibe Dev',
          kind: 'home',
          current: true,
          shareable: true,
          protocolKind: 'openai-compatible' as const,
          upstreamBaseURL: 'https://api.mistral.ai/v1',
        },
        {
          accountId: 'claude-oauth-01',
          sourceAgent: 'claude',
          sourceAgentLabel: 'Claude Code',
          label: 'Claude Home',
          kind: 'home',
          current: true,
          shareable: false,
          unavailableReason: 'OAuth home account cannot be exported as API key',
          protocolKind: 'unsupported' as const,
        },
      ],
      targetAgents: [
        { id: 'claude', label: 'Claude Code', installed: true, supported: true, bridgeMode: 'anthropic-bridge' as const },
        { id: 'codex', label: 'Codex', installed: true, supported: true, bridgeMode: 'responses-bridge' as const },
        { id: 'antigravity', label: 'Antigravity', installed: true, supported: true, bridgeMode: 'direct' as const },
        { id: 'opencode', label: 'OpenCode', installed: false, supported: true, bridgeMode: 'direct' as const },
      ],
      shares: {} as Record<string, unknown>,
    };

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/model-share/state') && init?.method === 'GET') {
        return new Response(JSON.stringify(statePayload), { status: 200 });
      }
      if (url.includes('/api/model-share/source-models') && init?.method === 'GET') {
        return new Response(
          JSON.stringify({
            accountId: 'vibe-acct-01',
            sourceAgent: 'vibe',
            models: [
              { id: 'mistral-large-4', label: 'Mistral Large 4', contextWindow: 262144, reasoning: true, tools: true },
              { id: 'zai-glm-5-3', label: 'GLM-5.3', contextWindow: 131072, reasoning: true, tools: true },
            ],
            source: 'live-api',
            refreshedAt: '2026-12-08T04:00:00Z',
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/model-share/save') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        statePayload.shares[String(body.accountId)] = body;
        return new Response(JSON.stringify({ ok: true, rule: body, state: statePayload }), { status: 200 });
      }
      if (url.includes('/api/model-share/delete') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        delete statePayload.shares[String(body.accountId)];
        return new Response(JSON.stringify({ ok: true, state: statePayload }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    (globalThis as Record<string, unknown>).window = {
      jay: {
        getServerInfo: async () => ({ phase: 'ready', url: 'http://127.0.0.1:4999', token: 'tok-share-999' }),
      },
    };
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    try {
      // Concurrent store loads deduplicate to a single GET /api/model-share/state
      const [s1, s2] = await Promise.all([modelShareStore.load(false), modelShareStore.load(false)]);
      expect(s1.accounts).toHaveLength(2);
      expect(s2.targetAgents).toHaveLength(4);
      const stateCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/model-share/state'));
      expect(stateCalls).toHaveLength(1);
      expect(String(stateCalls[0][0])).toBe('http://127.0.0.1:4999/api/model-share/state?token=tok-share-999');

      const srcModels = await modelShareApi.getSourceModels('vibe-acct-01', true);
      expect(srcModels.models).toHaveLength(2);
      expect(srcModels.source).toBe('live-api');
      const srcCall = fetchMock.mock.calls.find(([u]) => String(u).includes('/api/model-share/source-models'));
      expect(String(srcCall?.[0])).toContain('accountId=vibe-acct-01');
      expect(String(srcCall?.[0])).toContain('refresh=1');
      expect(String(srcCall?.[0])).toContain('token=tok-share-999');

      const saved = await modelShareApi.saveRule({
        accountId: 'vibe-acct-01',
        sourceAgent: 'vibe',
        enabled: true,
        providerLabel: '来自 Vibe',
        targetAgents: ['claude', 'codex'],
        models: srcModels.models,
        perAgentModels: { claude: ['mistral-large-4'] },
      });
      expect(saved.ok).toBe(true);
      expect(saved.state.shares['vibe-acct-01']?.targetAgents).toEqual(['claude', 'codex']);
      expect(saved.state.shares['vibe-acct-01']?.perAgentModels).toEqual({ claude: ['mistral-large-4'] });

      const saveCall = fetchMock.mock.calls.find(([u]) => String(u).includes('/api/model-share/save'));
      expect(saveCall?.[1]?.method).toBe('POST');
      expect(saveCall?.[1]?.headers).toBeUndefined();
      expect(String(saveCall?.[0])).toBe('http://127.0.0.1:4999/api/model-share/save?token=tok-share-999');

      const deleted = await modelShareApi.deleteRule('vibe-acct-01');
      expect(deleted.ok).toBe(true);
      expect(deleted.state.shares['vibe-acct-01']).toBeUndefined();

      const delCall = fetchMock.mock.calls.find(([u]) => String(u).includes('/api/model-share/delete'));
      expect(delCall?.[1]?.method).toBe('POST');
      expect(delCall?.[1]?.headers).toBeUndefined();
      expect(String(delCall?.[0])).toBe('http://127.0.0.1:4999/api/model-share/delete?token=tok-share-999');
    } finally {
      modelShareStore.reset();
    }
  });
});

describe('Cross-Agent Model Sharing pure UI helpers', () => {
  it('formats context windows, resolves protocol bridge modes, and builds per-agent model payloads accurately', () => {
    expect(formatContextWindow(1_000_000)).toBe('1M');
    expect(formatContextWindow(262_144)).toBe('256k');
    expect(formatContextWindow(131_072)).toBe('128k');
    expect(formatContextWindow(32_768)).toBe('32k');
    expect(formatContextWindow(200_000)).toBe('200k');
    expect(formatContextWindow(0)).toBe('');
    expect(formatContextWindow(null)).toBe('');

    expect(
      resolveEffectiveBridgeMode('openai-compatible', {
        id: 'claude',
        label: 'Claude Code',
        installed: true,
        supported: true,
        bridgeMode: 'anthropic-bridge',
      }),
    ).toEqual({ supported: true, bridgeMode: 'anthropic-bridge' });
    expect(
      resolveEffectiveBridgeMode('openai-compatible', {
        id: 'codex',
        label: 'Codex',
        installed: true,
        supported: true,
        bridgeMode: 'responses-bridge',
      }),
    ).toEqual({ supported: true, bridgeMode: 'responses-bridge' });
    expect(
      resolveEffectiveBridgeMode('openai-compatible', {
        id: 'gemini',
        label: 'Gemini',
        installed: true,
        supported: true,
        bridgeMode: 'direct',
      }),
    ).toEqual({ supported: false, bridgeMode: 'unsupported' });
    expect(
      resolveEffectiveBridgeMode('anthropic', {
        id: 'claude',
        label: 'Claude Code',
        installed: true,
        supported: true,
        bridgeMode: 'anthropic-bridge',
      }),
    ).toEqual({ supported: true, bridgeMode: 'direct' });
    expect(
      resolveEffectiveBridgeMode('google', {
        id: 'gemini',
        label: 'Gemini',
        installed: true,
        supported: false,
        bridgeMode: 'unsupported',
      }),
    ).toEqual({ supported: true, bridgeMode: 'direct' });

    const catalogMap = new Map([
      ['m1', { id: 'm1', label: 'Model 1', contextWindow: 131072, reasoning: true }],
      ['m2', { id: 'm2', label: 'Model 2', contextWindow: 262144, tools: true }],
      ['m3', { id: 'm3', label: 'Model 3', contextWindow: 1000000, vision: true }],
    ]);

    // Case 1: Subset per-agent override keeps non-overridden agents inheriting `models`
    const subsetRule = buildShareRulePayload({
      accountId: 'vibe-1',
      sourceAgent: 'vibe',
      enabled: true,
      providerLabel: '来自 Vibe',
      targetAgents: ['claude', 'codex'],
      unifiedModelIds: ['m1', 'm2'],
      perAgentOverrides: { claude: ['m1'], opencode: ['m3'] }, // deselected opencode must be pruned
      modelCatalogMap: catalogMap,
    });
    expect(subsetRule.models.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(subsetRule.perAgentModels).toEqual({ claude: ['m1'] });
    expect(isRuleActivelySharing(subsetRule)).toBe(true);
    expect(getRuleEffectiveModelCount(subsetRule, 'claude')).toBe(1);
    expect(getRuleEffectiveModelCount(subsetRule, 'codex')).toBe(2);

    // Case 2: Superset per-agent override binds non-overridden agent to unified list so m3 never leaks to codex
    const supersetRule = buildShareRulePayload({
      accountId: 'vibe-1',
      sourceAgent: 'vibe',
      enabled: true,
      providerLabel: '',
      targetAgents: ['claude', 'codex'],
      unifiedModelIds: ['m1'],
      perAgentOverrides: { claude: ['m1', 'm3'] },
      modelCatalogMap: catalogMap,
    });
    expect(supersetRule.models.map((m) => m.id)).toEqual(['m1', 'm3']);
    expect(supersetRule.perAgentModels).toEqual({ claude: ['m1', 'm3'], codex: ['m1'] });
    expect(getRuleEffectiveModelCount(supersetRule, 'claude')).toBe(2);
    expect(getRuleEffectiveModelCount(supersetRule, 'codex')).toBe(1);
    expect(getRuleEffectiveModelCount(supersetRule)).toBe(2);
  });
});

describe('v1.2.2 UI component structure & CSS isolation', () => {
  it('implements Fox-top micro-badge portal popover, Settings System cards, and zero-leak CSS', () => {
    const badgeSrc = fs.readFileSync(path.join(root, 'src', 'extras', 'RailUpdateBadge.tsx'), 'utf8');
    expect(badgeSrc).toContain('createPortal(');
    expect(badgeSrc).toContain('document.body');
    expect(badgeSrc).toContain('data-kitsune-rail-update');
    expect(badgeSrc).toContain('data-kitsune-update-popover');
    expect(badgeSrc).toContain('return null;');

    const sysSrc = fs.readFileSync(path.join(root, 'src', 'extras', 'SystemExtras.tsx'), 'utf8');
    expect(sysSrc).toContain('data-setting="system.update"');
    expect(sysSrc).toContain('data-setting="system.titleGen"');
    expect(sysSrc).toContain('版本与自动更新');
    expect(sysSrc).toContain('会话自动起名');
    expect(sysSrc).toContain('每次启动自动检查更新');
    expect(sysSrc).toContain('GitHub 下载镜像前缀（可选）');
    expect(sysSrc).toContain('启用自动起名');
    expect(sysSrc).toContain('起名智能体');
    expect(sysSrc).toContain('起名模型');

    const cssSrc = fs.readFileSync(path.join(root, 'src', 'extras', 'extras.css'), 'utf8');
    expect(cssSrc).toContain(':where(.mx-rail)');
    expect(cssSrc).toContain(':where(.kx-rail-badge-wrap, .kx-upd-pop, .kx-card)');
    expect(cssSrc).toContain(':where(.ms-overlay, .ms-hub-btn, .ms-card-btn)');
    expect(cssSrc).toContain('.ms-overlay');
    expect(cssSrc).toContain('.ms-card-btn.is-active');
    expect(cssSrc).toContain('.ms-hub-btn');
    expect(cssSrc).toContain('-webkit-app-region: no-drag');
    expect(cssSrc).toContain('var(--th-fg)');
    expect(cssSrc).toContain('var(--surface-2)');
    expect(cssSrc).toContain('var(--edge-subtle)');
    expect(cssSrc).toContain('var(--mx-rail-bg');

    const shareSrc = fs.readFileSync(path.join(root, 'src', 'extras', 'ModelShareModal.tsx'), 'utf8');
    expect(shareSrc).toContain('createPortal(');
    expect(shareSrc).toContain('document.body');
    expect(shareSrc).toContain('data-kitsune-model-share-modal');
    expect(shareSrc).toContain('启用跨智能体共享');
    expect(shareSrc).toContain('全选已安装');
    expect(shareSrc).toContain('一键全选');
    expect(shareSrc).toContain('一键取消');
    expect(shareSrc).toContain('同步统一列表');
    expect(shareSrc).toContain('保存并生效');
    expect(shareSrc).toContain("type: 'getCatalog'");

    const indexSrc = fs.readFileSync(path.join(root, 'src', 'extras', 'index.tsx'), 'utf8');
    expect(indexSrc).toContain('export function ModelShareCardAction');
    expect(indexSrc).toContain('export function ModelShareHubAction');
    expect(indexSrc).toContain('export function ModelShareModal');

    const buildSrc = fs.readFileSync(path.join(root, 'scripts', 'build.mjs'), 'utf8');
    expect(buildSrc).toContain('buildExtrasUi');
    expect(buildSrc).toContain('syncExtrasCss');
    expect(buildSrc).toContain('EXTRAS_UI_REL');
  });
});

describe('v1.2.2 sandboxed bundler + patch-ui.mjs integration & idempotency', () => {
  it('bundles kitsune-extras-ui.js, patches renderer uniquely, validates syntax, and is 100% idempotent on Pass 2', () => {
    if (!fs.existsSync(liveRendererDir)) return;

    const sandboxVendor = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-v122-ui-sandbox-'));
    const sandboxRenderer = path.join(sandboxVendor, 'renderer');
    const sandboxAssets = path.join(sandboxRenderer, 'assets');

    try {
      // Populate isolated sandbox with only the vendor files touched or inspected by patch-ui.mjs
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

      // Pass 1: apply v1.2.2 extras patches in sandbox
      const pass1 = runPatch();
      expect(pass1.status, pass1.stderr || pass1.stdout).toBe(0);

      // 1) Verify kitsune-extras-ui.js React 19 deduplication & exports
      const extrasUiPath = path.join(sandboxAssets, 'kitsune-extras-ui.js');
      expect(fs.existsSync(extrasUiPath)).toBe(true);
      const extrasUiSrc = fs.readFileSync(extrasUiPath, 'utf8');
      const reactVendorSrc = fs.readFileSync(path.join(sandboxAssets, 'react-vendor-NrB_b0s1.js'), 'utf8');

      const importMatch = extrasUiSrc.match(/import\{([^}]+)\}from"\.\/react-vendor-NrB_b0s1\.js"/);
      expect(importMatch, 'kitsune-extras-ui.js must import from ./react-vendor-NrB_b0s1.js').not.toBeNull();
      expect(extrasUiSrc).not.toContain('react.production.js');
      expect(extrasUiSrc).not.toContain('react-dom.production.js');

      const vendorExportMatch = reactVendorSrc.match(/export\{([^}]+)\};?\s*$/);
      expect(vendorExportMatch).not.toBeNull();
      const vendorExportedNames = new Set(
        (vendorExportMatch?.[1] ?? '')
          .split(',')
          .map((part) => {
            const pieces = part.trim().split(/\s+as\s+/);
            return (pieces[1] ?? pieces[0]).trim();
          })
          .filter(Boolean),
      );
      const importedNames = (importMatch?.[1] ?? '')
        .split(',')
        .map((part) => part.trim().split(/\s+as\s+/)[0].trim())
        .filter(Boolean);
      expect(importedNames.length).toBeGreaterThan(0);
      for (const name of importedNames) {
        expect(vendorExportedNames.has(name), `react-vendor missing export: ${name}`).toBe(true);
      }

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
      expect(exportedNames.has('RailUpdateBadge')).toBe(true);
      expect(exportedNames.has('SystemExtras')).toBe(true);
      expect(exportedNames.has('ModelShareCardAction')).toBe(true);
      expect(exportedNames.has('ModelShareHubAction')).toBe(true);
      expect(exportedNames.has('ModelShareModal')).toBe(true);
      expect(exportedNames.has('ModelShareSection')).toBe(true);

      // 1b) Verify hub.keyOrigin.account-share i18n keys across en, zh-CN, ja
      const triagePendingSrc = fs.readFileSync(path.join(sandboxAssets, 'triage-pending-lCQ0IVcJ.js'), 'utf8');
      expect(triagePendingSrc).toContain('"hub.keyOrigin.account-share":"Shared account"');
      expect(triagePendingSrc).toContain('"hub.keyOrigin.account-share":"跨智能体共享"');
      const indexJaSrc = fs.readFileSync(path.join(sandboxAssets, 'index-BcOibvcg.js'), 'utf8');
      expect(indexJaSrc).toContain('"hub.keyOrigin.account-share":"共有アカウント"');

      // 1c) Verify locked-section-Dwrh7pYh.js mounts ModelShare buttons + Models-page section, removes legacy utility card, and persists background CLI installs
      const lockedSectionSrc = fs.readFileSync(path.join(sandboxAssets, 'locked-section-Dwrh7pYh.js'), 'utf8');
      expect(lockedSectionSrc).toContain('/*kitsune-model-share-v2*/');
      expect(lockedSectionSrc).toContain('import("./kitsune-extras-ui.js").then(m=>({default:m.ModelShareCardAction}))');
      expect(lockedSectionSrc).toContain('import("./kitsune-extras-ui.js").then(m=>({default:m.ModelShareHubAction}))');
      expect(lockedSectionSrc).toContain('import("./kitsune-extras-ui.js").then(m=>({default:m.ModelShareSection}))');
      expect(lockedSectionSrc).toContain('e.jsx(kitsuneModelShareSectionLazy,{client:t,locale:n,toast:a})');
      expect(lockedSectionSrc).toContain('/*kitsune-models-utility-removed-v1*/');
      expect(lockedSectionSrc).not.toContain('anchor:"models.utility"');
      expect(lockedSectionSrc).toContain('e.jsx(kitsuneModelShareHubLazy, { locale, client, toast, accountsCount: rows.length })');
      expect(lockedSectionSrc).toContain('e.jsx(kitsuneModelShareCardLazy, { accountId: W.id, sourceAgent: ag, accountKind: W.kind, locale, client, toast })');
      expect(lockedSectionSrc).toContain('e.jsx(kitsuneModelShareCardLazy, { accountId: W.id, sourceAgent: r, accountKind: W.kind, locale: n, client: t, toast: f })');
      expect(lockedSectionSrc).toContain('/*kitsune-cli-bg-yr-v1*/');
      expect(lockedSectionSrc).toContain('/*kitsune-cli-bg-qj-v1*/');

      // 2) Verify desktop-app-CxaLn7oG.js mounts RailUpdateBadge inside .mx-rail & preserves WorklogStage
      const desktopAppSrc = fs.readFileSync(path.join(sandboxAssets, 'desktop-app-CxaLn7oG.js'), 'utf8');
      expect(desktopAppSrc).toContain('/*kitsune-rail-update-v2*/');
      expect(desktopAppSrc).toContain('import("./kitsune-extras-ui.js").then(m=>({default:m.RailUpdateBadge}))');
      expect(desktopAppSrc).toContain('Te("settings.open","system")');
      expect(desktopAppSrc).toContain('setUpdateMembership?.({action:"status"})');
      expect(desktopAppSrc).toContain('!1&&Y&&!B&&!Ne&&!Ct&&t.jsx(NY,{');
      expect(desktopAppSrc).toContain('{id:"models.share",section:"models",');
      expect(desktopAppSrc).not.toContain('{id:"models.utility",section:"models",');
      expect(desktopAppSrc).toContain('/*kitsune-worklog-stage-v1*/');
      expect(desktopAppSrc).toContain('function UV(){return null}');

      // 3) Verify settings-modal-CejBoFnQ.js mounts SystemExtras & preserves EXACTLY ONE `title:"Kitsune v..."`
      const settingsModalSrc = fs.readFileSync(path.join(sandboxAssets, 'settings-modal-CejBoFnQ.js'), 'utf8');
      expect(settingsModalSrc).toContain('/*kitsune-system-extras-v1*/');
      expect(settingsModalSrc).toContain('import("./kitsune-extras-ui.js").then(m=>({default:m.SystemExtras}))');
      const versionMatches = [...settingsModalSrc.matchAll(/title:"Kitsune v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?"/g)];
      expect(versionMatches).toHaveLength(1);

      // 4) Verify index-Y0VoBNNF.css preserves Composer Footer v5 + Worklog CSS + appends Extras CSS
      const cssSrc = fs.readFileSync(path.join(sandboxAssets, 'index-Y0VoBNNF.css'), 'utf8');
      expect(cssSrc).toContain('/* === Kitsune Composer Footer UI (patch-ui v5) === */');
      expect(cssSrc).toContain('/*kitsune-worklog-css-start*/');
      expect(cssSrc).toContain('/*kitsune-worklog-css-end*/');
      expect(cssSrc).toContain('/*kitsune-extras-css-start*/');
      expect(cssSrc).toContain('/*kitsune-extras-css-end*/');
      const extStart = cssSrc.indexOf('/*kitsune-extras-css-start*/');
      const extEnd = cssSrc.indexOf('/*kitsune-extras-css-end*/');
      expect(extEnd).toBeGreaterThan(extStart);
      expect(cssSrc.slice(extStart, extEnd)).toContain('.kx-rail-badge');
      expect(cssSrc.slice(extStart, extEnd)).toContain('.ms-overlay');
      expect(cssSrc.slice(extStart, extEnd)).toContain('.ms-card-btn');
      expect(cssSrc.slice(extStart, extEnd)).toContain('.ms-sec-card');

      // 5) Syntax check every modified ESM / CSS artifact via esbuild.transformSync
      expect(() => transformSync(extrasUiSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(desktopAppSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(settingsModalSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(lockedSectionSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(triagePendingSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(indexJaSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(cssSrc, { loader: 'css' })).not.toThrow();

      // 6) Verify sandbox integrity.json and manifest.json hashes are 100% upserted and synced
      const integrity = JSON.parse(fs.readFileSync(path.join(sandboxRenderer, 'integrity.json'), 'utf8')) as {
        files: Record<string, { size: number; sha256: string }>;
      };
      for (const rel of [
        'assets/kitsune-extras-ui.js',
        'assets/desktop-app-CxaLn7oG.js',
        'assets/settings-modal-CejBoFnQ.js',
        'assets/locked-section-Dwrh7pYh.js',
        'assets/triage-pending-lCQ0IVcJ.js',
        'assets/index-BcOibvcg.js',
        'assets/index-Y0VoBNNF.css',
      ]) {
        const meta = integrity.files[rel];
        expect(meta, `missing integrity entry: ${rel}`).toBeDefined();
        const full = path.join(sandboxRenderer, rel);
        expect(meta.size).toBe(fs.statSync(full).size);
        expect(meta.sha256).toBe(sha256File(full));
      }

      const manifest = JSON.parse(fs.readFileSync(path.join(sandboxVendor, 'manifest.json'), 'utf8')) as {
        files: Array<{ file: string; bytes: number; sha256: string }>;
      };
      const byFile = new Map(manifest.files.map((e) => [e.file, e]));
      for (const rel of [
        'renderer/assets/kitsune-extras-ui.js',
        'renderer/assets/desktop-app-CxaLn7oG.js',
        'renderer/assets/settings-modal-CejBoFnQ.js',
        'renderer/assets/locked-section-Dwrh7pYh.js',
        'renderer/assets/triage-pending-lCQ0IVcJ.js',
        'renderer/assets/index-BcOibvcg.js',
        'renderer/assets/index-Y0VoBNNF.css',
        'renderer/integrity.json',
      ]) {
        const entry = byFile.get(rel);
        expect(entry, `missing manifest entry: ${rel}`).toBeDefined();
        const full = path.join(sandboxVendor, rel);
        expect(entry?.bytes).toBe(fs.statSync(full).size);
        expect(entry?.sha256).toBe(sha256File(full));
      }

      // Pass 2: verify 100% idempotency (filesChanged=0, applied=0)
      const pass2 = runPatch();
      expect(pass2.status, pass2.stderr || pass2.stdout).toBe(0);
      expect(pass2.stdout).toContain('filesChanged=0, applied=0');
    } finally {
      fs.rmSync(sandboxVendor, { recursive: true, force: true });
    }
  });
});
