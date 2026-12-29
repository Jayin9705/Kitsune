import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { buildNativeRuntimeEnv } from '../electron/native-env';
import {
  RUNNABLE_DISPATCH_AGENT_IDS,
  inferBrainPermissionTier,
  mapTierToDriverPolicy,
} from '../server/agent-dispatch';
import {
  SUPPORTED_TARGET_AGENT_IDS,
  resolveTargetBridgeMode,
} from '../server/model-share';
import { SessionStore } from '../kitsune-agent/session';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverMainPath = path.join(root, 'vendor', 'server-main.cjs');

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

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
  throw new Error(`Unbalanced ${openCh}...${closeCh} at ${openIdx}`);
}

function extractFunction(src: string, prefix: string): string {
  const start = src.indexOf(prefix);
  if (start === -1) throw new Error(`Function not found: ${prefix}`);
  const pOpen = src.indexOf('(', start);
  const pClose = findBalancedEnd(src, pOpen, '(', ')');
  const bOpen = src.indexOf('{', pClose + 1);
  const bClose = findBalancedEnd(src, bOpen, '{', '}');
  return src.slice(start, bClose + 1);
}

describe('kitsune built-in agent backend integration', () => {
  it('writes kitsune-launcher and exports JAY_KITSUNE_BIN + JAY_BUNDLED_AGENTS in buildNativeRuntimeEnv', () => {
    const tmp = makeTempDir('kitsune-native-agent-');
    const bundleDir = path.join(tmp, 'vendor');
    const guiEntries = path.join(bundleDir, 'gui', 'dist', 'entries');
    const kitsuneDir = path.join(bundleDir, 'kitsune-agent');
    const runDir = path.join(tmp, 'run');

    fs.mkdirSync(guiEntries, { recursive: true });
    fs.mkdirSync(kitsuneDir, { recursive: true });
    fs.writeFileSync(path.join(guiEntries, 'cli.cjs'), 'module.exports = {};');
    const kitsuneCli = path.join(kitsuneDir, 'cli.cjs');
    fs.writeFileSync(kitsuneCli, 'module.exports = {};');

    const winEnv = buildNativeRuntimeEnv({
      entry: path.join(bundleDir, 'server-shim.cjs'),
      searchRoots: [],
      runDir,
      execPath: 'C:\\Portable\\Kitsune.exe',
      baseEnv: {},
      platform: 'win32',
    });

    expect(winEnv.JAY_GUI_BIN).toBe(path.join(runDir, 'gui-launcher.cmd'));
    expect(winEnv.JAY_KITSUNE_BIN).toBe(path.join(runDir, 'kitsune-launcher.cmd'));
    expect(winEnv.JAY_BUNDLED_AGENTS?.split(',')).toEqual(['gui', 'kitsune']);

    const cmdBody = fs.readFileSync(winEnv.JAY_KITSUNE_BIN!, 'utf8');
    expect(cmdBody).toContain('ELECTRON_RUN_AS_NODE=1');
    expect(cmdBody).toContain('"C:\\Portable\\Kitsune.exe"');
    expect(cmdBody).toContain(`"${kitsuneCli}"`);

    const overrideEnv = buildNativeRuntimeEnv({
      entry: path.join(bundleDir, 'server-shim.cjs'),
      searchRoots: [],
      runDir,
      execPath: 'C:\\Portable\\Kitsune.exe',
      baseEnv: { JAY_KITSUNE_BIN: 'C:\\custom\\kitsune.cmd' },
      platform: 'win32',
    });
    expect(overrideEnv.JAY_KITSUNE_BIN).toBeUndefined();
    expect(overrideEnv.JAY_BUNDLED_AGENTS).toBe('gui');
  });

  it('registers kitsune first in shared/agents.json without default model or upstream API key', () => {
    const raw = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'agents.json'), 'utf8')) as {
      count: number;
      agents: Array<Record<string, unknown>>;
    };
    expect(raw.count).toBe(raw.agents.length);
    const first = raw.agents[0];
    expect(first).toEqual({
      id: 'kitsune',
      label: 'Kitsune',
      kind: 'cli',
      bin: 'kitsune',
      binEnv: 'JAY_KITSUNE_BIN',
      protocol: 'ACP',
    });
  });

  it('supports kitsune as a direct multi-protocol target in server/model-share.ts', () => {
    expect(SUPPORTED_TARGET_AGENT_IDS).toContain('kitsune');
    expect(resolveTargetBridgeMode('kitsune', 'openai-compatible')).toEqual({
      supported: true,
      bridgeMode: 'direct',
    });
    expect(resolveTargetBridgeMode('kitsune', 'openai')).toEqual({
      supported: true,
      bridgeMode: 'direct',
    });
    expect(resolveTargetBridgeMode('kitsune', 'anthropic')).toEqual({
      supported: true,
      bridgeMode: 'direct',
    });
    expect(resolveTargetBridgeMode('kitsune', 'google')).toEqual({
      supported: false,
      bridgeMode: 'unsupported',
    });
  });

  it('supports kitsune and 5-mode permission inference/enforcement in server/agent-dispatch.ts', () => {
    expect(RUNNABLE_DISPATCH_AGENT_IDS).toContain('kitsune');

    // kitsune defaults to workspace-edit and honors all 4 tiers
    expect(inferBrainPermissionTier({ agent: 'kitsune' })).toBe('workspace-edit');
    expect(inferBrainPermissionTier({ agent: 'kitsune', approvalMode: 'workspace' })).toBe('workspace-edit');
    expect(inferBrainPermissionTier({ agent: 'kitsune', approvalMode: 'auto' })).toBe('ask');
    expect(inferBrainPermissionTier({ agent: 'kitsune', approvalMode: 'bypassPermissions' })).toBe('full-access');
    expect(inferBrainPermissionTier({ agent: 'kitsune', approvalMode: 'full' })).toBe('full-access');
    expect(inferBrainPermissionTier({ agent: 'kitsune', agentMode: 'bypassPermissions' })).toBe('full-access');
    expect(inferBrainPermissionTier({ agent: 'kitsune', agentMode: 'acceptEdits' })).toBe('ask');
    expect(inferBrainPermissionTier({ agent: 'kitsune', sideQuestion: true })).toBe('read-only');

    // 5-mode plan/acceptEdits/workspace/full inference across existing agents
    expect(inferBrainPermissionTier({ agent: 'kitsune', approvalMode: 'plan' })).toBe('read-only');
    expect(inferBrainPermissionTier({ agent: 'kitsune', approvalMode: 'acceptEdits' })).toBe('ask');
    expect(inferBrainPermissionTier({ agent: 'claude', approvalMode: 'plan' })).toBe('read-only');
    expect(inferBrainPermissionTier({ agent: 'claude', approvalMode: 'acceptEdits' })).toBe('workspace-edit');
    expect(inferBrainPermissionTier({ agent: 'claude', approvalMode: 'workspace' })).toBe('workspace-edit');
    expect(inferBrainPermissionTier({ agent: 'codex', approvalMode: 'plan' })).toBe('read-only');
    expect(inferBrainPermissionTier({ agent: 'antigravity', approvalMode: 'plan' })).toBe('read-only');
    expect(inferBrainPermissionTier({ agent: 'antigravity', approvalMode: 'workspace' })).toBe('workspace-edit');
    expect(inferBrainPermissionTier({ agent: 'antigravity', approvalMode: 'auto' })).toBe('ask');
    expect(inferBrainPermissionTier({ agent: 'qwen', approvalMode: 'plan' })).toBe('read-only');
    expect(inferBrainPermissionTier({ agent: 'qwen', approvalMode: 'workspace' })).toBe('workspace-edit');
    expect(inferBrainPermissionTier({ agent: 'qwen', approvalMode: 'auto' })).toBe('ask');
    expect(inferBrainPermissionTier({ agent: 'vibe', approvalMode: 'plan' })).toBe('read-only');
    expect(inferBrainPermissionTier({ agent: 'vibe', approvalMode: 'workspace' })).toBe('workspace-edit');
    expect(inferBrainPermissionTier({ agent: 'vibe', agentMode: 'bypassPermissions' })).toBe('full-access');
    expect(inferBrainPermissionTier({ agent: 'vibe', agentMode: 'acceptEdits' })).toBe('workspace-edit');

    expect(mapTierToDriverPolicy('kitsune', 'read-only')).toMatchObject({
      mode: 'plan',
      fullAccess: false,
      effectiveTier: 'read-only',
    });
    expect(mapTierToDriverPolicy('kitsune', 'ask').mode).toBe('auto');
    expect(mapTierToDriverPolicy('kitsune', 'ask')).toMatchObject({
      mode: 'auto',
      fullAccess: false,
      effectiveTier: 'ask',
    });
    expect(mapTierToDriverPolicy('kitsune', 'workspace-edit')).toMatchObject({
      mode: 'workspace',
      fullAccess: false,
      effectiveTier: 'workspace-edit',
    });
    expect(mapTierToDriverPolicy('kitsune', 'full-access')).toMatchObject({
      mode: 'full',
      fullAccess: true,
      effectiveTier: 'full-access',
    });
  });

  it('purifyServerMainContent applies kitsune + 5-mode permission patches cleanly, idempotently, and with valid JS', async () => {
    const mod = (await import(
      pathToFileURL(path.join(root, 'scripts', 'purify-server.mjs')).href
    )) as {
      purifyServerMainContent: (
        original: string,
        targetVersion?: string,
      ) => { src: string; changed: boolean; report: Record<string, string | number> };
    };
    const original = fs.readFileSync(serverMainPath, 'utf8');
    const pkgVer = String(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version);

    const pass1 = mod.purifyServerMainContent(original, pkgVer);
    expect(pass1.report.kitsuneCatalogOps).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneEffortGvs).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneCatalogUh).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneDefaultEffortPh).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneReadModelY5).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneReadEffortZnn).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneAutoCompactXae).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneSlashCommandsIdc).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneDriverFn).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneN7ImportHistory).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneMcpBkc).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneSkillProjectionXac).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneModelInjector).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneTuiSpec).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneReadOnlyQmc).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneArgsApplyKll).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneHistoryFbc).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneHistoryReader).toMatch(/patched|already-patched/);
    expect(pass1.report.kitsuneDefaultZ0e).toMatch(/patched|already-patched/);
    expect(pass1.report.permIseAllAgents).toMatch(/patched|already-patched/);
    expect(pass1.report.permZnnThreeModes).toMatch(/patched|already-patched/);
    expect(pass1.report.permPynValidate).toMatch(/patched|already-patched/);
    expect(pass1.report.permClaude5e).toMatch(/patched|already-patched/);
    expect(pass1.report.permCodexNsi).toMatch(/patched|already-patched/);
    expect(pass1.report.permGrokQsi).toMatch(/patched|already-patched/);
    expect(pass1.report.permVibeCatalog).toMatch(/patched|already-patched/);
    expect(pass1.report.permVibeNativeDefaults).toMatch(/patched|already-patched/);
    expect(pass1.report.pricingDeepseekV4Flash).toMatch(/patched|already-patched/);
    expect(pass1.src).toContain('/*kitsune-driver-v8*/function liteKitsuneWarmMax()');
    expect(pass1.src).not.toMatch(/\/\*kitsune-driver-v[1-7]\*\//);
    expect((pass1.src.match(/function makeKitsuneDriver\(/g) || []).length).toBe(1);
    expect(pass1.src).toContain(
      '["nativeSessionExists"](a10){return this["d"]["nativeSessionExists"]?.(a10)??true}["importNativeHistory"](a10){return this["d"]["importNativeHistory"]?.(a10)??0}',
    );
    expect(pass1.src).toContain(
      'if(d10!=="anthropic-messages"&&d10!=="chat-completions")return{...Yy,"detail":"Kitsune cannot reach "+a10["name"]+": no supported model API."}',
    );
    expect(pass1.src).toContain('function Xac(a10,b10){if(b10==="kitsune")return true;');
    expect(pass1.src).toContain('QMc=new Set(["kitsune","claude","antigravity","codex","kimi","opencode"])');
    expect(pass1.src).toContain('kLl=new Set(["kitsune","claude","codex","pi","kimi","antigravity","qwen","grok","gui"])');
    expect(pass1.src).toContain(
      'Fbc=new Set(["kitsune","claude","codex","gemini","qwen","grok","zcode","kimi","pi","opencode","antigravity","dsh"])',
    );
    expect(pass1.src).toContain('case"kitsune":return liteKitsuneHistory(c10,g4,j10);');
    expect(pass1.src).toContain('D2i()["contributeSpawn"]({"agent":"kitsune","workdir":J9,"sessionId":n10,"mode":"run"})');

    // Pass 2 MUST be 100% idempotent
    const pass2 = mod.purifyServerMainContent(pass1.src, pkgVer);
    expect(pass2.changed).toBe(false);
    expect(pass2.src).toBe(pass1.src);

    // Must parse as valid JavaScript with zero syntax errors
    expect(() => new vm.Script(pass1.src, { filename: 'server-main.cjs' })).not.toThrow();

    // Runtime behavioral verification of extracted functions in VM sandbox
    const znnSrc = extractFunction(pass1.src, 'function ZNn(');
    const fiveESrc = extractFunction(pass1.src, 'function $5e(');
    const z0eSrc = extractFunction(pass1.src, 'function Z0e(');
    const qsiSrc = extractFunction(pass1.src, 'function QSi(');
    const permModeSrc = extractFunction(pass1.src, 'function liteKitsunePermMode(');
    const skillRootsSrc = extractFunction(pass1.src, 'function liteKitsuneSkillRoots(');
    const autoCompactPctSrc = extractFunction(pass1.src, 'function liteKitsuneAutoCompactPercent(');
    const sessDirSrc = extractFunction(pass1.src, 'function liteKitsuneSessionDir(');
    const sessFileSrc = extractFunction(pass1.src, 'function liteKitsuneSessionFile(');
    const warmMaxSrc = extractFunction(pass1.src, 'function liteKitsuneWarmMax(');
    const z8Src = extractFunction(pass1.src, 'function z8(');
    const uveSrc = extractFunction(pass1.src, 'function uve(');
    const driverSrc = extractFunction(pass1.src, 'function makeKitsuneDriver(');
    expect(driverSrc).toContain('promptSteer:true');
    expect(driverSrc).toContain('importNativeHistory(');

    const deepseekFlashPriceMatch = pass1.src.match(/\{"pattern":(\/deepseek-flash[^/]+\/i),"price":sd\(\.3,1\.2,\.006\)\}/);
    expect(deepseekFlashPriceMatch).not.toBeNull();
    const deepseekFlashRe = vm.runInNewContext(deepseekFlashPriceMatch![1]) as RegExp;
    expect(deepseekFlashRe.test('deepseek-flash')).toBe(true);
    expect(deepseekFlashRe.test('deepseek-v4-flash')).toBe(true);
    expect(deepseekFlashRe.test('deepseek-v4.1-flash-1214')).toBe(true);
    expect(deepseekFlashRe.test('deepseek-v4.2-flash')).toBe(true);
    expect(deepseekFlashRe.test('deepseek-chat')).toBe(false);

    const iseMatch = pass1.src.match(/Ise=\{[^}]+\}/);
    expect(iseMatch).not.toBeNull();
    expect(pass1.src).toContain('"kitsune":$I("off","low","medium","high","xhigh","max")');
    expect(pass1.src).toContain('"kitsune":{"models":[],"effort":Pd("kitsune"),"defaultEffort":"high"}');
    expect(pass1.src).toContain('Ph={"kitsune":"high",');
    expect(pass1.src).toContain('xae={"kitsune":"kitsuneAutoCompactPercent",');
    expect(pass1.src).toContain('idc={"kitsune":[{"name":"compact","description":"Compact the conversation context"}],');

    let currentKitsuneApproval = 'workspace';
    let currentKitsuneAutoCompact: number | null = null;
    const sandbox: Record<string, unknown> = {
      require,
      process: { env: {} },
      globalThis: {},
      Pkl: 'bypassPermissions',
      Gcc: () => false,
      Kcc: () => {},
      Wcc: { IS_SANDBOX: '1' },
      Pd: () => [],
      S8: () => 2,
      q0t: -1,
      bGe: (a: unknown) => (typeof a === 'number' && Number.isFinite(a) && a > 0 ? Math.round(a) : 0),
      vm: (used: number | null, win: number | null) =>
        used != null && win && win > 0 ? Math.round((used / win) * 1000) / 10 : null,
      ie: path.join(os.tmpdir(), 'kitsune-test-home'),
      me: () => ({ kitsuneAutoCompactPercent: currentKitsuneAutoCompact }),
      _ae: (cfg: Record<string, unknown>, ag: string) =>
        ag === 'kitsune' && typeof cfg.kitsuneAutoCompactPercent === 'number'
          ? cfg.kitsuneAutoCompactPercent
          : null,
      OS: (ag: string) => (ag === 'kitsune' ? currentKitsuneApproval : 'bypassPermissions'),
      Ww: class MockWw {
        cfg: Record<string, unknown>;
        capabilities: Record<string, unknown>;
        onNotificationCalled = false;
        constructor(cfg: Record<string, unknown>) {
          this.cfg = cfg;
          this.capabilities = cfg.capabilities as Record<string, unknown>;
        }
        onNotification(_m: string, params: Record<string, unknown>, state: Record<string, unknown>) {
          this.onNotificationCalled = true;
          const u = (params?.update ?? params) as Record<string, unknown> | undefined;
          if (u?.sessionUpdate === 'usage_update') {
            if (typeof u.size === 'number') state.contextWindow = u.size;
            if (typeof u.used === 'number') state.contextUsed = u.used;
          }
        }
      },
    };
    const ctx = vm.createContext(sandbox);
    vm.runInContext(
      `var ${iseMatch![0]};\n${z8Src}\n${uveSrc}\n${znnSrc}\n${fiveESrc}\n${z0eSrc}\n${qsiSrc}\n${warmMaxSrc}\n${sessDirSrc}\n${sessFileSrc}\n${skillRootsSrc}\n${permModeSrc}\n${autoCompactPctSrc}\n${driverSrc}`,
      ctx,
    );

    const ZNn = sandbox.ZNn as (cfg: Record<string, unknown>, ag: string) => string;
    const $5e = sandbox.$5e as (mode: string) => { mode: string };
    const Z0e = sandbox.Z0e as (cards: Array<{ id: string; installed: boolean }>) => string;
    const QSi = sandbox.QSi as (opts: { model?: string; effort?: string; approval: string }) => string[];
    const uve = sandbox.uve as (row: Record<string, unknown>) => Record<string, unknown>;
    const makeKitsuneDriver = sandbox.makeKitsuneDriver as (cmd: string, log: unknown) => {
      cfg: Record<string, unknown>;
      capabilities: { steer: boolean; tui: boolean; interact: boolean; resume: boolean; importHistory: boolean };
      onNotificationCalled: boolean;
      _kitsuneEnv: (input: Record<string, unknown>) => Record<string, string>;
      handshakeFacts: (input: Record<string, unknown>) => Record<string, unknown>;
      nativeSessionExists: (input: Record<string, unknown>) => boolean;
      importNativeHistory: (input: Record<string, unknown>) => number;
      autoApprove: (input: Record<string, unknown>, params: Record<string, unknown>) => boolean;
      applySelection: (
        client: { request: (m: string, p: Record<string, unknown>, t?: number) => Promise<unknown> },
        sessionId: string,
        input: Record<string, unknown>,
        session?: unknown,
        state?: Record<string, unknown>,
      ) => Promise<void>;
      onNotification: (
        method: string,
        params: Record<string, unknown>,
        state: Record<string, unknown>,
        seen: Set<string>,
        ctx: { emit: (ev: Record<string, unknown>) => void },
      ) => void;
      onTurnEnd: (state: Record<string, unknown>) => void;
      promptUsage: (res: Record<string, unknown> | undefined) => Record<string, unknown> | undefined;
      turnUsage: (state: Record<string, unknown>, promptUsage?: Record<string, unknown>) => Record<string, unknown>;
      tui: (opts: Record<string, unknown>) => { command: string; args: string[]; cwd: string; env: Record<string, string> };
    };

    // ZNn 5-mode behavior
    expect(ZNn({}, 'kitsune')).toBe('workspace');
    expect(ZNn({}, 'claude')).toBe('bypassPermissions');
    expect(ZNn({ kitsuneApprovalMode: 'plan' }, 'kitsune')).toBe('plan');
    expect(ZNn({ kitsuneApprovalMode: 'read-only' }, 'kitsune')).toBe('plan');
    expect(ZNn({ kitsuneApprovalMode: 'ask' }, 'kitsune')).toBe('auto');
    expect(ZNn({ kitsuneApprovalMode: 'acceptEdits' }, 'kitsune')).toBe('acceptEdits');
    expect(ZNn({ kitsuneApprovalMode: 'full' }, 'kitsune')).toBe('bypassPermissions');
    expect(ZNn({ claudeApprovalMode: 'workspace' }, 'claude')).toBe('workspace');
    expect(ZNn({ qwenApprovalMode: 'auto' }, 'qwen')).toBe('auto');
    expect(ZNn({ antigravityApprovalMode: 'accept-edits' }, 'antigravity')).toBe('acceptEdits');
    expect(ZNn({ vibeApprovalMode: 'workspace' }, 'vibe')).toBe('workspace');
    expect(ZNn({ codebuddyApprovalMode: 'auto' }, 'codebuddy')).toBe('auto');
    expect(ZNn({ zcodeApprovalMode: 'workspace' }, 'zcode')).toBe('workspace');

    // Claude $5e 5-mode mapping
    expect($5e('plan').mode).toBe('plan');
    expect($5e('auto').mode).toBe('auto');
    expect($5e('acceptEdits').mode).toBe('acceptEdits');
    expect($5e('workspace').mode).toBe('acceptEdits');
    expect($5e('full').mode).toBe('bypassPermissions');
    expect($5e('bypassPermissions').mode).toBe('bypassPermissions');

    // Grok QSi safe 5-mode mapping
    expect(QSi({ approval: 'plan' })).toEqual(['--permission-mode', 'default']);
    expect(QSi({ approval: 'auto' })).toEqual(['--permission-mode', 'auto']);
    expect(QSi({ approval: 'acceptEdits' })).toEqual(['--permission-mode', 'default']);
    expect(QSi({ approval: 'workspace' })).toEqual(['--permission-mode', 'default']);
    expect(QSi({ approval: 'bypassPermissions' })).toEqual(['--permission-mode', 'bypassPermissions']);

    // Z0e default agent preference
    expect(
      Z0e([
        { id: 'claude', installed: true },
        { id: 'kitsune', installed: true },
      ]),
    ).toBe('kitsune');
    expect(
      Z0e([
        { id: 'claude', installed: true },
        { id: 'kitsune', installed: false },
      ]),
    ).toBe('claude');

    // makeKitsuneDriver capabilities, promptSteer, importNativeHistory, autoApprove, and TUI args
    const drv = makeKitsuneDriver('/bin/kitsune', () => {});
    expect(drv.cfg.promptSteer).toBe(true);
    expect(drv.capabilities).toEqual({
      steer: true,
      interact: true,
      resume: true,
      tui: true,
      importHistory: true,
    });

    // Verify importNativeHistory writes a valid SessionStore-compatible JSONL and rejects path traversal
    const tmpDir = makeTempDir('kitsune-import-history-');
    expect(
      drv.importNativeHistory({
        sessionId: 'imported-sess-1',
        workdir: '/proj',
        turns: [
          { prompt: 'hello', text: 'hi there' },
          { prompt: 'next', text: 'done' },
        ],
        env: { KITSUNE_SESSION_DIR: tmpDir },
      }),
    ).toBe(2);
    expect(
      drv.nativeSessionExists({
        sessionId: 'imported-sess-1',
        env: { KITSUNE_SESSION_DIR: tmpDir },
      }),
    ).toBe(true);

    const importedFile = path.join(tmpDir, 'imported-sess-1.jsonl');
    const jsonlRecords = fs
      .readFileSync(importedFile, 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(jsonlRecords).toHaveLength(5);
    expect(jsonlRecords[0]).toMatchObject({
      type: 'meta',
      id: 'imported-sess-1',
      cwd: '/proj',
      title: 'hello',
      permissionMode: 'workspace',
    });
    expect(typeof jsonlRecords[0].createdAt).toBe('number');
    expect(typeof jsonlRecords[0].updatedAt).toBe('number');
    expect(
      jsonlRecords.slice(1).map((r) => ({
        type: r.type,
        role: (r.message as Record<string, unknown>).role,
        content: (r.message as Record<string, unknown>).content,
      })),
    ).toEqual([
      { type: 'message', role: 'user', content: 'hello' },
      { type: 'message', role: 'assistant', content: 'hi there' },
      { type: 'message', role: 'user', content: 'next' },
      { type: 'message', role: 'assistant', content: 'done' },
    ]);

    const loadedSession = SessionStore.load('imported-sess-1', tmpDir);
    expect(loadedSession).not.toBeNull();
    expect(loadedSession!.id).toBe('imported-sess-1');
    expect(loadedSession!.getMeta().title).toBe('hello');
    expect(loadedSession!.getMeta().permissionMode).toBe('workspace');
    expect(loadedSession!.getMessages().map((m) => ({ role: m.role, content: m.content }))).toEqual([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi there' },
      { role: 'user', content: 'next' },
      { role: 'assistant', content: 'done' },
    ]);

    expect(
      drv.importNativeHistory({
        sessionId: '../escape',
        workdir: '/proj',
        turns: [{ prompt: 'hello', text: 'hi there' }],
        env: { KITSUNE_SESSION_DIR: tmpDir },
      }),
    ).toBe(0);
    expect(
      drv.importNativeHistory({
        sessionId: '..\\escape',
        workdir: '/proj',
        turns: [{ prompt: 'hello', text: 'hi there' }],
        env: { KITSUNE_SESSION_DIR: tmpDir },
      }),
    ).toBe(0);
    expect(
      drv.importNativeHistory({
        sessionId: '..',
        workdir: '/proj',
        turns: [{ prompt: 'hello', text: 'hi there' }],
        env: { KITSUNE_SESSION_DIR: tmpDir },
      }),
    ).toBe(0);
    expect(
      drv.importNativeHistory({
        sessionId: 'empty-turns',
        workdir: '/proj',
        turns: [{ prompt: '   ', text: '  ' }],
        env: { KITSUNE_SESSION_DIR: tmpDir },
      }),
    ).toBe(0);
    expect(fs.existsSync(path.join(tmpDir, 'empty-turns.jsonl'))).toBe(false);

    const permReq = { options: [{ optionId: 'a1', kind: 'allow_once' }, { optionId: 'r1', kind: 'reject_once' }] };
    currentKitsuneApproval = 'workspace';
    expect(drv.autoApprove({}, permReq)).toBe(false);
    currentKitsuneApproval = 'auto';
    expect(drv.autoApprove({}, permReq)).toBe(false);
    currentKitsuneApproval = 'bypassPermissions';
    expect(drv.autoApprove({}, permReq)).toBe(true);

    currentKitsuneApproval = 'workspace';
    currentKitsuneAutoCompact = null;
    const tuiSpec = drv.tui({
      workdir: '/proj',
      model: 'my-model',
      effort: 'xhigh',
      sessionId: 'sess-123',
      env: { KITSUNE_API_BASE_URL: 'http://127.0.0.1:43831/v1' },
      extraArgs: [],
    });
    expect(tuiSpec.command).toBe('/bin/kitsune');
    expect(tuiSpec.cwd).toBe('/proj');
    expect(tuiSpec.args).toEqual([
      '--model',
      'my-model',
      '--effort',
      'xhigh',
      '--resume',
      'sess-123',
      '--perm',
      'workspace',
    ]);
    expect(tuiSpec.env.KITSUNE_PERMISSION_MODE).toBe('workspace');
    expect(tuiSpec.env.KITSUNE_REASONING_EFFORT).toBe('xhigh');
    expect(tuiSpec.env.KITSUNE_AUTO_COMPACT_PERCENT).toBe('85');
    expect(tuiSpec.env.KITSUNE_API_BASE_URL).toBe('http://127.0.0.1:43831/v1');

    // Verify v8 driver: KITSUNE_SKILLS_DIRS dedup merge, process.env passthrough, tui contextWindow/skillRoots fallback, handshakeFacts dispatchSig
    const sbProcEnv = (sandbox.process as { env: Record<string, string | undefined> }).env;
    const sbGlobal = sandbox.globalThis as Record<string, unknown>;
    sbProcEnv.KITSUNE_SKILLS_DIRS = `/proc-skill${path.delimiter} ${path.delimiter}/shared-skill`;
    sbProcEnv.KITSUNE_MAX_STEPS = '42';
    sbProcEnv.KITSUNE_DISABLE_COMPUTER_USE = '1';

    const mergedEnv = drv._kitsuneEnv({
      skillRoots: ['/host-skill', '', '/shared-skill'],
      contextWindow: 256000,
      env: { KITSUNE_SKILLS_DIRS: `/env-skill${path.delimiter}/host-skill${path.delimiter}` },
    });
    expect(mergedEnv.KITSUNE_SKILLS_DIRS).toBe(
      ['/host-skill', '/shared-skill', '/env-skill', '/proc-skill'].join(path.delimiter),
    );
    expect(mergedEnv.KITSUNE_MAX_STEPS).toBe('42');
    expect(mergedEnv.KITSUNE_DISABLE_COMPUTER_USE).toBe('1');
    expect(mergedEnv.KITSUNE_CONTEXT_WINDOW).toBe('256000');

    const explicitOverrideEnv = drv._kitsuneEnv({
      env: { KITSUNE_MAX_STEPS: '15', KITSUNE_DISABLE_COMPUTER_USE: '0' },
    });
    expect(explicitOverrideEnv.KITSUNE_MAX_STEPS).toBe('15');
    expect(explicitOverrideEnv.KITSUNE_DISABLE_COMPUTER_USE).toBe('0');

    const tuiFallback = drv.tui({
      workdir: '/proj',
      contextWindow: 512000,
      skillRoots: ['/tui-root', '/shared-skill'],
      env: { KITSUNE_SKILLS_DIRS: `/tui-env${path.delimiter}/tui-root` },
      extraArgs: [],
    });
    expect(tuiFallback.env.KITSUNE_CONTEXT_WINDOW).toBe('512000');
    expect(tuiFallback.env.KITSUNE_SKILLS_DIRS).toBe(
      ['/tui-root', '/shared-skill', '/tui-env', '/proc-skill'].join(path.delimiter),
    );
    expect(tuiFallback.env.KITSUNE_MAX_STEPS).toBe('42');
    expect(tuiFallback.env.KITSUNE_DISABLE_COMPUTER_USE).toBe('1');

    delete sbProcEnv.KITSUNE_SKILLS_DIRS;
    delete sbProcEnv.KITSUNE_MAX_STEPS;
    delete sbProcEnv.KITSUNE_DISABLE_COMPUTER_USE;

    expect(drv.handshakeFacts({})).toEqual({ permMode: 'workspace', dispatchSig: '0' });
    sbGlobal.__kitsuneAgentDispatch = {
      getMcpSignature: (ag: string, key: string | null) => `${ag}|${key ?? 'none'}`,
    };
    expect(drv.handshakeFacts({ kernelSessionId: 'ks-99' })).toEqual({
      permMode: 'workspace',
      dispatchSig: 'kitsune|kitsune:ks-99',
    });
    delete sbGlobal.__kitsuneAgentDispatch;

    // Verify applySelection forwards model, mode, effort, custom autoCompactPercent, and resets headers to "{}" when absent
    currentKitsuneAutoCompact = 70;
    const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
    await drv.applySelection(
      {
        request: async (method, params) => {
          rpcCalls.push({ method, params });
          return {};
        },
      },
      'sess-abc',
      {
        model: 'deepseek-v4.1-flash-1214',
        effort: 'high',
        contextWindow: 1000000,
        env: { KITSUNE_API_BASE_URL: 'https://www.jayai.online/v1', KITSUNE_API_KEY: 'sk-x', KITSUNE_API_PROTOCOL: 'openai' },
      },
    );
    expect(rpcCalls).toEqual(
      expect.arrayContaining([
        {
          method: 'session/set_model',
          params: {
            sessionId: 'sess-abc',
            modelId: 'deepseek-v4.1-flash-1214',
            baseUrl: 'https://www.jayai.online/v1',
            apiKey: 'sk-x',
            protocol: 'openai',
            contextWindow: 1000000,
          },
        },
        { method: 'session/set_config_option', params: { sessionId: 'sess-abc', configId: 'headers', value: '{}' } },
        { method: 'session/set_mode', params: { sessionId: 'sess-abc', modeId: 'workspace' } },
        { method: 'session/set_config_option', params: { sessionId: 'sess-abc', configId: 'effort', value: 'high' } },
        {
          method: 'session/set_config_option',
          params: { sessionId: 'sess-abc', configId: 'auto_compact_percent', value: '70' },
        },
      ]),
    );

    const hdrRpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
    await drv.applySelection(
      {
        request: async (method, params) => {
          hdrRpcCalls.push({ method, params });
          return {};
        },
      },
      'sess-hdr',
      {
        model: 'deepseek-v4.1-flash-1214',
        env: { KITSUNE_API_HEADERS: '{"X-Trace":"1"}' },
      },
    );
    expect(hdrRpcCalls).toEqual(
      expect.arrayContaining([
        {
          method: 'session/set_config_option',
          params: { sessionId: 'sess-hdr', configId: 'headers', value: '{"X-Trace":"1"}' },
        },
      ]),
    );

    // Verify onNotification translates kitsune_compaction into native compaction events
    const emitted: Array<Record<string, unknown>> = [];
    const driverState: Record<string, unknown> = { contextUsed: 860000 };
    drv.onNotification(
      'session/update',
      { update: { sessionUpdate: 'kitsune_compaction', phase: 'start', trigger: 'auto', atTokens: 860000 } },
      driverState,
      new Set(),
      { emit: (ev) => emitted.push(ev) },
    );
    drv.onNotification(
      'session/update',
      {
        update: {
          sessionUpdate: 'kitsune_compaction',
          phase: 'done',
          trigger: 'auto',
          atTokens: 860000,
          afterTokens: 120000,
          durationMs: 1450,
        },
      },
      driverState,
      new Set(),
      { emit: (ev) => emitted.push(ev) },
    );
    expect(emitted).toEqual([
      { type: 'compaction', trigger: 'auto', phase: 'start', atTokens: 860000 },
      { type: 'compaction', trigger: 'auto', atTokens: 860000, afterTokens: 120000, durationMs: 1450 },
    ]);
    expect(driverState.contextUsed).toBe(120000);

    // Verify v5 usage_update interception forwards to super AND saves state._kitsuneTurn
    const turnState: Record<string, unknown> = { _kitsuneTurn: { modelMs: 99999, inputTokens: 123 } };
    await drv.applySelection(
      { request: async () => ({}) },
      'sess-usage',
      { model: 'deepseek-v4.1-flash-1214' },
      null,
      turnState,
    );
    expect(turnState._kitsuneTurn).toBeNull();

    drv.onNotificationCalled = false;
    drv.onNotification(
      'session/update',
      {
        update: {
          sessionUpdate: 'usage_update',
          used: 13285,
          size: 1000000,
          kitsune: {
            inputTokens: 87609,
            outputTokens: 2765,
            cachedReadTokens: 54272,
            cacheWriteTokens: 0,
            reasoningTokens: 612,
            cachedInputIncluded: true,
            modelMs: 42150,
            stepOutputTokens: 320,
            stepModelMs: 4200,
            wire: 'openai',
          },
        },
      },
      turnState,
      new Set(),
      { emit: () => {} },
    );
    expect(drv.onNotificationCalled).toBe(true);
    expect(turnState.contextUsed).toBe(13285);
    expect(turnState.contextWindow).toBe(1000000);
    expect(turnState._kitsuneTurn).toMatchObject({
      inputTokens: 87609,
      outputTokens: 2765,
      cachedReadTokens: 54272,
      cacheWriteTokens: 0,
      reasoningTokens: 612,
      cachedInputIncluded: true,
      modelMs: 42150,
      stepOutputTokens: 320,
      stepModelMs: 4200,
      wire: 'openai',
    });

    // OpenAI turnUsage via state._kitsuneTurn fallback + uve() verification
    const oaiTurnUsage = drv.turnUsage(turnState, undefined);
    expect(oaiTurnUsage).toMatchObject({
      inputTokens: 87609,
      outputTokens: 2765,
      cachedInputTokens: 54272,
      contextUsedTokens: 13285,
      contextPercent: 1.3,
      contextWindowTokens: 1000000,
      turnOutputTokens: 2765,
      cachedInputIncluded: true,
      cacheWriteTokens: 0,
      reasoningTokens: 612,
      modelMs: 42150,
    });
    const oaiLedger = uve({
      sessionId: 's1',
      agent: 'kitsune',
      turnId: 't1',
      startedAt: 1700000000000,
      model: 'deepseek-v4.1-flash-1214',
      usage: oaiTurnUsage,
      ttfbMs: 11417,
      workspace: '/proj',
      userId: 'u1',
      accountId: null,
    });
    expect(oaiLedger).toMatchObject({
      durationMs: 42150,
      ttfbMs: 11417,
      input: 33337,
      output: 2765,
      cacheRead: 54272,
      cacheWrite: 0,
      reasoning: 612,
      usageSource: 'agent',
    });

    drv.onTurnEnd(turnState);
    expect(turnState._kitsuneTurn).toBeNull();

    // Anthropic turnUsage via promptUsage (_meta.kitsune merge) + uve() verification (no cacheRead subtraction!)
    const anthMerged = drv.promptUsage({
      usage: { inputTokens: 1200, outputTokens: 400, cachedReadTokens: 80000 },
      _meta: {
        kitsune: {
          cacheWriteTokens: 5000,
          reasoningTokens: 300,
          cachedInputIncluded: false,
          modelMs: 9100,
          wire: 'anthropic',
        },
      },
    });
    const anthTurnUsage = drv.turnUsage({ contextUsed: 86200, contextWindow: 200000 }, anthMerged);
    expect(anthTurnUsage).toMatchObject({
      inputTokens: 1200,
      outputTokens: 400,
      cachedInputTokens: 80000,
      cacheWriteTokens: 5000,
      reasoningTokens: 300,
      cachedInputIncluded: false,
      modelMs: 9100,
    });
    const anthLedger = uve({
      sessionId: 's2',
      agent: 'kitsune',
      turnId: 't2',
      startedAt: 1700000000000,
      model: 'claude-sonnet-4-6',
      usage: anthTurnUsage,
      ttfbMs: 800,
      workspace: '/proj',
      userId: 'u1',
      accountId: null,
    });
    expect(anthLedger).toMatchObject({
      durationMs: 9100,
      ttfbMs: 800,
      input: 1200,
      output: 400,
      cacheRead: 80000,
      cacheWrite: 5000,
      reasoning: 300,
      usageSource: 'agent',
    });

    // Direct _meta.kitsune passed to turnUsage, wire-based cachedInputIncluded inference, and modelMs=0 omitted
    const directMetaUsage = drv.turnUsage(
      { contextUsed: 5000, contextWindow: 200000 },
      {
        inputTokens: 100,
        outputTokens: 50,
        cachedReadTokens: 4000,
        _meta: { kitsune: { wire: 'anthropic', cacheWriteTokens: 900, modelMs: 0 } },
      },
    );
    expect(directMetaUsage.cachedInputIncluded).toBe(false);
    expect(directMetaUsage.cacheWriteTokens).toBe(900);
    expect('modelMs' in directMetaUsage).toBe(false);

    // uve() also honors turnTotals.cacheWrite when present
    const ttLedger = uve({
      sessionId: 's3',
      agent: 'kitsune',
      turnId: 't3',
      startedAt: 1700000000000,
      model: 'claude-sonnet-4-6',
      usage: { turnTotals: { input: 500, output: 100, cachedInput: 2000, cacheWrite: 750 }, modelMs: 3200 },
      workspace: '/proj',
      userId: 'u1',
      accountId: null,
    });
    expect(ttLedger).toMatchObject({ input: 500, output: 100, cacheRead: 2000, cacheWrite: 750, durationMs: 3200 });

    // Verify s3s.kitsune custom provider injection (OpenAI-compatible + Anthropic, NO default model/key)
    const s3sIdx = pass1.src.indexOf('s3s={"kitsune":');
    expect(s3sIdx).toBeGreaterThan(-1);
    const fnStart = pass1.src.indexOf('async(', s3sIdx);
    const fnBrace = pass1.src.indexOf('{', fnStart);
    const fnEnd = findBalancedEnd(pass1.src, fnBrace, '{', '}');
    const injectorSrc = pass1.src.slice(fnStart, fnEnd + 1);
    const s3sCtx = vm.createContext({
      Yy: { env: {}, argvAppend: [], modelOverride: null },
      oie: (p: { kind: string }) =>
        p.kind === 'anthropic'
          ? 'anthropic-messages'
          : p.kind === 'google'
            ? null
            : p.kind === 'openai-responses'
              ? 'responses'
              : p.kind === 'unknown-wire'
                ? 'custom-wire'
                : 'chat-completions',
      VF: (p: { baseURL: string }) => p.baseURL,
      Om: (p: { baseURL: string }) => p.baseURL,
      Kg: (b: { contextWindow?: number }) => b.contextWindow ?? null,
      X5: (p: { extraHeaders?: Record<string, string> }) => p.extraHeaders ?? {},
      PO: (p: { wire?: { anthropicAuth?: string } }) => p.wire?.anthropicAuth ?? 'unknown',
    });
    const kitsuneInjector = vm.runInContext(`(${injectorSrc})`, s3sCtx) as (
      provider: Record<string, unknown>,
      profile: Record<string, unknown>,
      cred: { value: string; direct: (u: string) => Promise<string> },
    ) => Promise<{ env: Record<string, string>; modelOverride: string | null; detail: string }>;

    const oaiRes = await kitsuneInjector(
      { name: 'WTQ Pool', kind: 'openai-compatible', baseURL: 'http://127.0.0.1:43831/v1', extraHeaders: { 'X-Custom': '1' } },
      { modelId: 'workbuddy-cn/deepseek-v4.1-flash', contextWindow: 1000000, maxOutputTokens: 128000 },
      { value: 'test-token', direct: async (u) => u },
    );
    expect(oaiRes.modelOverride).toBe('workbuddy-cn/deepseek-v4.1-flash');
    expect(oaiRes.env).toEqual({
      KITSUNE_API_BASE_URL: 'http://127.0.0.1:43831/v1',
      KITSUNE_API_KEY: 'test-token',
      KITSUNE_API_PROTOCOL: 'openai',
      KITSUNE_MODEL: 'workbuddy-cn/deepseek-v4.1-flash',
      KITSUNE_API_HEADERS: '{"X-Custom":"1"}',
      KITSUNE_CONTEXT_WINDOW: '1000000',
      KITSUNE_MAX_OUTPUT_TOKENS: '128000',
    });

    const anthRes = await kitsuneInjector(
      { name: 'My Anthropic', kind: 'anthropic', baseURL: 'https://api.anthropic.com' },
      { modelId: 'claude-sonnet-4-6' },
      { value: 'sk-ant-test', direct: async (u) => u },
    );
    expect(anthRes.env.KITSUNE_API_PROTOCOL).toBe('anthropic');
    expect(anthRes.env.KITSUNE_API_BASE_URL).toBe('https://api.anthropic.com');
    expect(anthRes.env.KITSUNE_API_KEY).toBe('sk-ant-test');

    const anthBearerRes = await kitsuneInjector(
      { name: 'Anthropic Proxy', kind: 'anthropic', baseURL: 'https://proxy.example/anthropic', wire: { anthropicAuth: 'bearer' } },
      { modelId: 'claude-sonnet-4-6' },
      { value: 'tok-bearer-123', direct: async (u) => u },
    );
    expect(anthBearerRes.env.KITSUNE_API_PROTOCOL).toBe('anthropic');
    expect(anthBearerRes.env.KITSUNE_API_KEY).toBe('Bearer tok-bearer-123');

    const googleRes = await kitsuneInjector(
      { name: 'Google', kind: 'google', baseURL: 'https://generativelanguage.googleapis.com' },
      { modelId: 'gemini-2.5-pro' },
      { value: 'g-key', direct: async (u) => u },
    );
    expect(googleRes.modelOverride).toBeNull();

    // Responses-only and unknown wire protocols MUST be rejected for kitsune direct injection
    const responsesRes = await kitsuneInjector(
      { name: 'OpenAI Responses Only', kind: 'openai-responses', baseURL: 'https://api.openai.com/v1' },
      { modelId: 'gpt-5-codex' },
      { value: 'sk-resp', direct: async (u) => u },
    );
    expect(responsesRes.modelOverride).toBeNull();
    expect(responsesRes.env).toEqual({});
    expect(responsesRes.detail).toContain('no supported model API');

    const unknownWireRes = await kitsuneInjector(
      { name: 'Custom Wire', kind: 'unknown-wire', baseURL: 'https://custom.example/v1' },
      { modelId: 'custom-model' },
      { value: 'sk-custom', direct: async (u) => u },
    );
    expect(unknownWireRes.modelOverride).toBeNull();
    expect(unknownWireRes.env).toEqual({});
    expect(unknownWireRes.detail).toContain('no supported model API');

    // Verify Xac("kitsune") returns true even when ~/.kitsune does not exist (portable plugin skill projection)
    const xacSrc = extractFunction(pass1.src, 'function Xac(');
    const xacSandbox: Record<string, unknown> = {
      iNt: {
        kitsune: { skillsDir: '.kitsune/skills', homeDirs: ['.kitsune'] },
        claude: { skillsDir: '.claude/skills', homeDirs: ['.claude'] },
      },
      jVn: () => false,
      $c: { default: path },
    };
    vm.runInContext(xacSrc, vm.createContext(xacSandbox));
    const Xac = xacSandbox.Xac as (home: string, agent: string) => boolean;
    expect(Xac('/nonexistent-portable-home', 'kitsune')).toBe(true);
    expect(Xac('/nonexistent-portable-home', 'claude')).toBe(false);

    // Verify liteKitsuneHistory reads Kitsune JSONL sessions into host turns
    const histSrc = extractFunction(pass1.src, 'function liteKitsuneHistory(');
    const foSrc = extractFunction(pass1.src, 'function fo(');
    const odSrc = extractFunction(pass1.src, 'function Od(');
    const yrSrc = extractFunction(pass1.src, 'function Yr(');
    const ddSrc = extractFunction(pass1.src, 'function Dd(');
    const uhSrc = extractFunction(pass1.src, 'function uh(');
    const yaSrc = extractFunction(pass1.src, 'function Ya(');
    const histSandbox: Record<string, unknown> = {
      Pa: { turns: [], truncated: false },
      Th: (file: string) => ({ raw: fs.readFileSync(file, 'utf8'), truncated: false }),
      Sd: () => {},
      lv: (t: unknown[]) => t,
      Qs: (s: string, n: number) => s.slice(0, n),
      Wh: (v: unknown) => JSON.stringify(v),
      OJe: (n: string) => n,
      Gf: () => ({}),
      T$t: () => null,
      Gh: (t: Record<string, unknown>, ag: string) => ({
        phase: 'done',
        agent: ag,
        prompt: t.prompt || null,
        text: t.text || '',
        reasoning: t.reasoning || undefined,
        toolCalls: (t.toolCalls as Map<string, unknown>).size
          ? [...(t.toolCalls as Map<string, unknown>).values()]
          : undefined,
        model: t.model,
      }),
    };
    vm.runInContext(
      `${foSrc}\n${odSrc}\n${yrSrc}\n${ddSrc}\n${uhSrc}\n${yaSrc}\n${histSrc}`,
      vm.createContext(histSandbox),
    );
    const liteKitsuneHistory = histSandbox.liteKitsuneHistory as (
      sessionId: string,
      maxBytes: number,
      sources: Array<{ file: string }>,
    ) => { turns: Array<Record<string, unknown>>; truncated: boolean };
    const parsedHist = liteKitsuneHistory('imported-sess-1', 1024 * 1024, [{ file: importedFile }]);
    expect(parsedHist.truncated).toBe(false);
    expect(parsedHist.turns).toEqual([
      { phase: 'done', agent: 'kitsune', prompt: 'hello', text: 'hi there', reasoning: undefined, toolCalls: undefined, model: null },
      { phase: 'done', agent: 'kitsune', prompt: 'next', text: 'done', reasoning: undefined, toolCalls: undefined, model: null },
    ]);

    // Verify nIe puts installed kitsune strictly first ahead of claude/codex/antigravity
    const nIeSrc = extractFunction(pass1.src, 'function nIe(');
    const aoeSrc = extractFunction(pass1.src, 'function Aoe(');
    const tIeSrc = extractFunction(pass1.src, 'function tIe(');
    const yBtMatch = pass1.src.match(/yBt=\[[^\]]+\]/);
    const aieMatch = pass1.src.match(/aie=\[[^\]]+\]/);
    expect(yBtMatch?.[0]).toContain('"kitsune"');
    expect(aieMatch?.[0]).toContain('"kitsune"');
    const sortSandbox: Record<string, unknown> = { ABt: 30 };
    const sortCtx = vm.createContext(sortSandbox);
    vm.runInContext(`var ${yBtMatch![0]}, ${aieMatch![0]};\n${tIeSrc}\n${aoeSrc}\n${nIeSrc}`, sortCtx);
    const nIe = sortSandbox.nIe as (
      ids: string[],
      opts: { installed: (id: string) => boolean; stock?: string[] },
    ) => string[];
    const ordered = nIe(
      ['claude', 'codex', 'antigravity', 'kitsune', 'vibe', 'opencode'],
      { installed: (id) => ['claude', 'codex', 'antigravity', 'kitsune'].includes(id) },
    );
    expect(ordered[0]).toBe('kitsune');

    // Verify Codex TUI NSi honors 5-mode OS("codex")
    const nsiSrc = extractFunction(pass1.src, 'function NSi(');
    let codexMode = 'workspace';
    const nsiSandbox: Record<string, unknown> = {
      OS: () => codexMode,
      dOt: () => null,
      tjt: () => null,
      ZNt: () => null,
      F8: () => [],
      SIe: () => null,
      YNt: (x: unknown[]) => x,
    };
    const nsiCtx = vm.createContext(nsiSandbox);
    vm.runInContext(nsiSrc, nsiCtx);
    const NSi = nsiSandbox.NSi as (opts: Record<string, unknown>) => string[];
    const baseNsiOpts = {
      resumeId: null,
      model: null,
      effort: null,
      injectedConfigArgs: [],
      hijackOverrides: [],
      mcpOverrides: [],
      personalityOverride: null,
      serviceTierOverride: null,
      contextWindowOverride: null,
      deferContextWindowToCatalog: false,
      reasoningSummaryOverride: null,
    };
    expect(NSi(baseNsiOpts)).toEqual(['-a', 'never', '-s', 'workspace-write']);
    codexMode = 'auto';
    expect(NSi(baseNsiOpts)).toEqual(['-a', 'on-request', '-s', 'workspace-write']);
    codexMode = 'bypassPermissions';
    expect(NSi(baseNsiOpts)).toEqual(['--dangerously-bypass-approvals-and-sandbox']);
  });
});
