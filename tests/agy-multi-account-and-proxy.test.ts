import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendorDir = path.join(root, 'vendor');
const vendorPkgPath = path.join(vendorDir, 'package.json');
const vendorShimPath = path.join(vendorDir, 'server-shim.cjs');
const vendorServerPath = path.join(vendorDir, 'server-main.cjs');
const vendorRendererAssetsDir = path.join(vendorDir, 'renderer', 'assets');
const triagePendingPath = path.join(vendorRendererAssetsDir, 'triage-pending-lCQ0IVcJ.js');
const backLinkPath = path.join(vendorRendererAssetsDir, 'back-link-CjrrYOzb.js');
const settingsModalPath = path.join(vendorRendererAssetsDir, 'settings-modal-CejBoFnQ.js');

const EXPECTED_VERSION = '1.2.11';
const STALE_UPSTREAM_VERSION = ['0', '0', '867'].join('.');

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
    if (ch === openCh) {
      depth += 1;
    } else if (ch === closeCh) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  throw new Error(`Unbalanced ${openCh}...${closeCh} block starting at index ${openIdx}`);
}

function extractFunctionByPrefix(src: string, prefix: string, startFrom = 0): string {
  const startIdx = src.indexOf(prefix, startFrom);
  if (startIdx === -1) {
    throw new Error(`Could not locate function prefix: ${prefix}`);
  }
  const parenOpen = src.indexOf('(', startIdx);
  if (parenOpen === -1) {
    throw new Error(`Could not locate parameter list for: ${prefix}`);
  }
  const parenClose = findBalancedEnd(src, parenOpen, '(', ')');
  const openIdx = src.indexOf('{', parenClose + 1);
  if (openIdx === -1) {
    throw new Error(`Could not locate opening brace for: ${prefix}`);
  }
  const endIdx = findBalancedEnd(src, openIdx, '{', '}');
  return src.slice(startIdx, endIdx + 1);
}

function extractMethodAroundAnchor(src: string, anchor: string, methodPrefix: string): string {
  const anchorIdx = src.indexOf(anchor);
  if (anchorIdx === -1) {
    throw new Error(`Could not locate method anchor: ${anchor}`);
  }
  const startIdx = src.lastIndexOf(methodPrefix, anchorIdx);
  if (startIdx === -1) {
    throw new Error(`Could not locate method prefix "${methodPrefix}" before "${anchor}"`);
  }
  const parenOpen = src.indexOf('(', startIdx);
  if (parenOpen === -1) {
    throw new Error(`Could not locate parameter list for method: ${methodPrefix}`);
  }
  const parenClose = findBalancedEnd(src, parenOpen, '(', ')');
  const openIdx = src.indexOf('{', parenClose + 1);
  if (openIdx === -1) {
    throw new Error(`Could not locate opening brace for method: ${methodPrefix}`);
  }
  const endIdx = findBalancedEnd(src, openIdx, '{', '}');
  return src.slice(startIdx, endIdx + 1);
}

function readVendorServer(): string | null {
  return fs.existsSync(vendorServerPath) ? fs.readFileSync(vendorServerPath, 'utf8') : null;
}

describe('version consistency (1.2.11)', () => {
  it('keeps tracked manifests, Electron main, and renderer UI synced to 1.2.11', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version?: string };
    expect(pkg.version).toBe(EXPECTED_VERSION);

    const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')) as {
      version?: string;
      packages?: Record<string, { version?: string }>;
    };
    expect(lock.version).toBe(EXPECTED_VERSION);
    expect(lock.packages?.['']?.version).toBe(EXPECTED_VERSION);

    const mainSrc = fs.readFileSync(path.join(root, 'electron', 'main.ts'), 'utf8');
    expect(mainSrc).toContain(`const PRODUCT_VERSION = '${EXPECTED_VERSION}';`);

    const appSrc = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8');
    expect(appSrc).toContain(`?? '${EXPECTED_VERSION}'`);

    const bridgeSrc = fs.readFileSync(path.join(root, 'src', 'lib', 'bridge.ts'), 'utf8');
    expect(bridgeSrc).toContain(`productVersion: '${EXPECTED_VERSION}'`);

    const aboutSrc = fs.readFileSync(path.join(root, 'src', 'pages', 'About.tsx'), 'utf8');
    expect(aboutSrc).toContain(`<span className="mono">${EXPECTED_VERSION}</span>`);
  });

  it('keeps vendor package, backend bundle, and settings modal synced to 1.2.11 with zero stale upstream version', () => {
    if (fs.existsSync(vendorPkgPath)) {
      const vendorPkg = JSON.parse(fs.readFileSync(vendorPkgPath, 'utf8')) as { version?: string };
      expect(vendorPkg.version).toBe(EXPECTED_VERSION);
    }

    const serverSrc = readVendorServer();
    if (serverSrc !== null) {
      expect(serverSrc).toContain(`re();var H3="${EXPECTED_VERSION}";`);
      expect(serverSrc).not.toContain(`var H3="${STALE_UPSTREAM_VERSION}"`);
      expect(serverSrc).not.toContain(STALE_UPSTREAM_VERSION);
    }

    if (fs.existsSync(settingsModalPath)) {
      const modalSrc = fs.readFileSync(settingsModalPath, 'utf8');
      expect(modalSrc).toContain(`title:"Kitsune v${EXPECTED_VERSION}"`);
      expect(modalSrc).not.toContain(`Kitsune v${STALE_UPSTREAM_VERSION}`);
      expect(modalSrc).not.toContain(STALE_UPSTREAM_VERSION);
    }
  });
});

