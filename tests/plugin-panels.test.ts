import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  maskApiKey,
  mountPluginPanels,
  parseAndValidatePanelManifest,
  resolveDaemonCommand,
  resolvePluginDataDir,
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
  ): Promise<MockJsonResponse> {
    const parsed = new URL(url, 'http://127.0.0.1:4970');
    const handler = method === 'GET' ? getRoutes.get(parsed.pathname) : postRoutes.get(parsed.pathname);
    if (!handler) {
      return { status: 404, body: { ok: false, error: `No route for ${method} ${parsed.pathname}` } };
    }
    let result: MockJsonResponse = { status: 200, body: null };
    const ctx: PluginPanelRouteContext = {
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

  async function requestProxy(
    method: string,
    urlPath: string,
    opts: {
      headers?: Record<string, string>;
      body?: string;
      remoteAddress?: string;
    } = {},
  ): Promise<Response> {
    const fullUrl = urlPath.startsWith('http://') ? urlPath : `http://127.0.0.1:4970${urlPath}`;
    const parsed = new URL(fullUrl);
    const matched = allRoutes.find((r) => {
      if (r.pattern.endsWith('/*')) {
        const prefix = r.pattern.slice(0, -2);
        const segs = prefix.split('/').filter(Boolean);
        const actual = parsed.pathname.split('/').filter(Boolean);
        return actual.length > segs.length && actual[0] === segs[0];
      }
      const segs = r.pattern.split('/').filter(Boolean);
      const actual = parsed.pathname.split('/').filter(Boolean);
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
      ...(opts.body !== undefined && method !== 'GET' && method !== 'HEAD' ? { body: opts.body } : {}),
    });

    const ctx: PluginPanelRouteContext = {
      req: {
        query: (name: string) => parsed.searchParams.get(name) ?? undefined,
        text: async () => opts.body ?? '',
        method,
        url: fullUrl,
        raw: rawReq,
        header: (name: string) => reqHeaders.get(name) ?? undefined,
        arrayBuffer: async () => new TextEncoder().encode(opts.body ?? '').buffer,
      },
      env: {
        incoming: {
          socket: {
            remoteAddress: opts.remoteAddress ?? '127.0.0.1',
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

      // GET /api/plugin-panels/models detects drift before ensureRunning
      const driftedRes = await mockApp.requestJson('GET', '/api/plugin-panels/models?pluginId=wtq-pool%40direct');
      expect(driftedRes.status).toBe(200);
      expect(driftedRes.body.syncState.endpointDrifted).toBe(true);

      // ensureRunning automatically reconciles the drifted provider!
      await mounted.service.ensureRunning('wtq-pool@direct');
      expect(mockAtoms.providers.get(provId)?.baseURL).toBe(`http://127.0.0.1:${daemonB.port}/v1`);
      expect(mockAtoms.providers.get(provId)?.apiKey).toBe(daemonB.apiKey);
      expect(broadcastSpy).toHaveBeenCalledTimes(1);

      const postReconcileRes = await mockApp.requestJson(
        'GET',
        '/api/plugin-panels/models?pluginId=wtq-pool%40direct',
      );
      expect(postReconcileRes.body.syncState.endpointDrifted).toBe(false);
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

      // 4. Empty subpath `/plugin-panel/<token>/<encodedId>` maps to manifest.entry (`/panel`)
      const baseRes = await mockApp.requestProxy(
        'GET',
        `/plugin-panel/${mounted.service.panelSessionToken}/wtq-pool%40direct`,
      );
      expect(baseRes.status).toBe(200);
      expect(await baseRes.text()).toContain('panel query=');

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
      expect(mockApp.allRoutes.map((r) => r.pattern)).toEqual([
        '/plugin-panel/:sessionToken/:encodedId',
        '/plugin-panel/:sessionToken/:encodedId/*',
      ]);

      const res = await mockApp.requestJson('GET', '/api/plugin-panels');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true, panels: [] });
    });

    it('electron/main.ts allows loopback subframe redirects in will-redirect while guarding main-frame redirects', () => {
      const mainTs = fs.readFileSync(path.join(repoRoot, 'electron', 'main.ts'), 'utf8');
      const idx = mainTs.indexOf("contents.on('will-redirect'");
      expect(idx).toBeGreaterThan(-1);
      const block = mainTs.slice(idx, idx + 700);
      expect(block).toContain('isMainFrame');
      expect(block).toContain('isLocalAppRequestAllowed');
      expect(block).toContain('isAllowedRendererUrl');
    });
  });
});
