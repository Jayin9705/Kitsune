import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendorServerPath = path.join(root, 'vendor', 'server-main.cjs');
const distServerPath = path.join(root, 'dist-server', 'server-main.cjs');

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
      // ignore cleanup failures
    }
  }
});

function extractBalancedFunction(source: string, prefix: string): string {
  const startIdx = source.indexOf(prefix);
  if (startIdx < 0) throw new Error(`Function prefix not found: ${prefix}`);
  const openBrace = source.indexOf('{', startIdx);
  if (openBrace < 0) throw new Error(`Opening brace not found for: ${prefix}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;
  for (let i = openBrace; i < source.length; i += 1) {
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
  throw new Error(`Unbalanced function starting at ${startIdx}`);
}

const UNPATCHED_ZAC_TAIL =
  'for(let P2 of q5["values"]()){let Q5=$c["default"]["basename"](P2["link"]),R2=$c["default"]["dirname"](P2["link"]);try{if(gp["default"]["lstatSync"](P2["link"])["isSymbolicLink"]()){let S5=CCe($c["default"]["resolve"](R2,gp["default"]["readlinkSync"](P2["link"])));if(S5===CCe(P2["target"])){Tii(k5,P2);continue}if(!uVn(S5)){SNt(k5["errors"],P2["id"],"skill \'"+Q5+"\' is already provided by "+S5+" in "+R2);continue}gp["default"]["unlinkSync"](P2["link"])}else{SNt(k5["errors"],P2["id"],"skill \'"+Q5+"\' already exists in "+R2+" (not a link)");continue}}catch{}try{gp["default"]["mkdirSync"](R2,{"recursive":true}),gp["default"]["symlinkSync"](P2["target"],P2["link"],"dir"),Tii(k5,P2)}catch(T5){SNt(k5["errors"],P2["id"],"could not link skill \'"+Q5+"\' into "+R2+": "+T5["message"])}}for(let U of v10){let V;try{V=gp["default"]["readdirSync"](U)}catch{continue}for(let W of V){let X=$c["default"]["join"](U,W);if(!q5["has"](X))try{if(!gp["default"]["lstatSync"](X)["isSymbolicLink"]())continue;let Y=CCe($c["default"]["resolve"](U,gp["default"]["readlinkSync"](X)));uVn(Y)&&gp["default"]["unlinkSync"](X)}catch{}}}';

const UNPATCHED_RLC =
  'function rlc(a10,b10){try{if(gp["default"]["lstatSync"](a10)["isSymbolicLink"]()&&gp["default"]["readlinkSync"](a10)===b10)return;gp["default"]["rmSync"](a10,{"recursive":true,"force":true})}catch{}gp["default"]["symlinkSync"](b10,a10,Ib(b10)?"dir":"file")}';

function loadPatchedZacHarness(
  patchedSrc: string,
  opts: {
    cacheDir: string;
    fsOverride?: typeof fs;
    platform?: NodeJS.Platform;
  },
) {
  const cceSrc = extractBalancedFunction(patchedSrc, 'function CCe(a10)');
  const xacSrc = extractBalancedFunction(patchedSrc, 'function Xac(a10,b10)');
  const zacSrc = extractBalancedFunction(patchedSrc, 'function Zac(b10,j10,k5)');
  const tiiSrc = extractBalancedFunction(patchedSrc, 'function Tii(a10,b10)');
  const fsImpl = opts.fsOverride ?? fs;

  const isInside = (target: string, base: string) => {
    const rel = path.relative(base, target);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  };

  const sandbox = {
    process: { platform: opts.platform ?? process.platform },
    gp: { default: fsImpl },
    $c: { default: path },
    iNt: {
      claude: { homeDirs: ['.claude'], skillsDir: path.join('.claude', 'skills') },
      codex: { homeDirs: ['.codex', '.agents'], skillsDir: path.join('.agents', 'skills') },
    },
    jVn: (p: string) => {
      try {
        fsImpl.lstatSync(p);
        return true;
      } catch {
        return false;
      }
    },
    uNt: (dir: string) => {
      const skillsRoot = path.join(dir, 'skills');
      const map = new Map<string, string>();
      if (!fsImpl.existsSync(skillsRoot)) return map;
      for (const entry of fsImpl.readdirSync(skillsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const skillDir = path.join(skillsRoot, entry.name);
        if (fsImpl.existsSync(path.join(skillDir, 'SKILL.md'))) {
          map.set(entry.name, skillDir);
        }
      }
      return map;
    },
    uVn: (resolvedTarget: string) => {
      const cacheNorm = fsImpl.existsSync(opts.cacheDir)
        ? fsImpl.realpathSync(opts.cacheDir)
        : path.resolve(opts.cacheDir);
      return isInside(resolvedTarget, cacheNorm);
    },
    aD: isInside,
    SNt: (errMap: Map<string, string[]>, id: string, msg: string) => {
      const arr = errMap.get(id) ?? [];
      if (!arr.includes(msg)) arr.push(msg);
      errMap.set(id, arr);
    },
  };

  return vm.runInNewContext(`${cceSrc}\n${xacSrc}\n${zacSrc}\n${tiiSrc}\n({ Zac, CCe })`, sandbox) as {
    Zac: (
      env: { home: string; stateDirName: string },
      state: {
        workspaces: string[];
        plugins: Array<{
          id: string;
          dir: string;
          manifest: Record<string, unknown>;
          enabled: boolean;
          present: boolean;
          scope: 'global' | 'projects';
          agents: string[];
          projects: string[];
          disabledIn: Set<string>;
        }>;
      },
      result: { errors: Map<string, string[]>; files: Map<string, Set<string>> },
    ) => void;
    CCe: (p: string) => string;
  };
}

function loadPatchedRlcHarness(
  patchedSrc: string,
  opts?: {
    fsOverride?: typeof fs;
    platform?: NodeJS.Platform;
  },
) {
  const rlcSrc = extractBalancedFunction(patchedSrc, 'function rlc(a10,b10)');
  const fsImpl = opts?.fsOverride ?? fs;

  const sandbox = {
    process: { platform: opts?.platform ?? process.platform },
    gp: { default: fsImpl },
    $c: { default: path },
    Ib: (p: string) => {
      try {
        return fsImpl.statSync(p).isDirectory();
      } catch {
        return false;
      }
    },
  };

  return vm.runInNewContext(`${rlcSrc}\n(rlc)`, sandbox) as (dest: string, src: string) => void;
}

describe('Windows plugin-pack symlink EPERM fix (Section 6ab: Zac + rlc)', () => {
  let patchedBundleSrc = '';

  it('patches unpatched Zac and rlc cleanly (Pass 1), is 100% idempotent (Pass 2), and syncs dist-server', async () => {
    const modPath = '../scripts/purify-server.mjs';
    const mod = (await import(modPath)) as {
      purifyServerMainContent: (
        src: string,
        targetVersion?: string,
      ) => { src: string; changed: boolean; report: Record<string, unknown> };
    };

    const currentVendor = fs.readFileSync(vendorServerPath, 'utf8');
    patchedBundleSrc = currentVendor;

    // Verify staged vendor/ and dist-server/ bundles both contain the patched Zac & rlc.
    expect(currentVendor).not.toContain(UNPATCHED_ZAC_TAIL);
    expect(currentVendor).not.toContain(UNPATCHED_RLC);
    if (fs.existsSync(distServerPath)) {
      const distSrc = fs.readFileSync(distServerPath, 'utf8');
      expect(distSrc).not.toContain(UNPATCHED_ZAC_TAIL);
      expect(distSrc).not.toContain(UNPATCHED_RLC);
    }

    // Revert Zac & rlc in-memory to verify Pass 1 patches both anchors from upstream source.
    const zacPatchedBlock = extractBalancedFunction(currentVendor, 'function Zac(b10,j10,k5)');
    const zacTailStart = zacPatchedBlock.indexOf('let _w=process["platform"]==="win32"');
    expect(zacTailStart).toBeGreaterThan(-1);
    const patchedZacTail = zacPatchedBlock.slice(zacTailStart, -1); // exclude closing }
    const patchedRlcFn = extractBalancedFunction(currentVendor, 'function rlc(a10,b10)');

    const reverted = currentVendor
      .replace(patchedZacTail, UNPATCHED_ZAC_TAIL)
      .replace(patchedRlcFn, UNPATCHED_RLC);
    expect(reverted).toContain(UNPATCHED_ZAC_TAIL);
    expect(reverted).toContain(UNPATCHED_RLC);

    const pass1 = mod.purifyServerMainContent(reverted);
    expect(pass1.changed).toBe(true);
    expect(pass1.report.pluginSkillsWinJunctionZac).toBe('patched');
    expect(pass1.report.pluginClaudeShadowWinFallbackRlc).toBe('patched');
    expect(pass1.src).not.toContain(UNPATCHED_ZAC_TAIL);
    expect(pass1.src).not.toContain(UNPATCHED_RLC);

    const pass2 = mod.purifyServerMainContent(pass1.src);
    expect(pass2.changed).toBe(false);
    expect(pass2.src).toBe(pass1.src);
    expect(pass2.report.pluginSkillsWinJunctionZac).toBe('already-patched');
    expect(pass2.report.pluginClaudeShadowWinFallbackRlc).toBe('already-patched');

    expect(() => new vm.Script(pass1.src, { filename: 'plugin-win-symlink-server-main.cjs' })).not.toThrow();
  });

  it('Zac projects plugin skills via Windows junctions, handles verbatim readlink & dangling updates, and cleans up safely', () => {
    const src = patchedBundleSrc || fs.readFileSync(vendorServerPath, 'utf8');
    const sandboxRoot = makeTmpDir('kitsune-zac-win-');
    const homeDir = path.join(sandboxRoot, 'home');
    const cacheDir = path.join(sandboxRoot, 'cache');
    const v1Dir = path.join(cacheDir, 'direct', 'demo-pack', '1.0.0');
    const v1SkillDir = path.join(v1Dir, 'skills', 'demo-skill');
    const v2Dir = path.join(cacheDir, 'direct', 'demo-pack', '1.1.0');
    const v2SkillDir = path.join(v2Dir, 'skills', 'demo-skill');

    fs.mkdirSync(path.join(homeDir, '.claude'), { recursive: true });
    fs.mkdirSync(v1SkillDir, { recursive: true });
    fs.writeFileSync(path.join(v1SkillDir, 'SKILL.md'), '---\nname: demo-skill\n---\nv1\n', 'utf8');

    const { Zac } = loadPatchedZacHarness(src, { cacheDir });
    const result1 = { errors: new Map<string, string[]>(), files: new Map<string, Set<string>>() };

    // 1. Initial projection creates the skill junction without EPERM.
    Zac(
      { home: homeDir, stateDirName: 'jay' },
      {
        workspaces: [],
        plugins: [
          {
            id: 'demo-pack@direct',
            dir: v1Dir,
            manifest: {},
            enabled: true,
            present: true,
            scope: 'global',
            agents: ['claude'],
            projects: [],
            disabledIn: new Set(),
          },
        ],
      },
      result1,
    );

    expect(result1.errors.size).toBe(0);
    const skillLink = path.join(homeDir, '.claude', 'skills', 'demo-skill');
    expect(fs.lstatSync(skillLink).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(skillLink, 'SKILL.md'), 'utf8')).toContain('v1');

    // 2. Idempotent repeat run with Windows verbatim \\?\ prefix + trailing slash causes zero churn.
    let symlinkCalls = 0;
    let unlinkCalls = 0;
    const spyingFs = {
      ...fs,
      readlinkSync: (p: fs.PathLike) => {
        const raw = fs.readlinkSync(p, 'utf8');
        if (process.platform === 'win32' && /^[A-Za-z]:/.test(raw)) {
          return `\\\\?\\${raw[0].toLowerCase()}${raw.slice(1)}\\`;
        }
        return raw;
      },
      symlinkSync: (...args: Parameters<typeof fs.symlinkSync>) => {
        symlinkCalls += 1;
        return fs.symlinkSync(...args);
      },
      unlinkSync: (...args: Parameters<typeof fs.unlinkSync>) => {
        unlinkCalls += 1;
        return fs.unlinkSync(...args);
      },
    } as unknown as typeof fs;

    const { Zac: ZacSpy } = loadPatchedZacHarness(src, { cacheDir, fsOverride: spyingFs });
    const result2 = { errors: new Map<string, string[]>(), files: new Map<string, Set<string>>() };
    ZacSpy(
      { home: homeDir, stateDirName: 'jay' },
      {
        workspaces: [],
        plugins: [
          {
            id: 'demo-pack@direct',
            dir: v1Dir,
            manifest: {},
            enabled: true,
            present: true,
            scope: 'global',
            agents: ['claude'],
            projects: [],
            disabledIn: new Set(),
          },
        ],
      },
      result2,
    );
    expect(result2.errors.size).toBe(0);
    expect(symlinkCalls).toBe(0);
    expect(unlinkCalls).toBe(0);

    // 3. Updating from deleted v1 (dangling junction) to v2 replaces cleanly without errors.
    fs.mkdirSync(v2SkillDir, { recursive: true });
    fs.writeFileSync(path.join(v2SkillDir, 'SKILL.md'), '---\nname: demo-skill\n---\nv2\n', 'utf8');
    fs.rmSync(v1Dir, { recursive: true, force: true });
    expect(fs.lstatSync(skillLink).isSymbolicLink()).toBe(true); // now dangling

    const result3 = { errors: new Map<string, string[]>(), files: new Map<string, Set<string>>() };
    Zac(
      { home: homeDir, stateDirName: 'jay' },
      {
        workspaces: [],
        plugins: [
          {
            id: 'demo-pack@direct',
            dir: v2Dir,
            manifest: {},
            enabled: true,
            present: true,
            scope: 'global',
            agents: ['claude'],
            projects: [],
            disabledIn: new Set(),
          },
        ],
      },
      result3,
    );
    expect(result3.errors.size).toBe(0);
    expect(fs.lstatSync(skillLink).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(skillLink, 'SKILL.md'), 'utf8')).toContain('v2');

    // 4. Disabling plugin removes the stale junction while preserving cache target files.
    const result4 = { errors: new Map<string, string[]>(), files: new Map<string, Set<string>>() };
    Zac(
      { home: homeDir, stateDirName: 'jay' },
      {
        workspaces: [],
        plugins: [
          {
            id: 'demo-pack@direct',
            dir: v2Dir,
            manifest: {},
            enabled: false,
            present: true,
            scope: 'global',
            agents: ['claude'],
            projects: [],
            disabledIn: new Set(),
          },
        ],
      },
      result4,
    );
    expect(result4.errors.size).toBe(0);
    expect(fs.existsSync(skillLink)).toBe(false);
    expect(fs.existsSync(path.join(v2SkillDir, 'SKILL.md'))).toBe(true);

    // 5. Existing non-plugin standalone skill junction is preserved and reported as a conflict.
    const standaloneDir = path.join(sandboxRoot, 'standalone-skill');
    fs.mkdirSync(standaloneDir, { recursive: true });
    fs.writeFileSync(path.join(standaloneDir, 'SKILL.md'), 'standalone\n', 'utf8');
    fs.symlinkSync(standaloneDir, skillLink, process.platform === 'win32' ? 'junction' : 'dir');

    const result5 = { errors: new Map<string, string[]>(), files: new Map<string, Set<string>>() };
    Zac(
      { home: homeDir, stateDirName: 'jay' },
      {
        workspaces: [],
        plugins: [
          {
            id: 'demo-pack@direct',
            dir: v2Dir,
            manifest: {},
            enabled: true,
            present: true,
            scope: 'global',
            agents: ['claude'],
            projects: [],
            disabledIn: new Set(),
          },
        ],
      },
      result5,
    );
    expect(result5.errors.get('demo-pack@direct')?.[0]).toContain("skill 'demo-skill' is already provided by");
    expect(fs.readFileSync(path.join(skillLink, 'SKILL.md'), 'utf8')).toBe('standalone\n');
  });

  it('rlc projects directories via Windows junctions (no trailing-slash churn) and falls back to copyFileSync on file EPERM', () => {
    const src = patchedBundleSrc || fs.readFileSync(vendorServerPath, 'utf8');
    const sandboxRoot = makeTmpDir('kitsune-rlc-win-');
    const cacheDir = path.join(sandboxRoot, 'cache-v1');
    const cacheDirV2 = path.join(sandboxRoot, 'cache-v2');
    const shadowDir = path.join(sandboxRoot, 'shadow');

    const cmdsV1 = path.join(cacheDir, 'commands');
    const cmdsV2 = path.join(cacheDirV2, 'commands');
    const readmeSrc = path.join(cacheDir, 'README.md');
    fs.mkdirSync(cmdsV1, { recursive: true });
    fs.mkdirSync(cmdsV2, { recursive: true });
    fs.mkdirSync(shadowDir, { recursive: true });
    fs.writeFileSync(path.join(cmdsV1, 'hello.md'), '# cmd v1\n', 'utf8');
    fs.writeFileSync(path.join(cmdsV2, 'hello.md'), '# cmd v2\n', 'utf8');
    fs.writeFileSync(readmeSrc, 'readme-v1', 'utf8');

    const rlc = loadPatchedRlcHarness(src);

    // 1. Directory projection succeeds on real filesystem without EPERM.
    const shadowCmds = path.join(shadowDir, 'commands');
    rlc(shadowCmds, cmdsV1);
    expect(fs.lstatSync(shadowCmds).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(shadowCmds, 'hello.md'), 'utf8')).toBe('# cmd v1\n');

    // 2. Repeat directory call (even with trailing slash & verbatim \\?\ readlink) skips rmSync/symlinkSync.
    let dirRmCalls = 0;
    let dirSymlinkCalls = 0;
    const dirSpyFs = {
      ...fs,
      readlinkSync: (p: fs.PathLike) => {
        const raw = fs.readlinkSync(p, 'utf8');
        if (process.platform === 'win32' && /^[A-Za-z]:/.test(raw)) {
          return `\\\\?\\${raw}\\`;
        }
        return raw + path.sep;
      },
      rmSync: (...args: Parameters<typeof fs.rmSync>) => {
        dirRmCalls += 1;
        return fs.rmSync(...args);
      },
      symlinkSync: (...args: Parameters<typeof fs.symlinkSync>) => {
        dirSymlinkCalls += 1;
        return fs.symlinkSync(...args);
      },
    } as unknown as typeof fs;
    const rlcDirSpy = loadPatchedRlcHarness(src, { fsOverride: dirSpyFs });
    rlcDirSpy(shadowCmds, cmdsV1 + path.sep);
    expect(dirRmCalls).toBe(0);
    expect(dirSymlinkCalls).toBe(0);

    // 3. Replacing a dangling directory junction points cleanly to v2 without touching v2 contents.
    fs.rmSync(cmdsV1, { recursive: true, force: true });
    rlc(shadowCmds, cmdsV2);
    expect(fs.lstatSync(shadowCmds).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(shadowCmds, 'hello.md'), 'utf8')).toBe('# cmd v2\n');

    // 4. File projection on real filesystem works (even when file symlinks throw EPERM on Windows).
    const shadowReadme = path.join(shadowDir, 'README.md');
    rlc(shadowReadme, readmeSrc);
    expect(fs.readFileSync(shadowReadme, 'utf8')).toBe('readme-v1');

    // Repeat file projection after updating source (same byte length) stays clean and up-to-date.
    fs.writeFileSync(readmeSrc, 'readme-v2', 'utf8');
    rlc(shadowReadme, readmeSrc);
    expect(fs.readFileSync(shadowReadme, 'utf8')).toBe('readme-v2');

    // 5. Deterministically verify EPERM and EACCES file fallback on win32 regardless of host Dev Mode.
    for (const errCode of ['EPERM', 'EACCES'] as const) {
      let copyCalls = 0;
      const epermFs = {
        ...fs,
        symlinkSync: (target: fs.PathLike, p: fs.PathLike, type?: fs.symlink.Type | null) => {
          if (type === 'file') {
            const err = Object.assign(new Error(`${errCode}: operation not permitted`), { code: errCode });
            throw err;
          }
          return fs.symlinkSync(target, p, type);
        },
        copyFileSync: (from: fs.PathLike, to: fs.PathLike) => {
          copyCalls += 1;
          return fs.copyFileSync(from, to);
        },
      } as unknown as typeof fs;

      const rlcWinFallback = loadPatchedRlcHarness(src, { fsOverride: epermFs, platform: 'win32' });
      const destFile = path.join(shadowDir, `fallback-${errCode}.md`);
      fs.writeFileSync(readmeSrc, `first-${errCode}`, 'utf8');
      rlcWinFallback(destFile, readmeSrc);
      expect(copyCalls).toBe(1);
      expect(fs.lstatSync(destFile).isFile()).toBe(true);
      expect(fs.lstatSync(destFile).isSymbolicLink()).toBe(false);
      expect(fs.readFileSync(destFile, 'utf8')).toBe(`first-${errCode}`);

      // Repeat call on previously copied regular file replaces cleanly without error.
      fs.writeFileSync(readmeSrc, `second-${errCode}`, 'utf8');
      rlcWinFallback(destFile, readmeSrc);
      expect(copyCalls).toBe(2);
      expect(fs.readFileSync(destFile, 'utf8')).toBe(`second-${errCode}`);
    }

    // 6. On POSIX (non-win32), EPERM is rethrown rather than silently copied.
    const posixEpermFs = {
      ...fs,
      symlinkSync: () => {
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      },
    } as unknown as typeof fs;
    const rlcPosix = loadPatchedRlcHarness(src, { fsOverride: posixEpermFs, platform: 'linux' });
    expect(() => rlcPosix(path.join(shadowDir, 'posix-fail.md'), readmeSrc)).toThrow(/EPERM/);

    // 7. Removing shadowDir recursively removes junctions safely without deleting cacheDirV2 files.
    fs.rmSync(shadowDir, { recursive: true, force: true });
    expect(fs.existsSync(shadowDir)).toBe(false);
    expect(fs.readFileSync(path.join(cmdsV2, 'hello.md'), 'utf8')).toBe('# cmd v2\n');
  });
});
