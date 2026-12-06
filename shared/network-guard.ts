/**
 * Local-only allowlist network guard for the Electron shell.
 *
 * The application renderer is restricted to local resources and loopback
 * endpoints (`127.0.0.1`, `localhost`, `[::1]`). External link opening is
 * strictly restricted to `http:` and `https:` URLs.
 */

const LOCAL_ONLY_SCHEMES = new Set([
  'file:',
  'data:',
  'blob:',
  'devtools:',
  'chrome-extension:',
  'about:',
  'jay-media:',
]);

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const LOOPBACK_NETWORK_SCHEMES = new Set(['http:', 'https:', 'ws:', 'wss:']);

const WEBVIEW_SCHEMES = new Set(['http:', 'https:', 'ws:', 'wss:', 'about:', 'data:', 'blob:']);

function parseUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed);
  } catch {
    return null;
  }
}

/**
 * Strict local-only allowlist for the main application session (`session.defaultSession`).
 * Allows only local schemes (`file:`, `data:`, `blob:`, `devtools:`, `chrome-extension:`,
 * `about:`, `jay-media:`) and loopback HTTP/WS traffic (`127.0.0.1`, `localhost`, `[::1]`).
 */
export function isLocalAppRequestAllowed(raw: unknown): boolean {
  const url = parseUrl(raw);
  if (!url) return false;

  if (LOCAL_ONLY_SCHEMES.has(url.protocol)) {
    return true;
  }

  if (LOOPBACK_NETWORK_SCHEMES.has(url.protocol)) {
    const host = url.hostname.toLowerCase().replace(/\.+$/, '');
    return LOOPBACK_HOSTS.has(host);
  }

  return false;
}

/**
 * Scheme allowlist for embedded webview sessions (`persist:jay-browser`).
 */
export function isWebviewRequestAllowed(raw: unknown): boolean {
  const url = parseUrl(raw);
  if (!url) return false;
  return WEBVIEW_SCHEMES.has(url.protocol);
}

/**
 * Allows only `http:` and `https:` URLs with a valid hostname for external opening.
 */
export function canOpenExternal(raw: unknown): boolean {
  const url = parseUrl(raw);
  if (!url) return false;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  return Boolean(url.hostname);
}
