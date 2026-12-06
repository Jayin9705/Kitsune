/**
 * Local-only allowlist network guard for the Electron shell.
 *
 * The application renderer is restricted to local resources and loopback
 * endpoints (`127.0.0.1`, `localhost`, `[::1]`). Embedded webviews are
 * restricted to remote `http:` / `https:` origins (blocking loopback/local
 * hosts and `data:` / `blob:` navigations). External link opening is
 * strictly restricted to `http:` and `https:` URLs.
 */

const LOCAL_OPAQUE_SCHEMES = new Set([
  'data:',
  'about:',
  'devtools:',
  'chrome-extension:',
  'jay-media:',
]);

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const LOOPBACK_NETWORK_SCHEMES = new Set(['http:', 'https:', 'ws:', 'wss:']);

const ASCII_SCHEME_RE = /^[a-z][a-z0-9+.-]*$/;
const SIMPLE_AUTHORITY_RE = /^[a-z0-9._-]+(?::\d{1,5})?$/i;
const IPV4_LOOPBACK_RE = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const IPV6_MAPPED_LOCAL_RE = /^::ffff:(?:7f[0-9a-f]{2}:[0-9a-f]{1,4}|0:0)$/;

function fastTrim(raw: string): string {
  const len = raw.length;
  if (len === 0) return '';
  if (raw.charCodeAt(0) > 32 && raw.charCodeAt(len - 1) > 32) return raw;
  return raw.trim();
}

function parseUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string') return null;
  const trimmed = fastTrim(raw);
  if (!trimmed) return null;
  try {
    return new URL(trimmed);
  } catch {
    return null;
  }
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, '');
  return LOOPBACK_HOSTS.has(host);
}

function isLoopbackOrLocalHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.+$/, '');
  if (!normalized) return true;
  const bare =
    normalized.startsWith('[') && normalized.endsWith(']')
      ? normalized.slice(1, -1)
      : normalized;
  if (
    bare === 'localhost' ||
    bare.endsWith('.localhost') ||
    bare === '127.0.0.1' ||
    bare === '0.0.0.0' ||
    bare === '::1' ||
    bare === '::' ||
    bare === '0:0:0:0:0:0:0:1' ||
    bare === '0:0:0:0:0:0:0:0'
  ) {
    return true;
  }
  if (IPV4_LOOPBACK_RE.test(bare)) return true;
  if (IPV6_MAPPED_LOCAL_RE.test(bare)) return true;
  return false;
}

/**
 * Allows `file:` URLs only for the local filesystem (empty host or `localhost`)
 * and blocks Windows UNC/SMB paths (`file://host/...`, `file:////host/...`, `file://\\host\...`).
 */
function isLocalFileUrl(url: URL): boolean {
  if (url.protocol !== 'file:') return false;
  const host = url.hostname.toLowerCase();
  if (host !== '' && host !== 'localhost') return false;
  if (url.pathname.startsWith('//')) return false;
  return true;
}

/**
 * Allows `blob:` URLs only when their inner origin is `null`, a local `file:` URL,
 * or a loopback `http:` / `https:` URL.
 */
function isAllowedBlobInner(inner: string): boolean {
  if (!inner) return false;
  if (inner === 'null' || inner.startsWith('null/')) {
    return !/[\r\n\t]/.test(inner);
  }
  const innerUrl = parseUrl(inner);
  if (!innerUrl) return false;
  if (innerUrl.protocol === 'file:') return isLocalFileUrl(innerUrl);
  if (innerUrl.protocol === 'http:' || innerUrl.protocol === 'https:') {
    return isLoopbackHost(innerUrl.hostname);
  }
  return false;
}

/**
 * Fast syntax check for authority-bearing local schemes (`devtools://`, `chrome-extension://`,
 * `jay-media://`) to avoid constructing `new URL()` on the hot path while preserving exact parity.
 */
function hasSimpleAuthority(trimmed: string, afterColon: number): boolean {
  if (trimmed.charCodeAt(afterColon) !== 47 || trimmed.charCodeAt(afterColon + 1) !== 47) {
    return false;
  }
  const hostStart = afterColon + 2;
  let hostEnd = trimmed.length;
  for (let i = hostStart; i < trimmed.length; i += 1) {
    const ch = trimmed.charCodeAt(i);
    if (ch === 47 || ch === 63 || ch === 35) {
      hostEnd = i;
      break;
    }
    if (ch <= 31 || ch === 127) return false;
  }
  if (hostEnd <= hostStart) return false;
  return SIMPLE_AUTHORITY_RE.test(trimmed.slice(hostStart, hostEnd));
}

