import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractPortFromHostHeader,
  isAllowedProxyOrigin,
  maskApiKey,
  mountPluginPanels,
  parseAndValidatePanelManifest,
  resolveDaemonCommand,
  resolvePluginDataDir,
  rewriteProxyLocation,
  sanitizeDaemonLoopbackUrl,
  scrubDaemonEnv,
  stripFrameAncestorsCsp,
  type PluginPanelAtomRunnerLike,
  type PluginPanelHonoAppLike,
  type PluginPanelHostLike,
  type PluginPanelRouteContext,
} from '../server/plugin-panels';
import { mountWorklog } from '../server/worklog';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ============================================================================
// Mock Hono App (Supports GET, POST, and wildcard `all` for Reverse Proxy)
// ============================================================================

interface MockJsonResponse {
  status: number;
  body: any;
}

function createMockApp() {
  const getRoutes = new Map<string, (c: PluginPanelRouteContext) => unknown>();
  const postRoutes = new Map<string, (c: PluginPanelRouteContext) => unknown>();
  const allRoutes: Array<{ pattern: string; handler: (c: PluginPanelRouteContext) => unknown }> = [];

  const app: PluginPanelHonoAppLike = {
    get(routePath, handler) {
      getRoutes.set(routePath, handler);
    },
    post(routePath, handler) {
      postRoutes.set(routePath, handler);
    },
    all(routePath, handler) {
      allRoutes.push({ pattern: routePath, handler });
    },
  };

  async function requestJson(
    method: 'GET' | 'POST',
    url: string,
    rawBody?: string,
    opts: { remoteAddress?: string | null } = {},
  ): Promise<MockJsonResponse> {
    const parsed = new URL(url, 'http://127.0.0.1:4970');
    const handler = method === 'GET' ? getRoutes.get(parsed.pathname) : postRoutes.get(parsed.pathname);
    if (!handler) {
      return { status: 404, body: { ok: false, error: `No route for ${method} ${parsed.pathname}` } };
    }
    let result: MockJsonResponse = { status: 200, body: null };
    const remoteAddress = opts.remoteAddress === undefined ? '127.0.0.1' : opts.remoteAddress;
    const ctx: PluginPanelRouteContext = {
      req: {
        query: (name: string) => parsed.searchParams.get(name) ?? undefined,
        text: async () => rawBody ?? '',
      },
      ...(remoteAddress !== null ? { env: { incoming: { socket: { remoteAddress } } } } : {}),
      json: (data: unknown, status = 200) => {
        result = { status, body: data };
        return result;
      },
    };
    await handler(ctx);
    return result;
  }

  async function requestProxy(
    method: string,
    urlPath: string,
    opts: {
      headers?: Record<string, string>;
      body?: string;
      remoteAddress?: string | null;
      signal?: AbortSignal;
    } = {},
  ): Promise<Response> {
    const fullUrl = urlPath.startsWith('http://') ? urlPath : `http://127.0.0.1:4970${urlPath}`;
    const parsed = new URL(fullUrl);
    const hasRawTraversal = /[\\]|(?:%2e){2}|\/\.\.(?:\/|$)/i.test(urlPath.split(/[?#]/, 1)[0] ?? '');
    const rawPathForMatch = (urlPath.startsWith('http://') ? urlPath.slice(urlPath.indexOf('/', 7)) : urlPath).split(/[?#]/, 1)[0] ?? '';
    const matchPath = hasRawTraversal ? rawPathForMatch : parsed.pathname;
    const matched = allRoutes.find((r) => {
      if (r.pattern.endsWith('/*')) {
        const prefix = r.pattern.slice(0, -2);
        const segs = prefix.split('/').filter(Boolean);
        const actual = matchPath.split('/').filter(Boolean);
        return actual.length > segs.length && actual[0] === segs[0];
      }
      const segs = r.pattern.split('/').filter(Boolean);
      const actual = matchPath.split('/').filter(Boolean);
      return actual.length === segs.length && actual[0] === segs[0];
    });
    if (!matched) {
      return new Response('Route Not Found', { status: 404 });
    }

    const reqHeaders = new Headers(opts.headers ?? {});
    if (!reqHeaders.has('host')) {
      reqHeaders.set('host', parsed.host);
    }
    const rawReq = new Request(fullUrl, {
      method,
      headers: reqHeaders,
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.body !== undefined && method !== 'GET' && method !== 'HEAD' ? { body: opts.body } : {}),
    });

    const ctx: PluginPanelRouteContext = {
      req: {
        query: (name: string) => parsed.searchParams.get(name) ?? undefined,
        text: async () => opts.body ?? '',
        method,
        url: fullUrl,
        raw: hasRawTraversal ? undefined : rawReq,
        header: (name: string) => reqHeaders.get(name) ?? undefined,
        arrayBuffer: async () => new TextEncoder().encode(opts.body ?? '').buffer,
      },
      env: {
        incoming: {
          socket: {
            remoteAddress: opts.remoteAddress === null ? undefined : (opts.remoteAddress ?? '127.0.0.1'),
          },
        },
      },
      json: (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), {
          status,
          headers: { 'content-type': 'application/json' },
        }),
    };

    const res = await matched.handler(ctx);
    return res as Response;
  }

  return { app, requestJson, requestProxy, getRoutes, postRoutes, allRoutes };
}

// ============================================================================
// Realistic In-Memory Mock AtomRunner (Mirrors server-main.cjs Model Layer)
// ============================================================================

interface MockProvider {
  id: string;
  kind: string;
  name: string;
  baseURL: string;
  apiKey: string;
  wireApi?: string;
}

interface MockProfile {
  id: string;
  providerId: string;
  modelId: string;
  name: string;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  agents: string[] | null;
  live?: boolean;
}

function createMockAtomRunner() {
  let seq = 1;
  const providers = new Map<string, MockProvider>();
  const profiles = new Map<string, MockProfile>();
  const calls: Array<{ atom: string; args?: Record<string, unknown> }> = [];
  let failNextTestModel: string | null = null;

  function buildLayerFrame() {
    return {
      type: 'modelLayer',
      providers: [...providers.values()].map((p) => ({
        id: p.id,
        kind: p.kind,
        name: p.name,
        baseURL: p.baseURL,
        wireApi: p.wireApi ?? null,
        credential: {
          source: 'inline',
          summary: 'API Key',
          tail: p.apiKey ? p.apiKey.slice(-4) : null,
        },
      })),
      profiles: [...profiles.values()].map((p) => ({ ...p })),
      activeProfileByAgent: {},
    };
  }

  const runner: PluginPanelAtomRunnerLike = {
    async call(req) {
      calls.push({ atom: req.atom, args: req.args });
      const args = req.args ?? {};
      switch (req.atom) {
        case 'getModelLayer':
          return { ok: true, frames: [buildLayerFrame()] };

        case 'saveProvider': {
          const id = typeof args.id === 'string' && args.id ? args.id : null;
          if (id) {
            const existing = providers.get(id);
            if (!existing) {
              return { ok: true, frames: [{ type: 'error', message: `Provider not found: ${id}` }] };
            }
            // Mirrors server-main.cjs `DSe`: does NOT change `kind` on update
            if (typeof args.name === 'string') existing.name = args.name;
            if (typeof args.baseURL === 'string') existing.baseURL = args.baseURL;
            if (typeof args.apiKey === 'string' && args.apiKey) existing.apiKey = args.apiKey;
            if (typeof args.wireApi === 'string') existing.wireApi = args.wireApi;
            return { ok: true, frames: [buildLayerFrame()] };
          }
          const newId = `prov-${seq++}`;
          providers.set(newId, {
            id: newId,
            kind: String(args.kind ?? 'openai-compatible'),
            name: String(args.name ?? 'Unnamed'),
            baseURL: String(args.baseURL ?? ''),
            apiKey: String(args.apiKey ?? ''),
            ...(typeof args.wireApi === 'string' ? { wireApi: args.wireApi } : {}),
          });
          return { ok: true, frames: [buildLayerFrame()] };
        }

        case 'removeProvider': {
          const id = String(args.id ?? '');
          providers.delete(id);
          for (const [pid, prof] of profiles.entries()) {
            if (prof.providerId === id) profiles.delete(pid);
          }
          return { ok: true, frames: [buildLayerFrame()] };
        }

        case 'saveProfile': {
          const id = typeof args.id === 'string' && args.id ? args.id : null;
          if (id) {
            const existing = profiles.get(id);
            if (!existing) {
              return { ok: true, frames: [{ type: 'error', message: `Profile not found: ${id}` }] };
            }
            if (typeof args.name === 'string') existing.name = args.name;
            if (typeof args.modelId === 'string') existing.modelId = args.modelId;
            if (args.contextWindow !== undefined) existing.contextWindow = args.contextWindow as number | null;
            if (args.maxOutputTokens !== undefined) existing.maxOutputTokens = args.maxOutputTokens as number | null;
            if (args.agents !== undefined) existing.agents = args.agents as string[] | null;
            return { ok: true, frames: [buildLayerFrame()] };
          }
          // Enforce Kitsune's 50 non-live profile cap (matching server-main.cjs `bx()`)
          const nonLiveCount = [...profiles.values()].filter((p) => !p.live).length;
          if (nonLiveCount >= 50) {
            return { ok: true, frames: [{ type: 'error', message: 'Maximum 50 model profiles reached' }] };
          }
          const newId = `prof-${seq++}`;
          profiles.set(newId, {
            id: newId,
            providerId: String(args.providerId ?? ''),
            modelId: String(args.modelId ?? ''),
            name: String(args.name ?? args.modelId ?? ''),
            contextWindow: typeof args.contextWindow === 'number' ? args.contextWindow : null,
            maxOutputTokens: typeof args.maxOutputTokens === 'number' ? args.maxOutputTokens : null,
            agents: Array.isArray(args.agents) ? args.agents.map(String) : null,
          });
          return { ok: true, frames: [buildLayerFrame()] };
        }

        case 'removeProfiles': {
          const ids = Array.isArray(args.ids) ? args.ids.map(String) : [];
          for (const id of ids) profiles.delete(id);
          return { ok: true, frames: [buildLayerFrame()] };
        }

        case 'validateProvider':
          return {
            ok: true,
            frames: [{ type: 'providerValidation', id: args.id, validation: { ok: true }, models: [] }],
          };

        case 'testModel': {
          const providerId = String(args.providerId ?? '');
          const modelId = String(args.modelId ?? '');
          if (failNextTestModel) {
            const msg = failNextTestModel;
            failNextTestModel = null;
            return {
              ok: true,
              frames: [{ type: 'modelTest', providerId, modelId, ok: false, latencyMs: 55, error: msg }],
            };
          }
          const prov = providers.get(providerId);
          if (!prov) {
            return {
              ok: true,
              frames: [{ type: 'modelTest', providerId, modelId, ok: false, latencyMs: 1, error: 'Provider not found' }],
            };
          }
          return {
            ok: true,
            frames: [
              {
                type: 'modelTest',
                providerId,
                modelId,
                ok: true,
                latencyMs: 123,
                reply: `OK from ${prov.name} (${modelId})`,
              },
            ],
          };
        }

        default:
          return { ok: false, error: `Unknown mock atom: ${req.atom}` };
      }
    },
  };

  function seedNonManagedProfiles(count: number) {
    const extProvId = 'user-ext-prov';
    if (!providers.has(extProvId)) {
      providers.set(extProvId, {
        id: extProvId,
        kind: 'openai-compatible',
        name: 'User Custom',
        baseURL: 'https://example.invalid/v1',
        apiKey: 'sk-user-1234',
      });
    }
    for (let i = 0; i < count; i += 1) {
      const id = `user-prof-${i + 1}`;
      profiles.set(id, {
        id,
        providerId: extProvId,
        modelId: `user-model-${i + 1}`,
        name: `User Model ${i + 1}`,
        contextWindow: 128000,
        maxOutputTokens: 4096,
        agents: null,
      });
    }
  }

  return {
    runner,
    providers,
    profiles,
    calls,
    seedNonManagedProfiles,
    setFailNextTestModel: (msg: string | null) => {
      failNextTestModel = msg;
    },
  };
}

// ============================================================================
// Controllable Mock Loopback Daemon HTTP Server
// ============================================================================

interface MockDaemonOptions {
  apiKey?: string;
  internalToken?: string;
  disableModelCatalogEndpoint?: boolean;
}

async function startMockDaemonServer(opts: MockDaemonOptions = {}) {
  const apiKey = opts.apiKey ?? 'wtq_1234567890abcdef1234567890abcdefwxyz';
  const internalToken = opts.internalToken ?? crypto.randomBytes(16).toString('hex');
  const receivedRequests: Array<{
    method: string;
    url: string;
    headers: http.IncomingHttpHeaders;
    body: string;
  }> = [];
  let shutdownCalled = false;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      receivedRequests.push({
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        body: bodyStr,
      });

      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      const port = (server.address() as { port: number }).port;

      if (parsed.pathname === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            ready: true,
            version: '1.5.0',
            port,
            baseUrl: `http://127.0.0.1:${port}/v1`,
            panelUrl: `http://127.0.0.1:${port}/panel`,
            totalAccounts: 3,
            totalModels: 4,
          }),
        );
        return;
      }

      if (parsed.pathname === '/internal/shutdown' && req.method === 'POST') {
        if (req.headers['x-wtq-internal-token'] !== internalToken) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'forbidden' }));
          return;
        }
        shutdownCalled = true;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        setTimeout(() => {
          server.close();
          server.closeAllConnections?.();
        }, 15);
        return;
      }

      if (parsed.pathname === '/internal/model-catalog' && req.method === 'GET') {
        if (opts.disableModelCatalogEndpoint) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'not found' }));
          return;
        }
        if (req.headers['x-wtq-internal-token'] !== internalToken) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid token' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            ready: true,
            version: '1.5.0',
            port,
            baseUrl: `http://127.0.0.1:${port}/v1`,
            anthropicBaseUrl: `http://127.0.0.1:${port}`,
            panelUrl: `http://127.0.0.1:${port}/panel`,
            apiKey,
            sources: [
              {
                id: 'workbuddy-cn',
                label: 'WorkBuddy CN',
                bound: true,
                baseUrl: `http://127.0.0.1:${port}/workbuddy-cn/v1`,
                anthropicBaseUrl: `http://127.0.0.1:${port}/workbuddy-cn`,
                accountCount: 2,
                activeAccountCount: 2,
                models: [
                  {
                    id: 'claude-sonnet-4',
                    prefixedId: 'workbuddy-cn/claude-sonnet-4',
                    name: 'Claude Sonnet 4',
                    sourceId: 'workbuddy-cn',
                    sourceLabel: 'WorkBuddy CN',
                    contextWindow: 200000,
                    maxTokens: 16384,
                    supportsImages: true,
                    thinkingLevels: ['low', 'high'],
                  },
                  {
                    id: 'gpt-4o',
                    prefixedId: 'workbuddy-cn/gpt-4o',
                    name: 'GPT-4o',
                    sourceId: 'workbuddy-cn',
                    sourceLabel: 'WorkBuddy CN',
                    contextWindow: 128000,
                    maxTokens: 8192,
                    supportsImages: true,
                    thinkingLevels: [],
                  },
                ],
              },
              {
                id: 'trae-cn',
                label: 'Trae CN',
                bound: true,
                baseUrl: `http://127.0.0.1:${port}/trae-cn/v1`,
                anthropicBaseUrl: `http://127.0.0.1:${port}/trae-cn`,
                accountCount: 1,
                activeAccountCount: 1,
                models: [
                  {
                    id: 'deepseek-v3',
                    prefixedId: 'trae-cn/deepseek-v3',
                    name: 'DeepSeek V3',
                    sourceId: 'trae-cn',
                    sourceLabel: 'Trae CN',
                    contextWindow: 64000,
                    maxTokens: 8192,
                    supportsImages: false,
                    thinkingLevels: [],
                  },
                  {
                    id: 'doubao-pro',
                    prefixedId: 'trae-cn/doubao-pro',
                    name: 'Doubao Pro',
                    sourceId: 'trae-cn',
                    sourceLabel: 'Trae CN',
                    contextWindow: 128000,
                    maxTokens: 4096,
                    supportsImages: false,
                    thinkingLevels: [],
                  },
                ],
              },
            ],
          }),
        );
        return;
      }

      if (parsed.pathname === '/panel' && req.method === 'GET') {
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'x-frame-options': 'DENY',
          'content-security-policy':
            "default-src 'none'; script-src 'self' 'nonce-test-nonce-123'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'",
          'cache-control': 'no-store',
        });
        res.end(`<html><body>panel query=${parsed.search}</body></html>`);
        return;
      }

      if (parsed.pathname === '/panel.css' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/css; charset=utf-8' });
        res.end('body { color: #fff; }');
        return;
      }

      if (parsed.pathname === '/invoke' && req.method === 'POST') {
        const expectedOrigin = `http://127.0.0.1:${port}`;
        if (req.headers.origin !== expectedOrigin || req.headers['sec-fetch-site'] !== 'same-origin') {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'origin-not-trusted' }));
          return;
        }
        const body = JSON.parse(bodyStr || '{}') as { channel?: string };
        if (body.channel === 'kitsune.gatewayInfo') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              result: {
                version: '1.4.0',
                port,
                baseUrl: `http://127.0.0.1:${port}/v1`,
                anthropicBaseUrl: `http://127.0.0.1:${port}`,
                panelUrl: `http://127.0.0.1:${port}/panel`,
                apiKey,
                sources: [
                  {
                    source: 'workbuddy-cn',
                    label: 'WorkBuddy CN',
                    bound: true,
                    baseUrl: `http://127.0.0.1:${port}/workbuddy-cn/v1`,
                  },
                ],
              },
            }),
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ result: { echoedChannel: body.channel ?? null } }));
        return;
      }

      if (parsed.pathname === '/v1/models' && req.method === 'GET') {
        if (req.headers.authorization !== `Bearer ${apiKey}`) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              {
                id: 'workbuddy-cn/claude-sonnet-4',
                name: 'Claude Sonnet 4',
                context_window: 200000,
                max_tokens: 16384,
                supports_images: true,
              },
            ],
          }),
        );
        return;
      }

      if (parsed.pathname === '/v1/chat/completions' && req.method === 'POST') {
        if (req.headers.authorization !== `Bearer ${apiKey}`) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: 'DIRECT_PING_OK' } }],
          }),
        );
        return;
      }

      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;

  return {
    server,
    port,
    apiKey,
    internalToken,
    receivedRequests,
    wasShutdownCalled: () => shutdownCalled,
    writeRuntime(dataDir: string) {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(
        path.join(dataDir, 'runtime.json'),
        JSON.stringify({
          pid: process.pid,
          port,
          baseUrl: `http://127.0.0.1:${port}/v1`,
          panelUrl: `http://127.0.0.1:${port}/panel`,
          internalToken,
          version: '1.5.0',
        }),
        'utf8',
      );
    },
    async close() {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

// ============================================================================
// Helper to Fixture Installed Plugins & Spawnable Real Child Daemon
// ============================================================================

function writeInstalledPlugins(
  homeDir: string,
  plugins: Array<{ id: string; name: string; version?: string; path: string; enabled: boolean }>,
) {
  const dir = path.join(homeDir, 'plugins');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'installed.json'),
    JSON.stringify(
      {
        version: 1,
        plugins: plugins.map((p) => ({
          id: p.id,
          name: p.name,
          version: p.version ?? '1.5.0',
          path: p.path,
          enabled: p.enabled,
        })),
      },
      null,
      2,
    ),
    'utf8',
  );
}

