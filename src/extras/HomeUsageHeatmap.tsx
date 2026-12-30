/**
 * Real-data New Session Usage Heatmap (`HomeUsageHeatmap`)
 *
 * Queries Kitsune's live WS `getTrafficStats` ledger directly (100% identical data source
 * & formulas to Settings -> Usage) — ZERO fabricated / Math.sin / placeholder numbers.
 *
 * Visual design strictly matches `dev-v4` (28x7 micro-squares, clean 2-line KPI cards,
 * compact single-line clamped portal tooltip, zero vertical scrollbar overflow).
 *
 * Features:
 *  - Two views: `概述` (Overview heatmap) | `模型` (Model breakdown)
 *  - Six time ranges: `全部` (196d, default, 28x7) | `90 天` (30x3) | `30 天` (30x1) | `7 天` | `今天` (24x1) | `自定义`
 *  - Four real KPI cards: Token 用量, 缓存命中率, 按官方价估算, 调用次数 (exact values on hover title)
 *  - Viewport-clamped lightweight single-line portal tooltip
 *  - Honest connecting, skeleton, empty, and error (+ Retry) states
 *  - Race-free monotonic request sequence + 60s visibility-aware silent refresh (`have: version`)
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { normalizeLocale, type ExtrasLocale } from './api';
import type { NativeBrandIconComponent } from './AgentDispatchPicker';

export interface TrafficWsClient {
  post: (frame: Record<string, unknown>) => void;
  onFrame: (cb: (frame: Record<string, unknown>) => void) => () => void;
}

export interface HomeUsageHeatmapProps {
  client: TrafficWsClient | null;
  locale?: string;
  theme?: string;
  BrandIcon?: NativeBrandIconComponent;
  compact?: boolean;
  phone?: boolean;
  workdir?: string | null;
}

type ViewTab = 'overview' | 'models';
type RangePreset = 'all' | '90d' | '30d' | '7d' | 'today' | 'custom';
type TrafficBucket = 'hour' | 'day' | 'week';
type GridMode = 'grid28' | 'grid30' | 'row7' | 'hourly' | 'customFixed';

interface TrafficTotals {
  calls: number;
  errors: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  meteredCalls: number;
  unmeteredCalls: number;
  pendingCalls: number;
  costUsd: number;
  costInputUsd: number;
  costOutputUsd: number;
  costCacheReadUsd: number;
  costCacheWriteUsd: number;
}

interface TrafficSeriesGroup extends Partial<TrafficTotals> {
  key: string;
}

interface TrafficSeriesEntry {
  ts: number;
  groups: TrafficSeriesGroup[];
}

interface TrafficBreakdownRow extends Partial<TrafficTotals> {
  key: string;
  label?: string;
  sessions?: number;
}

interface TrafficStatsPayload {
  fromMs: number;
  toMs: number;
  bucket: TrafficBucket;
  groupBy: string;
  version?: string;
  totals: Partial<TrafficTotals>;
  series: TrafficSeriesEntry[];
  breakdowns?: {
    agents?: TrafficBreakdownRow[];
    models?: TrafficBreakdownRow[];
  };
}

interface HeatmapCell {
  key: string;
  ts: number;
  bucket: TrafficBucket;
  tokens: number;
  calls: number;
  errors: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  meteredCalls: number;
  costUsd: number;
  hitPct: number | null;
  level: 0 | 1 | 2 | 3 | 4;
  isFuture?: boolean;
}

interface ModelRow {
  model: string;
  label: string;
  tokens: number;
  calls: number;
  errors: number;
  cacheRead: number;
  input: number;
  cacheWrite: number;
  meteredCalls: number;
  costUsd: number;
  hitPct: number | null;
  sharePct: number;
}

interface TooltipState {
  cell: HeatmapCell;
  anchorRect: DOMRect;
}

interface CopyBundle {
  headline: string;
  tabOverview: string;
  tabModels: string;
  rangeAll: string;
  range90d: string;
  range30d: string;
  range7d: string;
  rangeToday: string;
  rangeCustom: string;
  customFrom: string;
  customTo: string;
  customToPlaceholder: string;
  customInvalid: string;
  kpiTokens: string;
  kpiCacheHit: string;
  kpiCost: string;
  kpiCalls: string;
  costSub: string;
  cacheReadSub: (n: string) => string;
  failedCallsSub: (n: string) => string;
  legendLess: string;
  legendMore: string;
  noCalls: string;
  emptyNotice: string;
  emptyModels: string;
  connecting: string;
  loadError: string;
  retry: string;
  tipHitShort: string;
  callsUnit: (n: string) => string;
  unknownModel: string;
  showMoreModels: (n: number) => string;
  showLessModels: string;
  futureSlot: string;
}

const COPY: Record<ExtrasLocale, CopyBundle> = {
  'zh-CN': {
    headline: '接下来做点什么？',
    tabOverview: '概述',
    tabModels: '模型',
    rangeAll: '全部',
    range90d: '90 天',
    range30d: '30 天',
    range7d: '7 天',
    rangeToday: '今天',
    rangeCustom: '自定义',
    customFrom: '开始',
    customTo: '结束',
    customToPlaceholder: '留空至今',
    customInvalid: '请选择有效的开始日期，且结束日期不能早于开始日期。',
    kpiTokens: 'Token 用量',
    kpiCacheHit: '缓存命中率',
    kpiCost: '按官方价估算',
    kpiCalls: '调用次数',
    costSub: '按官方 API 价估算',
    cacheReadSub: (n) => `缓存读取 ${n}`,
    failedCallsSub: (n) => `其中 ${n} 次失败`,
    legendLess: '少',
    legendMore: '多',
    noCalls: '无调用',
    emptyNotice: '该时间段暂无用量记录',
    emptyModels: '该时间段暂无模型调用记录',
    connecting: '正在连接本地服务…',
    loadError: '用量数据加载失败',
    retry: '重试',
    tipHitShort: '命中',
    callsUnit: (n) => `${n} 次`,
    unknownModel: '未知模型',
    showMoreModels: (n) => `展开其余 ${n} 个模型`,
    showLessModels: '收起',
    futureSlot: '尚未到达',
  },
  en: {
    headline: 'What would you like to build?',
    tabOverview: 'Overview',
    tabModels: 'Models',
    rangeAll: 'All',
    range90d: '90d',
    range30d: '30d',
    range7d: '7d',
    rangeToday: 'Today',
    rangeCustom: 'Custom',
    customFrom: 'From',
    customTo: 'To',
    customToPlaceholder: 'Today',
    customInvalid: 'Pick a valid start date. End date cannot be earlier than start date.',
    kpiTokens: 'Tokens',
    kpiCacheHit: 'Cache hit rate',
    kpiCost: 'Est. at API price',
    kpiCalls: 'Calls',
    costSub: 'Estimated at official API price',
    cacheReadSub: (n) => `${n} cache reads`,
    failedCallsSub: (n) => `${n} failed`,
    legendLess: 'Less',
    legendMore: 'More',
    noCalls: 'No calls',
    emptyNotice: 'No usage recorded in this period',
    emptyModels: 'No model calls in this period',
    connecting: 'Connecting to local service…',
    loadError: 'Failed to load usage stats',
    retry: 'Retry',
    tipHitShort: 'hit',
    callsUnit: (n) => `${n} calls`,
    unknownModel: 'Unknown model',
    showMoreModels: (n) => `Show ${n} more models`,
    showLessModels: 'Show less',
    futureSlot: 'Upcoming',
  },
  ja: {
    headline: '次は何を作りますか？',
    tabOverview: '概要',
    tabModels: 'モデル',
    rangeAll: 'すべて',
    range90d: '90 日',
    range30d: '30 日',
    range7d: '7 日',
    rangeToday: '今日',
    rangeCustom: 'カスタム',
    customFrom: '開始',
    customTo: '終了',
    customToPlaceholder: '今日まで',
    customInvalid: '有効な開始日を選択してください。終了日は開始日以降にしてください。',
    kpiTokens: 'トークン使用量',
    kpiCacheHit: 'キャッシュ率',
    kpiCost: '公式価格換算',
    kpiCalls: '呼び出し回数',
    costSub: '公式 API 価格ベース',
    cacheReadSub: (n) => `キャッシュ読取 ${n}`,
    failedCallsSub: (n) => `うち ${n} 件失敗`,
    legendLess: '少',
    legendMore: '多',
    noCalls: '呼び出しなし',
    emptyNotice: 'この期間の使用記録はありません',
    emptyModels: 'この期間のモデル呼び出しはありません',
    connecting: 'ローカルサービスに接続中…',
    loadError: '使用量データの取得に失敗しました',
    retry: '再試行',
    tipHitShort: '率',
    callsUnit: (n) => `${n} 回`,
    unknownModel: '不明なモデル',
    showMoreModels: (n) => `他 ${n} モデルを表示`,
    showLessModels: '折りたたむ',
    futureSlot: '未到来',
  },
};

// Exact formatting helpers matching triage-pending (`cy`, `gze`, `xze`, `fl`, `Tu`, `Wne`)
function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function totalTokensOf(t: Partial<TrafficTotals> | null | undefined): number {
  if (!t) return 0;
  return num(t.input) + num(t.output) + num(t.cacheRead) + num(t.cacheWrite);
}

function cacheHitPctOf(t: Partial<TrafficTotals> | null | undefined): number | null {
  if (!t) return null;
  const prompt = num(t.input) + num(t.cacheRead) + num(t.cacheWrite);
  return prompt > 0 ? (num(t.cacheRead) / prompt) * 100 : null;
}

function fmtCompactTokens(n: number): string {
  if (!Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(a >= 1e10 ? 0 : 2)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(a >= 1e4 ? 0 : 1)}K`;
  return String(Math.round(n));
}

function fmtInt(n: number): string {
  return Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '—';
}

function fmtHitPct(p: number | null): string {
  if (p == null || !Number.isFinite(p)) return '—';
  const rounded = Number(p.toFixed(1));
  if (rounded >= 100 && p < 100) return '99.9%';
  if (rounded <= 0 && p > 0) return '0.1%';
  return `${p.toFixed(1)}%`;
}

function fmtUsd(usd: number | null | undefined): string {
  if (usd == null || !Number.isFinite(usd)) return '—';
  if (usd === 0) return '0.00';
  if (usd >= 1) {
    return usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  return usd.toFixed(4);
}

function fmtSharePct(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '0%';
  if (p >= 10) return `${Math.round(p)}%`;
  if (p >= 0.1) return `${p.toFixed(1)}%`;
  return '<0.1%';
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatLocalDate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseLocalDate(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const da = Number(m[3]);
  const dt = new Date(y, mo - 1, da, 0, 0, 0, 0);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== da) return null;
  return dt;
}

function defaultCustomFromDate(): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - 29);
  return formatLocalDate(d);
}

interface ResolvedWindow {
  fromMs: number;
  toMs: number;
  bucket: TrafficBucket;
  dayCount: number;
}

function resolveRangeWindow(
  range: RangePreset,
  customFrom: string,
  customTo: string,
  now: Date = new Date(),
): ResolvedWindow | null {
  const startToday = new Date(now);
  startToday.setHours(0, 0, 0, 0);

  if (range === 'all') {
    const start = new Date(startToday);
    start.setDate(start.getDate() - 195);
    return { fromMs: start.getTime(), toMs: now.getTime(), bucket: 'day', dayCount: 196 };
  }
  if (range === '90d') {
    const start = new Date(startToday);
    start.setDate(start.getDate() - 89);
    return { fromMs: start.getTime(), toMs: now.getTime(), bucket: 'day', dayCount: 90 };
  }
  if (range === '30d') {
    const start = new Date(startToday);
    start.setDate(start.getDate() - 29);
    return { fromMs: start.getTime(), toMs: now.getTime(), bucket: 'day', dayCount: 30 };
  }
  if (range === '7d') {
    const start = new Date(startToday);
    start.setDate(start.getDate() - 6);
    return { fromMs: start.getTime(), toMs: now.getTime(), bucket: 'day', dayCount: 7 };
  }
  if (range === 'today') {
    return { fromMs: startToday.getTime(), toMs: now.getTime(), bucket: 'hour', dayCount: 1 };
  }

  // Custom
  const fromDt = parseLocalDate(customFrom);
  if (!fromDt) return null;
  let toMs: number;
  let toDayStart: Date;
  if (customTo.trim()) {
    const toDt = parseLocalDate(customTo);
    if (!toDt || toDt.getTime() < fromDt.getTime()) return null;
    const nextDay = new Date(toDt);
    nextDay.setDate(nextDay.getDate() + 1);
    toMs = nextDay.getTime() - 1;
    toDayStart = toDt;
  } else {
    if (now.getTime() < fromDt.getTime()) return null;
    toMs = now.getTime();
    toDayStart = startToday;
  }
  const dayCount = Math.max(1, Math.round((toDayStart.getTime() - fromDt.getTime()) / 86400000) + 1);
  const bucket: TrafficBucket = dayCount <= 1 ? 'hour' : dayCount <= 180 ? 'day' : 'week';
  return { fromMs: fromDt.getTime(), toMs, bucket, dayCount };
}

type AggBucket = Omit<HeatmapCell, 'key' | 'bucket' | 'level'>;

function aggregateSeriesBucket(entry: TrafficSeriesEntry): AggBucket {
  let calls = 0;
  let errors = 0;
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let meteredCalls = 0;
  let costUsd = 0;
  for (const g of entry.groups || []) {
    calls += num(g.calls);
    errors += num(g.errors);
    input += num(g.input);
    output += num(g.output);
    cacheRead += num(g.cacheRead);
    cacheWrite += num(g.cacheWrite);
    meteredCalls += num(g.meteredCalls);
    costUsd += num(g.costUsd);
  }
  const tokens = input + output + cacheRead + cacheWrite;
  const prompt = input + cacheRead + cacheWrite;
  const hitPct = prompt > 0 ? (cacheRead / prompt) * 100 : null;
  return {
    ts: entry.ts,
    tokens,
    calls,
    errors,
    input,
    output,
    cacheRead,
    cacheWrite,
    meteredCalls,
    costUsd,
    hitPct,
  };
}

function emptyAgg(ts: number): AggBucket {
  return {
    ts,
    tokens: 0,
    calls: 0,
    errors: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    meteredCalls: 0,
    costUsd: 0,
    hitPct: null,
  };
}

function calcHeatLevel(tokens: number, calls: number, maxTokens: number): 0 | 1 | 2 | 3 | 4 {
  if (calls <= 0 || tokens <= 0 || maxTokens <= 0) return 0;
  const ratio = Math.sqrt(tokens / maxTokens);
  if (ratio > 0.75) return 4;
  if (ratio > 0.5) return 3;
  if (ratio > 0.25) return 2;
  return 1;
}

function formatCellLabel(cell: HeatmapCell): string {
  const dt = new Date(cell.ts);
  const dateStr = formatLocalDate(dt);
  if (cell.bucket === 'hour') {
    const h = dt.getHours();
    return `${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} ${pad2(h)}:00–${pad2((h + 1) % 24)}:00`;
  }
  if (cell.bucket === 'week') {
    const end = new Date(dt);
    end.setDate(end.getDate() + 6);
    return `${dateStr} ~ ${formatLocalDate(end)}`;
  }
  return dateStr;
}

function formatShortDayCaption(ts: number): string {
  const dt = new Date(ts);
  return `${dt.getMonth() + 1}/${dt.getDate()}`;
}

function buildFixedDailyCells(
  rawSeries: TrafficSeriesEntry[],
  endDateMs: number,
  count: number,
): HeatmapCell[] {
  const byIso = new Map<string, AggBucket>();
  for (const s of rawSeries) {
    const iso = formatLocalDate(new Date(s.ts));
    byIso.set(iso, aggregateSeriesBucket(s));
  }
  const endDay = new Date(endDateMs);
  endDay.setHours(0, 0, 0, 0);

  const raw: Array<Omit<HeatmapCell, 'level'>> = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(endDay);
    d.setDate(d.getDate() - i);
    const iso = formatLocalDate(d);
    const found = byIso.get(iso);
    raw.push({
      key: `d-${iso}`,
      bucket: 'day',
      ...(found ? { ...found, ts: d.getTime() } : emptyAgg(d.getTime())),
    });
  }
  const maxTokens = raw.reduce((m, c) => (c.tokens > m ? c.tokens : m), 0);
  return raw.map((c) => ({ ...c, level: calcHeatLevel(c.tokens, c.calls, maxTokens) }));
}

function buildHeatmapCells(
  stats: TrafficStatsPayload,
  range: RangePreset,
): { cells: HeatmapCell[]; mode: GridMode } {
  const rawSeries = Array.isArray(stats.series) ? stats.series : [];
  const bucket = stats.bucket;

  // Hourly (`today` or 1-day custom): 24 compact 1x24 squares
  if (bucket === 'hour') {
    const byHour = new Map<number, AggBucket>();
    for (const s of rawSeries) {
      byHour.set(new Date(s.ts).getHours(), aggregateSeriesBucket(s));
    }
    const dayBase = new Date(stats.fromMs);
    dayBase.setHours(0, 0, 0, 0);
    const nowHour = new Date();
    nowHour.setMinutes(0, 0, 0);
    const isTodayRange = range === 'today';

    const raw: Array<Omit<HeatmapCell, 'level'>> = [];
    for (let h = 0; h < 24; h += 1) {
      const slotDt = new Date(dayBase);
      slotDt.setHours(h, 0, 0, 0);
      const slotTs = slotDt.getTime();
      const found = byHour.get(h);
      const isFuture = isTodayRange && slotTs > nowHour.getTime();
      raw.push({
        key: `h-${h}`,
        bucket: 'hour',
        ...(found ? { ...found, ts: slotTs } : emptyAgg(slotTs)),
        isFuture,
      });
    }
    const maxTokens = raw.reduce((m, c) => (c.tokens > m ? c.tokens : m), 0);
    return {
      cells: raw.map((c) => ({ ...c, level: calcHeatLevel(c.tokens, c.calls, maxTokens) })),
      mode: 'hourly',
    };
  }

  // Exact preset grids matching dev-v4 density (zero giant blocks, zero left gap)
  if (range === 'all') {
    return { cells: buildFixedDailyCells(rawSeries, stats.toMs, 196), mode: 'grid28' };
  }
  if (range === '90d') {
    return { cells: buildFixedDailyCells(rawSeries, stats.toMs, 90), mode: 'grid30' };
  }
  if (range === '30d') {
    return { cells: buildFixedDailyCells(rawSeries, stats.toMs, 30), mode: 'grid30' };
  }
  if (range === '7d') {
    return { cells: buildFixedDailyCells(rawSeries, stats.toMs, 7), mode: 'row7' };
  }

  // Custom daily / weekly
  const aggregated = rawSeries.map((s, idx) => ({
    key: `s-${s.ts}-${idx}`,
    bucket,
    ...aggregateSeriesBucket(s),
  }));
  const maxTokens = aggregated.reduce((m, c) => (c.tokens > m ? c.tokens : m), 0);
  const scored: HeatmapCell[] = aggregated.map((c) => ({
    ...c,
    level: calcHeatLevel(c.tokens, c.calls, maxTokens),
  }));

  if (bucket === 'week') {
    return { cells: scored, mode: 'grid28' };
  }
  if (scored.length <= 31) {
    return { cells: scored, mode: 'customFixed' };
  }
  if (scored.length <= 180) {
    return { cells: scored, mode: 'grid30' };
  }
  return { cells: scored, mode: 'grid28' };
}

function buildModelRows(stats: TrafficStatsPayload, unknownLabel: string): ModelRow[] {
  const raw = stats.breakdowns?.models;
  if (!Array.isArray(raw) || raw.length === 0) return [];

  const map = new Map<
    string,
    {
      model: string;
      tokens: number;
      calls: number;
      errors: number;
      cacheRead: number;
      input: number;
      cacheWrite: number;
      meteredCalls: number;
      costUsd: number;
    }
  >();

  for (const row of raw) {
    const rawKey = typeof row.key === 'string' && row.key ? row.key : '~unknown';
    const hashIdx = rawKey.indexOf('#');
    const baseModel = hashIdx >= 0 ? rawKey.slice(0, hashIdx) : rawKey;
    const tokens = totalTokensOf(row);
    const existing = map.get(baseModel);
    if (existing) {
      existing.tokens += tokens;
      existing.calls += num(row.calls);
      existing.errors += num(row.errors);
      existing.cacheRead += num(row.cacheRead);
      existing.input += num(row.input);
      existing.cacheWrite += num(row.cacheWrite);
      existing.meteredCalls += num(row.meteredCalls);
      existing.costUsd += num(row.costUsd);
    } else {
      map.set(baseModel, {
        model: baseModel,
        tokens,
        calls: num(row.calls),
        errors: num(row.errors),
        cacheRead: num(row.cacheRead),
        input: num(row.input),
        cacheWrite: num(row.cacheWrite),
        meteredCalls: num(row.meteredCalls),
        costUsd: num(row.costUsd),
      });
    }
  }

  const list = [...map.values()].sort((a, b) => b.tokens - a.tokens || b.calls - a.calls);
  const grandTokens = list.reduce((sum, r) => sum + r.tokens, 0);

  return list.map((item) => {
    const prompt = item.input + item.cacheRead + item.cacheWrite;
    return {
      ...item,
      label: item.model === '~unknown' ? unknownLabel : item.model,
      hitPct: prompt > 0 ? (item.cacheRead / prompt) * 100 : null,
      sharePct: grandTokens > 0 ? (item.tokens / grandTokens) * 100 : 0,
    };
  });
}

function formatTooltipLine(cell: HeatmapCell, copy: CopyBundle): string {
  const label = formatCellLabel(cell);
  if (cell.calls <= 0) {
    return `${label} · ${cell.isFuture ? copy.futureSlot : copy.noCalls}`;
  }
  const parts = [label, `${fmtCompactTokens(cell.tokens)} tok`, copy.callsUnit(fmtInt(cell.calls))];
  if (cell.hitPct != null) {
    parts.push(`${copy.tipHitShort} ${Math.round(cell.hitPct)}%`);
  }
  if (cell.meteredCalls > 0) {
    parts.push(`≈ $${fmtUsd(cell.costUsd)}`);
  }
  return parts.join(' · ');
}

function ClampedTooltip({
  tip,
  copy,
}: {
  tip: TooltipState;
  copy: CopyBundle;
}): React.ReactElement | null {
  const tipRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; ready: boolean }>({
    left: -9999,
    top: -9999,
    ready: false,
  });

  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!el) return;
    const tr = el.getBoundingClientRect();
    const ar = tip.anchorRect;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 10;
    const idealLeft = ar.left + ar.width / 2 - tr.width / 2;
    const clampedLeft = Math.max(pad, Math.min(vw - tr.width - pad, idealLeft));
    let top = ar.top - tr.height - 8;
    if (top < pad) {
      top = Math.min(vh - tr.height - pad, ar.bottom + 8);
    }
    setPos({ left: Math.round(clampedLeft), top: Math.round(top), ready: true });
  }, [tip]);

  const text = formatTooltipLine(tip.cell, copy);

  return createPortal(
    <div
      ref={tipRef}
      role="tooltip"
      className="kx-hu-tip"
      data-kx-hu-tip=""
      style={{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        opacity: pos.ready ? 1 : 0,
      }}
    >
      {text}
    </div>,
    document.body,
  );
}

export function HomeUsageHeatmap({
  client,
  locale,
  BrandIcon,
  compact,
}: HomeUsageHeatmapProps): React.ReactElement {
  const loc = normalizeLocale(locale);
  const copy = COPY[loc];

  const [view, setView] = useState<ViewTab>('overview');
  const [range, setRange] = useState<RangePreset>('all');
  const [customFrom, setCustomFrom] = useState<string>(defaultCustomFromDate);
  const [customTo, setCustomTo] = useState<string>('');
  const [stats, setStats] = useState<TrafficStatsPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState<number>(0);
  const [modelsExpanded, setModelsExpanded] = useState<boolean>(false);
  const [tip, setTip] = useState<TooltipState | null>(null);

  const reqSeqRef = useRef<number>(0);
  const versionRef = useRef<string | undefined>(undefined);
  const lastQuerySigRef = useRef<string>('');

  const resolvedWindow = useMemo(
    () => resolveRangeWindow(range, customFrom, customTo),
    [range, customFrom, customTo],
  );

  const isCustomInvalid = range === 'custom' && resolvedWindow === null;

  const fetchStats = useCallback(
    (silent: boolean) => {
      if (!client) return;
      const win = resolveRangeWindow(range, customFrom, customTo, new Date());
      if (!win) {
        setLoading(false);
        return;
      }

      const querySig = `${range}|${customFrom}|${customTo}|${win.bucket}`;
      const sameQuery = querySig === lastQuerySigRef.current;
      if (!sameQuery) {
        versionRef.current = undefined;
        lastQuerySigRef.current = querySig;
      }

      const seq = ++reqSeqRef.current;
      const reqId = `home-usage-${Date.now().toString(36)}-${seq}`;
      if (!silent) {
        setLoading(true);
        setError(null);
      }

      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let unsub: (() => void) | null = null;

      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (unsub) {
          unsub();
          unsub = null;
        }
      };

      unsub = client.onFrame((frame) => {
        if (!frame || typeof frame !== 'object') return;
        if (frame.type === 'trafficStatsSame' && frame.reqId === reqId) {
          finish();
          if (reqSeqRef.current !== seq) return;
          if (typeof frame.version === 'string') versionRef.current = frame.version;
          setLoading(false);
          setError(null);
          return;
        }
        if (frame.type === 'trafficStats' && frame.reqId === reqId) {
          finish();
          if (reqSeqRef.current !== seq) return;
          const payload = frame.stats as TrafficStatsPayload | undefined;
          if (payload && typeof payload === 'object') {
            versionRef.current = typeof payload.version === 'string' ? payload.version : undefined;
            setStats(payload);
            setError(null);
          } else {
            setError(copy.loadError);
          }
          setLoading(false);
          return;
        }
        if (frame.type === 'error' && (frame.clientRef === reqId || frame.reqId === reqId)) {
          finish();
          if (reqSeqRef.current !== seq) return;
          if (!silent) {
            setError(typeof frame.message === 'string' && frame.message ? frame.message : copy.loadError);
          }
          setLoading(false);
        }
      });

      timer = setTimeout(() => {
        finish();
        if (reqSeqRef.current !== seq) return;
        if (!silent) setError(copy.loadError);
        setLoading(false);
      }, 12000);

      try {
        const frame: Record<string, unknown> = {
          type: 'getTrafficStats',
          fromMs: win.fromMs,
          toMs: win.toMs,
          bucket: win.bucket,
          groupBy: 'model',
          reqId,
          tz: -new Date().getTimezoneOffset(),
        };
        if (silent && sameQuery && versionRef.current) {
          frame.have = versionRef.current;
        }
        client.post(frame);
      } catch (err) {
        finish();
        if (reqSeqRef.current === seq) {
          if (!silent) {
            setError(err instanceof Error && err.message ? err.message : copy.loadError);
          }
          setLoading(false);
        }
      }

      return () => {
        finish();
      };
    },
    [client, range, customFrom, customTo, copy.loadError],
  );

  useEffect(() => {
    setTip(null);
    if (!client) {
      setLoading(false);
      return;
    }
    if (isCustomInvalid) {
      setLoading(false);
      return;
    }
    const cleanup = fetchStats(false);
    return () => {
      if (cleanup) cleanup();
    };
  }, [client, isCustomInvalid, fetchStats, retryNonce]);

  useEffect(() => {
    if (!client || isCustomInvalid) return;
    let activeCleanup: (() => void) | undefined;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') {
        activeCleanup?.();
        activeCleanup = fetchStats(true);
      }
    }, 60000);
    return () => {
      clearInterval(id);
      activeCleanup?.();
    };
  }, [client, isCustomInvalid, fetchStats]);

  useEffect(() => {
    if (!tip) return;
    const clear = () => setTip(null);
    window.addEventListener('resize', clear);
    window.addEventListener('scroll', clear, true);
    return () => {
      window.removeEventListener('resize', clear);
      window.removeEventListener('scroll', clear, true);
    };
  }, [tip]);

  const totals = stats?.totals ?? null;
  const totalTokens = totalTokensOf(totals);
  const totalCalls = num(totals?.calls);
  const totalErrors = num(totals?.errors);
  const totalCacheRead = num(totals?.cacheRead);
  const totalMetered = num(totals?.meteredCalls);
  const totalCostUsd = num(totals?.costUsd);
  const hitPct = cacheHitPctOf(totals);

  const heatmap = useMemo(
    () => (stats ? buildHeatmapCells(stats, range) : null),
    [stats, range],
  );

  const modelRows = useMemo(
    () => (stats ? buildModelRows(stats, copy.unknownModel) : []),
    [stats, copy.unknownModel],
  );

  const rangeSpanText = useMemo(() => {
    if (!stats) return '';
    if (stats.bucket === 'hour') {
      return `${formatLocalDate(new Date(stats.fromMs))} · 00:00–23:00`;
    }
    const start = formatLocalDate(new Date(stats.fromMs));
    const end = formatLocalDate(new Date(stats.toMs));
    return start === end ? start : `${start} ~ ${end}`;
  }, [stats]);

  const visibleModels = modelsExpanded ? modelRows : modelRows.slice(0, 6);
  const hiddenModelCount = Math.max(0, modelRows.length - 6);

  const ranges: Array<[RangePreset, string]> = [
    ['all', copy.rangeAll],
    ['90d', copy.range90d],
    ['30d', copy.range30d],
    ['7d', copy.range7d],
    ['today', copy.rangeToday],
    ['custom', copy.rangeCustom],
  ];

  const handleCellEnter = (cell: HeatmapCell, el: HTMLElement) => {
    setTip({ cell, anchorRect: el.getBoundingClientRect() });
  };

  return (
    <div className="kx-hu-wrap" data-kx-home-usage="">
      <h2 className="kx-hu-title">
        {BrandIcon ? (
          <BrandIcon brand="jay" size={compact ? 24 : 28} className="kx-hu-logo" />
        ) : null}
        <span>{copy.headline}</span>
      </h2>

      <div className="kx-hu-card" data-loading={loading ? 'true' : undefined}>
        {/* Top Bar: Left [概述 | 模型], Right [全部 | 90 天 | 30 天 | 7 天 | 今天 | 自定义] */}
        <div className="kx-hu-bar">
          <div className="kx-hu-seg" role="tablist" aria-label="Usage view">
            <button
              type="button"
              role="tab"
              aria-selected={view === 'overview'}
              data-kx-hu-tab="overview"
              className={view === 'overview' ? 'is-on' : ''}
              onClick={() => setView('overview')}
            >
              {copy.tabOverview}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'models'}
              data-kx-hu-tab="models"
              className={view === 'models' ? 'is-on' : ''}
              onClick={() => setView('models')}
            >
              {copy.tabModels}
            </button>
          </div>

          <div className="kx-hu-seg" role="group" aria-label="Time range">
            {ranges.map(([key, label]) => (
              <button
                key={key}
                type="button"
                data-kx-hu-range={key}
                aria-pressed={range === key}
                className={range === key ? 'is-on' : ''}
                onClick={() => {
                  setRange(key);
                  setModelsExpanded(false);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Custom date inputs when `自定义` is active */}
        {range === 'custom' && (
          <div className="kx-hu-custom" data-kx-hu-custom="">
            <label className="kx-hu-date-field">
              <span>{copy.customFrom}</span>
              <input
                type="date"
                value={customFrom}
                max={formatLocalDate(new Date())}
                onChange={(ev) => setCustomFrom(ev.target.value)}
              />
            </label>
            <label className="kx-hu-date-field">
              <span>{copy.customTo}</span>
              <input
                type="date"
                value={customTo}
                min={customFrom || undefined}
                max={formatLocalDate(new Date())}
                placeholder={copy.customToPlaceholder}
                onChange={(ev) => setCustomTo(ev.target.value)}
              />
            </label>
            {isCustomInvalid && (
              <div className="kx-hu-custom-err" role="alert">
                {copy.customInvalid}
              </div>
            )}
          </div>
        )}

        {/* Body States: Connecting / Error / Skeleton / Real Data */}
        {!client ? (
          <div className="kx-hu-state" data-kx-hu-state="connecting">
            {copy.connecting}
          </div>
        ) : error && !stats ? (
          <div className="kx-hu-state is-err" data-kx-hu-state="error">
            <span>{error}</span>
            <button
              type="button"
              className="kx-hu-retry"
              onClick={() => setRetryNonce((n) => n + 1)}
            >
              {copy.retry}
            </button>
          </div>
        ) : loading && !stats ? (
          <div className="kx-hu-skel" data-kx-hu-state="loading" aria-busy="true">
            <div className="kx-hu-kpis">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="kx-hu-kpi is-skel">
                  <span className="kx-hu-skel-line is-sm" />
                  <span className="kx-hu-skel-line is-lg" />
                </div>
              ))}
            </div>
            <div className="kx-hu-skel-grid" />
          </div>
        ) : stats ? (
          <>
            {error && (
              <div className="kx-hu-inline-err">
                <span>{error}</span>
                <button
                  type="button"
                  className="kx-hu-retry"
                  onClick={() => setRetryNonce((n) => n + 1)}
                >
                  {copy.retry}
                </button>
              </div>
            )}

            {/* 4 Real KPI Cards — Clean dev-v4 2-line style (exact detail in native title) */}
            <div className="kx-hu-kpis" data-kx-hu-kpis="">
              <div className="kx-hu-kpi" title={fmtInt(totalTokens)}>
                <span className="kx-hu-kpi-lbl">{copy.kpiTokens}</span>
                <span className="kx-hu-kpi-val" data-kx-kpi="tokens">
                  {totalCalls === 0 ? '0' : fmtCompactTokens(totalTokens)}
                </span>
              </div>

              <div
                className="kx-hu-kpi"
                title={copy.cacheReadSub(totalCalls === 0 ? '0' : fmtCompactTokens(totalCacheRead))}
              >
                <span className="kx-hu-kpi-lbl">{copy.kpiCacheHit}</span>
                <span className="kx-hu-kpi-val" data-kx-kpi="cacheHit">
                  {fmtHitPct(hitPct)}
                </span>
              </div>

              <div className="kx-hu-kpi" title={copy.costSub}>
                <span className="kx-hu-kpi-lbl">{copy.kpiCost}</span>
                <span className="kx-hu-kpi-val" data-kx-kpi="cost">
                  {totalCalls === 0 || totalMetered === 0 ? '—' : `≈ $${fmtUsd(totalCostUsd)}`}
                </span>
              </div>

              <div
                className="kx-hu-kpi"
                title={totalErrors > 0 ? copy.failedCallsSub(fmtInt(totalErrors)) : fmtInt(totalCalls)}
              >
                <span className="kx-hu-kpi-lbl">{copy.kpiCalls}</span>
                <span className="kx-hu-kpi-val" data-kx-kpi="calls">
                  {fmtInt(totalCalls)}
                </span>
              </div>
            </div>

            {/* View 1: Overview Real Heatmap (exact dev-v4 micro-square density) */}
            {view === 'overview' && heatmap && (
              <div className="kx-hu-hm-section" data-kx-hu-view="overview">
                <div
                  className={`kx-hu-grid is-${heatmap.mode}`}
                  data-kx-hu-grid={heatmap.mode}
                  onMouseLeave={() => setTip(null)}
                >
                  {heatmap.cells.map((cell) => (
                    <button
                      key={cell.key}
                      type="button"
                      className={`kx-hu-cell${cell.isFuture ? ' is-future' : ''}`}
                      data-kx-hu-cell=""
                      data-lv={String(cell.level)}
                      data-calls={String(cell.calls)}
                      data-tokens={String(cell.tokens)}
                      aria-label={formatTooltipLine(cell, copy)}
                      onMouseEnter={(ev) => handleCellEnter(cell, ev.currentTarget)}
                      onFocus={(ev) => handleCellEnter(cell, ev.currentTarget)}
                      onBlur={() => setTip(null)}
                    >
                      {heatmap.mode === 'row7' && (
                        <span className="kx-hu-cell-cap">{formatShortDayCaption(cell.ts)}</span>
                      )}
                    </button>
                  ))}
                </div>

                {heatmap.mode === 'hourly' && (
                  <div className="kx-hu-hour-axis" aria-hidden="true">
                    <span>00:00</span>
                    <span>06:00</span>
                    <span>12:00</span>
                    <span>18:00</span>
                    <span>23:00</span>
                  </div>
                )}

                <div className="kx-hu-foot">
                  <span
                    className="kx-hu-span"
                    data-kx-hu-state={totalCalls === 0 ? 'empty' : undefined}
                  >
                    {totalCalls === 0 ? copy.emptyNotice : rangeSpanText}
                  </span>
                  <span className="kx-hu-legend" aria-hidden="true">
                    <span>{copy.legendLess}</span>
                    <i data-lv="0" />
                    <i data-lv="1" />
                    <i data-lv="2" />
                    <i data-lv="3" />
                    <i data-lv="4" />
                    <span>{copy.legendMore}</span>
                  </span>
                </div>
              </div>
            )}

            {/* View 2: Models Real Breakdown (dev-v4 horizontal bar style) */}
            {view === 'models' && (
              <div className="kx-hu-models" data-kx-hu-view="models">
                {modelRows.length === 0 ? (
                  <div className="kx-hu-state" data-kx-hu-state="empty">
                    {copy.emptyModels}
                  </div>
                ) : (
                  <>
                    <div className="kx-hu-model-list">
                      {visibleModels.map((row) => (
                        <div
                          key={row.model}
                          className="kx-hu-model-row"
                          data-kx-hu-model={row.model}
                          title={`${row.label} · ${fmtInt(row.tokens)} tok · ${copy.callsUnit(
                            fmtInt(row.calls),
                          )} · ${copy.tipHitShort} ${fmtHitPct(row.hitPct)}`}
                        >
                          <span className="kx-hu-model-name">{row.label}</span>
                          <span className="kx-hu-model-track" aria-hidden="true">
                            <span
                              className="kx-hu-model-fill"
                              style={{
                                width: `${Math.max(row.tokens > 0 ? 2 : 0, Math.min(100, row.sharePct))}%`,
                              }}
                            />
                          </span>
                          <span className="kx-hu-model-num">{fmtCompactTokens(row.tokens)}</span>
                          <span className="kx-hu-model-share">{fmtSharePct(row.sharePct)}</span>
                          <span className="kx-hu-model-cost">
                            {row.meteredCalls > 0 ? `$${fmtUsd(row.costUsd)}` : '—'}
                          </span>
                        </div>
                      ))}
                    </div>
                    {hiddenModelCount > 0 && (
                      <button
                        type="button"
                        className="kx-hu-more-btn"
                        onClick={() => setModelsExpanded((v) => !v)}
                      >
                        {modelsExpanded ? copy.showLessModels : copy.showMoreModels(hiddenModelCount)}
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </>
        ) : null}
      </div>

      {tip && <ClampedTooltip tip={tip} copy={copy} />}
    </div>
  );
}
