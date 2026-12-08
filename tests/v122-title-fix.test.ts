import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  mountWorklog,
  type WorklogHonoAppLike,
  type WorklogHostLike,
  type WorklogRouteContext,
} from '../server/worklog';
import { DEFAULT_TITLE_GEN_CONFIG } from '../shared/v122-types';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverMainPath = path.join(root, 'vendor', 'server-main.cjs');
const serverShimPath = path.join(root, 'vendor', 'server-shim.cjs');

/** Extract a function/method declaration starting at `startIdx`, skipping any default `{}` inside `(...)`. */
function extractBalancedBlock(src: string, startIdx: number): string {
  const parenOpen = src.indexOf('(', startIdx);
  let scanFrom = startIdx;
  if (parenOpen !== -1) {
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
      else if (ch === '/') inRegex = false;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '/' && src[i - 1] !== '*' && !/[a-zA-Z0-9_$)\]]/.test(src[i - 1] ?? '')) {
      inRegex = true;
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
  const getRoutes = new Map<string, (c: WorklogRouteContext) => unknown>();
  const postRoutes = new Map<string, (c: WorklogRouteContext) => unknown>();

  const app: WorklogHonoAppLike = {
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
    const ctx: WorklogRouteContext = {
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

describe('v1.2.2 purify-server.mjs sandbox patching, idempotency & syntax', () => {
  let patchedSrc = '';

  it('patches a copy of vendor/server-main.cjs cleanly (Pass 1), is 100% idempotent (Pass 2), and passes vm.Script', async () => {
    // Dynamically import purifyServerMainContent without triggering CLI side effects.
    const modPath = '../scripts/purify-server.mjs';
    const mod = (await import(modPath)) as {
      purifyServerMainContent: (
        src: string,
        targetVersion?: string,
      ) => { src: string; changed: boolean; report: Record<string, unknown> };
    };
    expect(typeof mod.purifyServerMainContent).toBe('function');

    const original = fs.readFileSync(serverMainPath, 'utf8');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-v122-purify-'));
    try {
      const sandboxFile = path.join(tmpDir, 'server-main.cjs');
      fs.writeFileSync(sandboxFile, original, 'utf8');

      // Pass 1 against isolated sandbox copy
      const pass1 = mod.purifyServerMainContent(fs.readFileSync(sandboxFile, 'utf8'));
      fs.writeFileSync(sandboxFile, pass1.src, 'utf8');
      patchedSrc = pass1.src;

      const requiredKeys = [
        'worklogMount',
        'worklogDispose',
        'ttfbRecord',
        'ttfbExpose',
        'titleThinkPayDefault',
        'titleThinkPayNormalize',
        'qgnPaymentLocal',
        'qgnEngineLocal',
        'titleConfigOZn',
        'titleC8iNoRetry',
        'matrixAdapterTitleHooks',
        'kpnIgnoreOneShot',
        'jpnIgnoreOneShot',
        'statusDirtyIgnoreOneShot',
        'baselineStatusIgnoreOneShot',
        'dynTitleLocalSilent',
        'a1aTitleHarness',
      ];
      for (const key of requiredKeys) {
        expect(['patched', 'already-patched']).toContain(pass1.report[key]);
      }

      // Pass 2 idempotency check
      const pass2 = mod.purifyServerMainContent(fs.readFileSync(sandboxFile, 'utf8'));
      expect(pass2.changed).toBe(false);
      expect(pass2.src).toBe(pass1.src);

      // Full bundle JS syntax verification via vm.Script
      expect(() => new vm.Script(pass1.src, { filename: 'sandbox-server-main.cjs' })).not.toThrow();

      // Verify default thinkPay was updated to "account"
      expect(pass1.src).toContain(
        ',"thinkModel":"","thinkModelDup":"","thinkPay":"account","briefAt":"09:00"',
      );
      expect(pass1.src).toContain(
        '"thinkPay":_Lt["includes"](g4["thinkPay"])?g4["thinkPay"]:b10["thinkPay"]??"account"',
      );

      // Verify vendor/server-shim.cjs remains free of title/worklog hooks
      const shimSrc = fs.readFileSync(serverShimPath, 'utf8');
      expect(shimSrc).not.toContain('__kitsuneTitleConfig');
      expect(shimSrc).not.toContain('worklog');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Qgn.payment never returns route:"cloud" in local/portable mode and Qgn.engine treats auto as account in portable mode', () => {
    expect(patchedSrc.length).toBeGreaterThan(0);

    const paymentStart = patchedSrc.indexOf('async["payment"](a10,b10){');
    expect(paymentStart).toBeGreaterThan(-1);
    const paymentCode = extractBalancedBlock(patchedSrc, paymentStart);

    const engineStart = patchedSrc.indexOf('["engine"](a10){let b10=this["host"]();');
    expect(engineStart).toBeGreaterThan(-1);
    const engineCode = extractBalancedBlock(patchedSrc, engineStart);

    const sayLogs: string[] = [];
    const envState: Record<string, string | undefined> = { JAY_LITE_PORTABLE: '1' };
    let capResponse: Record<string, unknown> = { ok: false, code: 'not-cloud' };
    let capCalls = 0;
    const fgnCalls: Array<{ pay: string; info: unknown }> = [];

    const sandbox: Record<string, unknown> = {
      process: { env: envState },
      Fgn: (pay: string, info: unknown) => {
        fgnCalls.push({ pay, info });
        return pay === 'account' ? { agent: 'antigravity', own: true } : { agent: 'claude', own: false };
      },
      g5r: (_host: unknown, jayAgent: unknown) => ({ jayAgent }),
    };

    const QgnHarness = vm.runInNewContext(
      `(class QgnHarness {
        constructor(deps) {
          this.machines = deps.machines;
          this.say = deps.say;
          this.host = deps.host;
          this.jayAgent = deps.jayAgent;
        }
        ${paymentCode}
        ${engineCode}
      })`,
      sandbox,
    ) as new (deps: Record<string, unknown>) => {
      payment: (pay: string, sess: string) => Promise<Record<string, unknown>>;
      engine: (pay: string) => Record<string, unknown>;
    };

    const qgn = new QgnHarness({
      machines: {
        matrixTurnCapability: async () => {
          capCalls += 1;
          return capResponse;
        },
      },
      say: (m: string) => sayLogs.push(m),
      host: () => ({ id: 'mock-host' }),
      jayAgent: () => null,
    });

    return (async () => {
      // 1) "account" -> always local
      expect(await qgn.payment('account', 's1')).toEqual({
        route: 'local',
        says: "this computer's own agent login",
      });
      expect(capCalls).toBe(0);

      // 2) "auto" in portable mode -> local immediately, never touches cloud capability
      expect(await qgn.payment('auto', 's2')).toEqual({
        route: 'local',
        says: "this computer's own agent login",
      });
      expect(capCalls).toBe(0);

      // 3) "auto" outside portable mode when capability returns not-cloud -> local (NEVER cloud!)
      envState.JAY_LITE_PORTABLE = '';
      capResponse = { ok: false, code: 'not-cloud' };
      expect(await qgn.payment('auto', 's3')).toEqual({
        route: 'local',
        says: "this computer's own agent login",
      });
      expect(capCalls).toBe(1);

      // 4) "auto" outside portable mode when capability returns transient error -> local (NEVER cloud!)
      capResponse = { ok: false, code: 'unreachable' };
      expect(await qgn.payment('auto', 's4')).toEqual({
        route: 'local',
        says: "this computer's own agent login",
      });
      expect(sayLogs.some((m) => m.includes('unreachable'))).toBe(true);

      // 5) "space" when not-cloud -> refused (NEVER cloud!)
      capResponse = { ok: false, code: 'not-cloud' };
      const refused = await qgn.payment('space', 's5');
      expect(refused).toHaveProperty('refused');
      expect(refused.route).toBeUndefined();

      // 6) Qgn.engine("auto") in portable mode resolves via "account" (picks signed-in local agent)
      envState.JAY_LITE_PORTABLE = '1';
      expect(qgn.engine('auto')).toEqual({ agent: 'antigravity', own: true });
      expect(fgnCalls[fgnCalls.length - 1]?.pay).toBe('account');
    })();
  });

  it('dyn.nameSession/runTurn/release and A1a honor __kitsuneTitleConfig, avoid cross-agent model mismatch, force local route, and silence oneShotSessions', async () => {
    expect(patchedSrc.length).toBeGreaterThan(0);

    const nameStart = patchedSrc.indexOf('async["nameSession"](a10,b10={}){');
    expect(nameStart).toBeGreaterThan(-1);
    const nameCode = extractBalancedBlock(patchedSrc, nameStart);

    const runTurnStart = patchedSrc.indexOf('async["runTurn"](b10,g4,j10){let _isT=g4==="session title"', nameStart);
    expect(runTurnStart).toBeGreaterThan(-1);
    const runTurnCode = extractBalancedBlock(patchedSrc, runTurnStart);

    const releaseStart = patchedSrc.indexOf('["release"](a10){Q7e(a10)', runTurnStart);
    expect(releaseStart).toBeGreaterThan(-1);
    const releaseCode = extractBalancedBlock(patchedSrc, releaseStart);

    const a1aStart = patchedSrc.indexOf('function A1a(b10,c10={}){');
    expect(a1aStart).toBeGreaterThan(-1);
    const a1aCode = extractBalancedBlock(patchedSrc, a1aStart);

    let uuidSeq = 0;
    const promptCalls: Array<{ req: Record<string, unknown>; opts: unknown; wasInOneShotAtPrompt: boolean }> = [];
    const notedOrigins: Array<{ sessionKey: string; taskId: string; origin: Record<string, unknown> }> = [];
    const discarded: string[] = [];
    const oneShotSessions = new Set<string>();
    const runnableAgents = new Set<string>(['antigravity', 'codex']);
    let engineAccountResult: Record<string, unknown> = { agent: 'antigravity', own: true };
    let promptShouldThrow = false;

    const mockHost = {
      oneShotSessions,
      runnable: (agent: string) => runnableAgents.has(agent),
      background: (key: string, on: boolean) => {
        if (on) oneShotSessions.add(key);
        else oneShotSessions.delete(key);
      },
      discard: async (key: string) => {
        discarded.push(key);
        oneShotSessions.delete(key);
      },
      noteOrigin: (sessionKey: string, taskId: string, origin: Record<string, unknown>) => {
        notedOrigins.push({ sessionKey, taskId, origin });
      },
      stop: () => {},
      prompt: async (req: Record<string, unknown>, opts: unknown) => {
        if (promptShouldThrow) throw new Error('spawn failed');
        const preset = (opts as { presetSessionId?: string } | undefined)?.presetSessionId ?? 'fallback';
        const sessionKey = `${String(req.agent)}:${preset}`;
        const taskId = `task-${++uuidSeq}`;
        promptCalls.push({ req, opts, wasInOneShotAtPrompt: oneShotSessions.has(sessionKey) });
        return { sessionKey, taskId };
      },
    };

    const gThis: Record<string, unknown> = {};
    const sandbox: Record<string, unknown> = {
      globalThis: gThis,
      setTimeout,
      clearTimeout,
      V1d: 300,
      z1d: 5000,
      Tb: '\u3010Matrix\u3011',
      GG: { 'session title': '会话起名' },
      HY: { userId: 'bot', label: 'Bot', role: 'member' },
      IVr: { randomUUID: () => `uuid-${++uuidSeq}` },
      Y1d: (sk: string) => sk.slice(0, Math.max(0, sk.indexOf(':'))),
      HTe: () => {},
      Q7e: () => {},
      Nx: () => [{ id: 'gemini-3-flash' }],
      cU: async () => {},
      CUe: (agent: string, pay: string) => pay === 'account' && agent !== 'claude' && agent !== 'antigravity',
      y5r: (agent: string) =>
        agent === 'antigravity'
          ? ['gemini-3-flash', 'gemini-3-pro']
          : agent === 'claude'
            ? ['claude-haiku-4-5', 'claude-sonnet-4-5']
            : ['gpt-5.3-codex-spark'],
      EUe: (agent: string) =>
        agent === 'antigravity'
          ? 'gemini-3-flash'
          : agent === 'claude'
            ? 'claude-haiku-4-5'
            : null,
      LBa: (agent: string, model: string) => (agent === 'antigravity' && model === 'gemini-3-flash' ? ['low', 'high'] : []),
    };

    const { DynHarness, A1a } = vm.runInNewContext(
      `class DynHarness {
        constructor(deps) {
          this.host = deps.host;
          this.store = deps.store;
          this.thinker = deps.thinker;
          this.workdir = deps.workdir;
          this.say = deps.say;
          this.waits = new Map();
          this.live = new Set();
          this.agent = 'claude';
        }
        persist() { return Promise.resolve(); }
        estimate() { return 0.001; }
        overSpaceBudget() { return false; }
        ${nameCode}
        ${runTurnCode}
        ${releaseCode}
      }
      ${a1aCode}
      ({ DynHarness, A1a })`,
      sandbox,
    ) as { DynHarness: new (deps: Record<string, unknown>) => any; A1a: (b: any, c?: any) => any };

    let paymentCalls = 0;
    const dyn = new DynHarness({
      host: () => mockHost,
      store: { settings: () => ({ thinkPay: 'auto', budgetUsd: 30 }) },
      thinker: {
        own: new Set<string>(),
        noteSpend: () => {},
        engine: (pay: string) => (pay === 'account' ? engineAccountResult : { agent: 'claude', own: false }),
        payment: async () => {
          paymentCalls += 1;
          return { route: 'cloud', userToken: 'should-never-be-used' };
        },
      },
      workdir: () => '/tmp/demo',
      say: () => {},
    });

    const rqt = A1a(dyn, { settleMs: 0 });

    // Helper: auto-settle any queued wait in dyn.waits
    const autoResolveNextWait = (text: string) => {
      const iv = setInterval(() => {
        for (const [sk, entry] of dyn.waits.entries()) {
          clearTimeout(entry.timer);
          dyn.waits.delete(sk);
          entry.resolve({ ok: true, sessionKey: sk, text });
          clearInterval(iv);
        }
      }, 5);
    };

    // Case 1: Disabled via __kitsuneTitleConfig.enabled = false -> zero turns started, retry: false
    gThis.__kitsuneTitleConfig = { enabled: false, agentId: '', modelId: '' };
    expect(rqt.ready()).toBe(false);
    expect(await rqt.complete('hello')).toEqual({ ok: false, reason: 'off', retry: false });
    expect(await dyn.nameSession('hello', { agent: 'antigravity', model: 'gemini-3-flash' })).toEqual({
      ok: false,
      reason: 'off',
      retry: false,
    });
    expect(await dyn.runTurn({ prompt: 'hello', sessionKey: null }, 'session title', 500)).toEqual({
      ok: false,
      reason: 'off',
      retry: false,
    });
    expect(promptCalls.length).toBe(0);

    // Case 2: Explicit user config (agentId: codex, modelId: gpt-5.3-codex-spark)
    gThis.__kitsuneTitleConfig = { enabled: true, agentId: 'codex', modelId: 'gpt-5.3-codex-spark' };
    expect(rqt.ready()).toBe(true);
    autoResolveNextWait('实现自动起名设置');
    const r2 = await rqt.complete('please implement auto title settings');
    expect(r2).toEqual({ ok: true, reply: '实现自动起名设置' });
    expect(promptCalls.length).toBe(1);
    const call2 = promptCalls[0];
    expect(call2.wasInOneShotAtPrompt).toBe(true);
    expect(call2.req.agent).toBe('codex');
    expect(call2.req.model).toBe('gpt-5.3-codex-spark');
    expect(call2.req.route).toBe('local');
    expect(call2.req.userToken).toBeUndefined();
    expect(call2.req.spaceCreditOnly).toBeUndefined();
    expect(call2.req.author).toBeUndefined();
    expect(paymentCalls).toBe(0);
    expect(notedOrigins[0]).toMatchObject({
      origin: { kind: 'title', authorRole: 'system' },
    });
    // Wait for async release() cleanup to finish
    await new Promise((r) => setTimeout(r, 20));
    expect(discarded.length).toBe(1);
    expect(oneShotSessions.size).toBe(0);

    // Case 3: Auto mode + cross-agent model mismatch protection (claude model passed while account engine picks antigravity)
    gThis.__kitsuneTitleConfig = { enabled: true, agentId: '', modelId: '' };
    autoResolveNextWait('Antigravity 会话标题');
    const r3 = await dyn.nameSession('fix antigravity login', {
      agent: 'claude',
      model: 'claude-haiku-4-5',
      effort: 'low',
    });
    expect(r3.ok).toBe(true);
    expect(promptCalls.length).toBe(2);
    const call3 = promptCalls[1];
    expect(call3.req.agent).toBe('antigravity');
    expect(call3.req.model).toBe('gemini-3-flash'); // NEVER claude-haiku-4-5!
    expect(call3.req.route).toBe('local');
    await new Promise((r) => setTimeout(r, 20));
    expect(oneShotSessions.size).toBe(0);

    // Case 4: Prompt throw cleans up oneShotSessions and live set (no leak)
    promptShouldThrow = true;
    const r4 = await dyn.runTurn({ prompt: 'fail prompt', sessionKey: null }, 'session title', 500);
    expect(r4).toEqual({ ok: false, reason: 'failed' });
    expect(oneShotSessions.size).toBe(0);
    expect(dyn.live.size).toBe(0);
    promptShouldThrow = false;

    // Case 5: No runnable signed-in local agent -> returns no_agent with retry: false, zero turns
    engineAccountResult = { unable: 'not_signed_in', agent: null };
    expect(rqt.ready()).toBe(false);
    expect(await rqt.complete('hello')).toEqual({ ok: false, reason: 'no_agent', retry: false });
    expect(await dyn.runTurn({ prompt: 'hello', sessionKey: null }, 'session title', 500)).toEqual({
      ok: false,
      reason: 'no_agent',
      retry: false,
    });
    expect(promptCalls.length).toBe(2);
  });

  it('OZn/r9e respect __kitsuneTitleConfig.enabled=false and c8i stops without retrying on off or no_agent', async () => {
    expect(patchedSrc.length).toBeGreaterThan(0);

    const r9eStart = patchedSrc.indexOf('function r9e(){let _tc=globalThis["__kitsuneTitleConfig"];');
    expect(r9eStart).toBeGreaterThan(-1);
    const r9eCode = extractBalancedBlock(patchedSrc, r9eStart);

    const oznStart = patchedSrc.indexOf('async function OZn(b10){let _tc=globalThis["__kitsuneTitleConfig"];');
    expect(oznStart).toBeGreaterThan(-1);
    const oznCode = extractBalancedBlock(patchedSrc, oznStart);

    const c8iStart = patchedSrc.indexOf('function c8i(a10){');
    expect(c8iStart).toBeGreaterThan(-1);
    const c8iCode = extractBalancedBlock(patchedSrc, c8iStart);

    // Test r9e & OZn when enabled === false
    const gThis: Record<string, unknown> = { __kitsuneTitleConfig: { enabled: false, agentId: '', modelId: '' } };
    const oznEnv = vm.runInNewContext(
      `${r9eCode}\n${oznCode}\n({ r9e, OZn })`,
      {
        globalThis: gThis,
        n9e: () => true,
        qyi: () => true,
        t9e: () => ({ id: 'util-model' }),
        rqt: { complete: async () => ({ ok: true, reply: 'Should Not Run' }) },
        Dyi: 1200,
        Nyi: 1024,
        Twc: (h: string) => h,
        Rwc: (s: string) => s,
        e9e: async () => ({ ok: true, reply: 'Should Not Run' }),
      },
    ) as { r9e: () => boolean; OZn: (x: unknown) => Promise<Record<string, unknown>> };

    expect(oznEnv.r9e()).toBe(false);
    expect(await oznEnv.OZn({ opening: 'test message', fallback: true })).toEqual({ miss: 'off' });

    // Test c8i stops cleanly with ZERO retries on miss:"off", error:"off", and error:"no_agent"
    const scheduledDelays: number[] = [];
    const clearedKeys: string[] = [];
    const reported: Array<Record<string, unknown>> = [];
    const logs: string[] = [];
    let nextOznResult: Record<string, unknown> = { miss: 'off' };

    const { c8i } = vm.runInNewContext(`${c8iCode}\n({ c8i })`, {
      OZn: async () => nextOznResult,
      fce: (sk: string) => clearedKeys.push(sk),
      l8i: [30_000, 120_000],
      m6c: 200,
      g6c: (e: string) => e,
      r9e: () => true,
      setTimeout: (_fn: () => void, ms: number) => {
        scheduledDelays.push(ms);
        return { unref: () => {} };
      },
    }) as { c8i: (a: Record<string, unknown>) => void };

    // 1) miss: "off"
    nextOznResult = { miss: 'off' };
    c8i({
      sessionKey: 'antigravity:s-off-1',
      opening: 'hi',
      wanted: () => true,
      land: () => {},
      report: (r: Record<string, unknown>) => reported.push(r),
      log: (m: string) => logs.push(m),
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(clearedKeys).toContain('antigravity:s-off-1');
    expect(scheduledDelays.length).toBe(0);
    expect(logs.length).toBe(0);

    // 2) error: "off"
    nextOznResult = { miss: 'failed', error: 'off', via: 'harness', retry: true };
    c8i({
      sessionKey: 'antigravity:s-off-2',
      opening: 'hi',
      wanted: () => true,
      land: () => {},
      report: (r: Record<string, unknown>) => reported.push(r),
      log: (m: string) => logs.push(m),
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(clearedKeys).toContain('antigravity:s-off-2');
    expect(scheduledDelays.length).toBe(0);
    expect(logs.length).toBe(0);

    // 3) error: "no_agent" (even if retry were omitted/true, c8i never schedules 30s/120s retry!)
    nextOznResult = { miss: 'failed', error: 'no_agent', via: 'harness', retry: true };
    c8i({
      sessionKey: 'antigravity:s-no-agent',
      opening: 'hi',
      wanted: () => true,
      land: () => {},
      report: (r: Record<string, unknown>) => reported.push(r),
      log: (m: string) => logs.push(m),
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(clearedKeys).toContain('antigravity:s-no-agent');
    expect(scheduledDelays.length).toBe(0);
    expect(reported.some((r) => r.reason === 'no_agent' && r.final === true)).toBe(true);
  });

  it('Kpn.observe, Jpn.observe, and markStatusDirty ignore oneShotSessions so failed title turns never trigger OS notifications', () => {
    expect(patchedSrc.length).toBeGreaterThan(0);

    const kpnObsStart = patchedSrc.indexOf(
      '["observe"](b10){if(this["host"]["oneShotSessions"]?.["has"](b10))return;let d10=this["host"]["snapshotFor"](b10)',
    );
    expect(kpnObsStart).toBeGreaterThan(-1);
    const kpnObsCode = extractBalancedBlock(patchedSrc, kpnObsStart);

    const jpnObsStart = patchedSrc.indexOf(
      '["observe"](b10){if(this["disposed"]||b10["startsWith"]("gui:")||this["host"]["oneShotSessions"]?.["has"](b10)',
    );
    expect(jpnObsStart).toBeGreaterThan(-1);
    const jpnObsCode = extractBalancedBlock(patchedSrc, jpnObsStart);

    const dirtyStart = patchedSrc.indexOf(
      '["markStatusDirty"](b10,c10){if(this["host"]["oneShotSessions"]?.["has"](b10))return;',
    );
    expect(dirtyStart).toBeGreaterThan(-1);
    const dirtyCode = extractBalancedBlock(patchedSrc, dirtyStart);

    const oneShotSessions = new Set<string>(['antigravity:title-bg-1']);
    const emittedEdges: unknown[] = [];
    let snapshotCalled = 0;

    const { KpnSub, JpnSub, RouterSub } = vm.runInNewContext(
      `class KpnSub {
        constructor(host) {
          this.host = host;
          this.rows = new Map();
          this.tracks = new Map();
          this.ring = [];
          this.listeners = new Set([(e) => emittedEdges.push(...e)]);
          this.seq = 0;
          this.clock = () => 1000;
          this.chatCalls = () => [];
        }
        byOf() { return {}; }
        requestRow() {}
        ${kpnObsCode}
      }
      class JpnSub {
        constructor(host) {
          this.host = host;
          this.disposed = false;
          this.rows = new Map();
          this.tasks = new Map();
          this.nativeKeys = new Set();
          this.revision = 0;
        }
        retireSuperseded() {}
        ${jpnObsCode}
      }
      class RouterSub {
        constructor(host) {
          this.host = host;
          this.clients = new Map([['c1', { watchStatus: true }]]);
          this.statusDirty = new Set();
        }
        flushStatus() {}
        armStatusFlush() {}
        ${dirtyCode}
      }
      ({ KpnSub, JpnSub, RouterSub })`,
      {
        emittedEdges,
        Nya: 128,
        pwd: 80,
        eJe: () => ({ status: 'failed', title: '【Matrix】 session title', prompt: 'x' }),
        HQt: () => ({ edge: 'settled', from: 'running', next: null }),
        VDt: () => false,
        hwd: () => ({}),
        Wpn: () => 'API Error',
        hu: (k: string) => k,
        Eot: () => true,
        a10: { STATUS_COALESCE_MS: 50 },
      },
    ) as { KpnSub: any; JpnSub: any; RouterSub: any };

    const hostStub = {
      oneShotSessions,
      snapshotFor: () => {
        snapshotCalled += 1;
        return { snapshot: { phase: 'done', error: 'API Error', taskId: 't1' } };
      },
      turnOriginsFor: () => ({}),
    };

    const kpn = new KpnSub(hostStub);
    const jpn = new JpnSub(hostStub);
    const router = new RouterSub(hostStub);

    // One-shot session: completely ignored across attention, turnActivity, and watchStatus!
    kpn.observe('antigravity:title-bg-1');
    jpn.observe('antigravity:title-bg-1');
    router.markStatusDirty('antigravity:title-bg-1', {});
    expect(snapshotCalled).toBe(0);
    expect(emittedEdges.length).toBe(0);
    expect(router.statusDirty.size).toBe(0);

    // Normal user session: still flows through Kpn.observe & markStatusDirty!
    kpn.observe('antigravity:normal-session');
    router.markStatusDirty('antigravity:normal-session', {});
    expect(snapshotCalled).toBe(1);
    expect(emittedEdges.length).toBe(1);
    expect(router.statusDirty.has('antigravity:normal-session')).toBe(true);
  });
});

describe('v1.2.2 /api/title-gen/config endpoints and globalThis.__kitsuneTitleConfig sync', () => {
  let tmpRoot: string;
  let homeDir: string;
  let mounted: ReturnType<typeof mountWorklog> | null = null;
  const prevTitleCfg = (globalThis as Record<string, unknown>).__kitsuneTitleConfig;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-v122-title-api-'));
    homeDir = path.join(tmpRoot, 'home');
    fs.mkdirSync(homeDir, { recursive: true });
    delete (globalThis as Record<string, unknown>).__kitsuneTitleConfig;
  });

  afterEach(() => {
    mounted?.dispose();
    mounted = null;
    if (prevTitleCfg === undefined) {
      delete (globalThis as Record<string, unknown>).__kitsuneTitleConfig;
    } else {
      (globalThis as Record<string, unknown>).__kitsuneTitleConfig = prevTitleCfg;
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  function createTitleMockHost(): WorklogHostLike {
    return {
      workdir: tmpRoot,
      workspaceRoot: tmpRoot,
      defaultAgent: 'claude',
      agentCards: [
        { id: 'claude', label: 'Claude Code', installed: true },
        { id: 'antigravity', label: 'Antigravity', installed: true },
        { id: 'codex', label: 'Codex', installed: true },
      ],
      accountPool: (agent: string) =>
        agent === 'antigravity' ? [{ id: 'agy-1', agent: 'antigravity' }] : [],
      getCatalog: async (agent: string) => {
        if (agent === 'antigravity') {
          return {
            models: [
              { id: 'gemini-3-pro', label: 'Gemini 3 Pro' },
              { id: 'gemini-3-flash', label: 'Gemini 3 Flash' },
            ],
            defaultModel: 'gemini-3-pro',
          };
        }
        if (agent === 'codex') {
          return {
            models: [{ id: 'gpt-5.3-codex-spark', label: 'Codex Spark' }],
            defaultModel: 'gpt-5.3-codex-spark',
          };
        }
        return {
          models: [
            { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
            { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
          ],
          defaultModel: 'claude-sonnet-4-5',
        };
      },
    };
  }

  it('publishes default config at mount, prefers signed-in local agent in GET, persists atomically in POST, and syncs globalThis', async () => {
    const mockApp = createMockApp();
    mounted = mountWorklog({
      app: mockApp.app,
      host: createTitleMockHost(),
      homeDir,
    });

    // Immediately synced to globalThis at mount time
    expect((globalThis as Record<string, unknown>).__kitsuneTitleConfig).toEqual(
      DEFAULT_TITLE_GEN_CONFIG,
    );

    // GET /api/title-gen/config prefers signed-in antigravity over unsigned-in claude & picks light gemini model
    const get0 = await mockApp.request('GET', '/api/title-gen/config');
    expect(get0.status).toBe(200);
    expect(get0.body).toEqual({
      enabled: true,
      agentId: '',
      modelId: '',
      resolvedAgent: 'antigravity',
      resolvedModel: 'gemini-3-flash',
    });

    // POST /api/title-gen/config updates file atomically & syncs globalThis immediately
    const post1 = await mockApp.request(
      'POST',
      '/api/title-gen/config',
      JSON.stringify({ enabled: false, agentId: 'codex', modelId: 'gpt-5.3-codex-spark' }),
    );
    expect(post1.status).toBe(200);
    expect(post1.body).toEqual({
      ok: true,
      config: {
        enabled: false,
        agentId: 'codex',
        modelId: 'gpt-5.3-codex-spark',
        resolvedAgent: 'codex',
        resolvedModel: 'gpt-5.3-codex-spark',
      },
    });
    expect((globalThis as Record<string, unknown>).__kitsuneTitleConfig).toEqual({
      enabled: false,
      agentId: 'codex',
      modelId: 'gpt-5.3-codex-spark',
    });

    const savedFile = path.join(homeDir, 'title-gen.json');
    expect(fs.existsSync(savedFile)).toBe(true);
    expect(JSON.parse(fs.readFileSync(savedFile, 'utf8'))).toEqual({
      enabled: false,
      agentId: 'codex',
      modelId: 'gpt-5.3-codex-spark',
    });
    // Ensure no leftover .tmp files
    const leftovers = fs.readdirSync(homeDir).filter((f) => f.endsWith('.tmp'));
    expect(leftovers).toEqual([]);

    // Switching agentId without specifying modelId clears stale modelId to prevent cross-agent mismatch
    const post2 = await mockApp.request(
      'POST',
      '/api/title-gen/config',
      JSON.stringify({ enabled: true, agentId: 'claude' }),
    );
    expect(post2.status).toBe(200);
    expect(post2.body.config).toEqual({
      enabled: true,
      agentId: 'claude',
      modelId: '',
      resolvedAgent: 'claude',
      resolvedModel: 'claude-haiku-4-5',
    });

    // Re-mounting a fresh service hydrates globalThis.__kitsuneTitleConfig immediately from disk
    mounted.dispose();
    delete (globalThis as Record<string, unknown>).__kitsuneTitleConfig;
    const mockApp2 = createMockApp();
    mounted = mountWorklog({
      app: mockApp2.app,
      host: createTitleMockHost(),
      homeDir,
    });
    expect((globalThis as Record<string, unknown>).__kitsuneTitleConfig).toEqual({
      enabled: true,
      agentId: 'claude',
      modelId: '',
    });
  });

  it('respects setting.json defaultAgent and validates invalid POST payloads with 400', async () => {
    fs.writeFileSync(
      path.join(homeDir, 'setting.json'),
      JSON.stringify({ defaultAgent: 'codex' }),
      'utf8',
    );
    const mockApp = createMockApp();
    const hostNoPool: WorklogHostLike = {
      workdir: tmpRoot,
      workspaceRoot: tmpRoot,
      agentCards: [
        { id: 'claude', label: 'Claude Code', installed: true },
        { id: 'codex', label: 'Codex', installed: true },
      ],
      getCatalog: async (agent: string) =>
        agent === 'codex'
          ? { models: [{ id: 'gpt-5.3-codex-spark' }], defaultModel: 'gpt-5.3-codex-spark' }
          : { models: [], defaultModel: '' },
    };
    mounted = mountWorklog({ app: mockApp.app, host: hostNoPool, homeDir });

    const g = await mockApp.request('GET', '/api/title-gen/config');
    expect(g.status).toBe(200);
    expect(g.body.resolvedAgent).toBe('codex');
    expect(g.body.resolvedModel).toBe('gpt-5.3-codex-spark');

    const badBool = await mockApp.request(
      'POST',
      '/api/title-gen/config',
      JSON.stringify({ enabled: 'yes' }),
    );
    expect(badBool.status).toBe(400);

    const badAgent = await mockApp.request(
      'POST',
      '/api/title-gen/config',
      JSON.stringify({ agentId: 'codex\ninjected' }),
    );
    expect(badAgent.status).toBe(400);

    const badJson = await mockApp.request('POST', '/api/title-gen/config', '{broken');
    expect(badJson.status).toBe(400);

    const badArray = await mockApp.request('POST', '/api/title-gen/config', '[]');
    expect(badArray.status).toBe(400);
  });
});
