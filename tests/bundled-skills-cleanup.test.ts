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
const vendorServerPath = path.join(vendorDir, 'server-main.cjs');

const OLD_BUNDLED_FN = 'function _1n(){return me()["bundledSkills"]!==false}';
const PATCHED_BUNDLED_FN = 'function _1n(){return me()["bundledSkills"]===true}';

const tempDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function createVendorSandbox(revertBundledSkillsPatch: boolean): string {
  const sandboxDir = makeTmpDir('kitsune-bundled-skills-sandbox-');
  for (const rel of ['package.json', 'server-main.cjs', 'server-shim.cjs', 'manifest.json']) {
    const src = path.join(vendorDir, rel);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(sandboxDir, rel));
    }
  }
  if (revertBundledSkillsPatch) {
    const srvPath = path.join(sandboxDir, 'server-main.cjs');
    const src = fs.readFileSync(srvPath, 'utf8');
    if (src.includes(PATCHED_BUNDLED_FN)) {
      fs.writeFileSync(srvPath, src.replace(PATCHED_BUNDLED_FN, OLD_BUNDLED_FN), 'utf8');
    } else if (!src.includes(OLD_BUNDLED_FN)) {
      throw new Error('Could not locate _1n() bundledSkills function in vendor/server-main.cjs');
    }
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

describe('bundled skills opt-in patch (_1n)', () => {
  let sandboxPatchedSrc = '';

  it('patches _1n() in a temp KITSUNE_VENDOR_DIR sandbox (Pass 1 patched, Pass 2 idempotent, node --check ok) without touching live vendor/', () => {
    expect(fs.existsSync(vendorServerPath)).toBe(true);
    const liveHashBefore = sha256File(vendorServerPath);

    const sandboxDir = createVendorSandbox(true);
    const sandboxServerPath = path.join(sandboxDir, 'server-main.cjs');
    const sandboxManifestPath = path.join(sandboxDir, 'manifest.json');

    const pass1 = runPurifyServerInSandbox(sandboxDir);
    expect(pass1.status, pass1.stderr || pass1.stdout).toBe(0);
    expect(pass1.stdout).toContain('"bundledSkillsOptIn":"patched"');

    const afterPass1 = fs.readFileSync(sandboxServerPath, 'utf8');
    sandboxPatchedSrc = afterPass1;
    expect(afterPass1).toContain(PATCHED_BUNDLED_FN);
    expect(afterPass1).not.toContain(OLD_BUNDLED_FN);

    const syntaxCheck = spawnSync(process.execPath, ['--check', sandboxServerPath], {
      encoding: 'utf8',
      windowsHide: true,
    });
    expect(syntaxCheck.status, syntaxCheck.stderr || syntaxCheck.stdout).toBe(0);

    const manifestAfterPass1 = JSON.parse(fs.readFileSync(sandboxManifestPath, 'utf8')) as {
      files: Array<{ file: string; bytes: number; sha256: string }>;
    };
    const srvEntry = manifestAfterPass1.files.find((e) => e.file === 'server-main.cjs');
    expect(srvEntry).toBeDefined();
    expect(srvEntry?.sha256).toBe(sha256File(sandboxServerPath));
    expect(srvEntry?.bytes).toBe(fs.statSync(sandboxServerPath).size);

    const manifestRawPass1 = fs.readFileSync(sandboxManifestPath, 'utf8');
    const pass2 = runPurifyServerInSandbox(sandboxDir);
    expect(pass2.status, pass2.stderr || pass2.stdout).toBe(0);
    expect(pass2.stdout).toContain('vendor/server-main.cjs: already clean');
    expect(pass2.stdout).toContain('"bundledSkillsOptIn":"already-patched"');
    expect(fs.readFileSync(sandboxServerPath, 'utf8')).toBe(afterPass1);
    expect(fs.readFileSync(sandboxManifestPath, 'utf8')).toBe(manifestRawPass1);

    expect(sha256File(vendorServerPath)).toBe(liveHashBefore);
  });

  it('evaluates patched _1n() as false unless bundledSkills === true and keeps eii cleanup wired', () => {
    expect(sandboxPatchedSrc.length).toBeGreaterThan(0);

    const idx = sandboxPatchedSrc.indexOf(PATCHED_BUNDLED_FN);
    expect(idx).toBeGreaterThan(-1);
    const fnSrc = sandboxPatchedSrc.slice(idx, idx + PATCHED_BUNDLED_FN.length);

    const evalBundled = (settings: Record<string, unknown>) =>
      vm.runInNewContext(`${fnSrc}; _1n()`, { me: () => settings }) as boolean;

    expect(evalBundled({})).toBe(false);
    expect(evalBundled({ bundledSkills: undefined })).toBe(false);
    expect(evalBundled({ bundledSkills: false })).toBe(false);
    expect(evalBundled({ bundledSkills: null })).toBe(false);
    expect(evalBundled({ bundledSkills: 'true' })).toBe(false);
    expect(evalBundled({ bundledSkills: 1 })).toBe(false);
    expect(evalBundled({ bundledSkills: true })).toBe(true);

    expect(sandboxPatchedSrc).toContain(
      '["ensureBundledSkills"](){try{eii(this["loom"]["skills"]["canonicalDir"]("global"),{"install":_1n()})}catch{}}',
    );
    expect(sandboxPatchedSrc).toContain(
      'if(!d10){for(let h10 of Vsi)Jsi(b10,h10["name"]);return f10}',
    );
  });

  it('guards _1n() in scripts/build-portable-win.mjs and passes node --check', () => {
    const check = spawnSync(process.execPath, ['--check', buildPortableScript], {
      encoding: 'utf8',
      windowsHide: true,
    });
    expect(check.status, check.stderr || check.stdout).toBe(0);

    const buildSrc = fs.readFileSync(buildPortableScript, 'utf8');
    expect(buildSrc).toContain('bundled skills opt-in guard (_1n)');
    expect(buildSrc).toContain(PATCHED_BUNDLED_FN);
  });
});