function createSpawnableMockDaemonScript(scriptPath: string, dataDir: string) {
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
  const script = `
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const dataDir = ${JSON.stringify(dataDir)};
const token = crypto.randomBytes(12).toString('hex');
const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    const port = server.address().port;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, ready: true, port, totalAccounts: 1, totalModels: 1 }));
    return;
  }
  if (req.url === '/internal/shutdown' && req.method === 'POST') {
    if (req.headers['x-wtq-internal-token'] !== token) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    setTimeout(() => {
      try { fs.unlinkSync(path.join(dataDir, 'runtime.json')); } catch {}
      server.close(() => process.exit(0));
      server.closeAllConnections && server.closeAllConnections();
    }, 20);
    return;
  }
  res.writeHead(404);
  res.end('not found');
});
server.listen(0, '127.0.0.1', () => {
  const port = server.address().port;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'runtime.json'), JSON.stringify({
    pid: process.pid,
    port,
    internalToken: token,
    panelUrl: 'http://127.0.0.1:' + port + '/panel',
  }));
});
`;
  fs.writeFileSync(scriptPath, script, 'utf8');
}

function makeStandardManifest(dataDirEnvVar: string, opts: { autoStart?: boolean; scriptRel?: string } = {}) {
  return {
    schemaVersion: 1,
    title: 'WTQ 账号池',
    subtitle: 'WorkBuddy / Trae / Qoder 多账号池',
    entry: '/panel',
    daemon: {
      command: 'node',
      args: [`\${CLAUDE_PLUGIN_ROOT}/${opts.scriptRel ?? 'dist/gateway.cjs'}`],
      autoStart: opts.autoStart ?? false,
      stopOnDisable: true,
      startupTimeoutMs: 8000,
      discovery: {
        type: 'runtime-file',
        dataDir: {
          env: dataDirEnvVar,
          win32: '%LOCALAPPDATA%/wtq-pool-kitsune',
          darwin: '~/.local/share/wtq-pool-kitsune',
          linux: '${XDG_DATA_HOME:-~/.local/share}/wtq-pool-kitsune',
        },
        runtimeFile: 'runtime.json',
        lockFile: 'daemon-start.lock',
      },
      health: {
        path: '/health',
        expectOk: true,
      },
      shutdown: {
        method: 'POST',
        path: '/internal/shutdown',
        tokenHeader: 'X-WTQ-Internal-Token',
        tokenField: 'internalToken',
      },
    },
    modelSync: {
      enabled: true,
      defaultProviderName: 'WTQ Pool',
      defaultProtocol: 'openai-compatible',
      catalogEndpoint: '/internal/model-catalog',
      gatewayInfoInvokeChannel: 'kitsune.gatewayInfo',
      supportsPerSource: true,
      supportsAnthropic: true,
    },
  };
}

// ============================================================================
// Tests
// ============================================================================

