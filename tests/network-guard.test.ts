import { describe, expect, it } from 'vitest';
import {
  canOpenExternal,
  isLocalAppRequestAllowed,
  isWebviewRequestAllowed,
} from '../shared/network-guard';

describe('local-only network guard', () => {
  it('allows local schemes, local non-UNC files, local/loopback blobs, and loopback endpoints in defaultSession', () => {
    const largeDataUri = `data:image/png;base64,${'A'.repeat(40_000)}`;
    const allowed = [
      'file:///C:/app/dist/index.html',
      'file://localhost/C:/app/dist/index.html',
      'data:image/png;base64,iVBORw0KGgo=',
      largeDataUri,
      'blob:null',
      'blob:null/12345678-1234-1234-1234-1234567890ab',
      'blob:file:///12345678-1234-1234-1234-1234567890ab',
      'blob:http://127.0.0.1:4970/12345678-1234-1234-1234-1234567890ab',
      'blob:http://localhost:5273/12345678-1234-1234-1234-1234567890ab',
      'blob:https://[::1]:8443/12345678-1234-1234-1234-1234567890ab',
      'devtools://devtools/bundled/inspector.html',
      'chrome-extension://abcdefghijklmnop/index.html',
      'about:blank',
      'jay-media://local/item-1',
      'http://127.0.0.1:4970/api/health',
      'ws://127.0.0.1:4970/ws?token=localtoken',
      'http://localhost:5273/',
      'ws://localhost:4970/ws',
      'http://[::1]:4970/api/state',
      'ws://[::1]:4970/ws',
      'https://127.0.0.1:8443/local',
    ];
    for (const url of allowed) {
      expect(isLocalAppRequestAllowed(url), url.slice(0, 80)).toBe(true);
    }
  });

  it('blocks remote hosts, UNC file URLs, non-local blobs, and non-local schemes in defaultSession', () => {
    const blocked = [
      'https://example.invalid/',
      'http://api.example.invalid/v1/ping',
      'wss://ws.example.invalid/socket',
      'ws://remote.internal/stream',
      'https://127.0.0.1.example.invalid/',
      'https://localhost.example.invalid/',
      // Windows UNC / SMB file URLs
      'file://attacker.invalid/share/payload.txt',
      'file:////attacker.invalid/share/payload.txt',
      'file://\\\\attacker.invalid\\share\\payload.txt',
      'file://127.0.0.1/c$/Windows/win.ini',
      // Non-local / malformed blob origins
      'blob:https://attacker.invalid/12345678-1234-1234-1234-1234567890ab',
      'blob:http://example.invalid/uuid',
      'blob:file://attacker.invalid/share/file',
      'blob:javascript:alert(1)',
      'blob:',
      'blob://attacker.invalid/uuid',
      // Disallowed schemes & invalid inputs
      'ftp://example.invalid/archive.zip',
      'tel:+15551234567',
      'javascript:alert(1)',
      'custom-protocol://open',
      '',
      'not-a-url',
    ];
    for (const url of blocked) {
      expect(isLocalAppRequestAllowed(url), url).toBe(false);
    }
    expect(isLocalAppRequestAllowed(null)).toBe(false);
    expect(isLocalAppRequestAllowed(undefined)).toBe(false);
  });

  it('restricts embedded webview requests strictly to public http/https hosts', () => {
    const allowed = [
      'https://example.invalid/docs',
      'http://docs.example.invalid/guide?page=1',
      'https://sub.domain.example.invalid:8443/path',
    ];
    for (const url of allowed) {
      expect(isWebviewRequestAllowed(url), url).toBe(true);
    }

    const blocked = [
      // Non-http(s) schemes (including data/blob/file/ws/about)
      'data:text/plain;base64,SGk=',
      'data:text/html,<script>alert(1)</script>',
      'blob:https://example.invalid/uuid',
      'blob:null/uuid',
      'file:///C:/Users/secret.txt',
      'file://attacker.invalid/share/secret.txt',
      'about:blank',
      'wss://example.invalid/ws',
      'ws://example.invalid/ws',
      'javascript:void(0)',
      'ftp://example.invalid/file',
      'tel:+15551234567',
      // Loopback & local host SSRF/CSRF blocks
      'http://127.0.0.1:4970/',
      'https://127.0.0.1:4970/api/state',
      'http://127.0.0.2:8080/',
      'http://127.255.255.254/',
      'http://localhost:4970/',
      'https://localhost./api/health',
      'http://sub.localhost:4970/',
      'http://[::1]:4970/',
      'https://[::1]/',
      'http://0.0.0.0:4970/',
      'http://[::]:4970/',
      'http://[::ffff:127.0.0.1]:4970/',
      'http://[::ffff:0.0.0.0]:4970/',
      '',
      'not-a-url',
    ];
    for (const url of blocked) {
      expect(isWebviewRequestAllowed(url), url).toBe(false);
    }
    expect(isWebviewRequestAllowed(null)).toBe(false);
  });

  it('restricts external link opening strictly to http and https URLs', () => {
    expect(canOpenExternal('https://example.invalid/path')).toBe(true);
    expect(canOpenExternal('http://127.0.0.1:4970/')).toBe(true);

    expect(canOpenExternal('file:///C:/Windows/System32/calc.exe')).toBe(false);
    expect(canOpenExternal('file://attacker.invalid/share/app.exe')).toBe(false);
    expect(canOpenExternal('javascript:alert(1)')).toBe(false);
    expect(canOpenExternal('ws://127.0.0.1:4970/ws')).toBe(false);
    expect(canOpenExternal('ftp://example.invalid/a')).toBe(false);
    expect(canOpenExternal('tel:+15551234567')).toBe(false);
    expect(canOpenExternal('data:text/html,<h1>x</h1>')).toBe(false);
    expect(canOpenExternal('blob:https://example.invalid/uuid')).toBe(false);
    expect(canOpenExternal('')).toBe(false);
    expect(canOpenExternal(null)).toBe(false);
  });
});
