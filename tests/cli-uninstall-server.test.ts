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
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i + 2);
      if (nl === -1) return src.length - 1;
      i = nl;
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

function extractFunctionByPrefix(src: string, prefix: string): string {
  const startIdx = src.indexOf(prefix);
  if (startIdx === -1) throw new Error(`Could not locate function prefix: ${prefix}`);
  const parenOpen = src.indexOf('(', startIdx);
  if (parenOpen === -1) throw new Error(`Could not locate parameter list for: ${prefix}`);
  const parenClose = findBalancedEnd(src, parenOpen, '(', ')');
  const openIdx = src.indexOf('{', parenClose + 1);
  if (openIdx === -1) throw new Error(`Could not locate opening brace for: ${prefix}`);
  const endIdx = findBalancedEnd(src, openIdx, '{', '}');
  return src.slice(startIdx, endIdx + 1);
}

function createVendorSandbox(): string {
  const sandboxDir = makeTmpDir('kitsune-cli-uninstall-sandbox-');
  for (const rel of ['package.json', 'server-main.cjs', 'server-shim.cjs', 'manifest.json']) {
    const src = path.join(vendorDir, rel);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(sandboxDir, rel));
  }
  return sandboxDir;
}

function runPurifyServerInSandbox(sandboxDir: string) {
  return spawnSync(process.execPath, [purifyServerScript], {
    cwd: root,
    env: { ...process.env, KITSUNE_VENDOR_DIR: sandboxDir },
    encoding: 'utf8',
    windowsHide: true,
  });
}

function createPortableLayout(baseDir: string) {
  const cliRoot = path.join(baseDir, 'cli-tools');
  const binDir = path.join(cliRoot, 'bin');
  const npmDir = path.join(cliRoot, 'npm');
  const agentsDir = path.join(cliRoot, 'agents');
  const keptDir = path.join(cliRoot, 'kept-agents');
  const jayHome = path.join(baseDir, '.kitsune-data', 'home');
  const accountsDir = path.join(baseDir, 'accounts');
  for (const d of [binDir, npmDir, path.join(npmDir, 'node_modules'), agentsDir, keptDir, jayHome, accountsDir]) {
    fs.mkdirSync(d, { recursive: true });
  }
  return { cliRoot, binDir, npmDir, agentsDir, keptDir, jayHome, accountsDir };
}

