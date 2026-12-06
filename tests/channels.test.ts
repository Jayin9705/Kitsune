import { describe, expect, it } from 'vitest';
import { ALL_JAY_CHANNELS, CHANNEL_DOMAINS } from '../shared/all-channels';
import { CH } from '../shared/channels';

describe('IPC channel surface', () => {
  it('defines all 222 unique `jay:*` workbench channels', () => {
    expect(ALL_JAY_CHANNELS.length).toBe(222);
    expect(new Set(ALL_JAY_CHANNELS).size).toBe(222);
    for (const channel of ALL_JAY_CHANNELS) expect(channel.startsWith('jay:')).toBe(true);
  });

  it('groups them into 33 domains summing to the channel count', () => {
    const domains = Object.keys(CHANNEL_DOMAINS);
    expect(domains.length).toBe(33);
    const total = Object.values(CHANNEL_DOMAINS).reduce((a, b) => a + b, 0);
    expect(total).toBe(222);
    expect(CHANNEL_DOMAINS.shot).toBe(28);
    expect(CHANNEL_DOMAINS['remote-ssh']).toBe(21);
  });

  it('aligns core shell channels with the workbench channel table', () => {
    for (const value of Object.values(CH)) {
      expect(value.startsWith('jay:')).toBe(true);
    }
    const localShellOnly = new Set([
      'jay:chat:read-rooms',
      'jay:chat:read-log',
      'jay:chat:write',
      'jay:agents:list',
      'jay:vendor:info',
      'jay:settings:get',
      'jay:settings:set',
    ]);
    const workbench = ALL_JAY_CHANNELS as readonly string[];
    for (const value of Object.values(CH)) {
      if (localShellOnly.has(value)) continue;
      expect(workbench).toContain(value);
    }
  });
});
