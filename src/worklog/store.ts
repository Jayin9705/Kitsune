/**
 * Shared reactive store for Kitsune Work Log UI (`WorklogSidebar` + `WorklogStage`).
 * Uses `React.useSyncExternalStore` with zero external dependencies.
 */

import { useSyncExternalStore } from 'react';
import {
  createDefaultWorklogConfig,
  type WorklogActivityItem,
  type WorklogAgentOption,
  type WorklogConfig,
  type WorklogDocument,
  type WorklogModuleRule,
  type WorklogModelCatalog,
  type WorklogSearchHit,
  type WorklogSettingsBase,
  type WorklogStatePayload,
  type WorklogWorkspaceOverride,
  type WorklogWorkspaceSummary,
  type WorklogWorkspaceTree,
} from '../../shared/worklog-types';
import { pickNativeFolder, worklogApi } from './api';
import { fmt, getDict } from './i18n';

export interface HostWorkspaceItem {
  path: string;
  name?: string;
  exists?: boolean;
}

export interface HostSessionItem {
  sessionKey: string;
  runState?: string;
  workdir?: string;
  title?: string;
  updatedAt?: string;
}

export interface WorklogToast {
  id: number;
  kind: 'ok' | 'err' | 'info';
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

export interface WorklogStoreState {
  // Host-synced props
  locale: string;
  theme: string;
  hostWorkspaces: HostWorkspaceItem[];
  hostActiveWorkspace: string | null;

  // Backend state
  loading: boolean;
  ready: boolean;
  error: string | null;
  defaultStorageRoot: string;
  config: WorklogConfig;
  workspaces: WorklogWorkspaceSummary[];
  trees: WorklogWorkspaceTree[];
  activeJobs: number;
  recentActivity: WorklogActivityItem[];

  // Selection & navigation
  /** Empty string '' means "All Workspaces". */
  selectedWorkspace: string;
  /** Exact workspace path of the currently displayed document. */
  selectedDocWorkspace: string;
  selectedDate: string | null;
  currentDoc: WorklogDocument | null;
  docLoading: boolean;
  docError: string | null;
  viewMode: 'preview' | 'source';
  activeModuleFilter: string | null;

  // Search
  searchQuery: string;
  searchHits: WorklogSearchHit[];
  searchLoading: boolean;

  // Tree collapse state
  collapsedWorkspaces: Record<string, boolean>;
  collapsedMonths: Record<string, boolean>;

  // Agents & Models catalog
  agents: WorklogAgentOption[];
  agentsLoading: boolean;
  modelsByAgent: Record<string, WorklogModelCatalog>;
  modelsLoadingByAgent: Record<string, boolean>;

  // Overlays
  settingsModal: { open: boolean; scopeWorkspace: string | null };
  addEntryModalOpen: boolean;
  backfillDrawerOpen: boolean;
  digestModalOpen: boolean;
  activityDrawerOpen: boolean;