function loadUninstallHarness(
  patchedSrc: string,
  layout: ReturnType<typeof createPortableLayout>,
  overrides: Record<string, unknown> = {},
) {
  const lbSrc = extractFunctionByPrefix(patchedSrc, 'function LB(');
  const kbSrc = extractFunctionByPrefix(patchedSrc, 'function KB(');
  const eslSrc = extractFunctionByPrefix(patchedSrc, 'async function esl(');
  const yenSrc = extractFunctionByPrefix(patchedSrc, 'function YEn(');
  const zbSrc = extractFunctionByPrefix(patchedSrc, 'function zB(');
  const aslSrc = extractFunctionByPrefix(patchedSrc, 'function asl(');
  const y3Src = extractFunctionByPrefix(patchedSrc, 'function y3(');
  const rjeSrc = extractFunctionByPrefix(patchedSrc, 'function rje(');
  const wpSrc = extractFunctionByPrefix(patchedSrc, 'function Wp(');
  const tslSrc = extractFunctionByPrefix(patchedSrc, 'function Tsl(');
  const lfsSrc = extractFunctionByPrefix(patchedSrc, 'function Lfs(');
  const rweSrc = extractFunctionByPrefix(patchedSrc, 'function rwe(');
  const ufsSrc = extractFunctionByPrefix(patchedSrc, 'function Ufs(');
  const rslSrc = extractFunctionByPrefix(patchedSrc, 'function Rsl(');
  const ffsSrc = extractFunctionByPrefix(patchedSrc, 'function Ffs(');
  const oslSrc = extractFunctionByPrefix(patchedSrc, 'function Osl(');
  const rnSrc = extractFunctionByPrefix(patchedSrc, 'async function r_n(');
  const tviSrc = extractFunctionByPrefix(patchedSrc, 'async function TVi(');
  const oxnSrc = extractFunctionByPrefix(patchedSrc, 'function oxn(');
  const wbSrc = extractFunctionByPrefix(patchedSrc, 'function WB(');

  const fsMod = (overrides.fsMod as typeof fs | undefined) ?? fs;
  const platform = (overrides.platform as NodeJS.Platform | undefined) ?? 'win32';
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const state = {
    cliRoot: layout.cliRoot,
    qa: layout.binDir,
    xm: layout.npmDir,
    ie: layout.jayHome,
    KE: layout.keptDir,
    gbCount: 0,
    jBIds: [] as string[],
  };

  const sandbox: Record<string, unknown> = {
    require: (id: string) => {
      if (id === 'node:fs') return fsMod;
      if (id === 'node:path') return pathMod;
      throw new Error(`Unexpected require: ${id}`);
    },
    process: {
      platform,
      pid: process.pid,
      env: { ...process.env, JAY_CLI_ROOT: state.cliRoot, PATHEXT: '.COM;.EXE;.BAT;.CMD' },
    },
    Buffer,
    Set,
    Map,
    RegExp,
    Error,
    Math,
    Date,
    Object,
    String,
    JSON,
    console,
    Ips: 'jay-adopted-shim:',
    Sps: 1024,
    Cps: (p: string) => p.toLowerCase().endsWith('.cmd'),
    b2e: { default: fsMod },
    Rvt: { default: pathMod },
    vo: { default: fsMod },
    ul: { default: pathMod },
    nje: { default: fsMod },
    UL: { default: pathMod },
    b3: { default: fsMod },
    uje: { default: pathMod },
    LL: { default: pathMod },
    aR: { default: pathMod },
    ore: { default: pathMod },
    jxn: /\/installs\/(npm-[^/]+)\/[^/]+\//,
    ssl: /^node(@[\w.]+)?$/,
    isl: /\/pnpm\/nodejs\/[^/]+\//,
    osl: /^(?:[A-Za-z]:\\|\\\\[^\\]+\\)[^\n]*\\[^\\/]+\.(?:cmd|ps1)$/i,
    Psl: 5 * 60 * 1000,
    Msl: 4,
    Bsl: {
      'brew-cask': 'Homebrew (cask)',
      'brew-formula': 'Homebrew',
      mise: 'mise',
      npm: 'npm',
      pnpm: 'pnpm',
      yarn: 'yarn',
      bun: 'bun',
      native: 'a standalone installer',
    },
    cje: (s: string) => (/[\s"'$`\\]/.test(s) ? `"${s.replace(/(["$`\\])/g, '\\$1')}"` : s),
    liteCliRoot: () => state.cliRoot,
    litePortableCliDir: (id: string) =>
      pathMod.join(state.cliRoot, 'agents', String(id || 'default').replace(/[^a-zA-Z0-9._-]/g, '_')),
    Ube: (id: string) => pathMod.join(state.ie, 'agents', id),
    nu: (bin: string, dirs: string[]) => {
      const exts = platform === 'win32' ? ['.EXE', '.CMD', '.BAT', ''] : [''];
      for (const d of dirs) {
        if (!d) continue;
        for (const ext of exts) {
          const cand = pathMod.join(d, bin + ext);
          try {
            if (fsMod.existsSync(cand) && fsMod.statSync(cand).isFile()) return cand;
          } catch {}
        }
      }
      return null;
    },
    GB: () => {
      state.gbCount += 1;
    },
    jB: (id: string) => {
      state.jBIds.push(id);
    },
    Ng: () => null,
    Er: () => null,
    HB: () => () => {},
    GE: () => false,
    Uj: (id: string) => `${id}: busy`,
    cR: () => null,
    mje: () => false,
    f_n: async () => {},
    sTt: () => undefined,
    zV: () => false,
    ln: () => null,
    ot: (key: string) => ({ agent: String(key).split(':')[0] }),
    TPe: (_op: string, _id: string, cb: (...args: unknown[]) => void) => cb,
    Ad: () => null,
    g3: () => false,
    K2e: async () => ({ node: 'bundled-node.exe', npmCli: 'bundled-npm-cli.js' }),
    Sf: async () => '',
    ire: async () => null,
    Fj: () => ({ version: '1.0.0' }),
    rS: 1000,
    j2e: 1000,
    liteVibeInstallBusy: false,
    get qa() {
      return state.qa;
    },
    set qa(v: string) {
      state.qa = v;
    },
    get xm() {
      return state.xm;
    },
    set xm(v: string) {
      state.xm = v;
    },
    get ie() {
      return state.ie;
    },
    get KE() {
      return state.KE;
    },
    ...overrides,
  };
  // Preserve getter behavior for qa/xm if overrides replaced layout references.
  delete sandbox.fsMod;
  delete sandbox.platform;

  const script = [
    oxnSrc,
    wbSrc,
    lbSrc,
    kbSrc,
    eslSrc,
    yenSrc,
    zbSrc,
    aslSrc,
    y3Src,
    rjeSrc,
    wpSrc,
    tslSrc,
    lfsSrc,
    rweSrc,
    ufsSrc,
    rslSrc,
    ffsSrc,
    oslSrc,
    rnSrc,
    tviSrc,
    '({ LB, KB, esl, YEn, zB, asl, y3, Wp, Tsl, rwe, Ffs, r_n, TVi, oxn, WB })',
  ].join('\n');

  const api = vm.runInNewContext(script, sandbox) as {
    LB: (p: string) => string | null;
    KB: (bin: string, dir: string) => string | null;
    esl: (
      spec: Record<string, unknown>,
      route: Record<string, unknown>,
      log: (m: string) => void,
      j: unknown,
      prev?: string | null,
    ) => Promise<{ ok: boolean; output: string; path?: string }>;
    YEn: (id: string, p: string) => boolean;
    zB: (p: string) => { channel: string; realPath: string };
    asl: (p: string) => string | null;
    y3: (p: string) => string | null;
    Wp: (p: string) => string;
    Tsl: (p: string, pkg: string, plat?: string) => boolean;
    rwe: (
      spec: Record<string, unknown>,
      bin: string,
      opts?: Record<string, unknown>,
    ) => {
      channel: string;
      bin: string;
      mode: string;
      cmd?: string;
      args?: string[];
      files?: string[];
      owner?: string;
      human: string;
    };
    Ffs: (bin: string) => void;
    r_n: (
      spec: Record<string, unknown>,
      log?: (m: string) => void,
      opts?: Record<string, unknown>,
    ) => Promise<{ ok: boolean; output: string }>;
    TVi: (
      id: string,
      cb: (phase: string, msg?: string, needs?: string, reason?: string) => void,
      deps: Record<string, unknown>,
    ) => Promise<void>;
    oxn: (prefix: string) => string;
    WB: (prefix: string) => string;
  };

  return { api, state, sandbox };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Task 3 CLI uninstall backend patches (purify-server.mjs sandbox)', () => {
  it('patches cleanly on Pass 1, is 100% idempotent on Pass 2, passes node --check, and satisfies build-portable guards', () => {
    const sandboxDir = createVendorSandbox();
    const srvPath = path.join(sandboxDir, 'server-main.cjs');

    const pass1 = runPurifyServerInSandbox(sandboxDir);
    expect(pass1.status, `pass1 stderr: ${pass1.stderr}`).toBe(0);
    for (const key of [
      'cliUninstallLB',
      'cliUninstallKB',
      'cliUninstallEsl',
      'cliUninstallYEn',
      'cliUninstallY3',
      'cliUninstallWp',
      'cliUninstallTsl',
      'cliUninstallRwe',
      'cliUninstallFfs',
      'cliUninstallRn',
      'cliUninstallLiveAgentIdsVibe',
      'cliUninstallWarmCountVibe',
      'cliUninstallHostDeps',
      'cliUninstallTVi',
      'cliUninstallWsForward',
    ]) {
      expect(pass1.stdout).toMatch(new RegExp(`"${key}":"(?:patched|already-patched)"`));
    }

    const hashAfterPass1 = sha256File(srvPath);
    const syntax = spawnSync(process.execPath, ['--check', srvPath], { encoding: 'utf8', windowsHide: true });
    expect(syntax.status, `syntax check failed: ${syntax.stderr}`).toBe(0);

    const pass2 = runPurifyServerInSandbox(sandboxDir);
    expect(pass2.status, `pass2 stderr: ${pass2.stderr}`).toBe(0);
    expect(sha256File(srvPath)).toBe(hashAfterPass1);
    for (const key of [
      'cliUninstallLB',
      'cliUninstallKB',
      'cliUninstallEsl',
      'cliUninstallYEn',
      'cliUninstallY3',
      'cliUninstallWp',
      'cliUninstallTsl',
      'cliUninstallRwe',
      'cliUninstallFfs',
      'cliUninstallRn',
      'cliUninstallLiveAgentIdsVibe',
      'cliUninstallWarmCountVibe',
      'cliUninstallHostDeps',
      'cliUninstallTVi',
      'cliUninstallWsForward',
    ]) {
      expect(pass2.stdout).toContain(`"${key}":"already-patched"`);
    }

    const patchedSrc = fs.readFileSync(srvPath, 'utf8');
    const buildSrc = fs.readFileSync(buildPortableScript, 'utf8');
    const needles: Array<[string, string]> = [
      [
        'let _m=_lines[1]["match"](/^(?:call\\\\s+)?"%~dp0[\\\\\\\\\\\\/]?(\\\\.\\\\.[\\\\\\\\\\\\/](?:npm[\\\\\\\\\\\\/][^"\\\\r\\\\n]+|agents[\\\\\\\\\\\\/][a-zA-Z0-9._-]+[\\\\\\\\\\\\/][^"\\\\r\\\\n]+))"(?:\\\\s+%\\\\*)?$/i);',
        'let _m=_lines[1]["match"](/^(?:call\\s+)?"%~dp0[\\\\\\/]?(\\.\\.[\\\\\\/](?:npm[\\\\\\/][^"\\r\\n]+|agents[\\\\\\/][a-zA-Z0-9._-]+[\\\\\\/][^"\\r\\n]+))"(?:\\s+%\\*)?$/i);',
      ],
      [
        'const _hdr="REM "+(typeof Ips==="string"?Ips:"jay-adopted-shim:")+" "+_target+"\\\\r\\\\n";',
        'const _hdr="REM "+(typeof Ips==="string"?Ips:"jay-adopted-shim:")+" "+_target+"\\r\\n";',
      ],
      ['if(_qa&&_eq(_dir,_qa))return _xm||null;', 'if(_qa&&_eq(_dir,_qa))return _xm||null;'],
      ['locked leftover moved aside to "+_aside+', 'locked leftover moved aside to "+_aside+'],
      [
        'a10==="vibe"&&typeof liteVibeInstallBusy=="boolean"&&liteVibeInstallBusy',
        'a10==="vibe"&&typeof liteVibeInstallBusy=="boolean"&&liteVibeInstallBusy',
      ],
      [
        'case"uninstallCli":this["host"]["uninstallCli"](c10["id"],(A10,B2,D2,E5)=>b10["client"]["send"]({"type":"cliStatus","id":c10["id"],"phase":A10,"message":B2,"needs":D2,"reason":E5}));break;',
        'case"uninstallCli":this["host"]["uninstallCli"](c10["id"],(A10,B2,D2,E5)=>b10["client"]["send"]({"type":"cliStatus","id":c10["id"],"phase":A10,"message":B2,"needs":D2,"reason":E5}));break;',
      ],
    ];
    for (const [buildLiteral, runtimeNeedle] of needles) {
      expect(buildSrc).toContain(buildLiteral);
      expect(patchedSrc).toContain(runtimeNeedle);
    }

    // Verify vibeDriver accounting and host.uninstallCli deps forwarding directly in patched source.
    expect(patchedSrc).toContain('(this["vibeDriver"]?.["parkedProcessCount"]()??0)>0&&a10["add"]("vibe")');
    expect(patchedSrc).toContain('+(this["vibeDriver"]?.["parkedProcessCount"]()??0)');
    expect(patchedSrc).toContain(
      '["uninstallCli"](a10,b10){return TVi(a10,b10,{"liveTurns":()=>this["liveTurns"](),"terminalKeys":()=>this["terminals"]["liveAgentKeys"](),"releaseIdleWarm":c10=>this["releaseIdleWarm"](c10),"busyAgentIds":()=>this["busyAgentIds"](),"republish":()=>this["republishAgentInventory"](),"keptDropped":c10=>this["turnTelemetry"]["observeKeptDrop"](c10,"uninstall")})}',
    );
  });

  it('resolves legacy headerless npm shims (claude.cmd, codex.cmd) to channel:npm with --prefix cli-tools\\npm and cleans wrappers, empty @scope, shim, and orphaned kept-agents', async () => {
    const sandboxDir = createVendorSandbox();
    expect(runPurifyServerInSandbox(sandboxDir).status).toBe(0);
    const patchedSrc = fs.readFileSync(path.join(sandboxDir, 'server-main.cjs'), 'utf8');

    const base = makeTmpDir('kitsune-cli-npm-');
    const layout = createPortableLayout(base);
    const claudeBin = path.join(layout.binDir, 'claude.cmd');
    const claudeTarget = path.join(layout.npmDir, 'claude.CMD');
    const claudePs1 = path.join(layout.npmDir, 'claude.ps1');
    const claudePkgDir = path.join(layout.npmDir, 'node_modules', '@anthropic-ai', 'claude-code');
    const emptyDeepseekScope = path.join(layout.npmDir, 'node_modules', '@deepseek-ai');
    const codexBin = path.join(layout.binDir, 'codex.cmd');
    const codexTarget = path.join(layout.npmDir, 'codex.CMD');
    const keptClaude = path.join(layout.keptDir, 'claude');
    const accountClaude = path.join(layout.accountsDir, 'claude', 'acct-1');

    fs.mkdirSync(claudePkgDir, { recursive: true });
    fs.mkdirSync(emptyDeepseekScope, { recursive: true });
    fs.mkdirSync(keptClaude, { recursive: true });
    fs.mkdirSync(accountClaude, { recursive: true });
    fs.writeFileSync(path.join(keptClaude, 'state.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(accountClaude, 'creds.json'), '{"keep":true}', 'utf8');
    fs.writeFileSync(claudeTarget, '@echo off\r\n', 'utf8');
    fs.writeFileSync(claudePs1, '# ps1\n', 'utf8');
    fs.writeFileSync(codexTarget, '@echo off\r\n', 'utf8');
    // Exact live headerless formats observed in Kitsune-portable\cli-tools\bin\
    fs.writeFileSync(claudeBin, '@echo off\r\ncall "%~dp0..\\npm\\claude.CMD" %*\r\n', 'utf8');
    fs.writeFileSync(codexBin, '@echo off\r\ncall "%~dp0..\\npm\\codex.CMD" %*\r\n', 'utf8');

    const claudeSpec = { id: 'claude', bin: 'claude', binEnv: 'JAY_CLAUDE_BIN', npmPackage: '@anthropic-ai/claude-code' };
    const codexSpec = { id: 'codex', bin: 'codex', binEnv: 'JAY_CODEX_BIN', npmPackage: '@openai/codex' };

    let installed = true;
    const spawnCalls: Array<{ cmd: string; args: string[]; env: Record<string, string> }> = [];
    const { api } = loadUninstallHarness(patchedSrc, layout, {
      Er: (spec: { id: string }) => (spec.id === 'claude' && installed ? claudeBin : null),
      Ad: () => null, // Simulate npm missing on PATH -> bundled Node/npm fallback
      g3: () => true,
      K2e: async () => ({ node: 'C:\\bundled\\node.exe', npmCli: 'C:\\bundled\\npm-cli.js' }),
      Sf: async (cmd: string, args: string[], _log: unknown, _timeout: number, env: Record<string, string>) => {
        spawnCalls.push({ cmd, args, env });
        // Simulate npm removing the package dir, intentionally leaving wrappers behind.
        fs.rmSync(claudePkgDir, { recursive: true, force: true });
        installed = false;
        return '';
      },
    });

    expect(api.LB(claudeBin)?.toLowerCase()).toBe(claudeTarget.toLowerCase());
    expect(api.LB(codexBin)?.toLowerCase()).toBe(codexTarget.toLowerCase());
    expect(api.y3(claudeBin)?.toLowerCase()).toBe(layout.npmDir.toLowerCase());
    expect(api.y3(claudeTarget)?.toLowerCase()).toBe(layout.npmDir.toLowerCase());
    expect(api.Tsl('c:\\foo\\NODE_MODULES\\@ANTHROPIC-AI\\CLAUDE-CODE\\cli.js', '@anthropic-ai/claude-code', 'win32')).toBe(
      true,
    );

    const claudePlan = api.rwe(claudeSpec, claudeBin, { platform: 'win32' });
    expect(claudePlan.mode).toBe('run');
    expect(claudePlan.channel).toBe('npm');
    expect(claudePlan.cmd).toBe('npm');
    expect(claudePlan.args).toEqual(['uninstall', '-g', '--prefix', layout.npmDir, '@anthropic-ai/claude-code']);

    const codexPlan = api.rwe(codexSpec, codexBin, { platform: 'win32' });
    expect(codexPlan.mode).toBe('run');
    expect(codexPlan.channel).toBe('npm');
    expect(codexPlan.cmd).toBe('npm');
    expect(codexPlan.args).toEqual(['uninstall', '-g', '--prefix', layout.npmDir, '@openai/codex']);

    const logs: string[] = [];
    const res = await api.r_n(claudeSpec, (m) => logs.push(m));
    expect(res.ok).toBe(true);
    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0].cmd).toBe('C:\\bundled\\node.exe');
    expect(spawnCalls[0].args).toEqual([
      'C:\\bundled\\npm-cli.js',
      'uninstall',
      '-g',
      '--prefix',
      layout.npmDir,
      '@anthropic-ai/claude-code',
    ]);
    expect(spawnCalls[0].env.npm_config_prefix).toBe(layout.npmDir);
    expect(spawnCalls[0].env.NPM_CONFIG_PREFIX).toBe(layout.npmDir);
    expect(spawnCalls[0].env.npm_config_cache).toBe(path.join(layout.cliRoot, 'npm-cache'));
    expect(spawnCalls[0].env.NPM_CONFIG_CACHE).toBe(path.join(layout.cliRoot, 'npm-cache'));

    expect(fs.existsSync(claudePkgDir)).toBe(false);
    expect(fs.existsSync(claudeTarget)).toBe(false);
    expect(fs.existsSync(claudePs1)).toBe(false);
    expect(fs.existsSync(claudeBin)).toBe(false);
    expect(fs.existsSync(path.join(layout.npmDir, 'node_modules', '@anthropic-ai'))).toBe(false);
    expect(fs.existsSync(emptyDeepseekScope)).toBe(false);
    expect(fs.existsSync(keptClaude)).toBe(false);
    // User account data is NEVER touched.
    expect(fs.existsSync(path.join(accountClaude, 'creds.json'))).toBe(true);
  });

  it('writes REM jay-adopted-shim with %~dp0 portability in KB(), survives portable folder move, and prevents case-only self-reference in KB()/esl()', async () => {
    const sandboxDir = createVendorSandbox();
    expect(runPurifyServerInSandbox(sandboxDir).status).toBe(0);
    const patchedSrc = fs.readFileSync(path.join(sandboxDir, 'server-main.cjs'), 'utf8');

    const baseA = makeTmpDir('kitsune-move-a-');
    const layoutA = createPortableLayout(baseA);
    const npmCmdA = path.join(layoutA.npmDir, 'claude.CMD');
    fs.writeFileSync(npmCmdA, '@echo off\r\n', 'utf8');

    const { api: apiA, state: stateA } = loadUninstallHarness(patchedSrc, layoutA);
    const shimA = apiA.KB('claude', layoutA.npmDir);
    expect(shimA).toBe(path.join(layoutA.binDir, 'claude.cmd'));
    const body = fs.readFileSync(shimA!, 'utf8');
    expect(body).toContain('REM jay-adopted-shim: %~dp0..\\npm\\claude.CMD\r\n');
    expect(body).toContain('call "%~dp0..\\npm\\claude.CMD" %*\r\n');
    expect(apiA.LB(shimA!)?.toLowerCase()).toBe(npmCmdA.toLowerCase());

    // Self-reference guard: KB("claude", qa) must NOT overwrite or wrap qa\claude.CMD.
    const selfCmd = path.join(layoutA.binDir, 'selfbin.CMD');
    fs.writeFileSync(selfCmd, '@echo off\r\necho original\r\n', 'utf8');
    const selfRes = apiA.KB('selfbin', layoutA.binDir);
    expect(selfRes?.toLowerCase()).toBe(selfCmd.toLowerCase());
    expect(fs.readFileSync(selfCmd, 'utf8')).toBe('@echo off\r\necho original\r\n');

    // esl() must skip qa when ire() returns qa ahead of xm.
    let kbAttemptedOnQa = false;
    const { api: apiEsl } = loadUninstallHarness(patchedSrc, layoutA, {
      Er: () => null,
      ire: async () => layoutA.binDir,
      KB: (_bin: string, dir: string) => {
        if (dir.toLowerCase() === layoutA.binDir.toLowerCase()) kbAttemptedOnQa = true;
        return null;
      },
    });
    const eslRes = await apiEsl.esl(
      { id: 'claude', bin: 'claude', npmPackage: '@anthropic-ai/claude-code' },
      { method: 'npm', toolchain: 'npm' },
      () => {},
      null,
    );
    expect(eslRes.ok).toBe(false);
    expect(kbAttemptedOnQa).toBe(false);

    // Simulate moving the portable folder from baseA -> baseB without rewriting the shim.
    const baseB = makeTmpDir('kitsune-move-b-');
    const cliRootB = path.join(baseB, 'cli-tools');
    fs.cpSync(layoutA.cliRoot, cliRootB, { recursive: true });
    const shimB = path.join(cliRootB, 'bin', 'claude.cmd');
    const npmCmdB = path.join(cliRootB, 'npm', 'claude.CMD');
    stateA.cliRoot = cliRootB;
    stateA.qa = path.join(cliRootB, 'bin');
    stateA.xm = path.join(cliRootB, 'npm');
    expect(apiA.LB(shimB)?.toLowerCase()).toBe(npmCmdB.toLowerCase());
  });

  it('removes legacy headerless agy.cmd (with .prev-* backups), vibe-acp.cmd, and vendor-installed kimi.cmd as mode:run portable dir removals', async () => {
    const sandboxDir = createVendorSandbox();
    expect(runPurifyServerInSandbox(sandboxDir).status).toBe(0);
    const patchedSrc = fs.readFileSync(path.join(sandboxDir, 'server-main.cjs'), 'utf8');

    const base = makeTmpDir('kitsune-cli-agents-');
    const layout = createPortableLayout(base);

    // Antigravity with nested .prev-* and sibling .prev-* backup dir
    const agyExe = path.join(layout.agentsDir, 'antigravity', 'LocalAppData', 'agy', 'bin', 'agy.EXE');
    const agyPrevFile = `${agyExe}.prev-123`;
    const agyPrevSibling = path.join(layout.agentsDir, 'antigravity.prev-456');
    const agyShim = path.join(layout.binDir, 'agy.cmd');
    const agyAccount = path.join(layout.accountsDir, 'antigravity', 'acct-1');
    fs.mkdirSync(path.dirname(agyExe), { recursive: true });
    fs.mkdirSync(agyPrevSibling, { recursive: true });
    fs.mkdirSync(agyAccount, { recursive: true });
    fs.writeFileSync(agyExe, 'MZ', 'utf8');
    fs.writeFileSync(agyPrevFile, 'MZ-old', 'utf8');
    fs.writeFileSync(path.join(agyPrevSibling, 'old.txt'), 'old', 'utf8');
    fs.writeFileSync(path.join(agyAccount, 'token.json'), '{"keep":true}', 'utf8');
    fs.writeFileSync(agyShim, '@echo off\r\n"%~dp0..\\agents\\antigravity\\LocalAppData\\agy\\bin\\agy.EXE" %*\r\n', 'utf8');

    // Mistral Vibe
    const vibeExe = path.join(layout.agentsDir, 'vibe', '3.1.4', 'vibe-acp.EXE');
    const vibeShim = path.join(layout.binDir, 'vibe-acp.cmd');
    const vibeAccount = path.join(layout.accountsDir, 'vibe', 'acct-1');
    fs.mkdirSync(path.dirname(vibeExe), { recursive: true });
    fs.mkdirSync(vibeAccount, { recursive: true });
    fs.writeFileSync(vibeExe, 'MZ', 'utf8');
    fs.writeFileSync(path.join(vibeAccount, '.env'), 'MISTRAL_API_KEY=keep', 'utf8');
    fs.writeFileSync(vibeShim, '@echo off\r\n"%~dp0..\\agents\\vibe\\3.1.4\\vibe-acp.EXE" %*\r\n', 'utf8');

    // Vendor-script install of an npm-capable agent (kimi) must NOT be misclassified as npm --prefix
    const kimiCmd = path.join(layout.agentsDir, 'kimi', 'bin', 'kimi.CMD');
    const kimiShim = path.join(layout.binDir, 'kimi.cmd');
    fs.mkdirSync(path.dirname(kimiCmd), { recursive: true });
    fs.writeFileSync(kimiCmd, '@echo off\r\n', 'utf8');
    fs.writeFileSync(kimiShim, '@echo off\r\ncall "%~dp0..\\agents\\kimi\\bin\\kimi.CMD" %*\r\n', 'utf8');

    const agySpec = { id: 'antigravity', bin: 'agy', binEnv: 'JAY_ANTIGRAVITY_BIN' };
    const vibeSpec = { id: 'vibe', bin: 'vibe-acp', binEnv: 'JAY_VIBE_BIN' };
    const kimiSpec = { id: 'kimi', bin: 'kimi', binEnv: 'JAY_KIMI_BIN', npmPackage: '@moonshot-ai/kimi-code' };

    const active = new Map<string, string>([
      ['antigravity', agyShim],
      ['vibe', vibeShim],
      ['kimi', kimiShim],
    ]);
    const { api } = loadUninstallHarness(patchedSrc, layout, {
      Er: (spec: { id: string }) => {
        const p = active.get(spec.id);
        return p && fs.existsSync(p) ? p : null;
      },
    });

    expect(api.YEn('antigravity', agyExe)).toBe(true);
    expect(api.YEn('vibe', vibeExe)).toBe(true);
    expect(api.y3(kimiCmd)).toBeNull();

    const agyPlan = api.rwe(agySpec, agyShim, { platform: 'win32' });
    expect(agyPlan.mode).toBe('run');
    expect(agyPlan.files).toEqual([path.join(layout.agentsDir, 'antigravity')]);

    const vibePlan = api.rwe(vibeSpec, vibeShim, { platform: 'win32' });
    expect(vibePlan.mode).toBe('run');
    expect(vibePlan.files).toEqual([path.join(layout.agentsDir, 'vibe')]);

    const kimiPlan = api.rwe(kimiSpec, kimiShim, { platform: 'win32' });
    expect(kimiPlan.mode).toBe('run');
    expect(kimiPlan.files).toEqual([path.join(layout.agentsDir, 'kimi')]);

    expect((await api.r_n(agySpec)).ok).toBe(true);
    expect(fs.existsSync(path.join(layout.agentsDir, 'antigravity'))).toBe(false);
    expect(fs.existsSync(agyPrevSibling)).toBe(false);
    expect(fs.existsSync(agyShim)).toBe(false);
    expect(fs.existsSync(path.join(agyAccount, 'token.json'))).toBe(true);

    expect((await api.r_n(vibeSpec)).ok).toBe(true);
    expect(fs.existsSync(path.join(layout.agentsDir, 'vibe'))).toBe(false);
    expect(fs.existsSync(vibeShim)).toBe(false);
    expect(fs.existsSync(path.join(vibeAccount, '.env'))).toBe(true);

    expect((await api.r_n(kimiSpec)).ok).toBe(true);
    expect(fs.existsSync(path.join(layout.agentsDir, 'kimi'))).toBe(false);
    expect(fs.existsSync(kimiShim)).toBe(false);
  });

  it('never falsely adopts third-party .cmd wrappers, rejects traversal shims, preserves external CLIs, and matches win32 releaseCompanions', () => {
    const sandboxDir = createVendorSandbox();
    expect(runPurifyServerInSandbox(sandboxDir).status).toBe(0);
    const patchedSrc = fs.readFileSync(path.join(sandboxDir, 'server-main.cjs'), 'utf8');

    const base = makeTmpDir('kitsune-cli-safety-');
    const layout = createPortableLayout(base);
    const outsideDir = path.join(base, 'external-app', 'bin');
    const externalNpmDir = path.join(base, 'AppData', 'Roaming', 'npm');
    const externalPrograms = path.join(base, 'AppData', 'Local', 'Programs', 'agy');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.mkdirSync(externalNpmDir, { recursive: true });
    fs.mkdirSync(externalPrograms, { recursive: true });

    const thirdPartyWrapper = path.join(outsideDir, 'claude.cmd');
    fs.writeFileSync(thirdPartyWrapper, '@echo off\r\ncall "%~dp0..\\npm\\claude.CMD" %*\r\n', 'utf8');
    const externalNpmCmd = path.join(externalNpmDir, 'claude.cmd');
    fs.writeFileSync(externalNpmCmd, '@echo off\r\n', 'utf8');
    const externalAgy = path.join(externalPrograms, 'agy.exe');
    fs.writeFileSync(externalAgy, 'MZ', 'utf8');

    // Inside cli-tools\bin: traversal and third-party multi-line wrapper must NOT be adopted or deleted by Ffs.
    const traversalShim = path.join(layout.binDir, 'evil.cmd');
    fs.writeFileSync(traversalShim, '@echo off\r\ncall "%~dp0..\\npm\\..\\..\\outside.cmd" %*\r\n', 'utf8');
    const foreignInQa = path.join(layout.binDir, 'claude.cmd');
    fs.writeFileSync(foreignInQa, '@echo off\r\necho custom\r\ncall "C:\\Other\\claude.exe" %*\r\n', 'utf8');

    // Standalone codex.exe + .EXE companion in cli-tools\bin
    const codexExe = path.join(layout.binDir, 'codex.exe');
    const companionExe = path.join(layout.binDir, 'codex-code-mode-host.EXE');
    fs.writeFileSync(codexExe, 'MZ', 'utf8');
    fs.writeFileSync(companionExe, 'MZ', 'utf8');

    const { api } = loadUninstallHarness(patchedSrc, layout);
    expect(api.LB(thirdPartyWrapper)).toBeNull();
    expect(api.LB(traversalShim)).toBeNull();
    expect(api.LB(foreignInQa)).toBeNull();

    // External npm CLI targets its own prefix, NOT cli-tools\npm.
    const extNpmPlan = api.rwe(
      { id: 'claude', bin: 'claude', npmPackage: '@anthropic-ai/claude-code' },
      externalNpmCmd,
      { platform: 'win32' },
    );
    expect(extNpmPlan.mode).toBe('run');
    expect(extNpmPlan.args).toEqual(['uninstall', '-g', '--prefix', externalNpmDir, '@anthropic-ai/claude-code']);

    // External standalone binary stays mode:manual.
    const extAgyPlan = api.rwe({ id: 'antigravity', bin: 'agy' }, externalAgy, { platform: 'win32' });
    expect(extAgyPlan.mode).toBe('manual');
    expect(extAgyPlan.owner).toBe('installer');

    // Ffs must spare unrelated foreign wrapper in cli-tools\bin.
    api.Ffs('claude');
    expect(fs.existsSync(foreignInQa)).toBe(true);

    // Windows releaseCompanions extension matching.
    const codexPlan = api.rwe(
      {
        id: 'codex',
        bin: 'codex',
        npmPackage: '@openai/codex',
        install: { releaseCompanions: { 'codex-code-mode-host': {} } },
      },
      codexExe,
      { platform: 'win32' },
    );
    expect(codexPlan.mode).toBe('run');
    expect(codexPlan.files?.map((f) => path.basename(f).toLowerCase())).toEqual([
      'codex.exe',
      'codex-code-mode-host.exe',
    ]);
  });

  it('handles Windows EBUSY rename-aside fallback in r_n() and safe teardown + real KE path in TVi()', async () => {
    const sandboxDir = createVendorSandbox();
    expect(runPurifyServerInSandbox(sandboxDir).status).toBe(0);
    const patchedSrc = fs.readFileSync(path.join(sandboxDir, 'server-main.cjs'), 'utf8');

    const base = makeTmpDir('kitsune-cli-tvi-');
    const layout = createPortableLayout(base);
    const vibeExe = path.join(layout.agentsDir, 'vibe', '3.1.4', 'vibe-acp.EXE');
    const vibeShim = path.join(layout.binDir, 'vibe-acp.cmd');
    fs.mkdirSync(path.dirname(vibeExe), { recursive: true });
    fs.writeFileSync(vibeExe, 'MZ', 'utf8');
    fs.writeFileSync(vibeShim, '@echo off\r\n"%~dp0..\\agents\\vibe\\3.1.4\\vibe-acp.EXE" %*\r\n', 'utf8');

    // Simulate EBUSY on rmSync(target) so rename-aside runs, then succeeds on aside cleanup.
    let rmAttempts = 0;
    const mockFs = Object.create(fs) as typeof fs;
    mockFs.rmSync = ((target: fs.PathLike, opts?: fs.RmOptions) => {
      const s = String(target);
      if (s.toLowerCase() === path.join(layout.agentsDir, 'vibe').toLowerCase() && rmAttempts === 0) {
        rmAttempts += 1;
        const err = new Error('EBUSY: resource busy or locked') as NodeJS.ErrnoException;
        err.code = 'EBUSY';
        throw err;
      }
      return fs.rmSync(target, opts);
    }) as typeof fs.rmSync;

    const { api: apiBusy } = loadUninstallHarness(patchedSrc, layout, {
      fsMod: mockFs,
      Er: () => (fs.existsSync(vibeShim) ? vibeShim : null),
    });
    const logs: string[] = [];
    const rmRes = await apiBusy.r_n({ id: 'vibe', bin: 'vibe-acp', binEnv: 'JAY_VIBE_BIN' }, (m) => logs.push(m));
    expect(rmRes.ok).toBe(true);
    expect(rmAttempts).toBe(1);
    expect(fs.existsSync(path.join(layout.agentsDir, 'vibe'))).toBe(false);
    expect(fs.existsSync(vibeShim)).toBe(false);

    // TVi() guards: liteVibeInstallBusy, terminalKeys, busyAgentIds, releaseIdleWarm, and real KE path.
    const events: Array<[string, string | undefined, string | undefined, string | undefined]> = [];
    let releasedWarm: string | null = null;
    const { api: apiTvi } = loadUninstallHarness(patchedSrc, layout, {
      ln: (id: string) => ({ id, label: 'Mistral Vibe', bin: 'vibe-acp', binEnv: 'JAY_VIBE_BIN' }),
      liteVibeInstallBusy: true,
    });
    await apiTvi.TVi('vibe', (p, m, n, r) => events.push([p, m, n, r]), {
      liveTurns: () => [],
      terminalKeys: () => [],
      releaseIdleWarm: async (id: string) => {
        releasedWarm = id;
      },
      busyAgentIds: async () => new Set<string>(),
      republish: async () => {},
    });
    expect(events[0]?.[0]).toBe('error');
    expect(events[0]?.[3]).toBe('busy');
    expect(releasedWarm).toBeNull();

    events.length = 0;
    const { api: apiTerm } = loadUninstallHarness(patchedSrc, layout, {
      ln: (id: string) => ({ id, label: 'Claude Code', bin: 'claude', binEnv: 'JAY_CLAUDE_BIN' }),
    });
    await apiTerm.TVi('claude', (p, m, n, r) => events.push([p, m, n, r]), {
      liveTurns: () => [],
      terminalKeys: () => ['claude:term-1'],
      releaseIdleWarm: async (id: string) => {
        releasedWarm = id;
      },
      busyAgentIds: async () => new Set<string>(),
      republish: async () => {},
    });
    expect(events[0]?.[0]).toBe('error');
    expect(events[0]?.[3]).toBe('in-use');
    expect(events[0]?.[1]).toContain('terminal pane');
    expect(releasedWarm).toBeNull();

    events.length = 0;
    const { api: apiKept } = loadUninstallHarness(patchedSrc, layout, {
      ln: (id: string) => ({ id, label: 'Claude Code', bin: 'claude', binEnv: 'JAY_CLAUDE_BIN' }),
      cR: () => ({ agent: 'claude', version: '1.0.0' }),
      Er: () => null,
    });
    await apiKept.TVi('claude', (p, m, n, r) => events.push([p, m, n, r]), {
      liveTurns: () => [],
      terminalKeys: () => [],
      releaseIdleWarm: async (id: string) => {
        releasedWarm = id;
      },
      busyAgentIds: async () => new Set<string>(),
      republish: async () => {},
    });
    expect(releasedWarm).toBe('claude');
    expect(events.some((e) => e[0] === 'progress' && e[1]?.includes(path.join(layout.keptDir, 'claude')))).toBe(true);
    expect(events.some((e) => e[1]?.includes('~/.jay/kept-agents'))).toBe(false);
    expect(events[events.length - 1]?.[0]).toBe('done');
  });
});
