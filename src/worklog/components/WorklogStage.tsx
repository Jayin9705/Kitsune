/**
 * Main content stage (`WorklogStage`) mounted inside Kitsune's `.mx-stage` / `.mx-conv`.
 * Features a 64px native header bar, module filter ribbon, visual Markdown logbook
 * (with Kitsune native Markdown support + clean fallback), monospace source editor
 * with Ctrl+S, first-run onboarding canvas, and overlays (Settings, AddEntry, Backfill, Digest, Activity).
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { WorklogEntry } from '../../../shared/worklog-types';
import { copyTextToClipboard, revealPathInExplorer } from '../api';
import { fmt, formatShortTimestamp, getDict } from '../i18n';
import {
  basenameOfPath,
  getModuleColor,
  resolveEffectiveSettings,
  sameWorkspacePath,
  useWorklogStore,
  worklogStore,
} from '../store';
import {
  ActivityDrawer,
  AddEntryModal,
  BackfillDrawer,
  DigestModal,
  WorklogMarkdown,
  type HostMarkdownComponent,
} from './Dialogs';
import {
  IconAlertCircle,
  IconArrowUpRight,
  IconBarChart,
  IconBookOpen,
  IconCheck,
  IconCheckCircle,
  IconCode,
  IconCopy,
  IconExternalLink,
  IconEye,
  IconFolder,
  IconFolderPlus,
  IconHistory,
  IconLoader,
  IconPlus,
  IconSave,
  IconSettings,
  IconSparkles,
  IconTrash,
  IconUndo,
  IconX,
} from './Icons';
import { SettingsModal } from './SettingsModal';

export interface WorklogStageInnerProps {
  Markdown?: HostMarkdownComponent;
  pickFolder?: (defaultPath?: string) => Promise<string | null>;
  onOpenSession?: (sessionKey: string) => void;
}

/**
 * Extracts any unmanaged/custom freeform Markdown lines outside managed `wl:id=...` entries
 * and standard title/module headings, so hand-edited notes in Source mode stay visible in Visual mode.
 */
function extractUnmanagedNotes(bodyMarkdown: string, hasManagedEntries: boolean): string {
  if (!hasManagedEntries || !bodyMarkdown.trim()) return '';
  const lines = bodyMarkdown.replace(/\r\n/g, '\n').split('\n');
  const kept: string[] = [];
  let skippingManagedEntry = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    // Skip top H1 title line (`# YYYY-MM-DD ...`)
    if (/^#\s+\d{4}-\d{2}-\d{2}/.test(trimmed)) {
      skippingManagedEntry = false;
      continue;
    }

    // Managed entry line with HTML metadata comment
    if (/^-\s+.+<!--\s*wl:id=/.test(trimmed)) {
      skippingManagedEntry = true;
      continue;
    }

    // Indented bullets belonging to the current managed entry
    if (skippingManagedEntry) {
      if (/^\s{2,}[-*]\s+/.test(line) || trimmed === '') {
        if (trimmed === '') {
          skippingManagedEntry = false;
        }
        continue;
      }
      skippingManagedEntry = false;
    }

    kept.push(line);
  }

  // Drop empty module `## ...` headings that only held managed entries
  const pruned: string[] = [];
  for (let i = 0; i < kept.length; i += 1) {
    const cur = kept[i];
    if (/^##\s+/.test(cur.trim())) {
      // Look ahead for non-blank content before next heading
      let hasBody = false;
      for (let j = i + 1; j < kept.length; j += 1) {
        const nextTrim = kept[j].trim();
        if (!nextTrim) continue;
        if (/^##\s+/.test(nextTrim)) break;
        hasBody = true;
        break;
      }
      if (!hasBody) continue;
    }
    pruned.push(cur);
  }

  return pruned.join('\n').trim();
}

function buildEntryBodyMarkdown(entry: WorklogEntry): string {
  const lines: string[] = [];
  for (const b of entry.bullets || []) {
    const clean = b.trim();
    if (clean) lines.push(`- ${clean}`);
  }
  if (entry.files && entry.files.length > 0) {
    const formatted = entry.files.map((f) => `\`${f}\``).join(', ');
    lines.push(`- ${formatted}`);
  }
  return lines.join('\n');
}

