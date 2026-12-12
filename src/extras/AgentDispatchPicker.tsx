/**
 * Composer integrations for Kitsune Agent Dispatch (智能体协同调度):
 *   1. `DispatchRouteIcon`           — Crisp Lucide bidirectional relay / delegation loop SVG (non-colliding).
 *   2. `AgentDispatchPickerBadge`    — Compact green pill (`协同`) in `#cascade-portal` left agent row when active.
 *   3. `AgentDispatchToolbarControl` — Compact segmented toggle + settings button mounted right next to
 *                                      Thinking Effort (`Une`) in the Composer toolbar.
 */

import React, { useEffect, useState } from 'react';
import type { DispatchTargetConfig } from '../../shared/dispatch-types';
import { normalizeLocale, type ExtrasLocale } from './api';
import {
  agentDispatchStore,
  formatDispatchTargetTag,
  getAgentDispatchSummary,
  type AgentDispatchStoreSnapshot,
} from './agentDispatchStore';

export interface NativeBrandIconProps {
  brand: string;
  size?: number;
  className?: string;
  onLightPlate?: boolean;
  surface?: string;
}

export type NativeBrandIconComponent = React.ComponentType<NativeBrandIconProps>;

export interface AgentDispatchPickerBadgeProps {
  agentId: string;
  selected?: boolean;
  locale?: string;
}

export interface AgentDispatchToolbarControlProps {
  agentId: string;
  locale?: string;
  BrandIcon?: NativeBrandIconComponent;
  onOpenDispatch: () => void;
}

interface PickerCopy {
  badge: string;
  badgeTooltip: (targetText: string, extraCount: number) => string;
  defaultModel: string;
  toolbarOnTooltip: (targetText: string, extraCount: number) => string;
  toolbarOffTooltip: (targetText: string, extraCount: number) => string;
  toolbarNoTargetTooltip: string;
  toolbarWarnTooltip: string;
  toolbarConfigTooltip: string;
}

const PICKER_COPY: Record<ExtrasLocale, PickerCopy> = {
  'zh-CN': {
    badge: '协同',
    badgeTooltip: (targetText, extraCount) =>
      extraCount > 0 ? `已开启协同调度：${targetText} 等 ${extraCount + 1} 个执行器` : `已开启协同调度：${targetText}`,
    defaultModel: '默认模型',
    toolbarOnTooltip: (targetText, extraCount) =>
      extraCount > 0
        ? `协同调度已开启（→ ${targetText} 等 ${extraCount + 1} 个）· 点击关闭`
        : `协同调度已开启（→ ${targetText}）· 点击关闭`,
    toolbarOffTooltip: (targetText, extraCount) =>
      extraCount > 0
        ? `点击开启协同调度（→ ${targetText} 等 ${extraCount + 1} 个）`
        : `点击开启协同调度（→ ${targetText}）`,
    toolbarNoTargetTooltip: '尚未配置协同执行器 · 点击前往配置',
    toolbarWarnTooltip: '协同调度已开启但未配置可用执行器 · 点击前往配置',
    toolbarConfigTooltip: '配置协同调度',
  },
  en: {
    badge: 'Dispatch',
    badgeTooltip: (targetText, extraCount) =>
      extraCount > 0
        ? `Agent Dispatch enabled: ${targetText} (+${extraCount} more)`
        : `Agent Dispatch enabled: ${targetText}`,
    defaultModel: 'Default',
    toolbarOnTooltip: (targetText, extraCount) =>
      extraCount > 0
        ? `Agent Dispatch ON (→ ${targetText} +${extraCount}) · Click to turn off`
        : `Agent Dispatch ON (→ ${targetText}) · Click to turn off`,
    toolbarOffTooltip: (targetText, extraCount) =>
      extraCount > 0
        ? `Click to enable Agent Dispatch (→ ${targetText} +${extraCount})`
        : `Click to enable Agent Dispatch (→ ${targetText})`,
    toolbarNoTargetTooltip: 'No executors configured yet · Click to configure Agent Dispatch',
    toolbarWarnTooltip: 'Agent Dispatch is ON without runnable executors · Click to configure',
    toolbarConfigTooltip: 'Configure Agent Dispatch',
  },
  ja: {
    badge: '連携',
    badgeTooltip: (targetText, extraCount) =>
      extraCount > 0 ? `連携オン: ${targetText} 他${extraCount}件` : `連携オン: ${targetText}`,
    defaultModel: '既定モデル',
    toolbarOnTooltip: (targetText, extraCount) =>
      extraCount > 0
        ? `エージェント連携オン（→ ${targetText} 他${extraCount}件）· クリックでオフ`
        : `エージェント連携オン（→ ${targetText}）· クリックでオフ`,
    toolbarOffTooltip: (targetText, extraCount) =>
      extraCount > 0
        ? `クリックでエージェント連携をオン（→ ${targetText} 他${extraCount}件）`
        : `クリックでエージェント連携をオン（→ ${targetText}）`,
    toolbarNoTargetTooltip: '実行先が未設定です · クリックして連携設定を開く',
    toolbarWarnTooltip: '連携オンですが利用可能な実行先がありません · クリックして設定',
    toolbarConfigTooltip: 'エージェント連携を設定',
  },
};

