// Normalizes and validates shared/agents.json (or merges custom JSON sources when AGENTS_INPUT_DIR is set).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalogPath = path.join(root, 'shared', 'agents.json');
const inputDir = process.env.AGENTS_INPUT_DIR ? path.resolve(process.env.AGENTS_INPUT_DIR) : null;

const protocol = {
  kitsune: 'ACP',
  claude: 'stream-json',
  'claude-science': 'serve',
  codex: 'JSON-RPC (app-server)',
  dsh: 'CLI (web)',
  pi: 'CLI',
  gui: 'MCP (stdio)',
  antigravity: 'ACP',
  kimi: 'ACP',
  gemini: 'stream-json',
  qwen: 'ACP',
  grok: 'ACP',
  opencode: 'ACP',
  zcode: 'ACP + JSON-RPC',
  codebuddy: 'ACP',
  vibe: 'ACP',
};

const order = [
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
];

function loadRecordMap(file) {
  if (!fs.existsSync(file)) return {};
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (Array.isArray(raw?.agents)) {
    return Object.fromEntries(raw.agents.map((a) => [a.id, a]));
  }
  return raw && typeof raw === 'object' ? raw : {};
}

const main = inputDir
  ? loadRecordMap(path.join(inputDir, 'agents-main.json'))
  : loadRecordMap(catalogPath);
const extra = inputDir ? loadRecordMap(path.join(inputDir, 'agents-extra.json')) : {};

const merged = [];
const pick = (src, id) => {
  const e = src[id];
  if (!e) return null;
  const entry = {
    id: e.id ?? id,
    label: e.label ?? id,
    kind: e.kind ?? 'cli',
    bin: e.bin,
    binEnv: e.binEnv,
    npmPackage: e.npmPackage,
    upstreamBaseURL: e.upstreamBaseURL,
    baseUrlEnv: e.baseUrlEnv,
    authTokenEnv: e.authTokenEnv,
    protocol: (e.protocol && e.protocol !== 'unknown' ? e.protocol : null) ?? protocol[id] ?? 'unknown',
    install: e.install,
    selfUpdateArgs: e.selfUpdateArgs,
    statusSurface: e.statusSurface,
    defaultArgs: e.defaultArgs,
    minVersion: e.minVersion,
    note: e.note,
  };
  return Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== undefined));
};

for (const id of order) {
  const entry =
    pick(main, id) ??
    pick(extra, id) ??
    (id === 'kitsune'
      ? {
          id: 'kitsune',
          label: 'Kitsune',
          kind: 'cli',
          bin: 'kitsune',
          binEnv: 'JAY_KITSUNE_BIN',
          protocol: 'ACP',
        }
      : id === 'vibe'
      ? {
          id: 'vibe',
          label: 'Vibe',
          kind: 'cli',
          bin: 'vibe',
          binEnv: 'JAY_VIBE_BIN',
          protocol: 'ACP',
          note: 'account files live in accounts\\vibe\\<id>\\.vibe\\.env (MISTRAL_API_KEY)',
        }
      : null);
  if (entry) merged.push(entry);
}

const out = {
  generatedAt: new Date().toISOString(),
  source: 'local agent catalog',
  count: merged.length,
  agents: merged,
};

fs.writeFileSync(catalogPath, JSON.stringify(out, null, 2) + '\n', 'utf8');
console.log('agents =', merged.length, merged.map((a) => a.id).join(', '));
