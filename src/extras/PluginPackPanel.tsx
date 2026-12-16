/**
 * Kitsune Native Plugin Pack Panels & One-Click Model Sync UI:
 *   1. `PluginPackCardAction`     — Compact card bottom bar (`打开面板 ›` + sync status pill)
 *                                   mounted inside enabled installed Plugin Pack cards (`vwe`).
 *   2. `PluginPackDrawerSection`  — Live daemon + model connection card mounted near the top
 *                                   of the right-side Plugin Pack detail drawer (`nC`).
 *   3. `PluginPackModelsSection`  — Native Settings -> Models card right below `ModelShareSection`
 *                                   showing enabled model-sync plugin packs with 1-click sync.
 *   4. `PluginPackPanelModal` &   — Singleton portaled large modal (`min(1180px, 94vw) x min(840px, 90vh)`)
 *      `PluginPackPanelModalHost`   housing the persistent embedded Web Panel iframe (Tab 1) and
 *                                   Native One-Click Model Sync configurator (Tab 2).
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  PluginModelSyncMode,
  PluginModelSyncProtocol,
  PluginPanelAccountSourceSummary,
  PluginPanelAgentOption,
  PluginPanelAppearanceTokens,
  PluginPanelClientMessage,
  PluginPanelHostMessage,
  PluginPanelModelCatalog,
  PluginPanelModelItem,
  PluginPanelModelSource,
  PluginPanelProfileCapacity,
  PluginPanelSummary,
  PluginPanelSyncState,
  PluginPanelTestResponse,
} from '../../shared/plugin-panel-types';
import {
  canOpenExternal,
  controlPluginPanelDaemon,
  disconnectPluginPanelModels,
  getPluginPanelModels,
  listPluginPanels,
  normalizeLocale,
  openExternalUrl,
  openPluginPanel,
  syncPluginPanelModels,
  testPluginPanelModel,
  type ExtrasLocale,
} from './api';
import { formatContextWindow, type KitsuneWsClientLike } from './ModelShareModal';

export type PluginPanelModalTab = 'panel' | 'models';

export type PluginPanelToastFn = (msg: string, ok?: boolean) => void;

export interface PluginPackCardActionProps {
  pluginId: string;
  enabled: boolean;
  locale?: string;
  client?: KitsuneWsClientLike | null;
  toast?: PluginPanelToastFn | null;
}

export interface PluginPackDrawerSectionProps {
  pluginId: string;
  installed?: boolean;
  enabled: boolean;
  locale?: string;
  client?: KitsuneWsClientLike | null;
  toast?: PluginPanelToastFn | null;
  onEnable?: (() => void) | null;
}

export interface PluginPackModelsSectionProps {
  locale?: string;
  client?: KitsuneWsClientLike | null;
  toast?: PluginPanelToastFn | null;
}

export interface PluginPackPanelModalHostProps {
  locale?: string;
  client?: KitsuneWsClientLike | null;
  toast?: PluginPanelToastFn | null;
}

// ---------------------------------------------------------------------------
// 1. Shared Lightweight Store (`pluginPanelStore`) + Global Modal Controller
// ---------------------------------------------------------------------------

export interface PluginPanelStoreSnapshot {
  panels: PluginPanelSummary[];
  loading: boolean;
  error: string | null;
  loadedAt: number;
  lastAttemptAt: number;
}

const PANEL_STORE_BACKOFF_MS = [2000, 5000, 15000, 30000] as const;

let panelStoreSnap: PluginPanelStoreSnapshot = {
  panels: [],
  loading: false,
  error: null,
  loadedAt: 0,
  lastAttemptAt: 0,
};
let panelStoreInflight: Promise<PluginPanelSummary[]> | null = null;
let panelStoreFailCount = 0;
let panelStoreNextRetryAt = 0;
let panelStoreRetryTimer: ReturnType<typeof setTimeout> | null = null;
const panelStoreListeners = new Set<() => void>();

function clearPanelStoreRetryTimer(): void {
  if (panelStoreRetryTimer !== null) {
    clearTimeout(panelStoreRetryTimer);
    panelStoreRetryTimer = null;
  }
}

function emitPanelStore(): void {
  for (const fn of panelStoreListeners) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

function schedulePanelStoreRetry(): void {
  clearPanelStoreRetryTimer();
  if (panelStoreListeners.size === 0) return;
  if (panelStoreFailCount <= 0 || panelStoreFailCount > PANEL_STORE_BACKOFF_MS.length) return;
  const delay = PANEL_STORE_BACKOFF_MS[panelStoreFailCount - 1];
  panelStoreNextRetryAt = Date.now() + delay;
  panelStoreRetryTimer = setTimeout(() => {
    panelStoreRetryTimer = null;
    if (panelStoreListeners.size === 0 || panelStoreSnap.loadedAt > 0 || panelStoreSnap.loading) {
      return;
    }
    void pluginPanelStore.load(false).catch(() => {
      // backoff already updated inside load()
    });
  }, delay);
}

export const pluginPanelStore = {
  getSnapshot(): PluginPanelStoreSnapshot {
    return panelStoreSnap;
  },

  subscribe(listener: () => void): () => void {
    panelStoreListeners.add(listener);
    return () => {
      panelStoreListeners.delete(listener);
      if (panelStoreListeners.size === 0) {
        clearPanelStoreRetryTimer();
      }
    };
  },

  upsertSummary(summary: PluginPanelSummary | null | undefined): void {
    if (!summary || !summary.pluginId) return;
    const idx = panelStoreSnap.panels.findIndex((p) => p.pluginId === summary.pluginId);
    const nextPanels =
      idx === -1
        ? [...panelStoreSnap.panels, summary]
        : panelStoreSnap.panels.map((p, i) => (i === idx ? summary : p));
    panelStoreFailCount = 0;
    panelStoreNextRetryAt = 0;
    clearPanelStoreRetryTimer();
    panelStoreSnap = {
      ...panelStoreSnap,
      panels: nextPanels,
      loadedAt: Date.now(),
      error: null,
    };
    emitPanelStore();
  },

  async load(force = false): Promise<PluginPanelSummary[]> {
    const now = Date.now();
    if (!force && panelStoreSnap.loadedAt > 0 && now - panelStoreSnap.loadedAt < 3000) {
      return panelStoreSnap.panels;
    }
    if (panelStoreInflight && !force) {
      return panelStoreInflight;
    }
    if (!force && panelStoreNextRetryAt > now) {
      return panelStoreSnap.panels;
    }
    if (force) {
      clearPanelStoreRetryTimer();
      panelStoreNextRetryAt = 0;
    }
    panelStoreSnap = { ...panelStoreSnap, loading: true, error: null, lastAttemptAt: now };
    emitPanelStore();

    const promise = listPluginPanels()
      .then((res) => {
        const panels = Array.isArray(res?.panels) ? res.panels : [];
        panelStoreFailCount = 0;
        panelStoreNextRetryAt = 0;
        clearPanelStoreRetryTimer();
        panelStoreSnap = {
          panels,
          loading: false,
          error: null,
          loadedAt: Date.now(),
          lastAttemptAt: now,
        };
        emitPanelStore();
        return panels;
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        panelStoreFailCount += 1;
        panelStoreSnap = {
          ...panelStoreSnap,
          loading: false,
          error: msg,
          lastAttemptAt: now,
        };
        const backoffIdx = Math.min(panelStoreFailCount - 1, PANEL_STORE_BACKOFF_MS.length - 1);
        panelStoreNextRetryAt = Date.now() + PANEL_STORE_BACKOFF_MS[backoffIdx];
        schedulePanelStoreRetry();
        emitPanelStore();
        throw err;
      })
      .finally(() => {
        if (panelStoreInflight === promise) {
          panelStoreInflight = null;
        }
      });

    panelStoreInflight = promise;
    return promise;
  },

  reset(): void {
    clearPanelStoreRetryTimer();
    panelStoreInflight = null;
    panelStoreFailCount = 0;
    panelStoreNextRetryAt = 0;
    panelStoreSnap = { panels: [], loading: false, error: null, loadedAt: 0, lastAttemptAt: 0 };
    emitPanelStore();
  },
};

function usePluginPanelsStore(): PluginPanelStoreSnapshot {
  const [snap, setSnap] = useState<PluginPanelStoreSnapshot>(() => pluginPanelStore.getSnapshot());
  useEffect(() => {
    setSnap(pluginPanelStore.getSnapshot());
    return pluginPanelStore.subscribe(() => {
      setSnap(pluginPanelStore.getSnapshot());
    });
  }, []);
  return snap;
}

// Global Modal Event Bus + Singleton Host Ownership
interface ModalBusState {
  open: boolean;
  pluginId: string | null;
  initialTab: PluginPanelModalTab;
  openSeq: number;
  locale?: string;
  client: KitsuneWsClientLike | null;
  toast: PluginPanelToastFn | null;
}

let modalBusState: ModalBusState = {
  open: false,
  pluginId: null,
  initialTab: 'panel',
  openSeq: 0,
  locale: undefined,
  client: null,
  toast: null,
};
const modalBusListeners = new Set<() => void>();

// Track latest runtime client/toast from any mounted Kitsune host so WS refresh & toasts always work
let ambientClient: KitsuneWsClientLike | null = null;
let ambientToast: PluginPanelToastFn | null = null;
let ambientLocale: string | undefined;

function registerAmbientContext(
  client?: KitsuneWsClientLike | null,
  toast?: PluginPanelToastFn | null,
  locale?: string,
): void {
  if (client) ambientClient = client;
  if (toast) ambientToast = toast;
  if (locale) ambientLocale = locale;
}

function emitModalBus(): void {
  for (const fn of modalBusListeners) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

export function openPluginPanelModal(
  pluginId: string,
  initialTab: PluginPanelModalTab = 'panel',
  ctx?: {
    locale?: string;
    client?: KitsuneWsClientLike | null;
    toast?: PluginPanelToastFn | null;
  },
): void {
  if (!pluginId) return;
  registerAmbientContext(ctx?.client, ctx?.toast, ctx?.locale);
  modalBusState = {
    open: true,
    pluginId,
    initialTab,
    openSeq: modalBusState.openSeq + 1,
    locale: ctx?.locale ?? ambientLocale ?? modalBusState.locale,
    client: ctx?.client ?? ambientClient ?? modalBusState.client,
    toast: ctx?.toast ?? ambientToast ?? modalBusState.toast,
  };
  emitModalBus();
}

export function closePluginPanelModal(): void {
  if (!modalBusState.open) return;
  modalBusState = {
    ...modalBusState,
    open: false,
  };
  emitModalBus();
}

function useModalBusState(): ModalBusState {
  const [st, setSt] = useState<ModalBusState>(() => modalBusState);
  useEffect(() => {
    setSt(modalBusState);
    const fn = () => setSt(modalBusState);
    modalBusListeners.add(fn);
    return () => {
      modalBusListeners.delete(fn);
    };
  }, []);
  return st;
}

// Singleton portal dedup registry so even when multiple Cards + Drawer + ModelsSection
// are mounted simultaneously, only ONE PluginPackPanelModal is ever portaled.
let nextHostId = 1;
let activeHostOwnerId: number | null = null;
const registeredHostIds: number[] = [];
const hostOwnerListeners = new Set<() => void>();

function emitHostOwner(): void {
  for (const fn of hostOwnerListeners) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

function useSingletonHostOwnership(): boolean {
  const hostIdRef = useRef<number>(0);
  if (hostIdRef.current === 0) {
    hostIdRef.current = nextHostId++;
  }
  const myId = hostIdRef.current;

  const [isOwner, setIsOwner] = useState<boolean>(() => activeHostOwnerId === myId);

  useLayoutEffect(() => {
    const onOwnerChange = () => {
      setIsOwner(activeHostOwnerId === myId);
    };
    hostOwnerListeners.add(onOwnerChange);
    registeredHostIds.push(myId);
    if (activeHostOwnerId === null) {
      activeHostOwnerId = myId;
      emitHostOwner();
    } else {
      setIsOwner(activeHostOwnerId === myId);
    }

    return () => {
      hostOwnerListeners.delete(onOwnerChange);
      const idx = registeredHostIds.indexOf(myId);
      if (idx !== -1) registeredHostIds.splice(idx, 1);
      if (activeHostOwnerId === myId) {
        activeHostOwnerId = registeredHostIds[0] ?? null;
        emitHostOwner();
      }
    };
  }, [myId]);

  return isOwner;
}

// ---------------------------------------------------------------------------
// 2. Theme Observer (`<html data-theme>` + CSS tokens) & WS Refresh Helpers
// ---------------------------------------------------------------------------

interface KitsuneThemeState {
  base: 'dark' | 'light';
  themeName: string;
  tokens: PluginPanelAppearanceTokens;
  tokensKey: string;
}

const SAFE_CSS_COLOR_RE = /^(#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla|color-mix)\([^;{}<>]{1,120}\))$/;
const CSS_VAR_REF_RE = /^var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*(.+))?\)$/;

function resolveCssColorValue(
  style: CSSStyleDeclaration,
  raw: string,
  depth = 0,
): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || depth > 4) return undefined;
  if (SAFE_CSS_COLOR_RE.test(trimmed)) return trimmed;
  const match = CSS_VAR_REF_RE.exec(trimmed);
  if (!match) return undefined;
  const referenced = style.getPropertyValue(match[1]).trim();
  if (referenced) {
    const resolved = resolveCssColorValue(style, referenced, depth + 1);
    if (resolved) return resolved;
  }
  if (match[2]) {
    return resolveCssColorValue(style, match[2], depth + 1);
  }
  return undefined;
}

function pickCssToken(style: CSSStyleDeclaration, names: readonly string[]): string | undefined {
  for (const name of names) {
    const raw = style.getPropertyValue(name);
    if (!raw) continue;
    const resolved = resolveCssColorValue(style, raw);
    if (resolved) return resolved;
  }
  return undefined;
}

function readKitsuneAppearanceTokens(base: 'dark' | 'light'): PluginPanelAppearanceTokens {
  if (typeof document === 'undefined' || typeof window === 'undefined' || !window.getComputedStyle) {
    return {};
  }
  const style = window.getComputedStyle(document.documentElement);
  const bg = pickCssToken(style, ['--surface-0', '--th-surface']);
  const bgSoft = pickCssToken(style, ['--surface-1', '--th-panel-alt']);
  const card = pickCssToken(style, ['--surface-2', '--th-panel', '--surface-elev']);
  const surface0 = pickCssToken(style, ['--surface-0']);
  const surface1 = pickCssToken(style, ['--surface-1']);
  const surface2 = pickCssToken(style, ['--surface-2']);
  const fg = pickCssToken(style, ['--th-fg', '--th-fg-1', '--th-fg-2']);
  const muted = pickCssToken(style, ['--th-fg-4', '--th-fg-3']);
  const subtle = pickCssToken(style, ['--th-fg-faint', '--th-fg-5', '--th-fg-4']);
  const border = pickCssToken(style, ['--edge-subtle', '--edge-default']);
  const borderStrong = pickCssToken(style, ['--edge-strong', '--edge-default']);
  const accent = pickCssToken(style, ['--brand-cta']);
  const explicitAccentHover = pickCssToken(style, ['--brand-cta-hover', '--brand-cta-h']);
  const accentHover =
    explicitAccentHover ??
    (accent
      ? `color-mix(in srgb, ${accent} 88%, ${base === 'dark' ? '#ffffff' : '#000000'})`
      : undefined);
  const onAccent = pickCssToken(style, ['--brand-cta-fg']);
  const brandInk = pickCssToken(style, ['--brand-cta-fg', '--brand-cta-ink']);
  const ok = pickCssToken(style, ['--th-ok']);
  const okFg = pickCssToken(style, ['--th-ok-fg']);
  const warn = pickCssToken(style, ['--th-warn']);
  const danger = pickCssToken(style, ['--th-err']);

  const tokens: PluginPanelAppearanceTokens = {};
  if (bg) tokens.bg = bg;
  if (bgSoft) tokens.bgSoft = bgSoft;
  if (card) tokens.card = card;
  if (surface0) tokens.surface0 = surface0;
  if (surface1) tokens.surface1 = surface1;
  if (surface2) tokens.surface2 = surface2;
  if (fg) tokens.fg = fg;
  if (muted) tokens.muted = muted;
  if (subtle) tokens.subtle = subtle;
  if (border) tokens.border = border;
  if (borderStrong) tokens.borderStrong = borderStrong;
  if (accent) tokens.accent = accent;
  if (accentHover && SAFE_CSS_COLOR_RE.test(accentHover)) tokens.accentHover = accentHover;
  if (onAccent) tokens.onAccent = onAccent;
  if (brandInk) tokens.brandInk = brandInk;
  if (ok) tokens.ok = ok;
  if (okFg) tokens.okFg = okFg;
  if (warn) tokens.warn = warn;
  if (danger) tokens.danger = danger;
  return tokens;
}

function readCurrentKitsuneThemeState(): KitsuneThemeState {
  if (typeof document === 'undefined') {
    return { base: 'dark', themeName: '', tokens: {}, tokensKey: '{}' };
  }
  const attr = document.documentElement.getAttribute('data-theme');
  let base: 'dark' | 'light';
  if (attr === 'dark') {
    base = 'dark';
  } else if (attr === 'light') {
    base = 'light';
  } else if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    base = 'dark';
  } else {
    base = 'light';
  }
  const themeName = (
    document.documentElement.getAttribute('data-theme-name') ??
    document.body?.getAttribute('data-theme-name') ??
    ''
  ).trim();
  const tokens = readKitsuneAppearanceTokens(base);
  return {
    base,
    themeName,
    tokens,
    tokensKey: JSON.stringify(tokens),
  };
}

function useKitsuneTheme(): KitsuneThemeState {
  const [theme, setTheme] = useState<KitsuneThemeState>(() => readCurrentKitsuneThemeState());

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const sync = () => {
      const next = readCurrentKitsuneThemeState();
      setTheme((prev) =>
        prev.base === next.base && prev.themeName === next.themeName && prev.tokensKey === next.tokensKey
          ? prev
          : next,
      );
    };
    sync();

    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(sync);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme', 'data-theme-name', 'class'],
      });
      if (document.body) {
        observer.observe(document.body, {
          attributes: true,
          attributeFilter: ['data-theme', 'data-theme-name', 'class'],
        });
      }
    }

    const mql =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    const onMediaChange = () => {
      if (!document.documentElement.getAttribute('data-theme')) {
        sync();
      }
    };
    if (mql) {
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', onMediaChange);
      } else if (typeof mql.addListener === 'function') {
        mql.addListener(onMediaChange);
      }
    }

    return () => {
      observer?.disconnect();
      if (mql) {
        if (typeof mql.removeEventListener === 'function') {
          mql.removeEventListener('change', onMediaChange);
        } else if (typeof mql.removeListener === 'function') {
          mql.removeListener(onMediaChange);
        }
      }
    };
  }, []);

  return theme;
}

function dispatchPluginAccountsDirty(pluginId: string | null | undefined): void {
  if (!pluginId || typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') {
    return;
  }
  try {
    window.dispatchEvent(
      new CustomEvent('kitsune:plugin-accounts-dirty', { detail: { pluginId } }),
    );
  } catch {
    // ignore event dispatch failure
  }
}

function formatCompactHost(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host || url;
  } catch {
    return url.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  }
}

function areStringSetsEqual(a: readonly string[], b: readonly string[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) return false;
  for (const item of setA) {
    if (!setB.has(item)) return false;
  }
  return true;
}

function notifyModelLayerRefresh(
  client: KitsuneWsClientLike | null | undefined,
  affectedAgents?: string[],
): void {
  const targetClient = client ?? ambientClient;
  if (!targetClient?.post) return;
  try {
    targetClient.post({ type: 'getModelLayer', balances: true });
  } catch {
    // ignore transient ws error
  }
  if (affectedAgents && affectedAgents.length > 0) {
    for (const ag of affectedAgents) {
      const clean = ag.trim();
      if (!clean) continue;
      try {
        targetClient.post({ type: 'getCatalog', agent: clean, refresh: true });
      } catch {
        // ignore transient ws error
      }
    }
  }
}

function resolveOrigin(url: string | null | undefined): string {
  if (!url) return '*';
  try {
    return new URL(url).origin;
  } catch {
    return '*';
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text || typeof document === 'undefined') return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to textarea fallback when clipboard-write is blocked
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 3. Recommended Model Picker Heuristic & Formatters
// ---------------------------------------------------------------------------

const FLAGSHIP_PATTERNS: Array<{ re: RegExp; weight: number }> = [
  { re: /claude[-_.\s]*(?:sonnet|opus)[-_.\s]*4/i, weight: 100 },
  { re: /claude[-_.\s]*(?:3\.7|3\.5|sonnet|opus)/i, weight: 92 },
  { re: /gpt[-_.\s]*5/i, weight: 95 },
  { re: /gpt[-_.\s]*4\.1|gpt[-_.\s]*4o|o3|o4-mini/i, weight: 88 },
  { re: /gemini[-_.\s]*(?:3|2\.5)[-_.\s]*pro/i, weight: 90 },
  { re: /gemini[-_.\s]*(?:3|2\.5)[-_.\s]*flash/i, weight: 80 },
  { re: /deepseek[-_.\s]*(?:r1|v3|reasoner|chat)/i, weight: 86 },
  { re: /glm[-_.\s]*(?:5|4\.7|4\.6|4\.5|4)/i, weight: 84 },
  { re: /qwen[-_.\s]*(?:3|2\.5)[-_.\s]*(?:coder|max|plus)/i, weight: 82 },
  { re: /kimi[-_.\s]*k2/i, weight: 81 },
  { re: /minimax[-_.\s]*m2|minimax[-_.\s]*m1/i, weight: 78 },
  { re: /doubao|seed/i, weight: 74 },
];

function scoreModelForRecommendation(item: PluginPanelModelItem): number {
  const hay = `${item.id} ${item.name}`;
  let score = 10;
  for (const p of FLAGSHIP_PATTERNS) {
    if (p.re.test(hay)) {
      score = Math.max(score, p.weight);
    }
  }
  if (item.thinkingLevels && item.thinkingLevels.length > 0) score += 4;
  if (item.supportsImages) score += 3;
  if (item.contextWindow && item.contextWindow >= 128_000) score += 2;
  return score;
}

function pickRecommendedModelKeys(
  sources: PluginPanelModelSource[],
  selectedSources: string[],
  limit = 12,
): string[] {
  const safeLimit = Math.max(0, Math.min(12, limit));
  if (safeLimit === 0) return [];

  const activeSet = new Set(selectedSources);
  const candidateSources = sources.filter(
    (s) => s.models.length > 0 && (activeSet.size === 0 || activeSet.has(s.id)),
  );
  const poolSources =
    candidateSources.length > 0 ? candidateSources : sources.filter((s) => s.models.length > 0);
  if (poolSources.length === 0) return [];

  const rankedQueues = poolSources.map((src) =>
    [...src.models]
      .map((m, idx) => ({ item: m, idx, score: scoreModelForRecommendation(m) }))
      .sort((a, b) => b.score - a.score || a.idx - b.idx)
      .map((x) => x.item.prefixedId),
  );

  const picked: string[] = [];
  const seen = new Set<string>();
  let round = 0;
  while (picked.length < safeLimit) {
    let addedInRound = false;
    for (const queue of rankedQueues) {
      if (picked.length >= safeLimit) break;
      if (round < queue.length) {
        const key = queue[round];
        if (!seen.has(key)) {
          seen.add(key);
          picked.push(key);
          addedInRound = true;
        }
      }
    }
    if (!addedInRound) break;
    round += 1;
  }
  return picked;
}

function formatSyncTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

// ---------------------------------------------------------------------------
// 4. Localized Copy (`zh-CN` / `en` / `ja`)
// ---------------------------------------------------------------------------

interface PluginPanelCopy {
  // Card Action
  cardOpenPanel: string;
  cardStartAndConnect: string;
  cardSynced: (count: number) => string;
  cardDrifted: string;
  cardConnect: string;
  // Drawer Section
  drawerTitle: string;
  drawerEnablePrompt: string;
  drawerEnableBtn: string;
  drawerActivatingBtn: string;
  drawerDaemonRunning: (port: number | null, accounts: number, models: number) => string;
  drawerDaemonStarting: string;
  drawerDaemonStopped: string;
  drawerDaemonError: string;
  drawerSyncConnected: (providerName: string, count: number) => string;
  drawerSyncDrifted: string;
  drawerSyncDisconnected: string;
  drawerOpenPanelBtn: string;
  drawerStartAndConnectBtn: string;
  drawerConnectBtn: string;
  drawerManageModelsBtn: string;
  drawerUpdateModelsBtn: string;
  // Settings -> Models Section
  modelsSecTitle: string;
  modelsSecDesc: string;
  modelsSecRefreshAria: string;
  modelsSecOpenPanel: string;
  modelsSecStartAndConnect: string;
  modelsSecSyncModels: string;
  modelsSecUpdateSync: string;
  modelsSecStatusRunningSynced: (synced: number) => string;
  modelsSecStatusRunningIdle: (accounts: number) => string;
  modelsSecStatusDrifted: string;
  modelsSecStatusStarting: string;
  modelsSecStatusStopped: string;
  modelsSecStatusError: string;
  // Modal Header & Tabs
  statusRunning: (port: number | null) => string;
  statusStarting: string;
  statusStopped: string;
  statusError: string;
  countsBadge: (accounts: number, models: number) => string;
  countsAllExpired: (expired: number, models: number) => string;
  countsMixed: (active: number, expired: number, models: number) => string;
  tabPanel: string;
  tabModels: string;
  tabSyncedBadge: (count: number) => string;
  tabDriftedBadge: string;
  tabNotConnectedBadge: string;
  actRefresh: string;
  actRefreshHint: string;
  actRestart: string;
  actRestarting: string;
  actOpenExternal: string;
  actClose: string;
  // Tab 1 (Iframe)
  iframeLoading: string;
  iframeStartingHint: string;
  iframeRetry: string;
  iframeTimeoutTitle: string;
  iframeTimeoutHint: string;
  iframeLoadErrTitle: string;
  stripHintExpiredAuto: (expired: number) => string;
  stripHintExpiredManual: (expired: number) => string;
  stripHintEmptyAuto: string;
  stripHintEmptyManual: string;
  stripNotConnected: (modelsCount: number) => string;
  stripConnectNow: (count: number) => string;
  stripConnectCustom: string;
  stripCapFull: string;
  stripDrifted: (port: number | null) => string;
  stripUpdateNow: string;
  stripDismissAria: string;
  // Tab 2 (Model Sync)
  heroTitleConnected: string;
  heroTitleDrifted: string;
  heroTitleDisconnected: string;
  heroSubConnected: (providers: number, models: number, autoSync: boolean) => string;
  heroSubDrifted: string;
  heroSubDisconnected: string;
  gatewayUrlLabel: string;
  apiKeyLabel: string;
  copyUrlAria: string;
  copiedUrlAria: string;
  quotaGaugeLabel: (used: number, limit: number) => string;
  quotaGaugeTooltip: (used: number, otherUsed: number, maxProfiles: number) => string;
  capacityExceeded: (overBy: number, remaining: number) => string;
  advExpand: string;
  advCollapse: string;
  advAgentsAllInstalled: (count: number) => string;
  advAgentsSelected: (count: number) => string;
  modeLabel: string;
  modeUnified: string;
  modeUnifiedShort: string;
  modeUnifiedHint: string;
  modePerSource: string;
  modePerSourceShort: string;
  modePerSourceHint: string;
  protocolLabel: string;
  protocolOpenai: string;
  protocolOpenaiShort: string;
  protocolAnthropic: string;
  protocolAnthropicShort: string;
  providerNameLabel: string;
  providerNamePlaceholder: string;
  providerNamePerSourceHint: (provider: string) => string;
  agentsLabel: string;
  agentsAll: string;
  agentsNotInstalled: string;
  agentsShowUninstalled: (count: number) => string;
  agentsHideUninstalled: string;
  sourcesLabel: string;
  sourcesAll: string;
  sourceFilterTooltip: (active: number, total: number, models: number) => string;
  searchPlaceholder: string;
  searchClearAria: string;
  btnSelectAllVisible: string;
  btnSelectAllVisibleHint: string;
  btnClearAll: string;
  btnRecommended: string;
  btnRecommendedHint: string;
  badgeVision: string;
  badgeThinking: string;
  badgeMaxTokens: (txt: string) => string;
  emptyCatalogTitle: string;
  emptyCatalogDesc: string;
  emptyCatalogCta: string;
  emptySourceExpired: (label: string, expired: number) => string;
  emptySourceInactive: (label: string, total: number) => string;
  emptySearch: string;
  // Test Result
  testSuccess: (latencyMs: number) => string;
  testFailed: (latencyMs: number) => string;
  // Footer
  lastSyncedAt: (time: string) => string;
  unsavedChangesPill: (selected: number) => string;
  btnDisconnect: string;
  confirmDisconnectPrompt: string;
  btnConfirmDisconnect: string;
  btnCancel: string;
  btnTest: string;
  btnTesting: string;
  btnSync: string;
  btnUpdateSync: string;
  btnSyncing: string;
  // Toasts / Errors
  toastRestarted: (title: string, port: number | null) => string;
  toastRestartFailed: string;
  toastAutoSynced: (title: string, count: number) => string;
  toastSynced: (providers: number, profiles: number) => string;
  toastSyncFailed: string;
  toastDisconnected: (providers: number, profiles: number) => string;
  toastDisconnectFailed: string;
  toastCappedSelection: (limit: number) => string;
  errOpenPanel: string;
  errLoadModels: string;
}

const COPY: Record<ExtrasLocale, PluginPanelCopy> = {
  'zh-CN': {
    cardOpenPanel: '打开面板',
    cardStartAndConnect: '启动并连接',
    cardSynced: (n) => `已连接 ${n} 模型`,
    cardDrifted: '端口已变更',
    cardConnect: '连接模型',
    drawerTitle: '管理面板与模型连接',
    drawerEnablePrompt: '请先启用插件',
    drawerEnableBtn: '启用插件',
    drawerActivatingBtn: '启用中…',
    drawerDaemonRunning: (port, accounts, models) =>
      `网关运行中${port ? ` :${port}` : ''} · ${accounts} 个账号 · ${models} 个模型`,
    drawerDaemonStarting: '网关启动中…',
    drawerDaemonStopped: '网关未启动',
    drawerDaemonError: '网关启动异常',
    drawerSyncConnected: (name, count) => `已连接到模型（${name} · ${count} 个模型）`,
    drawerSyncDrifted: '端口已变更，点击更新',
    drawerSyncDisconnected: '未连接到模型',
    drawerOpenPanelBtn: '打开管理面板',
    drawerStartAndConnectBtn: '启动并连接',
    drawerConnectBtn: '连接到模型',
    drawerManageModelsBtn: '管理模型连接',
    drawerUpdateModelsBtn: '更新模型连接',
    modelsSecTitle: '插件账号池',
    modelsSecDesc: '将已启用插件包管理的本地账号池一键接入 Kitsune 模型列表，实时生效无需重启。',
    modelsSecRefreshAria: '刷新插件账号池状态',
    modelsSecOpenPanel: '打开面板',
    modelsSecStartAndConnect: '启动并连接',
    modelsSecSyncModels: '同步模型',
    modelsSecUpdateSync: '更新同步',
    modelsSecStatusRunningSynced: (m) => `已连接 ${m} 个模型`,
    modelsSecStatusRunningIdle: (a) => `运行中 · ${a} 个账号 · 未连接`,
    modelsSecStatusDrifted: '需更新 · 端口已变更',
    modelsSecStatusStarting: '网关启动中…',
    modelsSecStatusStopped: '未启动',
    modelsSecStatusError: '网关异常',
    statusRunning: (port) => (port ? `运行中 :${port}` : '运行中'),
    statusStarting: '启动中…',
    statusStopped: '已停止',
    statusError: '异常',
    countsBadge: (a, m) => `${a} 个账号 · ${m} 个模型`,
    countsAllExpired: (e, m) => `${e} 个账号已过期 · ${m} 个模型`,
    countsMixed: (a, e, m) => `${a} 可用 / ${e} 过期 · ${m} 个模型`,
    tabPanel: '账号与面板',
    tabModels: '模型同步',
    tabSyncedBadge: (n) => `已连接 ${n}`,
    tabDriftedBadge: '需更新',
    tabNotConnectedBadge: '未连接',
    actRefresh: '刷新',
    actRefreshHint: '刷新（按住 Shift 强制重载）',
    actRestart: '重启网关',
    actRestarting: '重启中…',
    actOpenExternal: '外部浏览器打开',
    actClose: '关闭',
    iframeLoading: '正在启动插件网关并加载管理面板…',
    iframeStartingHint: '首次启动可能需要数秒以发现本地客户端账号',
    iframeRetry: '重新加载',
    iframeTimeoutTitle: '管理面板加载较慢',
    iframeTimeoutHint: '插件网关可能仍在初始化，可重试或直接在外部浏览器中打开。',
    iframeLoadErrTitle: '无法加载插件管理面板',
    stripHintExpiredAuto: (n) => `检测到 ${n} 个已过期账号，在下方重新登录后将自动接入 Kitsune 模型`,
    stripHintExpiredManual: (n) => `检测到 ${n} 个已过期账号，在下方重新登录后即可连接模型`,
    stripHintEmptyAuto: '在下方添加或检测账号后，将自动接入 Kitsune 模型',
    stripHintEmptyManual: '请先在下方添加或检测账号',
    stripNotConnected: (m) => `当前已发现 ${m} 个可用模型，尚未连接到 Kitsune`,
    stripConnectNow: (n) => `立即连接 ${n} 个推荐模型`,
    stripConnectCustom: '自定义',
    stripCapFull: '模型配额已满，请先清理部分已配置模型',
    stripDrifted: (port) =>
      `检测到网关端口已变更为 ${port ? `:${port}` : '新端口'}，已同步的模型端点需要更新`,
    stripUpdateNow: '立即更新',
    stripDismissAria: '关闭提示',
    heroTitleConnected: '已连接',
    heroTitleDrifted: '需更新',
    heroTitleDisconnected: '未连接',
    heroSubConnected: (p, m, autoSync) =>
      `${p} 个提供商 · ${m} 个模型${autoSync ? ' · 新增或切号后自动保持同步' : ''}`,
    heroSubDrifted: '网关端口已变更，点击下方「更新同步」即可修正端点',
    heroSubDisconnected: '选择下方模型并一键接入 Kitsune 模型列表',
    gatewayUrlLabel: '网关地址',
    apiKeyLabel: '凭据',
    copyUrlAria: '复制网关地址',
    copiedUrlAria: '已复制',
    quotaGaugeLabel: (used, limit) => `已用 ${used} / ${limit} 配额`,
    quotaGaugeTooltip: (used, otherUsed, max) =>
      otherUsed > 0
        ? `当前插件已选 ${used} 个，其他提供商已占 ${otherUsed} 个，Kitsune 总上限 ${max} 个`
        : `当前已选 ${used} 个，Kitsune 总上限 ${max} 个`,
    capacityExceeded: (over, rem) =>
      `已超出可用配额 ${over} 个（最多可选 ${rem} 个），请取消勾选部分模型后再同步`,
    advExpand: '高级设置',
    advCollapse: '收起',
    advAgentsAllInstalled: (n) => `全部已安装智能体 (${n})`,
    advAgentsSelected: (n) => `已选 ${n} 个智能体`,
    modeLabel: '提供商模式',
    modeUnified: '统一提供商（推荐）',
    modeUnifiedShort: '统一提供商',
    modeUnifiedHint: '创建 1 个提供商，模型 ID 自动加来源前缀（如 source/...）',
    modePerSource: '按来源独立提供商',
    modePerSourceShort: '按来源独立',
    modePerSourceHint: '每个来源独立创建提供商，保留原生模型 ID',
    protocolLabel: '接入协议',
    protocolOpenai: 'OpenAI 兼容（推荐）',
    protocolOpenaiShort: 'OpenAI 兼容',
    protocolAnthropic: 'Anthropic 兼容',
    protocolAnthropicShort: 'Anthropic 兼容',
    providerNameLabel: '提供商显示名称',
    providerNamePlaceholder: '输入提供商显示名称',
    providerNamePerSourceHint: (p) => `按来源拆分时作为名称前缀（例如 ${p} · Source）`,
    agentsLabel: '生效智能体',
    agentsAll: '全部智能体',
    agentsNotInstalled: '未安装',
    agentsShowUninstalled: (n) => `+ 显示 ${n} 个未安装`,
    agentsHideUninstalled: '收起未安装',
    sourcesLabel: '账号来源筛选',
    sourcesAll: '全部来源',
    sourceFilterTooltip: (active, total, models) =>
      active !== total
        ? `${active} / ${total} 个活跃账号 · ${models} 个模型`
        : `${active} 个活跃账号 · ${models} 个模型`,
    searchPlaceholder: '搜索模型名称或 ID…',
    searchClearAria: '清空搜索',
    btnSelectAllVisible: '全选',
    btnSelectAllVisibleHint: '全选当前筛选可见模型',
    btnClearAll: '清空',
    btnRecommended: '推荐精选',
    btnRecommendedHint: '自动挑选最多 12 个常用模型',
    badgeVision: '视觉',
    badgeThinking: '思考',
    badgeMaxTokens: (txt) => `输出 ${txt}`,
    emptyCatalogTitle: '暂未检测到可用账号或模型',
    emptyCatalogDesc: '请先在「账号与面板」中扫描本机客户端、登录账号或导入凭据，切换回此标签页时将自动刷新。',
    emptyCatalogCta: '前往账号面板',
    emptySourceExpired: (label, expired) =>
      `${label}：${expired} 个已过期账号 — 请切回「账号与面板」重新登录`,
    emptySourceInactive: (label, total) => `${label}：${total} 个账号暂无可用模型`,
    emptySearch: '没有匹配的模型，请尝试其他关键词或切换来源筛选',
    testSuccess: (ms) => `连通性测试成功 · ${ms}ms`,
    testFailed: (ms) => `连通性测试失败 · ${ms}ms`,
    lastSyncedAt: (t) => `已同步 · ${t}`,
    unsavedChangesPill: (n) => `有未保存改动（已选 ${n} 个）`,
    btnDisconnect: '断开连接',
    confirmDisconnectPrompt: '确定移除所有已同步的提供商和模型？',
    btnConfirmDisconnect: '确认断开',
    btnCancel: '取消',
    btnTest: '测试连通性',
    btnTesting: '测试中…',
    btnSync: '一键连接',
    btnUpdateSync: '更新同步',
    btnSyncing: '同步中…',
    toastRestarted: (title, port) => `已重启「${title}」网关${port ? ` (:${port})` : ''}`,
    toastRestartFailed: '重启插件网关失败',
    toastAutoSynced: (title, count) => `已自动连接 ${title}（${count} 个模型）`,
    toastSynced: (p, m) => `同步成功：已写入 ${p} 个提供商、${m} 个模型`,
    toastSyncFailed: '同步模型到 Kitsune 失败',
    toastDisconnected: (p, m) => `已断开连接（移除 ${p} 个提供商、${m} 个模型）`,
    toastDisconnectFailed: '断开模型连接失败',
    toastCappedSelection: (lim) => `已按剩余配额上限自动选中前 ${lim} 个模型`,
    errOpenPanel: '无法启动或连接插件管理面板',
    errLoadModels: '获取插件模型目录失败',
  },
  en: {
    cardOpenPanel: 'Open Panel',
    cardStartAndConnect: 'Start & Connect',
    cardSynced: (n) => `${n} synced`,
    cardDrifted: 'Port changed',
    cardConnect: 'Connect models',
    drawerTitle: 'Control Panel & Model Sync',
    drawerEnablePrompt: 'Enable plugin first',
    drawerEnableBtn: 'Enable',
    drawerActivatingBtn: 'Enabling…',
    drawerDaemonRunning: (port, accounts, models) =>
      `Gateway running${port ? ` :${port}` : ''} · ${accounts} accounts · ${models} models`,
    drawerDaemonStarting: 'Starting gateway…',
    drawerDaemonStopped: 'Gateway stopped',
    drawerDaemonError: 'Gateway error',
    drawerSyncConnected: (name, count) => `Connected to Models (${name} · ${count} models)`,
    drawerSyncDrifted: 'Port changed — click to update',
    drawerSyncDisconnected: 'Not connected to Models',
    drawerOpenPanelBtn: 'Open Panel',
    drawerStartAndConnectBtn: 'Start & Connect',
    drawerConnectBtn: 'Connect Models',
    drawerManageModelsBtn: 'Manage Sync',
    drawerUpdateModelsBtn: 'Update Sync',
    modelsSecTitle: 'Plugin Account Pools',
    modelsSecDesc: 'Sync local account pools from enabled plugin packs directly into Kitsune Models with one click.',
    modelsSecRefreshAria: 'Refresh plugin pools',
    modelsSecOpenPanel: 'Open Panel',
    modelsSecStartAndConnect: 'Start & Connect',
    modelsSecSyncModels: 'Sync Models',
    modelsSecUpdateSync: 'Update Sync',
    modelsSecStatusRunningSynced: (m) => `Connected · ${m} model${m === 1 ? '' : 's'}`,
    modelsSecStatusRunningIdle: (a) => `Running · ${a} accounts · Not connected`,
    modelsSecStatusDrifted: 'Update needed · Port changed',
    modelsSecStatusStarting: 'Starting…',
    modelsSecStatusStopped: 'Stopped',
    modelsSecStatusError: 'Error',
    statusRunning: (port) => (port ? `Running :${port}` : 'Running'),
    statusStarting: 'Starting…',
    statusStopped: 'Stopped',
    statusError: 'Error',
    countsBadge: (a, m) => `${a} accounts · ${m} models`,
    countsAllExpired: (e, m) => `${e} expired · ${m} models`,
    countsMixed: (a, e, m) => `${a} active / ${e} expired · ${m} models`,
    tabPanel: 'Accounts',
    tabModels: 'Model Sync',
    tabSyncedBadge: (n) => `${n} synced`,
    tabDriftedBadge: 'Update',
    tabNotConnectedBadge: 'Not connected',
    actRefresh: 'Refresh',
    actRefreshHint: 'Refresh (Shift-click to reload)',
    actRestart: 'Restart Gateway',
    actRestarting: 'Restarting…',
    actOpenExternal: 'Open in Browser',
    actClose: 'Close',
    iframeLoading: 'Starting plugin gateway and loading control panel…',
    iframeStartingHint: 'First start may take a few seconds to discover local accounts',
    iframeRetry: 'Retry',
    iframeTimeoutTitle: 'Control panel is taking longer to load',
    iframeTimeoutHint: 'The plugin gateway may still be initializing. Retry or open it in your browser.',
    iframeLoadErrTitle: 'Failed to load plugin panel',
    stripHintExpiredAuto: (n) =>
      `${n} expired account${n === 1 ? '' : 's'} detected — sign in again below to auto-connect Kitsune models`,
    stripHintExpiredManual: (n) =>
      `${n} expired account${n === 1 ? '' : 's'} detected — sign in again below to connect models`,
    stripHintEmptyAuto: 'Add or detect an account below to auto-connect Kitsune models',
    stripHintEmptyManual: 'Add or detect an account below to get started',
    stripNotConnected: (m) => `${m} available model${m === 1 ? '' : 's'} not connected to Kitsune yet`,
    stripConnectNow: (n) => `Connect ${n} recommended`,
    stripConnectCustom: 'Customize',
    stripCapFull: 'Model quota is full — remove some configured models first',
    stripDrifted: (port) =>
      `Gateway port changed${port ? ` to :${port}` : ''}; synced provider endpoints need an update`,
    stripUpdateNow: 'Update Now',
    stripDismissAria: 'Dismiss notice',
    heroTitleConnected: 'Connected',
    heroTitleDrifted: 'Update Needed',
    heroTitleDisconnected: 'Not Connected',
    heroSubConnected: (p, m, autoSync) =>
      `${p} provider${p === 1 ? '' : 's'} · ${m} model${m === 1 ? '' : 's'}${autoSync ? ' · Auto-syncs on account changes' : ''}`,
    heroSubDrifted: 'Gateway port changed — click Update Sync below to refresh endpoints',
    heroSubDisconnected: 'Select models below to connect them to Kitsune Models',
    gatewayUrlLabel: 'Gateway',
    apiKeyLabel: 'Key',
    copyUrlAria: 'Copy gateway URL',
    copiedUrlAria: 'Copied',
    quotaGaugeLabel: (used, limit) => `${used} / ${limit} quota used`,
    quotaGaugeTooltip: (used, otherUsed, max) =>
      otherUsed > 0
        ? `${used} selected here, ${otherUsed} used by other providers (Kitsune cap ${max})`
        : `${used} selected (Kitsune cap ${max})`,
    capacityExceeded: (over, rem) =>
      `${over} over capacity (max ${rem} selectable). Uncheck some models before syncing.`,
    advExpand: 'Advanced',
    advCollapse: 'Collapse',
    advAgentsAllInstalled: (n) => `All installed agents (${n})`,
    advAgentsSelected: (n) => `${n} agent${n === 1 ? '' : 's'} selected`,
    modeLabel: 'Provider Mode',
    modeUnified: 'Unified Provider (Recommended)',
    modeUnifiedShort: 'Unified',
    modeUnifiedHint: 'Single provider with source-prefixed IDs (e.g. source/...)',
    modePerSource: 'Per-Source Providers',
    modePerSourceShort: 'Per-Source',
    modePerSourceHint: 'Separate provider per source with native unprefixed model IDs',
    protocolLabel: 'Protocol',
    protocolOpenai: 'OpenAI-Compatible (Recommended)',
    protocolOpenaiShort: 'OpenAI-Compatible',
    protocolAnthropic: 'Anthropic-Compatible',
    protocolAnthropicShort: 'Anthropic-Compatible',
    providerNameLabel: 'Provider Display Name',
    providerNamePlaceholder: 'Provider display name',
    providerNamePerSourceHint: (p) => `Used as name prefix per source (e.g. ${p} · Source)`,
    agentsLabel: 'Target Agents',
    agentsAll: 'All Agents',
    agentsNotInstalled: 'Not installed',
    agentsShowUninstalled: (n) => `+ Show ${n} uninstalled`,
    agentsHideUninstalled: 'Hide uninstalled',
    sourcesLabel: 'Account Sources',
    sourcesAll: 'All',
    sourceFilterTooltip: (active, total, models) =>
      active !== total
        ? `${active} / ${total} active account${total === 1 ? '' : 's'} · ${models} model${models === 1 ? '' : 's'}`
        : `${active} active account${active === 1 ? '' : 's'} · ${models} model${models === 1 ? '' : 's'}`,
    searchPlaceholder: 'Search models by name or ID…',
    searchClearAria: 'Clear search',
    btnSelectAllVisible: 'Select All',
    btnSelectAllVisibleHint: 'Select all visible models',
    btnClearAll: 'Clear',
    btnRecommended: 'Recommended',
    btnRecommendedHint: 'Pick up to 12 recommended models',
    badgeVision: 'Vision',
    badgeThinking: 'Thinking',
    badgeMaxTokens: (txt) => `max ${txt}`,
    emptyCatalogTitle: 'No accounts or models detected yet',
    emptyCatalogDesc:
      'Scan local desktop apps, sign in, or import credentials in the Accounts tab — switching back here refreshes automatically.',
    emptyCatalogCta: 'Go to Accounts',
    emptySourceExpired: (label, expired) =>
      `${label}: ${expired} expired account${expired === 1 ? '' : 's'} — switch back to Accounts to sign in again`,
    emptySourceInactive: (label, total) =>
      `${label}: ${total} account${total === 1 ? '' : 's'} with no available models yet`,
    emptySearch: 'No models match your search or selected source',
    testSuccess: (ms) => `Connection test passed · ${ms}ms`,
    testFailed: (ms) => `Connection test failed · ${ms}ms`,
    lastSyncedAt: (t) => `Synced · ${t}`,
    unsavedChangesPill: (n) => `Unsaved changes (${n} selected)`,
    btnDisconnect: 'Disconnect',
    confirmDisconnectPrompt: 'Remove all synced providers & models?',
    btnConfirmDisconnect: 'Confirm',
    btnCancel: 'Cancel',
    btnTest: 'Test Connectivity',
    btnTesting: 'Testing…',
    btnSync: 'Connect',
    btnUpdateSync: 'Update Sync',
    btnSyncing: 'Syncing…',
    toastRestarted: (title, port) => `Restarted ${title} gateway${port ? ` (:${port})` : ''}`,
    toastRestartFailed: 'Failed to restart plugin gateway',
    toastAutoSynced: (title, count) =>
      `Auto-connected ${title} (${count} model${count === 1 ? '' : 's'})`,
    toastSynced: (p, m) => `Synced ${m} model${m === 1 ? '' : 's'} across ${p} provider${p === 1 ? '' : 's'}`,
    toastSyncFailed: 'Failed to sync models to Kitsune',
    toastDisconnected: (p, m) => `Disconnected (removed ${p} provider${p === 1 ? '' : 's'}, ${m} model${m === 1 ? '' : 's'})`,
    toastDisconnectFailed: 'Failed to disconnect synced models',
    toastCappedSelection: (lim) => `Selected the first ${lim} models to stay within quota`,
    errOpenPanel: 'Unable to start or open plugin panel',
    errLoadModels: 'Failed to load plugin model catalog',
  },
  ja: {
    cardOpenPanel: 'パネルを開く',
    cardStartAndConnect: '起動して接続',
    cardSynced: (n) => `${n} モデル連携済`,
    cardDrifted: 'ポート変更',
    cardConnect: 'モデル連携',
    drawerTitle: '管理パネル・モデル連携',
    drawerEnablePrompt: '先にプラグインを有効化してください',
    drawerEnableBtn: '有効化',
    drawerActivatingBtn: '有効化中…',
    drawerDaemonRunning: (port, accounts, models) =>
      `ゲートウェイ稼働中${port ? ` :${port}` : ''} · ${accounts} アカウント · ${models} モデル`,
    drawerDaemonStarting: 'ゲートウェイ起動中…',
    drawerDaemonStopped: 'ゲートウェイ停止中',
    drawerDaemonError: 'ゲートウェイエラー',
    drawerSyncConnected: (name, count) => `モデル連携済み（${name} · ${count} モデル）`,
    drawerSyncDrifted: 'ポート変更あり・更新が必要',
    drawerSyncDisconnected: 'モデル未連携',
    drawerOpenPanelBtn: '管理パネルを開く',
    drawerStartAndConnectBtn: '起動して接続',
    drawerConnectBtn: 'モデルへ接続',
    drawerManageModelsBtn: 'モデル連携を管理',
    drawerUpdateModelsBtn: 'モデル連携を更新',
    modelsSecTitle: 'プラグインアカウントプール',
    modelsSecDesc: '有効なプラグインのアカウントプールをワンクリックで Kitsune モデルへ同期します。',
    modelsSecRefreshAria: 'プラグインアカウントプールを更新',
    modelsSecOpenPanel: 'パネルを開く',
    modelsSecStartAndConnect: '起動して接続',
    modelsSecSyncModels: 'モデル同期',
    modelsSecUpdateSync: '同期を更新',
    modelsSecStatusRunningSynced: (m) => `接続済み · ${m} モデル`,
    modelsSecStatusRunningIdle: (a) => `稼働中 · ${a} アカウント · 未接続`,
    modelsSecStatusDrifted: '要更新 · ポート変更',
    modelsSecStatusStarting: '起動中…',
    modelsSecStatusStopped: '停止中',
    modelsSecStatusError: 'エラー',
    statusRunning: (port) => (port ? `稼働中 :${port}` : '稼働中'),
    statusStarting: '起動中…',
    statusStopped: '停止中',
    statusError: 'エラー',
    countsBadge: (a, m) => `${a} アカウント · ${m} モデル`,
    countsAllExpired: (e, m) => `期限切れ ${e} 件 · ${m} モデル`,
    countsMixed: (a, e, m) => `有効 ${a} / 期限切れ ${e} · ${m} モデル`,
    tabPanel: 'アカウント',
    tabModels: 'モデル同期',
    tabSyncedBadge: (n) => `接続済 ${n}`,
    tabDriftedBadge: '要更新',
    tabNotConnectedBadge: '未接続',
    actRefresh: '更新',
    actRefreshHint: '更新（Shift+クリックで再読み込み）',
    actRestart: '再起動',
    actRestarting: '再起動中…',
    actOpenExternal: 'ブラウザで開く',
    actClose: '閉じる',
    iframeLoading: 'プラグインゲートウェイを起動しパネルを読み込み中…',
    iframeStartingHint: '初回起動時はアカウント検出に数秒かかる場合があります',
    iframeRetry: '再試行',
    iframeTimeoutTitle: 'パネルの読み込みに時間がかかっています',
    iframeTimeoutHint: 'ゲートウェイが初期化中の可能性があります。再試行するかブラウザで開いてください。',
    iframeLoadErrTitle: 'プラグインパネルを読み込めませんでした',
    stripHintExpiredAuto: (n) =>
      `期限切れアカウントが ${n} 件あります。下で再ログインすると自動で Kitsune モデルに接続されます`,
    stripHintExpiredManual: (n) =>
      `期限切れアカウントが ${n} 件あります。下で再ログインするとモデルを接続できます`,
    stripHintEmptyAuto: '下でアカウントを追加または検出すると、自動で Kitsune モデルに接続されます',
    stripHintEmptyManual: '先に下でアカウントを追加または検出してください',
    stripNotConnected: (m) => `利用可能な ${m} 件のモデルがまだ Kitsune に未接続です`,
    stripConnectNow: (n) => `おすすめ ${n} 件を今すぐ接続`,
    stripConnectCustom: 'カスタマイズ',
    stripCapFull: 'モデル枠が上限に達しています。不要なモデルを削除してください',
    stripDrifted: (port) =>
      `ゲートウェイポートが${port ? ` :${port} に` : ''}変更されました。同期の更新が必要です`,
    stripUpdateNow: '今すぐ更新',
    stripDismissAria: '通知を閉じる',
    heroTitleConnected: '接続済み',
    heroTitleDrifted: '要更新',
    heroTitleDisconnected: '未接続',
    heroSubConnected: (p, m, autoSync) =>
      `${p} プロバイダー · ${m} モデル${autoSync ? ' · アカウント変更時に自動同期' : ''}`,
    heroSubDrifted: 'ポートが変更されました。下の「同期を更新」で修正できます',
    heroSubDisconnected: '下のモデルを選択して Kitsune モデルへ接続',
    gatewayUrlLabel: 'ゲートウェイ',
    apiKeyLabel: 'キー',
    copyUrlAria: 'ゲートウェイ URL をコピー',
    copiedUrlAria: 'コピーしました',
    quotaGaugeLabel: (used, limit) => `使用中 ${used} / ${limit} 枠`,
    quotaGaugeTooltip: (used, otherUsed, max) =>
      otherUsed > 0
        ? `ここで ${used} 件選択中、他プロバイダー ${otherUsed} 件（上限 ${max} 件）`
        : `${used} 件選択中（Kitsune 上限 ${max} 件）`,
    capacityExceeded: (over, rem) =>
      `残り枠を ${over} 件超過しています（最大 ${rem} 件）。モデルを減らしてください`,
    advExpand: '詳細設定',
    advCollapse: '閉じる',
    advAgentsAllInstalled: (n) => `導入済みすべて (${n})`,
    advAgentsSelected: (n) => `${n} 件のエージェントを選択`,
    modeLabel: 'プロバイダー構成',
    modeUnified: '統合プロバイダー（推奨）',
    modeUnifiedShort: '統合プロバイダー',
    modeUnifiedHint: '1 つのプロバイダーにソース接頭辞付きモデル ID（source/...）を登録',
    modePerSource: 'ソース別プロバイダー',
    modePerSourceShort: 'ソース別',
    modePerSourceHint: 'ソースごとに独立したプロバイダーを作成しネイティブ ID を維持',
    protocolLabel: 'プロトコル',
    protocolOpenai: 'OpenAI 互換（推奨）',
    protocolOpenaiShort: 'OpenAI 互換',
    protocolAnthropic: 'Anthropic 互換',
    protocolAnthropicShort: 'Anthropic 互換',
    providerNameLabel: 'プロバイダー表示名',
    providerNamePlaceholder: 'プロバイダー表示名',
    providerNamePerSourceHint: (p) => `ソース別モードでは接頭辞として使用（例: ${p} · Source）`,
    agentsLabel: '対象エージェント',
    agentsAll: 'すべてのエージェント',
    agentsNotInstalled: '未導入',
    agentsShowUninstalled: (n) => `+ 未導入 ${n} 件を表示`,
    agentsHideUninstalled: '未導入を隠す',
    sourcesLabel: 'アカウントソース',
    sourcesAll: 'すべて',
    sourceFilterTooltip: (active, total, models) =>
      active !== total
        ? `有効 ${active} / ${total} 件 · ${models} モデル`
        : `有効なアカウント ${active} 件 · ${models} モデル`,
    searchPlaceholder: 'モデル名・ID を検索…',
    searchClearAria: '検索をクリア',
    btnSelectAllVisible: '全選択',
    btnSelectAllVisibleHint: '表示中のモデルをすべて選択',
    btnClearAll: 'クリア',
    btnRecommended: 'おすすめ',
    btnRecommendedHint: 'おすすめモデルを最大 12 件選択',
    badgeVision: '画像',
    badgeThinking: '思考',
    badgeMaxTokens: (txt) => `出力 ${txt}`,
    emptyCatalogTitle: '利用可能なアカウントまたはモデルが見つかりません',
    emptyCatalogDesc:
      '先に「アカウント」タブで検出・ログイン・認証情報の追加を行ってください。このタブに戻ると自動で更新されます。',
    emptyCatalogCta: 'アカウントパネルへ',
    emptySourceExpired: (label, expired) =>
      `${label}：期限切れ ${expired} 件 — 「アカウント」タブに戻って再ログインしてください`,
    emptySourceInactive: (label, total) => `${label}：${total} 件（利用可能なモデルなし）`,
    emptySearch: '条件に一致するモデルがありません',
    testSuccess: (ms) => `疎通テスト成功 · ${ms}ms`,
    testFailed: (ms) => `疎通テスト失敗 · ${ms}ms`,
    lastSyncedAt: (t) => `同期済み · ${t}`,
    unsavedChangesPill: (n) => `未保存の変更（${n} 件選択）`,
    btnDisconnect: '接続解除',
    confirmDisconnectPrompt: '同期済みプロバイダーとモデルを削除しますか？',
    btnConfirmDisconnect: '解除する',
    btnCancel: 'キャンセル',
    btnTest: '疎通テスト',
    btnTesting: 'テスト中…',
    btnSync: '接続',
    btnUpdateSync: '同期を更新',
    btnSyncing: '同期中…',
    toastRestarted: (title, port) => `「${title}」ゲートウェイを再起動しました${port ? ` (:${port})` : ''}`,
    toastRestartFailed: 'ゲートウェイの再起動に失敗しました',
    toastAutoSynced: (title, count) => `${title} を自動接続しました（${count} モデル）`,
    toastSynced: (p, m) => `${p} プロバイダー・${m} モデルを同期しました`,
    toastSyncFailed: 'モデルの同期に失敗しました',
    toastDisconnected: (p, m) => `接続解除完了（${p} プロバイダー・${m} モデルを削除）`,
    toastDisconnectFailed: '接続解除に失敗しました',
    toastCappedSelection: (lim) => `枠上限に合わせて先頭 ${lim} 件を選択しました`,
    errOpenPanel: 'プラグインパネルを起動・接続できませんでした',
    errLoadModels: 'モデル一覧の取得に失敗しました',
  },
};

// ---------------------------------------------------------------------------
// 5. Compact Crisp Inline SVG Icons
// ---------------------------------------------------------------------------

function PanelIcon({ size = 14 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <rect x="2" y="2.5" width="12" height="11" rx="2" />
      <path d="M2 6h12" />
      <path d="M6.2 6v7.5" />
    </svg>
  );
}

function PlugSyncIcon({ size = 13 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <path d="M6.5 3.5h5.2a2.3 2.3 0 0 1 0 4.6H9.8" />
      <path d="M9.5 12.5H4.3a2.3 2.3 0 0 1 0-4.6h1.9" />
      <path d="M5.6 8h4.8" />
    </svg>
  );
}

function RefreshIcon({ spinning = false, size = 13 }: { spinning?: boolean; size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`kx-ico ${spinning ? 'kx-spin' : ''}`}
    >
      <path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6" />
      <path d="M13.5 2.75V6h-3.25" />
    </svg>
  );
}

function RestartIcon({ spinning = false, size = 13 }: { spinning?: boolean; size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`kx-ico ${spinning ? 'kx-spin' : ''}`}
    >
      <path d="M8 2.2v3.6" />
      <path d="M4.6 3.9a5.2 5.2 0 1 0 6.8 0" />
    </svg>
  );
}

function ExternalLinkIcon({ size = 13 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <path d="M9.5 2.5h4v4" />
      <path d="M6.8 9.2 13.5 2.5" />
      <path d="M12.5 9.2v3a1.3 1.3 0 0 1-1.3 1.3H3.8a1.3 1.3 0 0 1-1.3-1.3V4.8a1.3 1.3 0 0 1 1.3-1.3h3" />
    </svg>
  );
}

function CloseIcon({ size = 14 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

function SearchIcon({ size = 13 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <circle cx="7.2" cy="7.2" r="4.6" />
      <path d="M10.6 10.6 13.8 13.8" />
    </svg>
  );
}

function CheckIcon({ size = 10 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <path d="M3.2 8.4 6.5 11.7 12.8 4.8" />
    </svg>
  );
}

function BoltIcon({ size = 12 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <path d="M8.8 1.8 3.2 9h4.4l-.6 5.2L12.8 7H8.4l.4-5.2Z" />
    </svg>
  );
}

function ChevronDownIcon({ size = 12, rotated = false }: { size?: number; rotated?: boolean }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`kx-ico kx-pp-adv-chev ${rotated ? 'is-open' : ''}`}
    >
      <path d="M4 6l4 4 4-4" />
    </svg>
  );
}

function CopyIcon({ size = 11 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="kx-ico"
    >
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.6" />
      <path d="M3.8 10.5H3.5a1.5 1.5 0 0 1-1.5-1.5V3.5A1.5 1.5 0 0 1 3.5 2H9a1.5 1.5 0 0 1 1.5 1.5v.3" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// 6. Core Portaled Modal (`PluginPackPanelModal`)
// ---------------------------------------------------------------------------

interface PluginPackPanelModalProps {
  open: boolean;
  pluginId: string | null;
  initialTab: PluginPanelModalTab;
  openSeq: number;
  locale?: string;
  client?: KitsuneWsClientLike | null;
  toast?: PluginPanelToastFn | null;
  onClose: () => void;
}

interface LivePanelCounts {
  totalAccounts: number;
  activeAccounts: number;
  expiredAccounts: number;
  coolingAccounts?: number;
  totalModels: number;
}

const WARMING_BACKOFF_MS = [1500, 2500, 4000, 6000, 8000] as const;
const IFRAME_LOAD_TIMEOUT_MS = 12_000;
const DATA_CHANGED_DEBOUNCE_MS = 400;
const NOISY_PANEL_CHANNELS = new Set<string>([
  'xd.growthCatTravel',
  'xd.growthLottery',
  'xd.growthClaimGifts',
  'xd.growthRun',
  'xd.keepAlive',
  'xd.preferAccount',
  'xd.preferSourceAccount',
  'xd.distribution',
  'xd.sourceDistribution',
  'xd.setCreditReserve',
]);

function formatCountsDigest(c: LivePanelCounts): string {
  return `${c.totalAccounts}:${c.activeAccounts}:${c.expiredAccounts}:${c.coolingAccounts ?? 0}:${c.totalModels}`;
}

function digestFromServer(
  summary: PluginPanelSummary | null,
  catalog: PluginPanelModelCatalog | null,
): string | null {
  if (!summary && !catalog) return null;
  const totalAccounts =
    summary?.totalAccounts ??
    catalog?.accountSummary?.total ??
    (catalog?.sources ?? []).reduce((acc, s) => acc + s.accountCount, 0);
  const activeAccounts =
    (typeof summary?.activeAccounts === 'number' ? summary.activeAccounts : null) ??
    (typeof catalog?.accountSummary?.active === 'number' ? catalog.accountSummary.active : null) ??
    (catalog?.sources ?? []).reduce((acc, s) => acc + (s.activeAccountCount ?? s.accountCount), 0);
  const expiredAccounts =
    (typeof summary?.expiredAccounts === 'number' ? summary.expiredAccounts : null) ??
    (typeof catalog?.accountSummary?.expired === 'number' ? catalog.accountSummary.expired : 0);
  const coolingAccounts =
    (typeof summary?.coolingAccounts === 'number' ? summary.coolingAccounts : null) ??
    (typeof catalog?.accountSummary?.cooling === 'number' ? catalog.accountSummary.cooling : 0);
  const totalModels =
    summary?.totalModels ?? (catalog?.sources ?? []).reduce((acc, s) => acc + s.models.length, 0);
  return formatCountsDigest({
    totalAccounts,
    activeAccounts,
    expiredAccounts,
    coolingAccounts,
    totalModels,
  });
}

function PluginPackPanelModal({
  open,
  pluginId,
  initialTab,
  openSeq,
  locale,
  client,
  toast,
  onClose,
}: PluginPackPanelModalProps): React.ReactElement | null {
  const loc = normalizeLocale(locale);
  const t = COPY[loc];
  const theme = useKitsuneTheme();

  const [activeTab, setActiveTab] = useState<PluginPanelModalTab>(initialTab);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [restarting, setRestarting] = useState(false);

  const [panelPath, setPanelPath] = useState<string | null>(null);
  const [kitsuneBaseUrl, setKitsuneBaseUrl] = useState<string | null>(null);
  const [directPanelUrl, setDirectPanelUrl] = useState<string | null>(null);
  const [iframeInitAppearance, setIframeInitAppearance] = useState<{
    base: 'dark' | 'light';
    themeName: string;
    lang: ExtrasLocale;
  }>({
    base: theme.base,
    themeName: theme.themeName,
    lang: loc,
  });
  const [iframeReloadKey, setIframeReloadKey] = useState(0);
  const [iframeLoading, setIframeLoading] = useState(false);
  const [iframeTimedOut, setIframeTimedOut] = useState(false);
  const [iframeLoadError, setIframeLoadError] = useState(false);
  const [liveCounts, setLiveCounts] = useState<LivePanelCounts | null>(null);
  const [stripDismissed, setStripDismissed] = useState(false);
  const [quickSyncing, setQuickSyncing] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const [summary, setSummary] = useState<PluginPanelSummary | null>(null);
  const [catalog, setCatalog] = useState<PluginPanelModelCatalog | null>(null);
  const [syncState, setSyncState] = useState<PluginPanelSyncState | null>(null);
  const [capacity, setCapacity] = useState<PluginPanelProfileCapacity>({
    maxProfiles: 50,
    totalProfilesNow: 0,
    managedProfilesNow: 0,
    remainingForPlugin: 50,
  });
  const [agents, setAgents] = useState<PluginPanelAgentOption[]>([]);

  // Tab 2 editable form state
  const [mode, setMode] = useState<PluginModelSyncMode>('unified');
  const [protocol, setProtocol] = useState<PluginModelSyncProtocol>('openai-compatible');
  const [providerName, setProviderName] = useState<string>('');
  const [activeSourceFilter, setActiveSourceFilter] = useState<string>('all');
  const [selectedModelKeys, setSelectedModelKeys] = useState<string[]>([]);
  const [selectedAgents, setSelectedAgents] = useState<string[]>([]);
  const [modelSearch, setModelSearch] = useState<string>('');
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(false);
  const [showUninstalledAgents, setShowUninstalledAgents] = useState<boolean>(false);

  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<PluginPanelTestResponse | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const testResultRef = useRef<HTMLDivElement | null>(null);
  const syncErrorRef = useRef<HTMLDivElement | null>(null);
  const iframeReadyRef = useRef(false);
  const iframeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dataChangedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastCountsDigestRef = useRef<string | null>(null);
  const lastAutoSyncToastKeyRef = useRef<string | null>(null);
  const userDirtyRef = useRef(false);
  const reqSeqRef = useRef(0);
  const modelsReqSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const pluginIdRef = useRef(pluginId);
  const wasOpenRef = useRef(false);
  const openedPluginIdRef = useRef<string | null>(null);
  const loadedPluginIdRef = useRef<string | null>(null);
  const prevDisplayModelsRef = useRef(0);
  const themeRef = useRef(theme);
  const locRef = useRef(loc);
  const copyRef = useRef(t);
  const toastRef = useRef(toast);
  const clientRef = useRef(client);
  const onCloseRef = useRef(onClose);
  const agentsRef = useRef(agents);
  const catalogRef = useRef(catalog);
  openRef.current = open;
  pluginIdRef.current = pluginId;
  themeRef.current = theme;
  locRef.current = loc;
  copyRef.current = t;
  toastRef.current = toast;
  clientRef.current = client;
  onCloseRef.current = onClose;
  agentsRef.current = agents;
  catalogRef.current = catalog;

  const clearIframeTimeout = useCallback(() => {
    if (iframeTimeoutRef.current !== null) {
      clearTimeout(iframeTimeoutRef.current);
      iframeTimeoutRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearIframeTimeout();
      if (dataChangedTimerRef.current !== null) {
        clearTimeout(dataChangedTimerRef.current);
        dataChangedTimerRef.current = null;
      }
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, [clearIframeTimeout]);

  // Move focus into modal on open and restore when closed
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const raf = requestAnimationFrame(() => {
      dialogRef.current?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(raf);
      const prev = prevFocusRef.current;
      prevFocusRef.current = null;
      if (prev && prev.isConnected) {
        try {
          prev.focus({ preventScroll: true });
        } catch {
          // ignore focus error
        }
      }
    };
  }, [open]);

  // Escape handler in window capture phase so it closes ONLY this modal (not drawer / SettingsModal beneath)
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  // Scroll Tab 2 feedback banners into view so they are never hidden below the fold
  useEffect(() => {
    if (testResult) {
      testResultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [testResult]);

  useEffect(() => {
    if (syncError) {
      syncErrorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [syncError]);

  const getInstalledAgentIds = useCallback((list?: PluginPanelAgentOption[]): string[] => {
    const src = list ?? agentsRef.current;
    return src.filter((a) => a.installed).map((a) => a.id);
  }, []);

  const handleAutoSyncedResult = useCallback(
    (
      nextSummary: PluginPanelSummary,
      nextSync: PluginPanelSyncState,
      nextAgents: PluginPanelAgentOption[],
    ) => {
      if (!nextSync.connected) return;
      const key = `${nextSummary.pluginId}:${nextSync.lastSyncedAt ?? nextSync.selectedModelKeys.length}`;
      if (lastAutoSyncToastKeyRef.current === key) return;
      lastAutoSyncToastKeyRef.current = key;
      const title = nextSummary.title || nextSummary.pluginId;
      toastRef.current?.(copyRef.current.toastAutoSynced(title, nextSync.selectedModelKeys.length), true);
      const targetAgents =
        Array.isArray(nextSync.agents) && nextSync.agents.length > 0
          ? nextSync.agents
          : getInstalledAgentIds(nextAgents);
      notifyModelLayerRefresh(clientRef.current, targetAgents);
      dispatchPluginAccountsDirty(nextSummary.pluginId);
    },
    [getInstalledAgentIds],
  );

  const hydrateSyncForm = useCallback(
    (
      nextSummary: PluginPanelSummary,
      nextCatalog: PluginPanelModelCatalog | null,
      nextSync: PluginPanelSyncState,
      nextCap: PluginPanelProfileCapacity,
      forceReset: boolean,
    ) => {
      const sources = nextCatalog?.sources ?? [];
      const validKeys = new Set<string>();
      for (const src of sources) {
        for (const m of src.models) {
          validKeys.add(m.prefixedId);
        }
      }

      if (!forceReset && userDirtyRef.current) {
        // Keep user's in-progress form edits, only drop truly vanished keys if catalog is populated
        if (validKeys.size > 0) {
          setSelectedModelKeys((prev) => prev.filter((k) => validKeys.has(k)));
        }
        return;
      }

      const allowPerSource = nextSummary.modelSync?.supportsPerSource !== false;
      const allowAnthropic = nextSummary.modelSync?.supportsAnthropic !== false;
      setMode(allowPerSource && nextSync.mode === 'per-source' ? 'per-source' : 'unified');
      setProtocol(allowAnthropic && nextSync.protocol === 'anthropic' ? 'anthropic' : 'openai-compatible');
      setProviderName(
        (
          nextSync.providerName ||
          nextSummary.modelSync?.providerName ||
          nextSummary.title ||
          nextSummary.pluginId
        ).trim(),
      );
      setSelectedAgents(Array.isArray(nextSync.agents) ? [...nextSync.agents] : []);

      if (nextSync.connected && nextSync.selectedModelKeys.length > 0) {
        const keptKeys =
          validKeys.size > 0
            ? nextSync.selectedModelKeys.filter((k) => validKeys.has(k))
            : [...nextSync.selectedModelKeys];
        setSelectedModelKeys(keptKeys);
      } else {
        const recommended = pickRecommendedModelKeys(
          sources,
          [],
          Math.min(12, Math.max(0, nextCap.remainingForPlugin)),
        );
        setSelectedModelKeys(recommended);
      }
      if (forceReset) {
        setActiveSourceFilter('all');
      }
      userDirtyRef.current = false;
    },
    [],
  );

  const performOpen = useCallback(
    async (targetPluginId: string, resetIframe = true): Promise<boolean> => {
      const seq = ++reqSeqRef.current;
      // Supersede any in-flight /models refresh so it cannot overwrite a fresh open
      modelsReqSeqRef.current += 1;
      const isDifferentPlugin =
        loadedPluginIdRef.current !== null && loadedPluginIdRef.current !== targetPluginId;

      setOpening(true);
      setOpenError(null);
      setSyncError(null);
      setTestResult(null);
      setConfirmDisconnect(false);
      if (isDifferentPlugin) {
        setPanelPath(null);
        setDirectPanelUrl(null);
        setSummary(null);
        setCatalog(null);
        setSyncState(null);
        setLiveCounts(null);
        lastCountsDigestRef.current = null;
        iframeReadyRef.current = false;
      }
      if (resetIframe) {
        iframeReadyRef.current = false;
        setIframeInitAppearance({
          base: themeRef.current.base,
          themeName: themeRef.current.themeName,
          lang: locRef.current,
        });
      }
      try {
        const res = await openPluginPanel(targetPluginId, true);
        if (!mountedRef.current || reqSeqRef.current !== seq) return false;
        loadedPluginIdRef.current = targetPluginId;
        const nextAgents = Array.isArray(res.agents) ? res.agents : [];
        const nextCatalog = res.catalog ?? null;
        setPanelPath(res.panelPath);
        setKitsuneBaseUrl(res.kitsuneBaseUrl);
        setDirectPanelUrl(res.directPanelUrl ?? res.summary.directPanelUrl ?? null);
        setSummary(res.summary);
        setCatalog(nextCatalog);
        setSyncState(res.syncState);
        setCapacity(res.capacity);
        setAgents(nextAgents);
        setLiveCounts(null);
        lastCountsDigestRef.current = digestFromServer(res.summary, nextCatalog);
        pluginPanelStore.upsertSummary(res.summary);
        hydrateSyncForm(res.summary, nextCatalog, res.syncState, res.capacity, true);
        if (Boolean(res.autoSynced || res.summary.modelSync?.autoSynced) && res.syncState.connected) {
          handleAutoSyncedResult(res.summary, res.syncState, nextAgents);
        }
        if (resetIframe) {
          setIframeReloadKey((k) => k + 1);
        }
        return true;
      } catch (err) {
        if (!mountedRef.current || reqSeqRef.current !== seq) return false;
        setOpenError(err instanceof Error ? err.message : copyRef.current.errOpenPanel);
        return false;
      } finally {
        if (mountedRef.current && reqSeqRef.current === seq) {
          setOpening(false);
        }
      }
    },
    [hydrateSyncForm, handleAutoSyncedResult],
  );

  const refreshModelsData = useCallback(
    async (showSpinner = true, forceHydrate = false) => {
      const targetId = pluginIdRef.current;
      if (!targetId || !openRef.current) return;
      const seq = ++modelsReqSeqRef.current;
      if (showSpinner) setRefreshing(true);
      try {
        const res = await getPluginPanelModels(targetId);
        if (
          !mountedRef.current ||
          !openRef.current ||
          pluginIdRef.current !== targetId ||
          modelsReqSeqRef.current !== seq
        ) {
          return;
        }
        const nextAgents = Array.isArray(res.agents) ? res.agents : [];
        const nextCatalog = res.catalog ?? null;
        setSummary(res.summary);
        setCatalog(nextCatalog);
        setSyncState(res.syncState);
        setCapacity(res.capacity);
        setAgents(nextAgents);
        setDirectPanelUrl(res.summary.directPanelUrl ?? nextCatalog?.panelUrl ?? null);
        setLiveCounts(null);
        lastCountsDigestRef.current = digestFromServer(res.summary, nextCatalog);
        pluginPanelStore.upsertSummary(res.summary);
        hydrateSyncForm(res.summary, nextCatalog, res.syncState, res.capacity, forceHydrate);
        if (Boolean(res.autoSynced || res.summary.modelSync?.autoSynced) && res.syncState.connected) {
          handleAutoSyncedResult(res.summary, res.syncState, nextAgents);
        }
        dispatchPluginAccountsDirty(targetId);
      } catch (err) {
        if (
          showSpinner &&
          mountedRef.current &&
          openRef.current &&
          pluginIdRef.current === targetId &&
          modelsReqSeqRef.current === seq
        ) {
          toastRef.current?.(err instanceof Error ? err.message : copyRef.current.errLoadModels, false);
        }
      } finally {
        if (showSpinner && mountedRef.current && modelsReqSeqRef.current === seq) {
          setRefreshing(false);
        }
      }
    },
    [hydrateSyncForm, handleAutoSyncedResult],
  );

  const refreshModelsDataRef = useRef(refreshModelsData);
  refreshModelsDataRef.current = refreshModelsData;

  // Open/reset only when modal opens freshly or switches pluginId (never reload iframe on tab-only openSeq!)
  useEffect(() => {
    if (!open || !pluginId) {
      wasOpenRef.current = false;
      openedPluginIdRef.current = null;
      return;
    }
    const isSameAlreadyOpen = wasOpenRef.current && openedPluginIdRef.current === pluginId;
    wasOpenRef.current = true;
    setActiveTab(initialTab);
    if (isSameAlreadyOpen) {
      if (initialTab === 'models') {
        void refreshModelsDataRef.current(false, false);
      }
      return;
    }
    openedPluginIdRef.current = pluginId;
    loadedPluginIdRef.current = null;
    setModelSearch('');
    setActiveSourceFilter('all');
    setAdvancedOpen(false);
    setShowUninstalledAgents(false);
    setStripDismissed(false);
    setQuickSyncing(false);
    setPanelPath(null);
    setDirectPanelUrl(null);
    setSummary(null);
    setCatalog(null);
    setSyncState(null);
    setLiveCounts(null);
    setOpenError(null);
    lastCountsDigestRef.current = null;
    lastAutoSyncToastKeyRef.current = null;
    prevDisplayModelsRef.current = 0;
    iframeReadyRef.current = false;
    userDirtyRef.current = false;
    void performOpen(pluginId, true);
  }, [open, pluginId, openSeq, initialTab, performOpen]);

  // If daemon just booted and catalog isn't ready yet, poll with bounded backoff (primitive deps only)
  const isWarming =
    open &&
    Boolean(pluginId) &&
    !opening &&
    !openError &&
    (!catalog || !catalog.ready || summary?.daemonStatus === 'starting');

  useEffect(() => {
    if (!isWarming || !pluginId) return;
    let cancelled = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const scheduleNext = () => {
      if (cancelled || attempt >= WARMING_BACKOFF_MS.length) return;
      const delay = WARMING_BACKOFF_MS[attempt++];
      timer = setTimeout(() => {
        if (cancelled) return;
        void refreshModelsDataRef.current(false, false).finally(() => {
          if (!cancelled) scheduleNext();
        });
      }, delay);
    };

    scheduleNext();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [isWarming, pluginId]);

  const iframeSrc = useMemo(() => {
    if (!kitsuneBaseUrl || !panelPath) return null;
    const qIdx = panelPath.indexOf('?');
    const pathOnly = qIdx >= 0 ? panelPath.slice(0, qIdx) : panelPath;
    const qs = new URLSearchParams(qIdx >= 0 ? panelPath.slice(qIdx + 1) : '');
    qs.set('embed', 'kitsune');
    qs.set('base', iframeInitAppearance.base);
    if (iframeInitAppearance.themeName) {
      qs.set('theme', iframeInitAppearance.themeName);
    }
    qs.set('lang', iframeInitAppearance.lang);
    return `${kitsuneBaseUrl}${pathOnly}?${qs.toString()}`;
  }, [kitsuneBaseUrl, panelPath, iframeInitAppearance]);

  // Track iframe loading skeleton & 12s timeout fallback
  useEffect(() => {
    clearIframeTimeout();
    if (!open || !iframeSrc || openError) {
      setIframeLoading(false);
      setIframeTimedOut(false);
      setIframeLoadError(false);
      return;
    }
    iframeReadyRef.current = false;
    setIframeLoading(true);
    setIframeTimedOut(false);
    setIframeLoadError(false);
    iframeTimeoutRef.current = setTimeout(() => {
      if (!mountedRef.current || iframeReadyRef.current) return;
      setIframeTimedOut(true);
    }, IFRAME_LOAD_TIMEOUT_MS);
    return clearIframeTimeout;
  }, [open, iframeSrc, iframeReloadKey, openError, clearIframeTimeout]);

  const postToIframe = useCallback(
    (msg: PluginPanelHostMessage): boolean => {
      const win = iframeRef.current?.contentWindow;
      if (!win || !kitsuneBaseUrl) return false;
      const targetOrigin = resolveOrigin(kitsuneBaseUrl);
      if (targetOrigin === '*') return false;
      try {
        win.postMessage(msg, targetOrigin);
        return true;
      } catch {
        return false;
      }
    },
    [kitsuneBaseUrl],
  );

  // Sync appearance (base + themeName + locale + CSS tokens) into embedded iframe without reloading it
  const pushAppearanceToIframe = useCallback(() => {
    const cur = themeRef.current;
    postToIframe({
      type: 'kitsune:appearance',
      base: cur.base,
      ...(cur.themeName ? { theme: cur.themeName } : {}),
      lang: locRef.current,
      tokens: cur.tokens,
    });
  }, [postToIframe]);

  useEffect(() => {
    if (!open || !panelPath) return;
    pushAppearanceToIframe();
  }, [open, panelPath, theme.base, theme.themeName, theme.tokensKey, loc, pushAppearanceToIframe]);

  const handleIframeLoad = useCallback(() => {
    clearIframeTimeout();
    setIframeLoading(false);
    setIframeTimedOut(false);
    setIframeLoadError(false);
    pushAppearanceToIframe();
  }, [clearIframeTimeout, pushAppearanceToIframe]);

  const handleIframeError = useCallback(() => {
    clearIframeTimeout();
    setIframeLoading(false);
    setIframeLoadError(true);
  }, [clearIframeTimeout]);

  // Listen for origin-validated `PluginPanelClientMessage` events from embedded iframe
  useEffect(() => {
    if (!open || !pluginId || !kitsuneBaseUrl) return;
    const expectedOrigin = resolveOrigin(kitsuneBaseUrl);
    if (expectedOrigin === '*') return;

    const onMessage = (ev: MessageEvent) => {
      const iframeWin = iframeRef.current?.contentWindow;
      if (!iframeWin || ev.source !== iframeWin) return;
      if (ev.origin !== expectedOrigin) return;
      const raw = ev.data;
      if (!raw || typeof raw !== 'object') return;
      const msg = raw as PluginPanelClientMessage;

      if (msg.type === 'kitsune:ready') {
        iframeReadyRef.current = true;
        clearIframeTimeout();
        setIframeLoading(false);
        setIframeTimedOut(false);
        setIframeLoadError(false);
        pushAppearanceToIframe();
        return;
      }

      if (msg.type === 'kitsune:open-external') {
        if (typeof msg.url === 'string' && canOpenExternal(msg.url)) {
          openExternalUrl(msg.url);
        }
        return;
      }

      if (msg.type === 'kitsune:close') {
        onCloseRef.current();
        return;
      }

      if (msg.type === 'kitsune:panel-data-changed') {
        dispatchPluginAccountsDirty(pluginId);
        const channel = typeof msg.channel === 'string' ? msg.channel : '';
        const isNoisy = channel !== '' && NOISY_PANEL_CHANNELS.has(channel);
        const c = msg.counts;
        let digestChanged = true;
        if (
          c &&
          typeof c === 'object' &&
          typeof c.totalAccounts === 'number' &&
          typeof c.activeAccounts === 'number' &&
          typeof c.expiredAccounts === 'number' &&
          typeof c.totalModels === 'number'
        ) {
          const normalized: LivePanelCounts = {
            totalAccounts: c.totalAccounts,
            activeAccounts: c.activeAccounts,
            expiredAccounts: c.expiredAccounts,
            ...(typeof c.coolingAccounts === 'number' ? { coolingAccounts: c.coolingAccounts } : {}),
            totalModels: c.totalModels,
          };
          const nextDigest = formatCountsDigest(normalized);
          digestChanged = lastCountsDigestRef.current !== nextDigest;
          lastCountsDigestRef.current = nextDigest;
          setLiveCounts(normalized);
        } else if (isNoisy) {
          return;
        }
        if (!digestChanged && isNoisy) return;

        if (dataChangedTimerRef.current !== null) {
          clearTimeout(dataChangedTimerRef.current);
        }
        dataChangedTimerRef.current = setTimeout(() => {
          dataChangedTimerRef.current = null;
          void refreshModelsDataRef.current(false, false);
        }, DATA_CHANGED_DEBOUNCE_MS);
      }
    };

    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      if (dataChangedTimerRef.current !== null) {
        clearTimeout(dataChangedTimerRef.current);
        dataChangedTimerRef.current = null;
      }
    };
  }, [open, pluginId, kitsuneBaseUrl, clearIframeTimeout, pushAppearanceToIframe]);

  const handleSelectTab = useCallback(
    (nextTab: PluginPanelModalTab) => {
      setActiveTab(nextTab);
      if (nextTab === 'models' && !opening) {
        void refreshModelsDataRef.current(false, false);
      }
    },
    [opening],
  );

  const handleHeaderRefresh = useCallback(
    async (ev?: React.MouseEvent<HTMLButtonElement>) => {
      if (!pluginId) return;
      const forceHard = Boolean(ev?.shiftKey);
      if (!panelPath || openError) {
        await performOpen(pluginId, true);
        return;
      }
      if (activeTab === 'panel') {
        if (iframeReadyRef.current && !forceHard) {
          postToIframe({ type: 'kitsune:refresh' });
          await refreshModelsData(true, false);
          return;
        }
        setIframeInitAppearance({
          base: themeRef.current.base,
          themeName: themeRef.current.themeName,
          lang: locRef.current,
        });
        setIframeReloadKey((k) => k + 1);
      } else if (forceHard) {
        setIframeInitAppearance({
          base: themeRef.current.base,
          themeName: themeRef.current.themeName,
          lang: locRef.current,
        });
        setIframeReloadKey((k) => k + 1);
      }
      await refreshModelsData(true, false);
    },
    [pluginId, panelPath, openError, activeTab, performOpen, postToIframe, refreshModelsData],
  );

  const handleRestartDaemon = useCallback(async () => {
    if (!pluginId || restarting) return;
    setRestarting(true);
    try {
      const res = await controlPluginPanelDaemon(pluginId, 'restart');
      if (mountedRef.current && res?.summary) {
        setSummary(res.summary);
        pluginPanelStore.upsertSummary(res.summary);
      }
      const reopened = await performOpen(pluginId, true);
      dispatchPluginAccountsDirty(pluginId);
      if (reopened) {
        toastRef.current?.(
          copyRef.current.toastRestarted(
            res?.summary?.title || summary?.title || pluginId,
            res?.summary?.port ?? null,
          ),
          true,
        );
      } else {
        toastRef.current?.(copyRef.current.toastRestartFailed, false);
      }
    } catch (err) {
      toastRef.current?.(err instanceof Error ? err.message : copyRef.current.toastRestartFailed, false);
    } finally {
      if (mountedRef.current) {
        setRestarting(false);
      }
    }
  }, [pluginId, restarting, performOpen, summary?.title]);

  // Model catalog helpers
  const sources = useMemo(() => catalog?.sources ?? [], [catalog?.sources]);
  const totalCatalogModels = useMemo(
    () => sources.reduce((acc, s) => acc + s.models.length, 0),
    [sources],
  );
  const effectiveSourceFilter = useMemo(
    () =>
      activeSourceFilter !== 'all' && sources.some((s) => s.id === activeSourceFilter)
        ? activeSourceFilter
        : 'all',
    [activeSourceFilter, sources],
  );
  const selectedModelSet = useMemo(() => new Set(selectedModelKeys), [selectedModelKeys]);

  const visibleModelEntries = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    const entries: Array<{ source: PluginPanelModelSource; item: PluginPanelModelItem }> = [];
    for (const src of sources) {
      if (src.models.length === 0) continue;
      if (effectiveSourceFilter !== 'all' && src.id !== effectiveSourceFilter) continue;
      for (const m of src.models) {
        if (
          q &&
          !m.name.toLowerCase().includes(q) &&
          !m.id.toLowerCase().includes(q) &&
          !m.prefixedId.toLowerCase().includes(q) &&
          !src.label.toLowerCase().includes(q)
        ) {
          continue;
        }
        entries.push({ source: src, item: m });
      }
    }
    return entries;
  }, [sources, effectiveSourceFilter, modelSearch]);

  const allVisibleKeys = useMemo(
    () => visibleModelEntries.map((e) => e.item.prefixedId),
    [visibleModelEntries],
  );

  const toggleModelKey = useCallback(
    (item: PluginPanelModelItem) => {
      userDirtyRef.current = true;
      setSyncError(null);
      const isRemoving = selectedModelSet.has(item.prefixedId);
      if (isRemoving) {
        setSelectedModelKeys((prev) => prev.filter((k) => k !== item.prefixedId));
        return;
      }
      setSelectedModelKeys((prev) => (prev.includes(item.prefixedId) ? prev : [...prev, item.prefixedId]));
    },
    [selectedModelSet],
  );

  const handleSelectAllVisible = useCallback(() => {
    userDirtyRef.current = true;
    setSyncError(null);
    const cap = Math.max(0, capacity.remainingForPlugin);
    const next = [...selectedModelKeys];
    const seen = new Set(selectedModelKeys);
    let truncated = false;
    for (const k of allVisibleKeys) {
      if (seen.has(k)) continue;
      if (next.length >= cap) {
        truncated = true;
        break;
      }
      seen.add(k);
      next.push(k);
    }
    setSelectedModelKeys(next);
    if (truncated) {
      toastRef.current?.(copyRef.current.toastCappedSelection(cap), true);
    }
  }, [allVisibleKeys, selectedModelKeys, capacity.remainingForPlugin]);

  const handleClearModels = useCallback(() => {
    userDirtyRef.current = true;
    setSyncError(null);
    setSelectedModelKeys([]);
  }, []);

  const handlePickRecommended = useCallback(() => {
    userDirtyRef.current = true;
    setSyncError(null);
    const scopeSources = effectiveSourceFilter === 'all' ? [] : [effectiveSourceFilter];
    const rec = pickRecommendedModelKeys(
      sources,
      scopeSources,
      Math.min(12, Math.max(0, capacity.remainingForPlugin)),
    );
    setSelectedModelKeys(rec);
  }, [sources, effectiveSourceFilter, capacity.remainingForPlugin]);

  const toggleAgent = useCallback((agentId: string) => {
    userDirtyRef.current = true;
    setSelectedAgents((prev) =>
      prev.includes(agentId) ? prev.filter((id) => id !== agentId) : [...prev, agentId],
    );
  }, []);

  const quickRecKeys = useMemo(
    () =>
      pickRecommendedModelKeys(
        sources,
        [],
        Math.min(12, Math.max(0, capacity.remainingForPlugin)),
      ),
    [sources, capacity.remainingForPlugin],
  );

  const handleSync = useCallback(async () => {
    if (!pluginId || syncing) return;
    if (selectedModelKeys.length === 0) return;
    if (selectedModelKeys.length > capacity.remainingForPlugin) return;

    const allowPerSource = summary?.modelSync?.supportsPerSource !== false;
    const allowAnthropic = summary?.modelSync?.supportsAnthropic !== false;
    const effectiveMode: PluginModelSyncMode = allowPerSource ? mode : 'unified';
    const effectiveProtocol: PluginModelSyncProtocol = allowAnthropic ? protocol : 'openai-compatible';
    const targetPluginId = pluginId;

    setSyncing(true);
    setSyncError(null);
    setConfirmDisconnect(false);
    try {
      const effectiveSources = [
        ...new Set(selectedModelKeys.map((k) => k.split('/')[0]).filter(Boolean)),
      ];
      const fallbackName = summary?.modelSync?.providerName || summary?.title || targetPluginId;
      const res = await syncPluginPanelModels({
        pluginId: targetPluginId,
        mode: effectiveMode,
        protocol: effectiveProtocol,
        providerName: providerName.trim() || fallbackName,
        selectedSources: effectiveSources,
        selectedModelKeys: [...selectedModelKeys],
        agents: [...selectedAgents],
      });
      if (!mountedRef.current || pluginIdRef.current !== targetPluginId) return;
      setSummary(res.summary);
      setSyncState(res.syncState);
      setCapacity(res.capacity);
      userDirtyRef.current = false;
      pluginPanelStore.upsertSummary(res.summary);
      const affected =
        selectedAgents.length > 0 ? selectedAgents : getInstalledAgentIds();
      notifyModelLayerRefresh(clientRef.current, affected);
      dispatchPluginAccountsDirty(targetPluginId);
      toastRef.current?.(copyRef.current.toastSynced(res.providerCount, res.profileCount), true);
    } catch (err) {
      if (!mountedRef.current || pluginIdRef.current !== targetPluginId) return;
      const msg = err instanceof Error ? err.message : copyRef.current.toastSyncFailed;
      setSyncError(msg);
      toastRef.current?.(msg, false);
    } finally {
      if (mountedRef.current) {
        setSyncing(false);
      }
    }
  }, [
    pluginId,
    syncing,
    selectedModelKeys,
    capacity.remainingForPlugin,
    summary?.modelSync?.supportsPerSource,
    summary?.modelSync?.supportsAnthropic,
    summary?.modelSync?.providerName,
    summary?.title,
    mode,
    protocol,
    providerName,
    selectedAgents,
    getInstalledAgentIds,
  ]);

  const handleQuickConnect = useCallback(async () => {
    if (!pluginId || quickSyncing || syncing || quickRecKeys.length === 0) return;
    const targetPluginId = pluginId;
    const allowAnthropic = summary?.modelSync?.supportsAnthropic !== false;
    const recProtocol: PluginModelSyncProtocol =
      allowAnthropic && summary?.modelSync?.protocol === 'anthropic'
        ? 'anthropic'
        : 'openai-compatible';
    const fallbackName = summary?.modelSync?.providerName || summary?.title || targetPluginId;
    const effectiveSources = [
      ...new Set(quickRecKeys.map((k) => k.split('/')[0]).filter(Boolean)),
    ];
    setQuickSyncing(true);
    setSyncError(null);
    try {
      const res = await syncPluginPanelModels({
        pluginId: targetPluginId,
        mode: 'unified',
        protocol: recProtocol,
        providerName: fallbackName,
        selectedSources: effectiveSources,
        selectedModelKeys: [...quickRecKeys],
        agents: [],
      });
      if (!mountedRef.current || pluginIdRef.current !== targetPluginId) return;
      setSummary(res.summary);
      setSyncState(res.syncState);
      setCapacity(res.capacity);
      userDirtyRef.current = false;
      pluginPanelStore.upsertSummary(res.summary);
      hydrateSyncForm(res.summary, catalogRef.current, res.syncState, res.capacity, true);
      notifyModelLayerRefresh(clientRef.current, getInstalledAgentIds());
      dispatchPluginAccountsDirty(targetPluginId);
      toastRef.current?.(copyRef.current.toastSynced(res.providerCount, res.profileCount), true);
    } catch (err) {
      if (!mountedRef.current || pluginIdRef.current !== targetPluginId) return;
      const msg = err instanceof Error ? err.message : copyRef.current.toastSyncFailed;
      setSyncError(msg);
      toastRef.current?.(msg, false);
    } finally {
      if (mountedRef.current) {
        setQuickSyncing(false);
      }
    }
  }, [
    pluginId,
    quickSyncing,
    syncing,
    quickRecKeys,
    summary?.modelSync?.supportsAnthropic,
    summary?.modelSync?.protocol,
    summary?.modelSync?.providerName,
    summary?.title,
    hydrateSyncForm,
    getInstalledAgentIds,
  ]);

  const handleQuickUpdateDrifted = useCallback(async () => {
    if (!pluginId || quickSyncing || syncing) return;
    const keys =
      syncState?.selectedModelKeys && syncState.selectedModelKeys.length > 0
        ? syncState.selectedModelKeys
        : quickRecKeys;
    if (keys.length === 0) {
      handleSelectTab('models');
      return;
    }
    const targetPluginId = pluginId;
    const allowPerSource = summary?.modelSync?.supportsPerSource !== false;
    const allowAnthropic = summary?.modelSync?.supportsAnthropic !== false;
    const nextMode: PluginModelSyncMode =
      allowPerSource && (syncState?.mode ?? summary?.modelSync?.mode) === 'per-source'
        ? 'per-source'
        : 'unified';
    const nextProtocol: PluginModelSyncProtocol =
      allowAnthropic && (syncState?.protocol ?? summary?.modelSync?.protocol) === 'anthropic'
        ? 'anthropic'
        : 'openai-compatible';
    const nextName =
      (
        syncState?.providerName ||
        summary?.modelSync?.providerName ||
        summary?.title ||
        targetPluginId
      ).trim();
    const nextSources =
      syncState?.selectedSources && syncState.selectedSources.length > 0
        ? syncState.selectedSources
        : [...new Set(keys.map((k) => k.split('/')[0]).filter(Boolean))];
    const nextAgents = Array.isArray(syncState?.agents) ? syncState.agents : [];

    setQuickSyncing(true);
    setSyncError(null);
    try {
      const res = await syncPluginPanelModels({
        pluginId: targetPluginId,
        mode: nextMode,
        protocol: nextProtocol,
        providerName: nextName,
        selectedSources: nextSources,
        selectedModelKeys: [...keys],
        agents: [...nextAgents],
      });
      if (!mountedRef.current || pluginIdRef.current !== targetPluginId) return;
      setSummary(res.summary);
      setSyncState(res.syncState);
      setCapacity(res.capacity);
      userDirtyRef.current = false;
      pluginPanelStore.upsertSummary(res.summary);
      const affected = nextAgents.length > 0 ? nextAgents : getInstalledAgentIds();
      notifyModelLayerRefresh(clientRef.current, affected);
      dispatchPluginAccountsDirty(targetPluginId);
      toastRef.current?.(copyRef.current.toastSynced(res.providerCount, res.profileCount), true);
    } catch (err) {
      if (!mountedRef.current || pluginIdRef.current !== targetPluginId) return;
      const msg = err instanceof Error ? err.message : copyRef.current.toastSyncFailed;
      setSyncError(msg);
      toastRef.current?.(msg, false);
    } finally {
      if (mountedRef.current) {
        setQuickSyncing(false);
      }
    }
  }, [
    pluginId,
    quickSyncing,
    syncing,
    syncState,
    quickRecKeys,
    summary?.modelSync?.supportsPerSource,
    summary?.modelSync?.supportsAnthropic,
    summary?.modelSync?.mode,
    summary?.modelSync?.protocol,
    summary?.modelSync?.providerName,
    summary?.title,
    handleSelectTab,
    getInstalledAgentIds,
  ]);

  const handleDisconnect = useCallback(async () => {
    if (!pluginId || disconnecting) return;
    const targetPluginId = pluginId;
    setDisconnecting(true);
    setSyncError(null);
    try {
      const res = await disconnectPluginPanelModels(targetPluginId);
      if (!mountedRef.current || pluginIdRef.current !== targetPluginId) return;
      setSummary(res.summary);
      setSyncState(res.syncState);
      setCapacity(res.capacity);
      setConfirmDisconnect(false);
      setTestResult(null);
      userDirtyRef.current = false;
      pluginPanelStore.upsertSummary(res.summary);
      const affected = [
        ...new Set([...getInstalledAgentIds(), ...(syncState?.agents ?? [])]),
      ];
      notifyModelLayerRefresh(clientRef.current, affected);
      dispatchPluginAccountsDirty(targetPluginId);
      toastRef.current?.(
        copyRef.current.toastDisconnected(res.removedProviders, res.removedProfiles),
        true,
      );
    } catch (err) {
      if (!mountedRef.current || pluginIdRef.current !== targetPluginId) return;
      const msg = err instanceof Error ? err.message : copyRef.current.toastDisconnectFailed;
      setSyncError(msg);
      toastRef.current?.(msg, false);
    } finally {
      if (mountedRef.current) {
        setDisconnecting(false);
      }
    }
  }, [pluginId, disconnecting, syncState?.agents, getInstalledAgentIds]);

  const handleTestConnectivity = useCallback(async () => {
    if (!pluginId || testing) return;
    const targetPluginId = pluginId;
    setTesting(true);
    setTestResult(null);
    try {
      const candidateKey =
        selectedModelKeys[0] ??
        syncState?.selectedModelKeys?.[0] ??
        sources.find((s) => s.models.length > 0)?.models[0]?.prefixedId;
      let candidateItem: PluginPanelModelItem | undefined;
      if (candidateKey) {
        for (const s of sources) {
          candidateItem = s.models.find((m) => m.prefixedId === candidateKey);
          if (candidateItem) break;
        }
      }
      const res = await testPluginPanelModel({
        pluginId: targetPluginId,
        providerId: syncState?.managedProviderIds?.[0],
        modelId: candidateItem?.id,
        prefixedModelId: candidateItem?.prefixedId ?? candidateKey,
      });
      if (!mountedRef.current || pluginIdRef.current !== targetPluginId) return;
      setTestResult(res);
      toastRef.current?.(
        res.ok
          ? copyRef.current.testSuccess(res.latencyMs)
          : res.error || copyRef.current.testFailed(res.latencyMs),
        res.ok,
      );
    } catch (err) {
      if (!mountedRef.current || pluginIdRef.current !== targetPluginId) return;
      const msg = err instanceof Error ? err.message : String(err);
      setTestResult({
        ok: false,
        latencyMs: 0,
        error: msg,
      });
      toastRef.current?.(msg, false);
    } finally {
      if (mountedRef.current) {
        setTesting(false);
      }
    }
  }, [pluginId, testing, selectedModelKeys, syncState, sources]);

  const handleCopyGatewayUrl = useCallback(async (url: string) => {
    const ok = await copyTextToClipboard(url);
    if (!ok || !mountedRef.current) return;
    setCopiedUrl(true);
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      if (mountedRef.current) setCopiedUrl(false);
    }, 1800);
  }, []);

  const catalogTotalAccounts =
    catalog?.accountSummary?.total ?? sources.reduce((acc, s) => acc + s.accountCount, 0);
  const displayAccounts = liveCounts?.totalAccounts ?? summary?.totalAccounts ?? catalogTotalAccounts;
  const displayModels = liveCounts?.totalModels ?? summary?.totalModels ?? totalCatalogModels;

  // Re-show the top strip when models newly transition from 0 -> >0 (e.g. user dismissed 0-model hint then signed in)
  useEffect(() => {
    const prev = prevDisplayModelsRef.current;
    prevDisplayModelsRef.current = displayModels;
    if (prev === 0 && displayModels > 0) {
      setStripDismissed(false);
    }
  }, [displayModels]);

  const supportsPerSourceFlag = summary?.modelSync?.supportsPerSource !== false;
  const supportsAnthropicFlag = summary?.modelSync?.supportsAnthropic !== false;

  const hasUnsavedChanges = useMemo(() => {
    if (!syncState || !syncState.connected) return false;
    const savedMode: PluginModelSyncMode =
      supportsPerSourceFlag && syncState.mode === 'per-source' ? 'per-source' : 'unified';
    const currentMode: PluginModelSyncMode = supportsPerSourceFlag ? mode : 'unified';
    if (savedMode !== currentMode) return true;

    const savedProtocol: PluginModelSyncProtocol =
      supportsAnthropicFlag && syncState.protocol === 'anthropic' ? 'anthropic' : 'openai-compatible';
    const currentProtocol: PluginModelSyncProtocol = supportsAnthropicFlag
      ? protocol
      : 'openai-compatible';
    if (savedProtocol !== currentProtocol) return true;

    const savedName = (
      syncState.providerName ||
      summary?.modelSync?.providerName ||
      summary?.title ||
      pluginId ||
      ''
    ).trim();
    const currentName = (
      providerName.trim() ||
      summary?.modelSync?.providerName ||
      summary?.title ||
      pluginId ||
      ''
    ).trim();
    if (savedName !== currentName) return true;

    if (!areStringSetsEqual(selectedAgents, Array.isArray(syncState.agents) ? syncState.agents : [])) {
      return true;
    }

    const savedKeys = Array.isArray(syncState.selectedModelKeys) ? syncState.selectedModelKeys : [];
    const validCatalogKeys =
      totalCatalogModels > 0
        ? new Set(sources.flatMap((s) => s.models.map((m) => m.prefixedId)))
        : null;
    const comparableSavedKeys = validCatalogKeys
      ? savedKeys.filter((k) => validCatalogKeys.has(k))
      : savedKeys;
    if (!areStringSetsEqual(selectedModelKeys, comparableSavedKeys)) {
      return true;
    }
    return false;
  }, [
    syncState,
    supportsPerSourceFlag,
    supportsAnthropicFlag,
    mode,
    protocol,
    providerName,
    summary?.modelSync?.providerName,
    summary?.title,
    pluginId,
    selectedAgents,
    selectedModelKeys,
    sources,
    totalCatalogModels,
  ]);

  if (!open || !pluginId || typeof document === 'undefined') {
    return null;
  }

  const modelSyncSupported = summary ? summary.modelSync.supported : true;
  const supportsPerSource = supportsPerSourceFlag;
  const supportsAnthropic = supportsAnthropicFlag;
  const autoSyncEnabled = Boolean(summary?.modelSync?.autoSyncEnabled);
  const isConnected = Boolean(syncState?.connected ?? summary?.modelSync.connected);
  const isDrifted = Boolean(syncState?.endpointDrifted ?? summary?.modelSync.endpointDrifted);
  const syncedProviderCount =
    syncState?.managedProviderIds?.length ?? summary?.modelSync.syncedProviderCount ?? 0;
  const syncedModelCount =
    syncState?.selectedModelKeys?.length ?? summary?.modelSync.syncedModelCount ?? 0;

  const daemonStatus = summary?.daemonStatus ?? (opening ? 'starting' : 'stopped');
  const daemonStatusText =
    daemonStatus === 'running'
      ? t.statusRunning(summary?.port ?? catalog?.port ?? null)
      : daemonStatus === 'starting'
        ? t.statusStarting
        : daemonStatus === 'error'
          ? t.statusError
          : t.statusStopped;

  const activeAccounts: number | null =
    liveCounts?.activeAccounts ??
    (typeof summary?.activeAccounts === 'number' ? summary.activeAccounts : null) ??
    (typeof catalog?.accountSummary?.active === 'number' ? catalog.accountSummary.active : null);
  const expiredAccounts: number =
    liveCounts?.expiredAccounts ??
    (typeof summary?.expiredAccounts === 'number' ? summary.expiredAccounts : null) ??
    (typeof catalog?.accountSummary?.expired === 'number' ? catalog.accountSummary.expired : 0);

  const isAllExpired = activeAccounts !== null && expiredAccounts > 0 && activeAccounts === 0;
  const headerCountsText = isAllExpired
    ? t.countsAllExpired(expiredAccounts, displayModels)
    : activeAccounts !== null && expiredAccounts > 0
      ? t.countsMixed(activeAccounts, expiredAccounts, displayModels)
      : t.countsBadge(displayAccounts, displayModels);

  const accountSummarySources: PluginPanelAccountSourceSummary[] = (
    catalog?.accountSummary?.bySource ?? []
  )
    .filter((s) => s.total > 0)
    .sort((a, b) => Number(b.expired > 0) - Number(a.expired > 0) || b.total - a.total);

  const headerCountsTooltip =
    accountSummarySources.length > 0
      ? accountSummarySources
          .map((s) =>
            s.expired > 0
              ? `${s.label}: ${s.active}/${s.total} (${s.expired} expired)`
              : `${s.label}: ${s.active}/${s.total}`,
          )
          .join(' · ')
      : headerCountsText;

  const defaultProviderLabel =
    providerName.trim() || summary?.modelSync?.providerName || summary?.title || pluginId;

  const activeGatewayUrl =
    protocol === 'anthropic'
      ? catalog?.anthropicBaseUrl || catalog?.baseUrl || ''
      : catalog?.baseUrl || '';

  const activeGatewayHost = activeGatewayUrl ? formatCompactHost(activeGatewayUrl) : '';
  const otherProfilesUsed = Math.max(0, capacity.totalProfilesNow - capacity.managedProfilesNow);
  const overCapBy = Math.max(0, selectedModelKeys.length - capacity.remainingForPlugin);
  const capPct =
    capacity.remainingForPlugin > 0
      ? Math.min(100, Math.round((selectedModelKeys.length / capacity.remainingForPlugin) * 100))
      : selectedModelKeys.length > 0
        ? 100
        : 0;
  const capTone = overCapBy > 0 || capPct > 90 ? 'is-err' : capPct >= 70 ? 'is-warn' : 'is-ok';

  const installedAgents = agents.filter((a) => a.installed);
  const uninstalledAgents = agents.filter((a) => !a.installed);
  const selectedUninstalledAgents = uninstalledAgents.filter((a) => selectedAgents.includes(a.id));
  const hiddenUninstalledAgents = uninstalledAgents.filter((a) => !selectedAgents.includes(a.id));
  const visibleAgents = showUninstalledAgents
    ? [...installedAgents, ...uninstalledAgents]
    : [...installedAgents, ...selectedUninstalledAgents];
  const lastSyncClock = formatSyncTime(syncState?.lastSyncedAt ?? summary?.modelSync.lastSyncedAt);

  const canSync =
    !syncing &&
    !quickSyncing &&
    !disconnecting &&
    !opening &&
    Boolean(catalog) &&
    selectedModelKeys.length > 0 &&
    overCapBy === 0;

  const canTest =
    !testing &&
    !opening &&
    daemonStatus === 'running' &&
    (isConnected || totalCatalogModels > 0 || selectedModelKeys.length > 0);

  const handleTabListKeyDown = (ev: React.KeyboardEvent<HTMLDivElement>) => {
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      ev.preventDefault();
      handleSelectTab(activeTab === 'panel' ? 'models' : 'panel');
    } else if (ev.key === 'Home') {
      ev.preventDefault();
      handleSelectTab('panel');
    } else if (ev.key === 'End') {
      ev.preventDefault();
      handleSelectTab('models');
    }
  };

  const showCtaStrip =
    modelSyncSupported && !opening && !openError && (isDrifted || (!isConnected && !stripDismissed));
  const hintStripText =
    expiredAccounts > 0 && (activeAccounts === 0 || activeAccounts === null)
      ? autoSyncEnabled
        ? t.stripHintExpiredAuto(expiredAccounts)
        : t.stripHintExpiredManual(expiredAccounts)
      : autoSyncEnabled
        ? t.stripHintEmptyAuto
        : t.stripHintEmptyManual;

  const modalNode = (
    <div
      className="kx-pp-overlay"
      data-plugin-panel-modal={pluginId}
      onMouseDown={(ev) => {
        if (ev.target === ev.currentTarget) onCloseRef.current();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="kx-pp-modal"
        role="dialog"
        aria-modal="true"
        aria-label={summary?.title || pluginId}
      >
        {/* Header Bar */}
        <header className={`kx-pp-hd ${modelSyncSupported ? '' : 'is-no-tabs'}`}>
          <div className="kx-pp-hd-left">
            <span className="kx-pp-hd-emblem" aria-hidden="true">
              <PanelIcon size={14} />
            </span>
            <div className="kx-pp-hd-ident">
              <div className="kx-pp-hd-title-row">
                <h2 className="kx-pp-hd-title">{summary?.title || pluginId}</h2>
                <span className={`kx-pp-status-pill is-${daemonStatus}`} title={summary?.lastError || undefined}>
                  <span className="kx-pp-dot" aria-hidden="true" />
                  <span>{daemonStatusText}</span>
                </span>
              </div>
              <div className="kx-pp-hd-meta">
                <span
                  className={`kx-pp-hd-counts ${isAllExpired ? 'is-warn' : ''}`}
                  title={headerCountsTooltip}
                >
                  {headerCountsText}
                </span>
                {summary?.version && <span className="kx-mono">v{summary.version}</span>}
              </div>
            </div>
          </div>

          {/* 2 Segmented Tabs */}
          {modelSyncSupported && (
            <div
              className="kx-pp-tabs"
              role="tablist"
              aria-label={summary?.title || pluginId}
              onKeyDown={handleTabListKeyDown}
            >
              <button
                id="kx-pp-tab-panel"
                type="button"
                role="tab"
                aria-selected={activeTab === 'panel'}
                aria-controls="kx-pp-tabpanel-panel"
                tabIndex={activeTab === 'panel' ? 0 : -1}
                className={`kx-pp-tab ${activeTab === 'panel' ? 'is-active' : ''}`}
                data-pp-tab="panel"
                onClick={() => handleSelectTab('panel')}
              >
                <PanelIcon size={13} />
                <span>{t.tabPanel}</span>
              </button>
              <button
                id="kx-pp-tab-models"
                type="button"
                role="tab"
                aria-selected={activeTab === 'models'}
                aria-controls="kx-pp-tabpanel-models"
                tabIndex={activeTab === 'models' ? 0 : -1}
                className={`kx-pp-tab ${activeTab === 'models' ? 'is-active' : ''}`}
                data-pp-tab="models"
                onClick={() => handleSelectTab('models')}
              >
                <PlugSyncIcon size={13} />
                <span>{t.tabModels}</span>
                {isConnected && !isDrifted ? (
                  <span className="kx-pp-tab-badge is-ok">{t.tabSyncedBadge(syncedModelCount)}</span>
                ) : isDrifted ? (
                  <span className="kx-pp-tab-badge is-warn">
                    <span className="kx-pp-dot-xs" aria-hidden="true" />
                    <span>{t.tabDriftedBadge}</span>
                  </span>
                ) : displayModels > 0 ? (
                  <span className="kx-pp-tab-badge is-idle">
                    <span>{t.tabNotConnectedBadge}</span>
                  </span>
                ) : null}
              </button>
            </div>
          )}

          {/* Compact Quick Actions */}
          <div className="kx-pp-hd-acts">
            <button
              type="button"
              className="kx-pp-tool-btn"
              title={t.actRefreshHint}
              aria-label={t.actRefresh}
              disabled={refreshing || opening || restarting}
              onClick={(ev) => void handleHeaderRefresh(ev)}
            >
              <RefreshIcon spinning={refreshing} size={13} />
              <span className="kx-pp-tool-lbl">{t.actRefresh}</span>
            </button>
            <button
              type="button"
              className="kx-pp-tool-btn"
              title={restarting ? t.actRestarting : t.actRestart}
              aria-label={t.actRestart}
              disabled={restarting || opening}
              onClick={() => void handleRestartDaemon()}
            >
              <RestartIcon spinning={restarting} size={13} />
              <span className="kx-pp-tool-lbl">{restarting ? t.actRestarting : t.actRestart}</span>
            </button>
            {directPanelUrl && (
              <button
                type="button"
                className="kx-pp-tool-btn is-icon-only"
                title={t.actOpenExternal}
                aria-label={t.actOpenExternal}
                onClick={() => openExternalUrl(directPanelUrl)}
              >
                <ExternalLinkIcon size={13} />
              </button>
            )}
            <button
              type="button"
              className="kx-pp-close-btn"
              title={t.actClose}
              aria-label={t.actClose}
              onClick={() => onCloseRef.current()}
            >
              <CloseIcon size={14} />
            </button>
          </div>
        </header>

        {/* Body */}
        <div className="kx-pp-body">
          {/* TAB 1: Embedded Web Panel Iframe — stays mounted while modal is open */}
          <div
            id="kx-pp-tabpanel-panel"
            className={`kx-pp-panel-pane ${activeTab !== 'panel' ? 'is-hidden' : ''}`}
            role="tabpanel"
            aria-labelledby="kx-pp-tab-panel"
            aria-hidden={activeTab !== 'panel'}
          >
            {showCtaStrip &&
              (isDrifted ? (
                <div className="kx-pp-cta-strip is-warn">
                  <div className="kx-pp-cta-copy">
                    <span className="kx-pp-dot" aria-hidden="true" />
                    <span>{t.stripDrifted(summary?.port ?? catalog?.port ?? null)}</span>
                  </div>
                  <div className="kx-pp-cta-acts">
                    <button
                      type="button"
                      className="kx-pp-cta-link"
                      onClick={() => handleSelectTab('models')}
                    >
                      {t.stripConnectCustom}
                    </button>
                    <button
                      type="button"
                      className="kx-pp-cta-btn"
                      disabled={quickSyncing || syncing}
                      onClick={() => void handleQuickUpdateDrifted()}
                    >
                      {quickSyncing && <span className="kx-spinner kx-spinner-xs" aria-hidden="true" />}
                      <span>{quickSyncing ? t.btnSyncing : t.stripUpdateNow}</span>
                    </button>
                  </div>
                </div>
              ) : displayModels === 0 ? (
                <div className="kx-pp-cta-strip is-hint">
                  <div className="kx-pp-cta-copy">
                    <span className="kx-pp-dot" aria-hidden="true" />
                    <span>{hintStripText}</span>
                  </div>
                  <button
                    type="button"
                    className="kx-pp-cta-dismiss"
                    title={t.stripDismissAria}
                    aria-label={t.stripDismissAria}
                    onClick={() => setStripDismissed(true)}
                  >
                    <CloseIcon size={12} />
                  </button>
                </div>
              ) : (
                <div className="kx-pp-cta-strip is-action">
                  <div className="kx-pp-cta-copy">
                    <span className="kx-pp-dot" aria-hidden="true" />
                    <span>
                      {capacity.remainingForPlugin <= 0
                        ? t.stripCapFull
                        : t.stripNotConnected(displayModels)}
                    </span>
                  </div>
                  <div className="kx-pp-cta-acts">
                    <button
                      type="button"
                      className="kx-pp-cta-link"
                      onClick={() => handleSelectTab('models')}
                    >
                      {t.stripConnectCustom}
                    </button>
                    {quickRecKeys.length > 0 && (
                      <button
                        type="button"
                        className="kx-pp-cta-btn"
                        disabled={quickSyncing || syncing}
                        onClick={() => void handleQuickConnect()}
                      >
                        {quickSyncing && <span className="kx-spinner kx-spinner-xs" aria-hidden="true" />}
                        <span>{quickSyncing ? t.btnSyncing : t.stripConnectNow(quickRecKeys.length)}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="kx-pp-cta-dismiss"
                      title={t.stripDismissAria}
                      aria-label={t.stripDismissAria}
                      onClick={() => setStripDismissed(true)}
                    >
                      <CloseIcon size={12} />
                    </button>
                  </div>
                </div>
              ))}

            {openError ? (
              <div className="kx-pp-center-state">
                <div className="kx-pp-center-err">{openError}</div>
                <div className="kx-pp-center-acts">
                  <button
                    type="button"
                    className="kx-btn kx-btn-sm kx-btn-primary"
                    onClick={() => void performOpen(pluginId, true)}
                  >
                    {t.iframeRetry}
                  </button>
                  {directPanelUrl && (
                    <button
                      type="button"
                      className="kx-btn kx-btn-sm kx-btn-secondary"
                      onClick={() => openExternalUrl(directPanelUrl)}
                    >
                      {t.actOpenExternal}
                    </button>
                  )}
                </div>
              </div>
            ) : opening && !iframeSrc ? (
              <div className="kx-pp-center-state">
                <span className="kx-spinner kx-spinner-md" aria-hidden="true" />
                <div className="kx-pp-center-title">{t.iframeLoading}</div>
                <div className="kx-pp-center-sub">{t.iframeStartingHint}</div>
              </div>
            ) : iframeSrc ? (
              <div className="kx-pp-iframe-wrap">
                <iframe
                  key={`${pluginId}:${iframeReloadKey}`}
                  ref={iframeRef}
                  className="kx-pp-iframe"
                  src={iframeSrc}
                  title={summary?.title || pluginId}
                  sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
                  allow="clipboard-read; clipboard-write"
                  referrerPolicy="no-referrer"
                  onLoad={handleIframeLoad}
                  onError={handleIframeError}
                />
                {iframeLoadError || iframeTimedOut ? (
                  <div className="kx-pp-iframe-overlay" role="alert">
                    <div className="kx-pp-center-title">
                      {iframeLoadError ? t.iframeLoadErrTitle : t.iframeTimeoutTitle}
                    </div>
                    <div className="kx-pp-center-sub">{t.iframeTimeoutHint}</div>
                    <div className="kx-pp-center-acts">
                      <button
                        type="button"
                        className="kx-btn kx-btn-sm kx-btn-primary"
                        onClick={() => void performOpen(pluginId, true)}
                      >
                        {t.iframeRetry}
                      </button>
                      {directPanelUrl && (
                        <button
                          type="button"
                          className="kx-btn kx-btn-sm kx-btn-secondary"
                          onClick={() => openExternalUrl(directPanelUrl)}
                        >
                          {t.actOpenExternal}
                        </button>
                      )}
                    </div>
                  </div>
                ) : iframeLoading ? (
                  <div className="kx-pp-iframe-overlay" aria-busy="true" aria-live="polite">
                    <div className="kx-pp-skel" aria-hidden="true">
                      <div className="kx-pp-skel-bar is-tabs" />
                      <div className="kx-pp-skel-bar is-card" />
                      <div className="kx-pp-skel-bar is-short" />
                    </div>
                    <span className="kx-spinner kx-spinner-sm" aria-hidden="true" />
                    <div className="kx-pp-center-sub">{t.iframeLoading}</div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* TAB 2: Native One-Click Model Sync */}
          {modelSyncSupported && activeTab === 'models' && (
            <div
              id="kx-pp-tabpanel-models"
              className="kx-pp-models-pane"
              role="tabpanel"
              aria-labelledby="kx-pp-tab-models"
            >
              <div className="kx-pp-models-scroll">
                {openError ? (
                  <div className="kx-pp-center-state">
                    <div className="kx-pp-center-err">{openError}</div>
                    <button
                      type="button"
                      className="kx-btn kx-btn-sm kx-btn-primary"
                      onClick={() => void performOpen(pluginId, false)}
                    >
                      {t.iframeRetry}
                    </button>
                  </div>
                ) : opening && !catalog ? (
                  <div className="kx-pp-center-state">
                    <span className="kx-spinner kx-spinner-md" aria-hidden="true" />
                    <div className="kx-pp-center-title">{t.iframeLoading}</div>
                  </div>
                ) : (
                  <>
                    {/* 1. Top Hero Summary Strip */}
                    <section
                      className={`kx-pp-hero ${
                        isDrifted ? 'is-warn' : isConnected ? 'is-ok' : 'is-idle'
                      }`}
                    >
                      <div className="kx-pp-hero-left">
                        <div className="kx-pp-hero-title-row">
                          <span className="kx-pp-dot" aria-hidden="true" />
                          <span className="kx-pp-hero-title">
                            {isDrifted
                              ? t.heroTitleDrifted
                              : isConnected
                                ? t.heroTitleConnected
                                : t.heroTitleDisconnected}
                          </span>
                        </div>
                        <div className="kx-pp-hero-sub">
                          {isDrifted
                            ? t.heroSubDrifted
                            : isConnected
                              ? t.heroSubConnected(syncedProviderCount, syncedModelCount, autoSyncEnabled)
                              : t.heroSubDisconnected}
                        </div>
                      </div>

                      <div
                        className="kx-pp-hero-gauge"
                        title={t.quotaGaugeTooltip(
                          selectedModelKeys.length,
                          otherProfilesUsed,
                          capacity.maxProfiles,
                        )}
                      >
                        <div className="kx-pp-cap-row">
                          <span className={`kx-pp-cap-txt ${capTone}`}>
                            {t.quotaGaugeLabel(selectedModelKeys.length, capacity.remainingForPlugin)}
                          </span>
                          <span className={`kx-pp-cap-pct kx-mono ${capTone}`}>{capPct}%</span>
                        </div>
                        <div className="kx-pp-cap-track" aria-hidden="true">
                          <div className={`kx-pp-cap-fill ${capTone}`} style={{ width: `${capPct}%` }} />
                        </div>
                      </div>

                      {(activeGatewayUrl || catalog?.apiKeyPreview) && (
                        <div className="kx-pp-hero-creds">
                          {activeGatewayUrl && (
                            <button
                              type="button"
                              className={`kx-pp-cred-pill is-copyable ${copiedUrl ? 'is-copied' : ''}`}
                              title={`${activeGatewayUrl} — ${copiedUrl ? t.copiedUrlAria : t.copyUrlAria}`}
                              aria-label={`${copiedUrl ? t.copiedUrlAria : t.copyUrlAria}: ${activeGatewayUrl}`}
                              onClick={() => void handleCopyGatewayUrl(activeGatewayUrl)}
                            >
                              <span className="kx-mono kx-pp-cred-v">{activeGatewayHost}</span>
                              <span className="kx-pp-cred-ico" aria-hidden="true">
                                {copiedUrl ? <CheckIcon size={10} /> : <CopyIcon size={11} />}
                              </span>
                            </button>
                          )}
                          {catalog?.apiKeyPreview && (
                            <span
                              className="kx-pp-cred-pill"
                              title={`${t.apiKeyLabel}: ${catalog.apiKeyPreview}`}
                            >
                              <span className="kx-mono kx-pp-cred-v">{catalog.apiKeyPreview}</span>
                            </span>
                          )}
                        </div>
                      )}

                      {overCapBy > 0 && (
                        <div className="kx-pp-cap-warn kx-pp-hero-warn" role="alert">
                          {t.capacityExceeded(overCapBy, capacity.remainingForPlugin)}
                        </div>
                      )}
                    </section>

                    {/* 2. Collapsible Advanced Config Bar (hidden when 0 models so empty state stays clean) */}
                    {totalCatalogModels > 0 && (
                      <section className={`kx-pp-adv-card ${advancedOpen ? 'is-open' : ''}`}>
                        <button
                          type="button"
                          className="kx-pp-adv-bar"
                          aria-expanded={advancedOpen}
                          aria-controls="kx-pp-adv-body"
                          onClick={() => setAdvancedOpen((prev) => !prev)}
                        >
                          <span className="kx-pp-adv-summary">
                            <span className="kx-pp-adv-chip is-name" title={defaultProviderLabel}>
                              {defaultProviderLabel}
                            </span>
                            <span className="kx-pp-adv-sep" aria-hidden="true">
                              ·
                            </span>
                            <span className="kx-pp-adv-chip">
                              {mode === 'per-source' && supportsPerSource
                                ? t.modePerSourceShort
                                : t.modeUnifiedShort}
                            </span>
                            <span className="kx-pp-adv-sep" aria-hidden="true">
                              ·
                            </span>
                            <span className="kx-pp-adv-chip">
                              {protocol === 'anthropic' && supportsAnthropic
                                ? t.protocolAnthropicShort
                                : t.protocolOpenaiShort}
                            </span>
                            {agents.length > 0 && (
                              <>
                                <span className="kx-pp-adv-sep" aria-hidden="true">
                                  ·
                                </span>
                                <span className="kx-pp-adv-chip">
                                  {selectedAgents.length === 0
                                    ? t.advAgentsAllInstalled(installedAgents.length)
                                    : t.advAgentsSelected(selectedAgents.length)}
                                </span>
                              </>
                            )}
                          </span>
                          <span className="kx-pp-adv-toggle">
                            <span>{advancedOpen ? t.advCollapse : t.advExpand}</span>
                            <ChevronDownIcon size={12} rotated={advancedOpen} />
                          </span>
                        </button>

                        {advancedOpen && (
                          <div id="kx-pp-adv-body" className="kx-pp-adv-body">
                            <div className="kx-pp-opt-grid">
                              {/* Provider Mode */}
                              <div className="kx-pp-field">
                                <span id="kx-pp-mode-label" className="kx-pp-label">
                                  {t.modeLabel}
                                </span>
                                <div
                                  className="kx-pp-seg-group"
                                  role="radiogroup"
                                  aria-labelledby="kx-pp-mode-label"
                                  onKeyDown={(ev) => {
                                    if (!supportsPerSource) return;
                                    if (
                                      ev.key === 'ArrowLeft' ||
                                      ev.key === 'ArrowRight' ||
                                      ev.key === 'ArrowUp' ||
                                      ev.key === 'ArrowDown'
                                    ) {
                                      ev.preventDefault();
                                      userDirtyRef.current = true;
                                      setMode((prev) => (prev === 'unified' ? 'per-source' : 'unified'));
                                    }
                                  }}
                                >
                                  <button
                                    type="button"
                                    role="radio"
                                    aria-checked={mode === 'unified'}
                                    tabIndex={mode === 'unified' ? 0 : -1}
                                    className={`kx-pp-seg-btn ${mode === 'unified' ? 'is-active' : ''}`}
                                    onClick={() => {
                                      userDirtyRef.current = true;
                                      setMode('unified');
                                    }}
                                  >
                                    {t.modeUnified}
                                  </button>
                                  {supportsPerSource && (
                                    <button
                                      type="button"
                                      role="radio"
                                      aria-checked={mode === 'per-source'}
                                      tabIndex={mode === 'per-source' ? 0 : -1}
                                      className={`kx-pp-seg-btn ${mode === 'per-source' ? 'is-active' : ''}`}
                                      onClick={() => {
                                        userDirtyRef.current = true;
                                        setMode('per-source');
                                      }}
                                    >
                                      {t.modePerSource}
                                    </button>
                                  )}
                                </div>
                                <div className="kx-pp-hint">
                                  {mode === 'unified' ? t.modeUnifiedHint : t.modePerSourceHint}
                                </div>
                              </div>

                              {/* Protocol */}
                              <div className="kx-pp-field">
                                <span id="kx-pp-protocol-label" className="kx-pp-label">
                                  {t.protocolLabel}
                                </span>
                                <div
                                  className="kx-pp-seg-group"
                                  role="radiogroup"
                                  aria-labelledby="kx-pp-protocol-label"
                                  onKeyDown={(ev) => {
                                    if (!supportsAnthropic) return;
                                    if (
                                      ev.key === 'ArrowLeft' ||
                                      ev.key === 'ArrowRight' ||
                                      ev.key === 'ArrowUp' ||
                                      ev.key === 'ArrowDown'
                                    ) {
                                      ev.preventDefault();
                                      userDirtyRef.current = true;
                                      setProtocol((prev) =>
                                        prev === 'openai-compatible' ? 'anthropic' : 'openai-compatible',
                                      );
                                    }
                                  }}
                                >
                                  <button
                                    type="button"
                                    role="radio"
                                    aria-checked={protocol === 'openai-compatible'}
                                    tabIndex={protocol === 'openai-compatible' ? 0 : -1}
                                    className={`kx-pp-seg-btn ${protocol === 'openai-compatible' ? 'is-active' : ''}`}
                                    onClick={() => {
                                      userDirtyRef.current = true;
                                      setProtocol('openai-compatible');
                                    }}
                                  >
                                    {t.protocolOpenai}
                                  </button>
                                  {supportsAnthropic && (
                                    <button
                                      type="button"
                                      role="radio"
                                      aria-checked={protocol === 'anthropic'}
                                      tabIndex={protocol === 'anthropic' ? 0 : -1}
                                      className={`kx-pp-seg-btn ${protocol === 'anthropic' ? 'is-active' : ''}`}
                                      onClick={() => {
                                        userDirtyRef.current = true;
                                        setProtocol('anthropic');
                                      }}
                                    >
                                      {t.protocolAnthropic}
                                    </button>
                                  )}
                                </div>
                              </div>

                              {/* Provider Display Name */}
                              <div className="kx-pp-field">
                                <label className="kx-pp-label" htmlFor="kx-pp-provider-name">
                                  {t.providerNameLabel}
                                </label>
                                <input
                                  id="kx-pp-provider-name"
                                  type="text"
                                  className="kx-input kx-pp-input kx-pp-text-input"
                                  value={providerName}
                                  placeholder={defaultProviderLabel || t.providerNamePlaceholder}
                                  maxLength={48}
                                  onChange={(ev) => {
                                    userDirtyRef.current = true;
                                    setProviderName(ev.target.value);
                                  }}
                                />
                                {mode === 'per-source' && supportsPerSource && (
                                  <div className="kx-pp-hint">
                                    {t.providerNamePerSourceHint(defaultProviderLabel)}
                                  </div>
                                )}
                              </div>

                              {/* Target Agents */}
                              {agents.length > 0 && (
                                <div className="kx-pp-field">
                                  <span id="kx-pp-agents-label" className="kx-pp-label">
                                    {t.agentsLabel}
                                  </span>
                                  <div
                                    className="kx-pp-chips"
                                    role="group"
                                    aria-labelledby="kx-pp-agents-label"
                                  >
                                    <button
                                      type="button"
                                      aria-pressed={selectedAgents.length === 0}
                                      className={`kx-pp-chip ${selectedAgents.length === 0 ? 'is-active' : ''}`}
                                      onClick={() => {
                                        userDirtyRef.current = true;
                                        setSelectedAgents([]);
                                      }}
                                    >
                                      {t.agentsAll}
                                    </button>
                                    {visibleAgents.map((ag) => {
                                      const active = selectedAgents.includes(ag.id);
                                      return (
                                        <button
                                          key={ag.id}
                                          type="button"
                                          aria-pressed={active}
                                          className={`kx-pp-chip ${active ? 'is-active' : ''} ${
                                            !ag.installed ? 'is-muted' : ''
                                          }`}
                                          onClick={() => toggleAgent(ag.id)}
                                        >
                                          <span>{ag.label}</span>
                                          {!ag.installed && (
                                            <span className="kx-pp-chip-tag">{t.agentsNotInstalled}</span>
                                          )}
                                        </button>
                                      );
                                    })}
                                    {hiddenUninstalledAgents.length > 0 && (
                                      <button
                                        type="button"
                                        className="kx-pp-chip-more"
                                        aria-expanded={showUninstalledAgents}
                                        onClick={() => setShowUninstalledAgents((prev) => !prev)}
                                      >
                                        {showUninstalledAgents
                                          ? t.agentsHideUninstalled
                                          : t.agentsShowUninstalled(hiddenUninstalledAgents.length)}
                                      </button>
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </section>
                    )}

                    {/* 3. Segmented Source Filter + Search Toolbar (1 compact row) */}
                    {totalCatalogModels > 0 && (
                      <div className="kx-pp-filter-row">
                        <div
                          className="kx-pp-seg-filter"
                          role="group"
                          aria-label={t.sourcesLabel}
                        >
                          <button
                            type="button"
                            aria-pressed={effectiveSourceFilter === 'all'}
                            className={`kx-pp-seg-pill ${effectiveSourceFilter === 'all' ? 'is-active' : ''}`}
                            onClick={() => setActiveSourceFilter('all')}
                          >
                            <span>{t.sourcesAll}</span>
                            <span className="kx-pp-seg-cnt kx-mono">{totalCatalogModels}</span>
                          </button>
                          {sources.map((src) => {
                            const active = effectiveSourceFilter === src.id;
                            const activeInSource = src.activeAccountCount ?? src.accountCount;
                            const empty = src.models.length === 0;
                            return (
                              <button
                                key={src.id}
                                type="button"
                                aria-pressed={active}
                                title={t.sourceFilterTooltip(
                                  activeInSource,
                                  src.accountCount,
                                  src.models.length,
                                )}
                                className={`kx-pp-seg-pill ${active ? 'is-active' : ''} ${
                                  empty ? 'is-empty' : ''
                                }`}
                                onClick={() => setActiveSourceFilter(src.id)}
                              >
                                <span>{src.label}</span>
                                <span className="kx-pp-seg-cnt kx-mono">{src.models.length}</span>
                              </button>
                            );
                          })}
                        </div>

                        <div className="kx-pp-filter-tools">
                          <div className="kx-pp-search-wrap">
                            <span className="kx-pp-search-ico" aria-hidden="true">
                              <SearchIcon size={13} />
                            </span>
                            <input
                              type="text"
                              className="kx-input kx-pp-search-input"
                              value={modelSearch}
                              placeholder={t.searchPlaceholder}
                              aria-label={t.searchPlaceholder}
                              spellCheck={false}
                              autoComplete="off"
                              onChange={(ev) => setModelSearch(ev.target.value)}
                            />
                            {modelSearch && (
                              <button
                                type="button"
                                className="kx-pp-search-clear"
                                aria-label={t.searchClearAria}
                                onClick={() => setModelSearch('')}
                              >
                                <CloseIcon size={12} />
                              </button>
                            )}
                          </div>
                          <div className="kx-pp-quick-acts">
                            <button
                              type="button"
                              className="kx-pp-mini-btn is-accent"
                              title={t.btnRecommendedHint}
                              disabled={totalCatalogModels === 0}
                              onClick={handlePickRecommended}
                            >
                              {t.btnRecommended}
                            </button>
                            <button
                              type="button"
                              className="kx-pp-mini-btn"
                              title={t.btnSelectAllVisibleHint}
                              disabled={allVisibleKeys.length === 0}
                              onClick={handleSelectAllVisible}
                            >
                              {t.btnSelectAllVisible}
                            </button>
                            <button
                              type="button"
                              className="kx-pp-mini-btn"
                              disabled={selectedModelKeys.length === 0}
                              onClick={handleClearModels}
                            >
                              {t.btnClearAll}
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* 4. Model Card Grid / Empty State */}
                    {totalCatalogModels === 0 ? (
                      <div className="kx-pp-empty-box">
                        <div className="kx-pp-empty-title">{t.emptyCatalogTitle}</div>
                        <div className="kx-pp-empty-desc">{t.emptyCatalogDesc}</div>
                        {accountSummarySources.length > 0 && (
                          <div className="kx-pp-expired-list">
                            {accountSummarySources.map((src) => (
                              <div
                                key={src.id}
                                className={`kx-pp-expired-item ${src.expired > 0 ? '' : 'is-neutral'}`}
                              >
                                <span>
                                  {src.expired > 0
                                    ? t.emptySourceExpired(src.label, src.expired)
                                    : t.emptySourceInactive(src.label, src.total)}
                                  {src.lastError ? ` (${src.lastError})` : ''}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                        <button
                          type="button"
                          className="kx-btn kx-btn-sm kx-btn-primary"
                          onClick={() => handleSelectTab('panel')}
                        >
                          {t.emptyCatalogCta}
                        </button>
                      </div>
                    ) : visibleModelEntries.length === 0 ? (
                      <div className="kx-pp-inline-empty">{t.emptySearch}</div>
                    ) : (
                      <div className="kx-pp-model-grid">
                        {visibleModelEntries.map(({ source, item }) => {
                          const checked = selectedModelSet.has(item.prefixedId);
                          const shownId = mode === 'unified' ? item.prefixedId : item.id;
                          const ctxTxt = formatContextWindow(item.contextWindow);
                          const maxTxt = formatContextWindow(item.maxTokens);
                          const hasThinking =
                            Array.isArray(item.thinkingLevels) && item.thinkingLevels.length > 0;
                          return (
                            <div
                              key={item.prefixedId}
                              role="checkbox"
                              aria-checked={checked}
                              tabIndex={0}
                              className={`kx-pp-model-card ${checked ? 'is-selected' : ''}`}
                              onClick={() => toggleModelKey(item)}
                              onKeyDown={(ev) => {
                                if (ev.key === ' ' || ev.key === 'Enter') {
                                  ev.preventDefault();
                                  toggleModelKey(item);
                                }
                              }}
                            >
                              <div className="kx-pp-model-card-top">
                                <span className="kx-pp-model-name" title={item.name}>
                                  {item.name}
                                </span>
                                <span
                                  className={`kx-pp-circle-check ${checked ? 'is-checked' : ''}`}
                                  aria-hidden="true"
                                >
                                  {checked && <CheckIcon size={10} />}
                                </span>
                              </div>
                              <div className="kx-pp-model-id kx-mono" title={shownId}>
                                {shownId}
                              </div>
                              <div className="kx-pp-model-card-foot">
                                {ctxTxt && (
                                  <span className="kx-pp-meta-pill is-ctx kx-mono">{ctxTxt}</span>
                                )}
                                {maxTxt && (
                                  <span className="kx-pp-meta-pill kx-mono">
                                    {t.badgeMaxTokens(maxTxt)}
                                  </span>
                                )}
                                {item.supportsImages && (
                                  <span className="kx-pp-meta-pill is-cap">{t.badgeVision}</span>
                                )}
                                {hasThinking && (
                                  <span className="kx-pp-meta-pill is-think">{t.badgeThinking}</span>
                                )}
                                {effectiveSourceFilter === 'all' && (
                                  <span className="kx-pp-meta-pill is-source" title={source.label}>
                                    {source.label}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Inline Test Result or Sync Error */}
                    {testResult && (
                      <div
                        ref={testResultRef}
                        className={`kx-pp-test-res ${testResult.ok ? 'is-ok' : 'is-err'}`}
                        role="status"
                      >
                        <div className="kx-pp-test-hd">
                          <span className="kx-pp-test-title">
                            {testResult.ok
                              ? t.testSuccess(testResult.latencyMs)
                              : t.testFailed(testResult.latencyMs)}
                          </span>
                          {testResult.modelId && (
                            <span className="kx-pp-test-model kx-mono">{testResult.modelId}</span>
                          )}
                        </div>
                        {testResult.ok && testResult.reply && (
                          <div className="kx-pp-test-body">{testResult.reply}</div>
                        )}
                        {!testResult.ok && (testResult.error || testResult.diagnostic) && (
                          <div className="kx-pp-test-body">
                            {testResult.error}
                            {testResult.diagnostic && testResult.diagnostic !== testResult.error
                              ? ` — ${testResult.diagnostic}`
                              : ''}
                          </div>
                        )}
                      </div>
                    )}

                    {syncError && (
                      <div ref={syncErrorRef} className="kx-inline-err" role="alert">
                        {syncError}
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Footer Actions */}
              <footer className="kx-pp-ft">
                <div className="kx-pp-ft-left">
                  {isConnected &&
                    (confirmDisconnect ? (
                      <div className="kx-pp-confirm-bar">
                        <span className="kx-pp-confirm-txt">{t.confirmDisconnectPrompt}</span>
                        <button
                          type="button"
                          className="kx-btn kx-btn-sm kx-pp-btn-danger"
                          disabled={disconnecting}
                          onClick={() => void handleDisconnect()}
                        >
                          {disconnecting && <span className="kx-spinner kx-spinner-xs" aria-hidden="true" />}
                          <span>{t.btnConfirmDisconnect}</span>
                        </button>
                        <button
                          type="button"
                          className="kx-btn kx-btn-sm kx-btn-ghost"
                          disabled={disconnecting}
                          onClick={() => setConfirmDisconnect(false)}
                        >
                          {t.btnCancel}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="kx-pp-disconnect-btn"
                        disabled={syncing || disconnecting}
                        onClick={() => setConfirmDisconnect(true)}
                      >
                        {t.btnDisconnect}
                      </button>
                    ))}
                  {!confirmDisconnect &&
                    (hasUnsavedChanges && isConnected ? (
                      <span className="kx-pp-unsaved-pill" role="status">
                        {t.unsavedChangesPill(selectedModelKeys.length)}
                      </span>
                    ) : isConnected && lastSyncClock ? (
                      <span className="kx-pp-ft-meta">{t.lastSyncedAt(lastSyncClock)}</span>
                    ) : null)}
                </div>

                <div className="kx-pp-ft-acts">
                  <button
                    type="button"
                    className="kx-btn kx-btn-sm kx-btn-secondary"
                    disabled={!canTest}
                    onClick={() => void handleTestConnectivity()}
                  >
                    {testing ? (
                      <span className="kx-spinner kx-spinner-xs" aria-hidden="true" />
                    ) : (
                      <BoltIcon size={12} />
                    )}
                    <span>{testing ? t.btnTesting : t.btnTest}</span>
                  </button>
                  <button
                    type="button"
                    className="kx-btn kx-btn-sm kx-btn-primary"
                    disabled={!canSync}
                    onClick={() => void handleSync()}
                  >
                    {syncing && <span className="kx-spinner kx-spinner-xs" aria-hidden="true" />}
                    <span>
                      {syncing ? t.btnSyncing : isConnected ? t.btnUpdateSync : t.btnSync}
                    </span>
                  </button>
                </div>
              </footer>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(modalNode, document.body);
}

// ---------------------------------------------------------------------------
// 7. Singleton Portaled Modal Host (`PluginPackPanelModalHost`)
// ---------------------------------------------------------------------------

export function PluginPackPanelModalHost({
  locale,
  client,
  toast,
}: PluginPackPanelModalHostProps = {}): React.ReactElement | null {
  const isOwner = useSingletonHostOwnership();
  const modalState = useModalBusState();

  useEffect(() => {
    registerAmbientContext(client, toast, locale);
  }, [client, toast, locale]);

  if (!isOwner || !modalState.open || !modalState.pluginId) {
    return null;
  }

  return (
    <PluginPackPanelModal
      open={modalState.open}
      pluginId={modalState.pluginId}
      initialTab={modalState.initialTab}
      openSeq={modalState.openSeq}
      locale={modalState.locale ?? locale ?? ambientLocale}
      client={modalState.client ?? client ?? ambientClient}
      toast={modalState.toast ?? toast ?? ambientToast}
      onClose={closePluginPanelModal}
    />
  );
}

// ---------------------------------------------------------------------------
// 8. Mount Point 1 — Plugin Pack Card Action (`PluginPackCardAction`)
// ---------------------------------------------------------------------------

export function PluginPackCardAction({
  pluginId,
  enabled,
  locale,
  client,
  toast,
}: PluginPackCardActionProps): React.ReactElement | null {
  const loc = normalizeLocale(locale);
  const t = COPY[loc];
  const snap = usePluginPanelsStore();
  const prevEnabledRef = useRef<boolean>(enabled);

  useEffect(() => {
    registerAmbientContext(client, toast, locale);
  }, [client, toast, locale]);

  useEffect(() => {
    if (snap.loadedAt === 0 && !snap.loading && !snap.error) {
      void pluginPanelStore.load(false).catch(() => {
        // fail-soft with backoff inside pluginPanelStore while local backend starts
      });
    }
  }, [snap.loadedAt, snap.loading, snap.error]);

  useEffect(() => {
    if (prevEnabledRef.current !== enabled) {
      prevEnabledRef.current = enabled;
      const timer = setTimeout(() => {
        void pluginPanelStore.load(true).catch(() => {});
      }, 450);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [enabled]);

  const panel = useMemo(
    () => snap.panels.find((p) => p.pluginId === pluginId) ?? null,
    [snap.panels, pluginId],
  );

  if (!panel || !enabled) {
    return null;
  }

  const sync = panel.modelSync;
  const statusTone = panel.daemonStatus;
  const isStartAndConnect =
    panel.daemonStatus === 'stopped' && !sync.connected && Boolean(sync.autoSyncEnabled);

  return (
    <>
      <div
        className="kx-pp-card-bar"
        data-plugin-panel-card-action={pluginId}
        onClick={(ev) => ev.stopPropagation()}
        onMouseDown={(ev) => ev.stopPropagation()}
      >
        <div className="kx-pp-card-bar-l">
          <span
            className={`kx-pp-status-dot is-${statusTone}`}
            title={
              statusTone === 'running'
                ? t.statusRunning(panel.port)
                : statusTone === 'starting'
                  ? t.statusStarting
                  : statusTone === 'error'
                    ? panel.lastError || t.statusError
                    : t.statusStopped
            }
          />
          {sync.supported && (
            <button
              type="button"
              className={`kx-pp-card-sync-pill ${
                sync.endpointDrifted ? 'is-warn' : sync.connected ? 'is-ok' : 'is-idle'
              }`}
              onClick={(ev) => {
                ev.stopPropagation();
                openPluginPanelModal(pluginId, 'models', { locale, client, toast });
              }}
            >
              {sync.endpointDrifted
                ? t.cardDrifted
                : sync.connected
                  ? t.cardSynced(sync.syncedModelCount)
                  : t.cardConnect}
            </button>
          )}
        </div>
        <button
          type="button"
          className="kx-pp-card-open-btn"
          onClick={(ev) => {
            ev.stopPropagation();
            openPluginPanelModal(pluginId, 'panel', { locale, client, toast });
          }}
        >
          <span>{isStartAndConnect ? t.cardStartAndConnect : t.cardOpenPanel}</span>
          <span className="kx-pp-chev" aria-hidden="true">
            ›
          </span>
        </button>
      </div>
      <PluginPackPanelModalHost locale={locale} client={client} toast={toast} />
    </>
  );
}

// ---------------------------------------------------------------------------
// 9. Mount Point 2 — Plugin Pack Detail Drawer Section (`PluginPackDrawerSection`)
// ---------------------------------------------------------------------------

const DRAWER_ENABLE_BACKOFF_MS = [350, 900, 1800, 3200] as const;

export function PluginPackDrawerSection({
  pluginId,
  installed = true,
  enabled,
  locale,
  client,
  toast,
  onEnable,
}: PluginPackDrawerSectionProps): React.ReactElement | null {
  const loc = normalizeLocale(locale);
  const t = COPY[loc];
  const snap = usePluginPanelsStore();
  const prevEnabledRef = useRef<boolean>(enabled);
  const [activating, setActivating] = useState(false);

  useEffect(() => {
    registerAmbientContext(client, toast, locale);
  }, [client, toast, locale]);

  useEffect(() => {
    void pluginPanelStore.load(true).catch(() => {
      // fail-soft
    });
  }, [pluginId]);

  useEffect(() => {
    const prev = prevEnabledRef.current;
    prevEnabledRef.current = enabled;
    if (!enabled) {
      setActivating(false);
      if (prev) {
        void pluginPanelStore.load(true).catch(() => {});
      }
      return;
    }
    if (!prev && enabled) {
      let cancelled = false;
      let attempt = 0;
      let timer: ReturnType<typeof setTimeout> | null = null;
      setActivating(true);

      const poll = () => {
        if (cancelled || attempt >= DRAWER_ENABLE_BACKOFF_MS.length) {
          if (!cancelled) setActivating(false);
          return;
        }
        const delay = DRAWER_ENABLE_BACKOFF_MS[attempt++];
        timer = setTimeout(() => {
          if (cancelled) return;
          void pluginPanelStore
            .load(true)
            .then((panels) => {
              if (cancelled) return;
              const match = panels.find((p) => p.pluginId === pluginId);
              if (match && match.enabled && match.daemonStatus !== 'starting') {
                setActivating(false);
                return;
              }
              poll();
            })
            .catch(() => {
              if (!cancelled) poll();
            });
        }, delay);
      };

      poll();
      return () => {
        cancelled = true;
        if (timer !== null) clearTimeout(timer);
      };
    }
    return undefined;
  }, [pluginId, enabled]);

  const panel = useMemo(
    () => snap.panels.find((p) => p.pluginId === pluginId) ?? null,
    [snap.panels, pluginId],
  );

  if (!panel || !installed) {
    return null;
  }

  const isEnabled = enabled && (panel.enabled || activating);
  const isActivating = activating && (!panel.enabled || panel.daemonStatus === 'starting');
  const sync = panel.modelSync;
  const isStartAndConnect =
    panel.daemonStatus === 'stopped' && !sync.connected && Boolean(sync.autoSyncEnabled);

  const daemonPillClass = !enabled
    ? 'is-stopped'
    : isActivating
      ? 'is-starting'
      : `is-${panel.daemonStatus}`;

  const daemonPillText = !enabled
    ? t.drawerEnablePrompt
    : isActivating
      ? t.drawerDaemonStarting
      : panel.daemonStatus === 'running'
        ? t.drawerDaemonRunning(panel.port, panel.totalAccounts, panel.totalModels)
        : panel.daemonStatus === 'starting'
          ? t.drawerDaemonStarting
          : panel.daemonStatus === 'error'
            ? t.drawerDaemonError
            : t.drawerDaemonStopped;

  return (
    <>
      <section className="kx-pp-drawer-sec" data-plugin-panel-drawer={pluginId}>
        <div className="kx-pp-drawer-hd">
          <div className="kx-pp-drawer-title-row">
            <span className="kx-pp-drawer-ico" aria-hidden="true">
              <PanelIcon size={13} />
            </span>
            <span className="kx-pp-drawer-title">{t.drawerTitle}</span>
          </div>
          {!enabled && onEnable && (
            <button type="button" className="kx-pp-mini-btn is-accent" onClick={onEnable}>
              {t.drawerEnableBtn}
            </button>
          )}
        </div>

        <div className="kx-pp-drawer-pills">
          <div
            className={`kx-pp-drawer-pill ${daemonPillClass}`}
            title={panel.lastError || undefined}
          >
            <span className="kx-pp-dot" aria-hidden="true" />
            <span>{daemonPillText}</span>
          </div>

          {sync.supported && (
            <div
              className={`kx-pp-drawer-sync ${
                sync.endpointDrifted ? 'is-warn' : sync.connected ? 'is-ok' : 'is-idle'
              }`}
            >
              <PlugSyncIcon size={12} />
              <span>
                {sync.endpointDrifted
                  ? t.drawerSyncDrifted
                  : sync.connected
                    ? t.drawerSyncConnected(
                        sync.providerName || panel.title,
                        sync.syncedModelCount,
                      )
                    : t.drawerSyncDisconnected}
              </span>
            </div>
          )}
        </div>

        <div className="kx-pp-drawer-acts">
          <button
            type="button"
            className="kx-btn kx-btn-sm kx-btn-primary kx-pp-drawer-btn"
            disabled={!isEnabled}
            onClick={() => openPluginPanelModal(pluginId, 'panel', { locale, client, toast })}
          >
            {isActivating ? (
              <span className="kx-spinner kx-spinner-xs" aria-hidden="true" />
            ) : (
              <PanelIcon size={13} />
            )}
            <span>
              {isActivating
                ? t.drawerActivatingBtn
                : isStartAndConnect
                  ? t.drawerStartAndConnectBtn
                  : t.drawerOpenPanelBtn}
            </span>
          </button>
          {sync.supported && !(isStartAndConnect && isEnabled) && (
            <button
              type="button"
              className="kx-btn kx-btn-sm kx-btn-secondary kx-pp-drawer-btn"
              disabled={!isEnabled}
              onClick={() => openPluginPanelModal(pluginId, 'models', { locale, client, toast })}
            >
              <PlugSyncIcon size={13} />
              <span>
                {sync.endpointDrifted
                  ? t.drawerUpdateModelsBtn
                  : sync.connected
                    ? t.drawerManageModelsBtn
                    : t.drawerConnectBtn}
              </span>
            </button>
          )}
        </div>
      </section>
      <PluginPackPanelModalHost locale={locale} client={client} toast={toast} />
    </>
  );
}

// ---------------------------------------------------------------------------
// 10. Mount Point 3 — Settings -> Models Banner (`PluginPackModelsSection`)
// ---------------------------------------------------------------------------

export function PluginPackModelsSection({
  locale,
  client,
  toast,
}: PluginPackModelsSectionProps): React.ReactElement | null {
  const loc = normalizeLocale(locale);
  const t = COPY[loc];
  const snap = usePluginPanelsStore();

  useEffect(() => {
    registerAmbientContext(client, toast, locale);
  }, [client, toast, locale]);

  useEffect(() => {
    void pluginPanelStore.load(true).catch(() => {
      // fail-soft
    });
  }, []);

  const eligiblePanels = useMemo(
    () => snap.panels.filter((p) => p.enabled && p.modelSync.supported),
    [snap.panels],
  );

  const handleRefresh = useCallback(() => {
    void pluginPanelStore.load(true).catch(() => {});
  }, []);

  if (eligiblePanels.length === 0) {
    return null;
  }

  return (
    <>
      <section
        className="ms-sec kx-pp-models-sec"
        data-setting="models.pluginPools"
        data-kitsune-plugin-pools-section=""
      >
        <div className="ms-sec-head">
          <div className="ms-sec-head-copy">
            <div className="ms-sec-title-row">
              <span className="kx-pp-sec-ico" aria-hidden="true">
                <PanelIcon size={14} />
              </span>
              <h3 className="ms-sec-title">{t.modelsSecTitle}</h3>
            </div>
            <p className="ms-sec-desc">{t.modelsSecDesc}</p>
          </div>
          <div className="ms-sec-head-acts">
            <button
              type="button"
              className="ms-sec-icon-btn"
              aria-label={t.modelsSecRefreshAria}
              title={t.modelsSecRefreshAria}
              disabled={snap.loading}
              onClick={handleRefresh}
            >
              <RefreshIcon spinning={snap.loading} size={12} />
            </button>
          </div>
        </div>

        <div className="ms-sec-card">
          <div className="ms-sec-rows">
            {eligiblePanels.map((panel) => {
              const sync = panel.modelSync;
              const isConnected = sync.connected;
              const isDrifted = sync.endpointDrifted;

              let statusClass = 'is-idle';
              let statusText = t.modelsSecStatusStopped;
              if (isDrifted) {
                statusClass = 'is-warn';
                statusText = t.modelsSecStatusDrifted;
              } else if (panel.daemonStatus === 'running') {
                statusClass = isConnected ? 'is-ok' : 'is-info';
                statusText = isConnected
                  ? t.modelsSecStatusRunningSynced(sync.syncedModelCount)
                  : t.modelsSecStatusRunningIdle(panel.totalAccounts);
              } else if (panel.daemonStatus === 'starting') {
                statusClass = 'is-warn';
                statusText = t.modelsSecStatusStarting;
              } else if (panel.daemonStatus === 'error') {
                statusClass = 'is-err';
                statusText = t.modelsSecStatusError;
              }

              return (
                <div
                  key={panel.pluginId}
                  className={`ms-sec-row ${isConnected && !isDrifted ? 'is-active' : ''}`}
                  data-plugin-pool-row={panel.pluginId}
                >
                  <div className="ms-sec-row-main">
                    <div className="ms-sec-row-top">
                      <span className="ms-sec-acct-agent">{panel.title}</span>
                      {panel.port && (
                        <span className="kx-pp-port-pill kx-mono">:{panel.port}</span>
                      )}
                      <span className={`kx-pp-sec-pill ${statusClass}`}>
                        <span className="kx-pp-dot-xs" aria-hidden="true" />
                        <span>{statusText}</span>
                      </span>
                    </div>
                    <div className="ms-sec-row-sub">
                      {panel.subtitle || panel.name}
                      {isConnected && sync.providerName ? ` · ${sync.providerName}` : ''}
                    </div>
                  </div>

                  <div className="ms-sec-row-ctrl kx-pp-sec-acts">
                    <button
                      type="button"
                      className={`ms-sec-cfg-btn ${
                        panel.daemonStatus === 'stopped' && !isConnected && sync.autoSyncEnabled
                          ? 'is-primary'
                          : 'is-edit'
                      }`}
                      onClick={() =>
                        openPluginPanelModal(panel.pluginId, 'panel', { locale, client, toast })
                      }
                    >
                      {panel.daemonStatus === 'stopped' && !isConnected && sync.autoSyncEnabled
                        ? t.modelsSecStartAndConnect
                        : t.modelsSecOpenPanel}
                    </button>
                    {!(panel.daemonStatus === 'stopped' && !isConnected && sync.autoSyncEnabled) && (
                      <button
                        type="button"
                        className={`ms-sec-cfg-btn ${
                          isDrifted || !isConnected ? 'is-primary' : 'is-edit'
                        }`}
                        onClick={() =>
                          openPluginPanelModal(panel.pluginId, 'models', { locale, client, toast })
                        }
                      >
                        {isDrifted ? t.modelsSecUpdateSync : t.modelsSecSyncModels}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>
      <PluginPackPanelModalHost locale={locale} client={client} toast={toast} />
    </>
  );
}
