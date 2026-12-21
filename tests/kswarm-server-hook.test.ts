import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendorDir = path.join(root, 'vendor');
const purifyServerScript = path.join(root, 'scripts', 'purify-server.mjs');
const buildPortableScript = path.join(root, 'scripts', 'build-portable-win.mjs');

const tempDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function findBalancedEnd(src: string, openIdx: number, openCh: string, closeCh: string): number {
  let depth = 0;
  let inStr: '"' | "'" | '`' | null = null;
  let esc = false;
  for (let i = openIdx; i < src.length; i += 1) {
    const ch = src[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = ch;
      continue;
    }
    if (ch === openCh) depth += 1;
    else if (ch === closeCh) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  throw new Error(`Unbalanced ${openCh}...${closeCh} block at ${openIdx}`);
}

function extractFunctionByPrefix(src: string, prefix: string): string {
  const startIdx = src.indexOf(prefix);
  if (startIdx === -1) throw new Error(`Function prefix not found: ${prefix}`);
  const parenOpen = src.indexOf('(', startIdx);
  const parenClose = findBalancedEnd(src, parenOpen, '(', ')');
  const openIdx = src.indexOf('{', parenClose + 1);
  const endIdx = findBalancedEnd(src, openIdx, '{', '}');
  return src.slice(startIdx, endIdx + 1);
}

function extractBetween(src: string, startMarker: string, endMarker: string): string {
  const start = src.indexOf(startMarker);
  if (start === -1) throw new Error(`Start marker not found: ${startMarker}`);
  const end = src.indexOf(endMarker, start);
  if (end === -1) throw new Error(`End marker not found: ${endMarker}`);
  return src.slice(start, end);
}

function createVendorSandbox(): string {
  const sandboxDir = makeTmpDir('kitsune-kswarm-hook-sandbox-');
  for (const rel of ['package.json', 'server-main.cjs', 'server-shim.cjs', 'manifest.json']) {
    const src = path.join(vendorDir, rel);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(sandboxDir, rel));
  }
  return sandboxDir;
}

function runPurifyServer(sandboxDir: string) {
  return spawnSync(process.execPath, [purifyServerScript], {
    cwd: root,
    env: { ...process.env, KITSUNE_VENDOR_DIR: sandboxDir },
    encoding: 'utf8',
    windowsHide: true,
  });
}

function loadPatchedServerHooks() {
  const sandboxDir = createVendorSandbox();
  const res1 = runPurifyServer(sandboxDir);
  expect(res1.status, res1.stderr || res1.stdout).toBe(0);
  const patchedPath = path.join(sandboxDir, 'server-main.cjs');
  const patchedSrc = fs.readFileSync(patchedPath, 'utf8');
  return { sandboxDir, patchedPath, patchedSrc, pass1Stdout: res1.stdout };
}

class FakePromptRefused extends Error {
  sessionKey?: string;
  constructor(msg: string, sessionKey?: string) {
    super(msg);
    this.name = 'PromptRefused';
    this.sessionKey = sessionKey;
  }
}

function makeEliRunner(patchedSrc: string, bridge?: Record<string, unknown>) {
  const eliSrc = extractFunctionByPrefix(patchedSrc, 'function Eli(');
  const x3n = [
    { name: 'branch', description: 'Fork this conversation into a new branch session' },
    {
      name: 'btw',
      description: 'Ask a quick side question without interrupting the turn',
      agents: ['claude', 'codex', 'antigravity'],
    },
  ];
  const ctx: Record<string, unknown> = {
    X3n: x3n,
    Array,
    Set,
    globalThis: bridge === undefined ? {} : { __kitsuneAgentDispatch: bridge },
  };
  vm.createContext(ctx);
  return vm.runInContext(`${eliSrc}; Eli`, ctx) as (agent: string) => Array<{ name: string; description: string; source: string }>;
}

