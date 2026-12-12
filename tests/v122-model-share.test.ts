import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildRuntimeRegistry,
  extractAccountShareMeta,
  mountModelShare,
  parseMistralModelsResponse,
  resolveTargetBridgeMode,
  type ModelShareHonoAppLike,
  type ModelShareHostLike,
  type ModelShareRouteContext,
  type RuntimeModelShareRegistry,
} from '../server/model-share';
import type { AccountModelShareRule } from '../shared/v122-types';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverMainPath = path.join(root, 'vendor', 'server-main.cjs');
const serverShimPath = path.join(root, 'vendor', 'server-shim.cjs');

/** Extract a function/class/method block starting at `startIdx`. */
function extractBalancedBlock(src: string, startIdx: number): string {
  const parenOpen = src.indexOf('(', startIdx);
  const braceFirst = src.indexOf('{', startIdx);
  let scanFrom = startIdx;
  if (parenOpen !== -1 && (braceFirst === -1 || parenOpen < braceFirst)) {
    let pDepth = 0;
    for (let i = parenOpen; i < src.length; i += 1) {
      const ch = src[i];
      if (ch === '(') pDepth += 1;
      else if (ch === ')') {
        pDepth -= 1;
        if (pDepth === 0) {
          scanFrom = i + 1;
          break;
        }
      }
    }
  }
  const openIdx = src.indexOf('{', scanFrom);
  if (openIdx === -1) throw new Error(`No opening brace after index ${scanFrom}`);
  let depth = 0;
  let quote: string | null = null;
  let inRegex = false;
  let inCharClass = false;
  let escaped = false;
  for (let i = openIdx; i < src.length; i += 1) {
    const ch = src[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote) {
      if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (inRegex) {
      if (ch === '\\') escaped = true;
      else if (ch === '[') inCharClass = true;
      else if (ch === ']') inCharClass = false;
      else if (ch === '/' && !inCharClass) inRegex = false;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '/' && src[i + 1] !== '/' && src[i + 1] !== '*' && src[i - 1] !== '*' && !/[a-zA-Z0-9_$)\]]/.test(src[i - 1] ?? '')) {
      inRegex = true;
      inCharClass = false;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(startIdx, i + 1);
    }
  }
  throw new Error(`Unbalanced brace block starting at ${startIdx}`);
}

interface MockHttpResponse {
  status: number;
  body: any;
}

function createMockApp() {
  const getRoutes = new Map<string, (c: ModelShareRouteContext) => unknown>();
  const postRoutes = new Map<string, (c: ModelShareRouteContext) => unknown>();

  const app: ModelShareHonoAppLike = {
    get(routePath, handler) {
      getRoutes.set(routePath, handler);
    },
    post(routePath, handler) {
      postRoutes.set(routePath, handler);
    },
  };

  async function request(
    method: 'GET' | 'POST',
    url: string,
    rawBody?: string,
  ): Promise<MockHttpResponse> {
    const parsed = new URL(url, 'http://127.0.0.1:9999');
    const handler =
      method === 'GET' ? getRoutes.get(parsed.pathname) : postRoutes.get(parsed.pathname);
    if (!handler) {
      return { status: 404, body: { ok: false, error: `No route for ${method} ${parsed.pathname}` } };
    }
    let result: MockHttpResponse = { status: 200, body: null };
    const ctx: ModelShareRouteContext = {
      req: {
        query: (name: string) => parsed.searchParams.get(name) ?? undefined,
        text: async () => rawBody ?? '',
      },
      json: (data: unknown, status = 200) => {
        result = { status, body: data };
        return result;
      },
    };
    await handler(ctx);
    return result;
  }

  return { app, request, getRoutes, postRoutes };
}

// ============================================================================
// Suite 1: server/model-share.ts Backend Service, REST Routes & Security
// ============================================================================

