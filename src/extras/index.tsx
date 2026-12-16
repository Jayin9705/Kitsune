/**
 * Public entry point for Kitsune UI extras (`vendor/renderer/assets/kitsune-extras-ui.js`).
 * Exports `RailUpdateBadge`, `SystemExtras`, `ModelShareCardAction`, `ModelShareHubAction`,
 * `ModelShareModal`, `ModelShareSection`, `AgentDispatchStage`, `AgentDispatchPickerBadge`,
 * `AgentDispatchToolbarControl`, and `AgentDispatchResultCard` wrapped in safe React error boundaries.
 */

import React from 'react';
import {
  AgentDispatchPickerBadge as AgentDispatchPickerBadgeInner,
  AgentDispatchToolbarControl as AgentDispatchToolbarControlInner,
  type AgentDispatchPickerBadgeProps,
  type AgentDispatchToolbarControlProps,
  type NativeBrandIconComponent,
  type NativeBrandIconProps,
} from './AgentDispatchPicker';
import {
  AgentDispatchStage as AgentDispatchStageInner,
  type AgentDispatchStageProps,
} from './AgentDispatchStage';
import {
  AgentDispatchLiveBanner as AgentDispatchLiveBannerInner,
  type AgentDispatchLiveBannerProps,
} from './AgentDispatchLiveBanner';
import {
  AgentDispatchResultCard as AgentDispatchResultCardInner,
  type AgentDispatchResultCardProps,
  type NativeMarkdownProps,
} from './AgentDispatchResultCard';
import {
  ModelShareCardAction as ModelShareCardActionInner,
  ModelShareHubAction as ModelShareHubActionInner,
  ModelShareModal as ModelShareModalInner,
  ModelShareSection as ModelShareSectionInner,
  type ModelShareCardActionProps,
  type ModelShareHubActionProps,
  type ModelShareModalProps,
  type ModelShareSectionProps,
} from './ModelShareModal';
import {
  PluginPackCardAction as PluginPackCardActionInner,
  PluginPackDrawerSection as PluginPackDrawerSectionInner,
  PluginPackModelsSection as PluginPackModelsSectionInner,
  PluginPackPanelModalHost as PluginPackPanelModalHostInner,
  openPluginPanelModal,
  closePluginPanelModal,
  type PluginPackCardActionProps,
  type PluginPackDrawerSectionProps,
  type PluginPackModelsSectionProps,
  type PluginPackPanelModalHostProps,
  type PluginPanelModalTab,
} from './PluginPackPanel';
import { RailUpdateBadge as RailUpdateBadgeInner, type RailUpdateBadgeProps } from './RailUpdateBadge';
import { SystemExtras as SystemExtrasInner, type SystemExtrasProps } from './SystemExtras';

interface BoundaryProps {
  silent?: boolean;
  fallback?: React.ReactNode;
  children: React.ReactNode;
}

interface BoundaryState {
  error: Error | null;
}

class ExtrasErrorBoundary extends React.Component<BoundaryProps, BoundaryState> {
  constructor(props: BoundaryProps) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  render(): React.ReactNode {
    if (this.state.error) {
      if (this.props.fallback !== undefined) return this.props.fallback;
      if (this.props.silent) return null;
      return (
        <div className="kx-card kx-error-fallback" role="alert">
          <div className="kx-row">
            <div className="kx-row-copy">
              <div className="kx-row-title">Kitsune Settings Module Error</div>
              <div className="kx-row-sub">{this.state.error.message}</div>
            </div>
            <button
              type="button"
              className="kx-btn kx-btn-sm kx-btn-secondary"
              onClick={() => this.setState({ error: null })}
            >
              Retry
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function RailUpdateBadge(props: RailUpdateBadgeProps): React.ReactElement {
  return (
    <ExtrasErrorBoundary silent>
      <RailUpdateBadgeInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export function SystemExtras(props: SystemExtrasProps): React.ReactElement {
  return (
    <ExtrasErrorBoundary>
      <SystemExtrasInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export function ModelShareCardAction(props: ModelShareCardActionProps): React.ReactElement {
  return (
    <ExtrasErrorBoundary silent>
      <ModelShareCardActionInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export function ModelShareHubAction(props: ModelShareHubActionProps): React.ReactElement {
  return (
    <ExtrasErrorBoundary silent>
      <ModelShareHubActionInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export function ModelShareModal(props: ModelShareModalProps): React.ReactElement {
  return (
    <ExtrasErrorBoundary silent>
      <ModelShareModalInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export function ModelShareSection(props: ModelShareSectionProps): React.ReactElement {
  return (
    <ExtrasErrorBoundary>
      <ModelShareSectionInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export function AgentDispatchStage(props: AgentDispatchStageProps): React.ReactElement {
  return (
    <ExtrasErrorBoundary>
      <AgentDispatchStageInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export function AgentDispatchPickerBadge(props: AgentDispatchPickerBadgeProps): React.ReactElement {
  return (
    <ExtrasErrorBoundary silent>
      <AgentDispatchPickerBadgeInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export function AgentDispatchToolbarControl(props: AgentDispatchToolbarControlProps): React.ReactElement {
  return (
    <ExtrasErrorBoundary silent>
      <AgentDispatchToolbarControlInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export function AgentDispatchResultCard(props: AgentDispatchResultCardProps): React.ReactElement {
  return (
    <ExtrasErrorBoundary silent fallback={props.fallback}>
      <AgentDispatchResultCardInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export function AgentDispatchLiveBanner(props: AgentDispatchLiveBannerProps): React.ReactElement {
  return (
    <ExtrasErrorBoundary silent>
      <AgentDispatchLiveBannerInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export function PluginPackCardAction(props: PluginPackCardActionProps): React.ReactElement {
  return (
    <ExtrasErrorBoundary silent>
      <PluginPackCardActionInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export function PluginPackDrawerSection(props: PluginPackDrawerSectionProps): React.ReactElement {
  return (
    <ExtrasErrorBoundary silent>
      <PluginPackDrawerSectionInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export function PluginPackModelsSection(props: PluginPackModelsSectionProps): React.ReactElement {
  return (
    <ExtrasErrorBoundary silent>
      <PluginPackModelsSectionInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export function PluginPackPanelModalHost(props: PluginPackPanelModalHostProps): React.ReactElement {
  return (
    <ExtrasErrorBoundary silent>
      <PluginPackPanelModalHostInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export { openPluginPanelModal, closePluginPanelModal };

export type {
  AgentDispatchLiveBannerProps,
  AgentDispatchPickerBadgeProps,
  AgentDispatchResultCardProps,
  AgentDispatchStageProps,
  AgentDispatchToolbarControlProps,
  ModelShareCardActionProps,
  ModelShareHubActionProps,
  ModelShareModalProps,
  ModelShareSectionProps,
  NativeBrandIconComponent,
  NativeBrandIconProps,
  NativeMarkdownProps,
  PluginPackCardActionProps,
  PluginPackDrawerSectionProps,
  PluginPackModelsSectionProps,
  PluginPackPanelModalHostProps,
  PluginPanelModalTab,
  RailUpdateBadgeProps,
  SystemExtrasProps,
};
