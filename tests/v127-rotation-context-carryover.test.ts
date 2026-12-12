import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';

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

const tempDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('v1.2.7 Account-Rotation Conversation Context Carryover (Section 6z + 6w-1a)', () => {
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

    const requiredKeys = [
      'vibeWarmDriver',
      'rotationAgyNativeSessionExists',
      'rotationOpencodeNativeSessionExists',
      'rotationAcpNisFreshFallback',
      'rotationAcpRunTurnFallbackSeed',
      'rotationTranscriptCarryoverKXr',
    ];
    for (const key of requiredKeys) {
      expect(['patched', 'already-patched'], `pass1.report.${key}`).toContain(pass1.report[key]);
    }

    const pass2 = mod.purifyServerMainContent(pass1.src);
    expect(pass2.changed).toBe(false);
    expect(pass2.src).toBe(pass1.src);
    for (const key of requiredKeys) {
      expect(pass2.report[key], `pass2.report.${key}`).toBe('already-patched');
    }

    expect(() => new vm.Script(pass1.src, { filename: 'v127-rotation-server-main.cjs' })).not.toThrow();
  });

  it('FAe.nativeSessionExists checks <accountHome>/.gemini/antigravity-cli/conversations/<id>.db per account', () => {
    expect(patchedSrc.length).toBeGreaterThan(0);

    const anchor = '["tui"](a10){return this["print"]["tui"](a10)}["nativeSessionExists"](a10){';
    const anchorIdx = patchedSrc.indexOf(anchor);
    expect(anchorIdx).toBeGreaterThan(-1);
    const methodStart = patchedSrc.indexOf('["nativeSessionExists"](a10){', anchorIdx);
    const methodBlock = extractBalancedBlock(patchedSrc, methodStart);

    const bbCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function BB(a10){'));
    const posCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function Pos(a10,b10){'));

    const homeA = makeTmpDir('kitsune-agy-acctA-');
    const homeB = makeTmpDir('kitsune-agy-acctB-');
    const defaultHome = makeTmpDir('kitsune-agy-default-');

    const sid = '749c5d74-1523-4391-8b00-98afe0d32182';
    const convDirA = path.join(homeA, '.gemini', 'antigravity-cli', 'conversations');
    fs.mkdirSync(convDirA, { recursive: true });
    fs.writeFileSync(path.join(convDirA, `${sid}.db`), 'sqlite-stub');

    const convDirDef = path.join(defaultHome, '.gemini', 'antigravity-cli', 'conversations');
    fs.mkdirSync(convDirDef, { recursive: true });
    fs.writeFileSync(path.join(convDirDef, 'default-session.db'), 'sqlite-stub');

    const obj = vm.runInNewContext(
      `${bbCode}\n${posCode}\n({ ${methodBlock} })`,
      {
        process,
        jw: 'JAY_AGY_ACCOUNT_HOME',
        Aj: { default: path },
        Ubt: { default: fs },
        G0n: { default: { homedir: () => defaultHome } },
      },
    ) as { nativeSessionExists: (input: any) => boolean };

    // Empty / invalid session IDs -> false
    expect(obj.nativeSessionExists({ sessionId: '', env: { JAY_AGY_ACCOUNT_HOME: homeA } })).toBe(false);
    expect(obj.nativeSessionExists({ sessionId: '   ', env: { JAY_AGY_ACCOUNT_HOME: homeA } })).toBe(false);
    expect(obj.nativeSessionExists({ sessionId: '../escape', env: { JAY_AGY_ACCOUNT_HOME: homeA } })).toBe(false);
    expect(obj.nativeSessionExists(null)).toBe(false);

    // Present in Account A -> true
    expect(obj.nativeSessionExists({ sessionId: sid, env: { JAY_AGY_ACCOUNT_HOME: homeA } })).toBe(true);
    // Absent in Account B after auto-rotation -> false (triggers Hub MZr transcript seeding!)
    expect(obj.nativeSessionExists({ sessionId: sid, env: { JAY_AGY_ACCOUNT_HOME: homeB } })).toBe(false);
    // Falls back to os.homedir() when env has no home override
    expect(obj.nativeSessionExists({ sessionId: 'default-session', env: {} })).toBe(true);
    expect(obj.nativeSessionExists({ sessionId: sid, env: {} })).toBe(false);
  });

  it('makeMistralVibeDriver.nativeSessionExists checks <VIBE_HOME>/logs/session/unified/<id> and handles fresh/future layouts', () => {
    expect(patchedSrc.length).toBeGreaterThan(0);

    const drvIdx = patchedSrc.indexOf('function makeMistralVibeDriver(command,log){');
    expect(drvIdx).toBeGreaterThan(-1);
    const drvBlock = extractBalancedBlock(patchedSrc, drvIdx);

    const acctA = makeTmpDir('kitsune-vibe-acctA-');
    const acctB = makeTmpDir('kitsune-vibe-acctB-');
    const acctFresh = makeTmpDir('kitsune-vibe-fresh-');
    const acctFuture = makeTmpDir('kitsune-vibe-future-');

    const sid = 'vibe-sess-12345';
    fs.mkdirSync(path.join(acctA, 'logs', 'session', 'unified', sid), { recursive: true });
    fs.mkdirSync(path.join(acctB, 'logs', 'session', 'unified'), { recursive: true });
    fs.mkdirSync(path.join(acctFuture, 'logs', 'session', 'v2-store'), { recursive: true });

    let activeVibeHome = '';
    const driver = vm.runInNewContext(`${drvBlock}\nmakeMistralVibeDriver("vibe-acp", () => {})`, {
      require,
      Ww: class {
        constructor(_cfg: any) {}
      },
      Cf: () => ({ env: {} }),
      liteVibeActiveEnv: () => (activeVibeHome ? { VIBE_HOME: activeVibeHome } : {}),
      liteVibeWarmMax: () => 1,
      liteVibeConfigMtime: () => null,
      liteVibeApplySelection: async () => {},
      liteStripWinLongPath: (p: string) => p.replace(/^\\\\\?\\/, ''),
      z8: () => ({}),
    }) as { nativeSessionExists: (input: any) => boolean };

    // Empty / invalid IDs -> false
    expect(driver.nativeSessionExists({ sessionId: '', env: { VIBE_HOME: acctA } })).toBe(false);
    expect(driver.nativeSessionExists({ sessionId: '..', env: { VIBE_HOME: acctA } })).toBe(false);

    // No VIBE_HOME anywhere -> true (cannot prove absent)
    expect(driver.nativeSessionExists({ sessionId: sid, env: {} })).toBe(true);

    // Present in Account A (including Windows \\?\ long path prefix) -> true
    expect(driver.nativeSessionExists({ sessionId: sid, env: { VIBE_HOME: acctA } })).toBe(true);
    expect(driver.nativeSessionExists({ sessionId: sid, env: { VIBE_HOME: `\\\\?\\${acctA}` } })).toBe(true);

    // Missing in Account B (unified dir exists, session absent) -> false
    expect(driver.nativeSessionExists({ sessionId: sid, env: { VIBE_HOME: acctB } })).toBe(false);

    // Fresh Account C (no logs/session dir at all) -> false
    expect(driver.nativeSessionExists({ sessionId: sid, env: { VIBE_HOME: acctFresh } })).toBe(false);

    // Unknown future layout (logs/session exists, no unified/ dir) -> true (future-proof)
    expect(driver.nativeSessionExists({ sessionId: sid, env: { VIBE_HOME: acctFuture } })).toBe(true);

    // Falls back to liteVibeActiveEnv().VIBE_HOME when input.env omits VIBE_HOME
    activeVibeHome = acctA;
    expect(driver.nativeSessionExists({ sessionId: sid, env: {} })).toBe(true);
    activeVibeHome = acctB;
    expect(driver.nativeSessionExists({ sessionId: sid, env: {} })).toBe(false);
  });

  it('ebe.nativeSessionExists checks XDG_DATA_HOME/opencode/opencode.db (and channel DBs) before falling back to Xls', () => {
    expect(patchedSrc.length).toBeGreaterThan(0);

    const anchor = '["listNativeSessions"](a10){return Jls(a10["workdir"],a10["limit"])}["nativeSessionExists"](a10){';
    const anchorIdx = patchedSrc.indexOf(anchor);
    expect(anchorIdx).toBeGreaterThan(-1);
    const methodStart = patchedSrc.indexOf('["nativeSessionExists"](a10){', anchorIdx);
    const methodBlock = extractBalancedBlock(patchedSrc, methodStart);

    const xdgA = makeTmpDir('kitsune-oc-acctA-');
    const xdgB = makeTmpDir('kitsune-oc-acctB-');
    const xdgChannel = makeTmpDir('kitsune-oc-chan-');
    fs.mkdirSync(path.join(xdgChannel, 'opencode'), { recursive: true });
    fs.writeFileSync(path.join(xdgChannel, 'opencode', 'opencode-beta.db'), 'stub');

    const dbCatalogs = new Map<string, Set<string> | null | 'throw'>([
      [path.join(xdgA, 'opencode', 'opencode.db'), new Set(['oc-sess-1'])],
      [path.join(xdgB, 'opencode', 'opencode.db'), new Set(['oc-other'])],
      [path.join(xdgChannel, 'opencode', 'opencode.db'), null],
      [path.join(xdgChannel, 'opencode', 'opencode-beta.db'), new Set(['oc-beta-1'])],
    ]);
    const xlsSpy = vi.fn(() => true);
    const jaeSpy = vi.fn((dbPath: string) => {
      const entry = dbCatalogs.get(dbPath);
      if (entry === 'throw') throw new Error('SQLITE_BUSY');
      return entry ?? null;
    });

    const obj = vm.runInNewContext(`({ ${methodBlock} })`, {
      require,
      JAe: jaeSpy,
      Xls: xlsSpy,
    }) as { nativeSessionExists: (input: any) => boolean };

    // Empty sessionId -> false
    expect(obj.nativeSessionExists({ sessionId: '', env: { XDG_DATA_HOME: xdgA } })).toBe(false);

    // Session exists in Account A XDG_DATA_HOME/opencode/opencode.db -> true (no Xls fallback)
    expect(obj.nativeSessionExists({ sessionId: 'oc-sess-1', env: { XDG_DATA_HOME: xdgA } })).toBe(true);
    expect(xlsSpy).not.toHaveBeenCalled();

    // Session missing in Account B DB -> false
    expect(obj.nativeSessionExists({ sessionId: 'oc-sess-1', env: { XDG_DATA_HOME: xdgB } })).toBe(false);

    // Fresh account where opencode.db does not exist -> false (JAe returns null)
    const xdgFresh = makeTmpDir('kitsune-oc-fresh-');
    expect(obj.nativeSessionExists({ sessionId: 'oc-sess-1', env: { XDG_DATA_HOME: xdgFresh } })).toBe(false);

    // Channel DB opencode-beta.db contains session -> true
    expect(obj.nativeSessionExists({ sessionId: 'oc-beta-1', env: { XDG_DATA_HOME: xdgChannel } })).toBe(true);
    expect(obj.nativeSessionExists({ sessionId: 'oc-missing', env: { XDG_DATA_HOME: xdgChannel } })).toBe(false);

    // DB read error -> safe conservative true
    dbCatalogs.set(path.join(xdgA, 'opencode', 'opencode.db'), 'throw');
    expect(obj.nativeSessionExists({ sessionId: 'oc-sess-1', env: { XDG_DATA_HOME: xdgA } })).toBe(true);

    // No XDG_DATA_HOME -> falls back to Xls(id, JAY_SANDBOX_HOME)
    expect(obj.nativeSessionExists({ sessionId: 'oc-sess-1', env: { JAY_SANDBOX_HOME: '/sandbox' } })).toBe(true);
    expect(xlsSpy).toHaveBeenCalledWith('oc-sess-1', '/sandbox');
  });

  it('ACP Nis flags freshFallback: true on session/load refusal and Ww.runTurn seeds prompt & aM.opening without double-seeding', async () => {
    expect(patchedSrc.length).toBeGreaterThan(0);

    // 1. Test Nis directly
    const nisCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('async function Nis(a10){'));
    const { Nis } = vm.runInNewContext(`${nisCode}\n({ Nis })`, {
      iI: (err: any) => Boolean(err && typeof err === 'object' && err.code === -32001),
      sI: (err: any, fallback: string) => err?.message || fallback,
    }) as { Nis: (opts: any) => Promise<any> };

    const makeNisOpts = (sessionId: string | null, loadResp: any) => {
      const emitted: string[] = [];
      const logs: string[] = [];
      const client = {
        isAlive: () => true,
        request: async (method: string) => {
          if (method === 'session/load' || method === 'session/resume') return loadResp;
          if (method === 'session/new') return { result: { sessionId: 'fresh-sid-999' } };
          return {};
        },
      };
      return {
        emitted,
        logs,
        opts: {
          id: 'antigravity',
          client,
          sessionId,
          parked: false,
          reusableIdle: false,
          repurposedSessionId: null,
          resumes: false,
          closes: false,
          aborted: () => false,
          until: <T>(p: Promise<T>) => p,
          setReplaying: () => {},
          newParams: () => ({}),
          loadParams: (id: string) => ({ sessionId: id }),
          emitSession: (id: string) => emitted.push(id),
          log: (m: string) => logs.push(m),
        },
      };
    };

    // Case A: brand-new session (no sessionId) -> NO freshFallback flag
    const freshNew = makeNisOpts(null, {});
    const resNew = await Nis(freshNew.opts);
    expect(resNew).toEqual({ kind: 'ok', sessionId: 'fresh-sid-999', session: { sessionId: 'fresh-sid-999' } });
    expect(resNew.freshFallback).toBeUndefined();

    // Case B: session/load succeeds -> NO freshFallback flag
    const loaded = makeNisOpts('existing-sid', { result: { ok: true } });
    const resLoad = await Nis(loaded.opts);
    expect(resLoad).toEqual({ kind: 'ok', sessionId: 'existing-sid', session: { ok: true } });
    expect(resLoad.freshFallback).toBeUndefined();

    // Case C: session/load refused -> falls back to session/new WITH freshFallback: true!
    const refused = makeNisOpts('missing-sid', { error: { code: -32001, message: 'session not found' } });
    const resRefused = await Nis(refused.opts);
    expect(resRefused).toEqual({
      kind: 'ok',
      sessionId: 'fresh-sid-999',
      session: { sessionId: 'fresh-sid-999' },
      freshFallback: true,
    });
    expect(refused.emitted).toEqual(['fresh-sid-999']);
    expect(refused.logs.some((l) => l.includes('session/load refused missing-sid'))).toBe(true);

    // 2. Test Ww.runTurn fallback seeding block directly (with both aM steerable hbt & non-steerable bX paths)
    const runTurnStart = patchedSrc.indexOf('ae=bT["sessionId"];let _prompt=b10["prompt"];');
    expect(runTurnStart).toBeGreaterThan(-1);
    const runTurnEndMarker = 'ce=await bo(aM?aM["run"](bX,bZ,k5,at,()=>as["isAlive"](),cy=>(bv["ran"]=true,ca(cy))):bX(_prompt,bZ));';
    const runTurnEnd = patchedSrc.indexOf(runTurnEndMarker, runTurnStart);
    expect(runTurnEnd).toBeGreaterThan(runTurnStart);
    const runTurnSnippet = patchedSrc.slice(runTurnStart, runTurnEnd + runTurnEndMarker.length);

    const runFallbackScenario = async (opts: {
      prompt: string;
      freshFallback?: boolean;
      withSteerObj: boolean;
      withContinuation: boolean;
      historyResult?: any[];
    }) => {
      const sentPrompts: string[] = [];
      const logs: string[] = [];
      const historySpy = vi.fn(async () => opts.historyResult ?? [{ prompt: 'Task 1', text: 'Done 1' }]);
      const aM = opts.withSteerObj
        ? {
            opening: opts.prompt,
            run: (bX: (p: string, att: any[]) => Promise<any>, bZ: any[]) => bX(aM!.opening, bZ),
          }
        : null;
      const bT = { kind: 'ok', sessionId: 'fresh-sid-999', session: null, ...(opts.freshFallback ? { freshFallback: true } : {}) };
      const b10: any = {
        prompt: opts.prompt,
        attachments: [],
        ...(opts.withContinuation ? { continuation: { history: historySpy } } : {}),
      };
      const driverThis = {
        id: 'antigravity',
        cfg: { promptTimeoutMs: 5000, log: (m: string) => logs.push(m) },
        applySelection: async () => {},
        awaitAgentIdle: async () => {},
        holdTurn: async () => {},
      };
      const fn = vm.runInNewContext(
        `(async function(bT, b10, aM, as, k5, at, ag, ar, aX, bv, bo, b0n, PAe, Yis, tvn) {
          let ae = null, bz = 0;
          ${runTurnSnippet}
          return { ae, _prompt, opening: aM ? aM.opening : null, ce };
        })`,
        {},
      ) as (...args: any[]) => Promise<any>;

      const out = await fn.call(
        driverThis,
        bT,
        b10,
        aM,
        {
          isAlive: () => true,
          request: async (_m: string, params: any) => {
            sentPrompts.push(params.prompt);
            return { result: { ok: true } };
          },
        },
        { signal: { aborted: false } },
        {},
        null,
        false,
        new Set(),
        { ran: false, ms: 0, since: null },
        <T>(p: Promise<T>) => p,
        Symbol('aborted'),
        Symbol('warm-lost'),
        (text: string) => text,
        (hist: any[], _budget: any, _curPrompt: string) =>
          hist.length ? `<prior-conversation turns=${hist.length}>\nUser: ${hist[0].prompt}\n</prior-conversation>` : null,
      );
      return { ...out, sentPrompts, historySpy, logs };
    };

    // Steerable path (aM present) + freshFallback -> updates aM.opening AND sends seeded prompt
    const steeredFallback = await runFallbackScenario({
      prompt: 'continue',
      freshFallback: true,
      withSteerObj: true,
      withContinuation: true,
    });
    expect(steeredFallback.historySpy).toHaveBeenCalledTimes(1);
    expect(steeredFallback.opening).toContain('<prior-conversation turns=1>');
    expect(steeredFallback.opening).toMatch(/\n\ncontinue$/);
    expect(steeredFallback.sentPrompts).toEqual([steeredFallback.opening]);
    expect(steeredFallback.logs.some((l: string) => l.includes('seeded prompt from transcript'))).toBe(true);

    // Non-steerable path (aM null) + freshFallback -> passes seeded _prompt to bX
    const directFallback = await runFallbackScenario({
      prompt: 'continue',
      freshFallback: true,
      withSteerObj: false,
      withContinuation: true,
    });
    expect(directFallback.sentPrompts[0]).toContain('<prior-conversation turns=1>');
    expect(directFallback.sentPrompts[0]).toMatch(/\n\ncontinue$/);

    // No freshFallback -> NEVER calls history(), sends original prompt untouched
    const normalLoad = await runFallbackScenario({
      prompt: 'follow up',
      freshFallback: false,
      withSteerObj: true,
      withContinuation: true,
    });
    expect(normalLoad.historySpy).not.toHaveBeenCalled();
    expect(normalLoad.sentPrompts).toEqual(['follow up']);

    // Already-seeded prompt -> zero double-seeding even if freshFallback is true!
    const preSeeded = '<prior-conversation turns=1>\nUser: hi\n</prior-conversation>\n\ncontinue';
    const noDoubleSeed = await runFallbackScenario({
      prompt: preSeeded,
      freshFallback: true,
      withSteerObj: true,
      withContinuation: true,
    });
    expect(noDoubleSeed.sentPrompts).toEqual([preSeeded]);
  });

  it('hardened KXr (tvn/nvn/WXr) preserves step-0 errors, mid-turn toolCalls+steers, multi-switch continue chains, and clamps oversized turns while keeping HQe/GXr intact', () => {
    expect(patchedSrc.length).toBeGreaterThan(0);

    const htCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function HT(a10){'));
    const hxrCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function HXr(a10,b10=evn){'));
    const tvnCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function tvn(b10,c10=evn,d10){'));
    const nvnCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function nvn(a10,b10,c10=evn){'));
    const gxrCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function GXr(a10){'));
    const hqeCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function HQe(a10){'));
    const wxrCode = extractBalancedBlock(patchedSrc, patchedSrc.indexOf('function WXr(b10,c10,d10){'));

    const kxr = vm.runInNewContext(
      `${htCode}\n${hxrCode}\n${tvnCode}\n${nvnCode}\n${gxrCode}\n${hqeCode}\n${wxrCode}\n({ HT, HXr, tvn, nvn, GXr, HQe, WXr })`,
      {
        evn: 60_000,
        fKa: 'Interrupted by user.',
        mKa: {
          tag: 'fork-context',
          note: '[Forked transcript follows.]',
        },
        gKa: {
          tag: 'prior-conversation',
          note: '[This session continues here; the transcript so far follows. Continue from this context; do not re-answer it. The next user message follows the closing tag.]',
        },
        Zwn: {
          tag: 'unanswered-messages',
          note: '[The user sent these earlier and stopped them before you answered; you have not seen them until now. Read them together with the user message that follows the closing tag.]',
        },
      },
    ) as {
      HT: (t: any) => boolean;
      HXr: (turns: any[], budget?: number) => string | null;
      tvn: (turns: any[], budget?: number, currentPrompt?: string) => string | null;
      nvn: (turns: any[], currentPrompt?: string, budget?: number) => string | null;
      GXr: (turns: any[]) => any[];
      HQe: (t: any) => boolean;
      WXr: (turns: any[], cfg: { tag: string; note: string }, budget: number) => string | null;
    };

    // 1. HQe & GXr remain strictly untouched for user-interrupted turns ("Interrupted by user.")
    const userStoppedTurn = { prompt: 'Stop this', text: '', error: 'Interrupted by user.', sessionId: null };
    const quotaStep0Turn = { prompt: 'Refactor auth.ts', text: '', reasoning: '', toolCalls: [], error: 'Individual quota reached', sessionId: null };
    expect(kxr.HQe(userStoppedTurn)).toBe(true);
    expect(kxr.HQe(quotaStep0Turn)).toBe(false);
    expect(kxr.GXr([userStoppedTurn])).toHaveLength(1);
    expect(kxr.GXr([quotaStep0Turn])).toHaveLength(0);

    // User-stopped unanswered turn still uses original Zwn.note
    const userStoppedSeed = kxr.nvn([userStoppedTurn], 'next prompt');
    expect(userStoppedSeed).toContain('stopped them before you answered');
    expect(userStoppedSeed).toContain('User: Stop this');

    // 2. Step-0 quota error after completed Turn 1 -> preserves Turn 1 + Turn 2 with accurate failure note
    const step0History = [
      { prompt: 'Build widget.ts', text: 'Created widget.ts.', error: null },
      quotaStep0Turn,
    ];
    const step0Seed = kxr.tvn(step0History, 60_000, 'continue');
    expect(step0Seed).not.toBeNull();
    expect(step0Seed).toContain('<prior-conversation turns=1>');
    expect(step0Seed).toContain('User: Build widget.ts');
    expect(step0Seed).toContain('Assistant: Created widget.ts.');
    expect(step0Seed).toContain('<unanswered-messages turns=1>');
    expect(step0Seed).toContain('previous turn failed before you could answer');
    expect(step0Seed).not.toContain('stopped them before you answered');
    expect(step0Seed).toContain('User: Refactor auth.ts');

    // Step-0 quota error on the VERY FIRST turn (no prior completed turns) -> still emits unanswered-messages
    const firstTurnFailSeed = kxr.tvn([quotaStep0Turn], 60_000, 'continue');
    expect(firstTurnFailSeed).toContain('<unanswered-messages turns=1>');
    expect(firstTurnFailSeed).toContain('User: Refactor auth.ts');

    // 3. Mid-turn interrupted turn with toolCalls + steers (live incident reproduction!)
    const manyToolCalls = Array.from({ length: 10 }, (_, i) => ({
      id: `tc-${i}`,
      name: i % 2 === 0 ? 'read_file' : 'edit_file',
      summary: `file_${i}.ts`,
      status: i < 9 ? 'done' : 'running',
      result: i === 9 ? undefined : `ok_${i}`,
    }));
    const midTurnHistory = [
      {
        prompt: 'Audit the build pipeline',
        text: 'Found 2 issues in build.mjs.',
        steers: [{ text: 'Also check portable script', at: 1000 }],
        toolCalls: [{ id: 'done-1', name: 'read_file', summary: 'build.mjs', status: 'done' }],
        error: null,
      },
      {
        prompt: 'Fix both issues and run tests',
        text: '',
        reasoning: 'Editing files and running vitest...',
        steers: [{ text: 'Make sure Windows paths work too', at: 2000 }, 'Double-check manifest hashes'],
        toolCalls: manyToolCalls,
        error: 'Individual quota reached',
      },
    ];
    const midTurnSeed = kxr.tvn(midTurnHistory, 60_000, 'continue')!;
    expect(midTurnSeed).toContain('User (steer): Also check portable script');
    expect(midTurnSeed).toContain('User (steer): Make sure Windows paths work too');
    expect(midTurnSeed).toContain('User (steer): Double-check manifest hashes');
    // Completed turn 1 (has text, no error) does NOT bloat with tool calls
    expect(midTurnSeed).not.toContain('read_file: build.mjs');
    // Interrupted turn 2 includes compact last 8 of 10 tool calls!
    expect(midTurnSeed).toContain('Assistant (last 8 of 10 tool calls):');
    expect(midTurnSeed).not.toContain('file_0.ts');
    expect(midTurnSeed).not.toContain('file_1.ts');
    expect(midTurnSeed).toContain('read_file: file_2.ts [done] -> ok_2');
    expect(midTurnSeed).toContain('edit_file: file_9.ts [running]');
    // Interrupted-turn resumption note appended before </prior-conversation>
    expect(midTurnSeed).toContain(
      '[Note: The previous turn was interrupted before completion (Individual quota reached); resume and finish the pending task.]\n</prior-conversation>',
    );

    // 4. Multi-switch continue chain (A -> B -> C): skips bare failed "continue" retries (empty OR reasoning-only)
    const multiSwitchHistory = [
      {
        prompt: 'Implement feature Z',
        text: 'Started implementing Z in z.ts',
        toolCalls: [{ id: 't1', name: 'edit_file', summary: 'z.ts', status: 'done' }],
        error: 'Individual quota reached',
      },
      {
        // Account B bare step-0 failed continue
        prompt: 'continue',
        text: '',
        reasoning: '',
        toolCalls: [],
        error: 'Individual quota reached',
      },
      {
        // Account C reasoning-only failed continue (no text, no toolCalls, no steers)
        prompt: 'Continue',
        text: '',
        reasoning: 'Let me check what was happening...',
        toolCalls: [],
        error: 'Rate limit exceeded',
      },
    ];
    const multiSwitchSeed = kxr.tvn(multiSwitchHistory, 60_000, 'continue')!;
    expect(multiSwitchSeed).toContain('<prior-conversation turns=1>');
    expect(multiSwitchSeed).toContain('User: Implement feature Z');
    expect(multiSwitchSeed).not.toContain('User: continue');
    expect(multiSwitchSeed).not.toContain('User: Continue');
    expect(multiSwitchSeed).toContain('resume and finish the pending task');

    // A "continue" turn that DID produce partial progress (text or toolCalls) IS kept!
    const progressContinueHistory = [
      multiSwitchHistory[0],
      {
        prompt: 'continue',
        text: 'Added unit tests in z.test.ts',
        toolCalls: [{ id: 't2', name: 'edit_file', summary: 'z.test.ts', status: 'done' }],
        error: 'Individual quota reached',
      },
    ];
    const progressSeed = kxr.tvn(progressContinueHistory, 60_000, 'continue')!;
    expect(progressSeed).toContain('<prior-conversation turns=2>');
    expect(progressSeed).toContain('Added unit tests in z.test.ts');

    // 5. Oversized single entry clamping in WXr: one huge turn cannot evict surrounding recent context!
    const hugeDump = 'HEAD_MARKER_' + 'X'.repeat(80_000) + '_TAIL_MARKER';
    const clampHistory = [
      { prompt: 'First critical instruction', text: 'Acknowledged first instruction.', error: null },
      { prompt: 'Dump the huge log', text: hugeDump, error: null },
      { prompt: 'Now fix the bug we discussed', text: 'Working on it...', error: 'Individual quota reached' },
    ];
    const clampedSeed = kxr.tvn(clampHistory, 10_000, 'continue')!;
    expect(clampedSeed).toContain('First critical instruction');
    expect(clampedSeed).toContain('Now fix the bug we discussed');
    expect(clampedSeed).toContain('HEAD_MARKER_');
    expect(clampedSeed).toContain('_TAIL_MARKER');
    expect(clampedSeed).toContain('...[truncated ');
    // Total body stays tightly bounded around the 10k budget (plus header/footer/note)
    expect(clampedSeed.length).toBeLessThan(11_000);

    // Even when the VERY LAST entry is huge, its preceding user prompt is still preserved!
    const lastHugeHistory = [
      { prompt: 'Summarize the huge file carefully', text: hugeDump, error: null },
    ];
    const lastHugeSeed = kxr.tvn(lastHugeHistory, 5_000, 'next')!;
    expect(lastHugeSeed).toContain('User: Summarize the huge file carefully');
    expect(lastHugeSeed).toContain('HEAD_MARKER_');
    expect(lastHugeSeed).toContain('_TAIL_MARKER');
    expect(lastHugeSeed.length).toBeLessThan(5_800);
  });
});
