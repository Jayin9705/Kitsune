import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/** 顶层错误边界：捕获未处理的渲染异常，避免白屏并提供一键重载恢复。 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ui] uncaught render error:', error, info.componentStack);
  }

  private handleReload = (): void => {
    try {
      window.location.reload();
    } catch {
      this.setState({ error: null });
    }
  };

  private handleReset = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="error-boundary" role="alert">
        <section className="card error-boundary__card">
          <header className="card__head">
            <div className="card__heading">
              <h2 className="card__title">⚠ 界面渲染异常</h2>
              <p className="card__sub">检测到未捕获的前端渲染错误，已阻止白屏崩溃。</p>
            </div>
          </header>
          <div className="card__body stack">
            <pre className="codeblock mono">{error.stack || error.message || String(error)}</pre>
            <div className="fieldrow">
              <button type="button" className="btn" onClick={this.handleReload}>
                ⟳ 重新加载界面
              </button>
              <button type="button" className="btn btn--ghost" onClick={this.handleReset}>
                尝试恢复
              </button>
            </div>
          </div>
        </section>
      </div>
    );
  }
}
