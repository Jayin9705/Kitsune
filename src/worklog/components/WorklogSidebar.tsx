/**
 * Left column (`WorklogSidebar`) mounted inside Kitsune's 300px `.mx-col`.
 * Provides workspace switcher + folder picker + settings shortcut, live search,
 * Workspace -> Year/Month -> Date tree with colored module dots, and compact status bar.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { WorklogWorkspaceSummary, WorklogWorkspaceTree } from '../../../shared/worklog-types';
import {
  fmt,
  formatDateLeaf,
  formatMonthHeading,
  getDict,
} from '../i18n';
import {
  basenameOfPath,
  getModuleColor,
  resolveEffectiveSettings,
  sameWorkspacePath,
  useWorklogStore,
  worklogStore,
} from '../store';
import {
  IconActivity,
  IconCalendar,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconFolder,
  IconFolderPlus,
  IconHistory,
  IconLayers,
  IconLoader,
  IconPlus,
  IconSearch,
  IconSettings,
  IconX,
} from './Icons';

export interface WorklogSidebarInnerProps {
  pickFolder?: (defaultPath?: string) => Promise<string | null>;
}

function getAutoDotClass(autoEnabled: boolean, mode: string): string {
  if (!autoEnabled || mode === 'manual') return 'wl-dot wl-dot-muted';
  if (mode === 'direct_extract') return 'wl-dot wl-dot-warn';
  return 'wl-dot wl-dot-ok';
}

export function WorklogSidebarView({ pickFolder }: WorklogSidebarInnerProps): React.ReactElement {
  const state = useWorklogStore();
  const dict = getDict(state.locale);
  const [wsMenuOpen, setWsMenuOpen] = useState(false);
  const wsMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void worklogStore.ensureBootstrapped();
  }, []);

  useEffect(() => {
    if (!wsMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wsMenuRef.current && !wsMenuRef.current.contains(e.target as Node)) {
        setWsMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setWsMenuOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [wsMenuOpen]);

  const selectedWsObj: WorklogWorkspaceSummary | undefined = useMemo(() => {
    if (!state.selectedWorkspace) return undefined;
    return state.workspaces.find((w) => sameWorkspacePath(w.workspacePath, state.selectedWorkspace));
  }, [state.selectedWorkspace, state.workspaces]);

  const effectiveSettings = useMemo(
    () => resolveEffectiveSettings(state.config, state.selectedWorkspace || null),
    [state.config, state.selectedWorkspace],
  );

  const visibleTrees: WorklogWorkspaceTree[] = useMemo(() => {
    if (!state.selectedWorkspace) return state.trees;
    return state.trees.filter((t) => sameWorkspacePath(t.workspacePath, state.selectedWorkspace));
  }, [state.trees, state.selectedWorkspace]);

  const totalDaysVisible = useMemo(
    () => visibleTrees.reduce((acc, t) => acc + t.totalDays, 0),
    [visibleTrees],
  );

  // Format bottom status bar engine summary
  const statusEngineText = useMemo(() => {
    if (state.activeJobs > 0) {
      return fmt(dict.statusRunning, { count: state.activeJobs });
    }
    if (!effectiveSettings.autoEnabled) return dict.statusPaused;
    if (effectiveSettings.mode === 'manual') return dict.statusManual;
    if (effectiveSettings.mode === 'direct_extract') return dict.statusDirectExtract;

    const agentObj = state.agents.find((a) => a.id === effectiveSettings.agentId);
    const agentLabel = agentObj?.label || effectiveSettings.agentId || '';
    const modelLabel = effectiveSettings.modelId || '';
    const engine = [agentLabel, modelLabel].filter(Boolean).join(' / ');
    return engine ? `${dict.statusAutoAi} · ${engine}` : dict.statusAutoAi;
  }, [state.activeJobs, state.agents, effectiveSettings, dict]);

  const recentFailedCount = useMemo(
    () => state.recentActivity.slice(0, 8).filter((a) => a.status === 'failed').length,
    [state.recentActivity],
  );

  const isSearching = state.searchQuery.trim().length > 0;
  const showingAllWorkspaces = !state.selectedWorkspace;

  return (
    <div className="wl-sidebar">
      {/* Workspace Selector Card */}
      <div className="wl-ws-bar" ref={wsMenuRef}>
        <div className="wl-ws-row">
          <button
            type="button"
            className="wl-ws-trigger"
            data-open={wsMenuOpen ? 'true' : undefined}
            onClick={() => setWsMenuOpen((o) => !o)}
            title={selectedWsObj ? selectedWsObj.workspacePath : dict.allWorkspaces}
          >
            <span
              className={
                selectedWsObj
                  ? getAutoDotClass(selectedWsObj.autoEnabled, selectedWsObj.mode)
                  : getAutoDotClass(effectiveSettings.autoEnabled, effectiveSettings.mode)
              }
            />
            <span className="wl-ws-trigger-text">
              <span className="wl-ws-trigger-name">
                {selectedWsObj ? selectedWsObj.displayName : dict.allWorkspaces}
              </span>
              {selectedWsObj && sameWorkspacePath(selectedWsObj.workspacePath, state.hostActiveWorkspace) && (
                <span className="wl-mini-tag">{dict.currentWorkspaceBadge}</span>
              )}
            </span>
            <IconChevronDown size={14} className="wl-ws-chevron" />
          </button>

          <button
            type="button"
            className="wl-icon-btn"
            onClick={() => void worklogStore.trackAndSelectFolder(pickFolder)}
            title={dict.pickFolderTooltip}
            aria-label={dict.selectFolder}
          >
            <IconFolderPlus size={15} />
          </button>

          <button
            type="button"
            className="wl-icon-btn"
            onClick={() => worklogStore.openSettings(state.selectedWorkspace || null)}
            title={dict.settings}
            aria-label={dict.settings}
          >
            <IconSettings size={15} />
          </button>
        </div>

        {/* Workspace Dropdown Popover */}
        {wsMenuOpen && (
          <div className="wl-ws-menu" role="listbox">
            <button
              type="button"
              className="wl-ws-option"
              data-selected={!state.selectedWorkspace ? 'true' : undefined}
              onClick={() => {
                worklogStore.selectWorkspace('');
                setWsMenuOpen(false);
              }}
            >
              <IconLayers size={14} className="wl-ws-opt-ico" />
              <span className="wl-ws-opt-main">
                <span className="wl-ws-opt-title">{dict.allWorkspaces}</span>
                <span className="wl-ws-opt-sub">
                  {state.workspaces.length} · {fmt(dict.workspaceCountDays, {
                    count: state.trees.reduce((a, t) => a + t.totalDays, 0),
                  })}
                </span>
              </span>
              {!state.selectedWorkspace && <IconCheck size={14} className="wl-ws-check" />}
            </button>

            {state.workspaces.length > 0 && <div className="wl-ws-sep" />}

            <div className="wl-ws-opt-scroll">
              {state.workspaces.map((ws) => {
                const isSelected = sameWorkspacePath(ws.workspacePath, state.selectedWorkspace);
                const isHostActive = sameWorkspacePath(ws.workspacePath, state.hostActiveWorkspace);
                return (
                  <button
                    key={ws.workspacePath}
                    type="button"
                    className="wl-ws-option"
                    data-selected={isSelected ? 'true' : undefined}
                    onClick={() => {
                      worklogStore.selectWorkspace(ws.workspacePath);
                      setWsMenuOpen(false);
                    }}
                    title={ws.workspacePath}
                  >
                    <span className={getAutoDotClass(ws.autoEnabled, ws.mode)} />
                    <span className="wl-ws-opt-main">
                      <span className="wl-ws-opt-head">
                        <span className="wl-ws-opt-title">{ws.displayName || basenameOfPath(ws.workspacePath)}</span>
                        {isHostActive && <span className="wl-mini-tag">{dict.currentWorkspaceBadge}</span>}
                      </span>
                      <span className="wl-ws-opt-sub">{ws.workspacePath}</span>
                    </span>
                    <span className="wl-ws-opt-count">{ws.totalEntries}</span>
                    {isSelected && <IconCheck size={14} className="wl-ws-check" />}
                  </button>
                );
              })}
            </div>

            <div className="wl-ws-sep" />
            <button
              type="button"
              className="wl-ws-option wl-ws-option-add"
              onClick={() => {
                setWsMenuOpen(false);
                void worklogStore.trackAndSelectFolder(pickFolder);
              }}
            >
              <IconFolderPlus size={14} className="wl-ws-opt-ico" />
              <span className="wl-ws-opt-title">{dict.selectFolder}</span>
            </button>
          </div>
        )}
      </div>

      {/* Search Bar (matching Kitsune .mx-search) */}
      <div className="wl-search">
        <IconSearch size={14} className="wl-search-ico" />
        <input
          type="text"
          value={state.searchQuery}
          onChange={(e) => worklogStore.setSearchQuery(e.target.value)}
          placeholder={dict.searchPlaceholder}
          aria-label={dict.searchPlaceholder}
        />
        {state.searchLoading && <IconLoader size={13} className="wl-search-spin" />}
        {state.searchQuery && !state.searchLoading && (
          <button
            type="button"
            className="wl-search-clear"
            onClick={() => worklogStore.setSearchQuery('')}
            title={dict.searchClear}
            aria-label={dict.searchClear}
          >
            <IconX size={11} />
          </button>
        )}
      </div>

      {/* Main Scrollable Body: Search Results OR Tree View */}
      <div className="wl-tree-scroll">
        {state.loading && !state.ready ? (
          <div className="wl-sidebar-state">
            <IconLoader size={18} />
            <span>{dict.connectingBackend}</span>
          </div>
        ) : state.error && !state.ready ? (
          <div className="wl-sidebar-empty">
            <div className="wl-sidebar-empty-title">{dict.backendErrorTitle}</div>
            <div className="wl-sidebar-empty-desc">{state.error}</div>
            <button
              type="button"
              className="wl-btn wl-btn-secondary wl-btn-sm"
              onClick={() => void worklogStore.bootstrap()}
            >
              {dict.retry}
            </button>
          </div>
        ) : isSearching ? (
          /* Search Results List */
          <div className="wl-search-results">
            <div className="wl-section-label">
              {fmt(dict.searchHitsCount, { count: state.searchHits.length })}
            </div>
            {state.searchHits.length === 0 && !state.searchLoading ? (
              <div className="wl-sidebar-note">{dict.searchEmpty}</div>
            ) : (
              state.searchHits.map((hit, idx) => {
                const isActive =
                  sameWorkspacePath(hit.workspacePath, state.selectedDocWorkspace) &&
                  hit.date === state.selectedDate;
                const modColor = getModuleColor(hit.module, effectiveSettings.modules);
                return (
                  <button
                    key={`${hit.workspacePath}-${hit.date}-${idx}`}
                    type="button"
                    className="wl-search-hit"
                    data-active={isActive ? 'true' : undefined}
                    onClick={() => void worklogStore.selectDate(hit.workspacePath, hit.date)}
                  >
                    <div className="wl-search-hit-top">
                      <span className="wl-search-hit-date">{hit.date}</span>
                      {hit.module && (
                        <span className="wl-search-hit-mod">
                          <span className="wl-mod-dot" style={{ backgroundColor: modColor }} />
                          {hit.module}
                        </span>
                      )}
                    </div>
                    <div className="wl-search-hit-title">{hit.title || hit.displayName}</div>
                    {hit.snippet && <div className="wl-search-hit-snippet">{hit.snippet}</div>}
                    {showingAllWorkspaces && (
                      <div className="wl-search-hit-ws">{hit.displayName}</div>
                    )}
                  </button>
                );
              })
            )}
          </div>
        ) : totalDaysVisible === 0 ? (
          /* Empty state for selected workspace */
          <div className="wl-sidebar-empty">
            <div className="wl-sidebar-empty-icon">
              <IconCalendar size={20} />
            </div>
            <div className="wl-sidebar-empty-title">{dict.emptySidebarTitle}</div>
            <div className="wl-sidebar-empty-desc">{dict.emptySidebarDesc}</div>
            <div className="wl-sidebar-empty-actions">
              <button
                type="button"
                className="wl-btn wl-btn-primary wl-btn-sm wl-btn-block"
                onClick={() => worklogStore.openSettings(state.selectedWorkspace || null)}
              >
                <IconSettings size={13} />
                <span>{dict.actionConfigureAuto}</span>
              </button>
              <button
                type="button"
                className="wl-btn wl-btn-secondary wl-btn-sm wl-btn-block"
                onClick={() => worklogStore.openBackfill()}
              >
                <IconHistory size={13} />
                <span>{dict.actionScanSessions}</span>
              </button>
              <button
                type="button"
                className="wl-btn wl-btn-ghost wl-btn-sm wl-btn-block"
                onClick={() => worklogStore.openAddEntry()}
              >
                <IconPlus size={13} />
                <span>{dict.actionAddManual}</span>
              </button>
            </div>
          </div>
        ) : (
          /* Directory Tree: Workspace (when All) -> Year/Month -> Date leaf */
          <div className="wl-tree">
            {visibleTrees.map((tree) => {
              if (tree.totalDays === 0) return null;
              const wsCollapsed = !!state.collapsedWorkspaces[tree.workspaceKey];
              const wsSettings = resolveEffectiveSettings(state.config, tree.workspacePath);
              const allMonths = tree.years.flatMap((y) => y.months);

              return (
                <div key={tree.workspaceKey} className="wl-tree-ws">
                  {showingAllWorkspaces && (
                    <button
                      type="button"
                      className="wl-tree-ws-head"
                      onClick={() => worklogStore.toggleWorkspaceCollapsed(tree.workspaceKey)}
                      title={tree.workspacePath}
                    >
                      <span className="wl-tree-caret">
                        {wsCollapsed ? <IconChevronRight size={13} /> : <IconChevronDown size={13} />}
                      </span>
                      <IconFolder size={13} className="wl-tree-ws-ico" />
                      <span className="wl-tree-ws-name">{tree.displayName}</span>
                      <span className="wl-count-pill">{tree.totalEntries}</span>
                    </button>
                  )}

                  {(!showingAllWorkspaces || !wsCollapsed) && (
                    <div className={showingAllWorkspaces ? 'wl-tree-ws-body' : undefined}>
                      {allMonths.map((monthNode) => {
                        const monthKey = `${tree.workspaceKey}::${monthNode.month}`;
                        const isCollapsed = !!state.collapsedMonths[monthKey];
                        return (
                          <div key={monthKey} className="wl-tree-month">
                            <button
                              type="button"
                              className="wl-tree-month-head"
                              onClick={() => worklogStore.toggleMonthCollapsed(monthKey)}
                            >
                              <span className="wl-tree-caret">
                                {isCollapsed ? <IconChevronRight size={12} /> : <IconChevronDown size={12} />}
                              </span>
                              <span className="wl-tree-month-label">
                                {formatMonthHeading(monthNode.month, state.locale)}
                              </span>
                              <span className="wl-tree-month-count">{monthNode.entryCount}</span>
                            </button>

                            {!isCollapsed && (
                              <div className="wl-tree-days">
                                {monthNode.days.map((day) => {
                                  const isActive =
                                    sameWorkspacePath(tree.workspacePath, state.selectedDocWorkspace) &&
                                    day.date === state.selectedDate;
                                  const { shortDate, weekday } = formatDateLeaf(day.date, state.locale);
                                  const shownModules = day.modules.slice(0, 4);
                                  return (
                                    <button
                                      key={day.date}
                                      type="button"
                                      className="wl-tree-day"
                                      data-active={isActive ? 'true' : undefined}
                                      onClick={() => void worklogStore.selectDate(tree.workspacePath, day.date)}
                                      title={day.preview || `${day.date} (${day.entryCount})`}
                                    >
                                      <span className="wl-tree-day-main">
                                        <span className="wl-tree-day-date">{shortDate}</span>
                                        <span className="wl-tree-day-wk">{weekday}</span>
                                      </span>
                                      <span className="wl-tree-day-meta">
                                        {shownModules.length > 0 && (
                                          <span className="wl-tree-day-dots" title={day.modules.join(' / ')}>
                                            {shownModules.map((mod) => (
                                              <span
                                                key={mod}
                                                className="wl-mod-dot"
                                                style={{
                                                  backgroundColor: getModuleColor(mod, wsSettings.modules),
                                                }}
                                              />
                                            ))}
                                          </span>
                                        )}
                                        <span className="wl-count-pill">{day.entryCount}</span>
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Compact Bottom Status Bar */}
      <div className="wl-status-bar">
        <button
          type="button"
          className="wl-status-btn"
          onClick={() => worklogStore.openActivity()}
          title={dict.activityLog}
        >
          <span className="wl-status-left">
            {state.activeJobs > 0 ? (
              <IconLoader size={13} className="wl-status-spin" />
            ) : (
              <span className={getAutoDotClass(effectiveSettings.autoEnabled, effectiveSettings.mode)} />
            )}
            <span className="wl-status-text">{statusEngineText}</span>
          </span>
          <span className="wl-status-right">
            {recentFailedCount > 0 && (
              <span className="wl-status-err-badge">{recentFailedCount}</span>
            )}
            <IconActivity size={13} />
          </span>
        </button>
      </div>
    </div>
  );
}
