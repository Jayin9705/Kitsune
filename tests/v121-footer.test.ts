import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const patchUiPath = path.join(root, 'scripts', 'patch-ui.mjs');
const purifyServerPath = path.join(root, 'scripts', 'purify-server.mjs');
const rendererAssetsDir = path.join(root, 'vendor', 'renderer', 'assets');
const serverMainPath = path.join(root, 'vendor', 'server-main.cjs');

interface FooterHelpers {
  kitsuneFmtDuration: (secs: number) => string;
  kitsuneFmtExactClock: (ms: number, nowMs: number, zh: boolean, ja: boolean) => string;
  kitsuneNormPlan: (raw: unknown) => { label: string; tier: string } | null;
  kitsuneShortWinLabel: (label: unknown, idx: number, secs: number | null) => string;
  kitsuneWinTitle: (label: unknown, tFn: ((k: string) => string) | null, zh: boolean, ja: boolean) => string;
  kitsuneFmtSec: (ms: unknown) => string | null;
  kitsuneFmtDurationMs: (ms: unknown) => { val: string; unit: string } | null;
  kitsuneTtfbTier: (ms: unknown, zh: boolean, ja: boolean) => { cls: string; label: string } | null;
  kitsuneCacheSavingsPct: (readOrHit: unknown, write?: unknown, fresh?: unknown) => number;
  kitsuneFmtCost: (usd: unknown) => string | null;
  kitsuneCtxTier: (pct: number) => string;
  kitsuneFmtWinTok: (n: unknown) => string;
  kitsuneTtfbKey: (sessionKey: string, taskId?: string | null, startedAt?: number | null) => string;
  kitsuneIsSeparateThoughtAgent: (agent: unknown) => boolean;
  kitsuneEffectiveOut: (row: Record<string, unknown> | null) => number;
  kitsuneDecodeMs: (row: Record<string, unknown> | null) => number | null;
  kitsuneEstimateTokens: (text: unknown, reasoning?: unknown) => number;
  kitsuneLiveTokenCount: (estTokens: unknown, usage: unknown, agent: unknown) => number;
  kitsuneStepLiveTps: (
    st: { firstOutTs: number; lastChunkTs: number; lastTokens: number; scoredTokens?: number; activeMs: number },
    now: number,
    tokens: number,
    hasOut: boolean,
  ) => number | null;
  kitsuneRecordTtfb: (key: string, ms: number) => void;
  kitsuneTtfbMap: Map<string, number>;
  kitsuneSummarizeTraffic: (
    rows: Array<Record<string, unknown>>,
    total: number,
  ) => Record<string, unknown>;
}

function loadPureFooterHelpers(): FooterHelpers {
  const scriptSrc = fs.readFileSync(patchUiPath, 'utf8');
  const start = scriptSrc.indexOf('const INJECTED_HELPERS = [');
  const end = scriptSrc.indexOf("].join('');", start);
  if (start === -1 || end === -1) {
    throw new Error('Could not locate INJECTED_HELPERS array in scripts/patch-ui.mjs');
  }
  const arrayExpr = scriptSrc.slice(start + 'const INJECTED_HELPERS = '.length, end + "].join('')".length);
  const injectedCode = vm.runInNewContext(arrayExpr) as string;

  // Slice only the pure utility declarations before React memo components
  const cut = injectedCode.indexOf('function kitsuneBoltIcon(');
  if (cut === -1) {
    throw new Error('Could not locate kitsuneBoltIcon boundary in INJECTED_HELPERS');
  }
  const pureCode = injectedCode.slice(0, cut);

  const sandbox: Record<string, unknown> = {
    tJ: (s: string) => `fallback:${s}`,
    Ts: (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n)),
    sS: (s: string) => s.replace(/\.0(?=[kM]$)/, ''),
    Aj: (out: number, dur: number) =>
      Number.isFinite(out) && Number.isFinite(dur) && out > 0 && dur > 0 ? out / (dur / 1e3) : null,
  };
  const exportsList = [
    'kitsuneFmtDuration',
    'kitsuneFmtExactClock',
    'kitsuneNormPlan',
    'kitsuneShortWinLabel',
    'kitsuneWinTitle',
    'kitsuneFmtSec',
    'kitsuneFmtDurationMs',
    'kitsuneTtfbTier',
    'kitsuneCacheSavingsPct',
    'kitsuneFmtCost',
    'kitsuneCtxTier',
    'kitsuneFmtWinTok',
    'kitsuneTtfbKey',
    'kitsuneIsSeparateThoughtAgent',
    'kitsuneEffectiveOut',
    'kitsuneDecodeMs',
    'kitsuneEstimateTokens',
    'kitsuneLiveTokenCount',
    'kitsuneStepLiveTps',
    'kitsuneRecordTtfb',
    'kitsuneTtfbMap',
    'kitsuneSummarizeTraffic',
  ];
  vm.runInNewContext(`${pureCode};__exports={${exportsList.join(',')}};`, sandbox);
  return sandbox.__exports as FooterHelpers;
}

