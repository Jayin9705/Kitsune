import fs from 'node:fs';
import path from 'node:path';
import { projectRoot, vendorDir } from './paths';
import type { AgentEntry, VendorInfo } from '../shared/types';

/**
 * Loads the local agent descriptor catalog (14 LLM CLIs + desktop GUI control surface)
 * from `vendor/agents.json` or the bundled `shared/agents.json`.
 */
function candidateFiles(): string[] {
  return [
    path.join(vendorDir, 'agents.json'),
    path.join(projectRoot, 'shared', 'agents.json'),
  ];
}

export function readAgents(): AgentEntry[] {
  for (const file of candidateFiles()) {
    if (!fs.existsSync(file)) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { agents?: AgentEntry[] } | AgentEntry[];
      if (Array.isArray(raw)) return raw;
      if (raw.agents) return raw.agents;
    } catch {
      /* next candidate */
    }
  }
  return [];
}

export function vendorInfo(): VendorInfo {
  const backend = path.join(vendorDir, 'server-main.cjs');
  const renderer = path.join(vendorDir, 'renderer', 'index.html');
  const preload = path.join(vendorDir, 'preload.cjs');
  const stat = (f: string) => (fs.existsSync(f) ? fs.statSync(f).size : 0);
  return {
    present: fs.existsSync(vendorDir),
    vendorDir,
    backend: fs.existsSync(backend) ? { file: backend, bytes: stat(backend) } : null,
    renderer: fs.existsSync(renderer) ? { file: renderer, bytes: stat(renderer) } : null,
    originalPreload: fs.existsSync(preload) ? { file: preload, bytes: stat(preload) } : null,
    agents: readAgents().length,
  };
}