describe('Electron & shim safe portable env defaults', () => {
  it('sets JAY_NO_AGENT_EGRESS and AGY_CLI_FORCE_FILE_TOKEN_STORAGE across backend launcher, fetch-vendor, smoke, and vendor shim', () => {
    const backendSrc = fs.readFileSync(path.join(root, 'electron', 'backend.ts'), 'utf8');
    expect(backendSrc).toContain("JAY_NO_AGENT_EGRESS: process.env.JAY_NO_AGENT_EGRESS ?? '1'");
    expect(backendSrc).toContain(
      "AGY_CLI_FORCE_FILE_TOKEN_STORAGE: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE ?? '1'",
    );

    const fetchVendorSrc = fs.readFileSync(path.join(root, 'scripts', 'fetch-vendor.mjs'), 'utf8');
    expect(fetchVendorSrc).toContain("if (process.env.JAY_NO_AGENT_EGRESS === undefined) process.env.JAY_NO_AGENT_EGRESS = '1';");
    expect(fetchVendorSrc).toContain(
      "if (process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === undefined) process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1';",
    );

    const smokeSrc = fs.readFileSync(path.join(root, 'scripts', 'smoke.mjs'), 'utf8');
    expect(smokeSrc).toContain("JAY_NO_AGENT_EGRESS: process.env.JAY_NO_AGENT_EGRESS ?? '1'");
    expect(smokeSrc).toContain(
      "AGY_CLI_FORCE_FILE_TOKEN_STORAGE: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE ?? '1'",
    );

    if (fs.existsSync(vendorShimPath)) {
      const shimSrc = fs.readFileSync(vendorShimPath, 'utf8');
      expect(shimSrc).toContain('JAY_NO_AGENT_EGRESS');
      expect(shimSrc).toContain('AGY_CLI_FORCE_FILE_TOKEN_STORAGE');

      // Run the shim's portable-defaults IIFE in an isolated vm context.
      const marker = '// Apply safe portable defaults when launched in portable mode.';
      const markerIdx = shimSrc.indexOf(marker);
      expect(markerIdx).toBeGreaterThan(-1);
      const requireIdx = shimSrc.indexOf("module.exports = require('./server-main.cjs');", markerIdx);
      expect(requireIdx).toBeGreaterThan(markerIdx);
      const iife = shimSrc.slice(markerIdx, requireIdx);

      const portableEnv: Record<string, string | undefined> = { JAY_LITE_PORTABLE: '1' };
      vm.runInNewContext(iife, { process: { env: portableEnv } });
      expect(portableEnv.JAY_NO_AGENT_EGRESS).toBe('1');
      expect(portableEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1');

      const optInEnv: Record<string, string | undefined> = {
        JAY_LITE_PORTABLE: '1',
        JAY_NO_AGENT_EGRESS: '0',
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '0',
      };
      vm.runInNewContext(iife, { process: { env: optInEnv } });
      expect(optInEnv.JAY_NO_AGENT_EGRESS).toBe('0');
      expect(optInEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('0');

      const nonPortableEnv: Record<string, string | undefined> = {};
      vm.runInNewContext(iife, { process: { env: nonPortableEnv } });
      expect(nonPortableEnv.JAY_NO_AGENT_EGRESS).toBeUndefined();
      expect(nonPortableEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBeUndefined();
    }
  });
});

describe('backend purify-server.mjs anchors & behavioral regression tests', () => {
  it('defines all proxy isolation, token storage, effort, multi-account, cache, and version anchors in purify-server.mjs', () => {
    const scriptSrc = fs.readFileSync(path.join(root, 'scripts', 'purify-server.mjs'), 'utf8');
    const expectedAnchors = [
      'portable agent-config proxy guard vWa',
      'PAC cache stale-while-revalidate SCn',
      'PAC fallthrough guard rb',
      'Windows/portable Antigravity token isolation woe',
      'Antigravity xhigh suffix check vYa',
      'FAe.applySelection empty catalog resilience',
      'FAe.versionOf short failure cooldown',
      'Antigravity effort validation JJs',
      'Antigravity home account model filter KVs',
      'Antigravity post-import model catalog refresh litePostImportRefresh',
      'host.setAccount Antigravity warm release and model refresh',
      'host.addAccount active account check',
      'host.removeAccountById Antigravity warm release',
      'liteClearAllAccounts Antigravity warm release',
      'liteWriteAccountsStore cache invalidation',
      'liteReadAccountsStore stat memoization',
      'appVersionH3',
      'server-shim.cjs portable defaults',
    ];
    for (const label of expectedAnchors) {
      expect(scriptSrc, `missing anchor in scripts/purify-server.mjs: ${label}`).toContain(label);
    }
  });

  it('vWa blocks host agent-config proxy sniffing in portable mode unless NO_AGENT_EGRESS=0', () => {
    const serverSrc = readVendorServer();
    if (!serverSrc) return;

    const vWaSrc = extractFunctionByPrefix(serverSrc, 'function vWa(a10)');
    const emptyHints = { http: null, https: null, caFile: null, exceptions: [] };
    const foundHints = { http: 'http://127.0.0.1:7890', https: 'http://127.0.0.1:7890', caFile: null, exceptions: [] };

    const runVWa = (env: Record<string, string | undefined>) => {
      const wWaSpy = vi.fn(() => foundHints);
      const sandbox = {
        process: { env },
        ht: (key: string) => env[`JAY_${key}`],
        wQe: emptyHints,
        bWa: [{ agent: 'claude', file: ({ home }: { home?: string }) => `${home ?? ''}/settings.json` }],
        wWa: wWaSpy,
        ewn: (h: { http: string | null; https: string | null }) => Boolean(h.http || h.https),
      };
      const fn = vm.runInNewContext(`(${vWaSrc})`, sandbox) as (home?: string) => unknown;
      const result = fn('/mock-home');
      return { result, wWaCalls: wWaSpy.mock.calls.length };
    };

    // Portable mode blocks sniffing by default even if JAY_NO_AGENT_EGRESS is unset.
    expect(runVWa({ JAY_LITE_PORTABLE: '1' })).toEqual({ result: emptyHints, wWaCalls: 0 });
    // Explicit JAY_NO_AGENT_EGRESS=0 opts back in.
    expect(runVWa({ JAY_LITE_PORTABLE: '1', JAY_NO_AGENT_EGRESS: '0' })).toEqual({
      result: foundHints,
      wWaCalls: 1,
    });
    // Explicit JAY_NO_AGENT_EGRESS=1 always blocks (even non-portable).
    expect(runVWa({ JAY_NO_AGENT_EGRESS: '1' })).toEqual({ result: emptyHints, wWaCalls: 0 });
    // Non-portable with unset env allows sniffing.
    expect(runVWa({})).toEqual({ result: foundHints, wWaCalls: 1 });
  });

  it('SCn returns stale cached proxy (including null for direct) while triggering background refresh', () => {
    const serverSrc = readVendorServer();
    if (!serverSrc) return;

    const sCnSrc = extractFunctionByPrefix(serverSrc, 'function SCn(a10,b10)');
    const kCn = new Map<string, { at: number; proxy: string | null }>();
    const jZaSpy = vi.fn();
    let nowMs = 100_000;
    const ttlMs = 30_000;
    let noPac: string | undefined;

    const sandbox = {
      ht: (key: string) => (key === 'NO_PAC' ? noPac : undefined),
      kCn,
      NZa: ttlMs,
      jZa: jZaSpy,
      Date: { now: () => nowMs },
    };
    const SCn = vm.runInNewContext(`(${sCnSrc})`, sandbox) as (
      pacUrl: string,
      target: { protocol: string; hostname: string },
    ) => string | null | undefined;

    const target = { protocol: 'https:', hostname: 'api.example.invalid' };
    const pac = 'http://127.0.0.1:9000/proxy.pac';
    const key = `${pac}|https://api.example.invalid`;

    // Cold cache miss triggers background jZa and returns undefined.
    expect(SCn(pac, target)).toBeUndefined();
    expect(jZaSpy).toHaveBeenCalledTimes(1);

    // Fresh cached proxy returns without triggering jZa.
    kCn.set(key, { at: nowMs - 5_000, proxy: 'http://127.0.0.1:8080' });
    expect(SCn(pac, target)).toBe('http://127.0.0.1:8080');
    expect(jZaSpy).toHaveBeenCalledTimes(1);

    // Expired cached proxy returns stale proxy AND triggers background jZa.
    nowMs += ttlMs + 1;
    expect(SCn(pac, target)).toBe('http://127.0.0.1:8080');
    expect(jZaSpy).toHaveBeenCalledTimes(2);

    // Expired cached DIRECT (null) returns null (not undefined!) AND triggers background jZa.
    kCn.set(key, { at: nowMs - ttlMs, proxy: null });
    expect(SCn(pac, target)).toBeNull();
    expect(jZaSpy).toHaveBeenCalledTimes(3);

    // NO_PAC=1 disables PAC resolution entirely.
    noPac = '1';
    expect(SCn(pac, target)).toBeUndefined();
    expect(jZaSpy).toHaveBeenCalledTimes(3);
  });

  it('rb does not fall through to iye() agent-config when y4.pac is present and SCn returns undefined', () => {
    const serverSrc = readVendorServer();
    if (!serverSrc) return;

    const rbSrc = extractFunctionByPrefix(serverSrc, 'function rb(');
    const makeRb = (opts: {
      scnResult: string | null | undefined;
      tdsResult: boolean;
      iyeHints?: { http: string | null; https: string | null; exceptions: string[] };
    }) => {
      const iyeSpy = vi.fn(
        () => opts.iyeHints ?? { http: 'http://127.0.0.1:7890', https: 'http://127.0.0.1:7890', exceptions: [] },
      );
      const scnSpy = vi.fn(() => opts.scnResult);
      const sandbox = {
        process: { env: {} },
        sye: () => false,
        Ec: (v: string | null | undefined) => v ?? null,
        ht: () => undefined,
        liteReadNetworkNoProxy: () => '',
        pgt: () => false,
        YZa: () => null,
        xCn: () => undefined,
        Zwt: () => ({ http: null, https: null, socksUrl: null, pac: null, exceptions: [] }),
        SCn: scnSpy,
        tds: () => opts.tdsResult,
        iye: iyeSpy,
      };
      const rb = vm.runInNewContext(`(${rbSrc})`, sandbox) as (
        url: { protocol: string; hostname: string },
        env?: Record<string, string | undefined>,
        sys?: {
          http: string | null;
          https: string | null;
          socksUrl: string | null;
          pac: string | null;
          exceptions: string[];
        },
      ) => Record<string, unknown>;
      return { rb, iyeSpy, scnSpy };
    };

    const url = { protocol: 'https:', hostname: 'cloudcode.example.invalid' };
    const sysWithPac = {
      http: null,
      https: null,
      socksUrl: null,
      pac: 'http://127.0.0.1:9000/auto.pac',
      exceptions: [],
    };

    // Cold PAC (SCn === undefined) with tds=false -> returns none + unusable, NEVER invokes iye().
    const coldUnusable = makeRb({ scnResult: undefined, tdsResult: false });
    expect(coldUnusable.rb(url, {}, sysWithPac)).toEqual({
      proxy: null,
      source: 'none',
      unusable: { kind: 'pac', value: sysWithPac.pac },
    });
    expect(coldUnusable.scnSpy).toHaveBeenCalledTimes(1);
    expect(coldUnusable.iyeSpy).not.toHaveBeenCalled();

    // Cold PAC (SCn === undefined) with tds=true -> returns plain none, NEVER invokes iye().
    const coldUsable = makeRb({ scnResult: undefined, tdsResult: true });
    expect(coldUsable.rb(url, {}, sysWithPac)).toEqual({ proxy: null, source: 'none' });
    expect(coldUsable.iyeSpy).not.toHaveBeenCalled();

    // Resolved PAC (including null for DIRECT) -> returns source:'pac', NEVER invokes iye().
    const resolvedDirect = makeRb({ scnResult: null, tdsResult: true });
    expect(resolvedDirect.rb(url, {}, sysWithPac)).toEqual({ proxy: null, source: 'pac' });
    expect(resolvedDirect.iyeSpy).not.toHaveBeenCalled();

    // Without PAC -> falls through to iye() (agent-config).
    const noPac = makeRb({ scnResult: undefined, tdsResult: true });
    const sysNoPac = { http: null, https: null, socksUrl: null, pac: null, exceptions: [] };
    expect(noPac.rb(url, {}, sysNoPac)).toEqual({
      proxy: 'http://127.0.0.1:7890',
      source: 'agent-config',
    });
    expect(noPac.iyeSpy).toHaveBeenCalledTimes(1);
  });

  it('woe returns une (AGY_CLI_FORCE_FILE_TOKEN_STORAGE="true") on win32 and in portable mode', () => {
    const serverSrc = readVendorServer();
    if (!serverSrc) return;

    expect(serverSrc).toContain(
      'une={"SSH_CONNECTION":"127.0.0.1 0 127.0.0.1 0","AGY_CLI_FORCE_FILE_TOKEN_STORAGE":"true"}',
    );
    const woeSrc = extractFunctionByPrefix(serverSrc, 'function woe()');
    const une = {
      SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 0',
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true',
    };

    const runWoe = (platform: string, portable: boolean, dzn: boolean) => {
      const fn = vm.runInNewContext(`(${woeSrc})`, {
        Dzn: dzn,
        une,
        process: { platform, env: portable ? { JAY_LITE_PORTABLE: '1' } : {} },
      }) as () => Record<string, string>;
      return fn();
    };

    expect(runWoe('win32', false, false)).toEqual(une);
    expect(runWoe('linux', true, false)).toEqual(une);
    expect(runWoe('darwin', true, false)).toEqual(une);
    expect(runWoe('linux', false, true)).toEqual(une);
    expect(runWoe('linux', false, false)).toEqual({});
  });

  it('vYa rejects -xhigh, -low, -medium, and -high suffixes while accepting bare gemini models', () => {
    const serverSrc = readVendorServer();
    if (!serverSrc) return;

    const vYaSrc = extractFunctionByPrefix(serverSrc, 'function vYa(a10)');
    const vYa = vm.runInNewContext(`(${vYaSrc})`, {}) as (model: string | null | undefined) => boolean;

    expect(vYa('gemini-4-neon')).toBe(true);
    expect(vYa('gemini-3.1-pro')).toBe(true);
    expect(vYa('')).toBe(true);
    expect(vYa(null)).toBe(true);

    expect(vYa('gemini-4-neon-xhigh')).toBe(false);
    expect(vYa('gemini-4-neon-high')).toBe(false);
    expect(vYa('gemini-4-neon-medium')).toBe(false);
    expect(vYa('gemini-4-neon-low')).toBe(false);
    expect(vYa('claude-opus-4-6')).toBe(false);
  });

  it('FAe.applySelection retries once when H10 is empty and rewrites persistent unknown model id error', async () => {
    const serverSrc = readVendorServer();
    if (!serverSrc) return;

    const methodSrc = extractMethodAroundAnchor(serverSrc, 'H10["length"]===0', 'async["applySelection"](');

    const runApplySelection = async (opts: {
      availableModels: Array<{ modelId: string }>;
      mustSelectImpl: (conn: unknown, method: string, params: Record<string, unknown>) => Promise<unknown>;
    }) => {
      const delays: number[] = [];
      const mustSelect = vi.fn(opts.mustSelectImpl);
      const emitted: unknown[] = [];
      const sandbox = {
        Error,
        setInterval: () => ({ unref: () => undefined }),
        setTimeout: (cb: () => void, ms: number) => {
          delays.push(ms);
          cb();
          return 0;
        },
        CJa: 1000,
        _bt: () => null,
        Wos: (model: string) => model,
      };
      const holder = vm.runInNewContext(`({ ${methodSrc} })`, sandbox) as {
        applySelection: (
          conn: unknown,
          sessionId: string,
          req: { model: string; effort?: string | null; extraArgs?: string[] },
          initResult: { models?: { availableModels?: Array<{ modelId: string }>; currentModelId?: string | null } },
          sessionObj: unknown,
          sink: { emit: (ev: unknown) => void },
        ) => Promise<void>;
      };
      const host = {
        takeSwarmTasks: () => null,
        swarmParks: new Map(),
        openRecord: () => ({ promptsPoll: null }),
        readTaken: () => undefined,
        openSelection: new Map(),
        mustSelect,
      };
      await holder.applySelection.call(
        host,
        { id: 'conn-1' },
        'sess-1',
        { model: 'gemini-4-neon', effort: null },
        { models: { availableModels: opts.availableModels, currentModelId: null } },
        {},
        { emit: (ev) => emitted.push(ev) },
      );
      return { mustSelect, delays, emitted };
    };

    // 1) Empty H10 + transient Unknown model ID -> retries once after 800ms and succeeds.
    let transientAttempt = 0;
    const recovered = await runApplySelection({
      availableModels: [],
      mustSelectImpl: async () => {
        transientAttempt += 1;
        if (transientAttempt === 1) throw new Error('Unknown model ID: gemini-4-neon');
        return {};
      },
    });
    expect(recovered.mustSelect).toHaveBeenCalledTimes(2);
    expect(recovered.delays).toEqual([800]);
    expect(recovered.emitted).toEqual([{ type: 'model', model: 'gemini-4-neon' }]);

    // 2) Empty H10 + persistent Unknown model ID -> retries once and throws non-"unknown model id" catalog-unavailable error.
    let persistentCalls = 0;
    let persistentErr: Error | null = null;
    try {
      await runApplySelection({
        availableModels: [],
        mustSelectImpl: async () => {
          persistentCalls += 1;
          throw new Error('Unknown model ID: gemini-4-neon');
        },
      });
    } catch (err) {
      persistentErr = err as Error;
    }
    expect(persistentCalls).toBe(2);
    expect(persistentErr).toBeInstanceOf(Error);
    expect(persistentErr?.message).toContain('Antigravity model catalog unavailable');
    expect(persistentErr?.message).not.toMatch(/unknown model id/i);

    // 3) Empty H10 + unrelated error -> does not retry, rethrows as-is.
    let otherCalls = 0;
    await expect(
      runApplySelection({
        availableModels: [],
        mustSelectImpl: async () => {
          otherCalls += 1;
          throw new Error('RPC connection reset');
        },
      }),
    ).rejects.toThrow('RPC connection reset');
    expect(otherCalls).toBe(1);

    // 4) Non-empty H10 + Unknown model ID -> preserves standard Unknown model ID error without retrying.
    let populatedCalls = 0;
    await expect(
      runApplySelection({
        availableModels: [{ modelId: 'gemini-3-flash' }],
        mustSelectImpl: async () => {
          populatedCalls += 1;
          throw new Error('Unknown model ID: gemini-4-neon');
        },
      }),
    ).rejects.toThrow(/Unknown model ID/i);
    expect(populatedCalls).toBe(1);
  });

  it('JJs strips unsupported Antigravity effort when vOt(model) does not include it and accepts supported effort', () => {
    const serverSrc = readVendorServer();
    if (!serverSrc) return;

    const jJsSrc = extractFunctionByPrefix(serverSrc, 'function JJs(a10,b10,c10)');
    let catalogItems: string[] = ['gemini-3-flash', 'gemini-4-neon'];
    const effortMap: Record<string, string[]> = {
      'gemini-3-flash': [],
      'gemini-4-neon': ['low', 'high'],
    };

    const JJs = vm.runInNewContext(`(${jJsSrc})`, {
      Uh: {},
      m2e: ['low', 'medium', 'high', 'xhigh'],
      Nx: () => catalogItems,
      vOt: (model: string) => effortMap[model] ?? [],
      $r: () => false,
      aJs: () => null,
      _8e: () => null,
    }) as (agent: string, model: string | null, effort: string | null) => string | null;

    // Model with no effort variants -> strips effort.
    expect(JJs('antigravity', 'gemini-3-flash', 'high')).toBeNull();
    // Model supporting ['low', 'high'] -> accepts supported, strips unsupported.
    expect(JJs('antigravity', 'gemini-4-neon', 'low')).toBe('low');
    expect(JJs('antigravity', 'gemini-4-neon', 'high')).toBe('high');
    expect(JJs('antigravity', 'gemini-4-neon', 'medium')).toBeNull();
    expect(JJs('antigravity', 'gemini-4-neon', 'xhigh')).toBeNull();
    // Invalid effort token always stripped.
    expect(JJs('antigravity', 'gemini-4-neon', 'turbo')).toBeNull();

    // When catalog is not yet loaded (Nx() empty), valid m2e effort passes through.
    catalogItems = [];
    expect(JJs('antigravity', 'gemini-4-neon', 'high')).toBe('high');
    expect(JJs('antigravity', 'gemini-4-neon', 'turbo')).toBeNull();
  });

  it('KVs filters Antigravity home accounts using v6n cache while preserving rental PXl behavior', () => {
    const serverSrc = readVendorServer();
    if (!serverSrc) return;

    const emSrc = extractFunctionByPrefix(serverSrc, 'function Em(a10)');
    const pxlSrc = extractFunctionByPrefix(serverSrc, 'function PXl(a10,b10)');
    const kvsSrc = extractFunctionByPrefix(serverSrc, 'function KVs(a10,b10)');

    const accounts: Record<string, { agent: string; kind: string }> = {
      'home-free': { agent: 'antigravity', kind: 'home' },
      'home-empty': { agent: 'antigravity', kind: 'home' },
      'home-cold': { agent: 'antigravity', kind: 'home' },
      'rental-one': { agent: 'antigravity', kind: 'rental' },
      'rental-cold': { agent: 'antigravity', kind: 'rental' },
      'codex-one': { agent: 'codex', kind: 'home' },
    };
    const v6n = new Map<string, Array<{ id: string }>>([
      ['home-free', [{ id: 'gemini-3-flash' }, { id: 'gemini-4-neon-high' }]],
      ['home-empty', []],
      ['rental-one', [{ id: 'claude-sonnet-4-6' }]],
    ]);
    const zVsSpy = vi.fn();

    const KVs = vm.runInNewContext(
      `${emSrc}\n${pxlSrc}\n(${kvsSrc})`,
      {
        yps: /-(low|medium|high|xhigh)$/,
        WVs: /^claude-/,
        Zr: () => accounts,
        js: (store: typeof accounts, id: string) => store[id],
        v6n,
        zVs: zVsSpy,
        Date: { now: () => 555_000 },
      },
    ) as (accountId: string, modelId: string) => boolean;

    // Home account with loaded model list: present -> false, missing -> true.
    expect(KVs('home-free', 'gemini-3-flash')).toBe(false);
    expect(KVs('home-free', 'gemini-4-neon')).toBe(false);
    expect(KVs('home-free', 'claude-opus-4-6')).toBe(true);
    expect(zVsSpy).not.toHaveBeenCalled();

    // Home account with empty cached list -> conservative false.
    expect(KVs('home-empty', 'claude-opus-4-6')).toBe(false);

    // Home account cache miss -> triggers zVs and returns false.
    expect(KVs('home-cold', 'claude-opus-4-6')).toBe(false);
    expect(zVsSpy).toHaveBeenCalledWith('home-cold', false, 555_000);

    // Rental account preserves PXl behavior (claude-* present -> false, missing -> true, non-claude -> true).
    expect(KVs('rental-one', 'claude-sonnet-4-6')).toBe(false);
    expect(KVs('rental-one', 'claude-opus-4-6')).toBe(true);
    expect(KVs('rental-one', 'gemini-3-flash')).toBe(true);

    // Rental cache miss -> triggers zVs and delegates to PXl(null, model).
    expect(KVs('rental-cold', 'claude-sonnet-4-6')).toBe(false);
    expect(KVs('rental-cold', 'gemini-3-flash')).toBe(true);
    expect(zVsSpy).toHaveBeenCalledWith('rental-cold', false, 555_000);

    // Non-antigravity account -> always false.
    expect(KVs('codex-one', 'gpt-5')).toBe(false);
  });

  it('liteReadAccountsStore caches by (file, mtimeMs, size), clones safely, and invalidates on liteWriteAccountsStore', () => {
    const serverSrc = readVendorServer();
    if (!serverSrc) return;

    const writeFnSrc = extractFunctionByPrefix(serverSrc, 'function liteWriteAccountsStore(cfg)');
    const readFnSrc = extractFunctionByPrefix(serverSrc, 'function liteReadAccountsStore(settingObj)');
    expect(serverSrc).toContain('let _liteAcctCache = null;');

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-acct-cache-'));
    const acctFile = path.join(tmpRoot, 'accounts.json');

    try {
      let readFileCalls = 0;
      const wrappedFs = {
        ...fs,
        readFileSync: ((...args: Parameters<typeof fs.readFileSync>) => {
          readFileCalls += 1;
          return fs.readFileSync(...args);
        }) as typeof fs.readFileSync,
      };

      const sandbox = {
        require: (mod: string) => {
          if (mod === 'node:fs') return wrappedFs;
          if (mod === 'node:path') return path;
          throw new Error(`Unexpected require: ${mod}`);
        },
        process: { pid: process.pid },
        console,
        structuredClone,
        liteAccountsRoot: () => tmpRoot,
        liteAccountsFile: () => acctFile,
        liteMigrateLegacyAccountsIfNeeded: () => undefined,
        liteNormalizeAccountsOverlay: (raw: Record<string, unknown>) => ({
          agent_accounts: Array.isArray(raw?.agent_accounts) ? raw.agent_accounts : [],
          current_agent_account:
            raw?.current_agent_account && typeof raw.current_agent_account === 'object'
              ? raw.current_agent_account
              : {},
        }),
      };

      const api = vm.runInNewContext(
        `let _liteAcctCache = null;\n${writeFnSrc}\n${readFnSrc}\n({ write: liteWriteAccountsStore, read: liteReadAccountsStore })`,
        sandbox,
      ) as {
        write: (cfg: Record<string, unknown>) => void;
        read: (setting?: Record<string, unknown>) => {
          agent_accounts: Array<{ id: string }>;
          current_agent_account: Record<string, string>;
        };
      };

      // Write initial accounts file.
      api.write({
        agent_accounts: [{ id: 'acct-one' }],
        current_agent_account: { antigravity: 'acct-one' },
      });

      // First read hits disk.
      const first = api.read();
      expect(readFileCalls).toBe(1);
      expect(first.agent_accounts).toEqual([{ id: 'acct-one' }]);
      expect(first.current_agent_account).toEqual({ antigravity: 'acct-one' });

      // Mutate returned clone -> must NOT corrupt cache.
      first.agent_accounts.push({ id: 'mutated-local' });
      first.current_agent_account.antigravity = 'mutated-id';

      // Second read hits cache (no extra readFileSync) and returns unmutated data.
      const second = api.read();
      expect(readFileCalls).toBe(1);
      expect(second.agent_accounts).toEqual([{ id: 'acct-one' }]);
      expect(second.current_agent_account).toEqual({ antigravity: 'acct-one' });

      // Write invalidates cache; next read loads updated contents from disk.
      api.write({
        agent_accounts: [{ id: 'acct-one' }, { id: 'acct-two' }],
        current_agent_account: { antigravity: 'acct-two' },
      });
      const third = api.read();
      expect(readFileCalls).toBe(2);
      expect(third.agent_accounts).toEqual([{ id: 'acct-one' }, { id: 'acct-two' }]);
      expect(third.current_agent_account).toEqual({ antigravity: 'acct-two' });

      // External file modification changing size busts stat cache.
      fs.writeFileSync(
        acctFile,
        JSON.stringify({
          version: 1,
          agent_accounts: [{ id: 'acct-external-three' }],
          current_agent_account: { antigravity: 'acct-external-three' },
        }),
        'utf8',
      );
      const fourth = api.read();
      expect(readFileCalls).toBe(3);
      expect(fourth.current_agent_account).toEqual({ antigravity: 'acct-external-three' });
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('includes Antigravity warm-process release, active-account init, and short versionOf retry in vendor/server-main.cjs', () => {
    const serverSrc = readVendorServer();
    if (!serverSrc) return;

    expect(serverSrc).toContain(
      '["versionOf"](a10){let b10=this["versions"]["get"](a10);if(b10&&(b10["usable"]||Date["now"]()-b10["at"]<15e3))return b10["asked"];',
    );
    expect(serverSrc).toContain('this["antigravityDriver"]?.["releaseIdleWarm"]?.("account switch")');
    expect(serverSrc).toContain('if(Qre(j10,b10)||!j10["current_agent_account"]?.[b10])j10=oH(j10,g4);');
    expect(serverSrc).toContain('this["antigravityDriver"]?.["releaseIdleWarm"]?.("account removed")');
    expect(serverSrc).toContain('host["antigravityDriver"]?.["releaseIdleWarm"]?.("accounts cleared")');
    expect(serverSrc).toContain('if (typeof zVs === "function") await zVs(accountId, true, Date.now());');
  });
});

describe('renderer purify-renderer.mjs anchors & behavioral regression tests', () => {
  it('defines account-switch refresh, effort clearing, xme badge, and version sync patches in purify-renderer.mjs', () => {
    const scriptSrc = fs.readFileSync(path.join(root, 'scripts', 'purify-renderer.mjs'), 'utf8');
    const expectedAnchors = [
      'bDt track per-agent accounts signature map',
      'bDt refresh catalog on active account / auto / roster change',
      'xHs enforce null effort when effortByModel[model] is empty',
      'n4 enforce null effort when effortByModel[model] is empty',
      'cle revalidate model and effort on catalog refresh',
      'cle session-restore enforce effortByModel[H] semantics',
      'cle selectModel clear stale effort when effortByModel[O] is empty',
      'cle return guard sanitize effort before prompt/prewarm/UI',
      'xme fall back to session.ownAccount on settled turns',
      'xme use generic local route tag instead of live account on settled turns without turnAccount',
      'sync Kitsune version title with root package.json',
    ];
    for (const label of expectedAnchors) {
      expect(scriptSrc, `missing anchor in scripts/purify-renderer.mjs: ${label}`).toContain(label);
    }
  });

  it('xHs and n4 return effort: null when effortByModel[model] is empty (no fallback to defaultEffort or stale pick)', () => {
    if (!fs.existsSync(triagePendingPath) || !fs.existsSync(backLinkPath)) return;

    const tpSrc = fs.readFileSync(triagePendingPath, 'utf8');
    const blSrc = fs.readFileSync(backLinkPath, 'utf8');

    const antSrc = extractFunctionByPrefix(tpSrc, 'function ant(e)');
    const wiSrc = extractFunctionByPrefix(tpSrc, 'function wi(e,t)');
    const elSrc = extractFunctionByPrefix(tpSrc, 'function EL(e,t)');
    const xHsSrc = extractFunctionByPrefix(tpSrc, 'function xHs(e,t)');
    const n4Src = extractFunctionByPrefix(blSrc, 'function n4(e,n)');

    const xHs = vm.runInNewContext(`${antSrc}\n${wiSrc}\n${elSrc}\n(${xHsSrc})`, {}) as (
      catalog: Record<string, unknown>,
      model?: string | null,
    ) => { model: string | null; effort: string | null };

    const n4 = vm.runInNewContext(
      `${antSrc}\n${wiSrc}\n${elSrc}\nconst YB=ant,Vc=wi,gg=EL;\n(${n4Src})`,
      {},
    ) as (
      catalog: Record<string, unknown>,
      pick: { model?: string | null; effort?: string | null } | null,
    ) => { model: string | null; effort: string | null } | null;

    const catalog = {
      defaultModel: 'gemini-3-flash',
      defaultEffort: 'high',
      models: [{ id: 'gemini-3-flash' }, { id: 'gemini-4-neon' }, { id: 'legacy-model' }],
      effort: [{ id: 'low' }, { id: 'high', default: true }],
      effortByModel: {
        'gemini-3-flash': [],
        'gemini-4-neon': [{ id: 'low' }, { id: 'medium', default: true }],
      },
    };

    // xHs: explicit empty effortByModel[model] must yield effort: null (no defaultEffort fallback).
    expect(xHs(catalog, 'gemini-3-flash')).toEqual({ model: 'gemini-3-flash', effort: null });
    expect(xHs(catalog, null)).toEqual({ model: 'gemini-3-flash', effort: null });
    // xHs: non-empty effortByModel[model] picks valid default from that model's list.
    expect(xHs(catalog, 'gemini-4-neon')).toEqual({ model: 'gemini-4-neon', effort: 'medium' });
    // xHs: model omitted from effortByModel falls back to top-level catalog.effort.
    expect(xHs(catalog, 'legacy-model')).toEqual({ model: 'legacy-model', effort: 'high' });

    // n4: stale composerPicks.effort is cleared to null when effortByModel[model] is [].
    expect(n4(catalog, { model: 'gemini-3-flash', effort: 'high' })).toEqual({
      model: 'gemini-3-flash',
      effort: null,
    });
    // n4: stale model falls back to defaultModel and still respects empty effortByModel[defaultModel].
    expect(n4(catalog, { model: 'removed-model', effort: 'high' })).toEqual({
      model: 'gemini-3-flash',
      effort: null,
    });
    // n4: preserves valid effort and normalizes unsupported effort for models that have effort tiers.
    expect(n4(catalog, { model: 'gemini-4-neon', effort: 'low' })).toEqual({
      model: 'gemini-4-neon',
      effort: 'low',
    });
    expect(n4(catalog, { model: 'gemini-4-neon', effort: 'xhigh' })).toEqual({
      model: 'gemini-4-neon',
      effort: 'medium',
    });
    // n4: all-unavailable effort entries also yield null.
    const unavailCatalog = {
      ...catalog,
      effortByModel: { 'gemini-4-neon': [{ id: 'high', unavailable: true }] },
    };
    expect(n4(unavailCatalog, { model: 'gemini-4-neon', effort: 'high' })).toEqual({
      model: 'gemini-4-neon',
      effort: null,
    });
  });

  it('bDt case "accounts" posts getCatalog refresh on account/auto/roster changes and ignores hydration & quota-only frames', () => {
    if (!fs.existsSync(triagePendingPath)) return;

    const tpSrc = fs.readFileSync(triagePendingPath, 'utf8');
    const bDtSrc = extractFunctionByPrefix(tpSrc, 'function bDt(e)');

    const catalogsState: Record<string, unknown> = { antigravity: {} };
    const sandbox = {
      _C: new WeakMap(),
      _: { getState: () => ({ catalogs: catalogsState }) },
    };
    const bDt = vm.runInNewContext(`(${bDtSrc})`, sandbox) as (client: {
      onFrame: (cb: (frame: Record<string, unknown>) => void) => () => void;
      post: (msg: Record<string, unknown>) => void;
    }) => () => void;

    let onFrameCb: ((frame: Record<string, unknown>) => void) | null = null;
    const posted: Array<Record<string, unknown>> = [];
    const client = {
      onFrame: (cb: (frame: Record<string, unknown>) => void) => {
        onFrameCb = cb;
        return () => {
          onFrameCb = null;
        };
      },
      post: (msg: Record<string, unknown>) => {
        posted.push(msg);
      },
    };

    const dispose = bDt(client);
    expect(onFrameCb).not.toBeNull();
    const emit = (frame: Record<string, unknown>) => onFrameCb?.(frame);

    // 1) Initial hydration -> records signature, does NOT post getCatalog.
    emit({
      type: 'accounts',
      agent: 'antigravity',
      auto: false,
      accounts: [
        { id: 'acct-a', current: true, addedAt: 100, subscriptionType: 'pro', usage: { used: 10 } },
        { id: 'acct-b', current: false, addedAt: 200, subscriptionType: 'free', usage: { used: 0 } },
      ],
    });
    expect(posted).toEqual([]);

    // 2) Pure quota-only update (different usage, identical roster/current/auto) -> does NOT post getCatalog.
    emit({
      type: 'accounts',
      agent: 'antigravity',
      auto: false,
      accounts: [
        { id: 'acct-b', current: false, addedAt: 200, subscriptionType: 'free', usage: { used: 50 } },
        { id: 'acct-a', current: true, addedAt: 100, subscriptionType: 'pro', usage: { used: 80 } },
      ],
    });
    expect(posted).toEqual([]);

    // 3) Active account switches -> posts getCatalog with refresh: true.
    emit({
      type: 'accounts',
      agent: 'antigravity',
      auto: false,
      accounts: [
        { id: 'acct-a', current: false, addedAt: 100, subscriptionType: 'pro' },
        { id: 'acct-b', current: true, addedAt: 200, subscriptionType: 'free' },
      ],
    });
    expect(posted).toEqual([{ type: 'getCatalog', agent: 'antigravity', refresh: true }]);

    // 4) Auto mode toggles -> posts getCatalog with refresh: true.
    emit({
      type: 'accounts',
      agent: 'antigravity',
      auto: true,
      accounts: [
        { id: 'acct-a', current: false, addedAt: 100, subscriptionType: 'pro' },
        { id: 'acct-b', current: true, addedAt: 200, subscriptionType: 'free' },
      ],
    });
    expect(posted).toHaveLength(2);
    expect(posted[1]).toEqual({ type: 'getCatalog', agent: 'antigravity', refresh: true });

    // 5) Account list roster changes (new account added) -> posts getCatalog with refresh: true.
    emit({
      type: 'accounts',
      agent: 'antigravity',
      auto: true,
      accounts: [
        { id: 'acct-a', current: false, addedAt: 100, subscriptionType: 'pro' },
        { id: 'acct-b', current: true, addedAt: 200, subscriptionType: 'free' },
        { id: 'acct-c', current: false, addedAt: 300, subscriptionType: 'ultra' },
      ],
    });
    expect(posted).toHaveLength(3);
    expect(posted[2]).toEqual({ type: 'getCatalog', agent: 'antigravity', refresh: true });

    // 6) Non-antigravity agent NOT in catalogs -> ignored even on switch; when in catalogs -> refreshes.
    emit({
      type: 'accounts',
      agent: 'claude',
      auto: false,
      accounts: [{ id: 'c1', current: true, addedAt: 1 }],
    });
    emit({
      type: 'accounts',
      agent: 'claude',
      auto: false,
      accounts: [{ id: 'c2', current: true, addedAt: 2 }],
    });
    expect(posted).toHaveLength(3);

    catalogsState.claude = {};
    emit({
      type: 'accounts',
      agent: 'claude',
      auto: false,
      accounts: [{ id: 'c3', current: true, addedAt: 3 }],
    });
    expect(posted).toHaveLength(4);
    expect(posted[3]).toEqual({ type: 'getCatalog', agent: 'claude', refresh: true });

    dispose();
  });

  it('xme uses session.ownAccount on settled turns and does not stamp global live v.word onto unknown settled direct turns', () => {
    if (!fs.existsSync(backLinkPath)) return;

    const blSrc = fs.readFileSync(backLinkPath, 'utf8');
    const xmeSrc = extractFunctionByPrefix(blSrc, 'function xme(');

    type RenderedNode = { type: string; props: Record<string, unknown> } | null;

    const renderXme = (opts: {
      current: boolean;
      turnAccount?: string;
      sessionOwnAccount?: string;
      turnLeg?: boolean;
      inSpace?: boolean;
      qdResult: { leg: string; provider?: string | null; word?: string | null } | null;
      perSessionAgents?: string[];
    }): RenderedNode => {
      const state = {
        catalogs: { antigravity: { models: [] } },
        sessions: [
          {
            sessionKey: 'sess-key-1',
            ...(opts.sessionOwnAccount !== undefined ? { ownAccount: opts.sessionOwnAccount } : {}),
          },
        ],
      };
      const sandbox = {
        oe: (sel: (s: typeof state) => unknown) => sel(state),
        Ui: () => ({ agentAccountPerSession: opts.perSessionAgents ?? [] }),
        ic: () => Boolean(opts.inSpace),
        cq: () => opts.turnAccount,
        xn: () => 'sess-key-1',
        Qd: () => opts.qdResult,
        t: {
          jsx: (type: string, props: Record<string, unknown>) => ({ type, props }),
        },
      };
      const xme = vm.runInNewContext(`(${xmeSrc})`, sandbox) as (
        props: Record<string, unknown>,
      ) => RenderedNode;
      return xme({
        agent: 'antigravity',
        model: 'gemini-4-neon',
        providerName: null,
        current: opts.current,
        turnId: 'turn-1',
        turnLeg: opts.turnLeg,
        sessionRoute: null,
        t: (key: string) => `[${key}]`,
      });
    };

    // 1) Settled turn with missing turnAccount falls back to session.ownAccount.
    const settledOwn = renderXme({
      current: false,
      turnAccount: undefined,
      sessionOwnAccount: 'home-primary',
      turnLeg: false,
      qdResult: { leg: 'direct', provider: null, word: 'live-switched-account' },
    });
    expect(settledOwn?.props.children).toBe('home-primary');
    expect(settledOwn?.props['data-turn-route']).toBe('own');

    // 2) Settled direct turn with unknown account uses generic local route tag, NEVER global live v.word.
    const settledUnknown = renderXme({
      current: false,
      turnAccount: undefined,
      sessionOwnAccount: undefined,
      turnLeg: false,
      inSpace: false,
      qdResult: { leg: 'direct', provider: null, word: 'live-switched-account' },
    });
    expect(settledUnknown?.props.children).toBe('[hub.localRouteTag]');
    expect(settledUnknown?.props.children).not.toBe('live-switched-account');

    // 3) Settled direct turn in space with unknown account uses hub.localRouteTagSpace.
    const settledUnknownSpace = renderXme({
      current: false,
      turnAccount: undefined,
      sessionOwnAccount: undefined,
      turnLeg: false,
      inSpace: true,
      qdResult: { leg: 'direct', provider: null, word: 'live-switched-account' },
    });
    expect(settledUnknownSpace?.props.children).toBe('[hub.localRouteTagSpace]');

    // 4) Live turn (current: true) still shows live direct v.word when not per-session.
    const liveTurn = renderXme({
      current: true,
      turnAccount: undefined,
      sessionOwnAccount: undefined,
      turnLeg: false,
      qdResult: { leg: 'direct', provider: null, word: 'live-switched-account' },
    });
    expect(liveTurn?.props.children).toBe('live-switched-account');

    // 5) Settled turn routed via an explicit provider keeps provider word.
    const settledProvider = renderXme({
      current: false,
      turnAccount: undefined,
      sessionOwnAccount: undefined,
      turnLeg: false,
      qdResult: { leg: 'direct', provider: 'custom-gateway', word: 'Custom Gateway' },
    });
    expect(settledProvider?.props.children).toBe('Custom Gateway');
  });
});

describe('packaging script guard (scripts/build-portable-win.mjs)', () => {
  it('passes node --check and enforces vendor version, shim env, server patch, and renderer patch invariants', () => {
    const packagerPath = path.join(root, 'scripts', 'build-portable-win.mjs');
    const check = spawnSync(process.execPath, ['--check', packagerPath], {
      encoding: 'utf8',
      windowsHide: true,
    });
    expect(check.status, check.stderr || check.stdout).toBe(0);

    const src = fs.readFileSync(packagerPath, 'utf8');
    const requiredGuardNeedles = [
      'vendor/package.json version',
      'JAY_NO_AGENT_EGRESS',
      'AGY_CLI_FORCE_FILE_TOKEN_STORAGE',
      're();var H3="${version}";',
      'portable agent-config proxy guard (vWa)',
      'PAC stale-while-revalidate cache (SCn)',
      'PAC fallthrough guard (rb)',
      'Windows/portable file token storage (woe)',
      'Antigravity -xhigh suffix guard (vYa)',
      'Antigravity effort validation (JJs)',
      'empty-catalog resilience (FAe.applySelection)',
      'home-account model filtering (KVs)',
      'account lifecycle warm release (setAccount)',
      'stat-memoized account store cache (liteReadAccountsStore)',
      'triage-pending-lCQ0IVcJ.js',
      'case"accounts":{const i=r.agent;',
      'function xHs(e,t)',
      'back-link-CjrrYOzb.js',
      'function n4(e,n)',
      'hub.localRouteTagSpace',
      'settings-modal-CejBoFnQ.js',
      'title:"Kitsune v${version}"',
    ];
    for (const needle of requiredGuardNeedles) {
      expect(src, `missing verifyInputs guard in build-portable-win.mjs: ${needle}`).toContain(needle);
    }
  });
});