describe('v1.2.1 Option A+ composer footer helpers', () => {
  const h = loadPureFooterHelpers();

  it('normalizes account plan tier badges cleanly and hides empty values', () => {
    expect(h.kitsuneNormPlan('Google AI Ultra')).toEqual({ label: 'ULTRA', tier: 'ultra' });
    expect(h.kitsuneNormPlan('Claude Pro')).toEqual({ label: 'PRO', tier: 'pro' });
    expect(h.kitsuneNormPlan('prolite')).toEqual({ label: 'PRO LITE', tier: 'pro' });
    expect(h.kitsuneNormPlan('claude_max')).toEqual({ label: 'MAX', tier: 'max' });
    expect(h.kitsuneNormPlan('ChatGPT Plus')).toEqual({ label: 'PLUS', tier: 'max' });
    expect(h.kitsuneNormPlan('enterprise_seat')).toEqual({ label: 'ENTERPRISE', tier: 'max' });
    expect(h.kitsuneNormPlan('free')).toEqual({ label: 'FREE', tier: 'free' });
    expect(h.kitsuneNormPlan('self_serve_pro')).toEqual({ label: 'PRO', tier: 'pro' });
    expect(h.kitsuneNormPlan('   ')).toBeNull();
    expect(h.kitsuneNormPlan(null)).toBeNull();
    expect(h.kitsuneNormPlan(undefined)).toBeNull();
  });

  it('formats short quota window tags and localized window titles (zh/en/ja)', () => {
    expect(h.kitsuneShortWinLabel('5h', 0, null)).toBe('5h');
    expect(h.kitsuneShortWinLabel('7d', 1, null)).toBe('7d');
    expect(h.kitsuneShortWinLabel('session', 0, null)).toBe('5h');
    expect(h.kitsuneShortWinLabel('weekly', 1, null)).toBe('7d');
    expect(h.kitsuneShortWinLabel('', 0, 3600)).toBe('5h');
    expect(h.kitsuneShortWinLabel('', 1, 86400 * 5)).toBe('7d');

    expect(h.kitsuneWinTitle('5h', null, true, false)).toBe('5 小时窗口');
    expect(h.kitsuneWinTitle('7d', null, true, false)).toBe('7 天窗口');
    expect(h.kitsuneWinTitle('5h', null, false, false)).toBe('5-hour window');
    expect(h.kitsuneWinTitle('7d', null, false, false)).toBe('7-day window');
    expect(h.kitsuneWinTitle('5h', null, false, true)).toBe('5時間ウィンドウ');
    expect(h.kitsuneWinTitle('7d', null, false, true)).toBe('7日間ウィンドウ');
  });

  it('formats relative reset durations and exact clock labels (today vs future date)', () => {
    expect(h.kitsuneFmtDuration(51 * 60)).toBe('51m');
    expect(h.kitsuneFmtDuration(2 * 3600 + 15 * 60)).toBe('2h 15m');
    expect(h.kitsuneFmtDuration(5 * 86400 + 15 * 3600)).toBe('5d 15h');
    expect(h.kitsuneFmtDuration(0)).toBe('');

    const now = new Date(2026, 11, 8, 17, 34, 0).getTime();
    const laterToday = new Date(2026, 11, 8, 18, 25, 0).getTime();
    const futureDay = new Date(2026, 11, 13, 8, 0, 0).getTime();

    expect(h.kitsuneFmtExactClock(laterToday, now, true, false)).toBe('今日 18:25');
    expect(h.kitsuneFmtExactClock(laterToday, now, false, false)).toBe('Today 18:25');
    expect(h.kitsuneFmtExactClock(laterToday, now, false, true)).toBe('今日 18:25');
    expect(h.kitsuneFmtExactClock(futureDay, now, true, false)).toBe('12/13 08:00');
  });

  it('computes TTFT formatting, semantic latency tiers, cache savings, cost, and 4-tier context levels', () => {
    expect(h.kitsuneFmtSec(680)).toBe('0.68');
    expect(h.kitsuneFmtSec(12400)).toBe('12.4');
    expect(h.kitsuneFmtSec(-1)).toBeNull();
    expect(h.kitsuneFmtSec(null)).toBeNull();

    expect(h.kitsuneTtfbTier(680, true, false)).toEqual({ cls: 'ok', label: '极快' });
    expect(h.kitsuneTtfbTier(680, false, false)).toEqual({ cls: 'ok', label: 'Fast' });
    expect(h.kitsuneTtfbTier(1850, true, false)).toEqual({ cls: 'warn', label: '正常' });
    expect(h.kitsuneTtfbTier(4200, true, false)).toEqual({ cls: 'err', label: '偏慢' });
    expect(h.kitsuneTtfbTier(4200, false, true)).toEqual({ cls: 'err', label: '低速' });

    expect(h.kitsuneFmtDurationMs(4200)).toEqual({ val: '4.2', unit: 's' });
    expect(h.kitsuneFmtDurationMs(75000)).toEqual({ val: '1m 15', unit: 's' });
    expect(h.kitsuneFmtDurationMs(97000)).toEqual({ val: '1m 37', unit: 's' });
    // Fixes 1m 60s / 60s boundary rounding bug
    expect(h.kitsuneFmtDurationMs(59600)).toEqual({ val: '1m', unit: '' });
    expect(h.kitsuneFmtDurationMs(119600)).toEqual({ val: '2m', unit: '' });
    expect(h.kitsuneFmtDurationMs(0)).toBeNull();

    // Context window formatting reconciles 2^20 (1,048,576) cleanly as 1.05M
    expect(h.kitsuneFmtWinTok(1_048_576)).toBe('1.05M');
    expect(h.kitsuneFmtWinTok(1_000_000)).toBe('1M');
    expect(h.kitsuneFmtWinTok(1_500_000)).toBe('1.5M');
    expect(h.kitsuneFmtWinTok(2_000_000)).toBe('2M');
    expect(h.kitsuneFmtWinTok(200_000)).toBe('200k');
    expect(h.kitsuneFmtWinTok(262_144)).toBe('262.1k');

    // Weighted cache savings formula accounts for cache write surcharge (0.9*read - 0.25*write) / total
    expect(h.kitsuneCacheSavingsPct(5_300_000, 0, 169_100)).toBe(87);
    expect(h.kitsuneCacheSavingsPct(100_000, 200_000, 10_000)).toBe(13);
    expect(h.kitsuneCacheSavingsPct(0, 100_000, 10_000)).toBe(0);
    expect(h.kitsuneCacheSavingsPct(0, 0, 0)).toBe(0);
    // Single-arg fallback preserved
    expect(h.kitsuneCacheSavingsPct(98.2)).toBe(88);
    expect(h.kitsuneCacheSavingsPct(50)).toBe(45);
    expect(h.kitsuneCacheSavingsPct(0)).toBe(0);
    expect(h.kitsuneCacheSavingsPct(Number.NaN)).toBe(0);

    // Client live TTFT keys cleanly by (sessionKey, taskId)
    expect(h.kitsuneTtfbKey('antigravity:s1', 'task-22', 1_700_000_000)).toBe('antigravity:s1#task-22');
    expect(h.kitsuneTtfbKey('antigravity:s1', null, 1_700_000_000)).toBe('antigravity:s1@1700000000');
    expect(h.kitsuneTtfbKey('antigravity:s1', null, null)).toBe('antigravity:s1');

    // Separate-thought agent detection (antigravity/gemini only; NEVER Claude/Codex)
    expect(h.kitsuneIsSeparateThoughtAgent('antigravity')).toBe(true);
    expect(h.kitsuneIsSeparateThoughtAgent('gemini')).toBe(true);
    expect(h.kitsuneIsSeparateThoughtAgent('claude')).toBe(false);
    expect(h.kitsuneIsSeparateThoughtAgent('codex')).toBe(false);
    expect(h.kitsuneIsSeparateThoughtAgent('vibe')).toBe(false);

    expect(h.kitsuneFmtCost(0.42)).toBe('$0.42');
    expect(h.kitsuneFmtCost(0.0042)).toBe('$0.0042');
    expect(h.kitsuneFmtCost(14.56)).toBe('$14.6');
    expect(h.kitsuneFmtCost(0)).toBeNull();
    expect(h.kitsuneFmtCost(null)).toBeNull();

    expect(h.kitsuneCtxTier(16)).toBe('ok');
    expect(h.kitsuneCtxTier(50)).toBe('warn');
    expect(h.kitsuneCtxTier(75)).toBe('warn');
    expect(h.kitsuneCtxTier(75.1)).toBe('orange');
    expect(h.kitsuneCtxTier(85)).toBe('orange');
    expect(h.kitsuneCtxTier(85.1)).toBe('err');
    expect(h.kitsuneCtxTier(Number.NaN)).toBe('ok');
  });

  it('summarizes full traffic rows into latest/average/peak tok/s, ttfbMs, reasoning, and cumulative totals', () => {
    const rows = [
      // newest first
      {
        usage: 'metered',
        durationMs: 4200,
        ttfbMs: 680,
        model: 'gemini-4-neon',
        effort: 'xhigh',
        input: 8400,
        output: 362,
        reasoning: 1200,
        cacheRead: 469400,
        cacheWrite: 19200,
        costUsd: 0.25,
      },
      {
        usage: 'metered',
        durationMs: 2000,
        ttfbMs: 900,
        model: 'gemini-4-neon',
        effort: 'high',
        input: 10000,
        output: 208,
        reasoning: 500,
        cacheRead: 300000,
        cacheWrite: 0,
        costUsd: 0.17,
      },
      {
        // failed call should be excluded from speed & cumulative totals
        usage: 'failed',
        durationMs: 500,
        input: 999999,
        output: 999999,
        costUsd: 99,
      },
    ];

    const sum = h.kitsuneSummarizeTraffic(rows, 12);
    expect(sum.state).toBe('known');
    expect(sum.calls).toBe(2);
    expect(sum.of).toBe(12);
    expect(sum.latestIsMetered).toBe(true);
    // Decode TPS subtracts TTFT from durationMs (4200 - 680 = 3520ms; 2000 - 900 = 1100ms)
    expect(Number(sum.latest)).toBeCloseTo(362 / 3.52, 4);
    expect(Number(sum.peak)).toBeCloseTo(208 / 1.1, 4);
    expect(Number(sum.average)).toBeCloseTo((362 + 208) / (3.52 + 1.1), 4);
    expect(sum.latestDurationMs).toBe(4200);
    expect(sum.latestTtfbMs).toBe(680);
    expect(sum.latestModel).toBe('gemini-4-neon');
    expect(sum.latestEffort).toBe('xhigh');
    expect(sum.latestOutput).toBe(362);
    expect(sum.latestReasoning).toBe(1200);
    expect(sum.latestCacheRead).toBe(469400);
    expect(sum.latestCacheWrite).toBe(19200);
    expect(sum.latestInput).toBe(8400);
    expect(sum.totalInput).toBe(18400);
    expect(sum.totalOutput).toBe(570);
    expect(sum.totalReasoning).toBe(1700);
    expect(sum.totalCacheRead).toBe(769400);
    expect(sum.totalCacheWrite).toBe(19200);
    expect(Number(sum.totalCostUsd)).toBeCloseTo(0.42, 6);
    expect(sum.totalRows).toBe(12);

    // Antigravity/Gemini separate-thought TPS includes reasoning without double-counting Claude/Codex
    const agSum = h.kitsuneSummarizeTraffic(
      [
        {
          agent: 'antigravity',
          usage: 'metered',
          durationMs: 97000,
          output: 4300,
          reasoning: 2500,
        },
      ],
      1,
    );
    expect(Number(agSum.latest)).toBeCloseTo((4300 + 2500) / 97, 4);

    const claudeSum = h.kitsuneSummarizeTraffic(
      [
        {
          agent: 'claude',
          usage: 'metered',
          durationMs: 10000,
          output: 1200,
          reasoning: 800,
        },
      ],
      1,
    );
    expect(Number(claudeSum.latest)).toBeCloseTo(1200 / 10, 4);

    // Stale-turn separation: untimed latest turn keeps its own tokens/TTFT/null duration without grabbing older row
    const mixedSum = h.kitsuneSummarizeTraffic(
      [
        {
          agent: 'antigravity',
          usage: 'unknown',
          durationMs: -1,
          model: 'gemini-4-neon',
          effort: 'xhigh',
          input: 169100,
          output: 900,
          reasoning: 400,
          cacheRead: 5300000,
          cacheWrite: 0,
        },
        {
          agent: 'antigravity',
          usage: 'metered',
          durationMs: 97000,
          ttfbMs: 850,
          model: 'gemini-3-pro',
          effort: 'high',
          input: 10000,
          output: 4300,
          reasoning: 2500,
          cacheRead: 200000,
          cacheWrite: 1200,
        },
      ],
      22,
    );
    expect(mixedSum.state).toBe('known');
    expect(mixedSum.latestIsMetered).toBe(false);
    expect(mixedSum.latestDurationMs).toBeNull();
    expect(mixedSum.latestMeteredDurationMs).toBe(97000);
    expect(mixedSum.latestTtfbMs).toBeNull();
    expect(mixedSum.latestModel).toBe('gemini-4-neon');
    expect(mixedSum.latestOutput).toBe(900);
    expect(mixedSum.latestReasoning).toBe(400);
    expect(mixedSum.latestCacheWrite).toBe(0);
    expect(Number(mixedSum.latest)).toBeCloseTo((4300 + 2500) / ((97000 - 850) / 1000), 4);

    expect(h.kitsuneSummarizeTraffic([], 0).state).toBe('none');
    expect(h.kitsuneSummarizeTraffic([{ usage: 'pending', durationMs: 0, output: 0 }], 1).state).toBe('pending');
    expect(h.kitsuneSummarizeTraffic([{ usage: 'unknown', durationMs: 0, output: 0, input: 100 }], 1)).toMatchObject({
      state: 'untimed',
      totalInput: 100,
    });
  });

  it('bounds client-side TTFT cache cleanly per sessionKey', () => {
    h.kitsuneTtfbMap.clear();
    h.kitsuneRecordTtfb('antigravity:s1', 640);
    expect(h.kitsuneTtfbMap.get('antigravity:s1')).toBe(640);
    h.kitsuneRecordTtfb('antigravity:s1', -5);
    expect(h.kitsuneTtfbMap.get('antigravity:s1')).toBe(640);
    for (let i = 0; i < 150; i += 1) {
      h.kitsuneRecordTtfb(`s:${i}`, 100 + i);
    }
    expect(h.kitsuneTtfbMap.size).toBeLessThanOrEqual(128);
  });

  it('computes decode duration (TTFT subtraction with fallback guards) and live streaming TPS', () => {
    // Normal TTFT subtraction (matches screenshot scenario: 13.3s total, 4.79s TTFT -> 8.51s decode)
    expect(h.kitsuneDecodeMs({ durationMs: 13300, ttfbMs: 4790 })).toBe(8510);
    // Missing or zero TTFT falls back to full durationMs
    expect(h.kitsuneDecodeMs({ durationMs: 5000 })).toBe(5000);
    expect(h.kitsuneDecodeMs({ durationMs: 5000, ttfbMs: 0 })).toBe(5000);
    // Guard against tiny residual (< 100ms) or clock skew (ttfbMs >= durationMs)
    expect(h.kitsuneDecodeMs({ durationMs: 1000, ttfbMs: 950 })).toBe(1000);
    expect(h.kitsuneDecodeMs({ durationMs: 1000, ttfbMs: 1500 })).toBe(1000);
    expect(h.kitsuneDecodeMs({ durationMs: 0, ttfbMs: 100 })).toBeNull();
    expect(h.kitsuneDecodeMs(null)).toBeNull();

    // Screenshot verification: 181 reasoning + 461 output = 642 tok, 13.3s total, 4.79s TTFT -> ~75.4 tok/s
    const neonSum = h.kitsuneSummarizeTraffic(
      [
        {
          agent: 'antigravity',
          usage: 'metered',
          durationMs: 13300,
          ttfbMs: 4790,
          output: 461,
          reasoning: 181,
        },
      ],
      1,
    );
    expect(Number(neonSum.latest)).toBeCloseTo(642 / 8.51, 3);
    expect(neonSum.latestDurationMs).toBe(13300);
    expect(neonSum.latestTtfbMs).toBe(4790);

    // CJK-aware token estimation
    expect(h.kitsuneEstimateTokens('', '')).toBe(0);
    expect(h.kitsuneEstimateTokens('hello world test', '')).toBe(4); // 16 ASCII * 0.25 = 4
    expect(h.kitsuneEstimateTokens('你好世界测试一下十个', '')).toBe(7); // 10 CJK * 0.7 = 7
    expect(h.kitsuneEstimateTokens('你好', 'abcd')).toBe(2); // 2*0.7 + 4*0.25 = 2.4 -> 2

    // Live token count prefers exact usage when higher, including reasoning only for separate-thought agents
    expect(h.kitsuneLiveTokenCount(10, null, 'antigravity')).toBe(10);
    expect(h.kitsuneLiveTokenCount(10, { outputTokens: 50, reasoningTokens: 30 }, 'antigravity')).toBe(80);
    expect(h.kitsuneLiveTokenCount(10, { outputTokens: 50, reasoningTokens: 30 }, 'claude')).toBe(50);
    expect(h.kitsuneLiveTokenCount(90, { outputTokens: 50 }, 'claude')).toBe(90);

    // Live streaming TPS accumulator excludes TTFT, tool pauses (>1500ms), bulk jumps, and initial hydration
    const st = { firstOutTs: 0, lastChunkTs: 0, lastTokens: 0, scoredTokens: 0, activeMs: 0 };
    // Before output
    expect(h.kitsuneStepLiveTps(st, 1000, 0, false)).toBeNull();
    // First chunk sets anchor (scoredTokens = 0), returns null
    expect(h.kitsuneStepLiveTps(st, 5000, 5, true)).toBeNull();
    expect(st.firstOutTs).toBe(5000);
    expect(st.scoredTokens).toBe(0);
    // 200ms later, < 400ms threshold -> null
    expect(h.kitsuneStepLiveTps(st, 5200, 21, true)).toBeNull();
    // 500ms total active decode, 40 incremental tokens -> 80 tok/s
    expect(h.kitsuneStepLiveTps(st, 5500, 45, true)).toBeCloseTo(80, 4);
    // 10s tool-call pause with no new tokens -> keeps steady 80 tok/s
    expect(h.kitsuneStepLiveTps(st, 15500, 45, true)).toBeCloseTo(80, 4);
    // 10s tool pause followed by +22,000 token bulk jump -> re-anchors cleanly without spiking!
    expect(h.kitsuneStepLiveTps(st, 15600, 22045, true)).toBeCloseTo(80, 4);
    expect(st.activeMs).toBe(500);
    expect(st.scoredTokens).toBe(40);
    // Normal streaming after re-anchor resumes measuring real decode speed (~80 tok/s)
    expect(h.kitsuneStepLiveTps(st, 15850, 22065, true)).toBeCloseTo(80, 4);
    // Bulk jump inside <=1500ms window (e.g. replay) is also rejected without spiking
    expect(h.kitsuneStepLiveTps(st, 16050, 44065, true)).toBeCloseTo(80, 4);
    // Same-ms (dt === 0) small delta waits for next real timestamp tick; bulk same-ms re-anchors
    expect(h.kitsuneStepLiveTps(st, 16050, 44075, true)).toBeCloseTo(80, 4);
    expect(h.kitsuneStepLiveTps(st, 16300, 44085, true)).toBeCloseTo(80, 4);
    expect(h.kitsuneStepLiveTps(st, 16300, 54085, true)).toBeCloseTo(80, 4);
    // Buffer reset on new sub-step (t < lastTokens) re-anchors cleanly without spiking
    expect(h.kitsuneStepLiveTps(st, 16400, 10, true)).toBeCloseTo(80, 4);
    expect(h.kitsuneStepLiveTps(st, 16650, 30, true)).toBeCloseTo(80, 4);

    // Hydrating an existing 5,000-token message on first render starts at scoredTokens = 0 and never spikes
    const hydrated = { firstOutTs: 0, lastChunkTs: 0, lastTokens: 0, scoredTokens: 0, activeMs: 0 };
    expect(h.kitsuneStepLiveTps(hydrated, 10000, 5000, true)).toBeNull();
    expect(hydrated.scoredTokens).toBe(0);
    expect(hydrated.activeMs).toBe(0);
    expect(h.kitsuneStepLiveTps(hydrated, 10500, 5040, true)).toBeCloseTo(80, 4);
    expect(hydrated.scoredTokens).toBe(40);
  });
});

