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
import {
  PluginPackComposerQuotaPill as PluginPackComposerQuotaPillInner,
  PluginPackPickerQuotaBadge as PluginPackPickerQuotaBadgeInner,
  type PluginPackComposerQuotaPillProps,
  type PluginPackPickerQuotaBadgeProps,
} from './PluginPackQuotaHud';
import { RailUpdateBadge as RailUpdateBadgeInner, type RailUpdateBadgeProps } from './RailUpdateBadge';
import { SystemExtras as SystemExtrasInner, type SystemExtrasProps } from './SystemExtras';
import {
  HomeUsageHeatmap as HomeUsageHeatmapInner,
  type HomeUsageHeatmapProps,
  type TrafficWsClient,
} from './HomeUsageHeatmap';

interface BoundaryProps {
  silent?: boolean;
  fallback?: React.ReactNode | ((error: Error, reset: () => void) => React.ReactNode);
  onError?: (error: Error, info: React.ErrorInfo) => void;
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

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    if (this.props.onError) {
      try {
        this.props.onError(error, info);
      } catch {
        // ignore callback error
      }
    } else if (!this.props.silent) {
      console.error('[kitsune-extras] render error:', error, info.componentStack);
    }
  }

  render(): React.ReactNode {
    if (this.state.error) {
      const reset = () => this.setState({ error: null });
      if (typeof this.props.fallback === 'function') {
        return this.props.fallback(this.state.error, reset);
      }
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

export function PluginPackComposerQuotaPill(
  props: PluginPackComposerQuotaPillProps,
): React.ReactElement {
  return (
    <ExtrasErrorBoundary silent>
      <PluginPackComposerQuotaPillInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export function PluginPackPickerQuotaBadge(
  props: PluginPackPickerQuotaBadgeProps,
): React.ReactElement {
  return (
    <ExtrasErrorBoundary silent>
      <PluginPackPickerQuotaBadgeInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export function PluginPackPanelModalHost(props: PluginPackPanelModalHostProps): React.ReactElement {
  return (
    <ExtrasErrorBoundary
      onError={(error, info) => {
        console.error('[kitsune-extras] PluginPackPanelModalHost crashed:', error, info.componentStack);
        props.toast?.(`Plugin panel error: ${error.message}`, false);
      }}
      fallback={(error, reset) => (
        <div
          className="kx-pp-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Plugin panel error"
          onMouseDown={(ev) => {
            if (ev.target === ev.currentTarget) {
              closePluginPanelModal();
              reset();
            }
          }}
        >
          <div className="kx-pp-modal kx-pp-modal-crash">
            <div className="kx-pp-center-state">
              <div className="kx-pp-center-title">Plugin Panel Render Error</div>
              <div className="kx-pp-center-err">{error.message}</div>
              <div className="kx-pp-ft-acts">
                <button
                  type="button"
                  className="kx-btn kx-btn-sm kx-btn-secondary"
                  onClick={reset}
                >
                  Retry
                </button>
                <button
                  type="button"
                  className="kx-btn kx-btn-sm kx-btn-primary"
                  onClick={() => {
                    closePluginPanelModal();
                    reset();
                  }}
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    >
      <PluginPackPanelModalHostInner {...props} />
    </ExtrasErrorBoundary>
  );
}

export function HomeUsageHeatmap(props: HomeUsageHeatmapProps): React.ReactElement {
  return (
    <ExtrasErrorBoundary silent>
      <HomeUsageHeatmapInner {...props} />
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
  HomeUsageHeatmapProps,
  ModelShareCardActionProps,
  ModelShareHubActionProps,
  ModelShareModalProps,
  ModelShareSectionProps,
  NativeBrandIconComponent,
  NativeBrandIconProps,
  NativeMarkdownProps,
  PluginPackCardActionProps,
  PluginPackComposerQuotaPillProps,
  PluginPackDrawerSectionProps,
  PluginPackModelsSectionProps,
  PluginPackPanelModalHostProps,
  PluginPackPickerQuotaBadgeProps,
  PluginPanelModalTab,
  RailUpdateBadgeProps,
  SystemExtrasProps,
  TrafficWsClient,
};