function useAgentDispatchSnapshot(): AgentDispatchStoreSnapshot {
  const [snap, setSnap] = useState<AgentDispatchStoreSnapshot>(() => agentDispatchStore.getSnapshot());

  useEffect(() => {
    const off = agentDispatchStore.subscribe(() => {
      setSnap(agentDispatchStore.getSnapshot());
    });
    setSnap(agentDispatchStore.getSnapshot());
    void agentDispatchStore.load().catch(() => {});
    return off;
  }, []);

  return snap;
}

export function formatToolbarShortAlias(
  target: DispatchTargetConfig,
  agentLabels: Record<string, string>,
): string {
  const alias = target.alias.trim();
  if (alias) return alias;
  return agentLabels[target.agent] || target.agent;
}

export function formatToolbarTargetLabel(
  activeTargets: DispatchTargetConfig[],
  agentLabels: Record<string, string>,
): string {
  if (activeTargets.length === 0) return '';
  if (activeTargets.length === 1) {
    return formatToolbarShortAlias(activeTargets[0], agentLabels);
  }
  return `Auto (${activeTargets.length})`;
}

export function DispatchRouteIcon({ size = 13, className }: { size?: number; className?: string }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="m16 3 4 4-4 4" />
      <path d="M20 7H7a4 4 0 0 0-4 4v1" />
      <path d="m8 21-4-4 4-4" />
      <path d="M4 17h13a4 4 0 0 0 4-4v-1" />
    </svg>
  );
}

function ToolbarSlidersIcon({ size = 12 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <line x1="21" y1="6" x2="14" y2="6" />
      <line x1="10" y1="6" x2="3" y2="6" />
      <line x1="21" y1="12" x2="12" y2="12" />
      <line x1="8" y1="12" x2="3" y2="12" />
      <line x1="21" y1="18" x2="16" y2="18" />
      <line x1="12" y1="18" x2="3" y2="18" />
      <circle cx="12" cy="6" r="2" />
      <circle cx="10" cy="12" r="2" />
      <circle cx="14" cy="18" r="2" />
    </svg>
  );
}

export function AgentDispatchPickerBadge({
  agentId,
  selected = false,
  locale,
}: AgentDispatchPickerBadgeProps): React.ReactElement | null {
  const snap = useAgentDispatchSnapshot();
  if (!agentId) return null;

  const summary = getAgentDispatchSummary(snap.state, agentId);
  if (!summary.isActive || !summary.primaryTarget) return null;

  const loc = normalizeLocale(locale);
  const copy = PICKER_COPY[loc];
  const primaryText = formatDispatchTargetTag(summary.primaryTarget, summary.agentLabels, copy.defaultModel);
  const extraCount = Math.max(0, summary.activeTargets.length - 1);

  return (
    <span
      className={`ad-picker-badge${selected ? ' is-selected' : ''}`}
      data-kitsune-dispatch-badge={agentId}
      title={copy.badgeTooltip(primaryText, extraCount)}
    >
      <span className="ad-picker-badge-txt">{copy.badge}</span>
    </span>
  );
}