describe('v1.2.1 patch-ui.mjs & purify-server.mjs anchors and CSS invariants', () => {
  it('defines Option A+ v8 composer footer markers, spike-free live streaming TPS, responsive breakpoints, and keeps Work Log patches intact', () => {
    const patchUi = fs.readFileSync(patchUiPath, 'utf8');

    // v8 footer markers & accuracy fixes
    expect(patchUi).toContain('/*kitsune-ui-v8*/');
    expect(patchUi).toContain('/* === Kitsune Composer Footer UI (patch-ui v5) === */');
    expect(patchUi).toContain('kitsuneLeftQuota');
    expect(patchUi).toContain('kitsuneRightHud');
    expect(patchUi).toContain('kitsuneSummarizeTraffic');
    expect(patchUi).toContain('kitsuneDecodeMs');
    expect(patchUi).toContain('kitsuneEstimateTokens');
    expect(patchUi).toContain('kitsuneStepLiveTps');
    expect(patchUi).toContain('kitsuneStepLiveTps(liveRef.current,Date.now(),liveEstTok,liveHasOut)');
    expect(patchUi).not.toContain('kitsuneLiveTokenCount(liveEstTok,liveUsage');
    expect(patchUi).toContain('kitsuneFmtWinTok');
    expect(patchUi).toContain('kitsuneIsSeparateThoughtAgent');
    expect(patchUi).toContain('liveTaskId:_ki,liveEstTokens:_ke,liveUsage:_ku,liveTtfbMs:_ktf');
    expect(patchUi).toContain('实时估算');
    expect(patchUi).toContain('总入(含缓存)');
    expect(patchUi).toContain('In (incl. cache)');
    expect(patchUi).toContain('"data-composer-hud":""');
    expect(patchUi).toContain('"data-composer-context-gauge":!0');
    expect(patchUi).toContain('"data-quota-plan":plan.tier');
    expect(patchUi).toContain('"data-quota-blocked":"7d"');
    expect(patchUi).toContain('align:"end"');
    expect(patchUi).toContain('n.align==="end"&&e.right!=null?e.right-n.width:e.left,');

    // Responsive @container session-pane breakpoints
    expect(patchUi).toContain('@container session-pane (max-width:1039px)');
    expect(patchUi).toContain('@container session-pane (max-width:759px)');
    expect(patchUi).toContain('@container session-pane (max-width:539px)');

    // Upgrade compatibility with existing v7/v6/v5/v4/v3 patched vendor files
    expect(patchUi).toContain("'/*kitsune-ui-v7*/'");
    expect(patchUi).toContain("'/*kitsune-ui-v6*/'");
    expect(patchUi).toContain("'/*kitsune-ui-v5*/'");
    expect(patchUi).toContain("'/*kitsune-ui-v4*/'");
    expect(patchUi).toContain("'/* === Kitsune Composer Footer UI (patch-ui v3) === */'");

    // All existing Work Log patches preserved
    expect(patchUi).toContain('/*kitsune-worklog-stage-v1*/');
    expect(patchUi).toContain('/*kitsune-worklog-sidebar-v1*/');
    expect(patchUi).toContain('/*kitsune-worklog-ml-v1*/');
    expect(patchUi).toContain('buildWorklogUi');
    expect(patchUi).toContain('spliceWorklogCss');

    // Zero hardcoded theme background/text hexes in CSS_BLOCK (only semantic #f97316 orange tier)
    const cssStart = patchUi.indexOf('const CSS_BLOCK = `');
    const cssEnd = patchUi.indexOf('`;', cssStart);
    const cssBlock = patchUi.slice(cssStart, cssEnd);
    const hexMatches = cssBlock.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    for (const hex of hexMatches) {
      expect(hex.toLowerCase()).toBe('#f97316');
    }
  });

  it('wires ttfbMs caching & listTrafficCalls exposure in purify-server.mjs while preserving Work Log hooks', () => {
    const purifyServer = fs.readFileSync(purifyServerPath, 'utf8');
    expect(purifyServer).toContain('report.worklogMount = r.status;');
    expect(purifyServer).toContain('report.worklogDispose = r.status;');
    expect(purifyServer).toContain('report.ttfbRecord = r.status;');
    expect(purifyServer).toContain('report.ttfbExpose = r.status;');
    expect(purifyServer).toContain('__kitsuneTtfb');
  });

  it('matches vendor bundles cleanly (ready for v7->v8 upgrade or already at v8)', () => {
    if (!fs.existsSync(path.join(rendererAssetsDir, 'back-link-CjrrYOzb.js'))) {
      return;
    }
    const backLink = fs.readFileSync(path.join(rendererAssetsDir, 'back-link-CjrrYOzb.js'), 'utf8');
    const triagePending = fs.readFileSync(path.join(rendererAssetsDir, 'triage-pending-lCQ0IVcJ.js'), 'utf8');
    const css = fs.readFileSync(path.join(rendererAssetsDir, 'index-Y0VoBNNF.css'), 'utf8');
    const serverMain = fs.readFileSync(serverMainPath, 'utf8');

    const isV8 = backLink.includes('/*kitsune-ui-v8*/');
    const isV7 = backLink.includes('/*kitsune-ui-v7*/');
    const isV6 = backLink.includes('/*kitsune-ui-v6*/');
    const isV5 = backLink.includes('/*kitsune-ui-v5*/');
    if (isV8 || isV7 || isV6 || isV5) {
      expect(backLink).not.toContain('/*kitsune-ui-v4*/');
      expect(backLink).toContain('kitsuneRightHud');
      expect(backLink).toContain('function Bce(e,n){return kitsuneSummarizeTraffic(e,n)}');
      if (isV8) {
        expect(backLink).not.toContain('/*kitsune-ui-v7*/');
        expect(backLink).toContain('turns:_kt,liveStartedAt:_kl,liveHasOutput:_ko,liveTaskId:_ki,liveEstTokens:_ke,liveUsage:_ku,liveTtfbMs:_ktf');
      } else if (isV7) {
        expect(backLink).not.toContain('/*kitsune-ui-v6*/');
        expect(backLink).toContain('turns:_kt,liveStartedAt:_kl,liveHasOutput:_ko,liveTaskId:_ki,liveEstTokens:_ke,liveUsage:_ku,liveTtfbMs:_ktf');
      } else if (isV6) {
        expect(backLink).not.toContain('/*kitsune-ui-v5*/');
        expect(backLink).toContain('turns:_kt,liveStartedAt:_kl,liveHasOutput:_ko,liveTaskId:_ki');
      } else {
        expect(backLink).toContain('turns:_kt,liveStartedAt:_kl,liveHasOutput:_ko');
      }
      expect(triagePending).toContain('n.align==="end"&&e.right!=null?e.right-n.width:e.left,');
      expect(css).toContain('/* === Kitsune Composer Footer UI (patch-ui v5) === */');
      expect(css).toContain('.kitsune-hud-capsule');
      expect(css).toContain('.kitsune-plan-badge.is-ultra');
      expect(css).toContain('@container session-pane (max-width:1039px)');
      expect(css).toContain('/*kitsune-worklog-css-start*/');
    } else {
      // Pre-apply state: verify every upgrade anchor exists uniquely
      expect(backLink.split('const Vce=232,Yce=248;function oS(').length - 1).toBe(1);
      expect(
        triagePending.split('const s=n.align==="center"&&e.right!=null?(e.left+e.right)/2-n.width/2:e.left,').length - 1,
      ).toBe(1);
      expect(css).toContain('/*kitsune-worklog-css-start*/');
    }

    const serverHasTtfb = serverMain.includes('__kitsuneTtfb');
    if (serverHasTtfb) {
      expect(serverMain).toContain('..._tf!=null?{"ttfbMs":_tf}:{}');
    } else {
      expect(
        serverMain.split('"ttfbMs":x5["firstByteAt"]===null?null:Math["max"](0,x5["firstByteAt"]-x5["startedAt"]),')
          .length - 1,
      ).toBe(1);
      expect(
        serverMain.split(
          'q5=p10["map"](x5=>{let y4=bHr(x5);return{"id":x5["id"],"ts":Date["parse"](x5["ts"]),"sessionId":x5["sessionId"],',
        ).length - 1,
      ).toBe(1);
    }
  });
});