describe('v1.2.2 server/model-share.ts REST routes, persistence, discovery & security', () => {
  let tmpRoot: string;
  let homeDir: string;
  let accountsRoot: string;
  let mounted: ReturnType<typeof mountModelShare> | null = null;

  const g = globalThis as Record<string, unknown>;
  const savedGlobals = {
    shares: g.__kitsuneModelShares,
    resolver: g.__kitsuneResolveShareCredential,
    onAcct: g.__kitsuneOnAccountsChanged,
    broadcast: g.__kitsuneBroadcastCatalogs,
  };

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-v122-share-'));
    homeDir = path.join(tmpRoot, '.kitsune-data', 'home');
    accountsRoot = path.join(tmpRoot, 'accounts');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(accountsRoot, { recursive: true });
    delete g.__kitsuneModelShares;
    delete g.__kitsuneResolveShareCredential;
    delete g.__kitsuneOnAccountsChanged;
    delete g.__kitsuneBroadcastCatalogs;
  });

  afterEach(() => {
    mounted?.dispose();
    mounted = null;
    if (savedGlobals.shares === undefined) delete g.__kitsuneModelShares;
    else g.__kitsuneModelShares = savedGlobals.shares;
    if (savedGlobals.resolver === undefined) delete g.__kitsuneResolveShareCredential;
    else g.__kitsuneResolveShareCredential = savedGlobals.resolver;
    if (savedGlobals.onAcct === undefined) delete g.__kitsuneOnAccountsChanged;
    else g.__kitsuneOnAccountsChanged = savedGlobals.onAcct;
    if (savedGlobals.broadcast === undefined) delete g.__kitsuneBroadcastCatalogs;
    else g.__kitsuneBroadcastCatalogs = savedGlobals.broadcast;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  function writeAccountsFixture() {
    const vibeDir = path.join(accountsRoot, 'vibe', 'vibe-acct-1', '.vibe');
    fs.mkdirSync(vibeDir, { recursive: true });
    fs.writeFileSync(path.join(vibeDir, '.env'), 'MISTRAL_API_KEY="msk-super-secret-vibe-key-999"\n', 'utf8');
    fs.writeFileSync(
      path.join(vibeDir, 'whoami_cache.json'),
      JSON.stringify({
        portable: {
          stored_at_timestamp: 1796700000,
          payload: {
            plan_name: 'Vibe Pro',
            api_base: 'https://api.mistral.ai',
          },
        },
      }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(vibeDir, 'model_catalog_cache.json'),
      JSON.stringify({
        hash1: {
          stored_at_timestamp: 1796700000,
          payload: {
            models: [
              {
                id: 'mistral-large-4-0',
                label: 'Mistral Large 4',
                max_context_length: 1048576,
                parameters: { reasoning: ['low', 'medium', 'high'] },
                capabilities: { completion_chat: true, function_calling: true, vision: true },
              },
            ],
          },
        },
      }),
      'utf8',
    );

    // Codex API-key home account (shareable)
    const codexApiDir = path.join(accountsRoot, 'codex', 'codex-api-1');
    fs.mkdirSync(codexApiDir, { recursive: true });
    fs.writeFileSync(
      path.join(codexApiDir, 'auth.json'),
      JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-codex-secret-888' }),
      'utf8',
    );

    // Codex ChatGPT OAuth home account (NOT shareable)
    const codexJwtDir = path.join(accountsRoot, 'codex', 'codex-jwt-1');
    fs.mkdirSync(codexJwtDir, { recursive: true });
    fs.writeFileSync(
      path.join(codexJwtDir, 'auth.json'),
      JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'jwt-secret' } }),
      'utf8',
    );

    // Qwen API-key home account (shareable)
    const qwenDir = path.join(accountsRoot, 'qwen', 'qwen-api-1');
    fs.mkdirSync(qwenDir, { recursive: true });
    fs.writeFileSync(
      path.join(qwenDir, 'settings.json'),
      JSON.stringify({ security: { auth: { apiKey: 'sk-qwen-secret-777' } } }),
      'utf8',
    );

    // accounts.json with shareable + unshareable accounts
    fs.writeFileSync(
      path.join(accountsRoot, 'accounts.json'),
      JSON.stringify(
        {
          version: 1,
          agent_accounts: [
            { id: 'vibe-acct-1', agent: 'vibe', kind: 'home', label: 'Vibe Pro' },
            { id: 'claude-tok-1', agent: 'claude', kind: 'token', token: 'sk-ant-secret-111', label: 'Claude API' },
            { id: 'claude-oauth-1', agent: 'claude', kind: 'home', label: 'Claude OAuth' },
            { id: 'codex-api-1', agent: 'codex', kind: 'home', label: 'Codex Key' },
            { id: 'codex-jwt-1', agent: 'codex', kind: 'home', label: 'Codex ChatGPT' },
            { id: 'agy-oauth-1', agent: 'antigravity', kind: 'home', label: 'Agy OAuth' },
            { id: 'qwen-api-1', agent: 'qwen', kind: 'home', label: 'Qwen Key' },
            { id: 'gemini-tok-1', agent: 'gemini', kind: 'token', token: 'AIza-secret-gemini', label: 'Gemini API' },
            { id: 'cb-1', agent: 'codebuddy', kind: 'home', label: 'CodeBuddy' },
          ],
          current_agent_account: {
            vibe: 'vibe-acct-1',
            antigravity: 'agy-oauth-1',
          },
        },
        null,
        2,
      ),
      'utf8',
    );
  }

  function createMockHost(): ModelShareHostLike {
    return {
      agentCards: [
        { id: 'claude', label: 'Claude Code', installed: true },
        { id: 'codex', label: 'Codex', installed: true },
        { id: 'antigravity', label: 'Antigravity', installed: true },
        { id: 'opencode', label: 'OpenCode', installed: true },
        { id: 'qwen', label: 'Qwen Code', installed: false },
        { id: 'pi', label: 'Pi', installed: true },
        { id: 'kimi', label: 'Kimi Code', installed: false },
        { id: 'zcode', label: 'ZCode CLI', installed: false },
        { id: 'dsh', label: 'DSH', installed: true },
        { id: 'gemini', label: 'Gemini CLI', installed: true },
        { id: 'gui', label: 'GUI', installed: true, hidden: true },
      ],
      cliRows: async () => [
        { id: 'claude', label: 'Claude Code', installed: true },
        { id: 'codex', label: 'Codex', installed: true },
        { id: 'antigravity', label: 'Antigravity', installed: true },
        { id: 'opencode', label: 'OpenCode', installed: true },
        { id: 'pi', label: 'Pi', installed: true },
        { id: 'dsh', label: 'DSH', installed: true },
        { id: 'gemini', label: 'Gemini CLI', installed: true },
      ],
      getCatalog: async (agent: string) => {
        if (agent === 'vibe') {
          return {
            models: [
              { id: 'mistral-large-4-0', label: 'Mistral Large 4' },
              { id: 'mistral-medium-latest', label: 'Mistral Medium 3.5' },
            ],
          };
        }
        return { models: [] };
      },
    };
  }

  it('extracts shareability accurately across all account kinds and NEVER leaks secrets over HTTP or to model-shares.json', async () => {
    writeAccountsFixture();
    const mockApp = createMockApp();
    const mockHost = createMockHost();
    const broadcastCalls: string[][] = [];
    g.__kitsuneBroadcastCatalogs = (agents: string[]) => broadcastCalls.push(agents);

    let mistralFetchCount = 0;
    const mockFetch = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u === 'https://api.mistral.ai/v1/models') {
        mistralFetchCount += 1;
        const auth = (init?.headers as Record<string, string>)?.Authorization;
        expect(auth).toBe('Bearer msk-super-secret-vibe-key-999');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              {
                id: 'deepseek-v4-1-flash-1017',
                name: 'deepseek-v4-1-flash-1017',
                max_context_length: 1048576,
                capabilities: { completion_chat: true, function_calling: true, vision: true, reasoning: true },
              },
              {
                id: 'zai-glm-5-4',
                name: 'zai-glm-5-4',
                max_context_length: 1048576,
                capabilities: { completion_chat: true, function_calling: true, vision: false, reasoning: true },
              },
              {
                id: 'zai-glm-5-3',
                name: 'zai-glm-5-3',
                max_context_length: 1048576,
                capabilities: { completion_chat: true, function_calling: true, vision: false, reasoning: true },
              },
              {
                id: 'zai-glm-5-3-flash',
                name: 'zai-glm-5-3-flash',
                max_context_length: 1048576,
                capabilities: { completion_chat: true, function_calling: true, vision: true, reasoning: true },
              },
              {
                id: 'codestral-2508',
                name: 'codestral-2508',
                max_context_length: 256000,
                capabilities: { completion_chat: true, function_calling: true, vision: false, reasoning: false },
              },
              // Alias row + canonical row -> must deduplicate to canonical mistral-small-2603!
              {
                id: 'mistral-small-latest',
                name: 'mistral-small-2603',
                max_context_length: 128000,
                capabilities: { completion_chat: true, function_calling: true, vision: true, reasoning: false },
              },
              {
                id: 'mistral-small-2603',
                name: 'mistral-small-2603',
                max_context_length: 128000,
                capabilities: { completion_chat: true, function_calling: true, vision: true, reasoning: false },
              },
              // Non-chat / audio models -> MUST be excluded!
              {
                id: 'voxtral-mini-2507',
                name: 'voxtral-mini-2507',
                capabilities: { completion_chat: true },
              },
              {
                id: 'mistral-embed',
                name: 'mistral-embed',
                capabilities: { completion_chat: false },
              },
            ],
          }),
        } as unknown as Response;
      }
      return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
    }) as typeof fetch;

    mounted = mountModelShare({
      app: mockApp.app,
      host: mockHost,
      homeDir,
      accountsRoot,
      fetchImpl: mockFetch,
    });

    // 1. GET /api/model-share/state
    const st = await mockApp.request('GET', '/api/model-share/state');
    expect(st.status).toBe(200);
    const serializedState = JSON.stringify(st.body);
    expect(serializedState).not.toContain('msk-super-secret-vibe-key-999');
    expect(serializedState).not.toContain('sk-ant-secret-111');
    expect(serializedState).not.toContain('sk-codex-secret-888');
    expect(serializedState).not.toContain('sk-qwen-secret-777');
    expect(serializedState).not.toContain('AIza-secret-gemini');

    const byId = new Map<string, any>(st.body.accounts.map((a: any) => [a.accountId, a]));
    expect(byId.get('vibe-acct-1')).toMatchObject({
      shareable: true,
      current: true,
      protocolKind: 'openai-compatible',
      upstreamBaseURL: 'https://api.mistral.ai/v1',
    });
    expect(byId.get('claude-tok-1')).toMatchObject({ shareable: true, protocolKind: 'anthropic' });
    expect(byId.get('claude-oauth-1')).toMatchObject({ shareable: false, protocolKind: 'unsupported' });
    expect(byId.get('codex-api-1')).toMatchObject({ shareable: true, protocolKind: 'openai' });
    expect(byId.get('codex-jwt-1')).toMatchObject({ shareable: false, protocolKind: 'unsupported' });
    expect(byId.get('agy-oauth-1')).toMatchObject({ shareable: false, protocolKind: 'unsupported' });
    expect(byId.get('qwen-api-1')).toMatchObject({ shareable: true, protocolKind: 'openai-compatible' });
    expect(byId.get('gemini-tok-1')).toMatchObject({ shareable: true, protocolKind: 'google' });
    expect(byId.get('cb-1')).toMatchObject({ shareable: false, protocolKind: 'unsupported' });

    // Target agent bridge modes for Vibe (openai-compatible)
    const targets = new Map<string, any>(st.body.targetAgents.map((t: any) => [t.id, t]));
    expect(targets.get('claude')).toMatchObject({ installed: true, supported: true, bridgeMode: 'anthropic-bridge' });
    expect(targets.get('codex')).toMatchObject({ installed: true, supported: true, bridgeMode: 'responses-bridge' });
    expect(targets.get('antigravity')).toMatchObject({ installed: true, supported: true, bridgeMode: 'direct' });
    expect(targets.get('opencode')).toMatchObject({ installed: true, supported: true, bridgeMode: 'direct' });
    expect(targets.get('pi')).toMatchObject({ installed: true, supported: true, bridgeMode: 'anthropic-bridge' });
    expect(targets.get('dsh')).toMatchObject({ installed: true, supported: true, bridgeMode: 'anthropic-bridge' });
    expect(targets.get('gemini')).toMatchObject({ installed: true, supported: false, bridgeMode: 'unsupported' });

    // In-process secret resolver works cleanly
    const resolver = g.__kitsuneResolveShareCredential as (id: string) => string | null;
    expect(resolver('vibe-acct-1')).toBe('msk-super-secret-vibe-key-999');
    expect(resolver('codex-api-1')).toBe('sk-codex-secret-888');
    expect(resolver('agy-oauth-1')).toBeNull();

    // 2. GET /api/model-share/source-models (live fetch + dedup + merge + caching + refresh=1)
    const m1 = await mockApp.request('GET', '/api/model-share/source-models?accountId=vibe-acct-1');
    expect(m1.status).toBe(200);
    expect(m1.body.source).toBe('merged');
    expect(mistralFetchCount).toBe(1);
    const ids = m1.body.models.map((x: any) => x.id);
    expect(ids).toContain('deepseek-v4-1-flash-1017');
    expect(ids).toContain('zai-glm-5-4');
    expect(ids).toContain('zai-glm-5-3');
    expect(ids).toContain('zai-glm-5-3-flash');
    expect(ids).toContain('codestral-2508');
    expect(ids).toContain('mistral-small-2603');
    expect(ids).toContain('mistral-large-4-0');
    expect(ids).not.toContain('mistral-small-latest');
    expect(ids).not.toContain('voxtral-mini-2507');
    expect(ids).not.toContain('mistral-embed');

    // Second request uses 120s cache
    const m2 = await mockApp.request('GET', '/api/model-share/source-models?accountId=vibe-acct-1');
    expect(m2.status).toBe(200);
    expect(mistralFetchCount).toBe(1);

    // refresh=1 bypasses cache
    const m3 = await mockApp.request('GET', '/api/model-share/source-models?accountId=vibe-acct-1&refresh=1');
    expect(m3.status).toBe(200);
    expect(mistralFetchCount).toBe(2);

    // 3. POST /api/model-share/save with per-agent model subsets!
    const rulePayload: AccountModelShareRule = {
      accountId: 'vibe-acct-1',
      sourceAgent: 'vibe',
      enabled: true,
      providerLabel: '来自 Vibe',
      targetAgents: ['claude', 'codex', 'antigravity', 'opencode'],
      models: [
        { id: 'deepseek-v4-1-flash-1017', label: 'DeepSeek V4.1 Flash', contextWindow: 1048576 },
        { id: 'zai-glm-5-4', label: 'GLM-5.4', contextWindow: 1048576 },
        { id: 'codestral-2508', label: 'Codestral 2508', contextWindow: 256000 },
      ],
      perAgentModels: {
        claude: ['deepseek-v4-1-flash-1017', 'zai-glm-5-4'],
        codex: ['codestral-2508'],
        opencode: [], // explicitly empty -> sees 0 models!
      },
    };
    const saveRes = await mockApp.request('POST', '/api/model-share/save', JSON.stringify(rulePayload));
    expect(saveRes.status).toBe(200);
    expect(saveRes.body.ok).toBe(true);
    expect(broadcastCalls.length).toBe(1);
    expect(broadcastCalls[0]).toEqual(expect.arrayContaining(['claude', 'codex', 'antigravity', 'opencode']));

    // Persisted file contains zero raw API keys
    const savedDisk = fs.readFileSync(path.join(homeDir, 'model-shares.json'), 'utf8');
    expect(savedDisk).not.toContain('msk-super-secret-vibe-key-999');

    // Inspect live globalThis.__kitsuneModelShares virtual providers & per-agent profile subsets!
    const reg = g.__kitsuneModelShares as RuntimeModelShareRegistry;
    expect(reg.providers).toHaveLength(1);
    expect(reg.providers[0]).toMatchObject({
      id: 'share:vibe-acct-1',
      kind: 'openai-compatible',
      name: '来自 Vibe',
      baseURL: 'https://api.mistral.ai/v1',
      origin: 'account-share',
      credential: { source: 'account-share', accountId: 'vibe-acct-1', agent: 'vibe' },
      wire: { chatCompletions: 'present', responses: 'absent', anthropicMessages: 'absent' },
    });

    const profById = new Map(reg.profiles.map((p) => [p.id, p]));
    expect(profById.get('share:vibe-acct-1:deepseek-v4-1-flash-1017')?.agents).toEqual(['claude', 'antigravity']);
    expect(profById.get('share:vibe-acct-1:zai-glm-5-4')?.agents).toEqual(['claude', 'antigravity']);
    expect(profById.get('share:vibe-acct-1:codestral-2508')?.agents).toEqual(['codex', 'antigravity']);
    // opencode had explicit [] so it appears in NO profile
    expect(reg.profiles.some((p) => p.agents.includes('opencode'))).toBe(false);

    // 4. Reject saving enabled rule for unshareable OAuth account
    const badSave = await mockApp.request(
      'POST',
      '/api/model-share/save',
      JSON.stringify({
        accountId: 'agy-oauth-1',
        sourceAgent: 'antigravity',
        enabled: true,
        targetAgents: ['claude'],
        models: [{ id: 'gemini-3-pro' }],
      }),
    );
    expect(badSave.status).toBe(400);

    // 5. Account removal triggers automatic pruning from globalThis.__kitsuneModelShares
    fs.writeFileSync(
      path.join(accountsRoot, 'accounts.json'),
      JSON.stringify({ version: 1, agent_accounts: [], current_agent_account: {} }),
      'utf8',
    );
    (g.__kitsuneOnAccountsChanged as () => void)();
    const regAfterAcctDel = g.__kitsuneModelShares as RuntimeModelShareRegistry;
    expect(regAfterAcctDel.providers).toHaveLength(0);
    expect(regAfterAcctDel.profiles).toHaveLength(0);

    // 6. POST /api/model-share/delete removes rule and broadcasts to previously shared targets
    const delRes = await mockApp.request(
      'POST',
      '/api/model-share/delete',
      JSON.stringify({ accountId: 'vibe-acct-1' }),
    );
    expect(delRes.status).toBe(200);
    expect(delRes.body.ok).toBe(true);
    expect(delRes.body.state.shares['vibe-acct-1']).toBeUndefined();
    expect(broadcastCalls.length).toBe(2);
    expect(broadcastCalls[1]).toEqual(expect.arrayContaining(['claude', 'codex', 'antigravity']));
  });

  it('computes accurate bridgeMode across OpenAI, Anthropic, Google, and OpenAI-compatible protocols', () => {
    expect(resolveTargetBridgeMode('claude', 'openai-compatible')).toEqual({
      supported: true,
      bridgeMode: 'anthropic-bridge',
    });
    expect(resolveTargetBridgeMode('claude', 'anthropic')).toEqual({
      supported: true,
      bridgeMode: 'direct',
    });
    expect(resolveTargetBridgeMode('codex', 'openai-compatible')).toEqual({
      supported: true,
      bridgeMode: 'responses-bridge',
    });
    expect(resolveTargetBridgeMode('codex', 'openai')).toEqual({
      supported: true,
      bridgeMode: 'direct',
    });
    expect(resolveTargetBridgeMode('codex', 'anthropic')).toEqual({
      supported: false,
      bridgeMode: 'unsupported',
    });
    expect(resolveTargetBridgeMode('antigravity', 'openai-compatible', null, 'https://api.mistral.ai/v1')).toEqual({
      supported: true,
      bridgeMode: 'direct',
    });
    expect(resolveTargetBridgeMode('gemini', 'google')).toEqual({
      supported: true,
      bridgeMode: 'direct',
    });
    expect(resolveTargetBridgeMode('gemini', 'openai-compatible')).toEqual({
      supported: false,
      bridgeMode: 'unsupported',
    });
    expect(resolveTargetBridgeMode('dsh', 'openai-compatible')).toEqual({
      supported: true,
      bridgeMode: 'anthropic-bridge',
    });
  });

  it('parseMistralModelsResponse and buildRuntimeRegistry handle edge cases cleanly', () => {
    const parsed = parseMistralModelsResponse({
      data: [
        { id: 'mistral-small-latest', name: 'mistral-small-2603', capabilities: { completion_chat: true } },
        { id: 'mistral-small-2603', name: 'mistral-small-2603', max_context_length: 128000, capabilities: { completion_chat: true, vision: true } },
        { id: 'voxtral-realtime', name: 'voxtral-realtime', capabilities: { completion_chat: true } },
        { id: 'mistral-ocr-latest', name: 'mistral-ocr-2505', capabilities: { completion_chat: true } },
        { id: 'zai-glm-5-4', name: 'zai-glm-5-4', max_context_length: 1048576, capabilities: { completion_chat: true, reasoning: true } },
      ],
    });
    expect(parsed.map((m) => m.id)).toEqual(['mistral-small-2603', 'zai-glm-5-4']);
    expect(parsed[0].label).toBe('Mistral Small 2603');
    expect(parsed[1].label).toBe('GLM-5.4');

    const dummyMeta = extractAccountShareMeta(
      { id: 'vibe-tok', agent: 'vibe', kind: 'token', token: 'tok-xyz', label: 'Vibe Token' },
      accountsRoot,
      {},
    );
    const reg = buildRuntimeRegistry(
      {
        version: 1,
        shares: {
          'vibe-tok': {
            accountId: 'vibe-tok',
            sourceAgent: 'vibe',
            enabled: false,
            targetAgents: ['claude'],
            models: [{ id: 'zai-glm-5-4' }],
          },
        },
      },
      new Map([['vibe-tok', dummyMeta]]),
    );
    expect(reg.providers).toHaveLength(0);
    expect(reg.profiles).toHaveLength(0);
  });
});