export function AgentDispatchToolbarControl({
  agentId,
  locale,
  BrandIcon,
  onOpenDispatch,
}: AgentDispatchToolbarControlProps): React.ReactElement | null {
  const snap = useAgentDispatchSnapshot();
  const [toggling, setToggling] = useState(false);

  if (!agentId) return null;

  const loc = normalizeLocale(locale);
  const copy = PICKER_COPY[loc];
  const summary = getAgentDispatchSummary(snap.state, agentId);

  const hasTargets = summary.activeTargets.length > 0;
  const primaryTarget = summary.primaryTarget;
  const isOn = summary.isActive && Boolean(primaryTarget);
  const isWarn = summary.enabled && !hasTargets;
  const extraCount = Math.max(0, summary.activeTargets.length - 1);

  const primaryTag = primaryTarget
    ? formatDispatchTargetTag(primaryTarget, summary.agentLabels, copy.defaultModel)
    : '';
  const isMultiTarget = summary.activeTargets.length > 1;
  const targetLabel = formatToolbarTargetLabel(summary.activeTargets, summary.agentLabels);

  const primaryTitle = isOn
    ? copy.toolbarOnTooltip(primaryTag, extraCount)
    : isWarn
      ? copy.toolbarWarnTooltip
      : hasTargets
        ? copy.toolbarOffTooltip(primaryTag, extraCount)
        : copy.toolbarNoTargetTooltip;

  const handlePrimaryClick = (ev: React.MouseEvent<HTMLButtonElement>) => {
    ev.stopPropagation();
    if (!hasTargets) {
      onOpenDispatch();
      return;
    }
    if (toggling) return;
    setToggling(true);
    void agentDispatchStore
      .toggleAgentEnabled(agentId)
      .catch(() => {})
      .finally(() => setToggling(false));
  };

  return (
    <div
      className={`ad-tb-pill${isOn ? ' is-on' : isWarn ? ' is-warn' : ''}${hasTargets ? ' has-cfg' : ''}`}
      data-kitsune-dispatch-toolbar={agentId}
      data-dispatch-state={isOn ? 'on' : isWarn ? 'warn' : 'off'}
    >
      <button
        type="button"
        className="ad-tb-main"
        data-kitsune-dispatch-toggle={agentId}
        aria-pressed={hasTargets ? isOn : undefined}
        title={primaryTitle}
        disabled={toggling}
        onClick={handlePrimaryClick}
      >
        {isOn && primaryTarget ? (
          <>
            <span className="ad-tb-dot is-on" aria-hidden="true" />
            {!isMultiTarget && BrandIcon ? (
              <span className="ad-tb-brand" aria-hidden="true">
                <BrandIcon brand={primaryTarget.agent} size={13} />
              </span>
            ) : (
              <DispatchRouteIcon size={13} className="ad-tb-ico" />
            )}
            <span className="ad-tb-lbl">{copy.badge}</span>
            <span className="ad-tb-sep" aria-hidden="true">·</span>
            <span className="ad-tb-target" data-dispatch-toolbar-target="">{targetLabel}</span>
          </>
        ) : isWarn ? (
          <>
            <span className="ad-tb-dot is-warn" aria-hidden="true" />
            <span className="ad-tb-lbl">{copy.badge}</span>
          </>
        ) : (
          <>
            <DispatchRouteIcon size={13} className="ad-tb-ico" />
            <span className="ad-tb-lbl">{copy.badge}</span>
          </>
        )}
      </button>

      {hasTargets && (
        <>
          <span className="ad-tb-div" aria-hidden="true" />
          <button
            type="button"
            className="ad-tb-cfg"
            data-kitsune-dispatch-config={agentId}
            title={copy.toolbarConfigTooltip}
            aria-label={copy.toolbarConfigTooltip}
            onClick={(ev) => {
              ev.stopPropagation();
              onOpenDispatch();
            }}
          >
            <ToolbarSlidersIcon size={12} />
          </button>
        </>
      )}
    </div>
  );
}
