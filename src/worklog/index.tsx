/**
 * Public entry point for the Kitsune Work Log (工作日志) renderer bundle.
 * Compiled to `vendor/renderer/assets/worklog-ui.js` (ESM) against Kitsune's single React 19 vendor runtime.
 */

import React, { useEffect } from 'react';
import { WorklogSidebarView } from './components/WorklogSidebar';
import { WorklogStageView } from './components/WorklogStage';
import { worklogStore } from './store';

export interface WorklogHostProps {
  locale?: string;
  theme?: string;
  Markdown?: React.ComponentType<{ text: string; className?: string; dense?: boolean }>;
  workspaces?: Array<{ path: string; name?: string; exists?: boolean }>;
  activeWorkspace?: string | null;
  sessions?: Array<{
    sessionKey: string;
    runState?: string;
    workdir?: string;
    title?: string;
    updatedAt?: string;
  }>;
  pickFolder?: (defaultPath?: string) => Promise<string | null>;
  onOpenSession?: (sessionKey: string) => void;
}

class WorklogErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  render(): React.ReactNode {
    if (this.state.error) {
      return (
        <div className="wl-error-boundary">
          <div className="wl-error-boundary-title">Work Log UI Error</div>
          <div className="wl-error-boundary-msg">{this.state.error.message}</div>
          <button
            type="button"
            className="wl-btn wl-btn-secondary wl-btn-sm"
            onClick={() => this.setState({ error: null })}
          >
            Reload
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function useSyncHostProps(props: WorklogHostProps): void {
  useEffect(() => {
    worklogStore.syncHostProps({
      locale: props.locale,
      theme: props.theme,
      workspaces: props.workspaces,
      activeWorkspace: props.activeWorkspace,
      sessions: props.sessions,
    });
  }, [props.locale, props.theme, props.workspaces, props.activeWorkspace, props.sessions]);
}

export function WorklogSidebar(props: WorklogHostProps): React.ReactElement {
  useSyncHostProps(props);
  return (
    <WorklogErrorBoundary>
      <WorklogSidebarView pickFolder={props.pickFolder} />
    </WorklogErrorBoundary>
  );
}

export function WorklogStage(props: WorklogHostProps): React.ReactElement {
  useSyncHostProps(props);
  return (
    <WorklogErrorBoundary>
      <WorklogStageView
        Markdown={props.Markdown}
        pickFolder={props.pickFolder}
        onOpenSession={props.onOpenSession}
      />
    </WorklogErrorBoundary>
  );
}