// ============================================================================
// Suite 2: purify-server.mjs Sandbox Pass 1 + Pass 2 Idempotency + vm.Script
//          + Unit Tests of 6s, 6t, 6u Runtime Behavior
// ============================================================================

describe('v1.2.2 purify-server.mjs Sections 6s, 6t, 6u sandbox patching & runtime behavior', () => {
  let patchedSrc = '';

  it('patches a sandbox copy of vendor/server-main.cjs cleanly (Pass 1), is 100% idempotent (Pass 2), and passes vm.Script', async () => {
    const modPath = '../scripts/purify-server.mjs';
    const mod = (await import(modPath)) as {
      purifyServerMainContent: (
        src: string,
        targetVersion?: string,
      ) => { src: string; changed: boolean; report: Record<string, unknown> };
    };
    const original = fs.readFileSync(serverMainPath, 'utf8');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-v122-6stu-'));
    try {
      const sandboxFile = path.join(tmpDir, 'server-main.cjs');
      fs.writeFileSync(sandboxFile, original, 'utf8');

      // Pass 1
      const pass1 = mod.purifyServerMainContent(fs.readFileSync(sandboxFile, 'utf8'));
      fs.writeFileSync(sandboxFile, pass1.src, 'utf8');
      patchedSrc = pass1.src;

      const requiredKeys = [
        // 6s
        'vibeInstallEpermRename',
        // 6t
        'vibeModelHelpers',
        'vibeQueryMergeModels',
        'vibeDriverEnsureConfig',
        'vibeApplySelectionRelaxModel',
        // 6u
        'shareVirtualProviders',
        'shareVirtualProfiles',
        'shareCredentialDc',
        'shareCredentialSummaryOTt',
        'shareRouterBroadcast',
        'claudeByokClearOAuth',
        'dshBridgeWires',
        'dshBridgeAdapter',
        'mistralBridgeHelpers',
        'f6sW6sImageDetail',
        'bridgeCompactErrKYl',
        'bridgeCompactErrZYl',
        'bridgeCompactErrXJl',
        'bridgeCompactErrDJl',
        'bridgeCompactErrCMt',
        'bridgeCompactErrMYl',
        'nmtXJlSanitize',
        'nmtXJlNonStreamMap',
        'nmtXJlArrayContent',
        'nmtXJlToolIdMapBack',
        'nmt_JlSig',
        'nmt_JlArrayContent',
        'nmt_JlToolIdMapBack',
        'f6sKYlSanitize',
        'f6sKYlMapToolId',
        'f6sIMtArrayContent',
        'f6sIMtToolIdMapBack',
      ];
      for (const key of requiredKeys) {
        expect(['patched', 'already-patched'], `report.${key}`).toContain(pass1.report[key]);
      }

      // Pass 2 idempotency
      const pass2 = mod.purifyServerMainContent(fs.readFileSync(sandboxFile, 'utf8'));
      expect(pass2.changed).toBe(false);
      expect(pass2.src).toBe(pass1.src);

      // Full bundle JS syntax check
      expect(() => new vm.Script(pass1.src, { filename: 'sandbox-server-main-v122.cjs' })).not.toThrow();

      // Ensure server-shim.cjs was never polluted
      const shimSrc = fs.readFileSync(serverShimPath, 'utf8');
      expect(shimSrc).not.toContain('__kitsuneModelShares');
      expect(shimSrc).not.toContain('_kitsuneSanitizeMistralBody');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('6s: liteInstallVibe retries Windows EPERM rename and falls back cleanly to recursive cpSync', async () => {
    expect(patchedSrc.length).toBeGreaterThan(0);
    const fnStart = patchedSrc.indexOf('async function liteInstallVibe(spec, progress, signal) {');
    expect(fnStart).toBeGreaterThan(-1);
    const fnCode = extractBalancedBlock(patchedSrc, fnStart);
    expect(fnCode).toContain('_fs.cpSync(expanded, destination, { recursive: true, force: true })');

    // Extract the exact move block to test both transient EPERM retry and persistent EPERM cpSync fallback!
    const blockStart = fnCode.indexOf('    {\n      let _moved = false, _lastErr = null;');
    expect(blockStart).toBeGreaterThan(-1);
    const blockCode = extractBalancedBlock(fnCode, blockStart);

    const runMoveBlock = async (failRenameCount: number) => {
      let renameAttempts = 0;
      let cpCalled = false;
      let rmCalls = 0;
      const fakeFs = {
        existsSync: () => true,
        rmSync: () => {
          rmCalls += 1;
        },
        renameSync: () => {
          renameAttempts += 1;
          if (renameAttempts <= failRenameCount) {
            const err = new Error('EPERM: operation not permitted') as NodeJS.ErrnoException;
            err.code = 'EPERM';
            throw err;
          }
        },
        cpSync: () => {
          cpCalled = true;
        },
      };
      const fn = vm.runInNewContext(`(async (_fs, expanded, destination, signal) => ${blockCode})`, {
        setTimeout: (cb: () => void) => {
          cb();
          return 0;
        },
      }) as (f: typeof fakeFs, a: string, b: string, s: AbortSignal | undefined) => Promise<void>;
      await fn(fakeFs, '/stage/runtime', '/vibe/3.1.4', undefined);
      return { renameAttempts, cpCalled, rmCalls };
    };

    // Case 1: Transient Windows Defender lock clears on attempt 3
    const transient = await runMoveBlock(2);
    expect(transient.renameAttempts).toBe(3);
    expect(transient.cpCalled).toBe(false);

    // Case 2: Persistent lock across all 12 tries -> falls back to recursive cpSync
    const persistent = await runMoveBlock(20);
    expect(persistent.renameAttempts).toBe(12);
    expect(persistent.cpCalled).toBe(true);
  });

  it('6t: Vibe model helpers merge Mistral /v1/models cleanly, fail safely offline, and register non-native models in config.toml', async () => {
    expect(patchedSrc.length).toBeGreaterThan(0);

    const helperNames = [
      'function liteVibeFormatModelLabel(',
      'function liteVibeReadKeyAndBaseFromEnv(',
      'function liteVibeParseMistralModelsPayload(',
      'async function liteVibeFetchMistralApiModels(',
      'function liteVibeMergeModels(',
      'function liteVibeEnsureModelInConfig(',
    ];
    const codeParts = helperNames.map((sig) => {
      const idx = patchedSrc.indexOf(sig);
      expect(idx, `missing ${sig}`).toBeGreaterThan(-1);
      return extractBalancedBlock(patchedSrc, idx);
    });

    const tmpVibe = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-vibe-6t-'));
    try {
      fs.writeFileSync(path.join(tmpVibe, '.env'), 'MISTRAL_API_KEY=msk-test-6t\n', 'utf8');

      let fetchShouldFail = false;
      const envBox: Record<string, unknown> = {
        require,
        process,
        AbortController,
        setTimeout,
        clearTimeout,
        liteStripWinLongPath: (s: string) => s,
        liteVibeCache: { _nativeIds: new Set(['mistral-large-4-0', 'mistral-medium-latest']) },
        fetch: async () => {
          if (fetchShouldFail) throw new Error('network down');
          return {
            ok: true,
            json: async () => ({
              data: [
                { id: 'deepseek-v4-1-flash-1017', name: 'deepseek-v4-1-flash-1017', max_context_length: 1048576, capabilities: { completion_chat: true } },
                { id: 'zai-glm-5-4', name: 'zai-glm-5-4', max_context_length: 1048576, capabilities: { completion_chat: true } },
                { id: 'zai-glm-5-3', name: 'zai-glm-5-3', max_context_length: 1048576, capabilities: { completion_chat: true } },
                { id: 'zai-glm-5-3-flash', name: 'zai-glm-5-3-flash', max_context_length: 1048576, capabilities: { completion_chat: true } },
                { id: 'codestral-2508', name: 'codestral-2508', max_context_length: 256000, capabilities: { completion_chat: true } },
                { id: 'mistral-small-2603', name: 'mistral-small-2603', max_context_length: 128000, capabilities: { completion_chat: true } },
                { id: 'mistral-small-latest', name: 'mistral-small-2603', capabilities: { completion_chat: true } },
                { id: 'voxtral-mini', name: 'voxtral-mini', capabilities: { completion_chat: true } },
              ],
            }),
          };
        },
      };

      const helpers = vm.runInNewContext(
        `${codeParts.join('\n')}\n({ liteVibeFetchMistralApiModels, liteVibeMergeModels, liteVibeEnsureModelInConfig })`,
        envBox,
      ) as {
        liteVibeFetchMistralApiModels: (env: Record<string, string>) => Promise<Array<{ id: string; label: string }>>;
        liteVibeMergeModels: (a: any[], b: any[]) => Array<{ id: string; label: string }>;
        liteVibeEnsureModelInConfig: (dir: string, modelId: string) => boolean;
      };

      const apiModels = await helpers.liteVibeFetchMistralApiModels({ VIBE_HOME: tmpVibe });
      const merged = helpers.liteVibeMergeModels(
        [
          { id: 'mistral-large-4-0', label: 'Mistral Large 4' },
          { id: 'mistral-medium-latest', label: 'Mistral Medium 3.5' },
        ],
        apiModels,
      );
      const mergedIds = merged.map((m) => m.id);
      expect(mergedIds).toEqual([
        'mistral-large-4-0',
        'mistral-medium-latest',
        'deepseek-v4-1-flash-1017',
        'zai-glm-5-4',
        'zai-glm-5-3',
        'zai-glm-5-3-flash',
        'codestral-2508',
        'mistral-small-2603',
      ]);

      // Offline fail-safe keeps Vibe working cleanly
      fetchShouldFail = true;
      expect(await helpers.liteVibeFetchMistralApiModels({ VIBE_HOME: tmpVibe })).toEqual([]);

      // config.toml registration: skips native model, writes merged model once (idempotent), rejects unsafe ID
      expect(helpers.liteVibeEnsureModelInConfig(tmpVibe, 'mistral-large-4-0')).toBe(false);
      expect(helpers.liteVibeEnsureModelInConfig(tmpVibe, 'bad"\nmodel')).toBe(false);
      expect(helpers.liteVibeEnsureModelInConfig(tmpVibe, 'codestral-2508')).toBe(true);
      expect(helpers.liteVibeEnsureModelInConfig(tmpVibe, 'codestral-2508')).toBe(false); // idempotent!
      const toml = fs.readFileSync(path.join(tmpVibe, 'config.toml'), 'utf8');
      expect(toml).toContain('[[models]]');
      expect(toml).toContain('name = "codestral-2508"');
      expect(toml).toContain('provider = "mistral"');
      expect(toml).toContain('alias = "codestral-2508"');
    } finally {
      fs.rmSync(tmpVibe, { recursive: true, force: true });
    }
  });

  it('6u: Hi/Js/ji/Pl/dc/oTt serve virtual shares, $8s clears CLAUDE_CODE_OAUTH_TOKEN, and w9l bridges DSH', async () => {
    expect(patchedSrc.length).toBeGreaterThan(0);

    const hiCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function Hi(){'));
    const jsCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function Js(a10){'));
    const jiCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function ji(){'));
    const plCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function Pl(b10){'));
    const dcCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('async function dc(b10,c10={}){'));
    const ottCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function oTt(a10){'));
    const authCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function $8s(a10,b10="unknown"){'));
    const w9lStart = patchedSrc.indexOf('w9l=async(a10,b10,c10,d10)=>{');
    expect(w9lStart).toBeGreaterThan(-1);
    const w9lCode = extractBalancedBlock(patchedSrc, w9lStart);

    const fakeGlobal: Record<string, unknown> = {
      __kitsuneModelShares: {
        providers: [
          {
            id: 'share:vibe-1',
            kind: 'openai-compatible',
            name: '来自 Vibe',
            baseURL: 'https://api.mistral.ai/v1',
            origin: 'account-share',
            credential: { source: 'account-share', accountId: 'vibe-1', agent: 'vibe' },
            createdAt: '2026-12-08T00:00:00Z',
          },
        ],
        profiles: [
          {
            id: 'share:vibe-1:zai-glm-5-4',
            name: 'GLM-5.4',
            providerId: 'share:vibe-1',
            modelId: 'zai-glm-5-4',
            agents: ['claude', 'codex'],
            createdAt: '2026-12-08T00:00:00Z',
          },
        ],
      },
      __kitsuneResolveShareCredential: (id: string) => (id === 'vibe-1' ? 'live-mistral-secret' : null),
    };

    const env = vm.runInNewContext(
      `${hiCode}\n${jsCode}\n${jiCode}\n${plCode}\n${dcCode}\n${ottCode}\n${authCode}\nconst ${w9lCode};\n({ Hi, Js, ji, Pl, dc, oTt, $8s, w9l })`,
      {
        globalThis: fakeGlobal,
        process,
        Dc: () => ({ providers: {}, profiles: {} }),
        iFl: () => [],
        pie: () => null,
        MSe: () => null,
        rFl: () => null,
        jUs: () => null,
        KUs: () => null,
        lTt: async () => null,
        CLl: () => false,
        ILl: async () => ({ stdout: '' }),
        Im: () => false,
        Og: () => null,
        eTt: () => '',
        hUs: (e: unknown) => String(e),
        bb: () => true,
        Yy: { env: {}, argvAppend: [], detail: '' },
        oMt: (p: any) => p.kind === 'anthropic',
        aMt: () => 'chat',
        NMt: async () => 55123,
        UMt: async () => 55124,
        LV: () => '',
        N0e: (a: string, s: string) => `${a}-${s}`,
        Om: (p: any) => p.baseURL,
        VF: (p: any) => p.baseURL,
      },
    ) as any;

    expect(env.Hi()).toHaveLength(1);
    expect(env.Js('share:vibe-1')?.name).toBe('来自 Vibe');
    expect(env.ji()).toHaveLength(1);
    expect(env.Pl('share:vibe-1:zai-glm-5-4')?.agents).toEqual(['claude', 'codex']);
    expect(await env.dc({ source: 'account-share', accountId: 'vibe-1' })).toBe('live-mistral-secret');
    await expect(env.dc({ source: 'account-share', accountId: 'missing' })).rejects.toThrow(/unavailable/i);
    expect(env.oTt({ source: 'account-share', accountId: 'vibe-1' })).toBe('shared:vibe-1');

    // Claude BYOK $8s always clears CLAUDE_CODE_OAUTH_TOKEN
    expect(env.$8s('tok-1')).toEqual({
      ANTHROPIC_AUTH_TOKEN: 'tok-1',
      ANTHROPIC_API_KEY: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
    });
    expect(env.$8s('tok-2', 'x-api-key')).toEqual({
      ANTHROPIC_API_KEY: 'tok-2',
      ANTHROPIC_AUTH_TOKEN: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
    });

    // DSH BYOK adapter routes OpenAI-compatible provider through NMt bridge!
    const dshRes = await env.w9l(
      { name: '来自 Vibe', kind: 'openai-compatible', baseURL: 'https://api.mistral.ai/v1' },
      { modelId: 'zai-glm-5-4' },
      { value: 'live-mistral-secret', direct: async (u: string) => u, bridgeToken: () => 'btok1' },
      { sessionId: 'sess1' },
    );
    expect(dshRes.env.DEEPSEEK_BASE_URL).toBe('http://127.0.0.1:55123/u/btok1/s/dsh-sess1');
    expect(dshRes.env.DEEPSEEK_API_KEY).toBe('live-mistral-secret');
    expect(dshRes.modelOverride).toBe('zai-glm-5-4');
  });

  it('6u: Mistral bridge fixes handle array delta.content (text+thinking), strip stream_options/invalid reasoning_effort, and deterministically map 9-char tool_call_id in BOTH NMt and F6s', () => {
    expect(patchedSrc.length).toBeGreaterThan(0);

    const isMistralCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function _kitsuneIsMistralUrl('));
    const extractPartsCode = extractBalancedBlock(
      patchedSrc,
      patchedSrc.indexOf('function _kitsuneExtractContentParts('),
    );
    const toolIdCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function _kitsuneMistralToolId('));
    const sanitizeCode = extractBalancedBlock(
      patchedSrc,
      patchedSrc.indexOf('function _kitsuneSanitizeMistralBody('),
    );
    const _jlCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function _Jl(b10,f10,g4=()=>{},_mMap=null){'));
    const d0eCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('D0e=class{'));
    const imtCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('IMt=class{'));

    const helpers = vm.runInNewContext(
      `${isMistralCode}\n${extractPartsCode}\n${toolIdCode}\n${sanitizeCode}\nlet ${d0eCode};\nlet ${imtCode};\n${_jlCode}\n({ _kitsuneIsMistralUrl, _kitsuneExtractContentParts, _kitsuneSanitizeMistralBody, IMt, _Jl })`,
      {
        require,
        URL,
        d8s: (m: any) => m?.reasoning_content || '',
        $Yl: (a: string, b: string) => (a ? (b === a ? a : b.startsWith(a) ? b : a + b) : b),
        T6s: (t: string) => ({ reasoning: '', content: t }),
        DMt: (p: string) => `${p}_gen`,
        h8s: (r: string) => (r === 'tool_calls' ? 'tool_use' : 'end_turn'),
        p8s: () => ({ input_tokens: 10, output_tokens: 5 }),
        AG: class {
          push(s: string) {
            return { reasoning: '', content: s };
          }
          flush() {
            return { reasoning: '', content: '' };
          }
        },
        HYl: (s: string) => s,
      },
    ) as any;

    // 1. Array delta.content extraction (Mistral reasoning models)
    const parts = helpers._kitsuneExtractContentParts([
      {
        type: 'thinking',
        thinking: [{ type: 'text', text: 'First think step. ' }, { type: 'text', text: 'Second step.' }],
      },
      { type: 'text', text: 'Visible answer!' },
    ]);
    expect(parts).toEqual({
      reasoning: 'First think step. Second step.',
      text: 'Visible answer!',
    });

    // 2. Request sanitization for mistral.ai vs non-mistral.ai
    const nonMistralBody: any = {
      model: 'gpt-5',
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: 'assistant', content: null, tool_calls: [{ id: 'toolu_01KEEPME', type: 'function', function: { name: 'f', arguments: '{}' } }] },
      ],
    };
    expect(
      helpers._kitsuneSanitizeMistralBody('https://api.openai.com/v1/chat/completions', nonMistralBody),
    ).toBeNull();
    expect(nonMistralBody.stream_options).toEqual({ include_usage: true });
    expect(nonMistralBody.messages[0].tool_calls[0].id).toBe('toolu_01KEEPME');

    const claudeToolId = 'toolu_01ABCXYZ9876543210';
    const codexToolId = 'call_codex_long_id_42';
    const valid9CharId = 'aB3xY9zQ1';
    const mistralBody: any = {
      model: 'zai-glm-5-3',
      stream: true,
      stream_options: { include_usage: true },
      seed: 42,
      user: 'u1',
      reasoning_effort: 'medium', // GLM-5.3 takes low/high/max -> must normalize to high!
      messages: [
        {
          role: 'assistant',
          content: null,
          reasoning_content: 'should be stripped on mistral',
          tool_calls: [
            { id: claudeToolId, type: 'function', function: { name: 'read_file', arguments: '{}' } },
            { id: codexToolId, type: 'function', function: { name: 'grep', arguments: '{}' } },
            { id: valid9CharId, type: 'function', function: { name: 'ls', arguments: '{}' } },
          ],
        },
        { role: 'tool', tool_call_id: claudeToolId, content: [{ type: 'text', text: 'ok', cache_control: { type: 'ephemeral' } }] },
        { role: 'tool', tool_call_id: codexToolId, content: 'ok2' },
        { role: 'tool', tool_call_id: valid9CharId, content: 'ok3' },
      ],
    };

    const idMap = helpers._kitsuneSanitizeMistralBody('https://api.mistral.ai/v1/chat/completions', mistralBody);
    expect(idMap).not.toBeNull();
    expect(mistralBody.stream_options).toBeUndefined();
    expect(mistralBody.seed).toBeUndefined();
    expect(mistralBody.user).toBeUndefined();
    expect(mistralBody.reasoning_effort).toBe('high');
    expect(mistralBody.messages[0].reasoning_content).toBeUndefined();
    expect(mistralBody.messages[1].content[0].cache_control).toBeUndefined();

    const mappedClaudeId = mistralBody.messages[0].tool_calls[0].id;
    const mappedCodexId = mistralBody.messages[0].tool_calls[1].id;
    const mappedValidId = mistralBody.messages[0].tool_calls[2].id;
    expect(mappedClaudeId).toMatch(/^[A-Za-z0-9]{9}$/);
    expect(mappedCodexId).toMatch(/^[A-Za-z0-9]{9}$/);
    expect(mappedClaudeId).not.toBe(mappedCodexId);
    expect(mappedValidId).toBe(valid9CharId);
    // Matching tool results carry the EXACT same deterministic 9-char IDs!
    expect(mistralBody.messages[1].tool_call_id).toBe(mappedClaudeId);
    expect(mistralBody.messages[2].tool_call_id).toBe(mappedCodexId);
    expect(mistralBody.messages[3].tool_call_id).toBe(valid9CharId);
    // Reverse mapping restores original IDs!
    expect(idMap.shortToOrig.get(mappedClaudeId)).toBe(claudeToolId);
    expect(idMap.shortToOrig.get(mappedCodexId)).toBe(codexToolId);

    // Non-reasoning Mistral model strips reasoning_effort completely!
    const large2512Body: any = { model: 'mistral-large-2512', reasoning_effort: 'high', messages: [] };
    helpers._kitsuneSanitizeMistralBody('https://api.mistral.ai/v1/chat/completions', large2512Body);
    expect(large2512Body.reasoning_effort).toBeUndefined();

    // 3. F6s IMt (Responses bridge) extracts Mistral array delta.content & maps back tool_call_id cleanly across chunks!
    const imt = new helpers.IMt('zai-glm-5-3', {
      mapToolId: (id: string) => idMap.shortToOrig.get(id) || id,
    });
    const ev1 = imt.push(
      'data: ' +
        JSON.stringify({
          choices: [
            {
              delta: {
                content: [
                  { type: 'thinking', thinking: [{ type: 'text', text: 'Plan A' }] },
                  { type: 'text', text: 'Answer B' },
                ],
              },
            },
          ],
        }) +
        '\n\n',
    );
    expect(ev1.some((e: any) => e.type === 'response.reasoning_summary_text.delta' && e.data.delta === 'Plan A')).toBe(
      true,
    );
    expect(ev1.some((e: any) => e.type === 'response.output_text.delta' && e.data.delta === 'Answer B')).toBe(true);

    // Multi-chunk streamed tool call with mapped 9-char ID stays in ONE single slot and restores original call_id!
    const ev2 = imt.push(
      'data: ' +
        JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [{ index: 0, id: mappedCodexId, function: { name: 'grep', arguments: '{"q":' } }],
              },
            },
          ],
        }) +
        '\n\n' +
        'data: ' +
        JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [{ index: 0, id: mappedCodexId, function: { arguments: '"hi"}' } }],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }) +
        '\n\n',
    );
    const addedTools = ev2.filter(
      (e: any) => e.type === 'response.output_item.added' && e.data.item?.type === 'function_call',
    );
    expect(addedTools).toHaveLength(1);
    expect(addedTools[0].data.item.call_id).toBe(codexToolId);
    expect(imt.tools.slots).toHaveLength(1);
    expect(imt.tools.slots[0].id).toBe(codexToolId);
    expect(imt.tools.slots[0].args).toBe('{"q":"hi"}');

    // 4. NMt _Jl (Anthropic non-streaming) extracts Mistral array message.content & maps back tool_call_id!
    let capturedReasoning = '';
    const anthResp = helpers._Jl(
      {
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              content: [
                { type: 'thinking', thinking: [{ type: 'text', text: 'Reason X' }] },
                { type: 'text', text: 'Text Y' },
              ],
              tool_calls: [{ id: mappedClaudeId, function: { name: 'read_file', arguments: '{"p":"a"}' } }],
            },
          },
        ],
      },
      'zai-glm-5-3',
      (r: string) => {
        capturedReasoning += r;
      },
      idMap,
    );
    expect(capturedReasoning).toBe('Reason X');
    expect(anthResp.content).toEqual([
      { type: 'text', text: 'Text Y' },
      { type: 'tool_use', id: claudeToolId, name: 'read_file', input: { p: 'a' } },
    ]);

    // 5. NMt xJl (Anthropic streaming) extracts Mistral array delta.content & maps back tool_use IDs!
    const xjlCode = extractBalancedBlock(
      patchedSrc,
      patchedSrc.indexOf('async function xJl(b10,c10,k5,v10,D2,H10){'),
    );
    const sseChunks: string[] = [];
    const sseRes = {
      headersSent: false,
      writeHead: () => {},
      flushHeaders: () => {},
      write: (chunk: string) => {
        sseChunks.push(chunk);
      },
      end: () => {},
    };
    let capturedUpstreamBody: any = null;
    const xjlReasoning: string[] = [];
    const encoder = new TextEncoder();
    const ssePayload =
      'data: ' +
      JSON.stringify({
        choices: [
          {
            delta: {
              content: [
                { type: 'thinking', thinking: [{ type: 'text', text: 'StreamThink' }] },
                { type: 'text', text: 'StreamText' },
              ],
            },
          },
        ],
      }) +
      '\n\n' +
      'data: ' +
      JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, id: mappedClaudeId, function: { name: 'read_file', arguments: '{"a":1}' } }],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 8 },
      }) +
      '\n\ndata: [DONE]\n\n';

    const { xJl } = vm.runInNewContext(
      `${isMistralCode}\n${extractPartsCode}\n${toolIdCode}\n${sanitizeCode}\nlet ${d0eCode};\n${xjlCode}\n({ xJl })`,
      {
        require,
        URL,
        TextDecoder,
        YF: (_k: unknown, body: unknown) => body,
        i8s: (req: any) => ({
          model: req.model,
          stream: true,
          stream_options: { include_usage: true },
          messages: [
            {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: claudeToolId, type: 'function', function: { name: 'read_file', arguments: '{}' } }],
            },
            { role: 'tool', tool_call_id: claudeToolId, content: 'done' },
          ],
        }),
        e8s: () => undefined,
        U0e: () => {},
        R6e: () => {},
        SJl: (k: string) => `${k}/chat/completions`,
        EJl: (_k: string, _m: string, h: any) => h,
        w6e: () => ({}),
        RMt: () => '',
        MMt: () => false,
        xMt: () => (r: string) => xjlReasoning.push(r),
        DMt: (p: string) => `${p}_1`,
        d8s: () => '',
        h8s: (r: string) => (r === 'tool_calls' ? 'tool_use' : 'end_turn'),
        p8s: () => ({ input_tokens: 12, output_tokens: 8 }),
        Q0e: (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? n : 0),
        OMt: () => {},
        CMt: () => {},
        $0e: (e: unknown) => String(e),
        $Yl: (a: string, b: string) => (a ? (b === a ? a : b.startsWith(a) ? b : a + b) : b),
        AG: class {
          push(s: string) {
            return { reasoning: '', content: s };
          }
          flush() {
            return { reasoning: '', content: '' };
          }
        },
        we: async (_url: string, init: any) => {
          capturedUpstreamBody = JSON.parse(init.body);
          let sent = false;
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            body: {
              getReader: () => ({
                read: async () => {
                  if (sent) return { done: true, value: undefined };
                  sent = true;
                  return { done: false, value: encoder.encode(ssePayload) };
                },
              }),
            },
          };
        },
      },
    ) as { xJl: (...args: any[]) => Promise<void> };

    return xJl(
      { headers: {} },
      sseRes,
      'https://api.mistral.ai/v1',
      { model: 'zai-glm-5-3', stream: true, messages: [] },
      { agent: 'claude', sessionId: 's1' },
      'msk-key',
    ).then(() => {
      expect(capturedUpstreamBody.stream_options).toBeUndefined();
      expect(capturedUpstreamBody.messages[0].tool_calls[0].id).toBe(mappedClaudeId);
      expect(capturedUpstreamBody.messages[1].tool_call_id).toBe(mappedClaudeId);
      expect(xjlReasoning).toContain('StreamThink');
      const joinedSse = sseChunks.join('');
      expect(joinedSse).toContain('"text":"StreamText"');
      expect(joinedSse).toContain(`"id":"${claudeToolId}"`);
      expect(joinedSse).toContain('"stop_reason":"tool_use"');
    });
  });

  it('6u: m3s exposes virtual share profiles strictly to their per-agent permitted target agents', () => {
    expect(patchedSrc.length).toBeGreaterThan(0);
    const hiCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function Hi(){'));
    const jsCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function Js(a10){'));
    const jiCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function ji(){'));
    const plCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function Pl(b10){'));
    const axCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function Ax(a10){'));
    const m3sCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function m3s(b10){'));

    const fakeGlobal: Record<string, unknown> = {
      __kitsuneModelShares: {
        providers: [
          {
            id: 'share:vibe-1',
            kind: 'openai-compatible',
            name: '来自 Vibe',
            baseURL: 'https://api.mistral.ai/v1',
            origin: 'account-share',
            credential: { source: 'account-share', accountId: 'vibe-1', agent: 'vibe' },
            wire: { chatCompletions: 'present', responses: 'absent', anthropicMessages: 'absent' },
            createdAt: '2026-12-08T00:00:00Z',
          },
        ],
        profiles: [
          {
            id: 'share:vibe-1:deepseek-v4-1-flash-1017',
            name: 'DeepSeek V4.1 Flash',
            providerId: 'share:vibe-1',
            modelId: 'deepseek-v4-1-flash-1017',
            agents: ['claude'],
            contextWindow: 1048576,
            createdAt: '2026-12-08T00:00:00Z',
          },
          {
            id: 'share:vibe-1:codestral-2508',
            name: 'Codestral 2508',
            providerId: 'share:vibe-1',
            modelId: 'codestral-2508',
            agents: ['codex'],
            contextWindow: 256000,
            createdAt: '2026-12-08T00:00:00Z',
          },
        ],
      },
    };

    const { m3s } = vm.runInNewContext(
      `${hiCode}\n${jsCode}\n${jiCode}\n${plCode}\n${axCode}\n${m3sCode}\n({ m3s })`,
      {
        globalThis: fakeGlobal,
        Dc: () => ({ providers: {}, profiles: {} }),
        iFl: () => [],
        pie: () => null,
        MSe: () => null,
        rFl: () => null,
        jUs: () => null,
        KUs: () => null,
        ISe: (p: any) => p,
        uzn: () => true,
        YH: () => {},
        OSe: () => {},
        BSe: () => false,
        bb: (agent: string) => agent !== 'gemini',
        wzn: (prof: any, agent: string) => !Array.isArray(prof.agents) || prof.agents.includes(agent),
        jSe: () => null,
        UI: (id: string) => `profile:${id}`,
        bzn: (p: any) => p.name || p.modelId,
        Kg: (p: any) => p.contextWindow ?? null,
      },
    ) as { m3s: (agent: string) => Array<Record<string, unknown>> };

    const claudeModels = m3s('claude');
    expect(claudeModels).toEqual([
      {
        id: 'profile:share:vibe-1:deepseek-v4-1-flash-1017',
        label: 'DeepSeek V4.1 Flash',
        providerName: '来自 Vibe',
        providerId: 'share:vibe-1',
        providerOrigin: 'account-share',
        contextWindow: 1048576,
      },
    ]);

    const codexModels = m3s('codex');
    expect(codexModels).toEqual([
      {
        id: 'profile:share:vibe-1:codestral-2508',
        label: 'Codestral 2508',
        providerName: '来自 Vibe',
        providerId: 'share:vibe-1',
        providerOrigin: 'account-share',
        contextWindow: 256000,
      },
    ]);

    expect(m3s('antigravity')).toEqual([]);
  });

  it('Section 6v: patches ykt to safely move existing agy binary aside before Antigravity upgrade with rollback', async () => {
    const modPath = '../scripts/purify-server.mjs';
    const { purifyServerMainContent } = (await import(modPath)) as {
      purifyServerMainContent: (
        src: string,
        ver: string,
      ) => { src: string; changed: boolean; report: Record<string, unknown> };
    };
    const raw = fs.readFileSync(serverMainPath, 'utf8');
    const pass1 = purifyServerMainContent(raw, '1.2.2');
    expect(['patched', 'already-patched']).toContain(pass1.report.agyUpgradeRenameAside);
    expect(pass1.src).toContain('moved existing "+_base+" aside for clean upgrade');
    expect(pass1.src).toContain('if(b10["id"]==="antigravity")');

    const pass2 = purifyServerMainContent(pass1.src, '1.2.2');
    expect(pass2.changed).toBe(false);
    expect(pass2.report.agyUpgradeRenameAside).toBe('already-patched');
  });

  it('6u-2/6u-3: w6s normalizes image_url detail, _kitsuneSanitizeMistralBody hardens multimodal/schema traps, and _kitsuneCompactErrorText compacts 1.2MB base64 422 logs', () => {
    expect(patchedSrc.length).toBeGreaterThan(0);

    // 1. w6s image_url.detail normalization (Responses -> Chat Completions for ALL upstreams)
    const xYlCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function xYl(a10){'));
    const _YlCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function _Yl(a10){'));
    const w6sCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function w6s(a10){'));
    const { w6s } = vm.runInNewContext(`${xYlCode}\n${_YlCode}\n${w6sCode}\n({ w6s })`, {}) as {
      w6s: (part: Record<string, unknown>) => any;
    };

    const sampleUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
    expect(w6s({ type: 'input_image', image_url: sampleUrl, detail: 'original' })).toEqual({
      type: 'image_url',
      image_url: { url: sampleUrl, detail: 'high' },
    });
    expect(w6s({ type: 'input_image', image_url: sampleUrl, detail: ' ORIGINAL ' })).toEqual({
      type: 'image_url',
      image_url: { url: sampleUrl, detail: 'high' },
    });
    expect(w6s({ type: 'input_image', image_url: sampleUrl, detail: 'low' })).toEqual({
      type: 'image_url',
      image_url: { url: sampleUrl, detail: 'low' },
    });
    expect(w6s({ type: 'input_image', image_url: sampleUrl, detail: 'Auto' })).toEqual({
      type: 'image_url',
      image_url: { url: sampleUrl, detail: 'auto' },
    });
    expect(w6s({ type: 'input_image', image_url: sampleUrl, detail: 'HIGH' })).toEqual({
      type: 'image_url',
      image_url: { url: sampleUrl, detail: 'high' },
    });
    const unknownDetail = w6s({ type: 'input_image', image_url: sampleUrl, detail: 'ultra' });
    expect(unknownDetail).toEqual({ type: 'image_url', image_url: { url: sampleUrl } });
    expect('detail' in unknownDetail.image_url).toBe(false);

    const noDetail = w6s({ type: 'input_image', image_url: sampleUrl });
    expect(noDetail).toEqual({ type: 'image_url', image_url: { url: sampleUrl } });
    expect('detail' in noDetail.image_url).toBe(false);

    // Nested image_url.detail when type === "image_url" (or empty top-level detail)
    expect(w6s({ type: 'image_url', image_url: { url: sampleUrl, detail: 'original' } })).toEqual({
      type: 'image_url',
      image_url: { url: sampleUrl, detail: 'high' },
    });
    expect(w6s({ type: 'image_url', detail: '  ', image_url: { url: sampleUrl, detail: 'low' } })).toEqual({
      type: 'image_url',
      image_url: { url: sampleUrl, detail: 'low' },
    });
    expect(w6s({ type: 'image_url', image_url: { url: sampleUrl, detail: 'bogus' } })).toEqual({
      type: 'image_url',
      image_url: { url: sampleUrl },
    });

    // 2. Upgraded _kitsuneSanitizeMistralBody (strictly self-contained with only the 4 named helpers)
    const isMistralCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function _kitsuneIsMistralUrl('));
    const extractPartsCode = extractBalancedBlock(
      patchedSrc,
      patchedSrc.indexOf('function _kitsuneExtractContentParts('),
    );
    const toolIdCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function _kitsuneMistralToolId('));
    const sanitizeCode = extractBalancedBlock(
      patchedSrc,
      patchedSrc.indexOf('function _kitsuneSanitizeMistralBody('),
    );
    const compactCode = extractBalancedBlock(
      patchedSrc,
      patchedSrc.indexOf('function _kitsuneCompactErrorText('),
    );

    const { _kitsuneSanitizeMistralBody } = vm.runInNewContext(
      `${isMistralCode}\n${extractPartsCode}\n${toolIdCode}\n${sanitizeCode}\n({ _kitsuneSanitizeMistralBody })`,
      { require, URL },
    ) as { _kitsuneSanitizeMistralBody: (url: string, body: any) => any };

    const audioPartObj: any = {
      type: 'input_audio',
      input_audio: { data: 'UklGRiQAAABXQVZF', format: 'wav' },
      cache_control: { type: 'ephemeral' },
    };
    const emptyAudioPartObj: any = {
      type: 'input_audio',
      input_audio: { data: '', format: 'mp3' },
    };
    const body: any = {
      model: 'deepseek-v4-1-flash-1017',
      response_format: {
        type: 'json_schema',
        name: 'review_result',
        schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
        strict: true,
        description: 'Structured review payload',
      },
      messages: [
        {
          role: 'user',
          cache_control: { type: 'ephemeral' },
          content: [
            { type: 'text', text: 'Inspect these', cache_control: { type: 'ephemeral' } },
            { type: 'image_url', image_url: { url: sampleUrl, detail: 'original', extra_key: 123, foo: 'bar' } },
            { type: 'image_url', image_url: { url: sampleUrl, detail: 'ultra', unexpected: true } },
            { type: 'image_url', image_url: { url: sampleUrl, detail: 'low' } },
            { type: 'image_url', image_url: sampleUrl }, // plain string image_url left untouched
            audioPartObj,
            emptyAudioPartObj,
          ],
        },
        {
          // thinking-only assistant turn: content:null + empty tool_calls:[] -> tool_calls deleted, content -> ""
          role: 'assistant',
          content: null,
          tool_calls: [],
        },
        {
          // assistant with tool_calls and empty string content -> content becomes null
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'call_long_123456', type: 'function', function: { name: 'view_image', arguments: '{}' } }],
        },
        {
          // assistant with tool_calls and empty array content -> content becomes null
          role: 'assistant',
          content: [],
          tool_calls: [{ id: 'call_long_654321', type: 'function', function: { name: 'grep', arguments: '{}' } }],
        },
        {
          // assistant with tool_calls and non-empty text -> content preserved
          role: 'assistant',
          content: 'Running search...',
          tool_calls: [{ id: 'call_long_999999', type: 'function', function: { name: 'ls', arguments: '{}' } }],
        },
        {
          // tool with content:null -> ""
          role: 'tool',
          tool_call_id: 'call_long_123456',
          content: null,
        },
        {
          // tool with array content -> array preserved (NOT collapsed to string!)
          role: 'tool',
          tool_call_id: 'call_long_654321',
          content: [{ type: 'text', text: 'array kept', cache_control: { type: 'ephemeral' } }],
        },
        {
          // user with empty content array -> ""
          role: 'user',
          content: [],
        },
      ],
    };

    const map = _kitsuneSanitizeMistralBody('https://api.mistral.ai/v1/chat/completions', body);
    expect(map).not.toBeNull();

    // Flat response_format.json_schema wrapped cleanly
    expect(body.response_format).toEqual({
      type: 'json_schema',
      json_schema: {
        name: 'review_result',
        schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
        strict: true,
        description: 'Structured review payload',
      },
    });

    // Already-nested response_format is preserved unchanged
    const nestedBody: any = {
      model: 'mistral-large-4',
      response_format: { type: 'json_schema', json_schema: { name: 'already', schema: { type: 'string' } } },
      messages: [],
    };
    _kitsuneSanitizeMistralBody('https://api.mistral.ai/v1/chat/completions', nestedBody);
    expect(nestedBody.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'already', schema: { type: 'string' } },
    });

    // Flat response_format without name defaults to "response"
    const defaultNameBody: any = {
      model: 'mistral-large-4',
      response_format: { type: 'json_schema', schema: { type: 'object' } },
      messages: [],
    };
    _kitsuneSanitizeMistralBody('https://api.mistral.ai/v1/chat/completions', defaultNameBody);
    expect(defaultNameBody.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'response', schema: { type: 'object' } },
    });

    // Message 0: cache_control stripped, image_url normalized & extra keys stripped, input_audio rewritten
    expect(body.messages[0].cache_control).toBeUndefined();
    expect(body.messages[0].content[0].cache_control).toBeUndefined();
    expect(body.messages[0].content[1]).toEqual({ type: 'image_url', image_url: { url: sampleUrl, detail: 'high' } });
    expect(body.messages[0].content[2]).toEqual({ type: 'image_url', image_url: { url: sampleUrl } });
    expect(body.messages[0].content[3]).toEqual({ type: 'image_url', image_url: { url: sampleUrl, detail: 'low' } });
    expect(body.messages[0].content[4]).toEqual({ type: 'image_url', image_url: sampleUrl });
    expect(body.messages[0].content[5]).toEqual({ type: 'input_audio', input_audio: 'UklGRiQAAABXQVZF' });
    expect(body.messages[0].content[6]).toEqual({ type: 'text', text: '[audio omitted]' });
    expect(emptyAudioPartObj).toEqual({ type: 'text', text: '[audio omitted]' }); // mutated in-place!

    // Message 1: empty tool_calls deleted & assistant content:null -> ""
    expect('tool_calls' in body.messages[1]).toBe(false);
    expect(body.messages[1].content).toBe('');

    // Message 2 & 3: assistant with tool_calls converts "" and [] -> null
    expect(body.messages[2].content).toBeNull();
    expect(body.messages[3].content).toBeNull();

    // Message 4: assistant with tool_calls preserves non-empty string content
    expect(body.messages[4].content).toBe('Running search...');

    // Message 5: tool with null content -> ""
    expect(body.messages[5].content).toBe('');
    // Message 6: tool with array content preserved as array with cache_control stripped
    expect(body.messages[6].content).toEqual([{ type: 'text', text: 'array kept' }]);
    // Message 7: user with empty content array -> ""
    expect(body.messages[7].content).toBe('');

    // 3. _kitsuneCompactErrorText on a simulated 1.2MB Mistral 422 payload + raw base64 audio blob
    const { _kitsuneCompactErrorText } = vm.runInNewContext(
      `${compactCode}\n({ _kitsuneCompactErrorText })`,
      {},
    ) as { _kitsuneCompactErrorText: (raw: unknown, limit?: number) => string };

    const hugePngB64 = 'A'.repeat(1_200_000);
    const mistral422 = JSON.stringify({
      object: 'error',
      message: {
        detail: [
          {
            type: 'string_type',
            loc: ['body', 'messages', 87, 'user', 'content', 'str'],
            msg: 'Input should be a valid string',
            input: [
              { type: 'text', text: '[Returned by the tool calls above]' },
              {
                type: 'image_url',
                image_url: { url: `data:image/png;base64,${hugePngB64}`, detail: 'original' },
              },
            ],
          },
          {
            type: 'literal_error',
            loc: ['body', 'messages', 87, 'user', 'content', 'list[union]', 1, 'image_url', 'image_url', 'object', 'detail'],
            msg: "Input should be 'low', 'auto' or 'high'",
            input: 'original',
            ctx: { expected: "'low', 'auto' or 'high'" },
          },
        ],
      },
      type: 'invalid_request_error',
    });
    expect(mistral422.length).toBeGreaterThan(1_200_000);

    const compacted800 = _kitsuneCompactErrorText(mistral422, 800);
    expect(compacted800.length).toBeLessThanOrEqual(801);
    expect(compacted800).toContain(`data:image/png;base64,<${'data:image/png;base64,'.length + hugePngB64.length}b>`);
    expect(compacted800).toContain('"type":"literal_error"');
    expect(compacted800).toContain("Input should be 'low', 'auto' or 'high'");
    expect(compacted800).not.toContain('A'.repeat(64));

    // Raw base64 blob (>= 256 chars) without data: URI prefix is also compacted
    const rawAudioErr = `{"detail":[{"type":"string_type","input":"${'B'.repeat(4096)}","msg":"bad audio"}]}`;
    const compactedAudio = _kitsuneCompactErrorText(rawAudioErr, 800);
    expect(compactedAudio).toContain(`${'B'.repeat(24)}...<4096 chars>`);
    expect(compactedAudio).toContain('bad audio');

    // 4. Verify CMt and mYl call sites compact base64 AND remain safe when _kitsuneCompactErrorText is absent
    const cmtCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function CMt('));
    const runCmt = (withHelper: boolean) => {
      let written = '';
      const res = {
        writeHead: () => {},
        end: (s: string) => {
          written = s;
        },
      };
      const { CMt } = vm.runInNewContext(`${withHelper ? compactCode + '\n' : ''}${cmtCode}\n({ CMt })`, {
        YYl: [],
        JYl: () => 'invalid_request_error',
      }) as { CMt: (r: any, status: number, headers: any, body: string) => void };
      CMt(res, 422, new Headers(), mistral422);
      return JSON.parse(written);
    };
    const cmtCompact = runCmt(true);
    expect(cmtCompact.error.message).toContain('data:image/png;base64,<');
    expect(cmtCompact.error.message).toContain('literal_error');
    const cmtFallback = runCmt(false);
    expect(cmtFallback.error.message).toContain('upstream 422:');

    const mylCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function mYl('));
    const runMyl = (withHelper: boolean) => {
      const { mYl } = vm.runInNewContext(`${withHelper ? compactCode + '\n' : ''}${mylCode}\n({ mYl })`, {
        o6s: 300,
        QT: (raw: string) => ({ bodyIsJson: true, errorMessage: raw, errorCode: null, errorType: 'invalid_request' }),
        nye: (x: unknown) => x,
        USt: () => 'bad_request',
      }) as { mYl: (status: number, body: string) => { kind: string; detail: string | null } | null };
      return mYl(422, `image failed: data:image/png;base64,${'C'.repeat(2000)} reason=bad_detail`);
    };
    const mylCompact = runMyl(true);
    expect(mylCompact?.detail).toContain('data:image/png;base64,<');
    expect(mylCompact?.detail).toContain('reason=bad_detail');
    const mylFallback = runMyl(false);
    expect(mylFallback?.detail?.length).toBeLessThanOrEqual(301);

    // 5. Verify KYl, zYl, xJl, DJl log compacted strings while keeping raw body passed to BKn/Q6s/CMt
    expect(patchedSrc).toContain(
      'loe("upstream "+K6["status"]+": "+(typeof _kitsuneCompactErrorText=="function"?_kitsuneCompactErrorText(T5,800):T5["slice"](0,300))),q5&&BKn(',
    );
    expect(patchedSrc).toContain(
      'loe("upstream "+A10["status"]+": "+(typeof _kitsuneCompactErrorText=="function"?_kitsuneCompactErrorText(F10,800):F10["slice"](0,300))),k5&&BKn(',
    );
    expect(patchedSrc).toContain(
      'R6e("upstream "+af["status"]+": "+(typeof _kitsuneCompactErrorText=="function"?_kitsuneCompactErrorText(bX,800):bX["slice"](0,300))),af["status"]>=400?CMt(',
    );
    expect(patchedSrc).toContain(
      'j0e("upstream "+X["status"]+": "+(typeof _kitsuneCompactErrorText=="function"?_kitsuneCompactErrorText(as,800):as["slice"](0,300))),X["status"]>=400?CMt(',
    );
  });
});