function makeSubmitHookRunner(
  patchedSrc: string,
  opts: {
    bridge?: Record<string, unknown>;
    defaultAgentId?: string;
    prewarmId?: string | null;
    presetSessionId?: string | null;
    b0?: { sessionKey: string } | null;
    bk?: { sessionId: string } | null;
    carriesThread?: boolean;
    uuidSeq?: string[];
  } = {},
) {
  const hookSnippet = extractBetween(
    patchedSrc,
    'let H10=Z3n(b10);',
    'let J9=this["answeredPrompt"]',
  );
  const aMSnippet = extractBetween(
    patchedSrc,
    'let aG=!az&&!aE&&!al?this["prewarms"]["claim"]',
    'this["adoptPromptRoute"]',
  );
  const bzSnippet = extractBetween(
    patchedSrc,
    'by=aM??bk?.["sessionId"]??',
    'aE&&bz&&this["setSessionRoute"]',
  );
  const uuidSeq = opts.uuidSeq ?? ['uuid-1', 'uuid-2'];
  let uuidIdx = 0;

  const events: Array<{ event: string; args: unknown[] }> = [];
  const bridge = opts.bridge;
  const ctx: Record<string, unknown> = {
    ks: FakePromptRefused,
    String,
    RegExp,
    Array,
    Z3n: () => null,
    xli: async () => {
      throw new Error('xli should not run for /kswarm or normal prompt');
    },
    XIe: () => [],
    zD: () => false,
    an: (agent: string, id: string) => `${agent}:${id}`,
    ipr: {
      randomUUID: () => {
        const val = uuidSeq[uuidIdx] ?? `uuid-${uuidIdx + 1}`;
        uuidIdx += 1;
        return val;
      },
    },
    globalThis: bridge === undefined ? {} : { __kitsuneAgentDispatch: bridge },
    __events: events,
  };
  vm.createContext(ctx);

  const wrapper = `
    (async function runHook(b10, D2, k5) {
      const _origPrompt = b10.prompt;
      ${hookSnippet}
      const S5 = D2;
      const X = b10["agent"] ?? (S5 ? String(S5).split(":")[0] : this["defaultAgentId"]);
      const ak = "/repo";
      const al = null;
      const ay = S5 ? (!b10["agent"] || String(S5).split(":")[0] === b10["agent"]) : false;
      const az = S5 && ay ? S5 : null;
      const aE = S5 && !ay ? S5 : null;
      ${aMSnippet}
      const b0 = this._b0 ?? null;
      const bk = this._bk ?? null;
      const bu = null;
      let ${bzSnippet}
      this.__events.push({ event: "loom.io.prompt", args: [{ sessionKey: az ?? b0?.sessionKey ?? null, newSessionId: by ?? null, agent: X, prompt: b10.prompt }] });
      return {
        b10Prompt: b10.prompt,
        origPrompt: _origPrompt,
        _ksAct,
        aG,
        aM,
        aN,
        by,
        bz,
        X,
        az,
        aE,
      };
    })
  `;
  const fn = vm.runInContext(wrapper, ctx) as (
    b10: Record<string, unknown>,
    D2: string | null,
    k5?: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;

  const receiver = {
    defaultAgentId: opts.defaultAgentId ?? 'claude',
    prewarms: {
      claim: () => opts.prewarmId ?? null,
    },
    carriesThread: () => Boolean(opts.carriesThread),
    _b0: opts.b0 ?? null,
    _bk: opts.bk ?? null,
    __events: events,
  };

  return {
    events,
    run: (b10: Record<string, unknown>, D2: string | null, k5?: Record<string, unknown>) =>
      fn.call(receiver, b10, D2, k5 ?? (opts.presetSessionId ? { presetSessionId: opts.presetSessionId } : {})),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('purify-server /kswarm hooks', () => {
  it('patches cleanly in a temp sandbox, is idempotent on Pass 2, passes node --check, and leaves live vendor untouched', () => {
    const liveServerMain = path.join(vendorDir, 'server-main.cjs');
    const liveShaBefore = sha256File(liveServerMain);

    const { sandboxDir, patchedPath, patchedSrc, pass1Stdout } = loadPatchedServerHooks();
    const pass1Sha = sha256File(patchedPath);
    expect(pass1Stdout).toContain('"kswarmHostCommandsEli"');
    expect(pass1Stdout).toContain('"kswarmSubmitPromptHook"');
    expect(pass1Stdout).toContain('"kswarmNewSessionId"');
    expect(pass1Stdout).toContain('"kswarmActivateSession"');
    expect(pass1Stdout).toContain('"kswarmReadBoard"');
    expect(pass1Stdout).toContain('"kswarmProjectSnapshot"');
    expect(pass1Stdout).toContain('"kswarmDecorateHistory"');
    expect(pass1Stdout).toContain('"kswarmDriverWrap"');
    expect(pass1Stdout).toContain('"kswarmEnqueueSteer"');
    expect(pass1Stdout).toContain('"kswarmQtiFold"');
    expect(pass1Stdout).toContain('"kswarmComposeStripDispatch"');

    // Pass 2 must be byte-for-byte idempotent.
    const res2 = runPurifyServer(sandboxDir);
    expect(res2.status, res2.stderr || res2.stdout).toBe(0);
    expect(sha256File(patchedPath)).toBe(pass1Sha);
    expect(res2.stdout).toContain('"kswarmHostCommandsEli":"already-patched"');
    expect(res2.stdout).toContain('"kswarmSubmitPromptHook":"already-patched"');
    expect(res2.stdout).toContain('"kswarmNewSessionId":"already-patched"');
    expect(res2.stdout).toContain('"kswarmActivateSession":"already-patched"');
    expect(res2.stdout).toContain('"kswarmReadBoard":"already-patched"');
    expect(res2.stdout).toContain('"kswarmProjectSnapshot":"already-patched"');
    expect(res2.stdout).toContain('"kswarmDecorateHistory":"already-patched"');
    expect(res2.stdout).toContain('"kswarmDriverWrap":"already-patched"');
    expect(res2.stdout).toContain('"kswarmEnqueueSteer":"already-patched"');
    expect(res2.stdout).toContain('"kswarmQtiFold":"already-patched"');
    expect(res2.stdout).toContain('"kswarmComposeStripDispatch":"already-patched"');

    // Patched bundle must remain syntactically valid (both node --check and vm.Script).
    const syntaxCheck = spawnSync(process.execPath, ['--check', patchedPath], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
    });
    expect(syntaxCheck.status, syntaxCheck.stderr).toBe(0);
    expect(() => new vm.Script(patchedSrc, { filename: 'server-main.cjs' })).not.toThrow();

    // X3n must NOT contain kswarm so Z3n/xli/YDt remain untouched.
    const x3nSnippet = extractBetween(patchedSrc, 'X3n=[', '],tCe=');
    expect(x3nSnippet).toContain('"name":"branch"');
    expect(x3nSnippet).toContain('"name":"btw"');
    expect(x3nSnippet).not.toContain('kswarm');

    // build-portable-win.mjs must guard all KSwarm server hooks and all markers must exist in patched source.
    const buildSrc = fs.readFileSync(buildPortableScript, 'utf8');
    const eliNeedle = 'globalThis["__kitsuneAgentDispatch"]?.["getHostCommands"]?.(a10)';
    const submitNeedle = 'globalThis["__kitsuneAgentDispatch"]?.["expandSwarmPrompt"]?.(_ka,D2,b10["prompt"])';
    expect(buildSrc).toContain(eliNeedle);
    expect(buildSrc).toContain(submitNeedle);
    expect(patchedSrc).toContain(eliNeedle);
    expect(patchedSrc).toContain(submitNeedle);
    expect(patchedSrc).toContain('globalThis["__kitsuneAgentDispatch"]?.["activateSwarmSession"]?.(bz)');
    const readBoardNeedle = 'globalThis["__kitsuneAgentDispatch"]?.["readKswarmBoard"]?.(b10,c10,Math["max"](0,Number(d10)||0))';
    const projSnapNeedle = 'globalThis["__kitsuneAgentDispatch"]?.["getKswarmSubAgents"]?.(a10,b10)';
    const decHistNeedle = 'globalThis["__kitsuneAgentDispatch"]?.["decorateHistoryTurns"]?.(b10,_kt)';
    expect(buildSrc).toContain(readBoardNeedle);
    expect(buildSrc).toContain(projSnapNeedle);
    expect(buildSrc).toContain(decHistNeedle);
    expect(patchedSrc).toContain(readBoardNeedle);
    expect(patchedSrc).toContain(projSnapNeedle);
    expect(patchedSrc).toContain(decHistNeedle);

    for (const marker of [
      '/*kitsune-kswarm-driver-wrap-v1*/',
      '/*kitsune-kswarm-enqueue-steer-v1*/',
      '/*kitsune-kswarm-qti-fold-v1*/',
      '/*kitsune-kswarm-compose-strip-dispatch-v1*/',
      '/*kitsune-kswarm-project-snap-v2*/',
    ]) {
      expect(buildSrc).toContain(marker);
      expect(patchedSrc).toContain(marker);
    }

    // Live vendor file must remain untouched.
    expect(sha256File(liveServerMain)).toBe(liveShaBefore);
  });

  it('upgrades raw unpatched projectShownSnapshot directly to v2 and stays idempotent', async () => {
    // @ts-expect-error untyped ESM script module
    const { purifyServerMainContent } = (await import('../scripts/purify-server.mjs')) as {
      purifyServerMainContent: (src: string) => { src: string; changed: boolean; report: Record<string, unknown> };
    };
    const liveSrc = fs.readFileSync(path.join(vendorDir, 'server-main.cjs'), 'utf8');
    const rawProjectSnap =
      '["projectShownSnapshot"](a10,b10){return b10=this["codexQuestions"]["project"](a10,b10),!Jk["isStandIn"](b10)&&!UHt(b10)?b10:Jk["overlay"](b10,{"prompt":c10=>LHt(c10["prompt"]),"text":c10=>FHt(c10["text"])})}';
    const startIdx = liveSrc.indexOf('["projectShownSnapshot"](a10,b10){');
    const endIdx = liveSrc.indexOf('["liveSnapshots"](){', startIdx);
    expect(startIdx).toBeGreaterThan(-1);
    expect(endIdx).toBeGreaterThan(startIdx);
    const simulatedRaw = liveSrc.slice(0, startIdx) + rawProjectSnap + liveSrc.slice(endIdx);

    const pass1 = purifyServerMainContent(simulatedRaw);
    expect(pass1.changed).toBe(true);
    expect(pass1.report.kswarmProjectSnapshot).toBe('patched');
    expect(pass1.src).toContain('/*kitsune-kswarm-project-snap-v2*/');
    expect(() => new vm.Script(pass1.src, { filename: 'simulated-raw.cjs' })).not.toThrow();

    const pass2 = purifyServerMainContent(pass1.src);
    expect(pass2.changed).toBe(false);
    expect(pass2.src).toBe(pass1.src);
    expect(pass2.report.kswarmProjectSnapshot).toBe('already-patched');
  });

  it('Eli() preserves branch/btw, appends kswarm when bridge present, dedupes, and never throws', () => {
    const { patchedSrc } = loadPatchedServerHooks();

    const eliNoBridge = makeEliRunner(patchedSrc, undefined);
    expect(eliNoBridge('claude').map((c) => c.name)).toEqual(['branch', 'btw']);
    expect(eliNoBridge('vibe').map((c) => c.name)).toEqual(['branch']);

    const kswarmCmd = { name: 'kswarm', description: 'Cross-CLI swarm', source: 'host' };
    const eliWithBridge = makeEliRunner(patchedSrc, {
      getHostCommands: (agent: string) => {
        if (agent === 'unknown') return [];
        return [
          { name: 'branch', description: 'dup', source: 'host' },
          kswarmCmd,
          { name: 'kswarm', description: 'dup2', source: 'host' },
        ];
      },
    });
    expect(eliWithBridge('claude').map((c) => c.name)).toEqual(['branch', 'btw', 'kswarm']);
    expect(eliWithBridge('vibe').map((c) => c.name)).toEqual(['branch', 'kswarm']);
    expect(eliWithBridge('dsh').map((c) => c.name)).toEqual(['branch', 'kswarm']);
    expect(eliWithBridge('unknown').map((c) => c.name)).toEqual(['branch']);

    const eliThrowingBridge = makeEliRunner(patchedSrc, {
      getHostCommands: () => {
        throw new Error('boom');
      },
    });
    expect(eliThrowingBridge('claude').map((c) => c.name)).toEqual(['branch', 'btw']);
  });

  it('submitPrompt hook fast-paths normal prompts, /swarm, flags, and handles missing bridge', async () => {
    const { patchedSrc } = loadPatchedServerHooks();
    const calls: unknown[] = [];
    const activated: string[] = [];
    const bridge = {
      expandSwarmPrompt: async (...args: unknown[]) => {
        calls.push(args);
        return { handled: true, prompt: 'EXPANDED', activate: true };
      },
      activateSwarmSession: (k: string) => {
        activated.push(k);
      },
    };
    const { run } = makeSubmitHookRunner(patchedSrc, { bridge });

    for (const msg of [
      { prompt: 'hello world' },
      { prompt: '/swarm native agy task' },
      { prompt: '/kswarming not a match' },
      { prompt: '/kswarm ignored when queued', noQueue: true },
      { prompt: '/kswarm ignored when control', controlPrompt: true },
      { prompt: null },
    ]) {
      const res = await run(msg, 'claude:s1');
      expect(res._ksAct).toBe(false);
      expect(res.b10Prompt).toBe(msg.prompt);
    }
    expect(calls).toHaveLength(0);
    expect(activated).toHaveLength(0);

    // Bridge absent: /kswarm passes through without throwing.
    const noBridge = makeSubmitHookRunner(patchedSrc, { bridge: undefined });
    const nbRes = await noBridge.run({ prompt: '/kswarm test' }, null);
    expect(nbRes._ksAct).toBe(false);
    expect(nbRes.b10Prompt).toBe('/kswarm test');
  });

  it('submitPrompt hook handles /kswarm and /Kswarm on existing sessions and throws ks on error', async () => {
    const { patchedSrc } = loadPatchedServerHooks();
    const calls: Array<[string, string | null, string]> = [];
    const activated: string[] = [];
    const bridge = {
      expandSwarmPrompt: async (agent: string, sk: string | null, prompt: string) => {
        calls.push([agent, sk, prompt]);
        if (prompt.trim() === '/kswarm') {
          return { handled: true, error: 'Usage: /kswarm <task>' };
        }
        if (sk === 'claude:worker-1') {
          return { handled: true, error: 'Delegated workers cannot invoke /kswarm recursively.' };
        }
        return { handled: true, prompt: `COORDINATOR:${prompt}`, activate: true };
      },
      activateSwarmSession: (k: string) => {
        activated.push(k);
      },
    };
    const { run } = makeSubmitHookRunner(patchedSrc, { bridge });

    const input1 = { prompt: '/kswarm split tasks' };
    const r1 = await run(input1, 'claude:existing');
    expect(r1.b10Prompt).toBe('COORDINATOR:/kswarm split tasks');
    expect(input1.prompt).toBe('/kswarm split tasks'); // immutable replacement
    expect(r1._ksAct).toBe(true);
    expect(r1.bz).toBe('claude:existing');
    expect(activated).toEqual([]); // already active on D2 via expandSwarmPrompt

    const r2 = await run({ prompt: '/Kswarm\nmultiline goal' }, 'antigravity:s2');
    expect(r2.b10Prompt).toBe('COORDINATOR:/Kswarm\nmultiline goal');
    expect(calls[1]).toEqual(['antigravity', 'antigravity:s2', '/Kswarm\nmultiline goal']);

    await expect(run({ prompt: '/kswarm' }, 'claude:existing')).rejects.toThrow(FakePromptRefused);
    await expect(run({ prompt: '/kswarm' }, 'claude:existing')).rejects.toThrow('Usage: /kswarm <task>');
    await expect(run({ prompt: '/kswarm nested' }, 'claude:worker-1')).rejects.toThrow(
      'Delegated workers cannot invoke /kswarm recursively.',
    );
  });

  it('submitPrompt hook forces Turn-1 newSessionId and calls activateSwarmSession BEFORE loom.io.prompt', async () => {
    const { patchedSrc } = loadPatchedServerHooks();
    const order: string[] = [];
    const eventsRef: { list: Array<{ event: string; args: unknown[] }> } = { list: [] };
    const bridge = {
      expandSwarmPrompt: async (agent: string, sk: string | null, prompt: string) => {
        order.push(`expand:${agent}:${sk}`);
        return { handled: true, prompt: `SWARM(${agent}):${prompt}`, activate: true };
      },
      activateSwarmSession: (sk: string) => {
        order.push(`activate:${sk}`);
        expect(eventsRef.list).toHaveLength(0); // MUST happen before loom.io.prompt
      },
    };

    // Case 1: Turn 1 with explicit b10.agent, no prewarm/preset/route/token.
    const t1 = makeSubmitHookRunner(patchedSrc, { bridge, uuidSeq: ['turn1-uuid'] });
    eventsRef.list = t1.events;
    const r1 = await t1.run({ agent: 'antigravity', prompt: '/kswarm build feature' }, null);
    expect(r1.aM).toBe('turn1-uuid');
    expect(r1.by).toBe('turn1-uuid');
    expect(r1.bz).toBe('antigravity:turn1-uuid');
    expect(r1.b10Prompt).toBe('SWARM(antigravity):/kswarm build feature');
    expect(order).toEqual(['expand:antigravity:null', 'activate:antigravity:turn1-uuid']);
    expect(t1.events).toEqual([
      {
        event: 'loom.io.prompt',
        args: [
          {
            sessionKey: null,
            newSessionId: 'turn1-uuid',
            agent: 'antigravity',
            prompt: 'SWARM(antigravity):/kswarm build feature',
          },
        ],
      },
    ]);

    // Case 2: Turn 1 with omitted b10.agent falls back to defaultAgentId.
    order.length = 0;
    const t2 = makeSubmitHookRunner(patchedSrc, {
      bridge,
      defaultAgentId: 'codex',
      uuidSeq: ['default-uuid'],
    });
    eventsRef.list = t2.events;
    const r2 = await t2.run({ prompt: '/kswarm run checks' }, null);
    expect(r2.bz).toBe('codex:default-uuid');
    expect(order).toEqual(['expand:codex:null', 'activate:codex:default-uuid']);

    // Case 3: Turn 1 with prewarmed session keeps prewarm UUID and still activates it.
    order.length = 0;
    const t3 = makeSubmitHookRunner(patchedSrc, {
      bridge,
      defaultAgentId: 'claude',
      prewarmId: 'prewarm-42',
    });
    eventsRef.list = t3.events;
    const r3 = await t3.run({ prompt: '/kswarm use prewarm' }, null);
    expect(r3.aM).toBe('prewarm-42');
    expect(r3.by).toBe('prewarm-42');
    expect(r3.bz).toBe('claude:prewarm-42');
    expect(order).toEqual(['expand:claude:null', 'activate:claude:prewarm-42']);

    // Case 4: Switching agent mid-session creates a new sessionKey and activates it.
    order.length = 0;
    const t4 = makeSubmitHookRunner(patchedSrc, {
      bridge,
      uuidSeq: ['switch-uuid'],
    });
    eventsRef.list = t4.events;
    const r4 = await t4.run({ agent: 'codex', prompt: '/kswarm switch and swarm' }, 'claude:old');
    expect(r4.aE).toBe('claude:old');
    expect(r4.by).toBe('switch-uuid');
    expect(r4.bz).toBe('codex:switch-uuid');
    expect(order).toEqual(['expand:codex:claude:old', 'activate:codex:switch-uuid']);
  });

  it('readAgySwarmBoard unlocks /kswarm for non-AGY CLIs and falls through unchanged to native AGY', async () => {
    const { patchedSrc } = loadPatchedServerHooks();
    const methodSrc = extractBetween(
      patchedSrc,
      'async["readAgySwarmBoard"](b10,c10,d10){',
      'async["readSubAgentTrail"](',
    );
    const nativeBoard = {
      title: 'Native AGY',
      posts: [{ seq: 1, agent: 'coordinator', text: 'hi', time: '2026-12-21 10:00:00' }],
      members: [{ name: 'worker', killed: false, helper: false }],
      plan: null,
      truncated: false,
    };
    const kswarmBoard = {
      title: 'KSwarm Audit',
      posts: [{ seq: 1, agent: 'coordinator', text: '@verify-audit go', time: '2026-12-21 10:00:00', brief: true, at: 1 }],
      members: [{ name: 'verify-audit', killed: false, helper: false }],
      plan: { goal: { title: 'KSwarm Audit', line: null }, tasks: { 'verify-audit': 'Audit' }, threads: [] },
      truncated: false,
    };
    const ctx: Record<string, unknown> = {
      Math,
      Number,
      ot: (sk: string) => ({ agent: sk.split(':')[0], sessionId: sk.split(':')[1] }),
      NRi: async () => null,
      mas: async () => nativeBoard,
      pas: () => ({ at: 2 }),
      uet: { default: { homedir: () => '/home/u' } },
      globalThis: {
        __kitsuneAgentDispatch: {
          readKswarmBoard: (sk: string, id: string, afterSeq: number) =>
            sk === 'claude:s1' && id === 'sw-1' && afterSeq === 3 ? kswarmBoard : null,
        },
      },
    };
    vm.createContext(ctx);
    const host = vm.runInContext(
      `({ loom: { io: { getSnapshot: () => ({ snapshot: { sessionId: 'agy-1' } }) } }, store: {}, nativeIdForSession: async () => 'agy-1', ${methodSrc} })`,
      ctx,
    ) as { readAgySwarmBoard: (sk: string, id: string, afterSeq?: number) => Promise<unknown> };

    expect(await host.readAgySwarmBoard('claude:s1', 'sw-1', 3)).toEqual(kswarmBoard);
    expect(await host.readAgySwarmBoard('claude:s1', 'other', 0)).toBeNull();
    expect(await host.readAgySwarmBoard('antigravity:a1', 'agy-1', 0)).toEqual({
      title: 'Native AGY',
      posts: [{ seq: 1, agent: 'coordinator', text: 'hi', time: '2026-12-21 10:00:00', at: 2 }],
      members: [{ name: 'worker', killed: false, helper: false }],
      plan: null,
      truncated: false,
    });
  });

  it('projectShownSnapshot overlays kswarm subAgents, pushKswarmSnapshot emits patch, and composeHistory preserves memo immutability', () => {
    const { patchedSrc } = loadPatchedServerHooks();
    const projSrc = extractBetween(
      patchedSrc,
      '["projectShownSnapshot"](a10,b10){',
      '["liveSnapshots"](){',
    );
    const histTail = extractBetween(
      patchedSrc,
      'this["store"]instanceof $v&&this["store"]["touchTurns"](k5,m10),',
      '["composeFrom"](',
    );
    const emitted: Array<{ sk: string; seq: number; patch: unknown }> = [];
    const kSub = {
      id: 'kswarm:sw-1:verify-audit',
      kind: 'kswarm',
      description: 'verify-audit',
      model: 'gpt-5',
      status: 'running',
      tools: [],
      swarm: { id: 'sw-1', member: 'verify-audit', title: 'Audit', waiting: false, done: false },
    };
    const ctx: Record<string, unknown> = {
      Array,
      Map,
      Jk: { isStandIn: () => false, overlay: (x: unknown) => x },
      UHt: () => false,
      LHt: (x: unknown) => x,
      FHt: (x: unknown) => x,
      $v: class {},
      globalThis: {
        __kitsuneAgentDispatch: {
          getKswarmSubAgents: (sk: string) => (sk === 'claude:s1' ? [kSub] : null),
          decorateHistoryTurns: (sk: string, turns: Array<Record<string, unknown>>) =>
            sk === 'claude:s1' ? turns.map((t) => ({ ...t, subAgents: [kSub] })) : turns,
        },
      },
      emitted,
      k5: 'claude',
      m10: 's1',
    };
    vm.createContext(ctx);
    const host = vm.runInContext(
      `class TestHost { constructor() { this.codexQuestions = { project: (_a, b) => b }; this.snapByKey = new Map([['claude:s1', { seq: 4, snap: { subAgents: [{ id: 'native:1', status: 'done' }] } }]]); this.sessionEmitter = { emit: (sk, seq, patch) => emitted.push({ sk, seq, patch }) }; } ${projSrc} } new TestHost();`,
      ctx,
    ) as {
      projectShownSnapshot: (sk: string, snap: Record<string, unknown>) => Record<string, unknown>;
      pushKswarmSnapshot: (sk: string) => void;
    };

    const rawSnap = { subAgents: [{ id: 'native:1', status: 'done' }] };
    const projected = host.projectShownSnapshot('claude:s1', rawSnap);
    expect(rawSnap.subAgents).toHaveLength(1);
    expect((projected.subAgents as Array<{ id: string }>).map((s) => s.id)).toEqual([
      'native:1',
      'kswarm:sw-1:verify-audit',
    ]);
    host.pushKswarmSnapshot('claude:s1');
    expect(emitted).toHaveLength(1);
    expect(emitted[0].seq).toBe(5);
    expect((emitted[0].patch as { set: { subAgents: Array<{ id: string }> } }).set.subAgents.map((s) => s.id)).toEqual([
      'native:1',
      'kswarm:sw-1:verify-audit',
    ]);

    const origTurns = [{ taskId: 't1' }];
    const composeRes = vm.runInContext(
      `(function(b10, D2) { return ${histTail.slice(0, -1)}; }).call({ store: {} }, 'claude:s1', { turns: origTurns })`,
      Object.assign(ctx, { origTurns }),
    ) as { turns: Array<Record<string, unknown>> };
    expect(origTurns[0]).not.toHaveProperty('subAgents');
    expect(composeRes.turns[0].subAgents).toEqual([kSub]);
  });

  it('Hook 4: projectShownSnapshot v2 preserves textAt/backAt (including 0 and undefined-key overwrite) while allowing explicit override', () => {
    const { patchedSrc } = loadPatchedServerHooks();
    const projSrc = extractBetween(
      patchedSrc,
      '["projectShownSnapshot"](a10,b10){',
      '["liveSnapshots"](){',
    );
    const updatedSubs = [
      { id: 'kswarm:sw-1:w1', status: 'done', tools: [{ id: 't1' }] },
      { id: 'kswarm:sw-1:w2', status: 'running', textAt: undefined, backAt: undefined },
      { id: 'kswarm:sw-1:w3', status: 'done', textAt: 99, backAt: 150 },
      { id: 'kswarm:sw-1:w4', status: 'running' },
    ];
    const ctx: Record<string, unknown> = {
      Array,
      Map,
      Jk: { isStandIn: () => false, overlay: (x: unknown) => x },
      UHt: () => false,
      LHt: (x: unknown) => x,
      FHt: (x: unknown) => x,
      globalThis: {
        __kitsuneAgentDispatch: {
          getKswarmSubAgents: () => updatedSubs,
        },
      },
    };
    vm.createContext(ctx);
    const host = vm.runInContext(
      `class TestHost { constructor() { this.codexQuestions = { project: (_a, b) => b }; } ${projSrc} } new TestHost();`,
      ctx,
    ) as {
      projectShownSnapshot: (sk: string, snap: Record<string, unknown>) => {
        subAgents: Array<Record<string, unknown>>;
      };
    };

    const res = host.projectShownSnapshot('claude:s1', {
      subAgents: [
        { id: 'kswarm:sw-1:w1', status: 'running', textAt: 0, backAt: 42 },
        { id: 'kswarm:sw-1:w2', status: 'running', textAt: 17, backAt: 55 },
        { id: 'kswarm:sw-1:w3', status: 'running', textAt: 10, backAt: 20 },
      ],
    });

    const byId = new Map(res.subAgents.map((s) => [s.id as string, s]));
    expect(byId.get('kswarm:sw-1:w1')).toMatchObject({ status: 'done', textAt: 0, backAt: 42 });
    expect(byId.get('kswarm:sw-1:w2')).toMatchObject({ status: 'running', textAt: 17, backAt: 55 });
    expect(byId.get('kswarm:sw-1:w3')).toMatchObject({ status: 'done', textAt: 99, backAt: 150 });
    expect(byId.get('kswarm:sw-1:w4')).not.toHaveProperty('textAt');
    expect(byId.get('kswarm:sw-1:w4')).not.toHaveProperty('backAt');
  });

  it('Hook 1: Hub.dispatchTurn wraps $Zr(n10) exactly once via wrapKswarmDriver with safe fallback', () => {
    const { patchedSrc } = loadPatchedServerHooks();
    const callExpr = extractBetween(
      patchedSrc,
      'this["settleTurn"](b10,W,j10["run"](/*kitsune-kswarm-driver-wrap-v1*/',
      '}["settleTurn"](',
    );
    expect(callExpr).toContain('wrapKswarmDriver');

    function runDispatchExpr(bridge?: Record<string, unknown>) {
      let zrCalls = 0;
      const baseDriver = { id: 'vibe', run: () => 'base' };
      const wrappedByZr = { id: 'zr-vibe', base: baseDriver };
      let receivedDriver: unknown = null;
      const ctx: Record<string, unknown> = {
        b10: { taskId: 'task-42' },
        W: { prompt: 'go' },
        k5: { prompt: 'go' },
        z6: 'vibe:sess-1',
        n10: baseDriver,
        M2: 'devstral-2',
        K6: null,
        U: null,
        V: null,
        S5: {},
        $Zr: (d: unknown) => {
          zrCalls += 1;
          expect(d).toBe(baseDriver);
          return wrappedByZr;
        },
        j10: {
          run: (driver: unknown) => {
            receivedDriver = driver;
            return Promise.resolve({ ok: true });
          },
        },
        globalThis: bridge === undefined ? {} : { __kitsuneAgentDispatch: bridge },
      };
      vm.createContext(ctx);
      vm.runInContext(
        `(function() { ${callExpr}; }).call({ settleTurn: () => {} })`,
        ctx,
      );
      return { zrCalls, receivedDriver, wrappedByZr };
    }

    // Active wrapKswarmDriver returns custom wrapper proxy.
    const customProxy = { id: 'kswarm-hold-proxy' };
    const seenArgs: unknown[] = [];
    const r1 = runDispatchExpr({
      wrapKswarmDriver: (...args: unknown[]) => {
        seenArgs.push(args);
        return customProxy;
      },
    });
    expect(r1.zrCalls).toBe(1);
    expect(r1.receivedDriver).toBe(customProxy);
    expect(seenArgs).toEqual([['vibe:sess-1', 'task-42', r1.wrappedByZr]]);

    // Fallback when wrapKswarmDriver returns null or bridge is missing — $Zr still called only once.
    const r2 = runDispatchExpr({ wrapKswarmDriver: () => null });
    expect(r2.zrCalls).toBe(1);
    expect(r2.receivedDriver).toBe(r2.wrappedByZr);

    const r3 = runDispatchExpr(undefined);
    expect(r3.zrCalls).toBe(1);
    expect(r3.receivedDriver).toBe(r3.wrappedByZr);
  });

  it('Hook 2: Host.enqueuePrompt unlocks auto-steer and noteSwarmWait for non-AGY CLIs (capabilities.steer true & false)', async () => {
    const { patchedSrc } = loadPatchedServerHooks();
    const enqueueSnippet = extractBetween(
      patchedSrc,
      '/*kitsune-kswarm-enqueue-steer-v1*/let E5=N6t(j10),',
      '}}});function h6i(',
    );
    const vteSrc = extractFunctionByPrefix(patchedSrc, 'function VTe(');
    const cmiSrc = extractFunctionByPrefix(patchedSrc, 'function CMi(');

    async function evalEnqueue(opts: {
      agent: string;
      sessionKey: string;
      prompt: string;
      steerFlag?: boolean;
      controlPrompt?: boolean;
      hasRunningSwarmSub: boolean;
      isKswarmSession: boolean;
      hasKswarmHold: boolean;
      capabilitiesSteer: boolean;
      bridgeAbsent?: boolean;
    }) {
      const steerCalls: Array<[string, string]> = [];
      const swarmWaitNotes: Array<[string, string, string]> = [];
      const telemetryCalls: unknown[] = [];
      const snapshot = {
        taskId: 'task-1',
        phase: 'streaming',
        subAgents: opts.hasRunningSwarmSub
          ? [{ id: 'kswarm:sw1:w1', status: 'running', swarm: { id: 'sw1', member: 'w1' } }]
          : [],
      };
      const ctx: Record<string, unknown> = {
        RegExp,
        dBc: 'antigravity',
        mn: (p: string) => p === 'streaming' || p === 'queued',
        N6t: (msg: Record<string, unknown>) => !msg.controlPrompt && !msg.noQueue,
        oet: () => [],
        globalThis: opts.bridgeAbsent
          ? {}
          : {
              __kitsuneAgentDispatch: {
                isKswarmSession: (sk: string) => sk === opts.sessionKey && opts.isKswarmSession,
                hasKswarmHold: (sk: string) => sk === opts.sessionKey && opts.hasKswarmHold,
              },
            },
        k5: opts.sessionKey,
        n10: opts.agent,
        x5: 'streaming',
        j10: {
          prompt: opts.prompt,
          clientRef: 'ref-1',
          steer: opts.steerFlag ?? false,
          controlPrompt: opts.controlPrompt ?? false,
        },
      };
      vm.createContext(ctx);
      const fn = vm.runInContext(
        `${vteSrc}; ${cmiSrc}; (function() { ${enqueueSnippet} })`,
        ctx,
      ) as () => Record<string, unknown>;
      const host = {
        loom: { io: { getSnapshot: () => ({ snapshot }) } },
        collab: { authorOf: () => undefined },
        agentCards: [{ id: opts.agent, capabilities: { steer: opts.capabilitiesSteer } }],
        turnAwaitsAsk: () => false,
        steer: async (sk: string, ref: string) => {
          steerCalls.push([sk, ref]);
          return true;
        },
        turnTelemetry: {
          observeSwarmSend: (sk: string, info: unknown) => telemetryCalls.push([sk, info]),
        },
        supersedeAsks: () => {},
        queueHolds: {
          noteSwarmWait: (sk: string, tid: string, ref: string) => swarmWaitNotes.push([sk, tid, ref]),
        },
        steeringRefs: new Map(),
        broadcastOutbox: () => {},
        stopAndRun: () => {},
        flush: () => {},
        rememberPromptResult: (_ref: string, res: Record<string, unknown>) => res,
      };
      const result = fn.call(host);
      await Promise.resolve();
      return { result, steerCalls, swarmWaitNotes, telemetryCalls };
    }

    // 1. Claude (capabilities.steer: true) + active KSwarm with running worker -> auto-steers immediately.
    const claudeAuto = await evalEnqueue({
      agent: 'claude',
      sessionKey: 'claude:s1',
      prompt: 'also check edge cases',
      hasRunningSwarmSub: true,
      isKswarmSession: true,
      hasKswarmHold: true,
      capabilitiesSteer: true,
    });
    expect(claudeAuto.steerCalls).toEqual([['claude:s1', 'ref-1']]);
    expect(claudeAuto.swarmWaitNotes).toEqual([]);
    expect(claudeAuto.result).toEqual({ sessionKey: 'claude:s1', taskId: '', queued: true });

    // 2. Vibe (capabilities.steer: false) + active KSwarm with running worker + hold -> auto-steers immediately!
    const vibeAuto = await evalEnqueue({
      agent: 'vibe',
      sessionKey: 'vibe:s1',
      prompt: 'switch worker B to read-only',
      hasRunningSwarmSub: true,
      isKswarmSession: true,
      hasKswarmHold: true,
      capabilitiesSteer: false,
    });
    expect(vibeAuto.steerCalls).toEqual([['vibe:s1', 'ref-1']]);
    expect(vibeAuto.swarmWaitNotes).toEqual([]);
    expect(vibeAuto.result).toEqual({ sessionKey: 'vibe:s1', taskId: '', queued: true });

    // 3. Vibe (capabilities.steer: false) WITHOUT active KSwarm hold -> must NOT steer, notes swarm wait instead.
    const vibeNoHold = await evalEnqueue({
      agent: 'vibe',
      sessionKey: 'vibe:s1',
      prompt: 'hi',
      hasRunningSwarmSub: true,
      isKswarmSession: true,
      hasKswarmHold: false,
      capabilitiesSteer: false,
    });
    expect(vibeNoHold.steerCalls).toEqual([]);
    expect(vibeNoHold.swarmWaitNotes).toEqual([['vibe:s1', 'task-1', 'ref-1']]);

    // 4. Pre-spawn message on Vibe/Claude KSwarm session (no running worker yet) -> calls noteSwarmWait for later auto-steer.
    const preSpawn = await evalEnqueue({
      agent: 'vibe',
      sessionKey: 'vibe:s1',
      prompt: 'prioritize tests first',
      hasRunningSwarmSub: false,
      isKswarmSession: true,
      hasKswarmHold: true,
      capabilitiesSteer: false,
    });
    expect(preSpawn.steerCalls).toEqual([]);
    expect(preSpawn.swarmWaitNotes).toEqual([['vibe:s1', 'task-1', 'ref-1']]);

    // 5. Slash commands on active KSwarm session must NOT auto-steer or noteSwarmWait.
    const slashCmd = await evalEnqueue({
      agent: 'claude',
      sessionKey: 'claude:s1',
      prompt: '/compact',
      hasRunningSwarmSub: true,
      isKswarmSession: true,
      hasKswarmHold: true,
      capabilitiesSteer: true,
    });
    expect(slashCmd.steerCalls).toEqual([]);
    expect(slashCmd.swarmWaitNotes).toEqual([]);

    // 6. Non-KSwarm Claude session must NOT auto-steer.
    const normalClaude = await evalEnqueue({
      agent: 'claude',
      sessionKey: 'claude:normal',
      prompt: 'follow up question',
      hasRunningSwarmSub: true,
      isKswarmSession: false,
      hasKswarmHold: false,
      capabilitiesSteer: true,
    });
    expect(normalClaude.steerCalls).toEqual([]);
    expect(normalClaude.swarmWaitNotes).toEqual([]);

    // 7. Native Antigravity /swarm continues to work unchanged even when bridge is absent.
    const nativeAgy = await evalEnqueue({
      agent: 'antigravity',
      sessionKey: 'antigravity:a1',
      prompt: 'check worker 2',
      hasRunningSwarmSub: true,
      isKswarmSession: false,
      hasKswarmHold: false,
      capabilitiesSteer: true,
      bridgeAbsent: true,
    });
    expect(nativeAgy.steerCalls).toEqual([['antigravity:a1', 'ref-1']]);

    // 8. Explicit steer flag during KSwarm synthesis round (workers done, hold active) unlocks Vibe.
    const vibeExplicitSteer = await evalEnqueue({
      agent: 'vibe',
      sessionKey: 'vibe:s1',
      prompt: 'add one more note',
      steerFlag: true,
      hasRunningSwarmSub: false,
      isKswarmSession: true,
      hasKswarmHold: true,
      capabilitiesSteer: false,
    });
    expect(vibeExplicitSteer.steerCalls).toEqual([['vibe:s1', 'ref-1']]);
  });

  it('Hook 3a: QTi folds multi-wave <kswarm-wakeup> rounds with and without steers into a single Turn 1', () => {
    const { patchedSrc } = loadPatchedServerHooks();
    const fnNames = ['Hf', 'SP', 'zQt', 'UTi', 'QTi', 'DTi', 'NTi', 'MRc', 'LTi', 'xHt', 'BRc', 'FTi', 'ORc'];
    const bundle = fnNames.map((n) => extractFunctionByPrefix(patchedSrc, `function ${n}(`)).join('\n');
    const ctx: Record<string, unknown> = { Array, Set, Map };
    vm.createContext(ctx);
    const { QTi } = vm.runInContext(`${bundle}; ({ QTi })`, ctx) as {
      QTi: (
        nativeTurns: Array<Record<string, unknown>>,
        steeredTurns: Array<Record<string, unknown>>,
        managedTurns?: Array<Record<string, unknown>>,
      ) => Array<Record<string, unknown>>;
    };

    const turn1Prompt = '<kswarm-session coordinator="claude">\n...\n<kswarm-goal>\nAudit repo\n</kswarm-goal>';

    // Case A: Interleaved Turn 1 + Steer 1 + Wave 1 <kswarm-wakeup> + Steer 2 + Wave 2 <kswarm-wakeup> + Turn 2.
    const nativeInterleaved = [
      {
        prompt: turn1Prompt,
        text: 'Dispatching Wave 1.',
        toolCalls: [{ id: 'c1', name: 'dispatch_agent' }],
        usage: { turnOutputTokens: 100, contextUsedTokens: 4000 },
        anchor: 'a1',
        startedAt: 1000,
        updatedAt: 1100,
      },
      {
        prompt: 'Focus on auth module too',
        text: 'Steered worker to include auth.',
        toolCalls: [{ id: 'c2', name: 'steer_dispatched_worker' }],
        usage: { turnOutputTokens: 50, contextUsedTokens: 5000 },
        anchor: 'a2',
        startedAt: 1200,
        updatedAt: 1300,
      },
      {
        prompt: '<kswarm-wakeup>\n<dispatch-result>Wave 1 complete</dispatch-result>',
        text: 'Wave 1 done, dispatching Wave 2 verifier.',
        toolCalls: [{ id: 'c3', name: 'dispatch_agent' }],
        usage: { turnOutputTokens: 80, contextUsedTokens: 6000 },
        anchor: 'a3',
        startedAt: 1400,
        updatedAt: 1500,
      },
      {
        prompt: 'Skip slow integration tests',
        text: 'Noted, keeping verification fast.',
        usage: { turnOutputTokens: 40, contextUsedTokens: 6500 },
        anchor: 'a4',
        startedAt: 1600,
        updatedAt: 1700,
      },
      {
        prompt: '  <kswarm-wakeup>\n<dispatch-result>Wave 2 complete</dispatch-result>',
        text: 'Final summary: all checks pass.',
        usage: { turnOutputTokens: 120, contextUsedTokens: 7000 },
        anchor: 'a5',
        startedAt: 1800,
        updatedAt: 1900,
      },
      {
        prompt: 'Thanks, what next?',
        text: 'You can ship now.',
        anchor: 'a6',
        startedAt: 2000,
        updatedAt: 2100,
      },
    ];
    const managedWithSteers = [
      {
        taskId: 't1',
        prompt: turn1Prompt,
        anchor: 'a5',
        steers: [
          { text: 'Focus on auth module too', at: 1200 },
          { text: 'Skip slow integration tests', at: 1600 },
        ],
      },
    ];
    const folded = QTi(nativeInterleaved, managedWithSteers, managedWithSteers);
    expect(folded).toHaveLength(2);
    expect(folded[0].prompt).toBe(turn1Prompt);
    expect(folded[0].text).toBe(
      [
        'Dispatching Wave 1.',
        'Steered worker to include auth.',
        'Wave 1 done, dispatching Wave 2 verifier.',
        'Noted, keeping verification fast.',
        'Final summary: all checks pass.',
      ].join('\n\n'),
    );
    expect((folded[0].steers as Array<{ text: string; textOffset: number }>).map((s) => s.text)).toEqual([
      'Focus on auth module too',
      'Skip slow integration tests',
    ]);
    // Steer 1 sits right after Round 1 text; Steer 2 sits after Round 1 + Steer 1 + Wave 1 text.
    expect((folded[0].steers as Array<{ textOffset: number }>)[0].textOffset).toBe('Dispatching Wave 1.'.length);
    expect((folded[0].steers as Array<{ textOffset: number }>)[1].textOffset).toBe(
      'Dispatching Wave 1.\n\nSteered worker to include auth.\n\nWave 1 done, dispatching Wave 2 verifier.'.length,
    );
    expect((folded[0].toolCalls as Array<{ id: string }>).map((c) => c.id)).toEqual(['c1', 'c2', 'c3']);
    expect((folded[0].usage as { turnOutputTokens: number }).turnOutputTokens).toBe(390);
    expect(folded[0].anchor).toBe('a5');
    expect(folded[1].prompt).toBe('Thanks, what next?');

    // Case B: 0 steers + multi-wave <kswarm-wakeup> where managed Turn 1 carries the wakeup round's anchor (j10 regression test).
    const nativeNoSteers = [
      { prompt: turn1Prompt, text: 'Dispatched.', anchor: 'a1', startedAt: 100, updatedAt: 150 },
      { prompt: '<kswarm-wakeup>\n<dispatch-result>done</dispatch-result>', text: 'Synthesized.', anchor: 'a2', startedAt: 200, updatedAt: 250 },
    ];
    const managedNoSteers = [{ taskId: 't1', prompt: turn1Prompt, anchor: 'a2', steers: [] }];
    const foldedNoSteers = QTi(nativeNoSteers, [], managedNoSteers);
    expect(foldedNoSteers).toHaveLength(1);
    expect(foldedNoSteers[0].prompt).toBe(turn1Prompt);
    expect(foldedNoSteers[0].text).toBe('Dispatched.\n\nSynthesized.');
    expect(foldedNoSteers[0].anchor).toBe('a2');

    // Case C: Truncated native window starting with <kswarm-wakeup> (no previous turn) does not throw.
    const truncated = [{ prompt: '<kswarm-wakeup>\norphan', text: 'Only tail' }];
    expect(QTi(truncated, [], [])).toEqual(truncated);
  });

  it('Hook 3b: composeFrom strips leading <agent-dispatch> policy prefix so Codex/DeepSeek Turn 1 aligns in QTi & JTi without duplication', () => {
    const { patchedSrc } = loadPatchedServerHooks();
    const composeM2Snippet = extractBetween(
      patchedSrc,
      'let _m2r=n10["seededRows"]',
      '}let H10,J9=true,',
    );
    const fnNames = [
      'Hf',
      'SP',
      'zQt',
      'qxe',
      'Qsr',
      '_9',
      'P7e',
      'UTi',
      'QTi',
      'DTi',
      'NTi',
      'MRc',
      'LTi',
      'xHt',
      'BRc',
      'FTi',
      'ORc',
      'JTi',
      'XTi',
      'zTi',
      'QRc',
    ];
    const bundle = fnNames.map((n) => extractFunctionByPrefix(patchedSrc, `function ${n}(`)).join('\n');
    const ctx: Record<string, unknown> = {
      Array,
      Set,
      Map,
      RegExp,
      URc: 60000,
      NRc: /^<notification\s[^>]*\bsource_kind="/,
      mn: (p: string) => p === 'streaming' || p === 'queued',
    };
    vm.createContext(ctx);
    const runPipeline = vm.runInContext(
      `${bundle}; (function(b10, n10, x5, v10, q5) { let B2 = []; ${composeM2Snippet}; return { M2, N2, B2 }; })`,
      ctx,
    ) as (
      includeLive: boolean,
      n10: Record<string, unknown>,
      x5: Array<Record<string, unknown>>,
      v10: Record<string, unknown> | null,
      q5: Record<string, unknown> | null,
    ) => {
      M2: Array<Record<string, unknown>>;
      N2: Array<Record<string, unknown>>;
      B2: Array<Record<string, unknown>>;
    };

    const kswarmPrompt = '<kswarm-session coordinator="codex">\nPlaybook\n</kswarm-session>\n\n<kswarm-goal>\nFix bug\n</kswarm-goal>';
    const prefixedNativePrompt = `<agent-dispatch mode="active">\nExecutors...\n</agent-dispatch>\n\n${kswarmPrompt}`;
    const rawTurns = [
      { prompt: prefixedNativePrompt, text: 'Dispatched workers.', anchor: 'a1', startedAt: 1000, updatedAt: 1100 },
      { prompt: 'Please check Windows paths', text: 'Adjusted worker.', anchor: 'a2', startedAt: 1200, updatedAt: 1300 },
      { prompt: '<kswarm-wakeup>\n<dispatch-result>All done</dispatch-result>', text: 'Fixed.', anchor: 'a3', startedAt: 1400, updatedAt: 1500 },
    ];
    const n10 = { turns: rawTurns, seededRows: 0 };

    // During live Synthesis Round: JTi must strip the entire folded Turn 1 -> B2 is [] (zero duplicate Turn 1!).
    const liveSnap = {
      taskId: 't1',
      phase: 'streaming',
      prompt: kswarmPrompt,
      text: 'Dispatched workers.\n\nAdjusted worker.\n\nFixed.',
      steers: [{ text: 'Please check Windows paths', at: 1200 }],
    };
    const liveRes = runPipeline(false, n10, [], null, liveSnap);
    expect(liveRes.N2).toHaveLength(1);
    expect(liveRes.N2[0].prompt).toBe(kswarmPrompt);
    expect((liveRes.N2[0].steers as Array<{ text: string }>).map((s) => s.text)).toEqual([
      'Please check Windows paths',
    ]);
    expect(liveRes.B2).toEqual([]);
    // Original n10.turns must not be mutated in place.
    expect(rawTurns[0].prompt).toBe(prefixedNativePrompt);

    // After settle & reload: N2 has 1 clean Turn 1 matching managed Turn 1 prompt verbatim.
    const settledManaged = [{ taskId: 't1', prompt: kswarmPrompt, anchor: 'a3', steers: liveSnap.steers }];
    const reloadRes = runPipeline(false, n10, settledManaged, settledManaged[0], null);
    expect(reloadRes.B2).toHaveLength(1);
    expect(reloadRes.B2[0].prompt).toBe(kswarmPrompt);
    expect(reloadRes.B2[0].text).toBe('Dispatched workers.\n\nAdjusted worker.\n\nFixed.');
    expect(reloadRes.B2[0].anchor).toBe('a3');

    // Bare <agent-dispatch> with empty remainder is preserved instead of blanking out prompt.
    const bareOnly = '<agent-dispatch mode="disabled">Agent dispatch is now OFF.</agent-dispatch>';
    const bareRes = runPipeline(false, { turns: [{ prompt: bareOnly, text: 'ok' }], seededRows: 0 }, [], null, null);
    expect(bareRes.M2[0].prompt).toBe(bareOnly);
  });
});
