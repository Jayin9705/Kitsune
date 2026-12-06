import { describe, expect, it } from 'vitest';
import {
  canOpenExternal,
  isLocalAppRequestAllowed,
  isWebviewRequestAllowed,
} from '../shared/network-guard';

describe('local-only network guard', () => {
  it('allows local schemes and loopback endpoints in defaultSession', () => {
    const allowed = [
      'file:///C:/app/dist/index.html',
      'data:image/png;base64,iVBORw0KGgo=',
      'blob:file:///12345678-1234-1234-1234-1234567890ab',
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
      expect(isLocalAppRequestAllowed(url), url).toBe(true);
    }
  });

  it('blocks remote hosts and non-local schemes in defaultSession', () => {
    const blocked = [
      'https://example.com/',
      'http://api.example.org/v1/ping',
      'wss://ws.example.net/socket',
      'ws://remote.internal/stream',
      'https://127.0.0.1.example.com/',
      'https://localhost.example.com/',
      'ftp://example.com/archive.zip',
      'tel:+15551234567',
      'javascript:alert(1)',
      'custom-protocol://open',
      '',
      'not-a-url',
    ];
    for (const url of blocked) {
      expect(isLocalAppRequestAllowed(url), url).toBe(false);
    }
  });

  it('restricts embedded webview requests to standard web schemes', () => {
    expect(isWebviewRequestAllowed('https://example.com/docs')).toBe(true);
    expect(isWebviewRequestAllowed('http://127.0.0.1:4970/')).toBe(true);
    expect(isWebviewRequestAllowed('wss://example.com/ws')).toBe(true);
    expect(isWebviewRequestAllowed('about:blank')).toBe(true);
    expect(isWebviewRequestAllowed('data:text/plain;base64,SGk=')).toBe(true);
    expect(isWebviewRequestAllowed('blob:https://example.com/uuid')).toBe(true);

    expect(isWebviewRequestAllowed('file:///C:/Users/secret.txt')).toBe(false);
    expect(isWebviewRequestAllowed('javascript:void(0)')).toBe(false);
    expect(isWebviewRequestAllowed('ftp://example.com/file')).toBe(false);
    expect(isWebviewRequestAllowed('tel:+15551234567')).toBe(false);
  });

  it('restricts external link opening strictly to http and https URLs', () => {
    expect(canOpenExternal('https://example.com/path')).toBe(true);
    expect(canOpenExternal('http://127.0.0.1:4970/')).toBe(true);

    expect(canOpenExternal('file:///C:/Windows/System32/calc.exe')).toBe(false);
    expect(canOpenExternal('javascript:alert(1)')).toBe(false);
    expect(canOpenExternal('ws://127.0.0.1:4970/ws')).toBe(false);
    expect(canOpenExternal('ftp://example.com/a')).toBe(false);
    expect(canOpenExternal('tel:+15551234567')).toBe(false);
    expect(canOpenExternal('data:text/html,<h1>x</h1>')).toBe(false);
    expect(canOpenExternal('')).toBe(false);
    expect(canOpenExternal(null)).toBe(false);
  });
});