export function WorklogStageView({
  Markdown,
  pickFolder,
  onOpenSession,
}: WorklogStageInnerProps): React.ReactElement {
  const state = useWorklogStore();
  const dict = getDict(state.locale);

  const [sourceDraft, setSourceDraft] = useState('');
  const [savingDoc, setSavingDoc] = useState(false);
  const [copiedDoc, setCopiedDoc] = useState(false);
  const [confirmDeleteEntryId, setConfirmDeleteEntryId] = useState<string | null>(null);
  const [confirmDeleteDoc, setConfirmDeleteDoc] = useState(false);

  useEffect(() => {
    void worklogStore.ensureBootstrapped();
  }, []);

  // The saved text the draft was started from
  const draftBaseRef = useRef({ docKey: '', markdown: '' });
  const docKey = `${state.currentDoc?.workspacePath ?? ''}\n${state.currentDoc?.date ?? ''}`;
  const savedMarkdown = state.currentDoc?.markdown ?? '';

  // Follow currentDoc, but keep an unsaved draft when a background job updates the same document
  useEffect(() => {
    const base = draftBaseRef.current;
    if (base.docKey === docKey && sourceDraft !== base.markdown && sourceDraft !== savedMarkdown) return;
    draftBaseRef.current = { docKey, markdown: savedMarkdown };
    setSourceDraft(savedMarkdown);
    setConfirmDeleteEntryId(null);
    setConfirmDeleteDoc(false);
  }, [docKey, savedMarkdown]);

  const isSourceDirty =
    state.viewMode === 'source' &&
    !!state.currentDoc &&
    sourceDraft !== savedMarkdown;
  const isDraftOutdated = isSourceDirty && draftBaseRef.current.markdown !== savedMarkdown;

  const resetDraft = (markdown: string) => {
    draftBaseRef.current = { docKey, markdown };
    setSourceDraft(markdown);
  };

  // Ctrl+S / Cmd+S shortcut in source mode
  useEffect(() => {
    if (state.viewMode !== 'source') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!savingDoc && state.currentDoc) {
          void handleSaveSource();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const doc = state.currentDoc;
  const activeWsPath = doc?.workspacePath || state.selectedWorkspace || '';
  const activeWsSummary = useMemo(
    () => state.workspaces.find((w) => sameWorkspacePath(w.workspacePath, activeWsPath)),
    [state.workspaces, activeWsPath],
  );
  const effectiveSettings = useMemo(
    () => resolveEffectiveSettings(state.config, activeWsPath || null),
    [state.config, activeWsPath],
  );

  // Module counts & canonical ordering for the current document
  const moduleGroups = useMemo(() => {
    if (!doc || doc.entries.length === 0) return [];
    const byMod = new Map<string, WorklogEntry[]>();
    for (const entry of doc.entries) {
      const mod = entry.module || effectiveSettings.modules[effectiveSettings.modules.length - 1]?.name || '其他变更';
      const list = byMod.get(mod) || [];
      list.push(entry);
      byMod.set(mod, list);
    }
    const order = effectiveSettings.modules.map((m) => m.name);
    const names = Array.from(byMod.keys()).sort((a, b) => {
      const ia = order.indexOf(a);
      const ib = order.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });
    return names.map((name) => ({
      name,
      color: getModuleColor(name, effectiveSettings.modules),
      entries: byMod.get(name) || [],
    }));
  }, [doc, effectiveSettings.modules]);

  const visibleModuleGroups = useMemo(() => {
    if (!state.activeModuleFilter) return moduleGroups;
    return moduleGroups.filter((g) => g.name === state.activeModuleFilter);
  }, [moduleGroups, state.activeModuleFilter]);

  const unmanagedNotes = useMemo(() => {
    if (!doc) return '';
    return extractUnmanagedNotes(doc.bodyMarkdown || '', doc.entries.length > 0);
  }, [doc]);

  const engineDisplay = useMemo(() => {
    const agentObj = state.agents.find((a) => a.id === effectiveSettings.agentId);
    const agentLabel = agentObj?.label || effectiveSettings.agentId || dict.autoPickAgent;
    const modelLabel = effectiveSettings.modelId || dict.agentDefaultModel;
    return `${agentLabel} · ${modelLabel}`;
  }, [state.agents, effectiveSettings.agentId, effectiveSettings.modelId, dict]);

  const handleSaveSource = async () => {
    if (!doc) return;
    setSavingDoc(true);
    try {
      const submitted = sourceDraft;
      if (await worklogStore.saveCurrentDoc(submitted)) {
        const markdown = worklogStore.getSnapshot().currentDoc?.markdown ?? submitted;
        draftBaseRef.current = { docKey, markdown };
        setSourceDraft((current) => (current === submitted ? markdown : current));
      }
    } finally {
      setSavingDoc(false);
    }
  };

  const handleCopyMarkdown = async () => {
    if (!doc) return;
    const text = state.viewMode === 'source' ? sourceDraft : doc.markdown || doc.bodyMarkdown;
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedDoc(true);
      worklogStore.showToast('ok', dict.copied);
      setTimeout(() => setCopiedDoc(false), 1800);
    }
  };

  const sourceBadgeLabel = (source: WorklogEntry['source']): string => {
    if (source === 'ai') return dict.sourceAi;
    if (source === 'direct') return dict.sourceDirect;
    if (source === 'manual') return dict.sourceManual;
    return dict.sourceFallback;
  };

  return (
    <div className="wl-stage">
      {/* Main Content Area: Active Document OR Welcome/Empty Canvas */}
      {doc && state.selectedDate ? (
        <>
          {/* 64px Header matching Kitsune .mx-head */}
          <header className="wl-head">
            <div className="wl-head-main">
              <div className="wl-head-title-row">
                <h2 className="wl-head-title">
                  {doc.date} · {doc.displayName || basenameOfPath(doc.workspacePath)}
                </h2>
              </div>
              <div className="wl-head-sub">
                <span>
                  {doc.entries.length} {dict.entriesUnit}
                </span>
                {moduleGroups.length > 0 && (
                  <>
                    <span>·</span>
                    <span>
                      {moduleGroups.length} {dict.modulesUnit}
                    </span>
                  </>
                )}
                {doc.updatedAt && (
                  <>
                    <span>·</span>
                    <span>{fmt(dict.updatedAt, { time: formatShortTimestamp(doc.updatedAt) })}</span>
                  </>
                )}
              </div>
            </div>

            <div className="wl-head-actions">
              {/* Visual Preview / Source Edit segmented toggle */}
              <div className="wl-seg">
                <button
                  type="button"
                  className="wl-seg-btn"
                  data-active={state.viewMode === 'preview' ? 'true' : undefined}
                  onClick={() => worklogStore.setViewMode('preview')}
                >
                  <IconEye size={13} />
                  <span>{dict.modePreview}</span>
                </button>
                <button
                  type="button"
                  className="wl-seg-btn"
                  data-active={state.viewMode === 'source' ? 'true' : undefined}
                  onClick={() => worklogStore.setViewMode('source')}
                >
                  <IconCode size={13} />
                  <span>{dict.modeSource}</span>
                </button>
              </div>

              <button
                type="button"
                className="wl-head-btn wl-head-btn-primary"
                onClick={() => worklogStore.openAddEntry()}
                title={dict.addEntry}
              >
                <IconPlus size={14} />
                <span>{dict.addEntry}</span>
              </button>

              <button
                type="button"
                className="wl-head-btn"
                onClick={() => worklogStore.openBackfill()}
                title={dict.backfillSessions}
              >
                <IconHistory size={14} />
                <span className="wl-hide-narrow">{dict.backfillSessions}</span>
              </button>

              <button
                type="button"
                className="wl-head-btn"
                onClick={() => worklogStore.openDigest()}
                title={dict.weeklyDigest}
              >
                <IconBarChart size={14} />
                <span className="wl-hide-narrow">{dict.weeklyDigest}</span>
              </button>

              <div className="wl-head-divider" />

              <button
                type="button"
                className="wl-icon-btn"
                onClick={() => void handleCopyMarkdown()}
                title={dict.copyMd}
                aria-label={dict.copyMd}
              >
                {copiedDoc ? <IconCheck size={15} /> : <IconCopy size={15} />}
              </button>

              <button
                type="button"
                className="wl-icon-btn"
                disabled={!doc.filePath}
                onClick={() => void revealPathInExplorer(doc.filePath)}
                title={dict.openFile}
                aria-label={dict.openFile}
              >
                <IconExternalLink size={15} />
              </button>

              <button
                type="button"
                className="wl-icon-btn"
                onClick={() => worklogStore.openSettings(doc.workspacePath)}
                title={dict.settings}
                aria-label={dict.settings}
              >
                <IconSettings size={15} />
              </button>
            </div>
          </header>

          {/* Module Filter Ribbon (Visual Mode) */}
          {state.viewMode === 'preview' && moduleGroups.length > 0 && (
            <div className="wl-ribbon">
              <button
                type="button"
                className="wl-chip"
                data-active={!state.activeModuleFilter ? 'true' : undefined}
                onClick={() => worklogStore.setActiveModuleFilter(null)}
              >
                <span>{dict.moduleAll}</span>
                <span className="wl-chip-count">{doc.entries.length}</span>
              </button>

              {moduleGroups.map((g) => (
                <button
                  key={g.name}
                  type="button"
                  className="wl-chip"
                  data-active={state.activeModuleFilter === g.name ? 'true' : undefined}
                  onClick={() => worklogStore.setActiveModuleFilter(g.name)}
                >
                  <span className="wl-mod-dot" style={{ backgroundColor: g.color }} />
                  <span>{g.name}</span>
                  <span className="wl-chip-count">{g.entries.length}</span>
                </button>
              ))}

              {state.activeModuleFilter && (
                <button
                  type="button"
                  className="wl-link-btn wl-ribbon-clear"
                  onClick={() => worklogStore.setActiveModuleFilter(null)}
                >
                  <IconX size={12} />
                  <span>{dict.clearFilter}</span>
                </button>
              )}
            </div>
          )}

          {/* Document Body */}
          {state.docLoading ? (
            <div className="wl-stage-center">
              <IconLoader size={20} />
              <span>{dict.loading}</span>
            </div>
          ) : state.docError ? (
            <div className="wl-stage-center wl-text-err">
              <IconAlertCircle size={20} />
              <span>{state.docError}</span>
            </div>
          ) : state.viewMode === 'source' ? (
            /* Source Edit Mode */
            <div className="wl-source-wrap">
              <div className="wl-source-bar">
                <div className="wl-source-bar-left">
                  <span className="wl-source-hint">{dict.sourceHint}</span>
                  {isSourceDirty && (
                    <span className="wl-badge wl-badge-warn">
                      {isDraftOutdated ? dict.draftOutdated : dict.unsavedChanges}
                    </span>
                  )}
                </div>

                <div className="wl-inline-actions">
                  {!confirmDeleteDoc ? (
                    <button
                      type="button"
                      className="wl-btn wl-btn-ghost wl-btn-xs wl-btn-danger-text"
                      onClick={() => setConfirmDeleteDoc(true)}
                    >
                      <IconTrash size={12} />
                      <span>{dict.delete}</span>
                    </button>
                  ) : (
                    <div className="wl-confirm-inline">
                      <span>{fmt(dict.confirmDeleteDoc, { date: doc.date })}</span>
                      <button
                        type="button"
                        className="wl-btn wl-btn-danger wl-btn-xs"
                        onClick={() => void worklogStore.deleteCurrentDoc()}
                      >
                        {dict.confirmDelete}
                      </button>
                      <button
                        type="button"
                        className="wl-btn wl-btn-ghost wl-btn-xs"
                        onClick={() => setConfirmDeleteDoc(false)}
                      >
                        {dict.cancel}
                      </button>
                    </div>
                  )}

                  <button
                    type="button"
                    className="wl-btn wl-btn-ghost wl-btn-xs"
                    disabled={!isSourceDirty}
                    onClick={() => resetDraft(savedMarkdown)}
                  >
                    <IconUndo size={12} />
                    <span>{dict.discard}</span>
                  </button>

                  <button
                    type="button"
                    className="wl-btn wl-btn-primary wl-btn-xs"
                    disabled={savingDoc || !isSourceDirty}
                    onClick={() => void handleSaveSource()}
                  >
                    {savingDoc ? <IconLoader size={12} /> : <IconSave size={12} />}
                    <span>{savingDoc ? dict.saving : dict.save}</span>
                  </button>
                </div>
              </div>

              <textarea
                className="wl-source-editor"
                value={sourceDraft}
                onChange={(e) => setSourceDraft(e.target.value)}
                placeholder={dict.sourcePlaceholder}
                spellCheck={false}
              />
            </div>
          ) : (
            /* Visual Markdown Preview Mode */
            <div className="wl-doc-scroll">
              <article className="wl-doc-article">
                {/* Subtle path metadata chip */}
                <div className="wl-doc-meta-strip">
                  <span className="wl-doc-ws-chip" title={doc.workspacePath}>
                    <IconFolder size={12} />
                    <span>{doc.workspacePath}</span>
                  </span>
                </div>

                {doc.entries.length > 0 ? (
                  <>
                    {visibleModuleGroups.length === 0 ? (
                      <div className="wl-stage-empty-inline">{dict.noEntriesInModule}</div>
                    ) : (
                      visibleModuleGroups.map((group) => (
                        <section key={group.name} className="wl-mod-section">
                          <div className="wl-mod-section-head">
                            <span
                              className="wl-mod-dot wl-mod-dot-lg"
                              style={{ backgroundColor: group.color }}
                            />
                            <h3 className="wl-mod-section-title">{group.name}</h3>
                            <span className="wl-count-pill">{group.entries.length}</span>
                          </div>

                          <div className="wl-entry-list">
                            {group.entries.map((entry) => {
                              const entryBodyMd = buildEntryBodyMarkdown(entry);
                              const engineTag = [entry.agentId, entry.modelId].filter(Boolean).join('/');
                              const confirming = confirmDeleteEntryId === entry.id;
                              return (
                                <div key={entry.id} className="wl-entry-item">
                                  <div className="wl-entry-top">
                                    <div className="wl-entry-title-wrap">
                                      <span
                                        className="wl-entry-bullet-dot"
                                        style={{ backgroundColor: group.color }}
                                      />
                                      <h4 className="wl-entry-title">{entry.title}</h4>
                                    </div>

                                    <div className="wl-entry-meta">
                                      {entry.time && <span className="wl-entry-time">{entry.time}</span>}
                                      <span className="wl-entry-pill">
                                        {engineTag || sourceBadgeLabel(entry.source)}
                                      </span>

                                      {onOpenSession && entry.sessionKey && (
                                        <button
                                          type="button"
                                          className="wl-entry-act-btn"
                                          onClick={() => onOpenSession(entry.sessionKey!)}
                                          title={dict.openSession}
                                        >
                                          <IconArrowUpRight size={13} />
                                        </button>
                                      )}

                                      {!confirming ? (
                                        <button
                                          type="button"
                                          className="wl-entry-act-btn wl-entry-act-danger"
                                          onClick={() => setConfirmDeleteEntryId(entry.id)}
                                          title={dict.delete}
                                          aria-label={dict.delete}
                                        >
                                          <IconTrash size={13} />
                                        </button>
                                      ) : (
                                        <span className="wl-entry-confirm">
                                          <button
                                            type="button"
                                            className="wl-btn wl-btn-danger wl-btn-xs"
                                            onClick={() => {
                                              setConfirmDeleteEntryId(null);
                                              void worklogStore.deleteEntry(entry.id);
                                            }}
                                          >
                                            {dict.delete}
                                          </button>
                                          <button
                                            type="button"
                                            className="wl-btn wl-btn-ghost wl-btn-xs"
                                            onClick={() => setConfirmDeleteEntryId(null)}
                                          >
                                            {dict.cancel}
                                          </button>
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  {entryBodyMd && (
                                    <div className="wl-entry-body">
                                      <WorklogMarkdown text={entryBodyMd} Markdown={Markdown} dense />
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </section>
                      ))
                    )}

                    {/* Any hand-edited custom Markdown notes outside managed entries */}
                    {!state.activeModuleFilter && unmanagedNotes && (
                      <section className="wl-mod-section wl-mod-section-notes">
                        <div className="wl-mod-section-head">
                          <h3 className="wl-mod-section-title">{dict.freeformNotesTitle}</h3>
                        </div>
                        <div className="wl-freeform-body">
                          <WorklogMarkdown text={unmanagedNotes} Markdown={Markdown} />
                        </div>
                      </section>
                    )}
                  </>
                ) : (
                  /* Raw custom Markdown document without managed entries */
                  <div className="wl-raw-md-body">
                    <WorklogMarkdown text={doc.bodyMarkdown || doc.markdown} Markdown={Markdown} />
                  </div>
                )}
              </article>
            </div>
          )}
        </>
      ) : (
        /* Empty / First-Run Welcome Canvas */
        <>
          <header className="wl-head">
            <div className="wl-head-main">
              <div className="wl-head-title-row">
                <h2 className="wl-head-title">
                  {activeWsSummary
                    ? `${dict.appTitle} · ${activeWsSummary.displayName}`
                    : dict.appTitle}
                </h2>
              </div>
              {activeWsPath && <div className="wl-head-sub">{activeWsPath}</div>}
            </div>
            <div className="wl-head-actions">
              <button
                type="button"
                className="wl-head-btn wl-head-btn-primary"
                onClick={() => worklogStore.openAddEntry()}
              >
                <IconPlus size={14} />
                <span>{dict.addEntry}</span>
              </button>
              <button
                type="button"
                className="wl-head-btn"
                onClick={() => worklogStore.openBackfill()}
              >
                <IconHistory size={14} />
                <span>{dict.backfillSessions}</span>
              </button>
              <button
                type="button"
                className="wl-icon-btn"
                onClick={() => worklogStore.openSettings(activeWsPath || null)}
                title={dict.settings}
              >
                <IconSettings size={15} />
              </button>
            </div>
          </header>

          <div className="wl-welcome-scroll">
            <div className="wl-welcome-card">
              <div className="wl-welcome-icon">
                <IconBookOpen size={24} />
              </div>
              <h3 className="wl-welcome-title">{dict.welcomeTitle}</h3>
              <p className="wl-welcome-subtitle">{dict.welcomeSubtitle}</p>

              <div className="wl-steps-grid">
                <div className="wl-step-card">
                  <div className="wl-step-head">
                    <IconFolder size={15} />
                    <span>{dict.step1Title}</span>
                  </div>
                  <p className="wl-step-desc">{dict.step1Desc}</p>
                  {activeWsSummary && (
                    <div className="wl-step-pill">
                      {fmt(dict.step1Selected, { name: activeWsSummary.displayName })}
                    </div>
                  )}
                  <button
                    type="button"
                    className="wl-btn wl-btn-secondary wl-btn-sm"
                    onClick={() => void worklogStore.trackAndSelectFolder(pickFolder)}
                  >
                    <IconFolderPlus size={13} />
                    <span>{dict.selectFolder}</span>
                  </button>
                </div>

                <div className="wl-step-card">
                  <div className="wl-step-head">
                    <IconSparkles size={15} />
                    <span>{dict.step2Title}</span>
                  </div>
                  <p className="wl-step-desc">{dict.step2Desc}</p>
                  <div className="wl-step-pill">{fmt(dict.step2Current, { engine: engineDisplay })}</div>
                  <button
                    type="button"
                    className="wl-btn wl-btn-secondary wl-btn-sm"
                    onClick={() => worklogStore.openSettings(activeWsPath || null)}
                  >
                    <IconSettings size={13} />
                    <span>{dict.actionConfigureAuto}</span>
                  </button>
                </div>

                <div className="wl-step-card">
                  <div className="wl-step-head">
                    <IconHistory size={15} />
                    <span>{dict.step3Title}</span>
                  </div>
                  <p className="wl-step-desc">{dict.step3Desc}</p>
                  <div className="wl-step-actions">
                    <button
                      type="button"
                      className="wl-btn wl-btn-primary wl-btn-sm"
                      onClick={() => worklogStore.openBackfill()}
                    >
                      <IconHistory size={13} />
                      <span>{dict.actionScanSessions}</span>
                    </button>
                    <button
                      type="button"
                      className="wl-btn wl-btn-secondary wl-btn-sm"
                      onClick={() => worklogStore.openAddEntry()}
                    >
                      <IconPlus size={13} />
                      <span>{dict.actionAddManual}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Toast Notification */}
      {state.toast && (
        <div className={`wl-toast wl-toast-${state.toast.kind}`} role="status">
          {state.toast.kind === 'ok' ? (
            <IconCheckCircle size={15} />
          ) : state.toast.kind === 'err' ? (
            <IconAlertCircle size={15} />
          ) : (
            <IconSparkles size={15} />
          )}
          <span className="wl-toast-msg">{state.toast.message}</span>
          {state.toast.actionLabel && state.toast.onAction && (
            <button
              type="button"
              className="wl-toast-action"
              onClick={() => {
                const fn = state.toast?.onAction;
                worklogStore.dismissToast();
                fn?.();
              }}
            >
              {state.toast.actionLabel}
            </button>
          )}
          <button
            type="button"
            className="wl-toast-close"
            onClick={() => worklogStore.dismissToast()}
            aria-label={dict.close}
          >
            <IconX size={13} />
          </button>
        </div>
      )}

      {/* Overlays & Drawers (portaled to document.body) */}
      <SettingsModal pickFolder={pickFolder} />
      <AddEntryModal />
      <BackfillDrawer />
      <DigestModal Markdown={Markdown} />
      <ActivityDrawer />
    </div>
  );
}
