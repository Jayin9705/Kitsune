import { transformSync } from 'esbuild';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const patchUiPath = path.join(root, 'scripts', 'patch-ui.mjs');
const liveVendorDir = path.join(root, 'vendor');
const liveRendererDir = path.join(liveVendorDir, 'renderer');

interface QuotaResetInfo {
  expired: boolean;
  resetMs: number;
  shortClock: string;
  fullClock: string;
  fullDt: string;
  shortRel: string;
  fullRel: string;
  budgetText: string;
  tooltip: string;
}

interface AcctQuotaResetHelpers {
  kitsuneAcctUsageTs: WeakMap<object, number>;
  kitsuneParseQuotaTs: (val: unknown) => number;
  kitsuneResolveQuotaResetMs: (
    wItem: Record<string, unknown> | null | undefined,
    usage?: Record<string, unknown> | null,
    fallbackMap?: WeakMap<object, number>,
  ) => number;
  kitsuneFmtQuotaReset: (
    resetMs: number,
    nowMs: number,
    locale?: string,
    opts?: Record<string, unknown>,
  ) => QuotaResetInfo | null;
  kitsuneGetQuotaResetInfo: (
    wItem: Record<string, unknown> | null | undefined,
    usage: Record<string, unknown> | null | undefined,
    nowMs: number,
    locale?: string,
    opts?: { fallbackMap?: WeakMap<object, number> },
  ) => QuotaResetInfo | null;
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function copyFileIfExists(src: string, dst: string): void {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function loadInjectedAcctQuotaHelpersFromSource(sourceCode: string): AcctQuotaResetHelpers {
  const start = sourceCode.indexOf('/*kitsune-acct-quota-reset-v1*/');
  const end = sourceCode.indexOf('\nfunction LiteAccountsHub(', start);
  if (start === -1 || end === -1) {
    throw new Error('Could not locate injected /*kitsune-acct-quota-reset-v1*/ helper block');
  }
  const helperCode = sourceCode.slice(start, end);
  const sandbox: Record<string, unknown> = {};
  vm.runInNewContext(
    `${helperCode};__exports={kitsuneAcctUsageTs,kitsuneParseQuotaTs,kitsuneResolveQuotaResetMs,kitsuneFmtQuotaReset,kitsuneGetQuotaResetInfo};`,
    sandbox,
  );
  return sandbox.__exports as AcctQuotaResetHelpers;
}

function loadAcctQuotaHelpersFromPatchScript(): AcctQuotaResetHelpers {
  const scriptSrc = fs.readFileSync(patchUiPath, 'utf8');
  const start = scriptSrc.indexOf('const ACCT_QUOTA_RESET_HELPERS = [');
  const end = scriptSrc.indexOf("].join('');", start);
  if (start === -1 || end === -1) {
    throw new Error('Could not locate ACCT_QUOTA_RESET_HELPERS array in scripts/patch-ui.mjs');
  }
  const arrayExpr = scriptSrc.slice(start + 'const ACCT_QUOTA_RESET_HELPERS = '.length, end + "].join('')".length);
  const helperCode = vm.runInNewContext(arrayExpr) as string;
  const sandbox: Record<string, unknown> = {};
  vm.runInNewContext(
    `${helperCode};__exports={kitsuneAcctUsageTs,kitsuneParseQuotaTs,kitsuneResolveQuotaResetMs,kitsuneFmtQuotaReset,kitsuneGetQuotaResetInfo};`,
    sandbox,
  );
  return sandbox.__exports as AcctQuotaResetHelpers;
}

function loadComposerParseResetTs(): (v: unknown) => number {
  const scriptSrc = fs.readFileSync(patchUiPath, 'utf8');
  const start = scriptSrc.indexOf('const INJECTED_HELPERS = [');
  const end = scriptSrc.indexOf("].join('');", start);
  if (start === -1 || end === -1) {
    throw new Error('Could not locate INJECTED_HELPERS array in scripts/patch-ui.mjs');
  }
  const arrayExpr = scriptSrc.slice(start + 'const INJECTED_HELPERS = '.length, end + "].join('')".length);
  const injectedCode = vm.runInNewContext(arrayExpr) as string;
  const cut = injectedCode.indexOf('function kitsuneBoltIcon(');
  if (cut === -1) {
    throw new Error('Could not locate kitsuneBoltIcon boundary in INJECTED_HELPERS');
  }
  const pureCode = injectedCode.slice(0, cut);
  const sandbox: Record<string, unknown> = {};
  vm.runInNewContext(`${pureCode};__exports={kitsuneParseResetTs};`, sandbox);
  return (sandbox.__exports as { kitsuneParseResetTs: (v: unknown) => number }).kitsuneParseResetTs;
}

describe('v1.2.7 Account Management 5h/7d quota reset helper unit tests', () => {
  const h = loadAcctQuotaHelpersFromPatchScript();

  it('parses ISO resetAt, plural resetsAt, snake_case/camelCase aliases, epoch s/ms, numeric strings, and protobuf {seconds}', () => {
    const target = new Date(2026, 11, 18, 14, 0, 0);
    const targetMs = target.getTime();
    const targetSec = Math.floor(targetMs / 1000);

    // Standard ISO resetAt (Antigravity / Codex / Claude / Kimi / Zcode / Grok)
    expect(h.kitsuneResolveQuotaResetMs({ resetAt: target.toISOString() }, null)).toBe(targetMs);
    // Plural resetsAt (Mistral Vibe)
    expect(h.kitsuneResolveQuotaResetMs({ resetsAt: target.toISOString() }, null)).toBe(targetMs);
    // Other aliases
    expect(h.kitsuneResolveQuotaResetMs({ reset_at: target.toISOString() }, null)).toBe(targetMs);
    expect(h.kitsuneResolveQuotaResetMs({ resets_at: target.toISOString() }, null)).toBe(targetMs);
    expect(h.kitsuneResolveQuotaResetMs({ resetTime: target.toISOString() }, null)).toBe(targetMs);
    expect(h.kitsuneResolveQuotaResetMs({ reset_time: target.toISOString() }, null)).toBe(targetMs);

    // Numeric epoch seconds vs epoch ms
    expect(h.kitsuneResolveQuotaResetMs({ resetAt: targetSec }, null)).toBe(targetSec * 1000);
    expect(h.kitsuneResolveQuotaResetMs({ resetAt: targetMs }, null)).toBe(targetMs);

    // Numeric string timestamps (seconds & ms)
    expect(h.kitsuneResolveQuotaResetMs({ reset_time: String(targetSec) }, null)).toBe(targetSec * 1000);
    expect(h.kitsuneResolveQuotaResetMs({ reset_time: String(targetMs) }, null)).toBe(targetMs);

    // Protobuf Timestamp objects ({ seconds, nanos })
    expect(h.kitsuneResolveQuotaResetMs({ reset_time: { seconds: targetSec } }, null)).toBe(targetSec * 1000);
    expect(h.kitsuneResolveQuotaResetMs({ reset_time: { seconds: String(targetSec), nanos: 250_000_000 } }, null)).toBe(
      targetSec * 1000 + 250,
    );

    // Falls through invalid resetAt to valid resetsAt
    expect(h.kitsuneResolveQuotaResetMs({ resetAt: 'not-a-date', resetsAt: target.toISOString() }, null)).toBe(targetMs);

    // Missing or invalid fields -> NaN / null
    expect(Number.isNaN(h.kitsuneResolveQuotaResetMs({ label: '5h', usedPercent: 0 }, null))).toBe(true);
    expect(Number.isNaN(h.kitsuneResolveQuotaResetMs({ resetAt: null, resetAfterSeconds: 0 }, null))).toBe(true);
    expect(Number.isNaN(h.kitsuneResolveQuotaResetMs(null, null))).toBe(true);
    expect(h.kitsuneGetQuotaResetInfo({ label: '5h', usedPercent: 0 }, null, Date.now(), 'zh-CN')).toBeNull();
  });

  it('anchors resetAfterSeconds against ISO capturedAt, numeric epoch ms capturedAt, and WeakMap fallback without drift', () => {
    const capIso = '2026-12-15T10:00:00.000Z';
    const capMs = Date.parse(capIso);

    // ISO capturedAt (Antigravity/Codex/Claude)
    expect(
      h.kitsuneResolveQuotaResetMs({ resetAfterSeconds: 3600 }, { capturedAt: capIso }),
    ).toBe(capMs + 3600 * 1000);

    // Numeric epoch ms capturedAt (Vibe)
    expect(
      h.kitsuneResolveQuotaResetMs({ resetAfterSeconds: 7200 }, { capturedAt: capMs }),
    ).toBe(capMs + 7200 * 1000);

    // Numeric epoch seconds capturedAt + reset_in_seconds alias
    expect(
      h.kitsuneResolveQuotaResetMs({ reset_in_seconds: 1800 }, { capturedAt: Math.floor(capMs / 1000) }),
    ).toBe(Math.floor(capMs / 1000) * 1000 + 1800 * 1000);

    // WeakMap fallback when usage.capturedAt is missing: stable across repeated re-renders
    const usageNoCap = { ok: true, windows: [] };
    const wm = new WeakMap<object, number>();
    const firstMs = h.kitsuneResolveQuotaResetMs({ resetAfterSeconds: 5400 }, usageNoCap, wm);
    expect(Number.isFinite(firstMs)).toBe(true);
    const anchored = wm.get(usageNoCap);
    expect(typeof anchored).toBe('number');
    expect(firstMs).toBe((anchored as number) + 5400 * 1000);

    // Re-calling with same usage object reuses the anchored timestamp (no countdown drift!)
    const preseededUsage = { ok: true, windows: [] };
    const fixedAnchor = capMs - 60_000;
    wm.set(preseededUsage, fixedAnchor);
    expect(h.kitsuneResolveQuotaResetMs({ resetInSeconds: 300 }, preseededUsage, wm)).toBe(fixedAnchor + 300_000);

    // Explicit resetAt takes precedence over resetAfterSeconds
    const explicitMs = capMs + 10_000_000;
    expect(
      h.kitsuneResolveQuotaResetMs(
        { resetAt: new Date(explicitMs).toISOString(), resetAfterSeconds: 60 },
        { capturedAt: capIso },
      ),
    ).toBe(explicitMs);
  });

  it('formats same-day, future-day, year-boundary, <1m, and expired reset labels accurately across zh-CN, en, and ja', () => {
    // Same day: 2026-12-15 18:05 -> 2026-12-15 21:30 (+3h 25m)
    const nowSameDay = new Date(2026, 11, 15, 18, 5, 0).getTime();
    const resetSameDay = new Date(2026, 11, 15, 21, 30, 0).getTime();

    expect(h.kitsuneFmtQuotaReset(resetSameDay, nowSameDay, 'zh-CN')).toMatchObject({
      expired: false,
      shortRel: '3h 25m',
      fullRel: '3h 25m 后重置',
      shortClock: '21:30',
      fullClock: '今日 21:30',
      budgetText: '3h 25m 后 · 21:30',
      tooltip: '刷新时间：2026-12-15 21:30（3h 25m 后重置）',
    });

    expect(h.kitsuneFmtQuotaReset(resetSameDay, nowSameDay, 'en')).toMatchObject({
      expired: false,
      shortRel: '3h 25m',
      fullRel: 'Resets in 3h 25m',
      shortClock: '21:30',
      fullClock: 'Today 21:30',
      budgetText: 'in 3h 25m · 21:30',
      tooltip: 'Resets at 2026-12-15 21:30 (in 3h 25m)',
    });

    expect(h.kitsuneFmtQuotaReset(resetSameDay, nowSameDay, 'ja')).toMatchObject({
      expired: false,
      shortRel: '3h 25m',
      fullRel: '3h 25m 後リセット',
      shortClock: '21:30',
      fullClock: '今日 21:30',
      budgetText: '3h 25m 後 · 21:30',
      tooltip: 'リセット時刻: 2026-12-15 21:30（3h 25m 後）',
    });

    // Future day (7d window): 2026-12-15 11:00 -> 2026-12-20 14:00 (+5d 3h)
    const nowMultiDay = new Date(2026, 11, 15, 11, 0, 0).getTime();
    const resetMultiDay = new Date(2026, 11, 20, 14, 0, 0).getTime();

    expect(h.kitsuneFmtQuotaReset(resetMultiDay, nowMultiDay, 'zh-CN')).toMatchObject({
      expired: false,
      shortRel: '5d 3h',
      fullRel: '5d 3h 后重置',
      shortClock: '12/20 14:00',
      fullClock: '12/20 14:00',
      budgetText: '5d 3h 后 · 12/20 14:00',
      tooltip: '刷新时间：2026-12-20 14:00（5d 3h 后重置）',
    });

    // Vibe 16d budget example: 2026-12-15 08:00 -> 2026-12-31 08:00 (+16d)
    const nowVibe = new Date(2026, 11, 15, 8, 0, 0).getTime();
    const resetVibe = new Date(2026, 11, 31, 8, 0, 0).getTime();
    const vibeInfo = h.kitsuneGetQuotaResetInfo(
      { label: 'Vibe Code', detail: '$2.69 / $300.00', usedPercent: 1, resetsAt: new Date(resetVibe).toISOString() },
      { source: 'mistral-billing', capturedAt: nowVibe },
      nowVibe,
      'zh-CN',
    );
    expect(vibeInfo).toMatchObject({
      expired: false,
      shortRel: '16d',
      shortClock: '12/31 08:00',
      budgetText: '16d 后 · 12/31 08:00',
      tooltip: '刷新时间：2026-12-31 08:00（16d 后重置）',
    });

    // Year boundary: 2026-12-31 22:00 -> 2027-01-01 03:15 (+5h 15m)
    const nyEve = new Date(2026, 11, 31, 22, 0, 0).getTime();
    const nyDay = new Date(2027, 0, 1, 3, 15, 0).getTime();
    expect(h.kitsuneFmtQuotaReset(nyDay, nyEve, 'zh-CN')).toMatchObject({
      expired: false,
      shortRel: '5h 15m',
      fullRel: '5h 15m 后重置',
      shortClock: '01/01 03:15',
      fullClock: '01/01 03:15',
      fullDt: '2027-01-01 03:15',
      tooltip: '刷新时间：2027-01-01 03:15（5h 15m 后重置）',
    });

    // < 60s remaining -> "<1m"
    const underMin = nowSameDay + 30_000;
    expect(h.kitsuneFmtQuotaReset(underMin, nowSameDay, 'zh-CN')).toMatchObject({
      expired: false,
      shortRel: '<1m',
      fullRel: '<1m 后重置',
      shortClock: '18:05',
      fullClock: '今日 18:05',
    });
    expect(h.kitsuneFmtQuotaReset(underMin, nowSameDay, 'en')).toMatchObject({
      shortRel: '<1m',
      fullRel: 'Resets in <1m',
      budgetText: 'in <1m · 18:05',
    });

    // Exact minutes (<60m) and exact hours (rm === 0)
    expect(h.kitsuneFmtQuotaReset(nowSameDay + 42 * 60_000, nowSameDay, 'en')?.shortRel).toBe('42m');
    expect(h.kitsuneFmtQuotaReset(nowSameDay + 2 * 3600_000, nowSameDay, 'en')?.shortRel).toBe('2h');

    // Expired timestamp (resetMs <= now): shows 已重置 / Reset / リセット済(み) + exact clock + tooltip
    const pastSameDay = new Date(2026, 11, 15, 16, 45, 0).getTime();
    expect(h.kitsuneFmtQuotaReset(pastSameDay, nowSameDay, 'zh-CN')).toMatchObject({
      expired: true,
      shortRel: '已重置',
      fullRel: '已重置',
      shortClock: '16:45',
      fullClock: '今日 16:45',
      budgetText: '已重置 · 16:45',
      tooltip: '已于 2026-12-15 16:45 重置',
    });
    expect(h.kitsuneFmtQuotaReset(pastSameDay, nowSameDay, 'en')).toMatchObject({
      expired: true,
      shortRel: 'Reset',
      fullRel: 'Reset',
      shortClock: '16:45',
      fullClock: 'Today 16:45',
      budgetText: 'Reset · 16:45',
      tooltip: 'Reset at 2026-12-15 16:45',
    });
    expect(h.kitsuneFmtQuotaReset(pastSameDay, nowSameDay, 'ja')).toMatchObject({
      expired: true,
      shortRel: 'リセット済',
      fullRel: 'リセット済み',
      shortClock: '16:45',
      fullClock: '今日 16:45',
      budgetText: 'リセット済 · 16:45',
      tooltip: '2026-12-15 16:45 にリセット済み',
    });
    // Exact equality resetMs === now is treated as expired
    expect(h.kitsuneFmtQuotaReset(nowSameDay, nowSameDay, 'zh-CN')?.expired).toBe(true);
  });

  it('supports numeric ms capturedAt and plural resetsAt in composer kitsuneParseResetTs', () => {
    const parseTs = loadComposerParseResetTs();
    const targetMs = Date.parse('2026-12-31T08:00:00.000Z');
    const targetSec = Math.floor(targetMs / 1000);
    expect(parseTs('2026-12-31T08:00:00.000Z')).toBe(targetMs);
    expect(parseTs(targetMs)).toBe(targetMs);
    expect(parseTs(targetSec)).toBe(targetSec * 1000);
    expect(parseTs(String(targetSec))).toBe(targetSec * 1000);
    expect(parseTs({ seconds: targetSec })).toBe(targetSec * 1000);
    expect(Number.isNaN(parseTs(null))).toBe(true);
    expect(Number.isNaN(parseTs(''))).toBe(true);
  });
});

describe('v1.2.7 sandboxed patch-ui.mjs integration, syntax, wiring & idempotency', () => {
  it('patches locked-section, back-link, and CSS cleanly in temp sandbox, passes --verify & Pass 2 idempotency', () => {
    if (!fs.existsSync(liveRendererDir)) return;

    const sandboxVendor = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-v127-quota-reset-ui-'));
    const sandboxRenderer = path.join(sandboxVendor, 'renderer');
    const sandboxAssets = path.join(sandboxRenderer, 'assets');

    try {
      copyFileIfExists(path.join(liveVendorDir, 'manifest.json'), path.join(sandboxVendor, 'manifest.json'));
      copyFileIfExists(path.join(liveRendererDir, 'integrity.json'), path.join(sandboxRenderer, 'integrity.json'));

      const filesToCopy = [
        'assets/react-vendor-NrB_b0s1.js',
        'assets/triage-pending-lCQ0IVcJ.js',
        'assets/browser-shell-ySQ-EQV8.js',
        'assets/media-stream-jQAMA3zy.js',
        'assets/desktop-app-CxaLn7oG.js',
        'assets/reading-zoom-qwdZ1T5c.js',
        'assets/i18n-ja-D3POLEzl.js',
        'assets/index-BcOibvcg.js',
        'assets/triage-live-board-DcMj1ZyG.js',
        'assets/back-link-CjrrYOzb.js',
        'assets/settings-modal-CejBoFnQ.js',
        'assets/locked-section-Dwrh7pYh.js',
        'assets/index-Y0VoBNNF.css',
        'assets/worklog-ui.js',
      ];
      for (const rel of filesToCopy) {
        copyFileIfExists(path.join(liveRendererDir, rel), path.join(sandboxRenderer, rel));
      }

      const runPatch = (args: string[] = []) =>
        spawnSync(process.execPath, [patchUiPath, ...args], {
          cwd: root,
          env: { ...process.env, KITSUNE_VENDOR_DIR: sandboxVendor },
          encoding: 'utf8',
        });

      // Pass 1: apply patches cleanly in sandbox
      const pass1 = runPatch();
      expect(pass1.status, pass1.stderr || pass1.stdout).toBe(0);

      // 1) Inspect patched locked-section-Dwrh7pYh.js
      const lockedPath = path.join(sandboxAssets, 'locked-section-Dwrh7pYh.js');
      const lockedSrc = fs.readFileSync(lockedPath, 'utf8');
      expect(lockedSrc).toContain('/*kitsune-acct-quota-reset-v1*/');
      expect(lockedSrc).toContain('/*kitsune-acct-hub-tick-v1*/');
      expect(lockedSrc).toContain('/*kitsune-acct-hub-reset-v1*/');
      expect(lockedSrc).toContain('/*kitsune-acct-rh-tick-v1*/');
      expect(lockedSrc).toContain('/*kitsune-acct-rh-reset-v1*/');

      // Verify BOTH LiteAccountsHub and Rh wire 60s setInterval tick + kitsuneGetQuotaResetInfo
      const hubStart = lockedSrc.indexOf('function LiteAccountsHub(');
      const rhStart = lockedSrc.indexOf('function Rh(', hubStart);
      expect(hubStart).toBeGreaterThan(0);
      expect(rhStart).toBeGreaterThan(hubStart);

      const hubSlice = lockedSrc.slice(hubStart, rhStart);
      expect(hubSlice).toContain('const [nowTick, setNowTick] = u.useState(() => Date.now());');
      expect(hubSlice).toContain('setInterval(() => setNowTick(Date.now()), 6e4)');
      expect(hubSlice).toContain('const resetInfo = kitsuneGetQuotaResetInfo(wItem, W.usage, nowTick, locale);');
      expect(hubSlice).toContain('className: "lite-quota-foot is-split", title: resetInfo.tooltip');
      expect(hubSlice).toContain('className: "lite-quota-cd", children: isFull ? resetInfo.fullRel : resetInfo.shortRel');
      expect(hubSlice).toContain('className: "lite-quota-clock", children: isFull ? resetInfo.fullClock : resetInfo.shortClock');
      expect(hubSlice).toContain('className: "lite-quota-reset", title: resetInfo.tooltip, children: resetInfo.budgetText');
      expect(hubSlice).not.toContain('fmtHubReset(wItem.resetsAt)');

      const rhSlice = lockedSrc.slice(rhStart, rhStart + 45000);
      expect(rhSlice).toContain('const[nowTick,setNowTick]=u.useState(()=>Date.now());');
      expect(rhSlice).toContain('setInterval(()=>setNowTick(Date.now()),6e4)');
      expect(rhSlice).toContain('const resetInfo = kitsuneGetQuotaResetInfo(wItem, usage, nowTick, n);');
      expect(rhSlice).toContain('className: "lite-quota-foot is-split", title: resetInfo.tooltip');
      expect(rhSlice).toContain('className: "lite-quota-cd", children: isFullRow ? resetInfo.fullRel : resetInfo.shortRel');
      expect(rhSlice).toContain('className: "lite-quota-clock", children: isFullRow ? resetInfo.fullClock : resetInfo.shortClock');
      expect(rhSlice).toContain('className: "lite-quota-reset", title: resetInfo.tooltip, children: resetInfo.budgetText');
      expect(rhSlice).not.toContain('fmtReset(wItem.resetsAt)');

      // Execute the actual injected helpers extracted directly from the patched sandbox bundle
      const injectedHelpers = loadInjectedAcctQuotaHelpersFromSource(lockedSrc);
      const now = new Date(2026, 11, 15, 10, 0, 0).getTime();
      const res5h = injectedHelpers.kitsuneGetQuotaResetInfo(
        { label: '5h', usedPercent: 20, resetAt: new Date(now + 2 * 3600_000 + 15 * 60_000).toISOString() },
        { ok: true, capturedAt: new Date(now).toISOString() },
        now,
        'zh-CN',
      );
      expect(res5h).toMatchObject({
        expired: false,
        shortRel: '2h 15m',
        fullRel: '2h 15m 后重置',
        shortClock: '12:15',
        fullClock: '今日 12:15',
      });

      // 2) Inspect patched back-link-CjrrYOzb.js (composer kitsuneLeftQuotaInner Vibe parity + v8 marker preserved)
      const backLinkPath = path.join(sandboxAssets, 'back-link-CjrrYOzb.js');
      const backLinkSrc = fs.readFileSync(backLinkPath, 'utf8');
      expect(backLinkSrc).toContain('/*kitsune-ui-v8*/');
      expect(backLinkSrc).toContain('function kitsuneParseResetTs(v)');
      expect(backLinkSrc).toContain('const cap=kitsuneParseResetTs(x.capturedAt);');
      expect(backLinkSrc).toContain('for(const rk of["resetAt","resetsAt","reset_at","resets_at","resetTime","reset_time"])');

      // 3) Inspect patched index-Y0VoBNNF.css
      const cssPath = path.join(sandboxAssets, 'index-Y0VoBNNF.css');
      const cssSrc = fs.readFileSync(cssPath, 'utf8');
      expect(cssSrc).toContain('.lite-quota-cell:not(.is-full){padding:8px 9px}');
      expect(cssSrc).toContain('.lite-quota-foot.is-split{gap:4px;font-variant-numeric:tabular-nums;margin-top:1px}');
      expect(cssSrc).toContain('.lite-quota-cd{font-size:10px;line-height:1.2;color:var(--th-fg-4);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}');
      expect(cssSrc).toContain('.lite-quota-clock{font-size:10px;line-height:1.2;color:var(--th-fg-3);font-weight:500;white-space:nowrap;flex-shrink:0;margin-left:auto}');
      expect(cssSrc).toContain('.lite-quota-reset{font-variant-numeric:tabular-nums}');

      // 4) Syntax check patched JS & CSS via esbuild.transformSync
      expect(() => transformSync(lockedSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(backLinkSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(cssSrc, { loader: 'css' })).not.toThrow();

      // 5) Verify integrity.json & manifest.json hashes match modified files
      const integrity = JSON.parse(fs.readFileSync(path.join(sandboxRenderer, 'integrity.json'), 'utf8')) as {
        files: Record<string, { size: number; sha256: string }>;
      };
      for (const rel of [
        'assets/locked-section-Dwrh7pYh.js',
        'assets/back-link-CjrrYOzb.js',
        'assets/index-Y0VoBNNF.css',
      ]) {
        const meta = integrity.files[rel];
        expect(meta, `missing integrity entry: ${rel}`).toBeDefined();
        const full = path.join(sandboxRenderer, rel);
        expect(meta.size).toBe(fs.statSync(full).size);
        expect(meta.sha256).toBe(sha256File(full));
      }

      // 6) Pass 2: 100% idempotent (filesChanged=0, applied=0)
      const pass2 = runPatch();
      expect(pass2.status, pass2.stderr || pass2.stdout).toBe(0);
      expect(pass2.stdout).toContain('filesChanged=0, applied=0');

      // 7) --verify passes cleanly
      const verify = runPatch(['--verify']);
      expect(verify.status, verify.stderr || verify.stdout).toBe(0);
      expect(verify.stdout).toContain('filesChanged=0, applied=0');
    } finally {
      fs.rmSync(sandboxVendor, { recursive: true, force: true });
    }
  });
});