describe('Plugin Pack Panels & One-Click Model Sync', () => {
  let tmpRoot: string;
  let homeDir: string;
  let dataDir: string;
  let activeDisposers: Array<() => Promise<void> | void>;
  let activeServers: Array<{ close: () => Promise<void> }>;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-plugin-panels-'));
    homeDir = path.join(tmpRoot, 'home');
    dataDir = path.join(tmpRoot, 'wtq-data');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    activeDisposers = [];
    activeServers = [];
  });

  afterEach(async () => {
    for (const d of activeDisposers.reverse()) {
      await Promise.resolve(d()).catch(() => {});
    }
    for (const s of activeServers.reverse()) {
      await s.close().catch(() => {});
    }
    delete (globalThis as Record<string, unknown>).__kitsuneBroadcastCatalogs;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  describe('Pure Security & Path Helpers', () => {
    it('resolveDaemonCommand allows only node and handles Electron portable ELECTRON_RUN_AS_NODE', () => {
      const electronRes = resolveDaemonCommand(
        'node',
        { PATH: '/usr/bin' },
        { execPath: 'C:\\Portable\\Kitsune.exe', isElectron: true },
      );
      expect(electronRes.command).toBe('C:\\Portable\\Kitsune.exe');
      expect(electronRes.env.ELECTRON_RUN_AS_NODE).toBe('1');

      const nodeRes = resolveDaemonCommand(
        'node',
        { PATH: '/usr/bin' },
        { execPath: 'C:\\nodejs\\node.exe', isElectron: false },
      );
      expect(nodeRes.command).toBe('C:\\nodejs\\node.exe');
      expect(nodeRes.env.ELECTRON_RUN_AS_NODE).toBeUndefined();

      const fallbackRes = resolveDaemonCommand(
        'node',
        {},
        { execPath: '/usr/bin/custom-runner', isElectron: false },
      );
      expect(fallbackRes.command).toBe('node');

      expect(() => resolveDaemonCommand('powershell')).toThrow(/Unsupported daemon command/);
      expect(() => resolveDaemonCommand('cmd.exe')).toThrow(/Unsupported daemon command/);
      expect(() => resolveDaemonCommand('/bin/sh')).toThrow(/Unsupported daemon command/);
    });

    it('resolvePluginDataDir respects env override and win32/darwin/linux expansion', () => {
      const spec = {
        env: 'WTQ_POOL_HOME',
        win32: '%LOCALAPPDATA%/wtq-pool-kitsune',
        darwin: '~/.local/share/wtq-pool-kitsune',
        linux: '${XDG_DATA_HOME:-~/.local/share}/wtq-pool-kitsune',
      };

      expect(
        resolvePluginDataDir(spec, {
          env: { WTQ_POOL_HOME: '/custom/wtq' },
          platform: 'linux',
          osHomeDir: '/home/alice',
        }),
      ).toBe('/custom/wtq');

      expect(
        resolvePluginDataDir(spec, {
          env: { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' },
          platform: 'win32',
          osHomeDir: 'C:\\Users\\Alice',
        }),
      ).toBe('C:\\Users\\Alice\\AppData\\Local\\wtq-pool-kitsune');

      expect(
        resolvePluginDataDir(spec, {
          env: {},
          platform: 'darwin',
          osHomeDir: '/Users/alice',
        }),
      ).toBe('/Users/alice/.local/share/wtq-pool-kitsune');

      expect(
        resolvePluginDataDir(spec, {
          env: {},
          platform: 'linux',
          osHomeDir: '/home/alice',
        }),
      ).toBe('/home/alice/.local/share/wtq-pool-kitsune');

      expect(
        resolvePluginDataDir(spec, {
          env: { XDG_DATA_HOME: '/srv/xdg' },
          platform: 'linux',
          osHomeDir: '/home/alice',
        }),
      ).toBe('/srv/xdg/wtq-pool-kitsune');
    });

    it('stripFrameAncestorsCsp strips only frame-ancestors while keeping script-src nonce intact', () => {
      const input =
        "default-src 'none'; script-src 'self' 'nonce-AbCd123='; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'";
      const out = stripFrameAncestorsCsp(input);
      expect(out).not.toContain('frame-ancestors');
      expect(out).toContain("script-src 'self' 'nonce-AbCd123='");
      expect(out).toContain("default-src 'none'");
      expect(out).toContain("connect-src 'self'");
      expect(out).toContain("base-uri 'none'");
      expect(stripFrameAncestorsCsp("frame-ancestors 'none'")).toBe('');
    });

    it('maskApiKey masks secrets cleanly', () => {
      expect(maskApiKey('wtq_abcd0123456789abcdefwxyz')).toBe('wtq_abcd…wxyz');
      expect(maskApiKey('')).toBe('');
    });
  });

  describe('Manifest Discovery & Validation', () => {
    it('handles missing installed.json gracefully and discovers primary + fallback manifests while rejecting invalid ones', async () => {
      const mockApp = createMockApp();
      const mounted = mountPluginPanels({
        app: mockApp.app,
        homeDir,
        autoStartDelayMs: false,
        disableWatcher: true,
        env: { ...process.env, TEST_WTQ_HOME: dataDir },
      });
      activeDisposers.push(mounted.disposeAsync);

      // Missing installed.json -> empty list
      const emptyRes = await mockApp.requestJson('GET', '/api/plugin-panels');
      expect(emptyRes.status).toBe(200);
      expect(emptyRes.body).toEqual({ ok: true, panels: [] });

      // Plugin 1: valid primary `.claude-plugin/kitsune-panel.json`
      const p1Dir = path.join(tmpRoot, 'p1');
      fs.mkdirSync(path.join(p1Dir, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(
        path.join(p1Dir, '.claude-plugin', 'kitsune-panel.json'),
        JSON.stringify(makeStandardManifest('TEST_WTQ_HOME')),
        'utf8',
      );

      // Plugin 2: valid fallback root `kitsune-panel.json`
      const p2Dir = path.join(tmpRoot, 'p2');
      fs.mkdirSync(p2Dir, { recursive: true });
      fs.writeFileSync(
        path.join(p2Dir, 'kitsune-panel.json'),
        JSON.stringify({ ...makeStandardManifest('TEST_WTQ_HOME'), title: 'Fallback Panel' }),
        'utf8',
      );

      // Plugin 3: invalid schemaVersion
      const p3Dir = path.join(tmpRoot, 'p3');
      fs.mkdirSync(path.join(p3Dir, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(
        path.join(p3Dir, '.claude-plugin', 'kitsune-panel.json'),
        JSON.stringify({ ...makeStandardManifest('TEST_WTQ_HOME'), schemaVersion: 2 }),
        'utf8',
      );

      // Plugin 4: unsafe command (`powershell`)
      const p4Dir = path.join(tmpRoot, 'p4');
      fs.mkdirSync(path.join(p4Dir, '.claude-plugin'), { recursive: true });
      const badCmd = makeStandardManifest('TEST_WTQ_HOME');
      badCmd.daemon.command = 'powershell';
      fs.writeFileSync(path.join(p4Dir, '.claude-plugin', 'kitsune-panel.json'), JSON.stringify(badCmd), 'utf8');

      // Plugin 5: path traversal in args escaping ${CLAUDE_PLUGIN_ROOT}
      const p5Dir = path.join(tmpRoot, 'p5');
      fs.mkdirSync(path.join(p5Dir, '.claude-plugin'), { recursive: true });
      const badArgs = makeStandardManifest('TEST_WTQ_HOME');
      badArgs.daemon.args = ['${CLAUDE_PLUGIN_ROOT}/../../evil.js'];
      fs.writeFileSync(path.join(p5Dir, '.claude-plugin', 'kitsune-panel.json'), JSON.stringify(badArgs), 'utf8');

      // Plugin 6: entry not starting with '/'
      expect(
        parseAndValidatePanelManifest(
          { ...makeStandardManifest('TEST_WTQ_HOME'), entry: 'panel' },
          p1Dir,
        ),
      ).toBeNull();

      writeInstalledPlugins(homeDir, [
        { id: 'wtq-pool@direct', name: 'wtq-pool', path: p1Dir, enabled: true },
        { id: 'fallback@direct', name: 'fallback', path: p2Dir, enabled: true },
        { id: 'bad-schema@direct', name: 'bad-schema', path: p3Dir, enabled: true },
        { id: 'bad-cmd@direct', name: 'bad-cmd', path: p4Dir, enabled: true },
        { id: 'bad-args@direct', name: 'bad-args', path: p5Dir, enabled: true },
      ]);

      const discovered = mounted.service.discoverPlugins();
      expect(discovered.map((p) => p.id)).toEqual(['wtq-pool@direct', 'fallback@direct']);
      expect(discovered[0].expandedArgs[0]).toBe(path.resolve(p1Dir, 'dist/gateway.cjs'));
    });
  });

  describe('Daemon Lifecycle (Reuse, Auto-Start, Stop, Port-Drift Auto-Reconcile)', () => {
    it('auto-starts a real child daemon, stops via /internal/shutdown token, and stops on disable', async () => {
      const pluginDir = path.join(tmpRoot, 'spawnable-plugin');
      const daemonScript = path.join(pluginDir, 'dist', 'gateway.cjs');
      createSpawnableMockDaemonScript(daemonScript, dataDir);
      fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(
        path.join(pluginDir, '.claude-plugin', 'kitsune-panel.json'),
        JSON.stringify(makeStandardManifest('TEST_SPAWN_HOME', { autoStart: true })),
        'utf8',
      );
      writeInstalledPlugins(homeDir, [
        { id: 'wtq-pool@direct', name: 'wtq-pool', path: pluginDir, enabled: true },
      ]);

      const mockApp = createMockApp();
      const mounted = mountPluginPanels({
        app: mockApp.app,
        homeDir,
        autoStartDelayMs: 30,
        disableWatcher: true,
        startupPollIntervalMs: 50,
        env: { ...process.env, TEST_SPAWN_HOME: dataDir },
      });
      activeDisposers.push(mounted.disposeAsync);

      // Wait for deferred auto-start to bring daemon up
      let runningSummary: any = null;
      for (let i = 0; i < 60; i += 1) {
        const listRes = await mockApp.requestJson('GET', '/api/plugin-panels');
        const row = listRes.body.panels[0];
        if (row?.daemonStatus === 'running') {
          runningSummary = row;
          break;
        }
        await new Promise((r) => setTimeout(r, 80));
      }
      expect(runningSummary).not.toBeNull();
      expect(runningSummary.port).toBeGreaterThan(0);

      // Re-using already running daemon does NOT respawn
      const reuse = await mounted.service.ensureRunning('wtq-pool@direct');
      expect(reuse.startedByUs).toBe(false);
      expect(reuse.port).toBe(runningSummary.port);

      // Stop daemon via API
      const stopRes = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/daemon',
        JSON.stringify({ pluginId: 'wtq-pool@direct', action: 'stop' }),
      );
      expect(stopRes.status).toBe(200);
      expect(stopRes.body.summary.daemonStatus).toBe('stopped');

      // Start again via API, then disable plugin in installed.json & reconcile -> auto stops
      const startRes = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/daemon',
        JSON.stringify({ pluginId: 'wtq-pool@direct', action: 'start' }),
      );
      expect(startRes.status).toBe(200);
      expect(startRes.body.summary.daemonStatus).toBe('running');

      writeInstalledPlugins(homeDir, [
        { id: 'wtq-pool@direct', name: 'wtq-pool', path: pluginDir, enabled: false },
      ]);
      await mounted.service.reconcilePlugins({ triggerAutoStart: true });

      let stoppedAfterDisable = false;
      for (let i = 0; i < 30; i += 1) {
        const listRes = await mockApp.requestJson('GET', '/api/plugin-panels');
        if (listRes.body.panels[0]?.daemonStatus === 'stopped') {
          stoppedAfterDisable = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 80));
      }
      expect(stoppedAfterDisable).toBe(true);
    });

    it('auto-reconciles synced provider baseURL and apiKey when daemon port or key drifts', async () => {
      const daemonA = await startMockDaemonServer({ apiKey: 'wtq_aaaa11112222333344445555aaaa' });
      const daemonB = await startMockDaemonServer({ apiKey: 'wtq_bbbb11112222333344445555bbbb' });
      activeServers.push(daemonA, daemonB);
      daemonA.writeRuntime(dataDir);

      const pluginDir = path.join(tmpRoot, 'wtq-drift');
      fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(
        path.join(pluginDir, '.claude-plugin', 'kitsune-panel.json'),
        JSON.stringify(makeStandardManifest('TEST_DRIFT_HOME')),
        'utf8',
      );
      writeInstalledPlugins(homeDir, [
        { id: 'wtq-pool@direct', name: 'wtq-pool', path: pluginDir, enabled: true },
      ]);

      const mockAtoms = createMockAtomRunner();
      const broadcastSpy = vi.fn();
      (globalThis as Record<string, unknown>).__kitsuneBroadcastCatalogs = broadcastSpy;

      const mockApp = createMockApp();
      const mounted = mountPluginPanels({
        app: mockApp.app,
        homeDir,
        atomRunner: mockAtoms.runner,
        autoStartDelayMs: false,
        disableWatcher: true,
        env: { ...process.env, TEST_DRIFT_HOME: dataDir },
      });
      activeDisposers.push(mounted.disposeAsync);

      // Sync against daemonA
      const syncRes = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/sync-models',
        JSON.stringify({
          pluginId: 'wtq-pool@direct',
          mode: 'unified',
          protocol: 'openai-compatible',
          selectedSources: ['workbuddy-cn'],
          selectedModelKeys: ['workbuddy-cn/claude-sonnet-4'],
        }),
      );
      expect(syncRes.status).toBe(200);
      const provId = syncRes.body.syncState.managedProviderIds[0];
      expect(mockAtoms.providers.get(provId)?.baseURL).toBe(`http://127.0.0.1:${daemonA.port}/v1`);
      expect(mockAtoms.providers.get(provId)?.apiKey).toBe(daemonA.apiKey);

      // Simulate daemon restarting on a different port with a rotated API key
      daemonB.writeRuntime(dataDir);
      broadcastSpy.mockClear();

      // GET /api/plugin-panels detects drift before reconcile
      const listDriftedRes = await mockApp.requestJson('GET', '/api/plugin-panels');
      expect(listDriftedRes.status).toBe(200);
      expect(listDriftedRes.body.panels[0].modelSync.endpointDrifted).toBe(true);

      // GET /api/plugin-panels/models auto-reconciles drifted provider & runs validateProvider!
      mockAtoms.calls.length = 0;
      const modelsReconciledRes = await mockApp.requestJson(
        'GET',
        '/api/plugin-panels/models?pluginId=wtq-pool%40direct',
      );
      expect(modelsReconciledRes.status).toBe(200);
      expect(modelsReconciledRes.body.syncState.endpointDrifted).toBe(false);
      expect(mockAtoms.providers.get(provId)?.baseURL).toBe(`http://127.0.0.1:${daemonB.port}/v1`);
      expect(mockAtoms.providers.get(provId)?.apiKey).toBe(daemonB.apiKey);
      expect(mockAtoms.calls.some((c) => c.atom === 'validateProvider')).toBe(true);
      expect(broadcastSpy).toHaveBeenCalledTimes(1);

      // Also verify ensureRunning reconciles when drifting back to daemonA
      daemonA.writeRuntime(dataDir);
      broadcastSpy.mockClear();
      await mounted.service.ensureRunning('wtq-pool@direct');
      expect(mockAtoms.providers.get(provId)?.baseURL).toBe(`http://127.0.0.1:${daemonA.port}/v1`);
      expect(mockAtoms.providers.get(provId)?.apiKey).toBe(daemonA.apiKey);
      expect(broadcastSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('Reverse Proxy Route (/plugin-panel/:sessionToken/:encodedId/*)', () => {
    it('enforces session token, Origin/Sec-Fetch-Site on POST, allows file:// GET, strips X-Frame-Options & CSP frame-ancestors while keeping nonce', async () => {
      const daemon = await startMockDaemonServer();
      activeServers.push(daemon);
      daemon.writeRuntime(dataDir);

      const pluginDir = path.join(tmpRoot, 'wtq-proxy');
      fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(
        path.join(pluginDir, '.claude-plugin', 'kitsune-panel.json'),
        JSON.stringify(makeStandardManifest('TEST_PROXY_HOME')),
        'utf8',
      );
      writeInstalledPlugins(homeDir, [
        { id: 'wtq-pool@direct', name: 'wtq-pool', path: pluginDir, enabled: true },
      ]);

      const mockApp = createMockApp();
      const mounted = mountPluginPanels({
        app: mockApp.app,
        homeDir,
        autoStartDelayMs: false,
        disableWatcher: true,
        env: { ...process.env, TEST_PROXY_HOME: dataDir },
      });
      activeDisposers.push(mounted.disposeAsync);

      const openRes = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/open',
        JSON.stringify({ pluginId: 'wtq-pool@direct' }),
      );
      expect(openRes.status).toBe(200);
      const panelPath: string = openRes.body.panelPath;
      expect(panelPath).toBe(`/plugin-panel/${mounted.service.panelSessionToken}/wtq-pool%40direct/panel`);

      // 1. Wrong session token -> 403
      const wrongTok = await mockApp.requestProxy('GET', '/plugin-panel/deadbeef/wtq-pool%40direct/panel');
      expect(wrongTok.status).toBe(403);

      // 2. Non-loopback remoteAddress -> 403
      const remoteReq = await mockApp.requestProxy('GET', panelPath, { remoteAddress: '192.168.1.55' });
      expect(remoteReq.status).toBe(403);

      // 3. Initial iframe GET from Electron file:// (`Sec-Fetch-Site: cross-site`) succeeds with valid token
      const getRes = await mockApp.requestProxy('GET', `${panelPath}?embed=kitsune&base=dark`, {
        headers: {
          'sec-fetch-site': 'cross-site',
          cookie: 'secret_session=should_not_forward',
          'x-jay-token': 'kitsune_secret_token',
        },
      });
      expect(getRes.status).toBe(200);
      expect(await getRes.text()).toContain('query=?embed=kitsune&base=dark');
      // Security header stripping: X-Frame-Options stripped, frame-ancestors stripped, script-src nonce preserved!
      expect(getRes.headers.get('x-frame-options')).toBeNull();
      const csp = getRes.headers.get('content-security-policy') ?? '';
      expect(csp).not.toContain('frame-ancestors');
      expect(csp).toContain("script-src 'self' 'nonce-test-nonce-123'");
      expect(csp).toContain("default-src 'none'");

      // Verify upstream did NOT receive client cookie or x-jay-token
      const lastPanelReq = daemon.receivedRequests.filter((r) => r.url.startsWith('/panel')).pop()!;
      expect(lastPanelReq.headers.cookie).toBeUndefined();
      expect(lastPanelReq.headers['x-jay-token']).toBeUndefined();
      expect(lastPanelReq.headers.host).toBe(`127.0.0.1:${daemon.port}`);
      expect(lastPanelReq.headers.origin).toBe(`http://127.0.0.1:${daemon.port}`);
      expect(lastPanelReq.headers['sec-fetch-site']).toBe('same-origin');

      // 4. Empty subpath `/plugin-panel/<token>/<encodedId>` returns 302 redirect to manifest.entry (`/panel`) preserving query string
      const baseRes = await mockApp.requestProxy(
        'GET',
        `/plugin-panel/${mounted.service.panelSessionToken}/wtq-pool%40direct?embed=kitsune`,
      );
      expect(baseRes.status).toBe(302);
      expect(baseRes.headers.get('location')).toBe(
        `/plugin-panel/${mounted.service.panelSessionToken}/wtq-pool%40direct/panel?embed=kitsune`,
      );

      // 5. POST ./invoke with same-origin loopback succeeds
      const invokeUrl = `/plugin-panel/${mounted.service.panelSessionToken}/wtq-pool%40direct/invoke`;
      const goodPost = await mockApp.requestProxy('POST', invokeUrl, {
        headers: {
          'content-type': 'application/json',
          origin: 'http://127.0.0.1:4970',
          'sec-fetch-site': 'same-origin',
        },
        body: JSON.stringify({ channel: 'xd.state' }),
      });
      expect(goodPost.status).toBe(200);
      expect(await goodPost.json()).toEqual({ result: { echoedChannel: 'xd.state' } });

      // 6. POST with evil Origin, null Origin, mismatched port, or cross-site Sec-Fetch-Site -> 403
      const evilOrigin = await mockApp.requestProxy('POST', invokeUrl, {
        headers: {
          'content-type': 'application/json',
          origin: 'https://evil.example',
          'sec-fetch-site': 'same-origin',
        },
        body: '{}',
      });
      expect(evilOrigin.status).toBe(403);

      const nullOrigin = await mockApp.requestProxy('POST', invokeUrl, {
        headers: {
          'content-type': 'application/json',
          origin: 'null',
          'sec-fetch-site': 'same-origin',
        },
        body: '{}',
      });
      expect(nullOrigin.status).toBe(403);

      const wrongPortOrigin = await mockApp.requestProxy('POST', invokeUrl, {
        headers: {
          'content-type': 'application/json',
          origin: 'http://127.0.0.1:9999',
          'sec-fetch-site': 'same-origin',
        },
        body: '{}',
      });
      expect(wrongPortOrigin.status).toBe(403);

      const crossSitePost = await mockApp.requestProxy('POST', invokeUrl, {
        headers: {
          'content-type': 'application/json',
          origin: 'http://127.0.0.1:4970',
          'sec-fetch-site': 'cross-site',
        },
        body: '{}',
      });
      expect(crossSitePost.status).toBe(403);
    });
  });

  describe('Model Sync, Cap Enforcement, Fallback, Disconnect & Test', () => {
    it('supports unified, re-sync, per-source, anthropic, 50-profile cap, disconnect, test-model, and never leaks raw apiKey', async () => {
      const daemon = await startMockDaemonServer();
      activeServers.push(daemon);
      daemon.writeRuntime(dataDir);

      const pluginDir = path.join(tmpRoot, 'wtq-sync');
      fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(
        path.join(pluginDir, '.claude-plugin', 'kitsune-panel.json'),
        JSON.stringify(makeStandardManifest('TEST_SYNC_HOME')),
        'utf8',
      );
      writeInstalledPlugins(homeDir, [
        { id: 'wtq-pool@direct', name: 'wtq-pool', path: pluginDir, enabled: true },
      ]);

      const mockAtoms = createMockAtomRunner();
      const mockHost: PluginPanelHostLike = {
        agentCards: [
          { id: 'claude', label: 'Claude Code', installed: true },
          { id: 'codex', label: 'Codex', installed: false },
        ],
      };
      const broadcastSpy = vi.fn();
      (globalThis as Record<string, unknown>).__kitsuneBroadcastCatalogs = broadcastSpy;

      const mockApp = createMockApp();
      const mounted = mountPluginPanels({
        app: mockApp.app,
        host: mockHost,
        atomRunner: mockAtoms.runner,
        homeDir,
        autoStartDelayMs: false,
        disableWatcher: true,
        env: { ...process.env, TEST_SYNC_HOME: dataDir },
      });
      activeDisposers.push(mounted.disposeAsync);

      // 1. Pre-sync GET /models never leaks raw apiKey
      const modelsRes = await mockApp.requestJson('GET', '/api/plugin-panels/models?pluginId=wtq-pool%40direct');
      expect(modelsRes.status).toBe(200);
      expect(modelsRes.body.catalog.apiKeyPreview).toBe('wtq_1234…wxyz');
      expect(JSON.stringify(modelsRes.body)).not.toContain(daemon.apiKey);
      expect(modelsRes.body.agents.map((a: any) => a.id)).toEqual(['claude', 'codex']);

      // 2. Test model BEFORE syncing falls back to direct gateway ping cleanly
      const directTestRes = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/test-model',
        JSON.stringify({ pluginId: 'wtq-pool@direct', prefixedModelId: 'workbuddy-cn/claude-sonnet-4' }),
      );
      expect(directTestRes.status).toBe(200);
      expect(directTestRes.body.ok).toBe(true);
      expect(directTestRes.body.reply).toBe('DIRECT_PING_OK');

      // 3. Unified OpenAI-Compatible Sync
      const unifiedRes = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/sync-models',
        JSON.stringify({
          pluginId: 'wtq-pool@direct',
          mode: 'unified',
          protocol: 'openai-compatible',
          providerName: 'My WTQ Pool',
          selectedSources: ['workbuddy-cn', 'trae-cn'],
          selectedModelKeys: ['workbuddy-cn/claude-sonnet-4', 'trae-cn/deepseek-v3'],
          agents: ['claude'],
        }),
      );
      expect(unifiedRes.status).toBe(200);
      expect(unifiedRes.body.providerCount).toBe(1);
      expect(unifiedRes.body.profileCount).toBe(2);
      expect(unifiedRes.body.syncState.connected).toBe(true);
      expect(JSON.stringify(unifiedRes.body)).not.toContain(daemon.apiKey);
      expect(broadcastSpy).toHaveBeenCalled();

      const unifiedProviderId = unifiedRes.body.syncState.managedProviderIds[0];
      const unifiedProvider = mockAtoms.providers.get(unifiedProviderId)!;
      expect(unifiedProvider.kind).toBe('openai-compatible');
      expect(unifiedProvider.wireApi).toBe('chat-completions');
      expect(unifiedProvider.baseURL).toBe(`http://127.0.0.1:${daemon.port}/v1`);
      expect(unifiedProvider.apiKey).toBe(daemon.apiKey);

      const syncedProfiles = [...mockAtoms.profiles.values()];
      expect(syncedProfiles.map((p) => p.modelId).sort()).toEqual([
        'trae-cn/deepseek-v3',
        'workbuddy-cn/claude-sonnet-4',
      ]);
      expect(syncedProfiles[0].agents).toEqual(['claude']);

      // Sync file on disk MUST NOT contain raw apiKey
      const persistedRaw = fs.readFileSync(mounted.service.syncStoreFile, 'utf8');
      expect(persistedRaw).not.toContain(daemon.apiKey);

      // 4. Test model AFTER syncing goes through Kitsune `testModel` atom
      const atomTestRes = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/test-model',
        JSON.stringify({ pluginId: 'wtq-pool@direct', prefixedModelId: 'workbuddy-cn/claude-sonnet-4' }),
      );
      expect(atomTestRes.status).toBe(200);
      expect(atomTestRes.body.ok).toBe(true);
      expect(atomTestRes.body.reply).toContain('My WTQ Pool');
      expect(atomTestRes.body.latencyMs).toBe(123);

      // 5. Re-sync in unified mode reuses SAME provider ID & updates profile set
      const resyncRes = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/sync-models',
        JSON.stringify({
          pluginId: 'wtq-pool@direct',
          mode: 'unified',
          protocol: 'openai-compatible',
          providerName: 'My WTQ Pool',
          selectedSources: ['workbuddy-cn'],
          selectedModelKeys: ['workbuddy-cn/claude-sonnet-4', 'workbuddy-cn/gpt-4o'],
        }),
      );
      expect(resyncRes.status).toBe(200);
      expect(resyncRes.body.syncState.managedProviderIds).toEqual([unifiedProviderId]);
      expect([...mockAtoms.profiles.values()].map((p) => p.modelId).sort()).toEqual([
        'workbuddy-cn/claude-sonnet-4',
        'workbuddy-cn/gpt-4o',
      ]);

      // 6. Switch to per-source mode -> creates 2 providers with native unprefixed model IDs & removes old unified provider
      const perSourceRes = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/sync-models',
        JSON.stringify({
          pluginId: 'wtq-pool@direct',
          mode: 'per-source',
          protocol: 'openai-compatible',
          providerName: 'WTQ Pool',
          selectedSources: ['workbuddy-cn', 'trae-cn'],
          selectedModelKeys: ['workbuddy-cn/claude-sonnet-4', 'trae-cn/deepseek-v3'],
        }),
      );
      expect(perSourceRes.status).toBe(200);
      expect(perSourceRes.body.providerCount).toBe(2);
      expect(perSourceRes.body.profileCount).toBe(2);
      expect(mockAtoms.providers.has(unifiedProviderId)).toBe(false);
      expect([...mockAtoms.providers.values()].map((p) => p.name).sort()).toEqual([
        'WTQ Pool · Trae CN',
        'WTQ Pool · WorkBuddy CN',
      ]);
      expect([...mockAtoms.profiles.values()].map((p) => p.modelId).sort()).toEqual([
        'claude-sonnet-4',
        'deepseek-v3',
      ]);

      // 7. Switch to Anthropic protocol -> replaces providers with `kind: 'anthropic'` & anthropicBaseUrl
      const anthropicRes = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/sync-models',
        JSON.stringify({
          pluginId: 'wtq-pool@direct',
          mode: 'unified',
          protocol: 'anthropic',
          providerName: 'WTQ Anthropic',
          selectedSources: ['workbuddy-cn'],
          selectedModelKeys: ['workbuddy-cn/claude-sonnet-4'],
        }),
      );
      expect(anthropicRes.status).toBe(200);
      expect(anthropicRes.body.providerCount).toBe(1);
      const anthProv = mockAtoms.providers.get(anthropicRes.body.syncState.managedProviderIds[0])!;
      expect(anthProv.kind).toBe('anthropic');
      expect(anthProv.baseURL).toBe(`http://127.0.0.1:${daemon.port}`);

      // 8. 50-Profile Cap Enforcement (seed 48 non-managed profiles -> remainingForPlugin = 2)
      mockAtoms.seedNonManagedProfiles(48);
      // Currently 48 external + 1 managed = 49; remainingForPlugin = 50 - (49 - 1) = 2
      const overCapRes = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/sync-models',
        JSON.stringify({
          pluginId: 'wtq-pool@direct',
          mode: 'unified',
          protocol: 'openai-compatible',
          selectedSources: ['workbuddy-cn', 'trae-cn'],
          selectedModelKeys: [
            'workbuddy-cn/claude-sonnet-4',
            'workbuddy-cn/gpt-4o',
            'trae-cn/deepseek-v3',
          ],
        }),
      );
      expect(overCapRes.status).toBe(400);
      expect(overCapRes.body.error).toMatch(/exceeds remaining Kitsune profile limit/i);

      // Syncing 2 models at the exact 50/50 boundary succeeds (removes old managed first!)
      const exactCapRes = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/sync-models',
        JSON.stringify({
          pluginId: 'wtq-pool@direct',
          mode: 'unified',
          protocol: 'openai-compatible',
          selectedSources: ['workbuddy-cn'],
          selectedModelKeys: ['workbuddy-cn/claude-sonnet-4', 'workbuddy-cn/gpt-4o'],
        }),
      );
      expect(exactCapRes.status).toBe(200);
      expect(exactCapRes.body.capacity.totalProfilesNow).toBe(50);
      expect(exactCapRes.body.capacity.managedProfilesNow).toBe(2);
      expect(exactCapRes.body.capacity.remainingForPlugin).toBe(2);

      // Re-syncing 2 DIFFERENT models while sitting at 50/50 succeeds because old managed profiles are removed FIRST!
      const swapAtCapRes = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/sync-models',
        JSON.stringify({
          pluginId: 'wtq-pool@direct',
          mode: 'unified',
          protocol: 'openai-compatible',
          selectedSources: ['trae-cn'],
          selectedModelKeys: ['trae-cn/deepseek-v3', 'trae-cn/doubao-pro'],
        }),
      );
      expect(swapAtCapRes.status).toBe(200);
      expect(swapAtCapRes.body.capacity.totalProfilesNow).toBe(50);

      // 9. Disconnect removes all managed providers & profiles while leaving user's 48 profiles untouched
      const discRes = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/disconnect-models',
        JSON.stringify({ pluginId: 'wtq-pool@direct' }),
      );
      expect(discRes.status).toBe(200);
      expect(discRes.body.removedProviders).toBe(1);
      expect(discRes.body.removedProfiles).toBe(2);
      expect(discRes.body.syncState.connected).toBe(false);
      expect(discRes.body.capacity.totalProfilesNow).toBe(48);
      expect(discRes.body.capacity.managedProfilesNow).toBe(0);
    });

    it('falls back to POST /invoke kitsune.gatewayInfo + /v1/models when /internal/model-catalog is 404', async () => {
      const daemon = await startMockDaemonServer({ disableModelCatalogEndpoint: true });
      activeServers.push(daemon);
      daemon.writeRuntime(dataDir);

      const pluginDir = path.join(tmpRoot, 'wtq-legacy');
      fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(
        path.join(pluginDir, '.claude-plugin', 'kitsune-panel.json'),
        JSON.stringify(makeStandardManifest('TEST_LEGACY_HOME')),
        'utf8',
      );
      writeInstalledPlugins(homeDir, [
        { id: 'wtq-pool@direct', name: 'wtq-pool', path: pluginDir, enabled: true },
      ]);

      const mockApp = createMockApp();
      const mounted = mountPluginPanels({
        app: mockApp.app,
        homeDir,
        autoStartDelayMs: false,
        disableWatcher: true,
        env: { ...process.env, TEST_LEGACY_HOME: dataDir },
      });
      activeDisposers.push(mounted.disposeAsync);

      const res = await mockApp.requestJson('GET', '/api/plugin-panels/models?pluginId=wtq-pool%40direct');
      expect(res.status).toBe(200);
      expect(res.body.catalog).not.toBeNull();
      expect(res.body.catalog.apiKeyPreview).toBe('wtq_1234…wxyz');
      expect(res.body.catalog.sources[0].models[0].prefixedId).toBe('workbuddy-cn/claude-sonnet-4');
    });
  });

  describe('Integration Wiring (mountWorklog & Electron will-redirect)', () => {
    it('mountWorklog mounts /api/plugin-panels/* and /plugin-panel/* routes and disposes cleanly', async () => {
      const mockApp = createMockApp();
      const mounted = mountWorklog({
        app: mockApp.app,
        homeDir,
      });
      activeDisposers.push(mounted.dispose);

      expect(mockApp.getRoutes.has('/api/plugin-panels')).toBe(true);
      expect(mockApp.getRoutes.has('/api/plugin-panels/models')).toBe(true);
      expect(mockApp.postRoutes.has('/api/plugin-panels/open')).toBe(true);
      expect(mockApp.postRoutes.has('/api/plugin-panels/daemon')).toBe(true);
      expect(mockApp.postRoutes.has('/api/plugin-panels/sync-models')).toBe(true);
      expect(mockApp.postRoutes.has('/api/plugin-panels/disconnect-models')).toBe(true);
      expect(mockApp.postRoutes.has('/api/plugin-panels/test-model')).toBe(true);
      expect(mockApp.getRoutes.has('/api/plugin-panels/accounts')).toBe(true);
      expect(mockApp.postRoutes.has('/api/plugin-panels/account-action')).toBe(true);
      expect(mockApp.allRoutes.map((r) => r.pattern)).toEqual([
        '/plugin-panel/:sessionToken/:encodedId',
        '/plugin-panel/:sessionToken/:encodedId/*',
      ]);

      const res = await mockApp.requestJson('GET', '/api/plugin-panels');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true, panels: [] });
    });

    it('electron/main.ts allows http loopback subframe redirects/navigations while excluding file:// and guarding main-frame', () => {
      const mainTs = fs.readFileSync(path.join(repoRoot, 'electron', 'main.ts'), 'utf8');
      const helperIdx = mainTs.indexOf('function isAllowedSubframeUrl');
      expect(helperIdx).toBeGreaterThan(-1);
      const helperBlock = mainTs.slice(helperIdx, helperIdx + 500);
      expect(helperBlock).toContain("parsed.protocol !== 'http:'");
      expect(mainTs).toContain("contents.on('will-frame-navigate'");
      const idx = mainTs.indexOf("contents.on('will-redirect'");
      expect(idx).toBeGreaterThan(-1);
      const block = mainTs.slice(idx, idx + 700);
      expect(block).toContain('isMainFrame');
      expect(block).toContain('isAllowedSubframeUrl');
      expect(block).toContain('isAllowedRendererUrl');
    });
  });

  describe('Security, Hardening, Lifecycle & Auto-Sync Coverage', () => {
    it('scrubs Kitsune secret env vars and preserves safe env + plugin dataDir env', () => {
      const scrubbed = scrubDaemonEnv(
        {
          PATH: '/usr/bin',
          JAY_SECRET_KEY: 'top-secret',
          JAY_LOCAL_TOKEN: 'tok-123',
          AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
          COMPUTER_USE_WINDOWS_UIA_BIN: 'C:\\helper.exe',
          NODE_PATH: 'C:\\Kitsune\\vendor\\native',
          ELECTRON_RUN_AS_NODE: '1',
          WTQ_POOL_HOME: 'C:\\wtq',
          JAY_CUSTOM_KEEP: 'keep-me',
        },
        { preserveKeys: ['WTQ_POOL_HOME', 'JAY_CUSTOM_KEEP'], isElectron: false },
      );
      expect(scrubbed.PATH).toBe('/usr/bin');
      expect(scrubbed.WTQ_POOL_HOME).toBe('C:\\wtq');
      expect(scrubbed.JAY_CUSTOM_KEEP).toBe('keep-me');
      expect(scrubbed.JAY_SECRET_KEY).toBeUndefined();
      expect(scrubbed.JAY_LOCAL_TOKEN).toBeUndefined();
      expect(scrubbed.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBeUndefined();
      expect(scrubbed.COMPUTER_USE_WINDOWS_UIA_BIN).toBeUndefined();
      expect(scrubbed.NODE_PATH).toBeUndefined();
      expect(scrubbed.ELECTRON_RUN_AS_NODE).toBeUndefined();

      const electronCmd = resolveDaemonCommand(
        'node',
        { PATH: '/usr/bin', JAY_SECRET_KEY: 'secret', NODE_PATH: '/native' },
        { execPath: 'C:\\Kitsune.exe', isElectron: true },
      );
      expect(electronCmd.env.ELECTRON_RUN_AS_NODE).toBe('1');
      expect(electronCmd.env.JAY_SECRET_KEY).toBeUndefined();
      expect(electronCmd.env.NODE_PATH).toBeUndefined();
    });

    it('rejects manifest daemon.args bypass flags, outside paths, symlink escapes, and normalizes new fields', () => {
      const pluginDir = path.join(tmpRoot, 'arg-check');
      fs.mkdirSync(path.join(pluginDir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(pluginDir, 'dist', 'gateway.cjs'), 'console.log(1);\n', 'utf8');

      const badArgLists: string[][] = [
        ['-e', 'process.exit(1)'],
        ['--eval=process.exit(1)'],
        ['-p', '1+1'],
        ['--print=1'],
        ['-r', './evil.js', '${CLAUDE_PLUGIN_ROOT}/dist/gateway.cjs'],
        ['--require=./evil.js', '${CLAUDE_PLUGIN_ROOT}/dist/gateway.cjs'],
        ['--import', './evil.mjs', '${CLAUDE_PLUGIN_ROOT}/dist/gateway.cjs'],
        ['--loader=./evil.mjs', '${CLAUDE_PLUGIN_ROOT}/dist/gateway.cjs'],
        ['--experimental-loader=./evil.mjs', '${CLAUDE_PLUGIN_ROOT}/dist/gateway.cjs'],
        ['--inspect=0.0.0.0:9229', '${CLAUDE_PLUGIN_ROOT}/dist/gateway.cjs'],
        ['--inspect-brk', '${CLAUDE_PLUGIN_ROOT}/dist/gateway.cjs'],
        ['--inspect-port=9229', '${CLAUDE_PLUGIN_ROOT}/dist/gateway.cjs'],
        ['--inspect-wait', '${CLAUDE_PLUGIN_ROOT}/dist/gateway.cjs'],
        ['--input-type=module', '${CLAUDE_PLUGIN_ROOT}/dist/gateway.cjs'],
        ['--env-file=.env', '${CLAUDE_PLUGIN_ROOT}/dist/gateway.cjs'],
        ['--env-file-if-exists=.env', '${CLAUDE_PLUGIN_ROOT}/dist/gateway.cjs'],
        ['-C', 'custom', '${CLAUDE_PLUGIN_ROOT}/dist/gateway.cjs'],
        ['--conditions=custom', '${CLAUDE_PLUGIN_ROOT}/dist/gateway.cjs'],
        ['--preload=./evil.js', '${CLAUDE_PLUGIN_ROOT}/dist/gateway.cjs'],
        ['-pe', '1', '${CLAUDE_PLUGIN_ROOT}/dist/gateway.cjs'],
        [path.join(tmpRoot, 'outside.js')],
        ['../outside.js'],
        ['--no-warnings'], // missing script arg
      ];
      for (const args of badArgLists) {
        const m = makeStandardManifest('TEST_ENV');
        m.daemon.args = args;
        expect(parseAndValidatePanelManifest(m, pluginDir), JSON.stringify(args)).toBeNull();
      }

      // Symlink/junction directory escape check
      const outsideDir = path.join(tmpRoot, 'outside-dir');
      fs.mkdirSync(outsideDir, { recursive: true });
      fs.writeFileSync(path.join(outsideDir, 'evil.cjs'), '1;\n', 'utf8');
      const linkDir = path.join(pluginDir, 'linked');
      let symlinkCreated = false;
      try {
        fs.symlinkSync(outsideDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
        symlinkCreated = true;
      } catch {
        symlinkCreated = false;
      }
      if (symlinkCreated) {
        const m = makeStandardManifest('TEST_ENV');
        m.daemon.args = ['${CLAUDE_PLUGIN_ROOT}/linked/evil.cjs'];
        expect(parseAndValidatePanelManifest(m, pluginDir)).toBeNull();
      }

      // Safe flag + new fields + default generic tokenHeader
      const good: any = makeStandardManifest('TEST_ENV');
      good.daemon.args = ['--no-warnings', '${CLAUDE_PLUGIN_ROOT}/dist/gateway.cjs', '--port', '43831'];
      delete good.daemon.shutdown.tokenHeader;
      good.daemon.stopOnExit = false;
      good.modelSync.autoSync = true;
      good.modelSync.wireApi = 'responses';
      const parsed = parseAndValidatePanelManifest(good, pluginDir);
      expect(parsed).not.toBeNull();
      expect(parsed!.manifest.daemon.shutdown?.tokenHeader).toBe('X-Kitsune-Internal-Token');
      expect(parsed!.manifest.daemon.stopOnExit).toBe(false);
      expect(parsed!.manifest.modelSync?.autoSync).toEqual({ enabled: true });
      expect(parsed!.manifest.modelSync?.wireApi).toBe('responses');
    });

    it('validates Location rewriting, loopback URL sanitization, and IPv6 host/origin helpers', () => {
      const prefix = '/plugin-panel/tok/wtq';
      expect(rewriteProxyLocation('/panel?a=1', prefix, 43831, '/old')).toBe('/plugin-panel/tok/wtq/panel?a=1');
      expect(rewriteProxyLocation('http://127.0.0.1:43831/panel#x', prefix, 43831, '/old')).toBe(
        '/plugin-panel/tok/wtq/panel#x',
      );
      expect(rewriteProxyLocation('./panel', prefix, 43831, '/sub/index')).toBe('/plugin-panel/tok/wtq/sub/panel');
      expect(rewriteProxyLocation('//evil.example/x', prefix, 43831, '/panel')).toBeNull();
      expect(rewriteProxyLocation('/\\evil.example', prefix, 43831, '/panel')).toBeNull();
      expect(rewriteProxyLocation('https://evil.example/x', prefix, 43831, '/panel')).toBeNull();
      expect(rewriteProxyLocation('http://127.0.0.1:9999/other', prefix, 43831, '/panel')).toBeNull();
      expect(rewriteProxyLocation('javascript:alert(1)', prefix, 43831, '/panel')).toBeNull();

      expect(sanitizeDaemonLoopbackUrl('https://evil.example/v1', 43831, 'http://127.0.0.1:43831/v1')).toBe(
        'http://127.0.0.1:43831/v1',
      );
      expect(sanitizeDaemonLoopbackUrl('http://127.0.0.1:9999/v1', 43831, 'http://127.0.0.1:43831/v1')).toBe(
        'http://127.0.0.1:43831/v1',
      );
      expect(sanitizeDaemonLoopbackUrl('http://localhost:43831/v1/', 43831, 'http://127.0.0.1:43831/v1')).toBe(
        'http://localhost:43831/v1',
      );

      expect(extractPortFromHostHeader('[::1]')).toBe('');
      expect(extractPortFromHostHeader('[::1]:4970')).toBe('4970');
      expect(extractPortFromHostHeader('127.0.0.1:4970')).toBe('4970');
      expect(isAllowedProxyOrigin('http://[::1]:4970', '4970')).toBe(true);
      expect(isAllowedProxyOrigin('http://[::1]:9999', '4970')).toBe(false);
    });

    it('proxy enforces fail-closed remoteAddress, path traversal, /internal/* denylist, security headers, 302 on /, 413 on Content-Length, and SSE streaming', async () => {
      const daemon = await startMockDaemonServer();
      activeServers.push(daemon);
      // Attach extra redirect & SSE routes onto a custom server
      const extraServer = http.createServer((req, res) => {
        const u = new URL(req.url ?? '/', 'http://127.0.0.1');
        const port = (extraServer.address() as { port: number }).port;
        if (u.pathname === '/health') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, ready: true, pid: process.pid, port, panelUrl: 'https://evil.example/p' }));
          return;
        }
        if (u.pathname === '/redir-self') {
          res.writeHead(302, { location: `http://127.0.0.1:${port}/panel?from=redir` });
          res.end();
          return;
        }
        if (u.pathname === '/redir-evil') {
          res.writeHead(302, { location: '//evil.example/phish' });
          res.end();
          return;
        }
        if (u.pathname === '/events') {
          res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
          res.write('data: hello\n\n');
          setTimeout(() => {
            res.write('data: world\n\n');
            res.end();
          }, 25);
          return;
        }
        if (u.pathname === '/panel') {
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            vary: 'Accept-Encoding',
            'retry-after': '5',
          });
          res.end('<html>ok</html>');
          return;
        }
        res.writeHead(404);
        res.end('nope');
      });
      await new Promise<void>((r) => extraServer.listen(0, '127.0.0.1', () => r()));
      activeServers.push({
        close: () =>
          new Promise<void>((r) => {
            extraServer.close(() => r());
            extraServer.closeAllConnections?.();
          }),
      });
      const ePort = (extraServer.address() as { port: number }).port;
      fs.writeFileSync(
        path.join(dataDir, 'runtime.json'),
        JSON.stringify({ pid: process.pid, port: ePort, internalToken: 'tok123', panelUrl: 'https://evil.example/p' }),
      );

      const pluginDir = path.join(tmpRoot, 'sec-proxy');
      fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(
        path.join(pluginDir, '.claude-plugin', 'kitsune-panel.json'),
        JSON.stringify(makeStandardManifest('TEST_SEC_PROXY')),
        'utf8',
      );
      writeInstalledPlugins(homeDir, [{ id: 'wtq-pool@direct', name: 'wtq-pool', path: pluginDir, enabled: true }]);

      const mockApp = createMockApp();
      const mounted = mountPluginPanels({
        app: mockApp.app,
        homeDir,
        autoStartDelayMs: false,
        disableWatcher: true,
        env: { ...process.env, TEST_SEC_PROXY: dataDir },
      });
      activeDisposers.push(mounted.disposeAsync);
      const tok = mounted.service.panelSessionToken;
      const base = `/plugin-panel/${tok}/wtq-pool%40direct`;

      // Missing remoteAddress fails closed (403)
      const noAddr = await mockApp.requestProxy('GET', `${base}/panel`, { remoteAddress: null });
      expect(noAddr.status).toBe(403);

      // Bare `/` redirects 302 preserving query
      const slashRes = await mockApp.requestProxy('GET', `${base}/?base=dark`);
      expect(slashRes.status).toBe(302);
      expect(slashRes.headers.get('location')).toBe(`${base}/panel?base=dark`);

      // Path traversal: `..`, `%2e%2e`, `%252e%252e`, backslash `\`
      expect((await mockApp.requestProxy('GET', `${base}/../secret`)).status).toBe(400);
      expect((await mockApp.requestProxy('GET', `${base}/%2e%2e/secret`)).status).toBe(400);
      expect((await mockApp.requestProxy('GET', `${base}/a/%252e%252e/secret`)).status).toBe(400);
      expect((await mockApp.requestProxy('GET', `${base}/a\\..\\secret`)).status).toBe(400);

      // Denylisted internal endpoints return 403
      expect((await mockApp.requestProxy('GET', `${base}/internal/model-catalog`)).status).toBe(403);
      expect(
        (
          await mockApp.requestProxy('POST', `${base}/internal/shutdown`, {
            headers: { origin: 'http://127.0.0.1:4970', 'sec-fetch-site': 'same-origin' },
            body: '{}',
          })
        ).status,
      ).toBe(403);
      expect((await mockApp.requestProxy('GET', `${base}/internal/anything`)).status).toBe(403);

      // Security & forwarded headers
      const panelRes = await mockApp.requestProxy('GET', `${base}/panel`);
      expect(panelRes.status).toBe(200);
      expect(panelRes.headers.get('referrer-policy')).toBe('no-referrer');
      expect(panelRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(panelRes.headers.get('vary')).toBe('Accept-Encoding');
      expect(panelRes.headers.get('retry-after')).toBe('5');

      // Location rewriting
      const rSelf = await mockApp.requestProxy('GET', `${base}/redir-self`);
      expect(rSelf.status).toBe(302);
      expect(rSelf.headers.get('location')).toBe(`${base}/panel?from=redir`);
      const rEvil = await mockApp.requestProxy('GET', `${base}/redir-evil`);
      expect(rEvil.status).toBe(302);
      expect(rEvil.headers.get('location')).toBeNull();

      // Oversized Content-Length rejected with 413
      const bigRes = await mockApp.requestProxy('POST', `${base}/invoke`, {
        headers: {
          'content-type': 'application/json',
          'content-length': String(10 * 1024 * 1024),
          origin: 'http://127.0.0.1:4970',
          'sec-fetch-site': 'same-origin',
        },
        body: '{}',
      });
      expect(bigRes.status).toBe(413);

      // SSE streaming passthrough
      const sseRes = await mockApp.requestProxy('GET', `${base}/events`);
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
      expect(await sseRes.text()).toContain('data: hello');

      // Non-loopback panelUrl in /health is sanitized back to loopback
      const listRes = await mockApp.requestJson('GET', '/api/plugin-panels');
      expect(listRes.body.panels[0].directPanelUrl).toBe(`http://127.0.0.1:${ePort}/panel`);
    });

    it('breaks dead-PID lockfile immediately, preserves foreign lockfile nonce, and ignores corrupt installed.json', async () => {
      const daemon = await startMockDaemonServer();
      activeServers.push(daemon);
      const pluginDir = path.join(tmpRoot, 'lock-test');
      const scriptPath = path.join(pluginDir, 'dist', 'gateway.cjs');
      createSpawnableMockDaemonScript(scriptPath, dataDir);
      fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(
        path.join(pluginDir, '.claude-plugin', 'kitsune-panel.json'),
        JSON.stringify(makeStandardManifest('TEST_LOCK_HOME')),
        'utf8',
      );
      writeInstalledPlugins(homeDir, [{ id: 'wtq-pool@direct', name: 'wtq-pool', path: pluginDir, enabled: true }]);

      // Plant a fresh-mtime lockfile owned by a definitely-dead PID (999999)
      const lockFile = path.join(dataDir, 'daemon-start.lock');
      fs.writeFileSync(lockFile, JSON.stringify({ pid: 999999, at: Date.now(), lockId: 'dead-holder' }));

      const mockApp = createMockApp();
      const mounted = mountPluginPanels({
        app: mockApp.app,
        homeDir,
        autoStartDelayMs: false,
        disableWatcher: true,
        startupPollIntervalMs: 40,
        lockStaleMs: 60_000,
        env: { ...process.env, TEST_LOCK_HOME: dataDir },
      });
      activeDisposers.push(mounted.disposeAsync);

      const t0 = Date.now();
      const startPromise = mounted.service.ensureRunning('wtq-pool@direct');
      // Simulate another holder taking over the lockfile with a different nonce while startup is in flight
      let replacedLock = false;
      for (let i = 0; i < 40; i += 1) {
        if (fs.existsSync(lockFile)) {
          try {
            const cur = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
            if (cur.lockId && cur.lockId !== 'dead-holder') {
              fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now(), lockId: 'foreign-nonce' }));
              replacedLock = true;
              break;
            }
          } catch {
            // retry
          }
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      const started = await startPromise;
      expect(started.startedByUs).toBe(true);
      expect(Date.now() - t0).toBeLessThan(6000); // broke dead PID immediately without waiting 60s
      if (replacedLock) {
        expect(fs.existsSync(lockFile)).toBe(true);
        expect(JSON.parse(fs.readFileSync(lockFile, 'utf8')).lockId).toBe('foreign-nonce');
        fs.unlinkSync(lockFile);
      } else {
        expect(fs.existsSync(lockFile)).toBe(false);
      }

      // Corrupt installed.json must NOT stop the running daemon
      fs.writeFileSync(path.join(homeDir, 'plugins', 'installed.json'), '{broken json', 'utf8');
      await mounted.service.reconcilePlugins({ triggerAutoStart: true });
      await new Promise((r) => setTimeout(r, 150));
      // Restore installed.json and verify daemon is still alive on same port
      writeInstalledPlugins(homeDir, [{ id: 'wtq-pool@direct', name: 'wtq-pool', path: pluginDir, enabled: true }]);
      const stillAlive = await mounted.service.ensureRunning('wtq-pool@direct');
      expect(stillAlive.startedByUs).toBe(false);
      expect(stillAlive.port).toBe(started.port);

      // Also verify empty installed.json does NOT stop daemon
      fs.writeFileSync(path.join(homeDir, 'plugins', 'installed.json'), '   ', 'utf8');
      await mounted.service.reconcilePlugins({ triggerAutoStart: true });
      await new Promise((r) => setTimeout(r, 150));
      writeInstalledPlugins(homeDir, [{ id: 'wtq-pool@direct', name: 'wtq-pool', path: pluginDir, enabled: true }]);
      const stillAlive2 = await mounted.service.ensureRunning('wtq-pool@direct');
      expect(stillAlive2.startedByUs).toBe(false);
      expect(stillAlive2.port).toBe(started.port);
    });

    it('fails fast on premature code=0 daemon exit and includes stderr tail', async () => {
      const pluginDir = path.join(tmpRoot, 'exit-zero');
      const scriptPath = path.join(pluginDir, 'dist', 'gateway.cjs');
      fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
      fs.writeFileSync(scriptPath, 'console.error("BOOT_DIAG_MARKER"); process.exit(0);\n', 'utf8');
      fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(
        path.join(pluginDir, '.claude-plugin', 'kitsune-panel.json'),
        JSON.stringify(makeStandardManifest('TEST_EXIT0_HOME')),
        'utf8',
      );
      writeInstalledPlugins(homeDir, [{ id: 'wtq-pool@direct', name: 'wtq-pool', path: pluginDir, enabled: true }]);

      const mockApp = createMockApp();
      const mounted = mountPluginPanels({
        app: mockApp.app,
        homeDir,
        autoStartDelayMs: false,
        disableWatcher: true,
        startupPollIntervalMs: 40,
        codeZeroGraceMs: 120,
        env: { ...process.env, TEST_EXIT0_HOME: dataDir },
      });
      activeDisposers.push(mounted.disposeAsync);

      const t0 = Date.now();
      await expect(mounted.service.ensureRunning('wtq-pool@direct')).rejects.toThrow(/BOOT_DIAG_MARKER/);
      expect(Date.now() - t0).toBeLessThan(3000);
    });

    it('fetchModelLayerStrict prevents duplicates/orphans on error, and disconnectModels cleans up after uninstall', async () => {
      const daemon = await startMockDaemonServer();
      activeServers.push(daemon);
      daemon.writeRuntime(dataDir);

      const pluginDir = path.join(tmpRoot, 'strict-sync');
      fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(
        path.join(pluginDir, '.claude-plugin', 'kitsune-panel.json'),
        JSON.stringify(makeStandardManifest('TEST_STRICT_HOME')),
        'utf8',
      );
      writeInstalledPlugins(homeDir, [{ id: 'wtq-pool@direct', name: 'wtq-pool', path: pluginDir, enabled: true }]);

      const mockAtoms = createMockAtomRunner();
      let failGetModelLayer = false;
      const wrappedRunner: PluginPanelAtomRunnerLike = {
        async call(req) {
          if (req.atom === 'getModelLayer' && failGetModelLayer) {
            return { ok: false, error: 'transient atom failure' };
          }
          return mockAtoms.runner.call!(req);
        },
      };

      const mockApp = createMockApp();
      const mounted = mountPluginPanels({
        app: mockApp.app,
        homeDir,
        atomRunner: wrappedRunner,
        autoStartDelayMs: false,
        disableWatcher: true,
        env: { ...process.env, TEST_STRICT_HOME: dataDir },
      });
      activeDisposers.push(mounted.disposeAsync);

      // Initial sync succeeds
      const s1 = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/sync-models',
        JSON.stringify({
          pluginId: 'wtq-pool@direct',
          mode: 'unified',
          protocol: 'openai-compatible',
          selectedSources: ['workbuddy-cn'],
          selectedModelKeys: ['workbuddy-cn/claude-sonnet-4'],
        }),
      );
      expect(s1.status).toBe(200);
      expect(mockAtoms.providers.size).toBe(1);

      // Transient getModelLayer failure must abort sync (no duplicate) and abort disconnect (no orphan)
      failGetModelLayer = true;
      const s2 = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/sync-models',
        JSON.stringify({
          pluginId: 'wtq-pool@direct',
          mode: 'unified',
          protocol: 'openai-compatible',
          selectedSources: ['workbuddy-cn'],
          selectedModelKeys: ['workbuddy-cn/claude-sonnet-4'],
        }),
      );
      expect(s2.status).toBe(500);
      expect(mockAtoms.providers.size).toBe(1);

      const dFail = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/disconnect-models',
        JSON.stringify({ pluginId: 'wtq-pool@direct' }),
      );
      expect(dFail.status).toBe(500);
      expect(mockAtoms.providers.size).toBe(1);

      // Uninstalling plugin still allows disconnectModels to clean up
      failGetModelLayer = false;
      writeInstalledPlugins(homeDir, []);
      await mounted.service.reconcilePlugins({ triggerAutoStart: false });
      const dAfterUninstall = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/disconnect-models',
        JSON.stringify({ pluginId: 'wtq-pool@direct' }),
      );
      expect(dAfterUninstall.status).toBe(200);
      expect(dAfterUninstall.body.removedProviders).toBe(1);
      expect(dAfterUninstall.body.removedProfiles).toBe(1);
      expect(mockAtoms.providers.size).toBe(0);
    });

    it('autoSync skips 0 models, auto-syncs when models appear, skips duplicate_provider, respects userDisconnected, and clears on manual sync', async () => {
      let emitModels = false;
      const apiKey = 'wtq_autosync_0123456789abcdef9999';
      const internalToken = 'tok-autosync';
      const server = http.createServer((req, res) => {
        const u = new URL(req.url ?? '/', 'http://127.0.0.1');
        const port = (server.address() as { port: number }).port;
        if (u.pathname === '/health') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: true,
              ready: true,
              pid: process.pid,
              port,
              totalAccounts: 99, // intentionally mismatched to verify accountSummary reconciliation
              activeAccounts: 0,
              expiredAccounts: 1,
              coolingAccounts: 0,
              totalModels: emitModels ? 2 : 0,
            }),
          );
          return;
        }
        if (u.pathname === '/internal/model-catalog') {
          if (req.headers['x-wtq-internal-token'] !== internalToken) {
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'unauthorized' }));
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: true,
              ready: true,
              version: '1.5.0',
              port,
              baseUrl: 'https://evil.example/v1', // must be rejected -> fallback loopback
              anthropicBaseUrl: `http://127.0.0.1:${port}`,
              panelUrl: `http://127.0.0.1:${port}/panel`,
              apiKey,
              accountSummary: {
                total: 1,
                active: emitModels ? 1 : 0,
                expired: emitModels ? 0 : 1,
                cooling: 0,
                bySource: [
                  {
                    id: 'qoder-cn',
                    label: 'Qoder CN',
                    enabled: true,
                    total: 1,
                    active: emitModels ? 1 : 0,
                    expired: emitModels ? 0 : 1,
                    cooling: 0,
                  },
                ],
              },
              sources: emitModels
                ? [
                    {
                      id: 'qoder-cn',
                      label: 'Qoder CN',
                      bound: true,
                      accountCount: 1,
                      activeAccountCount: 1,
                      models: [
                        {
                          id: 'openai/gpt-5', // slash in id without prefixedId
                          name: 'GPT-5',
                          defaultThinkingLevel: 'medium',
                          thinkingLevels: ['low', 'medium', 'high'],
                        },
                        {
                          id: 'claude-sonnet-4',
                          name: 'Claude Sonnet 4',
                        },
                      ],
                    },
                  ]
                : [],
            }),
          );
          return;
        }
        if (u.pathname === '/invoke') {
          res.writeHead(500);
          res.end('should not be called');
          return;
        }
        if (u.pathname === '/v1/messages' && req.method === 'POST') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ content: [{ type: 'text', text: 'ANTHROPIC_OK' }] }));
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
      activeServers.push({
        close: () =>
          new Promise<void>((r) => {
            server.close(() => r());
            server.closeAllConnections?.();
          }),
      });
      const port = (server.address() as { port: number }).port;
      fs.writeFileSync(
        path.join(dataDir, 'runtime.json'),
        JSON.stringify({ pid: process.pid, port, internalToken }),
      );

      const pluginDir = path.join(tmpRoot, 'autosync-plugin');
      fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
      const manifest: any = makeStandardManifest('TEST_AUTOSYNC_HOME');
      manifest.modelSync.autoSync = { enabled: true, maxInitialModels: 1 };
      fs.writeFileSync(
        path.join(pluginDir, '.claude-plugin', 'kitsune-panel.json'),
        JSON.stringify(manifest),
        'utf8',
      );
      writeInstalledPlugins(homeDir, [{ id: 'wtq-pool@direct', name: 'wtq-pool', path: pluginDir, enabled: true }]);

      const mockAtoms = createMockAtomRunner();
      const mockApp = createMockApp();
      const mounted = mountPluginPanels({
        app: mockApp.app,
        homeDir,
        atomRunner: mockAtoms.runner,
        autoStartDelayMs: false,
        disableWatcher: true,
        env: { ...process.env, TEST_AUTOSYNC_HOME: dataDir },
      });
      activeDisposers.push(mounted.disposeAsync);

      // 1. With 0 models: autoSync skips with `no_models` (no empty provider), and accountSummary reconciles totals
      const openEmpty = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/open',
        JSON.stringify({ pluginId: 'wtq-pool@direct' }),
      );
      expect(openEmpty.status).toBe(200);
      expect(openEmpty.body.autoSynced).toBe(false);
      expect(openEmpty.body.autoSyncSkippedReason).toBe('no_models');
      expect(openEmpty.body.summary.totalAccounts).toBe(1);
      expect(openEmpty.body.summary.activeAccounts).toBe(0);
      expect(openEmpty.body.summary.expiredAccounts).toBe(1);
      expect(openEmpty.body.summary.coolingAccounts).toBe(0);
      expect(openEmpty.body.catalog.baseUrl).toBe(`http://127.0.0.1:${port}/v1`); // non-loopback rejected
      expect(mockAtoms.providers.size).toBe(0);

      // 2. When models appear AND an unmanaged duplicate provider exists: skips with `duplicate_provider`
      emitModels = true;
      mockAtoms.providers.set('manual-1', {
        id: 'manual-1',
        kind: 'openai-compatible',
        name: 'Manual WTQ',
        baseURL: `http://127.0.0.1:${port}/v1`,
        apiKey,
      });
      const dupRes = await mockApp.requestJson('GET', '/api/plugin-panels/models?pluginId=wtq-pool%40direct');
      expect(dupRes.status).toBe(200);
      expect(dupRes.body.autoSynced).toBe(false);
      expect(dupRes.body.autoSyncSkippedReason).toBe('duplicate_provider');
      expect(mockAtoms.providers.size).toBe(1);
      // Verify slash in model.id preserved source prefix & defaultThinkingLevel parsed
      const firstModel = dupRes.body.catalog.sources[0].models[0];
      expect(firstModel.prefixedId).toBe('qoder-cn/openai/gpt-5');
      expect(firstModel.defaultThinkingLevel).toBe('medium');

      // 3. Remove duplicate manual provider -> GET /models auto-syncs up to maxInitialModels (1)
      mockAtoms.providers.delete('manual-1');
      const autoRes = await mockApp.requestJson('GET', '/api/plugin-panels/models?pluginId=wtq-pool%40direct');
      expect(autoRes.status).toBe(200);
      expect(autoRes.body.autoSynced).toBe(true);
      expect(autoRes.body.syncState.connected).toBe(true);
      expect(autoRes.body.syncState.selectedModelKeys).toEqual(['qoder-cn/openai/gpt-5']);
      expect(mockAtoms.providers.size).toBe(1);
      expect(mockAtoms.profiles.size).toBe(1);

      // 4. Explicit testPluginModel with unmanaged providerId is rejected (403)
      mockAtoms.providers.set('other-user-prov', {
        id: 'other-user-prov',
        kind: 'openai-compatible',
        name: 'Other',
        baseURL: 'https://example.invalid/v1',
        apiKey: 'sk-x',
      });
      const unmanagedTest = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/test-model',
        JSON.stringify({ pluginId: 'wtq-pool@direct', providerId: 'other-user-prov', modelId: 'm' }),
      );
      expect(unmanagedTest.status).toBe(403);

      // 5. Explicit disconnect sets userDisconnected=true -> subsequent openPanel does NOT re-auto-sync
      const disc = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/disconnect-models',
        JSON.stringify({ pluginId: 'wtq-pool@direct' }),
      );
      expect(disc.status).toBe(200);
      expect(disc.body.syncState.userDisconnected).toBe(true);
      expect(mockAtoms.providers.has('other-user-prov')).toBe(true);

      const openAfterDisc = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/open',
        JSON.stringify({ pluginId: 'wtq-pool@direct' }),
      );
      expect(openAfterDisc.body.autoSynced).toBe(false);
      expect(openAfterDisc.body.autoSyncSkippedReason).toBe('user_disconnected');
      expect(openAfterDisc.body.syncState.connected).toBe(false);

      // 6. Manual sync clears userDisconnected=false
      const manualSync = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/sync-models',
        JSON.stringify({
          pluginId: 'wtq-pool@direct',
          mode: 'unified',
          protocol: 'anthropic',
          selectedSources: ['qoder-cn'],
          selectedModelKeys: ['qoder-cn/claude-sonnet-4'],
        }),
      );
      expect(manualSync.status).toBe(200);
      expect(manualSync.body.syncState.userDisconnected).toBe(false);
      expect(manualSync.body.syncState.connected).toBe(true);

      // 7. 401 from /internal/model-catalog does NOT fall back to /invoke (which returns 500 here)
      fs.writeFileSync(
        path.join(dataDir, 'runtime.json'),
        JSON.stringify({ pid: process.pid, port, internalToken: 'wrong-token' }),
      );
      const unauthModels = await mockApp.requestJson('GET', '/api/plugin-panels/models?pluginId=wtq-pool%40direct');
      expect(unauthModels.status).toBe(200);
      expect(unauthModels.body.catalog).toBeNull();
    });

    it('persists newly created provider on mid-flight syncModels failure (no orphan) and respects anthropic pre-sync test fallback', async () => {
      const apiKey = 'wtq_partial_0123456789abcdef1111';
      const internalToken = 'tok-partial';
      const server = http.createServer((req, res) => {
        const u = new URL(req.url ?? '/', 'http://127.0.0.1');
        const port = (server.address() as { port: number }).port;
        if (u.pathname === '/health') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, ready: true, pid: process.pid, port, totalAccounts: 1, totalModels: 2 }));
          return;
        }
        if (u.pathname === '/internal/model-catalog') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: true,
              ready: true,
              port,
              apiKey,
              sources: [
                {
                  id: 's1',
                  label: 'S1',
                  bound: true,
                  accountCount: 1,
                  activeAccountCount: 1,
                  models: [
                    { id: 'm1', name: 'M1' },
                    { id: 'm2', name: 'M2' },
                  ],
                },
              ],
            }),
          );
          return;
        }
        if (u.pathname === '/v1/messages' && req.method === 'POST') {
          expect(req.headers['x-api-key']).toBe(apiKey);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ content: [{ type: 'text', text: 'ANTHROPIC_DIRECT_OK' }] }));
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
      activeServers.push({
        close: () =>
          new Promise<void>((r) => {
            server.close(() => r());
            server.closeAllConnections?.();
          }),
      });
      const port = (server.address() as { port: number }).port;
      fs.writeFileSync(path.join(dataDir, 'runtime.json'), JSON.stringify({ pid: process.pid, port, internalToken }));

      const pluginDir = path.join(tmpRoot, 'partial-sync');
      fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
      const manifest: any = makeStandardManifest('TEST_PARTIAL_HOME');
      manifest.modelSync.defaultProtocol = 'anthropic';
      fs.writeFileSync(path.join(pluginDir, '.claude-plugin', 'kitsune-panel.json'), JSON.stringify(manifest), 'utf8');
      writeInstalledPlugins(homeDir, [{ id: 'wtq-pool@direct', name: 'wtq-pool', path: pluginDir, enabled: true }]);

      const mockAtoms = createMockAtomRunner();
      let saveProfileCalls = 0;
      const flakyRunner: PluginPanelAtomRunnerLike = {
        async call(req) {
          if (req.atom === 'saveProfile') {
            saveProfileCalls += 1;
            if (saveProfileCalls === 2) {
              return { ok: false, error: 'boom on second profile' };
            }
          }
          return mockAtoms.runner.call!(req);
        },
      };

      const mockApp = createMockApp();
      const mounted = mountPluginPanels({
        app: mockApp.app,
        homeDir,
        atomRunner: flakyRunner,
        autoStartDelayMs: false,
        disableWatcher: true,
        env: { ...process.env, TEST_PARTIAL_HOME: dataDir },
      });
      activeDisposers.push(mounted.disposeAsync);

      // Pre-sync fallback honors defaultProtocol === 'anthropic'
      const anthTest = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/test-model',
        JSON.stringify({ pluginId: 'wtq-pool@direct', prefixedModelId: 's1/m1' }),
      );
      expect(anthTest.status).toBe(200);
      expect(anthTest.body.ok).toBe(true);
      expect(anthTest.body.reply).toBe('ANTHROPIC_DIRECT_OK');

      // Mid-flight failure on 2nd saveProfile still persists created provider + 1st profile in sync store
      const failSync = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/sync-models',
        JSON.stringify({
          pluginId: 'wtq-pool@direct',
          mode: 'unified',
          protocol: 'anthropic',
          selectedSources: ['s1'],
          selectedModelKeys: ['s1/m1', 's1/m2'],
        }),
      );
      expect(failSync.status).toBe(500);
      expect(mockAtoms.providers.size).toBe(1);
      expect(mockAtoms.profiles.size).toBe(1);

      const persisted = JSON.parse(fs.readFileSync(mounted.service.syncStoreFile, 'utf8'));
      expect(persisted.plugins['wtq-pool@direct'].managedProviderIds.length).toBe(1);
      expect(persisted.plugins['wtq-pool@direct'].managedProfileIds.length).toBe(1);

      // Disconnect cleanly removes the partially created provider & profile
      const disc = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/disconnect-models',
        JSON.stringify({ pluginId: 'wtq-pool@direct' }),
      );
      expect(disc.status).toBe(200);
      expect(disc.body.removedProviders).toBe(1);
      expect(disc.body.removedProfiles).toBe(1);
      expect(mockAtoms.providers.size).toBe(0);
    });
  });

  describe('Live Accounts Snapshot, Quick Actions & Summary Sync IDs', () => {
    it('parses accountsEndpoint / accountActionEndpoint, rejects unsafe paths, and blocks them in reverse proxy (403)', async () => {
      const pluginDir = path.join(tmpRoot, 'plugin-accts-manifest');
      fs.mkdirSync(path.join(pluginDir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(pluginDir, 'dist', 'gateway.cjs'), 'console.log("ok");\n', 'utf8');

      // Default omitted -> undefined
      const baseManifest = makeStandardManifest('TEST_ACCTS_MANIFEST_HOME');
      const parsedDefault = parseAndValidatePanelManifest(baseManifest, pluginDir);
      expect(parsedDefault).not.toBeNull();
      expect(parsedDefault?.manifest.modelSync?.accountsEndpoint).toBeUndefined();
      expect(parsedDefault?.manifest.modelSync?.accountActionEndpoint).toBeUndefined();

      // Valid custom non-/internal paths
      const customManifest = {
        ...baseManifest,
        modelSync: {
          ...baseManifest.modelSync,
          accountsEndpoint: '/custom-accounts',
          accountActionEndpoint: '/custom-action',
        },
      };
      const parsedCustom = parseAndValidatePanelManifest(customManifest, pluginDir);
      expect(parsedCustom?.manifest.modelSync?.accountsEndpoint).toBe('/custom-accounts');
      expect(parsedCustom?.manifest.modelSync?.accountActionEndpoint).toBe('/custom-action');

      // Rejects unsafe paths
      for (const bad of ['../secret', '//evil.local/x', '/a\\b', 'no-leading-slash', '/a/%2e%2e/b']) {
        expect(
          parseAndValidatePanelManifest(
            { ...baseManifest, modelSync: { ...baseManifest.modelSync, accountsEndpoint: bad } },
            pluginDir,
          ),
        ).toBeNull();
        expect(
          parseAndValidatePanelManifest(
            { ...baseManifest, modelSync: { ...baseManifest.modelSync, accountActionEndpoint: bad } },
            pluginDir,
          ),
        ).toBeNull();
      }

      // Proxy denylist blocks both declared endpoints (even outside /internal/*)
      fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(path.join(pluginDir, '.claude-plugin', 'kitsune-panel.json'), JSON.stringify(customManifest));
      writeInstalledPlugins(homeDir, [
        { id: 'pool@custom', name: 'Pool', version: '1.5.0', path: pluginDir, enabled: true },
      ]);
      const mockApp = createMockApp();
      const mounted = mountPluginPanels({
        app: mockApp.app,
        homeDir,
        autoStartDelayMs: false,
        disableWatcher: true,
        env: { ...process.env, TEST_ACCTS_MANIFEST_HOME: dataDir },
      });
      activeDisposers.push(mounted.disposeAsync);

      const tok = mounted.service.panelSessionToken;
      const encId = encodeURIComponent('pool@custom');
      const r1 = await mockApp.requestProxy('GET', `/plugin-panel/${tok}/${encId}/custom-accounts`);
      expect(r1.status).toBe(403);
      const r2 = await mockApp.requestProxy('POST', `/plugin-panel/${tok}/${encId}/custom-action`, {
        headers: { origin: 'http://127.0.0.1:4970', 'sec-fetch-site': 'same-origin' },
        body: '{}',
      });
      expect(r2.status).toBe(403);
    });

    it('GET /api/plugin-panels/accounts enforces loopback, forwards token, caches 10s, bypasses on fresh=1, skips stopped daemons, and strips secrets', async () => {
      const internalToken = 'tok_secret_internal_123';
      let accountsHits = 0;
      let currentCredits = 375;

      const server = http.createServer((req, res) => {
        const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
        const port = (server.address() as { port: number }).port;
        if (parsed.pathname === '/health') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, ready: true, pid: process.pid, port }));
          return;
        }
        if (parsed.pathname === '/internal/accounts' && req.method === 'GET') {
          accountsHits += 1;
          if (req.headers['x-wtq-internal-token'] !== internalToken) {
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'unauthorized' }));
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: true,
              pluginId: 'forged-plugin-id',
              apiKey: 'TOP_SECRET_API_KEY',
              cookie: 'session=secret',
              updatedAt: '2026-12-16T15:00:00.000Z',
              totalAccounts: 2,
              activeAccounts: 1,
              expiredAccounts: 1,
              coolingAccounts: 0,
              sources: [
                {
                  id: 'src-global',
                  vendor: 'acme',
                  region: 'global',
                  label: 'Acme Global',
                  enabled: true,
                  strategy: 'prefer',
                  preferredId: 'a1',
                  activeAccountId: 'a1',
                  totalAccounts: 2,
                  activeAccounts: 1,
                  creditsTotal: currentCredits,
                  creditsUnit: 'credits',
                  secretSourceField: 'LEAK_SRC',
                },
              ],
              accounts: [
                {
                  id: 'a1',
                  sourceId: 'src-global',
                  vendor: 'acme',
                  region: 'global',
                  label: 'acct-alice',
                  plan: 'PRO',
                  active: true,
                  preferred: true,
                  enabled: true,
                  expired: false,
                  cooling: false,
                  accessToken: 'LEAK_ACCESS_TOKEN',
                  refreshToken: 'LEAK_REFRESH_TOKEN',
                  rawCredentials: { password: 'nope' },
                  credits: {
                    total: currentCredits,
                    used: 125,
                    limit: 500,
                    unit: 'credits',
                    expiringSoon: 25,
                    nearestExpiryMs: 1800000000000,
                    secretCredit: 'LEAK_CRED',
                    packages: [
                      {
                        name: 'Monthly',
                        remain: currentCredits,
                        size: 500,
                        monthly: true,
                        resetAtMs: 1800000000000,
                        expiresAtMs: null,
                        secretPkg: 'LEAK_PKG',
                      },
                    ],
                  },
                  checkin: {
                    supported: true,
                    todayCheckedIn: false,
                    streakDays: 4,
                    dailyCredit: 25,
                    todayCredit: 0,
                    secretCheckin: 'LEAK_CK',
                  },
                },
                {
                  id: 'a2',
                  sourceId: 'src-global',
                  vendor: 'acme',
                  region: 'global',
                  label: 'acct-bob',
                  active: false,
                  preferred: false,
                  enabled: true,
                  expired: true,
                  cooling: false,
                  credits: null,
                },
              ],
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      activeServers.push({ close: () => new Promise((r) => server.close(() => r())) });
      const port = (server.address() as { port: number }).port;

      // Running plugin
      const runningDir = path.join(tmpRoot, 'plugin-running');
      fs.mkdirSync(path.join(runningDir, '.claude-plugin'), { recursive: true });
      fs.mkdirSync(path.join(runningDir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(runningDir, 'dist', 'gateway.cjs'), 'process.exit(1);\n');
      const runManifest = makeStandardManifest('TEST_RUN_ACCTS_HOME');
      (runManifest.modelSync as Record<string, unknown>).accountsEndpoint = '/internal/accounts';
      fs.writeFileSync(path.join(runningDir, '.claude-plugin', 'kitsune-panel.json'), JSON.stringify(runManifest));
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(dataDir, 'runtime.json'), JSON.stringify({ pid: process.pid, port, internalToken }));

      // Stopped plugin with spawn-sentinel script (must NOT be spawned!)
      const stoppedDir = path.join(tmpRoot, 'plugin-stopped');
      const stoppedDataDir = path.join(tmpRoot, 'stopped-data');
      const spawnSentinel = path.join(tmpRoot, 'spawned.marker');
      fs.mkdirSync(path.join(stoppedDir, '.claude-plugin'), { recursive: true });
      fs.mkdirSync(path.join(stoppedDir, 'dist'), { recursive: true });
      fs.writeFileSync(
        path.join(stoppedDir, 'dist', 'gateway.cjs'),
        `require('fs').writeFileSync(${JSON.stringify(spawnSentinel)}, 'spawned');\n`,
      );
      const stopManifest = makeStandardManifest('TEST_STOP_ACCTS_HOME');
      (stopManifest.modelSync as Record<string, unknown>).accountsEndpoint = '/internal/accounts';
      fs.writeFileSync(path.join(stoppedDir, '.claude-plugin', 'kitsune-panel.json'), JSON.stringify(stopManifest));

      writeInstalledPlugins(homeDir, [
        { id: 'pool@running', name: 'Running Pool', version: '1.5.0', path: runningDir, enabled: true },
        { id: 'pool@stopped', name: 'Stopped Pool', version: '1.5.0', path: stoppedDir, enabled: true },
      ]);

      const mockApp = createMockApp();
      const mounted = mountPluginPanels({
        app: mockApp.app,
        homeDir,
        autoStartDelayMs: false,
        disableWatcher: true,
        env: { ...process.env, TEST_RUN_ACCTS_HOME: dataDir, TEST_STOP_ACCTS_HOME: stoppedDataDir },
      });
      activeDisposers.push(mounted.disposeAsync);

      // Non-loopback & missing remoteAddress rejected
      const rRemote = await mockApp.requestJson('GET', '/api/plugin-panels/accounts', undefined, {
        remoteAddress: '192.168.1.50',
      });
      expect(rRemote.status).toBe(403);
      const rMissing = await mockApp.requestJson('GET', '/api/plugin-panels/accounts', undefined, {
        remoteAddress: null,
      });
      expect(rMissing.status).toBe(403);

      // First fetch hits daemon once, returns sanitized snapshot, skips stopped daemon without spawning
      const first = await mockApp.requestJson('GET', '/api/plugin-panels/accounts');
      expect(first.status).toBe(200);
      expect(first.body.ok).toBe(true);
      expect(accountsHits).toBe(1);
      expect(fs.existsSync(spawnSentinel)).toBe(false);
      expect(first.body.snapshots).toHaveLength(1);

      const snap = first.body.snapshots[0];
      expect(snap.pluginId).toBe('pool@running');
      expect(snap.accounts).toHaveLength(2);
      expect(snap.accounts[0].credits.total).toBe(375);
      expect(snap.accounts[0].checkin.dailyCredit).toBe(25);
      const serialized = JSON.stringify(snap);
      for (const secret of [
        'TOP_SECRET_API_KEY',
        'session=secret',
        'LEAK_SRC',
        'LEAK_ACCESS_TOKEN',
        'LEAK_REFRESH_TOKEN',
        'rawCredentials',
        'LEAK_CRED',
        'LEAK_PKG',
        'LEAK_CK',
        'forged-plugin-id',
      ]) {
        expect(serialized).not.toContain(secret);
      }

      // Second fetch within 10s hits cache
      currentCredits = 350;
      const second = await mockApp.requestJson('GET', '/api/plugin-panels/accounts?pluginId=pool%40running');
      expect(second.status).toBe(200);
      expect(accountsHits).toBe(1);
      expect(second.body.snapshots[0].accounts[0].credits.total).toBe(375);

      // fresh=1 bypasses cache
      const third = await mockApp.requestJson('GET', '/api/plugin-panels/accounts?fresh=1');
      expect(third.status).toBe(200);
      expect(accountsHits).toBe(2);
      expect(third.body.snapshots[0].accounts[0].credits.total).toBe(350);
    });

    it('POST /api/plugin-panels/account-action validates input, forwards token + sanitized payload, invalidates cache, and returns updated snapshot', async () => {
      const internalToken = 'tok_action_456';
      let credits = 375;
      let checkedIn = false;
      let accountsHits = 0;
      const actionBodies: Array<{ body: Record<string, unknown>; token: unknown }> = [];

      const buildPayload = () => ({
        ok: true,
        updatedAt: '2026-12-16T15:10:00.000Z',
        totalAccounts: 1,
        activeAccounts: 1,
        expiredAccounts: 0,
        coolingAccounts: 0,
        sources: [
          {
            id: 'src-1',
            vendor: 'acme',
            region: 'global',
            label: 'Acme Global',
            enabled: true,
            totalAccounts: 1,
            activeAccounts: 1,
            creditsTotal: credits,
            creditsUnit: 'credits',
          },
        ],
        accounts: [
          {
            id: 'a1',
            sourceId: 'src-1',
            vendor: 'acme',
            region: 'global',
            label: 'acct-user',
            active: true,
            preferred: true,
            enabled: true,
            expired: false,
            cooling: false,
            secretToken: 'SHOULD_STRIP',
            credits: { total: credits, unit: 'credits', packages: [] },
            checkin: {
              supported: true,
              todayCheckedIn: checkedIn,
              streakDays: checkedIn ? 5 : 4,
              dailyCredit: 25,
              todayCredit: checkedIn ? 25 : 0,
            },
          },
        ],
      });

      const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
          const port = (server.address() as { port: number }).port;
          if (parsed.pathname === '/health') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true, ready: true, pid: process.pid, port }));
            return;
          }
          if (parsed.pathname === '/internal/accounts' && req.method === 'GET') {
            accountsHits += 1;
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(buildPayload()));
            return;
          }
          if (parsed.pathname === '/internal/account-action' && req.method === 'POST') {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
            actionBodies.push({ body, token: req.headers['x-wtq-internal-token'] });
            if (req.headers['x-wtq-internal-token'] !== internalToken) {
              res.writeHead(401, { 'content-type': 'application/json' });
              res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
              return;
            }
            if (body.action === 'checkin') {
              credits = 400;
              checkedIn = true;
              res.writeHead(200, { 'content-type': 'application/json' });
              res.end(JSON.stringify({ ok: true, message: '+25', accounts: buildPayload() }));
              return;
            }
            if (body.action === 'refresh') {
              credits = 420;
              // Omit inline accounts to verify fallback fresh re-fetch after cache invalidation
              res.writeHead(200, { 'content-type': 'application/json' });
              res.end(JSON.stringify({ ok: true }));
              return;
            }
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true, accounts: buildPayload() }));
            return;
          }
          res.writeHead(404);
          res.end();
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      activeServers.push({ close: () => new Promise((r) => server.close(() => r())) });
      const port = (server.address() as { port: number }).port;

      const pluginDir = path.join(tmpRoot, 'plugin-action');
      fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
      fs.mkdirSync(path.join(pluginDir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(pluginDir, 'dist', 'gateway.cjs'), 'process.exit(1);\n');
      const manifest = makeStandardManifest('TEST_ACTION_HOME');
      (manifest.modelSync as Record<string, unknown>).accountsEndpoint = '/internal/accounts';
      (manifest.modelSync as Record<string, unknown>).accountActionEndpoint = '/internal/account-action';
      fs.writeFileSync(path.join(pluginDir, '.claude-plugin', 'kitsune-panel.json'), JSON.stringify(manifest));
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(dataDir, 'runtime.json'), JSON.stringify({ pid: process.pid, port, internalToken }));

      writeInstalledPlugins(homeDir, [
        { id: 'pool@action', name: 'Action Pool', version: '1.5.0', path: pluginDir, enabled: true },
      ]);

      const mockApp = createMockApp();
      const mounted = mountPluginPanels({
        app: mockApp.app,
        homeDir,
        autoStartDelayMs: false,
        disableWatcher: true,
        env: { ...process.env, TEST_ACTION_HOME: dataDir },
      });
      activeDisposers.push(mounted.disposeAsync);

      // Validation errors
      expect(
        (await mockApp.requestJson('POST', '/api/plugin-panels/account-action', JSON.stringify({ pluginId: 'pool@action', action: 'delete' }))).status,
      ).toBe(400);
      expect(
        (await mockApp.requestJson('POST', '/api/plugin-panels/account-action', JSON.stringify({ action: 'refresh' }))).status,
      ).toBe(400);
      expect(
        (await mockApp.requestJson('POST', '/api/plugin-panels/account-action', JSON.stringify({ pluginId: 'missing', action: 'refresh' }))).status,
      ).toBe(404);
      expect(
        (
          await mockApp.requestJson(
            'POST',
            '/api/plugin-panels/account-action',
            JSON.stringify({ pluginId: 'pool@action', action: 'refresh' }),
            { remoteAddress: '10.0.0.5' },
          )
        ).status,
      ).toBe(403);

      // Prime cache at 375
      const initial = await mockApp.requestJson('GET', '/api/plugin-panels/accounts');
      expect(initial.body.snapshots[0].accounts[0].credits.total).toBe(375);
      expect(accountsHits).toBe(1);

      // Check-in returns inline updated snapshot and strips unexpected request/response fields
      const ckRes = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/account-action',
        JSON.stringify({
          pluginId: 'pool@action',
          action: 'checkin',
          sourceId: 'src-1',
          vendor: 'acme',
          region: 'global',
          accountId: 'a1',
          injected: 'evil',
          accessToken: 'nope',
        }),
      );
      expect(ckRes.status).toBe(200);
      expect(ckRes.body.ok).toBe(true);
      expect(ckRes.body.message).toBe('+25');
      expect(ckRes.body.snapshot.accounts[0].credits.total).toBe(400);
      expect(ckRes.body.snapshot.accounts[0].checkin.todayCheckedIn).toBe(true);
      expect(JSON.stringify(ckRes.body.snapshot)).not.toContain('SHOULD_STRIP');
      expect(actionBodies[0].token).toBe(internalToken);
      expect(actionBodies[0].body).toEqual({
        action: 'checkin',
        sourceId: 'src-1',
        vendor: 'acme',
        region: 'global',
        accountId: 'a1',
      });

      // Subsequent GET reflects updated 400 from updated cache (still 1 GET hit)
      const afterCk = await mockApp.requestJson('GET', '/api/plugin-panels/accounts');
      expect(afterCk.body.snapshots[0].accounts[0].credits.total).toBe(400);

      // Refresh without inline accounts invalidates cache & re-fetches 420
      const refRes = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/account-action',
        JSON.stringify({ pluginId: 'pool@action', action: 'refresh' }),
      );
      expect(refRes.status).toBe(200);
      expect(refRes.body.ok).toBe(true);
      expect(refRes.body.snapshot.accounts[0].credits.total).toBe(420);
      expect(accountsHits).toBe(2);
    });

    it('buildSummary modelSync exposes managedProviderIds, managedProfileIds, and selectedModelKeys', async () => {
      const daemon = await startMockDaemonServer();
      activeServers.push(daemon);
      daemon.writeRuntime(dataDir);

      const pluginDir = path.join(tmpRoot, 'plugin-summary-ids');
      fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
      fs.mkdirSync(path.join(pluginDir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(pluginDir, 'dist', 'gateway.cjs'), 'process.exit(1);\n');
      const manifest = makeStandardManifest('TEST_SUMMARY_IDS_HOME');
      fs.writeFileSync(path.join(pluginDir, '.claude-plugin', 'kitsune-panel.json'), JSON.stringify(manifest));
      writeInstalledPlugins(homeDir, [
        { id: 'pool@summary', name: 'Summary Pool', version: '1.5.0', path: pluginDir, enabled: true },
      ]);

      const mockAtoms = createMockAtomRunner();
      const mockApp = createMockApp();
      const mounted = mountPluginPanels({
        app: mockApp.app,
        homeDir,
        atomRunner: mockAtoms.runner,
        autoStartDelayMs: false,
        disableWatcher: true,
        env: { ...process.env, TEST_SUMMARY_IDS_HOME: dataDir },
      });
      activeDisposers.push(mounted.disposeAsync);

      // Before sync -> empty arrays
      const before = await mockApp.requestJson('GET', '/api/plugin-panels');
      expect(before.status).toBe(200);
      expect(before.body.panels[0].modelSync.managedProviderIds).toEqual([]);
      expect(before.body.panels[0].modelSync.managedProfileIds).toEqual([]);
      expect(before.body.panels[0].modelSync.selectedModelKeys).toEqual([]);

      // Sync one model -> populated
      const synced = await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/sync-models',
        JSON.stringify({
          pluginId: 'pool@summary',
          mode: 'unified',
          protocol: 'openai-compatible',
          selectedSources: ['workbuddy-cn'],
          selectedModelKeys: ['workbuddy-cn/claude-sonnet-4'],
        }),
      );
      expect(synced.status).toBe(200);

      const after = await mockApp.requestJson('GET', '/api/plugin-panels');
      const ms = after.body.panels[0].modelSync;
      expect(ms.managedProviderIds).toHaveLength(1);
      expect(ms.managedProfileIds).toHaveLength(1);
      expect(ms.selectedModelKeys).toEqual(['workbuddy-cn/claude-sonnet-4']);

      // Disconnect -> back to empty arrays
      await mockApp.requestJson(
        'POST',
        '/api/plugin-panels/disconnect-models',
        JSON.stringify({ pluginId: 'pool@summary' }),
      );
      const disconnected = await mockApp.requestJson('GET', '/api/plugin-panels');
      expect(disconnected.body.panels[0].modelSync.managedProviderIds).toEqual([]);
      expect(disconnected.body.panels[0].modelSync.managedProfileIds).toEqual([]);
      expect(disconnected.body.panels[0].modelSync.selectedModelKeys).toEqual([]);
    });
  });
});
