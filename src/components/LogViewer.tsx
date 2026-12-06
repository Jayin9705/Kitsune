import { useEffect, useRef, useState } from 'react';

export interface LogViewerProps {
  open: boolean;
  lines: string[];
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onClose: () => void;
}

/**
 * 后端 stdout 尾部。等宽字体、自动滚到底；Esc 关闭。
 * 数据来自 `jay.getBackendLog()`（主进程 ring buffer，不是后端 HTTP 接口）。
 */
export function LogViewer({ open, lines, loading, error, onRefresh, onClose }: LogViewerProps) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    const el = boxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const copy = () => {
    try {
      void navigator.clipboard.writeText(lines.join('\n')).then(
        () => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        },
        () => setCopied(false),
      );
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="后端日志">
      <div className="modal__backdrop" onClick={onClose} />
      <div className="modal__panel">
        <header className="modal__head">
          <h2 className="modal__title">🧾 后端日志 · stdout 尾部</h2>
          <span className="modal__meta mono">{lines.length} 行</span>
          <div className="modal__actions">
            <button type="button" className="btn btn--ghost" onClick={onRefresh} disabled={loading}>
              {loading ? '刷新中…' : '刷新'}
            </button>
            <button type="button" className="btn btn--ghost" onClick={copy}>
              {copied ? '已复制' : '复制全部'}
            </button>
            <button type="button" className="btn" onClick={onClose}>
              关闭
            </button>
          </div>
        </header>
        {error ? <p className="note note--err">⚠ {error}</p> : null}
        <div className="logbox mono" ref={boxRef}>
          {lines.length === 0 ? (
            <p className="empty">{loading ? '读取中…' : '还没有输出（后端可能尚未启动）。'}</p>
          ) : (
            lines.map((line, i) => (
              <div className="logbox__line" key={i}>
                <span className="logbox__no">{String(i + 1).padStart(4, '0')}</span>
                <span className="logbox__text">{line}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
