import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalogPath = path.join(root, 'shared', 'agents.json');

describe('agent catalog', () => {
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8')) as {
    count: number;
    agents: Array<Record<string, unknown>>;
  };

  it('has the 16 descriptors (15 CLIs including built-in kitsune + gui)', () => {
    expect(catalog.count).toBe(16);
    expect(catalog.agents).toHaveLength(16);
    expect(catalog.agents.map((a) => a.id)).toEqual([
      'kitsune',
      'claude',
      'claude-science',
      'codex',
      'dsh',
      'pi',
      'antigravity',
      'kimi',
      'gemini',
      'qwen',
      'grok',
      'opencode',
      'zcode',
      'codebuddy',
      'vibe',
      'gui',
    ]);
  });

  it('carries the fields the launcher needs', () => {
    for (const agent of catalog.agents) {
      expect(typeof agent.id).toBe('string');
      expect(typeof agent.label).toBe('string');
      expect(typeof agent.bin).toBe('string');
      expect(typeof agent.protocol).toBe('string');
    }
  });

  it('points the big three at their real upstreams', () => {
    const byId = new Map(catalog.agents.map((a) => [a.id as string, a]));
    expect(byId.get('claude')?.upstreamBaseURL).toBe('https://api.anthropic.com');
    expect(byId.get('codex')?.upstreamBaseURL).toBeUndefined();
    expect(byId.get('dsh')?.upstreamBaseURL).toBe('https://api.deepseek.com/anthropic');
    expect(byId.get('claude')?.baseUrlEnv).toBe('ANTHROPIC_BASE_URL');
  });
});
