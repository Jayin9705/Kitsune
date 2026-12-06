/** 纯展示层格式化工具，无 React / 无副作用。 */

const pad = (n: number): string => String(n).padStart(2, '0');

/** 字节 → 人类可读（1024 进制）。 */
export function fmtBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

export function toDate(input: string | number | null | undefined): Date | null {
  if (input === null || input === undefined || input === '') return null;
  const date = new Date(input);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** ISO / epoch → `YYYY-MM-DD HH:mm:ss`（本地时区）。无法解析时原样返回。 */
export function fmtTime(input: string | number | null | undefined): string {
  const date = toDate(input);
  if (!date) return input === null || input === undefined || input === '' ? '—' : String(input);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

/** 只要时分秒。 */
export function fmtClock(input: string | number | null | undefined): string {
  const date = toDate(input);
  if (!date) return '—';
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 后端 uptime：`HH:MM:SS`，超过一天带 `Nd` 前缀。 */
export function fmtUptime(startedAt: number | null | undefined, now: number = Date.now()): string {
  if (!startedAt || !Number.isFinite(startedAt)) return '—';
  const seconds = Math.floor((now - startedAt) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const days = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const clock = `${pad(h)}:${pad(m)}:${pad(s)}`;
  return days > 0 ? `${days}d ${clock}` : clock;
}

/** 相对时间：刚刚 / 3 分钟前 / 5 小时前 / 2 天前。 */
export function fmtRelative(input: string | number | null | undefined, now: number = Date.now()): string {
  const date = toDate(input);
  if (!date) return '—';
  const diff = Math.floor((now - date.getTime()) / 1000);
  if (diff < 0) return fmtTime(input);
  if (diff < 10) return '刚刚';
  if (diff < 60) return `${diff} 秒前`;
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)} 天前`;
  return fmtTime(input);
}

/** token 掩码：`ab12…89ef (32)`，永不整串上屏。 */
export function maskToken(token: string | null | undefined, keep = 4): string {
  if (!token) return '—';
  if (token.length <= keep * 2) return '•'.repeat(Math.max(6, token.length));
  return `${token.slice(0, keep)}…${token.slice(-keep)} (${token.length})`;
}

export function fmtNum(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US');
}

/** null/undefined/'' → `—`。 */
export function dash(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  return String(value);
}

const PHASE_LABELS: Record<string, string> = {
  starting: '启动中',
  ready: '就绪',
  error: '出错',
  stopped: '已停止',
  restarting: '重启中',
};

export function phaseLabel(phase: string | null | undefined): string {
  if (!phase) return '未知';
  return PHASE_LABELS[phase] ?? String(phase);
}

/** 短 sha256：`a1b2c3d4…`。 */
export function shortHash(hash: string | null | undefined, keep = 12): string {
  if (!hash) return '—';
  return hash.length <= keep ? hash : `${hash.slice(0, keep)}…`;
}
