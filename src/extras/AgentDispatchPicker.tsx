/**
 * Composer Agent/Model Picker Popover (`#cascade-portal`) integrations for Agent Dispatch:
 *   1. `AgentDispatchPickerBadge` — Compact green pill (`协同`) in left agent list row when ON with >=1 target.
 *   2. `AgentDispatchPickerBar`   — Compact single-row status footer + 1-click config shortcut below model list.
 */

import React, { useEffect, useState } from 'react';
import { normalizeLocale, type ExtrasLocale } from './api';
import {
  agentDispatchStore,
  formatDispatchTargetTag,
  getAgentDispatchSummary,
  type AgentDispatchStoreSnapshot,
} from './agentDispatchStore';

export interface AgentDispatchPickerBadgeProps {
  agentId: string;
  selected?: boolean;
  locale?: string;
}

export interface AgentDispatchPickerBarProps {
  agentId: string;
  locale?: string;
  onConfigure: () => void;
}

interface PickerCopy {
  badge: string;
  badgeTooltip: (targetText: string, extraCount: number) => string;
  barOff: string;
  barOn: string;
  barNoTargets: string;
  defaultModel: string;
  btnGoConfig: string;
  btnConfig: string;
}

const PICKER_COPY: Record<ExtrasLocale, PickerCopy> = {
  'zh-CN': {
    badge: '协同',
    badgeTooltip: (targetText, extraCount) =>
      extraCount > 0 ? `已开启协同调度：${targetText} 等 ${extraCount + 1} 个执行器` : `已开启协同调度：${targetText}`,
    barOff: '协同调度 · 未开启',
    barOn: '协同调度 · 已开启',
    barNoTargets: '未配置执行器',
    defaultModel: '默认模型',
    btnGoConfig: '去配置 →',
    btnConfig: '配置 →',
  },
  en: {
    badge: 'Dispatch',
    badgeTooltip: (targetText, extraCount) =>
      extraCount > 0
        ? `Agent Dispatch enabled: ${targetText} (+${extraCount} more)`
        : `Agent Dispatch enabled: ${targetText}`,
    barOff: 'Dispatch · Off',
    barOn: 'Dispatch · On',
    barNoTargets: 'No targets yet',
    defaultModel: 'Default',
    btnGoConfig: 'Configure →',
    btnConfig: 'Config →',
  },
  ja: {
    badge: '連携',
    badgeTooltip: (targetText, extraCount) =>
      extraCount > 0 ? `連携オン: ${targetText} 他${extraCount}件` : `連携オン: ${targetText}`,
    barOff: '連携 · オフ',
    barOn: '連携 · オン',
    barNoTargets: '実行先なし',
    defaultModel: '既定モデル',
    btnGoConfig: '設定 →',
    btnConfig: '設定 →',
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

export function DispatchRouteIcon({ size = 13, className }: { size?: number; className?: string }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <circle cx="12" cy="5" r="2.75" />
      <circle cx="5.5" cy="18.5" r="2.5" />
      <circle cx="18.5" cy="18.5" r="2.5" />
      <path d="M12 7.75V12M5.5 16v-1.75A2.25 2.25 0 0 1 7.75 12h8.5a2.25 2.25 0 0 1 2.25 2.25V16" />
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

export function AgentDispatchPickerBar({
  agentId,
  locale,
  onConfigure,
}: AgentDispatchPickerBarProps): React.ReactElement | null {
  const snap = useAgentDispatchSnapshot();
  if (!agentId) return null;

  const loc = normalizeLocale(locale);
  const copy = PICKER_COPY[loc];
  const summary = getAgentDispatchSummary(snap.state, agentId);

  const isEnabled = summary.enabled;
  const primaryTarget = summary.primaryTarget;
  const extraCount = Math.max(0, summary.activeTargets.length - 1);
  const primaryTag = primaryTarget
    ? formatDispatchTargetTag(primaryTarget, summary.agentLabels, copy.defaultModel)
    : '';

  return (
    <div
      className={`ad-picker-bar${summary.isActive ? ' is-active' : isEnabled ? ' is-warn' : ''}`}
      data-kitsune-dispatch-bar={agentId}
      data-dispatch-enabled={isEnabled ? '1' : '0'}
    >
      <div className="ad-picker-bar-l">
        {summary.isActive ? (
          <span className="ad-picker-bar-dot is-on" aria-hidden="true" />
        ) : isEnabled ? (
          <span className="ad-picker-bar-dot is-warn" aria-hidden="true" />
        ) : (
          <DispatchRouteIcon size={13} className="ad-picker-bar-ico" />
        )}

        <span className="ad-picker-bar-status">
          {isEnabled ? copy.barOn : copy.barOff}
        </span>

        {isEnabled && primaryTag ? (
          <span
            className="ad-picker-bar-target"
            title={extraCount > 0 ? `${primaryTag} (+${extraCount})` : primaryTag}
          >
            <span className="ad-picker-bar-arrow" aria-hidden="true">→</span>
            <span className="ad-picker-bar-target-txt">{primaryTag}</span>
            {extraCount > 0 && <span className="ad-picker-bar-more">+{extraCount}</span>}
          </span>
        ) : isEnabled ? (
          <span className="ad-picker-bar-empty">{copy.barNoTargets}</span>
        ) : null}
      </div>

      <button
        type="button"
        className="ad-picker-bar-btn"
        data-kitsune-dispatch-configure={agentId}
        onClick={(ev) => {
          ev.stopPropagation();
          onConfigure();
        }}
      >
        {summary.isActive ? copy.btnConfig : copy.btnGoConfig}
      </button>
    </div>
  );
}
