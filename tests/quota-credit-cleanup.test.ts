import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { transformSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendorDir = path.join(root, 'vendor');
const rendererDir = path.join(vendorDir, 'renderer');
const purifyRendererScript = path.join(root, 'scripts', 'purify-renderer.mjs');
const backLinkRel = 'assets/back-link-CjrrYOzb.js';
const liveBackLinkPath = path.join(rendererDir, backLinkRel);
const liveTriagePath = path.join(rendererDir, 'assets/triage-pending-lCQ0IVcJ.js');

const OLD_IL =
  'h=[{value:"personal",label:e.personalWord,group:u,icon:kr.personal,disabled:!e.servable,...e.servable?{}:{meta:c("未开通","Off","未有効")}}];return e.spaceOffered&&h.push({value:"space",label:e.spaceWord,group:u,icon:kr.space,disabled:!e.spaceAllowed,...e.spaceAllowed?{}:{meta:c("未开启","Off","オフ")}}),';
const NEW_IL =
  'h=[];return e.servable&&h.push({value:"personal",label:e.personalWord,group:u,icon:kr.personal}),e.spaceOffered&&e.spaceAllowed&&h.push({value:"space",label:e.spaceWord,group:u,icon:kr.space}),';

const OLD_IRE =
  'leading:kr[o.value],menuMinWidth:184,collapseWhenSingle:!1,ariaLabel:s?"额度来源":r?"支払い元":"Paying with"})';
const NEW_IRE =
  'leading:kr[o.value],menuMinWidth:184,placeholder:hy(n,o.value),collapseWhenSingle:i.length<=1&&i[0]?.value!=="key-add",ariaLabel:s?"额度来源":r?"支払い元":"Paying with"})';

const OLD_KNE =
  'l=[{value:"personal",group:r,word:e.personalWord,label:i(e.personalWord),icon:kr.personal,disabled:!e.servable,...e.servable?{}:{hint:s?"未开通":a?"未有効":"Off"}}];return e.spaceOffered&&l.push({value:"space",group:r,word:e.spaceWord,label:i(e.spaceWord),icon:kr.space,disabled:!e.spaceAllowed,...e.spaceAllowed?{}:{hint:s?"未开启":a?"オフ":"Off"}}),';
const NEW_KNE =
  'l=[];return e.servable&&l.push({value:"personal",group:r,word:e.personalWord,label:i(e.personalWord),icon:kr.personal}),e.spaceOffered&&e.spaceAllowed&&l.push({value:"space",group:r,word:e.spaceWord,label:i(e.spaceWord),icon:kr.space}),';

const OLD_QNE =
  'options:h,align:"end",menuMinWidth:184,collapseWhenSingle:!1,ariaLabel:`${Nt(e).label} · ${o?"额度来源":i?"支払い元":"Paying with"}`,onChange:v=>{v==="key-add"?n.keyAdd?.():n.choose(e,v,"card-agent")}';
const NEW_QNE =
  'options:h,align:"end",menuMinWidth:184,placeholder:s5(n,l.value,r),collapseWhenSingle:h.length<=1&&h[0]?.value!=="key-add",ariaLabel:`${Nt(e).label} · ${o?"额度来源":i?"支払い元":"Paying with"}`,onChange:v=>{v==="key-add"?n.keyAdd?.():n.choose(e,v,"card-agent")}';

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function findBalancedEnd(str: string, openIdx: number, openCh: string, closeCh: string): number {
  let depth = 0;
  let inStr: string | null = null;
  let esc = false;
  for (let i = openIdx; i < str.length; i += 1) {
    const ch = str[i];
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
  return -1;
}

function extractFunction(src: string, name: string): string {
  const sig = `function ${name}(`;
  const start = src.indexOf(sig);
  expect(start, `missing function ${name}`).toBeGreaterThan(-1);
  const parenClose = findBalancedEnd(src, start + sig.length - 1, '(', ')');
  expect(parenClose, `unbalanced params for ${name}`).toBeGreaterThan(-1);
  const braceOpen = src.indexOf('{', parenClose + 1);
  const braceClose = findBalancedEnd(src, braceOpen, '{', '}');
  expect(braceClose, `unbalanced body for ${name}`).toBeGreaterThan(-1);
  return src.slice(start, braceClose + 1);
}

function createSandbox(): string {
  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-quota-cleanup-sandbox-'));
  fs.cpSync(rendererDir, path.join(sandboxDir, 'renderer'), { recursive: true });
  const manifestSrc = path.join(vendorDir, 'manifest.json');
  if (fs.existsSync(manifestSrc)) {
    fs.copyFileSync(manifestSrc, path.join(sandboxDir, 'manifest.json'));
  }

  // Ensure Pass 1 always exercises applying our 4 patches even after live vendor/ is updated.
  const sandboxBackLink = path.join(sandboxDir, 'renderer', backLinkRel);
  let src = fs.readFileSync(sandboxBackLink, 'utf8');
  for (const [oldStr, newStr, label] of [
    [OLD_IL, NEW_IL, 'IL'],
    [OLD_IRE, NEW_IRE, 'iRe'],
    [OLD_KNE, NEW_KNE, 'KNe'],
    [OLD_QNE, NEW_QNE, 'qNe'],
  ] as const) {
    if (src.includes(newStr)) {
      src = src.replace(newStr, oldStr);
    } else if (!src.includes(oldStr)) {
      throw new Error(`Could not locate ${label} anchor in sandbox back-link bundle`);
    }
  }
  fs.writeFileSync(sandboxBackLink, src, 'utf8');
  return sandboxDir;
}

function runPurifyRenderer(sandboxDir: string) {
  return spawnSync(process.execPath, [purifyRendererScript], {
    cwd: root,
    env: { ...process.env, KITSUNE_VENDOR_DIR: sandboxDir },
    encoding: 'utf8',
    windowsHide: true,
  });
}

describe('agents quota/credit dead cloud option cleanup', () => {
  let sandboxDir = '';
  let liveBackLinkHashBefore = '';
  let patchedBackLink = '';
  let pass1Stdout = '';
  let pass2Stdout = '';

  beforeAll(() => {
    expect(fs.existsSync(liveBackLinkPath)).toBe(true);
    liveBackLinkHashBefore = sha256File(liveBackLinkPath);
    sandboxDir = createSandbox();

    const pass1 = runPurifyRenderer(sandboxDir);
    expect(pass1.status, pass1.stderr || pass1.stdout).toBe(0);
    pass1Stdout = pass1.stdout;

    const sandboxBackLink = path.join(sandboxDir, 'renderer', backLinkRel);
    patchedBackLink = fs.readFileSync(sandboxBackLink, 'utf8');

    const pass2 = runPurifyRenderer(sandboxDir);
    expect(pass2.status, pass2.stderr || pass2.stdout).toBe(0);
    pass2Stdout = pass2.stdout;
  });

  afterAll(() => {
    if (sandboxDir) {
      fs.rmSync(sandboxDir, { recursive: true, force: true });
    }
    expect(sha256File(liveBackLinkPath)).toBe(liveBackLinkHashBefore);
  });

  it('patches cleanly on Pass 1, stays 100% idempotent on Pass 2, passes esbuild syntax check, and updates manifests', () => {
    expect(pass1Stdout).toContain('patched assets/back-link-CjrrYOzb.js');
    expect(pass2Stdout).toContain('filesChanged=0, applied=0');

    expect(patchedBackLink).toContain(NEW_IL);
    expect(patchedBackLink).toContain(NEW_IRE);
    expect(patchedBackLink).toContain(NEW_KNE);
    expect(patchedBackLink).toContain(NEW_QNE);

    expect(patchedBackLink).not.toContain(OLD_IL);
    expect(patchedBackLink).not.toContain(OLD_IRE);
    expect(patchedBackLink).not.toContain(OLD_KNE);
    expect(patchedBackLink).not.toContain(OLD_QNE);

    const parsed = transformSync(patchedBackLink, { loader: 'js', format: 'esm' });
    expect(parsed.code.length).toBeGreaterThan(0);

    const sandboxBackLink = path.join(sandboxDir, 'renderer', backLinkRel);
    const expectedHash = sha256File(sandboxBackLink);
    const expectedSize = fs.statSync(sandboxBackLink).size;

    const integrityPath = path.join(sandboxDir, 'renderer', 'integrity.json');
    if (fs.existsSync(integrityPath)) {
      const integrity = JSON.parse(fs.readFileSync(integrityPath, 'utf8')) as {
        files: Record<string, { size: number; sha256: string }>;
      };
      expect(integrity.files[backLinkRel]).toEqual({ size: expectedSize, sha256: expectedHash });
    }

    const manifestPath = path.join(sandboxDir, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
        files: Array<{ file: string; bytes: number; sha256: string }>;
      };
      const entry = manifest.files.find((f) => f.file === `renderer/${backLinkRel}`);
      expect(entry?.sha256).toBe(expectedHash);
      expect(entry?.bytes).toBe(expectedSize);
    }
  });

  it('executes patched IL and KNe with exact local/cloud gating rules', () => {
    const ilCode = extractFunction(patchedBackLink, 'IL');
    const kneCode = extractFunction(patchedBackLink, 'KNe');
    expect(ilCode).not.toContain('未开通');
    expect(ilCode).not.toContain('未开启');
    expect(kneCode).not.toContain('未开通');
    expect(kneCode).not.toContain('未开启');

    let locale = 'zh-CN';
    const ctx = vm.createContext({
      oe: { getState: () => ({ locale }) },
      kr: { personal: 'I_PERSONAL', space: 'I_SPACE', local: 'I_LOCAL', key: 'I_KEY' },
      PX: () => true,
    });
    vm.runInContext(`${ilCode}\n${kneCode}\nthis.IL = IL; this.KNe = KNe;`, ctx);
    const IL = ctx.IL as (e: Record<string, unknown>, n: string, s: boolean, a?: Record<string, unknown>) => Array<Record<string, unknown>>;
    const KNe = ctx.KNe as (e: Record<string, unknown>, n: string | boolean) => Array<Record<string, unknown>>;

    const makeSpend = (overrides: Record<string, unknown> = {}, keyCount = 0) => ({
      relay: { credentiallessAgents: [], localLegBlocked: [] },
      personalWord: '个人额度',
      spaceWord: '空间额度',
      ownWord: '本机账号',
      keyWord: 'API key',
      servable: false,
      spaceOffered: false,
      spaceAllowed: false,
      canPickOwn: false,
      fenced: false,
      noKeys: false,
      keyAdd: () => {},
      keyModels: () => Array.from({ length: keyCount }, (_, i) => `m${i}`),
      ...overrides,
    });

    // 1. Local mode, key-bound agent -> ONLY [key]
    const onlyKey = IL(makeSpend({ servable: false, spaceOffered: false }, 1), 'claude', true);
    expect(onlyKey.map((o) => o.value)).toEqual(['key']);
    expect(JSON.stringify(onlyKey)).not.toMatch(/Kitsune 额度|个人额度|未开通|未开启/);

    // 2. Local mode, spaceOffered true but spaceAllowed false, canPickOwn true, keys: 1 -> ONLY [local, key]
    const localAndKey = IL(
      makeSpend({ servable: false, spaceOffered: true, spaceAllowed: false, canPickOwn: true }, 1),
      'claude',
      true,
    );
    expect(localAndKey.map((o) => o.value)).toEqual(['local', 'key']);
    expect(JSON.stringify(localAndKey)).not.toMatch(/Kitsune 额度|个人额度|空间额度|未开通|未开启/);

    // 3. Upstream/cloud mode enabled -> still includes personal and space
    const cloudAll = IL(
      makeSpend({ servable: true, spaceOffered: true, spaceAllowed: true, canPickOwn: true }, 1),
      'claude',
      true,
    );
    expect(cloudAll.map((o) => o.value)).toEqual(['personal', 'space', 'local', 'key']);
    expect(cloudAll.find((o) => o.value === 'personal')?.disabled).toBeUndefined();
    expect(cloudAll.find((o) => o.value === 'space')?.disabled).toBeUndefined();

    // 4. Zero keys with keyAdd CTA -> still includes key-add
    const keyAddOnly = IL(
      makeSpend({ servable: false, spaceOffered: false, noKeys: true }, 0),
      'claude',
      true,
    );
    expect(keyAddOnly.map((o) => o.value)).toEqual(['key-add']);

    // Also verify en/ja locales drop dead personal/space rows cleanly
    locale = 'ja';
    expect(IL(makeSpend({ servable: false, spaceOffered: true, spaceAllowed: false }, 1), 'claude', false).map((o) => o.value)).toEqual(['key']);
    locale = 'en';
    expect(IL(makeSpend({ servable: false, spaceOffered: true, spaceAllowed: false }, 1), 'claude', false).map((o) => o.value)).toEqual(['key']);

    // KNe bulk menu checks
    expect(KNe(makeSpend({ servable: false, spaceOffered: false, canPickOwn: false }), 'zh-CN')).toEqual([]);
    const bulkLocalOnly = KNe(
      makeSpend({ servable: false, spaceOffered: true, spaceAllowed: false, canPickOwn: true }),
      'zh-CN',
    );
    expect(bulkLocalOnly.map((o) => o.value)).toEqual(['local']);
    expect(JSON.stringify(bulkLocalOnly)).not.toMatch(/Kitsune 额度|个人额度|空间额度|未开通|未开启/);

    const bulkCloud = KNe(
      makeSpend({ servable: true, spaceOffered: true, spaceAllowed: true, canPickOwn: true }),
      'en',
    );
    expect(bulkCloud.map((o) => o.value)).toEqual(['personal', 'space', 'local']);
  });

  it('wires dynamic collapseWhenSingle and non-dash empty fallbacks in iRe and qNe', () => {
    const ireCode = extractFunction(patchedBackLink, 'iRe');
    const qneCode = extractFunction(patchedBackLink, 'qNe');

    expect(ireCode).toContain('placeholder:hy(n,o.value)');
    expect(ireCode).toContain('collapseWhenSingle:i.length<=1&&i[0]?.value!=="key-add"');
    expect(ireCode).not.toContain('collapseWhenSingle:!1');

    expect(qneCode).toContain('placeholder:s5(n,l.value,r)');
    expect(qneCode).toContain('collapseWhenSingle:h.length<=1&&h[0]?.value!=="key-add"');
    expect(qneCode).not.toContain('collapseWhenSingle:!1');

    const collapseFn = vm.runInNewContext(
      '(i) => i.length<=1&&i[0]?.value!=="key-add"',
    ) as (opts: Array<{ value: string }>) => boolean;
    expect(collapseFn([])).toBe(true);
    expect(collapseFn([{ value: 'key' }])).toBe(true);
    expect(collapseFn([{ value: 'local' }])).toBe(true);
    expect(collapseFn([{ value: 'key-add' }])).toBe(false);
    expect(collapseFn([{ value: 'local' }, { value: 'key' }])).toBe(false);

    // Confirm underlying ka select primitive collapses to static div and honors placeholder fallback
    const triage = fs.readFileSync(liveTriagePath, 'utf8');
    expect(triage).toContain('A=i||h&&t.length<=1');
    expect(triage).toContain('m??(y?.short||y?.label||a)');
  });
});
