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

function makeFixedDate(fixedNow: number): DateConstructor {
  return class FixedDate extends Date {
    constructor(...args: unknown[]) {
      if (args.length === 0) {
        super(fixedNow);
      } else {
        super(...(args as [string | number | Date]));
      }
    }
    static now(): number {
      return fixedNow;
    }
    static parse(value: string): number {
      return Date.parse(value);
    }
    static UTC(...args: Parameters<typeof Date.UTC>): number {
      return Date.UTC(...args);
    }
  } as unknown as DateConstructor;
}

function createVendorSandbox(revertQuotaPatches = false): string {
  const sandboxDir = makeTmpDir('kitsune-quota-server-sandbox-');
  for (const rel of ['package.json', 'server-main.cjs', 'server-shim.cjs', 'manifest.json']) {
    const src = path.join(vendorDir, rel);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(sandboxDir, rel));
    }
  }
  if (revertQuotaPatches) {
    const srvPath = path.join(sandboxDir, 'server-main.cjs');
    let src = fs.readFileSync(srvPath, 'utf8');
    const replacements: Array<[string, string]> = [
      [
        'h9s=["reset_time","resetTime","reset_at","resetAt","resets_at","resetsAt"],Mec=["reset_in_seconds","resetInSeconds"]',
        'h9s=["reset_time","resetTime","reset_at","resetAt"],Mec=["reset_in_seconds","resetInSeconds"]',
      ],
      [
        'function Oec(a10){if(!a10||typeof a10!="object")return null;let _toIso=_ms=>{if(!Number["isFinite"](_ms)||_ms<=0)return null;let _t=new Date(_ms)["getTime"]();return Number["isFinite"](_t)&&_t>0?new Date(_t)["toISOString"]():null};for(let _k of h9s){let _v=a10[_k];if(_v==null)continue;if(typeof _v=="number"){let _r=_toIso(_v<1e12?_v*1e3:_v);if(_r)return _r;continue}if(typeof _v=="string"){let _s=_v["trim"]();if(!_s)continue;if(/^\\d+(?:\\.\\d+)?$/["test"](_s)){let _n=Number(_s),_r=_toIso(_n<1e12?_n*1e3:_n);if(_r)return _r;continue}let _r=_toIso(Date["parse"](_s));if(_r)return _r;continue}if(typeof _v=="object"){if(_v instanceof Date){let _r=_toIso(_v["getTime"]());if(_r)return _r;continue}let _rs=_v["seconds"];if(typeof _rs=="number"||(typeof _rs=="string"&&_rs["trim"]()!=="")){let _sec=Number(_rs);if(Number["isFinite"](_sec)&&_sec>0){let _rn=_v["nanos"],_nan=typeof _rn=="number"||(typeof _rn=="string"&&_rn["trim"]()!=="")?Number(_rn):0,_ms=(_sec<1e12?_sec*1e3:_sec)+(Number["isFinite"](_nan)&&_nan>0&&_nan<1e9?Math["floor"](_nan/1e6):0),_r=_toIso(_ms);if(_r)return _r}}}}return null}',
        'function Oec(a10){let b10=BIe(a10,h9s);if(b10){let d10=Date["parse"](b10);return Number["isFinite"](d10)&&d10>0?new Date(d10)["toISOString"]():null}let c10=z8e(a10,h9s);return c10==null||c10<=0?null:new Date(c10>1e11?c10:c10*1e3)["toISOString"]()}',
      ],
      [
        'D2=z8e(b10,Mec),_rs=D2!=null&&Number["isFinite"](D2)&&D2>0?D2:null,_ra=Oec(b10);if(_ra==null&&_rs!=null){let _tms=Date["now"]()+_rs*1e3,_tt=new Date(_tms)["getTime"]();if(Number["isFinite"](_tt)&&_tt>0)_ra=new Date(_tt)["toISOString"]()}else if(_rs==null&&_ra!=null){let _rms=Date["parse"](_ra);if(Number["isFinite"](_rms))_rs=Math["max"](0,Math["round"]((_rms-Date["now"]())/1e3))}return{"family":Lec(y4)??g4,"groupName":g4,"window":{"label":A10,"usedPercent":q5==null?null:100-q5,"remainingPercent":q5,"resetAt":_ra,"resetAfterSeconds":_rs,"status":v10?"disabled":q5===0?"limit_reached":null,"detail":B2["length"]?B2["join"](" \\xB7 "):null,"modelScoped":true}}}',
        'D2=z8e(b10,Mec);return{"family":Lec(y4)??g4,"groupName":g4,"window":{"label":A10,"usedPercent":q5==null?null:100-q5,"remainingPercent":q5,"resetAt":Oec(b10),"resetAfterSeconds":D2!=null&&D2>0?D2:null,"status":v10?"disabled":q5===0?"limit_reached":null,"detail":B2["length"]?B2["join"](" \\xB7 "):null,"modelScoped":true}}}',
      ],
      [
        [
          '    const resetsAt = typeof b.reset_at === "string" ? b.reset_at : null;',
          '    let resetMs = NaN;',
          '    if (typeof b.reset_at === "number" && Number.isFinite(b.reset_at) && b.reset_at > 0) {',
          '      resetMs = b.reset_at < 1e12 ? b.reset_at * 1e3 : b.reset_at;',
          '    } else if (resetsAt) {',
          '      const trimmedReset = resetsAt.trim();',
          '      if (/^\\d+(?:\\.\\d+)?$/.test(trimmedReset)) {',
          '        const n = Number(trimmedReset);',
          '        if (Number.isFinite(n) && n > 0) resetMs = n < 1e12 ? n * 1e3 : n;',
          '      } else if (trimmedReset) {',
          '        resetMs = Date.parse(trimmedReset);',
          '      }',
          '    }',
          '    const validResetMs = Number.isFinite(resetMs) && resetMs > 0 ? new Date(resetMs).getTime() : NaN;',
          '    const resetAt = Number.isFinite(validResetMs) && validResetMs > 0 ? new Date(validResetMs).toISOString() : null;',
          '    const resetAfterSeconds = resetAt !== null ? Math.max(0, Math.round((validResetMs - Date.now()) / 1e3)) : null;',
          '    windows.push({',
          '      label,',
          '      detail,',
          '      usedPercent: Math.round(pct * 10) / 10,',
          '      resetsAt,',
          '      resetAt,',
          '      resetAfterSeconds',
          '    });',
        ].join('\n'),
        [
          '    windows.push({',
          '      label,',
          '      detail,',
          '      usedPercent: Math.round(pct * 10) / 10,',
          '      resetsAt: typeof b.reset_at === "string" ? b.reset_at : null',
          '    });',
        ].join('\n'),
      ],
    ];
    for (const [patched, orig] of replacements) {
      if (src.includes(patched)) {
        src = src.replace(patched, orig);
      }
    }
    fs.writeFileSync(srvPath, src, 'utf8');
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

function loadAntigravityParsers(patchedServerSrc: string, fixedNowMs: number) {
  const z8eSrc = extractFunctionByPrefix(patchedServerSrc, 'function z8e(a10,b10)');
  const bieSrc = extractFunctionByPrefix(patchedServerSrc, 'function BIe(a10,b10)');
  const oecSrc = extractFunctionByPrefix(patchedServerSrc, 'function Oec(a10)');
  const motSrc = extractFunctionByPrefix(patchedServerSrc, 'function MOt(b10)');
  const necSrc = extractFunctionByPrefix(patchedServerSrc, 'function Nec(a10)');
  const lecSrc = extractFunctionByPrefix(patchedServerSrc, 'function Lec(a10)');
  const fecSrc = extractFunctionByPrefix(patchedServerSrc, 'function Fec(a10)');
  const uecSrc = extractFunctionByPrefix(patchedServerSrc, 'function Uec(b10,g4)');
  const qecSrc = extractFunctionByPrefix(patchedServerSrc, 'function Qec(a10)');
  const secSrc = extractFunctionByPrefix(patchedServerSrc, 'function $ec(a10)');
  const jecSrc = extractFunctionByPrefix(patchedServerSrc, 'function jec(a10)');
  const hecSrc = extractFunctionByPrefix(patchedServerSrc, 'function Hec(a10)');
  const gecSrc = extractFunctionByPrefix(patchedServerSrc, 'function Gec(a10)');

  const c8nStart = patchedServerSrc.indexOf('var Sec,Iec,Cec,Eec,xec,_ec,Tec,Rec,Pec,h9s,Mec,Bec,Dec,m9s,g9s,qec,');
  if (c8nStart === -1) throw new Error('Could not locate C8n declaration');
  const c8nOpen = patchedServerSrc.indexOf('{', c8nStart);
  const c8nEnd = findBalancedEnd(patchedServerSrc, c8nOpen, '{', '}');
  const c8nBlock = patchedServerSrc.slice(c8nStart, c8nEnd + 2); // include closing );

  const MockDate = makeFixedDate(fixedNowMs);
  const sandbox = {
    Date: MockDate,
    C: (fn: () => void) => fn,
    ES: () => undefined,
  };

  const script = [
    c8nBlock,
    'C8n();',
    z8eSrc,
    bieSrc,
    oecSrc,
    motSrc,
    necSrc,
    lecSrc,
    fecSrc,
    uecSrc,
    qecSrc,
    secSrc,
    jecSrc,
    hecSrc,
    gecSrc,
    '({ h9s, Mec, Oec, Uec, Gec, MockDate: Date })',
  ].join('\n');

  return vm.runInNewContext(script, sandbox) as {
    h9s: string[];
    Mec: string[];
    Oec: (bucket: unknown) => string | null;
    Uec: (
      bucket: Record<string, unknown>,
      groupName: string | null,
    ) => {
      family: string | null;
      groupName: string | null;
      window: {
        label: string;
        usedPercent: number | null;
        remainingPercent: number | null;
        resetAt: string | null;
        resetAfterSeconds: number | null;
        status: string | null;
        detail: string | null;
        modelScoped: boolean;
      };
    } | null;
    Gec: (payload: unknown) => Array<{
      label: string;
      usedPercent: number | null;
      remainingPercent: number | null;
      resetAt: string | null;
      resetAfterSeconds: number | null;
      pool?: string;
      detail: string | null;
    }>;
    MockDate: DateConstructor;
  };
}

function loadVibeUsageFetcher(
  patchedServerSrc: string,
  fixedNowMs: number,
  responses: Record<string, { ok: boolean; status: number; data: unknown }>,
) {
  const fmtMoneySrc = extractFunctionByPrefix(patchedServerSrc, 'function liteFmtMoney(amount, currency)');
  const fetchVibeSrc = extractFunctionByPrefix(
    patchedServerSrc,
    'async function liteFetchVibeUsage(acct, fresh = false)',
  );

  const MockDate = makeFixedDate(fixedNowMs);
  const sandbox = {
    Date: MockDate,
    AbortSignal: { timeout: () => undefined },
    liteVibeUsageCache: new Map(),
    liteReadVibeKeyForAccount: () => 'test-vibe-key',
    liteGenericAccountDir: () => '',
    require,
    we: async (url: string) => {
      const entry = responses[url] ?? { ok: false, status: 404, data: null };
      return {
        ok: entry.ok,
        status: entry.status,
        json: async () => entry.data,
      };
    },
  };

  return vm.runInNewContext(`${fmtMoneySrc}\n${fetchVibeSrc}\n(liteFetchVibeUsage)`, sandbox) as (
    acct: { id: string; kind?: string; subscriptionType?: string | null },
    fresh?: boolean,
  ) => Promise<{
    ok: boolean;
    agent: string;
    source: string;
    capturedAt: number;
    plan: string | null;
    windows: Array<{
      label: string;
      detail: string;
      usedPercent: number;
      resetsAt: string | null;
      resetAt: string | null;
      resetAfterSeconds: number | null;
    }>;
    error: string | null;
  } | null>;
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

describe('v1.2.7 backend quota reset timestamp hardening (Section 6aa)', () => {
  let sandboxPatchedSrc = '';

  it('runs purify-server.mjs cleanly in KITSUNE_VENDOR_DIR sandbox (Pass 1 patched, Pass 2 idempotent, node --check ok) without touching live vendor/', () => {
    expect(fs.existsSync(vendorServerPath)).toBe(true);
    const liveHashBefore = sha256File(vendorServerPath);

    // 1. Fresh-unpatched sandbox verifies Pass 1 transitions all 4 new anchors to "patched",
    //    updates manifest.json, passes `node --check`, and Pass 2 is 100% idempotent.
    const sandboxDir = createVendorSandbox(true);
    const sandboxServerPath = path.join(sandboxDir, 'server-main.cjs');
    const sandboxManifestPath = path.join(sandboxDir, 'manifest.json');

    const pass1 = runPurifyServerInSandbox(sandboxDir);
    expect(pass1.status, pass1.stderr || pass1.stdout).toBe(0);
    expect(pass1.stdout).toContain('"quotaAgyResetKeysH9s":"patched"');
    expect(pass1.stdout).toContain('"quotaAgyResetParserOec":"patched"');
    expect(pass1.stdout).toContain('"quotaAgyResetCrossDeriveUec":"patched"');
    expect(pass1.stdout).toContain('"quotaVibeResetNormalization":"patched"');

    const afterPass1 = fs.readFileSync(sandboxServerPath, 'utf8');
    sandboxPatchedSrc = afterPass1;

    // Syntax check patched server-main.cjs with `node --check`.
    const syntaxCheck = spawnSync(process.execPath, ['--check', sandboxServerPath], {
      encoding: 'utf8',
      windowsHide: true,
    });
    expect(syntaxCheck.status, syntaxCheck.stderr || syntaxCheck.stdout).toBe(0);

    // Verify sandbox manifest.json was updated to match the patched server-main.cjs.
    const manifestAfterPass1 = JSON.parse(fs.readFileSync(sandboxManifestPath, 'utf8')) as {
      files: Array<{ file: string; bytes: number; sha256: string }>;
    };
    const srvManifestEntry = manifestAfterPass1.files.find((e) => e.file === 'server-main.cjs');
    expect(srvManifestEntry).toBeDefined();
    expect(srvManifestEntry?.sha256).toBe(sha256File(sandboxServerPath));
    expect(srvManifestEntry?.bytes).toBe(fs.statSync(sandboxServerPath).size);

    // Pass 2 must be strictly idempotent (zero changes, all already-patched).
    const manifestRawPass1 = fs.readFileSync(sandboxManifestPath, 'utf8');
    const pass2 = runPurifyServerInSandbox(sandboxDir);
    expect(pass2.status, pass2.stderr || pass2.stdout).toBe(0);
    expect(pass2.stdout).toContain('vendor/server-main.cjs: already clean');
    expect(pass2.stdout).toContain('"quotaAgyResetKeysH9s":"already-patched"');
    expect(pass2.stdout).toContain('"quotaAgyResetParserOec":"already-patched"');
    expect(pass2.stdout).toContain('"quotaAgyResetCrossDeriveUec":"already-patched"');
    expect(pass2.stdout).toContain('"quotaVibeResetNormalization":"already-patched"');
    expect(fs.readFileSync(sandboxServerPath, 'utf8')).toBe(afterPass1);
    expect(fs.readFileSync(sandboxManifestPath, 'utf8')).toBe(manifestRawPass1);

    // Confirm live vendor/server-main.cjs was NEVER mutated by the sandbox run.
    expect(sha256File(vendorServerPath)).toBe(liveHashBefore);
  });

  it('registers all quota reset normalization guards in scripts/build-portable-win.mjs', () => {
    const check = spawnSync(process.execPath, ['--check', buildPortableScript], {
      encoding: 'utf8',
      windowsHide: true,
    });
    expect(check.status, check.stderr || check.stdout).toBe(0);

    const buildSrc = fs.readFileSync(buildPortableScript, 'utf8');
    expect(buildSrc).toContain('Antigravity quota reset keys & parser (h9s/Oec)');
    expect(buildSrc).toContain('Antigravity quota reset parser (Oec)');
    expect(buildSrc).toContain('Antigravity quota reset cross-derivation (Uec)');
    expect(buildSrc).toContain('Mistral Vibe quota resetAt & resetAfterSeconds normalization (liteFetchVibeUsage)');
  });

  it('Antigravity Oec + Uec parse ISO, numeric string (s/ms), number (s/ms), protobuf Timestamp, resets_at/resetsAt, and cross-derive resetAt <-> resetAfterSeconds', () => {
    expect(sandboxPatchedSrc.length).toBeGreaterThan(0);

    // Fixed "now": 2026-12-15T20:26:40.000Z (epoch seconds = 1797366400; 3600s before 1797370000)
    const fixedNowMs = 1_797_366_400_000;
    const targetSec = 1_797_370_000;
    const targetMs = targetSec * 1000;
    const targetIso = new Date(targetMs).toISOString(); // "2026-12-15T21:26:40.000Z"

    const { h9s, Oec, Uec, Gec, MockDate } = loadAntigravityParsers(sandboxPatchedSrc, fixedNowMs);

    // Verify h9s contains all 6 reset timestamp aliases
    expect(h9s).toEqual(['reset_time', 'resetTime', 'reset_at', 'resetAt', 'resets_at', 'resetsAt']);

    // 1) ISO reset_time -> populates BOTH resetAt and resetAfterSeconds
    const isoRes = Uec(
      { bucket_id: 'gemini-5h', remaining_fraction: 0.75, reset_time: '2026-12-15T21:26:40Z' },
      'Gemini',
    );
    expect(isoRes?.window.resetAt).toBe(targetIso);
    expect(isoRes?.window.resetAfterSeconds).toBe(3600);

    // Timezone offset ISO string -> normalized to UTC ISO + accurate seconds
    const tzRes = Uec(
      { bucket_id: 'gemini-5h', remaining_fraction: 0.75, reset_time: '2026-12-16T05:26:40+08:00' },
      'Gemini',
    );
    expect(tzRes?.window.resetAt).toBe(targetIso);
    expect(tzRes?.window.resetAfterSeconds).toBe(3600);

    // 2) Numeric string epoch seconds ("1797370000") and epoch ms ("1797370000000") -> BOTH fields populated
    const numStrSecRes = Uec(
      { bucket_id: 'gemini-7d', remaining_fraction: 0.6, reset_time: String(targetSec) },
      'Gemini',
    );
    expect(numStrSecRes?.window.resetAt).toBe(targetIso);
    expect(numStrSecRes?.window.resetAfterSeconds).toBe(3600);

    const numStrMsRes = Uec(
      { bucket_id: 'gemini-7d', remaining_fraction: 0.6, reset_time: String(targetMs) },
      'Gemini',
    );
    expect(numStrMsRes?.window.resetAt).toBe(targetIso);
    expect(numStrMsRes?.window.resetAfterSeconds).toBe(3600);

    // Finite numeric epoch seconds and epoch ms
    const numSecRes = Uec(
      { bucket_id: 'gemini-7d', remaining_fraction: 0.6, resetTime: targetSec },
      'Gemini',
    );
    expect(numSecRes?.window.resetAt).toBe(targetIso);
    expect(numSecRes?.window.resetAfterSeconds).toBe(3600);

    const numMsRes = Uec(
      { bucket_id: 'gemini-7d', remaining_fraction: 0.6, resetTime: targetMs },
      'Gemini',
    );
    expect(numMsRes?.window.resetAt).toBe(targetIso);
    expect(numMsRes?.window.resetAfterSeconds).toBe(3600);

    // 3) Protobuf Timestamp { seconds } and { seconds (string), nanos } -> BOTH fields populated
    const pbSecRes = Uec(
      { bucket_id: '3p-5h', remaining_fraction: 0.5, reset_time: { seconds: targetSec } },
      'Claude / GPT',
    );
    expect(pbSecRes?.window.resetAt).toBe(targetIso);
    expect(pbSecRes?.window.resetAfterSeconds).toBe(3600);

    const pbNanosRes = Uec(
      {
        bucket_id: '3p-5h',
        remaining_fraction: 0.5,
        reset_time: { seconds: String(targetSec), nanos: 500_000_000 },
      },
      'Claude / GPT',
    );
    expect(pbNanosRes?.window.resetAt).toBe('2026-12-15T21:26:40.500Z');
    expect(pbNanosRes?.window.resetAfterSeconds).toBe(3601); // 3600.5 rounds to 3601

    // 4) reset_in_seconds only (no reset_time) -> derives BOTH resetAt and resetAfterSeconds
    const relOnlyRes = Uec(
      { bucket_id: '3p-7d', remaining_fraction: 0.4, reset_in_seconds: 3600 },
      'Claude / GPT',
    );
    expect(relOnlyRes?.window.resetAt).toBe(targetIso);
    expect(relOnlyRes?.window.resetAfterSeconds).toBe(3600);

    const relCamelRes = Uec(
      { bucket_id: '3p-7d', remaining_fraction: 0.4, resetInSeconds: 7200 },
      'Claude / GPT',
    );
    expect(relCamelRes?.window.resetAt).toBe(new Date(fixedNowMs + 7200 * 1000).toISOString());
    expect(relCamelRes?.window.resetAfterSeconds).toBe(7200);

    // 5) resets_at and resetsAt aliases -> parsed cleanly
    const resetsSnakeRes = Uec(
      { bucket_id: 'gemini-5h', remaining_fraction: 0.8, resets_at: targetIso },
      'Gemini',
    );
    expect(resetsSnakeRes?.window.resetAt).toBe(targetIso);
    expect(resetsSnakeRes?.window.resetAfterSeconds).toBe(3600);

    const resetsCamelRes = Uec(
      { bucket_id: 'gemini-5h', remaining_fraction: 0.8, resetsAt: String(targetSec) },
      'Gemini',
    );
    expect(resetsCamelRes?.window.resetAt).toBe(targetIso);
    expect(resetsCamelRes?.window.resetAfterSeconds).toBe(3600);

    // 6) Clean fallthrough when an earlier key fails to parse
    expect(Oec({ reset_time: 'not-a-date', reset_at: String(targetSec) })).toBe(targetIso);
    expect(Oec({ reset_time: '0', resetTime: { seconds: 0 }, resetsAt: targetIso })).toBe(targetIso);
    expect(Oec({ reset_time: Number.POSITIVE_INFINITY, resetAt: new MockDate(targetMs) })).toBe(targetIso);

    // 7) Both reset_time and reset_in_seconds provided -> preserves both as-is
    const bothRes = Uec(
      { bucket_id: 'gemini-5h', remaining_fraction: 0.5, reset_time: targetIso, reset_in_seconds: 1800 },
      'Gemini',
    );
    expect(bothRes?.window.resetAt).toBe(targetIso);
    expect(bothRes?.window.resetAfterSeconds).toBe(1800);

    // 8) Expired timestamp in the past -> resetAt preserved, resetAfterSeconds clamped to 0
    const pastIso = '2026-12-15T19:00:00.000Z';
    const pastRes = Uec({ bucket_id: 'gemini-5h', remaining_fraction: 0.9, reset_time: pastIso }, 'Gemini');
    expect(pastRes?.window.resetAt).toBe(pastIso);
    expect(pastRes?.window.resetAfterSeconds).toBe(0);

    // 9) Missing or invalid reset fields -> resetAt: null, resetAfterSeconds: null (never throws)
    const missingRes = Uec({ bucket_id: 'gemini-5h', remaining_fraction: 1.0 }, 'Gemini');
    expect(missingRes?.window.resetAt).toBeNull();
    expect(missingRes?.window.resetAfterSeconds).toBeNull();

    const invalidRes = Uec(
      { bucket_id: 'gemini-5h', remaining_fraction: 0.5, reset_time: 'garbage', reset_in_seconds: 0 },
      'Gemini',
    );
    expect(invalidRes?.window.resetAt).toBeNull();
    expect(invalidRes?.window.resetAfterSeconds).toBeNull();

    expect(Oec(null)).toBeNull();
    expect(Oec({ reset_time: 1e30 })).toBeNull();
    expect(Oec({ reset_time: -100 })).toBeNull();
    expect(Oec({ reset_time: { seconds: -5 } })).toBeNull();

    // 10) End-to-end Gec() 2x2 pool payload with heterogeneous reset encodings
    const windows = Gec({
      groups: [
        {
          display_name: 'Gemini models',
          buckets: [
            { bucket_id: 'gemini-5h', remaining_fraction: 0.93, reset_time: targetIso },
            { bucket_id: 'gemini-7d', remaining_fraction: 0.72, reset_time: String(targetSec + 86400) },
          ],
        },
        {
          display_name: 'Claude / GPT models',
          buckets: [
            { bucket_id: '3p-5h', remaining_fraction: 0.8, reset_time: { seconds: targetSec } },
            { bucket_id: '3p-7d', remaining_fraction: 0.65, reset_in_seconds: 172800 },
          ],
        },
      ],
    });
    expect(windows).toHaveLength(4);
    for (const w of windows) {
      expect(w.resetAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(typeof w.resetAfterSeconds).toBe('number');
      expect(w.resetAfterSeconds!).toBeGreaterThan(0);
    }
  });

  it('Vibe liteFetchVibeUsage preserves resetsAt AND emits normalized resetAt + resetAfterSeconds', async () => {
    expect(sandboxPatchedSrc.length).toBeGreaterThan(0);

    const fixedNowMs = Date.parse('2026-12-15T00:00:00.000Z');
    const sixteenDaysLater = '2026-12-31T00:00:00Z';
    const sixteenDaysLaterTz = '2026-12-31T08:00:00+08:00';
    const expectedIso = '2026-12-31T00:00:00.000Z';
    const expectedSecs = 16 * 86400;

    // 1) Standard ISO and offset-ISO reset_at on Vibe Code & Studio / API budgets
    const fetchStandard = loadVibeUsageFetcher(sandboxPatchedSrc, fixedNowMs, {
      'https://api.mistral.ai/v1/billing/budget': {
        ok: true,
        status: 200,
        data: {
          vibe_budget: {
            usage_percentage: 0.896,
            initial_budget: 300,
            currency: 'USD',
            reset_at: sixteenDaysLater,
          },
          api_budget: {
            usage_percentage: 12.5,
            initial_budget: 100,
            currency: 'EUR',
            reset_at: sixteenDaysLaterTz,
          },
        },
      },
      'https://console.mistral.ai/api/vibe/whoami': {
        ok: true,
        status: 200,
        data: { plan_name: 'Vibe Pro' },
      },
    });

    const usage = await fetchStandard({ id: 'vibe-acct-1', kind: 'token' }, true);
    expect(usage?.ok).toBe(true);
    expect(usage?.plan).toBe('Vibe Pro');
    expect(usage?.windows).toHaveLength(2);

    expect(usage?.windows[0]).toEqual({
      label: 'Vibe Code',
      detail: '$2.69 / $300.00',
      usedPercent: 0.9,
      resetsAt: sixteenDaysLater,
      resetAt: expectedIso,
      resetAfterSeconds: expectedSecs,
    });
    expect(usage?.windows[1]).toEqual({
      label: 'Studio / API',
      detail: '€12.50 / €100.00',
      usedPercent: 12.5,
      resetsAt: sixteenDaysLaterTz,
      resetAt: expectedIso,
      resetAfterSeconds: expectedSecs,
    });

    // 2) Numeric epoch reset_at, past timestamp, and missing/invalid reset_at edge cases
    const epochSec = Math.floor((fixedNowMs + 7200 * 1000) / 1000);
    const fetchEdge = loadVibeUsageFetcher(sandboxPatchedSrc, fixedNowMs, {
      'https://api.mistral.ai/v1/billing/budget': {
        ok: true,
        status: 200,
        data: {
          vibe_budget: {
            usage_percentage: 10,
            initial_budget: 50,
            currency: 'USD',
            reset_at: String(epochSec),
          },
          api_budget: {
            usage_percentage: 20,
            initial_budget: 50,
            currency: 'USD',
            reset_at: '2026-12-01T00:00:00Z',
          },
        },
      },
      'https://console.mistral.ai/api/vibe/whoami': {
        ok: false,
        status: 500,
        data: null,
      },
    });

    const edgeUsage = await fetchEdge({ id: 'vibe-acct-2', kind: 'token' }, true);
    expect(edgeUsage?.windows[0]).toMatchObject({
      label: 'Vibe Code',
      resetsAt: String(epochSec),
      resetAt: new Date(epochSec * 1000).toISOString(),
      resetAfterSeconds: 7200,
    });
    expect(edgeUsage?.windows[1]).toMatchObject({
      label: 'Studio / API',
      resetsAt: '2026-12-01T00:00:00Z',
      resetAt: '2026-12-01T00:00:00.000Z',
      resetAfterSeconds: 0,
    });

    // 3) Invalid / missing reset_at -> resetAt: null, resetAfterSeconds: null
    const fetchMissing = loadVibeUsageFetcher(sandboxPatchedSrc, fixedNowMs, {
      'https://api.mistral.ai/v1/billing/budget': {
        ok: true,
        status: 200,
        data: {
          vibe_budget: {
            usage_percentage: 0,
            initial_budget: 50,
            currency: 'USD',
            reset_at: 'not-a-timestamp',
          },
          api_budget: {
            usage_percentage: 0,
            initial_budget: 50,
            currency: 'USD',
          },
        },
      },
      'https://console.mistral.ai/api/vibe/whoami': {
        ok: false,
        status: 500,
        data: null,
      },
    });

    const missingUsage = await fetchMissing({ id: 'vibe-acct-3', kind: 'token' }, true);
    expect(missingUsage?.windows[0]).toMatchObject({
      resetsAt: 'not-a-timestamp',
      resetAt: null,
      resetAfterSeconds: null,
    });
    expect(missingUsage?.windows[1]).toMatchObject({
      resetsAt: null,
      resetAt: null,
      resetAfterSeconds: null,
    });
  });
});
