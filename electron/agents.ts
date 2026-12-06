import fs from 'node:fs';
import path from 'node:path';
import { projectRoot, vendorDir } from './paths';
import type { AgentEntry, VendorInfo } from '../shared/types';

const CACHE_TTL_MS = 5_000;

interface AgentsCacheEntry {
  file: string | null;
  mtimeMs: number;
  size: number;
  checkedAt: number;
  agents: AgentEntry[];
}

interface VendorInfoCacheEntry {
  vendorDir: string;
  checkedAt: number;
  value: VendorInfo;
}

let agentsCache: AgentsCacheEntry | null = null;
let vendorInfoCache: VendorInfoCacheEntry | null = null;

function statSafe(file: string): fs.Stats | null {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
}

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

export function invalidateAgentsCache(): void {
  agentsCache = null;
  vendorInfoCache = null;
}

export function readAgents(): AgentEntry[] {
  const now = Date.now();
  if (agentsCache && now - agentsCache.checkedAt < CACHE_TTL_MS) {
    return agentsCache.agents.slice();
  }

  for (const file of candidateFiles()) {
    const st = statSafe(file);
    if (!st || !st.isFile()) continue;

    if (
      agentsCache &&
      agentsCache.file === file &&
      agentsCache.mtimeMs === st.mtimeMs &&
      agentsCache.size === st.size
    ) {
      agentsCache.checkedAt = now;
      return agentsCache.agents.slice();
    }

    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { agents?: AgentEntry[] } | AgentEntry[];
      const list = Array.isArray(raw) ? raw : Array.isArray(raw?.agents) ? raw.agents : null;
      if (list) {
        agentsCache = {
          file,
          mtimeMs: st.mtimeMs,
          size: st.size,
          checkedAt: now,
          agents: list,
        };
        return list.slice();
      }
    } catch {
      /* next candidate */
    }
  }

  agentsCache = {
    file: null,
    mtimeMs: 0,
    size: 0,
    checkedAt: now,
    agents: [],
  };
  return [];
}

export function vendorInfo(): VendorInfo {
  const now = Date.now();
  if (
    vendorInfoCache &&
    vendorInfoCache.vendorDir === vendorDir &&
    now - vendorInfoCache.checkedAt < CACHE_TTL_MS
  ) {
    return {
      ...vendorInfoCache.value,
      backend: vendorInfoCache.value.backend ? { ...vendorInfoCache.value.backend } : null,
      renderer: vendorInfoCache.value.renderer ? { ...vendorInfoCache.value.renderer } : null,
      originalPreload: vendorInfoCache.value.originalPreload
        ? { ...vendorInfoCache.value.originalPreload }
        : null,
    };
  }

  const backend = path.join(vendorDir, 'server-main.cjs');
  const renderer = path.join(vendorDir, 'renderer', 'index.html');
  const preload = path.join(vendorDir, 'preload.cjs');

  const dirStat = statSafe(vendorDir);
  const backendStat = statSafe(backend);
  const rendererStat = statSafe(renderer);
  const preloadStat = statSafe(preload);

  const info: VendorInfo = {
    present: Boolean(dirStat?.isDirectory()),
    vendorDir,
    backend: backendStat?.isFile() ? { file: backend, bytes: backendStat.size } : null,
    renderer: rendererStat?.isFile() ? { file: renderer, bytes: rendererStat.size } : null,
    originalPreload: preloadStat?.isFile() ? { file: preload, bytes: preloadStat.size } : null,
    agents: readAgents().length,
  };

  vendorInfoCache = {
    vendorDir,
    checkedAt: now,
    value: info,
  };

  return {
    ...info,
    backend: info.backend ? { ...info.backend } : null,
    renderer: info.renderer ? { ...info.renderer } : null,
    originalPreload: info.originalPreload ? { ...info.originalPreload } : null,
  };
}
