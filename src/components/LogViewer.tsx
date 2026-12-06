import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { BackendLogDelta } from '../../electron/preload';
import { jay, safe } from '@/lib/bridge';

export interface LogViewerProps {
  open: boolean;
  onClose: () => void;
}

const POLL_MS = 4000;
const STICKY_THRESHOLD_PX = 28;

function isNearBottom(el: HTMLDivElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= STICKY_THRESHOLD_PX;
}

/**
 * 后端 stdout 尾部。等宽字体、贴底自动滚动、Esc 关闭。
 * 轮询完全收口在组件内部，使用 `jay.getBackendLogDelta(sinceSeq)` 游标增量检测：
 * 无新日志时不触发任何 setState 或重渲染。
 */
export const LogViewer = memo(function LogViewer({ open, onClose }: LogViewerProps) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const seqRef = useRef(-1);
  const inFlightRef = useRef(false);
  const sessionRef = useRef(0);
  const stickToBottomRef = useRef(true);
  const copiedTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;

  const [lines, setLines] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const clearCopiedTimer = useCallback(() => {
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearCopiedTimer();
    };
  }, [clearCopiedTimer]);

  const fetchLog = useCallback(async (manual: boolean) => {
    if (!openRef.current || inFlightRef.current) return;
    inFlightRef.current = true;
    const mySession = sessionRef.current;
    const sinceSeq = manual ? -1 : seqRef.current;
    const showSpinner = manual || seqRef.current < 0;
    if (showSpinner) setLoading(true);
    try {
      const result = await safe(
        'getBackendLogDelta',
        () => jay.getBackendLogDelta(sinceSeq),
        null as BackendLogDelta | string[] | null,
      );
      if (!mountedRef.current || !openRef.current || sessionRef.current !== mySession) return;
      if (result.error || !result.data) {
        setError(result.error ?? '读取后端日志失败');
        return;
      }
      setError((prev) => (prev === null ? prev : null));
      if (Array.isArray(result.data)) {
        setLines(result.data);
      } else {
        seqRef.current = result.data.seq;
        if (result.data.changed) {
          setLines(result.data.lines);
        }
      }
    } finally {
      if (sessionRef.current === mySession) {
        inFlightRef.current = false;
        if (mountedRef.current && showSpinner) {
          setLoading(false);
        }
      }
    }
  }, []);

  useEffect(() => {
    if (!open) {
      sessionRef.current += 1;
      inFlightRef.current = false;
      setLoading(false);
      clearCopiedTimer();
      setCopied(false);
      return;
    }

    sessionRef.current += 1;
    inFlightRef.current = false;
    seqRef.current = -1;
    stickToBottomRef.current = true;
    setError(null);
    void fetchLog(false);

    const timer = window.setInterval(() => {
      void fetchLog(false);
    }, POLL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [open, fetchLog, clearCopiedTimer]);

  useEffect(() => {
    if (!open) return;
    const el = boxRef.current;
    if (el && stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [lines, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const handleScroll = useCallback(() => {
    const el = boxRef.current;
    if (!el) return;
    stickToBottomRef.current = isNearBottom(el);
  }, []);

  const handleRefresh = useCallback(() => {
    void fetchLog(true);
  }, [fetchLog]);

  if (!open) return null;

  const copy = () => {
    try {
      void navigator.clipboard.writeText(lines.join('\n')).then(
        () => {
          if (!mountedRef.current) return;
          setCopied(true);
          clearCopiedTimer();
          copiedTimerRef.current = window.setTimeout(() => {
            copiedTimerRef.current = null;
            if (mountedRef.current) setCopied(false);
          }, 1500);
        },
        () => {
          if (mountedRef.current) setCopied(false);
        },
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
            <button type="button" className="btn btn--ghost" onClick={handleRefresh} disabled={loading}>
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
        <div className="logbox mono" ref={boxRef} onScroll={handleScroll}>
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
});