  // Toast
  toast: WorklogToast | null;
}

export function normalizePathKey(p?: string | null): string {
  if (!p) return '';
  let s = p.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  // On Windows paths (drive letter), compare case-insensitively
  if (/^[a-zA-Z]:/.test(s)) {
    s = s.toLowerCase();
  }
  return s;
}

export function sameWorkspacePath(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false;
  return normalizePathKey(a) === normalizePathKey(b);
}

export function basenameOfPath(p: string): string {
  const clean = p.replace(/[\\/]+$/, '');
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

export function findWorkspaceOverride(
  config: WorklogConfig,
  workspacePath?: string | null,
): WorklogWorkspaceOverride | undefined {
  if (!workspacePath) return undefined;
  const target = normalizePathKey(workspacePath);
  for (const [k, v] of Object.entries(config.workspaces)) {
    if (normalizePathKey(k) === target || normalizePathKey(v.workspacePath) === target) {
      return v;
    }
  }
  return undefined;
}

export function resolveEffectiveSettings(
  config: WorklogConfig,
  workspacePath?: string | null,
): WorklogSettingsBase {
  const base = config.defaults;
  const ov = findWorkspaceOverride(config, workspacePath);
  if (!ov || !ov.useCustomSettings) {
    return base;
  }
  return {
    autoEnabled: ov.autoEnabled ?? base.autoEnabled,
    mode: ov.mode ?? base.mode,
    agentId: ov.agentId ?? base.agentId,
    modelId: ov.modelId ?? base.modelId,
    effort: ov.effort ?? base.effort,
    filterNoise: ov.filterNoise ?? base.filterNoise,
    preferFinalResult: ov.preferFinalResult ?? base.preferFinalResult,
    fallbackToDirectExtract: ov.fallbackToDirectExtract ?? base.fallbackToDirectExtract,
    detailStyle: ov.detailStyle ?? base.detailStyle,
    dedupeMode: ov.dedupeMode ?? base.dedupeMode,
    ignoreKeywords: ov.ignoreKeywords ?? base.ignoreKeywords,
    customPrompt: ov.customPrompt ?? base.customPrompt,
    storageMode: ov.storageMode ?? base.storageMode,
    storageRoot: ov.storageRoot ?? base.storageRoot,
    modules: ov.modules && ov.modules.length > 0 ? ov.modules : base.modules,
  };
}

export function getModuleColor(
  moduleName: string,
  modules: WorklogModuleRule[],
): string {
  const found = modules.find((m) => m.name === moduleName);
  if (found?.color) return found.color;
  // Stable subtle fallback palette
  const palette = ['#60a5fa', '#a78bfa', '#34d399', '#fbbf24', '#f87171', '#38bdf8', '#94a3b8'];
  let hash = 0;
  for (let i = 0; i < moduleName.length; i += 1) {
    hash = (hash * 31 + moduleName.charCodeAt(i)) | 0;
  }
  return palette[Math.abs(hash) % palette.length];
}

function createInitialState(): WorklogStoreState {
  return {
    locale: 'zh-CN',
    theme: 'dark',
    hostWorkspaces: [],
    hostActiveWorkspace: null,

    loading: false,
    ready: false,
    error: null,
    defaultStorageRoot: '',
    config: createDefaultWorklogConfig(),
    workspaces: [],
    trees: [],
    activeJobs: 0,
    recentActivity: [],

    selectedWorkspace: '',
    selectedDocWorkspace: '',
    selectedDate: null,
    currentDoc: null,
    docLoading: false,
    docError: null,
    viewMode: 'preview',
    activeModuleFilter: null,

    searchQuery: '',
    searchHits: [],
    searchLoading: false,

    collapsedWorkspaces: {},
    collapsedMonths: {},

    agents: [],
    agentsLoading: false,
    modelsByAgent: {},
    modelsLoadingByAgent: {},

    settingsModal: { open: false, scopeWorkspace: null },
    addEntryModalOpen: false,
    backfillDrawerOpen: false,
    digestModalOpen: false,
    activityDrawerOpen: false,

    toast: null,
  };
}

class WorklogStore {
  private state: WorklogStoreState = createInitialState();
  private listeners = new Set<() => void>();
  private bootstrapPromise: Promise<void> | null = null;
  private agentsPromise: Promise<WorklogAgentOption[]> | null = null;
  private modelsPromises = new Map<string, Promise<WorklogModelCatalog | null>>();
  private docSeq = 0;
  private searchSeq = 0;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private toastSeq = 0;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private prevSessionStates = new Map<string, string>();
  private postSettleTimers: Array<ReturnType<typeof setTimeout>> = [];
  private hasInitialSelection = false;

  getSnapshot = (): WorklogStoreState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.stopPolling();
      }
    };
  };

  private setState(partial: Partial<WorklogStoreState> | ((prev: WorklogStoreState) => Partial<WorklogStoreState>)): void {
    const patch = typeof partial === 'function' ? partial(this.state) : partial;
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) {
      fn();
    }
  }

  showToast(kind: WorklogToast['kind'], message: string, opts?: { actionLabel?: string; onAction?: () => void; durationMs?: number }): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    const id = ++this.toastSeq;
    this.setState({
      toast: {
        id,
        kind,
        message,
        actionLabel: opts?.actionLabel,
        onAction: opts?.onAction,
      },
    });
    this.toastTimer = setTimeout(() => {
      if (this.state.toast?.id === id) {
        this.setState({ toast: null });
      }
    }, opts?.durationMs ?? 3400);
  }

  dismissToast(): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.setState({ toast: null });
  }

  syncHostProps(props: {
    locale?: string;
    theme?: string;
    workspaces?: HostWorkspaceItem[];
    activeWorkspace?: string | null;
    sessions?: HostSessionItem[];
  }): void {
    const patch: Partial<WorklogStoreState> = {};
    if (props.locale && props.locale !== this.state.locale) {
      patch.locale = props.locale;
    }
    if (props.theme && props.theme !== this.state.theme) {
      patch.theme = props.theme;
    }
    if (props.workspaces && props.workspaces !== this.state.hostWorkspaces) {
      patch.hostWorkspaces = props.workspaces;
    }
    if (props.activeWorkspace !== undefined && props.activeWorkspace !== this.state.hostActiveWorkspace) {
      patch.hostActiveWorkspace = props.activeWorkspace ?? null;
    }
    if (Object.keys(patch).length > 0) {
      this.setState(patch);
    }

    // Watch session running -> completed/settled transitions for live refresh
    if (props.sessions && props.sessions.length > 0) {
      let settledDetected = false;
      const nextMap = new Map<string, string>();
      for (const s of props.sessions) {
        const cur = s.runState || '';
        nextMap.set(s.sessionKey, cur);
        const prev = this.prevSessionStates.get(s.sessionKey);
        if (prev === 'running' && cur !== 'running') {
          settledDetected = true;
        }
      }
      this.prevSessionStates = nextMap;
      if (settledDetected && this.state.ready) {
        this.schedulePostSettleRefreshes();
      }
    }
  }

  private schedulePostSettleRefreshes(): void {
    for (const t of this.postSettleTimers) clearTimeout(t);
    this.postSettleTimers = [];
    // Backend debounces 2000ms after turn settles; check at 2.6s and 6s, and keep polling while activeJobs > 0
    for (const delay of [2600, 6000]) {
      const t = setTimeout(() => {
        if (this.listeners.size === 0) return;
        void this.pollActivityAndRefresh();
      }, delay);
      this.postSettleTimers.push(t);
    }
  }

  private ensurePolling(): void {
    if (this.pollTimer) return;
    if (this.state.activeJobs <= 0) return;
    if (this.listeners.size === 0) return;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      void this.pollActivityAndRefresh();
    }, 2500);
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    for (const t of this.postSettleTimers) clearTimeout(t);
    this.postSettleTimers = [];
  }

  private async pollActivityAndRefresh(): Promise<void> {
    try {
      const prevJobs = this.state.activeJobs;
      const prevLatestId = this.state.recentActivity[0]?.id;
      const res = await worklogApi.getActivity(this.state.selectedWorkspace || undefined, 40);
      const nextLatestId = res.items[0]?.id;
      this.setState({
        activeJobs: res.activeJobs,
        recentActivity: res.items,
      });
      if (prevJobs > 0 && res.activeJobs === 0) {
        await this.refreshState({ reloadCurrentDoc: true, silent: true });
      } else if (nextLatestId && nextLatestId !== prevLatestId) {
        await this.refreshState({ reloadCurrentDoc: true, silent: true });
      }
      if (res.activeJobs > 0) {
        this.ensurePolling();
      }
    } catch {
      // Ignore transient background poll errors
    }
  }

  async ensureBootstrapped(): Promise<void> {
    if (this.state.ready) return;
    if (this.bootstrapPromise) return this.bootstrapPromise;
    this.bootstrapPromise = this.bootstrap().finally(() => {
      this.bootstrapPromise = null;
    });
    return this.bootstrapPromise;
  }

  async bootstrap(): Promise<void> {
    this.setState({ loading: true, error: null });
    try {
      const payload = await worklogApi.getState();
      this.applyStatePayload(payload, true);
      // Preload agents asynchronously for instant status/settings display
      void this.loadAgents();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.setState({ loading: false, error: message });
    }
  }

  async refreshState(opts?: { reloadCurrentDoc?: boolean; silent?: boolean }): Promise<void> {
    if (!opts?.silent) {
      this.setState({ loading: true, error: null });
    }
    try {
      const payload = await worklogApi.getState();
      this.applyStatePayload(payload, false);
      if (opts?.reloadCurrentDoc && this.state.selectedDocWorkspace && this.state.selectedDate) {
        await this.loadDoc(this.state.selectedDocWorkspace, this.state.selectedDate, true);
      }
    } catch (err) {
      if (!opts?.silent) {
        const message = err instanceof Error ? err.message : String(err);
        this.setState({ loading: false, error: message });
      }
    }
  }

  private mergeWorkspaces(backendList: WorklogWorkspaceSummary[]): WorklogWorkspaceSummary[] {
    const merged = [...backendList];
    const seen = new Set(merged.map((w) => normalizePathKey(w.workspacePath)));
    for (const hw of this.state.hostWorkspaces) {
      const key = normalizePathKey(hw.path);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const eff = resolveEffectiveSettings(this.state.config, hw.path);
      merged.push({
        workspacePath: hw.path,
        workspaceKey: key,
        displayName: hw.name || basenameOfPath(hw.path),
        fromKitsune: true,
        tracked: false,
        exists: hw.exists !== false,
        autoEnabled: eff.autoEnabled,
        mode: eff.mode,
        agentId: eff.agentId,
        modelId: eff.modelId,
        useCustomSettings: false,
        totalDays: 0,
        totalEntries: 0,
        latestDate: null,
        resolvedLogsDir: '',
      });
    }
    return merged;
  }

  private findLatestDateInTrees(
    trees: WorklogWorkspaceTree[],
    workspaceFilter?: string,
  ): { workspacePath: string; date: string } | null {
    let best: { workspacePath: string; date: string } | null = null;
    for (const t of trees) {
      if (workspaceFilter && !sameWorkspacePath(t.workspacePath, workspaceFilter)) continue;
      for (const y of t.years) {
        for (const m of y.months) {
          for (const d of m.days) {
            if (!best || d.date > best.date) {
              best = { workspacePath: t.workspacePath, date: d.date };
            }
          }
        }
      }
    }
    return best;
  }

  private applyStatePayload(payload: WorklogStatePayload, isInitial: boolean): void {
    const workspaces = this.mergeWorkspaces(payload.workspaces || []);
    const trees = payload.trees || [];

    let selectedWorkspace = this.state.selectedWorkspace;
    let pickDoc: { workspacePath: string; date: string } | null = null;

    if (isInitial || !this.hasInitialSelection) {
      this.hasInitialSelection = true;
      // Prefer host active workspace if it exists in list; else workspace with latest date; else first workspace
      if (this.state.hostActiveWorkspace) {
        const match = workspaces.find((w) => sameWorkspacePath(w.workspacePath, this.state.hostActiveWorkspace));
        if (match) {
          selectedWorkspace = match.workspacePath;
        }
      }
      if (!selectedWorkspace && workspaces.length > 0) {
        const withLogs = workspaces.find((w) => w.totalDays > 0);
        selectedWorkspace = (withLogs || workspaces[0]).workspacePath;
      }
      pickDoc = this.findLatestDateInTrees(trees, selectedWorkspace || undefined);
      if (!pickDoc && selectedWorkspace) {
        // Selected workspace has no logs yet — keep empty stage with welcome setup for this workspace
        pickDoc = null;
      }
    } else if (selectedWorkspace) {
      // Ensure selected workspace still maps to canonical path if present
      const match = workspaces.find((w) => sameWorkspacePath(w.workspacePath, selectedWorkspace));
      if (match) {
        selectedWorkspace = match.workspacePath;
      }
    }

    this.setState({
      loading: false,
      ready: true,
      error: null,
      defaultStorageRoot: payload.defaultStorageRoot,
      config: payload.config,
      workspaces,
      trees,
      activeJobs: payload.activeJobs ?? 0,
      recentActivity: payload.recentActivity ?? [],
      selectedWorkspace,
    });

    if (pickDoc) {
      void this.selectDate(pickDoc.workspacePath, pickDoc.date);
    }

    if ((payload.activeJobs ?? 0) > 0) {
      this.ensurePolling();
    }
  }

  selectWorkspace(workspacePath: string): void {
    const changed = !sameWorkspacePath(this.state.selectedWorkspace, workspacePath) && this.state.selectedWorkspace !== workspacePath;
    this.setState({
      selectedWorkspace: workspacePath,
      activeModuleFilter: null,
    });

    // Re-run search scoped to new workspace if searching
    if (this.state.searchQuery.trim()) {
      this.triggerSearch(this.state.searchQuery);
    }

    if (changed || !this.state.selectedDate) {
      const latest = this.findLatestDateInTrees(this.state.trees, workspacePath || undefined);
      if (latest) {
        void this.selectDate(latest.workspacePath, latest.date);
      } else {
        this.setState({
          selectedDocWorkspace: workspacePath,
          selectedDate: null,
          currentDoc: null,
          docLoading: false,
          docError: null,
          viewMode: 'preview',
        });
      }
    }
  }

  async selectDate(workspacePath: string, date: string): Promise<void> {
    this.setState({
      selectedDocWorkspace: workspacePath,
      selectedDate: date,
      activeModuleFilter: null,
      docError: null,
    });
    await this.loadDoc(workspacePath, date, false);
  }

  private async loadDoc(workspacePath: string, date: string, silent: boolean): Promise<void> {
    const seq = ++this.docSeq;
    if (!silent) {
      this.setState({ docLoading: true, docError: null });
    }
    try {
      const doc = await worklogApi.getDoc(workspacePath, date);
      if (seq !== this.docSeq) return;
      this.setState({
        currentDoc: doc,
        selectedDocWorkspace: doc.workspacePath || workspacePath,
        selectedDate: doc.date || date,
        docLoading: false,
        docError: null,
      });
    } catch (err) {
      if (seq !== this.docSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.setState({ docLoading: false, docError: msg });
    }
  }

  setViewMode(viewMode: 'preview' | 'source'): void {
    this.setState({ viewMode });
  }

  setActiveModuleFilter(moduleName: string | null): void {
    this.setState({
      activeModuleFilter: this.state.activeModuleFilter === moduleName ? null : moduleName,
    });
  }

  toggleWorkspaceCollapsed(workspaceKey: string): void {
    const next = { ...this.state.collapsedWorkspaces };
    next[workspaceKey] = !next[workspaceKey];
    this.setState({ collapsedWorkspaces: next });
  }

  toggleMonthCollapsed(monthKey: string): void {
    const next = { ...this.state.collapsedMonths };
    next[monthKey] = !next[monthKey];
    this.setState({ collapsedMonths: next });
  }

  setSearchQuery(query: string): void {
    this.setState({ searchQuery: query });
    if (this.searchTimer) clearTimeout(this.searchTimer);
    if (!query.trim()) {
      this.searchSeq += 1;
      this.setState({ searchHits: [], searchLoading: false });
      return;
    }
    this.setState({ searchLoading: true });
    this.searchTimer = setTimeout(() => {
      this.triggerSearch(query);
    }, 220);
  }

  private triggerSearch(query: string): void {
    const q = query.trim();
    if (!q) {
      this.setState({ searchHits: [], searchLoading: false });
      return;
    }
    const seq = ++this.searchSeq;
    this.setState({ searchLoading: true });
    worklogApi
      .search(q, this.state.selectedWorkspace || undefined)
      .then((res) => {
        if (seq !== this.searchSeq) return;
        this.setState({ searchHits: res.hits || [], searchLoading: false });
      })
      .catch(() => {
        if (seq !== this.searchSeq) return;
        this.setState({ searchHits: [], searchLoading: false });
      });
  }

  async trackAndSelectFolder(
    hostPickFolder?: (defaultPath?: string) => Promise<string | null>,
    defaultPath?: string,
  ): Promise<void> {
    const picked = await pickNativeFolder(hostPickFolder, defaultPath || this.state.selectedWorkspace || undefined);
    if (!picked) return;
    const dict = getDict(this.state.locale);
    try {
      const res = await worklogApi.trackWorkspace(picked);
      this.applyStatePayload(res.state, false);
      const targetPath = res.workspace.workspacePath;
      this.selectWorkspace(targetPath);
      this.showToast('ok', fmt(dict.workspaceAdded, { name: res.workspace.displayName }), {
        actionLabel: dict.settings,
        onAction: () => this.openSettings(targetPath),
        durationMs: 4500,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : dict.unknownError;
      this.showToast('err', msg);
    }
  }

  async saveConfig(payload: {
    defaults?: Partial<WorklogSettingsBase>;
    workspace?: WorklogWorkspaceOverride;
    removeWorkspace?: string;
  }): Promise<boolean> {
    const dict = getDict(this.state.locale);
    try {
      const res = await worklogApi.saveConfig(payload);
      this.applyStatePayload(res.state, false);
      this.showToast('ok', dict.settingsSaved);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : dict.unknownError;
      this.showToast('err', msg);
      return false;
    }
  }

  async saveCurrentDoc(markdown: string): Promise<boolean> {
    const ws = this.state.selectedDocWorkspace || this.state.selectedWorkspace;
    const date = this.state.selectedDate;
    if (!ws || !date) return false;
    const dict = getDict(this.state.locale);
    try {
      const res = await worklogApi.saveDoc(ws, date, markdown);
      this.setState({ currentDoc: res.doc });
      await this.refreshState({ silent: true });
      this.showToast('ok', dict.savedDoc);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : dict.unknownError;
      this.showToast('err', msg);
      return false;
    }
  }

  async deleteCurrentDoc(): Promise<boolean> {
    const ws = this.state.selectedDocWorkspace || this.state.selectedWorkspace;
    const date = this.state.selectedDate;
    if (!ws || !date) return false;
    const dict = getDict(this.state.locale);
    try {
      await worklogApi.deleteDoc(ws, date);
      await this.refreshState({ silent: true });
      const next = this.findLatestDateInTrees(this.state.trees, this.state.selectedWorkspace || undefined);
      if (next) {
        await this.selectDate(next.workspacePath, next.date);
      } else {
        this.setState({ selectedDate: null, currentDoc: null });
      }
      this.showToast('ok', dict.deletedDoc);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : dict.unknownError;
      this.showToast('err', msg);
      return false;
    }
  }

  async addManualEntry(payload: {
    workspacePath: string;
    date?: string;
    module: string;
    title: string;
    bullets?: string[];
    files?: string[];
  }): Promise<boolean> {
    const dict = getDict(this.state.locale);
    try {
      const res = await worklogApi.addEntry(payload);
      this.setState({
        currentDoc: res.doc,
        selectedDocWorkspace: res.doc.workspacePath,
        selectedDate: res.doc.date,
        viewMode: 'preview',
        activeModuleFilter: null,
      });
      await this.refreshState({ silent: true });
      this.showToast('ok', dict.addedEntry);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : dict.unknownError;
      this.showToast('err', msg);
      return false;
    }
  }

  async deleteEntry(entryId: string): Promise<boolean> {
    const ws = this.state.selectedDocWorkspace || this.state.currentDoc?.workspacePath;
    const date = this.state.selectedDate || this.state.currentDoc?.date;
    if (!ws || !date) return false;
    const dict = getDict(this.state.locale);
    try {
      const res = await worklogApi.deleteEntry(ws, date, entryId);
      this.setState({ currentDoc: res.doc });
      await this.refreshState({ silent: true });
      this.showToast('ok', dict.deletedEntry);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : dict.unknownError;
      this.showToast('err', msg);
      return false;
    }
  }

  async loadAgents(force = false): Promise<WorklogAgentOption[]> {
    if (!force && this.state.agents.length > 0) {
      return this.state.agents;
    }
    if (this.agentsPromise) {
      return this.agentsPromise;
    }
    this.setState({ agentsLoading: true });
    this.agentsPromise = worklogApi
      .getAgents()
      .then((res) => {
        const agents = res.agents || [];
        this.setState({ agents, agentsLoading: false });
        return agents;
      })
      .catch(() => {
        this.setState({ agentsLoading: false });
        return this.state.agents;
      })
      .finally(() => {
        this.agentsPromise = null;
      });
    return this.agentsPromise;
  }

  async loadModels(agentId: string, refresh = false): Promise<WorklogModelCatalog | null> {
    if (!agentId) return null;
    if (!refresh && this.state.modelsByAgent[agentId]) {
      return this.state.modelsByAgent[agentId];
    }
    const inflightKey = `${agentId}::${refresh ? '1' : '0'}`;
    const existing = this.modelsPromises.get(inflightKey);
    if (existing) {
      return existing;
    }
    this.setState({
      modelsLoadingByAgent: { ...this.state.modelsLoadingByAgent, [agentId]: true },
    });
    const req = worklogApi
      .getModels(agentId, refresh)
      .then((catalog) => {
        this.setState({
          modelsByAgent: { ...this.state.modelsByAgent, [agentId]: catalog },
          modelsLoadingByAgent: { ...this.state.modelsLoadingByAgent, [agentId]: false },
        });
        return catalog;
      })
      .catch(() => {
        this.setState({
          modelsLoadingByAgent: { ...this.state.modelsLoadingByAgent, [agentId]: false },
        });
        return this.state.modelsByAgent[agentId] || null;
      })
      .finally(() => {
        this.modelsPromises.delete(inflightKey);
      });
    this.modelsPromises.set(inflightKey, req);
    return req;
  }

  // Overlay controllers
  openSettings(scopeWorkspace?: string | null): void {
    const scope =
      scopeWorkspace !== undefined
        ? scopeWorkspace
        : this.state.selectedWorkspace || this.state.selectedDocWorkspace || null;
    this.setState({
      settingsModal: { open: true, scopeWorkspace: scope },
      addEntryModalOpen: false,
      digestModalOpen: false,
    });
    void this.loadAgents();
  }

  closeSettings(): void {
    this.setState({ settingsModal: { open: false, scopeWorkspace: null } });
  }

  openAddEntry(): void {
    this.setState({ addEntryModalOpen: true });
  }

  closeAddEntry(): void {
    this.setState({ addEntryModalOpen: false });
  }

  openBackfill(): void {
    this.setState({ backfillDrawerOpen: true, activityDrawerOpen: false });
  }

  closeBackfill(): void {
    this.setState({ backfillDrawerOpen: false });
  }

  openDigest(): void {
    this.setState({ digestModalOpen: true });
  }

  closeDigest(): void {
    this.setState({ digestModalOpen: false });
  }

  openActivity(): void {
    this.setState({ activityDrawerOpen: true, backfillDrawerOpen: false });
    void this.pollActivityAndRefresh();
  }

  closeActivity(): void {
    this.setState({ activityDrawerOpen: false });
  }

  closeAllOverlays(): void {
    this.setState({
      settingsModal: { open: false, scopeWorkspace: null },
      addEntryModalOpen: false,
      backfillDrawerOpen: false,
      digestModalOpen: false,
      activityDrawerOpen: false,
    });
  }
}

export const worklogStore = new WorklogStore();

export function useWorklogStore(): WorklogStoreState {
  return useSyncExternalStore(worklogStore.subscribe, worklogStore.getSnapshot, worklogStore.getSnapshot);
}
