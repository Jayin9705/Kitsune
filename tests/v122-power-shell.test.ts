import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ShellBridge,
  type PowerBlockerMode,
  type PowerSaveBlockerLike,
} from '../electron/shell-bridge';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

class FakePowerSaveBlocker implements PowerSaveBlockerLike {
  nextId = 1;
  active = new Map<number, PowerBlockerMode>();
  events: Array<string> = [];

  start(type: PowerBlockerMode): number {
    const id = this.nextId++;
    this.active.set(id, type);
    this.events.push(`start:${id}:${type}`);
    return id;
  }

  stop(id: number): void {
    this.active.delete(id);
    this.events.push(`stop:${id}`);
  }

  isStarted(id: number): boolean {
    return this.active.has(id);
  }
}

describe('v1.2.2 ShellBridge keep-awake & powerSaveBlocker integration', () => {
  const bridges: ShellBridge[] = [];

  afterEach(() => {
    while (bridges.length > 0) {
      bridges.pop()?.dispose();
    }
  });

  it('rejects unauthorized requests and bridges /power to Electron powerSaveBlocker across all transitions', async () => {
    const blocker = new FakePowerSaveBlocker();
    let appReady = false;
    const openedUrls: string[] = [];

    const bridge = new ShellBridge({
      powerSaveBlocker: blocker,
      isReady: () => appReady,
      openExternal: (url) => {
        openedUrls.push(url);
      },
      getUpdateStatus: () => ({ phase: 'idle', currentVersion: '1.2.2' }),
    });
    bridges.push(bridge);

    const { endpoint, token } = await bridge.start();
    expect(endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(bridge.getEnv()).toEqual({
      JAY_SHELL_ENDPOINT: endpoint,
      JAY_SHELL_TOKEN: token,
    });

    // Missing/bad token must be rejected with 401.
    const unauth = await fetch(`${endpoint}/power`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ preventDisplaySleep: true, keepSystemAwake: true }),
    });
    expect(unauth.status).toBe(401);
    expect(blocker.events).toEqual([]);

    // Request before app.isReady() records desired state and applies once markReady() fires.
    const earlyRes = await fetch(`${endpoint}/power`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-jay-shell-token': token,
      },
      body: JSON.stringify({ preventDisplaySleep: true, keepSystemAwake: true }),
    });
    expect(earlyRes.status).toBe(200);
    expect(blocker.active.size).toBe(0);

    appReady = true;
    bridge.markReady();
    expect(blocker.events).toEqual(['start:1:prevent-display-sleep']);
    expect(bridge.getPowerState()).toEqual({
      preventDisplaySleep: true,
      keepSystemAwake: true,
      activeMode: 'prevent-display-sleep',
      blockerId: 1,
    });

    // Duplicate same-mode call must NOT churn blocker handles.
    const dupRes = await fetch(`${endpoint}/power`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-jay-shell-token': token,
      },
      body: JSON.stringify({ preventDisplaySleep: true, keepSystemAwake: false }),
    });
    expect(dupRes.status).toBe(200);
    expect(blocker.events).toEqual(['start:1:prevent-display-sleep']);

    // Switching from preventDisplaySleep -> keepSystemAwake starts new blocker before stopping old one.
    const sysOnlyRes = await fetch(`${endpoint}/power`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-jay-shell-token': token,
      },
      body: JSON.stringify({ preventDisplaySleep: false, keepSystemAwake: true }),
    });
    expect(sysOnlyRes.status).toBe(200);
    expect(blocker.events).toEqual([
      'start:1:prevent-display-sleep',
      'start:2:prevent-app-suspension',
      'stop:1',
    ]);
    expect(bridge.getPowerState().activeMode).toBe('prevent-app-suspension');

    // Turning both off releases the active blocker cleanly.
    const offRes = await fetch(`${endpoint}/power`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-jay-shell-token': token,
      },
      body: JSON.stringify({ preventDisplaySleep: false, keepSystemAwake: false }),
    });
    expect(offRes.status).toBe(200);
    expect(blocker.active.size).toBe(0);
    expect(bridge.getPowerState().activeMode).toBeNull();

    // /openUrl permits safe https URLs and rejects javascript:/file: schemes.
    const okUrl = await fetch(`${endpoint}/openUrl`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-jay-shell-token': token,
      },
      body: JSON.stringify({ url: 'https://github.com/Jayin9705/Kitsune' }),
    });
    expect(okUrl.status).toBe(200);
    expect(openedUrls).toEqual(['https://github.com/Jayin9705/Kitsune']);

    const badUrl = await fetch(`${endpoint}/openUrl`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-jay-shell-token': token,
      },
      body: JSON.stringify({ url: 'file:///C:/Windows/System32/calc.exe' }),
    });
    expect(badUrl.status).toBe(400);
    expect(openedUrls).toHaveLength(1);

    // /update and /permissions return clean 200 payloads.
    const updRes = await fetch(`${endpoint}/update`, {
      headers: { 'x-jay-shell-token': token },
    });
    expect(updRes.status).toBe(200);
    expect(await updRes.json()).toMatchObject({ phase: 'idle', currentVersion: '1.2.2' });

    const permRes = await fetch(`${endpoint}/permissions`, {
      headers: { 'x-jay-shell-token': token },
    });
    expect(permRes.status).toBe(200);
    expect(await permRes.json()).toEqual({ ok: true, permissions: {} });

    // Re-acquire and verify dispose() releases the OS wake lock cleanly.
    await fetch(`${endpoint}/power`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-jay-shell-token': token,
      },
      body: JSON.stringify({ preventDisplaySleep: true, keepSystemAwake: true }),
    });
    expect(blocker.active.size).toBe(1);
    bridge.dispose();
    expect(blocker.active.size).toBe(0);
    expect(bridge.getEnv()).toEqual({});
  });

  it('wires ShellBridge into electron/main.ts and dynamic extraEnv + exit-0 respawn in electron/backend.ts', () => {
    const mainSrc = fs.readFileSync(path.join(root, 'electron', 'main.ts'), 'utf8');
    expect(mainSrc).toContain("import { ShellBridge } from './shell-bridge';");
    expect(mainSrc).toContain('powerSaveBlocker');
    expect(mainSrc).toContain('getExtraEnv: () => shellBridge.getEnv()');
    expect(mainSrc).toContain('shellBridge.markReady()');
    expect(mainSrc).toContain('shellBridge.dispose()');
    expect(mainSrc).toMatch(/shellBridge\s*\.start\(\)/);

    const backendSrc = fs.readFileSync(path.join(root, 'electron', 'backend.ts'), 'utf8');
    expect(backendSrc).toContain('getExtraEnv?: () => Record<string, string>');
    expect(backendSrc).toContain("if (code === 0 && !signal && this.info.phase === 'ready')");
  });
});
