/**
 * Native Kitsune-styled Settings Modal for Kitsune Work Log.
 * Supports Global Defaults and Per-Workspace Override scopes, dynamic Agent/Model/Effort selection,
 * live connectivity test, noise filtering rules, functional module editor, and storage layout.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  DEFAULT_WORKLOG_MODULES,
  type WorklogDedupeMode,
  type WorklogDetailStyle,
  type WorklogMode,
  type WorklogModuleRule,
  type WorklogSettingsBase,
  type WorklogStorageMode,
  type WorklogWorkspaceOverride,
} from '../../../shared/worklog-types';
import { pickNativeFolder, revealPathInExplorer, worklogApi } from '../api';
import { fmt, getDict } from '../i18n';
import {
  basenameOfPath,
  findWorkspaceOverride,
  sameWorkspacePath,
  useWorklogStore,
  worklogStore,
} from '../store';
import {
  IconAlertCircle,
  IconCheckCircle,
  IconCpu,
  IconExternalLink,
  IconFolder,
  IconLoader,
  IconPlus,
  IconRefresh,
  IconSettings,
  IconSparkles,
  IconTrash,
  IconX,
} from './Icons';

export interface SettingsModalProps {
  pickFolder?: (defaultPath?: string) => Promise<string | null>;
}

const MODULE_PALETTE = [
  '#60a5fa',
  '#a78bfa',
  '#34d399',
  '#fbbf24',
  '#f87171',
  '#38bdf8',
  '#f472b6',
  '#fb923c',
  '#94a3b8',
];

function cloneSettings(src: WorklogSettingsBase): WorklogSettingsBase {
  return {
    ...src,
    ignoreKeywords: [...src.ignoreKeywords],
    modules: src.modules.map((m) => ({ ...m, keywords: [...m.keywords] })),
  };
}

function buildEffectiveDraft(
  defaults: WorklogSettingsBase,
  override?: WorklogWorkspaceOverride,
): WorklogSettingsBase {
  if (!override) return cloneSettings(defaults);
  return {
    autoEnabled: override.autoEnabled ?? defaults.autoEnabled,
    mode: override.mode ?? defaults.mode,
    agentId: override.agentId ?? defaults.agentId,
    modelId: override.modelId ?? defaults.modelId,
    effort: override.effort ?? defaults.effort,
    filterNoise: override.filterNoise ?? defaults.filterNoise,
    preferFinalResult: override.preferFinalResult ?? defaults.preferFinalResult,
    fallbackToDirectExtract: override.fallbackToDirectExtract ?? defaults.fallbackToDirectExtract,
    detailStyle: override.detailStyle ?? defaults.detailStyle,
    dedupeMode: override.dedupeMode ?? defaults.dedupeMode,
    ignoreKeywords: [...(override.ignoreKeywords ?? defaults.ignoreKeywords)],
    customPrompt: override.customPrompt ?? defaults.customPrompt,
    storageMode: override.storageMode ?? defaults.storageMode,
    storageRoot: override.storageRoot ?? defaults.storageRoot,
    modules: (override.modules && override.modules.length > 0 ? override.modules : defaults.modules).map((m) => ({
      ...m,
      keywords: [...m.keywords],
    })),
  };
}

export function SettingsModal({ pickFolder }: SettingsModalProps): React.ReactElement | null {
  const state = useWorklogStore();
  const dict = getDict(state.locale);
  const { open, scopeWorkspace } = state.settingsModal;

  const [activeScope, setActiveScope] = useState<'workspace' | 'global'>(
    scopeWorkspace ? 'workspace' : 'global',
  );
  const [selectedScopeWs, setSelectedScopeWs] = useState<string>(scopeWorkspace || '');
  const [useCustom, setUseCustom] = useState<boolean>(false);
  const [draft, setDraft] = useState<WorklogSettingsBase>(() => cloneSettings(state.config.defaults));
  const [ignoreText, setIgnoreText] = useState<string>('');
  const [saving, setSaving] = useState(false);

  // Connectivity test state
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    reply?: string;
  } | null>(null);

  const wasOpenRef = useRef(false);
  const lastDraftKeyRef = useRef<string>('');

  const activeWsPath = selectedScopeWs || scopeWorkspace || state.workspaces[0]?.workspacePath || '';
  const targetWsSummary = useMemo(() => {
    if (!activeWsPath) return undefined;
    return state.workspaces.find((w) => sameWorkspacePath(w.workspacePath, activeWsPath));
  }, [activeWsPath, state.workspaces]);

  const targetWsName = targetWsSummary?.displayName || (activeWsPath ? basenameOfPath(activeWsPath) : '');

  // Initialize scope ONLY when modal transitions closed -> open
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      const snap = worklogStore.getSnapshot();
      const initialWs = scopeWorkspace || snap.workspaces[0]?.workspacePath || '';
      const initialScope: 'workspace' | 'global' = scopeWorkspace ? 'workspace' : 'global';
      setSelectedScopeWs(initialWs);
      setActiveScope(initialScope);
      setTestResult(null);
      lastDraftKeyRef.current = '';
      void worklogStore.loadAgents(false);
    } else if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      lastDraftKeyRef.current = '';
    }
  }, [open, scopeWorkspace]);

  // Load draft ONLY on open transition or explicit scope/workspace change — never clobber edits on background state.config refresh
  useEffect(() => {
    if (!open) return;
    const draftKey = `${activeScope}::${activeScope === 'workspace' ? activeWsPath : '__global__'}`;
    if (lastDraftKeyRef.current === draftKey) return;
    lastDraftKeyRef.current = draftKey;

    const latestConfig = worklogStore.getSnapshot().config;
    setTestResult(null);
    if (activeScope === 'workspace' && activeWsPath) {
      const ov = findWorkspaceOverride(latestConfig, activeWsPath);
      const customOn = !!ov?.useCustomSettings;
      setUseCustom(customOn);
      const nextDraft = buildEffectiveDraft(latestConfig.defaults, ov);
      setDraft(nextDraft);
      setIgnoreText(nextDraft.ignoreKeywords.join(', '));
    } else {
      setUseCustom(true);
      const nextDraft = cloneSettings(latestConfig.defaults);
      setDraft(nextDraft);
      setIgnoreText(nextDraft.ignoreKeywords.join(', '));
    }
  }, [open, activeScope, activeWsPath]);

  // Determine effective agent for model dropdown
  const effectiveAgentId = useMemo(() => {
    if (draft.agentId) return draft.agentId;
    const firstInstalled = state.agents.find((a) => a.installed && !a.hidden);
    return firstInstalled?.id || '';
  }, [draft.agentId, state.agents]);

  // Load models whenever effectiveAgentId changes while modal is open
  useEffect(() => {
    if (!open || !effectiveAgentId) return;
    void worklogStore.loadModels(effectiveAgentId, false);
  }, [open, effectiveAgentId]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') worklogStore.closeSettings();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  const isInheriting = activeScope === 'workspace' && !!activeWsPath && !useCustom;
  const currentCatalog = effectiveAgentId ? state.modelsByAgent[effectiveAgentId] : undefined;
  const modelsLoading = effectiveAgentId ? !!state.modelsLoadingByAgent[effectiveAgentId] : false;

  const selectedModelId = draft.modelId || currentCatalog?.defaultModel || '';
  const selectedModelObj = currentCatalog?.models.find((m) => m.id === selectedModelId);
  const effortOptions: string[] =
    (selectedModelId && currentCatalog?.effortByModel?.[selectedModelId]) ||
    selectedModelObj?.efforts ||
    [];

  const updateDraft = <K extends keyof WorklogSettingsBase>(key: K, value: WorklogSettingsBase[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const handleAgentChange = (newAgentId: string) => {
    setDraft((prev) => ({
      ...prev,
      agentId: newAgentId,
      modelId: '',
      effort: '',
    }));
    setTestResult(null);
  };

  const handleModelChange = (newModelId: string) => {
    setDraft((prev) => ({
      ...prev,
      modelId: newModelId,
      effort: '',
    }));
    setTestResult(null);
  };

  const handleRefreshModels = async () => {
    if (!effectiveAgentId) return;
    await worklogStore.loadModels(effectiveAgentId, true);
  };

  const handleTestModel = async () => {
    const agentToTest = effectiveAgentId;
    if (!agentToTest) {
      setTestResult({ ok: false, message: fmt(dict.testFailed, { error: 'No installed agent selected' }) });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const res = await worklogApi.testModel({
        workspacePath: activeWsPath || undefined,
        agentId: agentToTest,
        modelId: draft.modelId || undefined,
        effort: draft.effort || undefined,
      });
      if (res.ok) {
        setTestResult({
          ok: true,
          message: fmt(dict.testSuccess, { ms: res.durationMs ?? 0 }),
          reply: res.reply,
        });
      } else {
        setTestResult({
          ok: false,
          message: fmt(dict.testFailed, { error: res.error || dict.unknownError }),
        });
      }
    } catch (err) {
      setTestResult({
        ok: false,
        message: fmt(dict.testFailed, { error: err instanceof Error ? err.message : dict.unknownError }),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleUpdateModule = (idx: number, patch: Partial<WorklogModuleRule>) => {
    setDraft((prev) => {
      const next = prev.modules.map((m, i) => (i === idx ? { ...m, ...patch } : m));
      return { ...prev, modules: next };
    });
  };

  const handleAddModule = () => {
    const color = MODULE_PALETTE[draft.modules.length % MODULE_PALETTE.length];
    const newMod: WorklogModuleRule = {
      id: `mod-${Date.now().toString(36)}`,
      name: '',
      keywords: [],
      color,
    };
    setDraft((prev) => ({ ...prev, modules: [...prev.modules, newMod] }));
  };

  const handleDeleteModule = (idx: number) => {
    setDraft((prev) => ({
      ...prev,
      modules: prev.modules.filter((_, i) => i !== idx),
    }));
  };

  const handleResetModules = () => {
    setDraft((prev) => ({
      ...prev,
      modules: DEFAULT_WORKLOG_MODULES.map((m) => ({ ...m, keywords: [...m.keywords] })),
    }));
  };

  const handlePickStorageRoot = async () => {
    const picked = await pickNativeFolder(pickFolder, draft.storageRoot || state.defaultStorageRoot);
    if (picked) {
      updateDraft('storageRoot', picked);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const parsedIgnore = ignoreText
        .split(/[\n,，]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const cleanedModules = draft.modules
        .map((m) => ({
          ...m,
          name: m.name.trim(),
          keywords: m.keywords.map((k) => k.trim()).filter(Boolean),
        }))
        .filter((m) => m.name.length > 0);

      const finalSettings: WorklogSettingsBase = {
        ...draft,
        ignoreKeywords: parsedIgnore,
        modules:
          cleanedModules.length > 0
            ? cleanedModules
            : DEFAULT_WORKLOG_MODULES.map((m) => ({ ...m, keywords: [...m.keywords] })),
      };

      let ok = false;
      if (activeScope === 'workspace' && activeWsPath) {
        const latestConfig = worklogStore.getSnapshot().config;
        const existingOv = findWorkspaceOverride(latestConfig, activeWsPath);
        const overridePayload: WorklogWorkspaceOverride = {
          workspacePath: activeWsPath,
          displayName: existingOv?.displayName || targetWsName || basenameOfPath(activeWsPath),
          useCustomSettings: useCustom,
          addedAt: existingOv?.addedAt || new Date().toISOString(),
          ...(useCustom ? finalSettings : {}),
        };
        ok = await worklogStore.saveConfig({ workspace: overridePayload });
      } else {
        ok = await worklogStore.saveConfig({ defaults: finalSettings });
      }

      if (ok) {
        worklogStore.closeSettings();
      }
    } finally {
      setSaving(false);
    }
  };

  const resolvedStoragePreview =
    draft.storageMode === 'workspace' && activeWsPath
      ? `${activeWsPath.replace(/[\\/]+$/, '')}\\.worklog`
      : draft.storageRoot || state.defaultStorageRoot;

  const modal = (
    <div
      className="wl-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) worklogStore.closeSettings();
      }}
    >
      <div className="wl-modal wl-modal-lg" role="dialog" aria-modal="true" aria-label={dict.settingsTitle}>
        {/* Header */}
        <div className="wl-modal-head">
          <div className="wl-modal-title-row">
            <IconSettings size={17} />
            <h3>{dict.settingsTitle}</h3>
          </div>
          <button
            type="button"
            className="wl-icon-btn"
            onClick={() => worklogStore.closeSettings()}
            aria-label={dict.close}
          >
            <IconX size={16} />
          </button>
        </div>

        {/* Scope Tabs (always available when at least one workspace exists) */}
        {(activeWsPath || state.workspaces.length > 0) && (
          <div className="wl-modal-scope-bar">
            <div className="wl-seg">
              <button
                type="button"
                className="wl-seg-btn"
                data-active={activeScope === 'workspace' ? 'true' : undefined}
                onClick={() => setActiveScope('workspace')}
              >
                <IconFolder size={13} />
                <span>{fmt(dict.scopeWorkspace, { name: targetWsName })}</span>
              </button>
              <button
                type="button"
                className="wl-seg-btn"
                data-active={activeScope === 'global' ? 'true' : undefined}
                onClick={() => setActiveScope('global')}
              >
                <IconSettings size={13} />
                <span>{dict.scopeGlobal}</span>
              </button>
            </div>

            {activeScope === 'workspace' && state.workspaces.length > 1 && (
              <select
                className="wl-select wl-select-sm wl-scope-ws-select"
                value={activeWsPath}
                aria-label={dict.targetWorkspace}
                onChange={(e) => setSelectedScopeWs(e.target.value)}
              >
                {state.workspaces.map((ws) => (
                  <option key={ws.workspacePath} value={ws.workspacePath}>
                    {ws.displayName || basenameOfPath(ws.workspacePath)}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}

        {/* Body */}
        <div className="wl-modal-body">
          {/* Per-workspace custom toggle */}
          {activeScope === 'workspace' && activeWsPath && (
            <div className="wl-callout-toggle">
              <div className="wl-field-info">
                <div className="wl-field-label">{dict.useCustomSettings}</div>
                <div className="wl-field-desc">{dict.useCustomSettingsDesc}</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={useCustom}
                className="wl-switch"
                data-checked={useCustom ? 'true' : undefined}
                onClick={() => setUseCustom((v) => !v)}
              >
                <span className="wl-switch-thumb" />
              </button>
            </div>
          )}

          {isInheriting && <div className="wl-info-banner">{dict.inheritingGlobalHint}</div>}

          <div className={isInheriting ? 'wl-settings-sections wl-is-disabled' : 'wl-settings-sections'}>
            {/* Section 1: Engine */}
            <section className="wl-settings-card">
              <div className="wl-settings-card-head">
                <IconCpu size={15} />
                <h4>{dict.sectionEngine}</h4>
              </div>

              <div className="wl-toggle-row">
                <div className="wl-field-info">
                  <div className="wl-field-label">{dict.autoEnabledLabel}</div>
                  <div className="wl-field-desc">{dict.autoEnabledDesc}</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draft.autoEnabled}
                  className="wl-switch"
                  data-checked={draft.autoEnabled ? 'true' : undefined}
                  disabled={isInheriting}
                  onClick={() => updateDraft('autoEnabled', !draft.autoEnabled)}
                >
                  <span className="wl-switch-thumb" />
                </button>
              </div>

              <div className="wl-field-group">
                <label className="wl-field-label">{dict.triggerModeLabel}</label>
                <div className="wl-seg wl-seg-full">
                  {(
                    [
                      ['auto_ai', dict.modeAutoAiLabel],
                      ['direct_extract', dict.modeDirectLabel],
                      ['manual', dict.modeManualLabel],
                    ] as Array<[WorklogMode, string]>
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className="wl-seg-btn"
                      data-active={draft.mode === val ? 'true' : undefined}
                      disabled={isInheriting}
                      onClick={() => updateDraft('mode', val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="wl-grid-2">
                <div className="wl-field-group">
                  <label className="wl-field-label" htmlFor="wl-agent-select">
                    {dict.agentLabel}
                  </label>
                  <select
                    id="wl-agent-select"
                    className="wl-select"
                    value={draft.agentId}
                    disabled={isInheriting}
                    onChange={(e) => handleAgentChange(e.target.value)}
                  >
                    <option value="">{dict.agentAutoOption}</option>
                    {state.agents
                      .filter((a) => !a.hidden)
                      .map((a) => (
                        <option key={a.id} value={a.id} disabled={!a.installed}>
                          {a.label}
                          {a.version ? ` (${a.version})` : ''} —{' '}
                          {a.installed ? dict.agentInstalled : dict.agentUninstalled}
                        </option>
                      ))}
                  </select>
                </div>

                <div className="wl-field-group">
                  <div className="wl-field-label-row">
                    <label className="wl-field-label" htmlFor="wl-model-select">
                      {dict.modelLabel}
                    </label>
                    <button
                      type="button"
                      className="wl-link-btn"
                      disabled={isInheriting || !effectiveAgentId || modelsLoading}
                      onClick={() => void handleRefreshModels()}
                    >
                      <IconRefresh size={12} className={modelsLoading ? 'wl-spin' : undefined} />
                      <span>{dict.refreshModels}</span>
                    </button>
                  </div>
                  <select
                    id="wl-model-select"
                    className="wl-select"
                    value={draft.modelId}
                    disabled={isInheriting || !effectiveAgentId}
                    onChange={(e) => handleModelChange(e.target.value)}
                  >
                    <option value="">
                      {dict.modelDefaultOption}
                      {currentCatalog?.defaultModel ? ` (${currentCatalog.defaultModel})` : ''}
                    </option>
                    {(currentCatalog?.models || []).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="wl-engine-footer">
                {effortOptions.length > 0 && (
                  <div className="wl-effort-box">
                    <label className="wl-field-label" htmlFor="wl-effort-select">
                      {dict.effortLabel}
                    </label>
                    <select
                      id="wl-effort-select"
                      className="wl-select wl-select-sm"
                      value={draft.effort}
                      disabled={isInheriting}
                      onChange={(e) => updateDraft('effort', e.target.value)}
                    >
                      <option value="">{dict.effortDefault}</option>
                      {effortOptions.map((ef) => (
                        <option key={ef} value={ef}>
                          {ef}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <button
                  type="button"
                  className="wl-btn wl-btn-secondary wl-btn-sm"
                  disabled={isInheriting || testing || !effectiveAgentId}
                  onClick={() => void handleTestModel()}
                >
                  {testing ? <IconLoader size={13} /> : <IconSparkles size={13} />}
                  <span>{testing ? dict.testingConnection : dict.testConnection}</span>
                </button>
              </div>

              {testResult && (
                <div className={`wl-test-banner ${testResult.ok ? 'wl-test-ok' : 'wl-test-err'}`}>
                  {testResult.ok ? <IconCheckCircle size={14} /> : <IconAlertCircle size={14} />}
                  <div className="wl-test-banner-body">
                    <div>{testResult.message}</div>
                    {testResult.reply && <div className="wl-test-reply">{testResult.reply}</div>}
                  </div>
                </div>
              )}
            </section>

            {/* Section 2: Filtering & Conciseness */}
            <section className="wl-settings-card">
              <div className="wl-settings-card-head">
                <IconSparkles size={15} />
                <h4>{dict.sectionRules}</h4>
              </div>

              <div className="wl-toggle-row">
                <div className="wl-field-info">
                  <div className="wl-field-label">{dict.filterNoiseLabel}</div>
                  <div className="wl-field-desc">{dict.filterNoiseDesc}</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draft.filterNoise}
                  className="wl-switch"
                  data-checked={draft.filterNoise ? 'true' : undefined}
                  disabled={isInheriting}
                  onClick={() => updateDraft('filterNoise', !draft.filterNoise)}
                >
                  <span className="wl-switch-thumb" />
                </button>
              </div>

              <div className="wl-toggle-row">
                <div className="wl-field-info">
                  <div className="wl-field-label">{dict.preferFinalResultLabel}</div>
                  <div className="wl-field-desc">{dict.preferFinalResultDesc}</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draft.preferFinalResult}
                  className="wl-switch"
                  data-checked={draft.preferFinalResult ? 'true' : undefined}
                  disabled={isInheriting}
                  onClick={() => updateDraft('preferFinalResult', !draft.preferFinalResult)}
                >
                  <span className="wl-switch-thumb" />
                </button>
              </div>

              <div className="wl-toggle-row">
                <div className="wl-field-info">
                  <div className="wl-field-label">{dict.fallbackDirectLabel}</div>
                  <div className="wl-field-desc">{dict.fallbackDirectDesc}</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draft.fallbackToDirectExtract}
                  className="wl-switch"
                  data-checked={draft.fallbackToDirectExtract ? 'true' : undefined}
                  disabled={isInheriting}
                  onClick={() => updateDraft('fallbackToDirectExtract', !draft.fallbackToDirectExtract)}
                >
                  <span className="wl-switch-thumb" />
                </button>
              </div>

              <div className="wl-grid-2">
                <div className="wl-field-group">
                  <label className="wl-field-label">{dict.detailStyleLabel}</label>
                  <div className="wl-seg wl-seg-full">
                    {(
                      [
                        ['concise', dict.detailConcise],
                        ['standard', dict.detailStandard],
                      ] as Array<[WorklogDetailStyle, string]>
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className="wl-seg-btn"
                        data-active={draft.detailStyle === val ? 'true' : undefined}
                        disabled={isInheriting}
                        onClick={() => updateDraft('detailStyle', val)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="wl-field-group">
                  <label className="wl-field-label">{dict.dedupeModeLabel}</label>
                  <div className="wl-seg wl-seg-full">
                    {(
                      [
                        ['update', dict.dedupeUpdate],
                        ['append', dict.dedupeAppend],
                      ] as Array<[WorklogDedupeMode, string]>
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className="wl-seg-btn"
                        data-active={draft.dedupeMode === val ? 'true' : undefined}
                        disabled={isInheriting}
                        onClick={() => updateDraft('dedupeMode', val)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="wl-field-group">
                <label className="wl-field-label" htmlFor="wl-ignore-keywords">
                  {dict.ignoreKeywordsLabel}
                </label>
                <input
                  id="wl-ignore-keywords"
                  type="text"
                  className="wl-input"
                  disabled={isInheriting}
                  value={ignoreText}
                  onChange={(e) => setIgnoreText(e.target.value)}
                  placeholder={dict.ignoreKeywordsPlaceholder}
                />
              </div>

              <div className="wl-field-group">
                <label className="wl-field-label" htmlFor="wl-custom-prompt">
                  {dict.customPromptLabel}
                </label>
                <textarea
                  id="wl-custom-prompt"
                  className="wl-textarea"
                  rows={2}
                  disabled={isInheriting}
                  value={draft.customPrompt}
                  onChange={(e) => updateDraft('customPrompt', e.target.value)}
                  placeholder={dict.customPromptPlaceholder}
                />
              </div>
            </section>

            {/* Section 3: Functional Modules */}
            <section className="wl-settings-card">
              <div className="wl-settings-card-head wl-settings-card-head-between">
                <div className="wl-settings-card-title">
                  <h4>{dict.sectionModules}</h4>
                </div>
                <div className="wl-inline-actions">
                  <button
                    type="button"
                    className="wl-link-btn"
                    disabled={isInheriting}
                    onClick={handleResetModules}
                  >
                    {dict.resetModules}
                  </button>
                  <button
                    type="button"
                    className="wl-btn wl-btn-secondary wl-btn-xs"
                    disabled={isInheriting}
                    onClick={handleAddModule}
                  >
                    <IconPlus size={12} />
                    <span>{dict.addModule}</span>
                  </button>
                </div>
              </div>
              <div className="wl-field-desc">{dict.modulesDesc}</div>

              <div className="wl-module-editor-list">
                {draft.modules.map((mod, idx) => (
                  <div key={mod.id || idx} className="wl-module-editor-row">
                    <button
                      type="button"
                      className="wl-color-btn"
                      disabled={isInheriting}
                      title="Color"
                      style={{ backgroundColor: mod.color || MODULE_PALETTE[idx % MODULE_PALETTE.length] }}
                      onClick={() => {
                        const curIdx = MODULE_PALETTE.indexOf(mod.color || '');
                        const nextColor = MODULE_PALETTE[(curIdx + 1) % MODULE_PALETTE.length];
                        handleUpdateModule(idx, { color: nextColor });
                      }}
                    />
                    <input
                      type="text"
                      className="wl-input wl-input-mod-name"
                      disabled={isInheriting}
                      value={mod.name}
                      placeholder={dict.moduleNamePlaceholder}
                      onChange={(e) => handleUpdateModule(idx, { name: e.target.value })}
                    />
                    <input
                      type="text"
                      className="wl-input wl-input-mod-kw"
                      disabled={isInheriting}
                      value={mod.keywords.join(', ')}
                      placeholder={dict.moduleKeywordsPlaceholder}
                      onChange={(e) =>
                        handleUpdateModule(idx, {
                          keywords: e.target.value
                            .split(/[,，]/)
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                    />
                    <button
                      type="button"
                      className="wl-icon-btn wl-icon-btn-danger"
                      disabled={isInheriting || draft.modules.length <= 1}
                      onClick={() => handleDeleteModule(idx)}
                      title={dict.delete}
                      aria-label={dict.delete}
                    >
                      <IconTrash size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </section>

            {/* Section 4: Storage Location */}
            <section className="wl-settings-card">
              <div className="wl-settings-card-head">
                <IconFolder size={15} />
                <h4>{dict.sectionStorage}</h4>
              </div>

              <div className="wl-field-group">
                <label className="wl-field-label">{dict.storageModeLabel}</label>
                <div className="wl-seg wl-seg-full">
                  {(
                    [
                      ['central', dict.storageCentral],
                      ['workspace', dict.storageWorkspace],
                    ] as Array<[WorklogStorageMode, string]>
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className="wl-seg-btn"
                      data-active={draft.storageMode === val ? 'true' : undefined}
                      disabled={isInheriting}
                      onClick={() => updateDraft('storageMode', val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="wl-field-group">
                <label className="wl-field-label">{dict.storageRootLabel}</label>
                <div className="wl-path-row">
                  <input
                    type="text"
                    className="wl-input wl-mono"
                    disabled={isInheriting || draft.storageMode === 'workspace'}
                    value={draft.storageMode === 'workspace' ? resolvedStoragePreview : draft.storageRoot}
                    placeholder={state.defaultStorageRoot}
                    onChange={(e) => updateDraft('storageRoot', e.target.value)}
                  />
                  {draft.storageMode === 'central' && (
                    <button
                      type="button"
                      className="wl-btn wl-btn-secondary wl-btn-sm"
                      disabled={isInheriting}
                      onClick={() => void handlePickStorageRoot()}
                    >
                      <IconFolder size={13} />
                      <span>{dict.selectFolder}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="wl-btn wl-btn-secondary wl-btn-sm"
                    disabled={!resolvedStoragePreview}
                    onClick={() => void revealPathInExplorer(resolvedStoragePreview)}
                    title={dict.revealFolder}
                  >
                    <IconExternalLink size={13} />
                    <span>{dict.revealFolder}</span>
                  </button>
                </div>
                {draft.storageMode === 'central' && (
                  <div className="wl-field-hint-row">
                    <span className="wl-field-desc">
                      {fmt(dict.storageRootDefaultHint, { path: state.defaultStorageRoot })}
                    </span>
                    {draft.storageRoot && !isInheriting && (
                      <button
                        type="button"
                        className="wl-link-btn"
                        onClick={() => updateDraft('storageRoot', '')}
                      >
                        {dict.resetDefaultPath}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>

        {/* Footer */}
        <div className="wl-modal-foot">
          <button
            type="button"
            className="wl-btn wl-btn-ghost"
            onClick={() => worklogStore.closeSettings()}
          >
            {dict.cancel}
          </button>
          <button
            type="button"
            className="wl-btn wl-btn-primary"
            disabled={saving}
            onClick={() => void handleSave()}
          >
            {saving && <IconLoader size={14} />}
            <span>{saving ? dict.saving : dict.save}</span>
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
}