function checkParsedLocalUrl(url: URL): boolean {
  const proto = url.protocol;
  if (LOCAL_OPAQUE_SCHEMES.has(proto)) return true;
  if (proto === 'file:') return isLocalFileUrl(url);
  if (proto === 'blob:') return isAllowedBlobInner(url.pathname);
  if (LOOPBACK_NETWORK_SCHEMES.has(proto)) return isLoopbackHost(url.hostname);
  return false;
}

/**
 * Strict local-only allowlist for the main application session (`session.defaultSession`).
 * Allows only local opaque schemes (`data:`, `about:`, `devtools:`, `chrome-extension:`,
 * `jay-media:`), local non-UNC `file:` URLs, local/loopback/opaque `blob:` URLs, and
 * loopback HTTP/WS traffic (`127.0.0.1`, `localhost`, `[::1]`).
 */
export function isLocalAppRequestAllowed(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = fastTrim(raw);
  if (!trimmed) return false;

  const colon = trimmed.indexOf(':');
  if (colon <= 0) return false;

  if (colon <= 16) {
    const scheme = trimmed.slice(0, colon).toLowerCase();
    if (scheme === 'data' || scheme === 'about') {
      // Non-authority `data:` / `about:` URLs always parse cleanly; avoid `new URL()` on large data URIs.
      if (trimmed.charCodeAt(colon + 1) !== 47 || trimmed.charCodeAt(colon + 2) !== 47) {
        return true;
      }
      const url = parseUrl(trimmed);
      return url !== null && checkParsedLocalUrl(url);
    }
    if (scheme === 'devtools' || scheme === 'chrome-extension' || scheme === 'jay-media') {
      if (hasSimpleAuthority(trimmed, colon + 1)) return true;
      const url = parseUrl(trimmed);
      return url !== null && checkParsedLocalUrl(url);
    }
    if (scheme === 'blob') {
      const rest = trimmed.slice(colon + 1);
      if (rest.charCodeAt(0) !== 47 || rest.charCodeAt(1) !== 47) {
        if (!/[\r\n\t]/.test(rest)) return isAllowedBlobInner(rest);
      }
      const url = parseUrl(trimmed);
      return url !== null && checkParsedLocalUrl(url);
    }
    if (
      scheme !== 'file' &&
      scheme !== 'http' &&
      scheme !== 'https' &&
      scheme !== 'ws' &&
      scheme !== 'wss' &&
      ASCII_SCHEME_RE.test(scheme)
    ) {
      return false;
    }
  }

  const url = parseUrl(trimmed);
  if (!url) return false;
  return checkParsedLocalUrl(url);
}

/**
 * Strict allowlist for embedded webview sessions (`persist:jay-browser`).
 * Permits only `http:` and `https:` URLs targeting non-loopback / non-local hosts,
 * blocking `data:` / `blob:` navigations and SSRF/CSRF access to the local backend.
 */
export function isWebviewRequestAllowed(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = fastTrim(raw);
  if (!trimmed) return false;

  const colon = trimmed.indexOf(':');
  if (colon <= 0) return false;
  if (colon <= 16) {
    const scheme = trimmed.slice(0, colon).toLowerCase();
    if (scheme !== 'http' && scheme !== 'https' && ASCII_SCHEME_RE.test(scheme)) {
      return false;
    }
  }

  const url = parseUrl(trimmed);
  if (!url) return false;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (!url.hostname) return false;
  return !isLoopbackOrLocalHost(url.hostname);
}

/**
 * Allows only `http:` and `https:` URLs with a valid hostname for external opening.
 */
export function canOpenExternal(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  if (/[\r\n\0]/.test(raw)) return false;
  const trimmed = fastTrim(raw);
  if (!trimmed) return false;

  const colon = trimmed.indexOf(':');
  if (colon <= 0) return false;
  if (colon <= 16) {
    const scheme = trimmed.slice(0, colon).toLowerCase();
    if (scheme !== 'http' && scheme !== 'https' && ASCII_SCHEME_RE.test(scheme)) {
      return false;
    }
  }

  const url = parseUrl(trimmed);
  if (!url) return false;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  return Boolean(url.hostname);
}
