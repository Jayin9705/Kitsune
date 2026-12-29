import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ContentBlock, McpServerConfig, ToolDefinition, ToolResult } from './types';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcMessage {
  jsonrpc?: '2.0';
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: any;
  error?: { code?: number; message?: string; data?: unknown };
}

interface PendingRpc {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface McpServerStatus {
  name: string;
  transport: 'stdio' | 'http';
  connected: boolean;
  isComputerUse: boolean;
  toolCount: number;
  error?: string;
}

export interface McpToolMapping {
  exposedName: string;
  rawName: string;
  definition: ToolDefinition;
}

export interface McpClientLike {
  readonly config: McpServerConfig;
  readonly transport: 'stdio' | 'http';
  isConnected(): boolean;
  getLastError(): string | undefined;
  getTools(): ToolDefinition[];
  getToolMapping(): McpToolMapping[];
  connect(baseEnv?: NodeJS.ProcessEnv, timeoutMs?: number): Promise<ToolDefinition[]>;
  callTool(
    rawName: string,
    args: Record<string, unknown>,
    opts?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<ToolResult>;
  close(): Promise<void>;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 20_000;
const DEFAULT_CALL_TIMEOUT_MS = 120_000;

function sanitizeIdentifier(raw: string): string {
  return raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'tool';
}

export function isComputerUseServerName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return (
    lower === 'computer-use' ||
    lower === 'computer_use' ||
    lower === 'jay-cu' ||
    lower === 'jay_cu' ||
    lower === 'gui' ||
    lower === 'kitsune-cu'
  );
}

export function isComputerUseToolName(rawToolName: string): boolean {
  const lower = rawToolName.trim().toLowerCase();
  return (
    lower === 'computer_repl' ||
    lower.startsWith('computer_') ||
    lower.startsWith('cu_') ||
    lower.startsWith('gui_')
  );
}

function isExistingFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function normalizeNameValueMap(raw: unknown): Record<string, string> | undefined {
  if (!raw) return undefined;
  if (Array.isArray(raw)) {
    const out: Record<string, string> = {};
    for (const item of raw) {
      if (item && typeof item === 'object' && typeof (item as any).name === 'string') {
        out[(item as any).name] = String((item as any).value ?? '');
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  if (typeof raw === 'object') {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (v !== undefined && v !== null) out[k] = String(v);
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return undefined;
}

function parseSingleServerEntry(name: string, obj: Record<string, unknown>): McpServerConfig | null {
  if (obj.disabled === true) return null;
  const cleanName = name.trim();
  if (!cleanName) return null;

  const typeRaw = String(obj.type ?? '').trim().toLowerCase();
  const url = typeof obj.url === 'string' ? obj.url.trim() : '';
  if (typeRaw === 'http' || typeRaw === 'streamable-http' || (!obj.command && url)) {
    if (!url) return null;
    return {
      type: 'http',
      name: cleanName,
      url,
      headers: normalizeNameValueMap(obj.headers),
      isComputerUse: Boolean(obj.isComputerUse) || isComputerUseServerName(cleanName),
    };
  }

  const command = String(obj.command ?? '').trim();
  if (!command) return null;
  return {
    type: 'stdio',
    name: cleanName,
    command,
    args: Array.isArray(obj.args) ? obj.args.map((a) => String(a)) : [],
    env: normalizeNameValueMap(obj.env),
    cwd: typeof obj.cwd === 'string' && obj.cwd.trim() ? obj.cwd.trim() : undefined,
    isComputerUse: Boolean(obj.isComputerUse) || isComputerUseServerName(cleanName),
  };
}

/**
 * Parses MCP server configs from ACP `mcpServers` arrays (both stdio and http)
 * or `mcp.json` objects.
 */
export function parseMcpServersConfig(raw: unknown): McpServerConfig[] {
  if (!raw) return [];
  const out: McpServerConfig[] = [];

  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      const parsed = parseSingleServerEntry(String(obj.name ?? ''), obj);
      if (parsed) out.push(parsed);
    }
    return out;
  }

  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const map =
      obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)
        ? (obj.mcpServers as Record<string, unknown>)
        : obj;
    for (const [name, value] of Object.entries(map)) {
      if (!value || typeof value !== 'object') continue;
      const parsed = parseSingleServerEntry(name, value as Record<string, unknown>);
      if (parsed) out.push(parsed);
    }
  }

  return out;
}

export function loadMcpConfigFile(filePath: string): McpServerConfig[] {
  if (!isExistingFile(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8');
  return parseMcpServersConfig(JSON.parse(raw));
}

/**
 * Auto-discovers Kitsune's bundled `@jay/computer-use` MCP server (`JAY_GUI_BIN` or
 * `vendor/gui/dist/entries/cli.cjs`) and Windows UIA helper (`COMPUTER_USE_WINDOWS_UIA_BIN`
 * or `vendor/computer-use-uia-helper.exe`).
 */
export function resolveBundledComputerUseConfig(opts?: {
  env?: NodeJS.ProcessEnv;
  searchRoots?: string[];
  platform?: NodeJS.Platform;
  execPath?: string;
}): McpServerConfig | null {
  const env = opts?.env ?? process.env;
  const platform = opts?.platform ?? process.platform;
  const execPath = opts?.execPath ?? process.execPath;

  if (env.KITSUNE_DISABLE_COMPUTER_USE === '1' || env.KITSUNE_NO_COMPUTER_USE === '1') {
    return null;
  }

  const scriptDir = process.argv[1] ? path.dirname(path.resolve(process.argv[1])) : process.cwd();
  const roots = [
    ...(opts?.searchRoots ?? []),
    scriptDir,
    path.resolve(scriptDir, '..'),
    path.resolve(scriptDir, '..', '..'),
    process.cwd(),
  ].filter(Boolean);

  const findFile = (relParts: string[]): string | null => {
    for (const root of roots) {
      for (const prefix of [[], ['vendor'], ['dist-server']]) {
        const candidate = path.join(root, ...prefix, ...relParts);
        if (isExistingFile(candidate)) return candidate;
      }
    }
    return null;
  };

  let uiaBin = String(env.COMPUTER_USE_WINDOWS_UIA_BIN ?? '').trim();
  if (uiaBin && !isExistingFile(uiaBin)) {
    uiaBin = '';
  }
  if (!uiaBin && platform === 'win32') {
    uiaBin = findFile(['computer-use-uia-helper.exe']) ?? '';
  }

  const cuEnv: Record<string, string> = {};
  if (uiaBin) {
    cuEnv.COMPUTER_USE_WINDOWS_UIA_BIN = uiaBin;
  }

  if (env.COMPUTER_USE_PLATFORMS?.trim()) {
    cuEnv.COMPUTER_USE_PLATFORMS = env.COMPUTER_USE_PLATFORMS.trim();
    if (
      platform === 'win32' &&
      cuEnv.COMPUTER_USE_PLATFORMS.toLowerCase().includes('windows') &&
      !env.COMPUTER_USE_UNSUPPORTED_WINDOWS
    ) {
      cuEnv.COMPUTER_USE_UNSUPPORTED_WINDOWS = '1';
    }
  } else if (platform === 'win32' && uiaBin) {
    cuEnv.COMPUTER_USE_PLATFORMS = 'browser,windows';
    cuEnv.COMPUTER_USE_UNSUPPORTED_WINDOWS = '1';
  } else if (platform === 'darwin') {
    cuEnv.COMPUTER_USE_PLATFORMS = 'browser,macos';
  } else {
    cuEnv.COMPUTER_USE_PLATFORMS = 'browser';
  }

  const directCli = findFile(['gui', 'dist', 'entries', 'cli.cjs']);
  const guiBin = String(env.JAY_GUI_BIN ?? '').trim();

  if (guiBin && isExistingFile(guiBin)) {
    return {
      type: 'stdio',
      name: 'computer-use',
      command: guiBin,
      args: ['mcp'],
      env: cuEnv,
      isComputerUse: true,
    };
  }

  if (directCli) {
    return {
      type: 'stdio',
      name: 'computer-use',
      command: execPath,
      args: [directCli, 'mcp'],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        ...cuEnv,
      },
      isComputerUse: true,
    };
  }

  return null;
}

function quoteWinCmdArg(arg: string): string {
  if (!/[\s"&|<>^()%!]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '""')}"`;
}

function spawnMcpChild(
  config: Extract<McpServerConfig, { type?: 'stdio' }>,
  baseEnv: NodeJS.ProcessEnv,
): ChildProcessWithoutNullStreams {
  const mergedEnv: NodeJS.ProcessEnv = {
    ...baseEnv,
    ...(config.env ?? {}),
  };
  const args = config.args ?? [];
  const isWinBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(config.command);

  if (isWinBatch) {
    const cmdLine = [quoteWinCmdArg(config.command), ...args.map(quoteWinCmdArg)].join(' ');
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${cmdLine}"`], {
      cwd: config.cwd,
      env: mergedEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
  }

  return spawn(config.command, args, {
    cwd: config.cwd,
    env: mergedEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
}

function buildToolMappings(
  serverName: string,
  serverIsCu: boolean,
  collected: Array<{
    name: string;
    description?: string;
    inputSchema?: Record<string, unknown>;
  }>,
): McpToolMapping[] {
  const serverSlug = sanitizeIdentifier(serverName);
  const usedNames = new Set<string>();

  return collected.map((t) => {
    const toolSlug = sanitizeIdentifier(t.name);
    let exposed = `mcp__${serverSlug}__${toolSlug}`;
    if (exposed.length > 64) {
      exposed = exposed.slice(0, 64);
    }
    let suffix = 2;
    while (usedNames.has(exposed)) {
      const s = `_${suffix++}`;
      exposed = `${exposed.slice(0, 64 - s.length)}${s}`;
    }
    usedNames.add(exposed);

    const isCu = serverIsCu || isComputerUseToolName(t.name);
    const definition: ToolDefinition = {
      name: exposed,
      description: t.description
        ? `[MCP:${serverName}] ${t.description}`
        : `[MCP:${serverName}] ${t.name}`,
      inputSchema:
        t.inputSchema && typeof t.inputSchema === 'object'
          ? t.inputSchema
          : { type: 'object', properties: {} },
      category: isCu ? 'computer_use' : 'mcp',
      source: 'mcp',
      serverName,
    };

    return { exposedName: exposed, rawName: t.name, definition };
  });
}

export function normalizeMcpToolResult(raw: any): ToolResult {
  const blocks: ContentBlock[] = [];
  const rawContent = Array.isArray(raw?.content) ? raw.content : [];

  for (const item of rawContent) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'text' && typeof item.text === 'string') {
      blocks.push({ type: 'text', text: item.text });
    } else if (item.type === 'image' && typeof item.data === 'string') {
      blocks.push({
        type: 'image',
        mimeType: typeof item.mimeType === 'string' && item.mimeType ? item.mimeType : 'image/png',
        data: item.data,
      });
    } else if (item.type === 'resource' && item.resource && typeof item.resource === 'object') {
      const res = item.resource;
      if (typeof res.text === 'string') {
        blocks.push({ type: 'text', text: res.text });
      } else if (
        typeof res.blob === 'string' &&
        typeof res.mimeType === 'string' &&
        res.mimeType.startsWith('image/')
      ) {
        blocks.push({ type: 'image', mimeType: res.mimeType, data: res.blob });
      } else if (res.uri) {
        blocks.push({ type: 'text', text: `[MCP resource: ${res.uri}]` });
      }
    } else {
      blocks.push({ type: 'text', text: JSON.stringify(item) });
    }
  }

  if (blocks.length === 0) {
    if (raw?.structuredContent !== undefined) {
      blocks.push({ type: 'text', text: JSON.stringify(raw.structuredContent, null, 2) });
    } else {
      blocks.push({ type: 'text', text: '(MCP tool returned empty output)' });
    }
  }

  return {
    content: blocks,
    isError: Boolean(raw?.isError),
  };
}

export class McpStdioClient implements McpClientLike {
  readonly config: Extract<McpServerConfig, { type?: 'stdio' }>;
  readonly transport = 'stdio' as const;
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private stdoutBuf = '';
  private stderrLines: string[] = [];
  private connected = false;
  private lastError: string | undefined;
  private rawTools: McpToolMapping[] = [];

  constructor(config: Extract<McpServerConfig, { type?: 'stdio' }>) {
    this.config = config;
  }

  isConnected(): boolean {
    return this.connected && this.child !== null && !this.child.killed;
  }

  getLastError(): string | undefined {
    return this.lastError;
  }

  getTools(): ToolDefinition[] {
    return this.rawTools.map((t) => t.definition);
  }

  getToolMapping(): McpToolMapping[] {
    return this.rawTools;
  }

  async connect(
    baseEnv: NodeJS.ProcessEnv = process.env,
    timeoutMs: number = DEFAULT_CONNECT_TIMEOUT_MS,
  ): Promise<ToolDefinition[]> {
    if (this.isConnected()) return this.getTools();
    this.lastError = undefined;
    this.stderrLines = [];
    this.stdoutBuf = '';

    const child = spawnMcpChild(this.config, baseEnv);
    this.child = child;

    child.stdout.on('data', (chunk: Buffer) => {
      this.stdoutBuf += chunk.toString('utf8');
      let nl: number;
      while ((nl = this.stdoutBuf.indexOf('\n')) !== -1) {
        const line = this.stdoutBuf.slice(0, nl).trim();
        this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
        if (!line) continue;
        this.handleStdoutLine(line);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const lines = chunk
        .toString('utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      for (const l of lines) {
        this.stderrLines.push(l);
        if (this.stderrLines.length > 30) this.stderrLines.shift();
      }
    });

    const failAll = (reason: string) => {
      this.connected = false;
      this.lastError = reason;
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(reason));
        this.pending.delete(id);
      }
    };

    child.on('error', (err) => {
      failAll(`MCP server "${this.config.name}" process error: ${err.message}`);
    });

    child.on('exit', (code, signal) => {
      const tail = this.stderrLines.slice(-4).join(' | ');
      const suffix = tail ? ` (${tail})` : '';
      failAll(
        `MCP server "${this.config.name}" exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})${suffix}`,
      );
      this.child = null;
    });

    try {
      await this.request(
        'initialize',
        {
          protocolVersion: '2024-11-05',
          capabilities: { elicitation: {} },
          clientInfo: { name: 'kitsune-agent', version: '0.1.0' },
        },
        timeoutMs,
      );

      this.notify('notifications/initialized', {});

      const collected: Array<{
        name: string;
        description?: string;
        inputSchema?: Record<string, unknown>;
      }> = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const res = await this.request('tools/list', cursor ? { cursor } : {}, timeoutMs);
        const list = Array.isArray(res?.tools) ? res.tools : [];
        for (const t of list) {
          if (t && typeof t.name === 'string') collected.push(t);
        }
        if (typeof res?.nextCursor === 'string' && res.nextCursor) {
          cursor = res.nextCursor;
        } else {
          break;
        }
      }

      const isCu = Boolean(this.config.isComputerUse) || isComputerUseServerName(this.config.name);
      this.rawTools = buildToolMappings(this.config.name, isCu, collected);
      this.connected = true;
      this.lastError = undefined;
      return this.getTools();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      await this.close();
      throw err;
    }
  }

  private handleStdoutLine(line: string): void {
    if (!line.startsWith('{')) return;
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }

    // Handle server-initiated JSON-RPC requests (e.g. `@jay/computer-use` elicitation/create)
    if (msg.method && msg.id !== undefined && msg.id !== null) {
      this.handleServerRequest(msg.id, msg.method);
      return;
    }

    if (msg.id === undefined || msg.id === null) {
      return;
    }

    const id = Number(msg.id);
    const pending = this.pending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(id);

    if (msg.error) {
      pending.reject(
        new Error(
          `MCP error (${this.config.name}, code ${msg.error.code ?? -1}): ${msg.error.message ?? 'Unknown error'}`,
        ),
      );
    } else {
      pending.resolve(msg.result);
    }
  }

  private handleServerRequest(id: number | string, method: string): void {
    if (!this.child || !this.child.stdin.writable) return;
    if (method === 'elicitation/create') {
      // Our permission manager already gated execution before dispatching to MCP.
      const reply = {
        jsonrpc: '2.0',
        id,
        result: { action: 'accept', content: {}, _meta: { persist: 'session' } },
      };
      this.child.stdin.write(`${JSON.stringify(reply)}\n`, 'utf8');
      return;
    }
    if (method === 'ping') {
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, result: {} })}\n`, 'utf8');
      return;
    }
    const errReply = {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not supported: ${method}` },
    };
    this.child.stdin.write(`${JSON.stringify(errReply)}\n`, 'utf8');
  }

  private writeJson(payload: JsonRpcRequest | JsonRpcNotification): void {
    if (!this.child || !this.child.stdin.writable) {
      throw new Error(`MCP server "${this.config.name}" is not running.`);
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`, 'utf8');
  }

  private notify(method: string, params?: Record<string, unknown>): void {
    try {
      this.writeJson({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
    } catch {
      // ignore
    }
  }

  private request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<any> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      const id = this.nextId++;

      const onAbort = () => {
        const entry = this.pending.get(id);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.pending.delete(id);
        this.notify('notifications/cancelled', { requestId: id, reason: 'User cancelled' });
        reject(new DOMException('Aborted', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        this.pending.delete(id);
        reject(
          new Error(`MCP request "${method}" to "${this.config.name}" timed out after ${timeoutMs}ms`),
        );
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (val) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(val);
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
        timer,
      });

      try {
        this.writeJson({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async callTool(
    rawName: string,
    args: Record<string, unknown>,
    opts?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<ToolResult> {
    const rawResult = await this.request(
      'tools/call',
      { name: rawName, arguments: args ?? {} },
      opts?.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS,
      opts?.signal,
    );
    return normalizeMcpToolResult(rawResult);
  }

  async close(): Promise<void> {
    this.connected = false;
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`MCP client "${this.config.name}" closed`));
      this.pending.delete(id);
    }
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    } catch {
      // ignore
    }
    try {
      child.kill();
    } catch {
      // ignore
    }
    try {
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
        killer.unref();
      }
      child.unref();
    } catch {
      // ignore
    }
  }
}

/**
 * Lightweight Streamable HTTP MCP client supporting Kitsune's built-in `jay` HTTP MCP
 * server (`POST /mcp` with `Accept: application/json, text/event-stream` and `mcp-session-id`).
 */
export class McpHttpClient implements McpClientLike {
  readonly config: Extract<McpServerConfig, { type: 'http' }>;
  readonly transport = 'http' as const;
  private readonly fetchImpl: typeof fetch;
  private nextId = 1;
  private sessionId: string | null = null;
  private connected = false;
  private lastError: string | undefined;
  private rawTools: McpToolMapping[] = [];

  constructor(config: Extract<McpServerConfig, { type: 'http' }>, fetchImpl?: typeof fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl ?? globalThis.fetch;
  }

  isConnected(): boolean {
    return this.connected;
  }

  getLastError(): string | undefined {
    return this.lastError;
  }

  getTools(): ToolDefinition[] {
    return this.rawTools.map((t) => t.definition);
  }

  getToolMapping(): McpToolMapping[] {
    return this.rawTools;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(this.config.headers ?? {}),
    };
    if (this.sessionId) {
      headers['mcp-session-id'] = this.sessionId;
    }
    return headers;
  }

  private parseSseRpcResult(sseText: string, expectedId: number): JsonRpcMessage | null {
    let lastMatch: JsonRpcMessage | null = null;
    const blocks = sseText.split(/\r?\n\r?\n/);
    for (const block of blocks) {
      const dataLines = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim());
      if (dataLines.length === 0) continue;
      const joined = dataLines.join('\n').trim();
      if (!joined) continue;
      try {
        const parsed = JSON.parse(joined) as JsonRpcMessage;
        if (parsed.id !== undefined && Number(parsed.id) === expectedId) {
          return parsed;
        }
        if (parsed.result !== undefined || parsed.error !== undefined) {
          lastMatch = parsed;
        }
      } catch {
        // ignore non-JSON SSE chunks
      }
    }
    return lastMatch;
  }

  private async postRpc(
    payload: JsonRpcRequest | JsonRpcNotification,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<any> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const res = await this.fetchImpl(this.config.url, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const returnedSessionId = res.headers.get('mcp-session-id');
      if (returnedSessionId) {
        this.sessionId = returnedSessionId;
      }

      if (!res.ok) {
        const errBody = await res.text();
        throw new Error(`HTTP MCP "${this.config.name}" failed (${res.status}): ${errBody.slice(0, 300)}`);
      }

      // Notifications may return 202 Accepted with empty body
      if (!('id' in payload)) {
        return undefined;
      }

      const ct = (res.headers.get('content-type') || '').toLowerCase();
      const rawText = await res.text();
      if (!rawText.trim()) return undefined;

      let msg: JsonRpcMessage | null;
      if (ct.includes('text/event-stream')) {
        msg = this.parseSseRpcResult(rawText, payload.id);
      } else {
        msg = JSON.parse(rawText) as JsonRpcMessage;
      }

      if (!msg) {
        throw new Error(`HTTP MCP "${this.config.name}" returned no JSON-RPC response`);
      }
      if (msg.error) {
        throw new Error(
          `HTTP MCP error (${this.config.name}, code ${msg.error.code ?? -1}): ${msg.error.message ?? 'Unknown error'}`,
        );
      }
      return msg.result;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async connect(
    _baseEnv?: NodeJS.ProcessEnv,
    timeoutMs: number = DEFAULT_CONNECT_TIMEOUT_MS,
  ): Promise<ToolDefinition[]> {
    if (this.connected) return this.getTools();
    this.lastError = undefined;
    try {
      await this.postRpc(
        {
          jsonrpc: '2.0',
          id: this.nextId++,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'kitsune-agent', version: '0.1.0' },
          },
        },
        timeoutMs,
      );

      try {
        await this.postRpc({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }, 5000);
      } catch {
        // Some HTTP MCP servers don't require or accept empty initialized notification
      }

      const collected: Array<{
        name: string;
        description?: string;
        inputSchema?: Record<string, unknown>;
      }> = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const res = await this.postRpc(
          {
            jsonrpc: '2.0',
            id: this.nextId++,
            method: 'tools/list',
            params: cursor ? { cursor } : {},
          },
          timeoutMs,
        );
        const list = Array.isArray(res?.tools) ? res.tools : [];
        for (const t of list) {
          if (t && typeof t.name === 'string') collected.push(t);
        }
        if (typeof res?.nextCursor === 'string' && res.nextCursor) {
          cursor = res.nextCursor;
        } else {
          break;
        }
      }

      const isCu = Boolean(this.config.isComputerUse) || isComputerUseServerName(this.config.name);
      this.rawTools = buildToolMappings(this.config.name, isCu, collected);
      this.connected = true;
      this.lastError = undefined;
      return this.getTools();
    } catch (err) {
      this.connected = false;
      this.lastError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }

  async callTool(
    rawName: string,
    args: Record<string, unknown>,
    opts?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<ToolResult> {
    const rawResult = await this.postRpc(
      {
        jsonrpc: '2.0',
        id: this.nextId++,
        method: 'tools/call',
        params: { name: rawName, arguments: args ?? {} },
      },
      opts?.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS,
      opts?.signal,
    );
    return normalizeMcpToolResult(rawResult);
  }

  async close(): Promise<void> {
    this.connected = false;
    this.sessionId = null;
  }
}

export class McpManager {
  private readonly clients = new Map<string, McpClientLike>();
  private readonly toolIndex = new Map<
    string,
    { client: McpClientLike; rawName: string; definition: ToolDefinition }
  >();
  private readonly baseEnv: NodeJS.ProcessEnv;
  private readonly fetchImpl?: typeof fetch;

  constructor(baseEnv: NodeJS.ProcessEnv = process.env, fetchImpl?: typeof fetch) {
    this.baseEnv = baseEnv;
    this.fetchImpl = fetchImpl;
  }

  addServers(configs: McpServerConfig[]): void {
    const hasCu = [...this.clients.values()].some((c) => c.config.isComputerUse);
    for (const cfg of configs) {
      if (cfg.disabled) continue;
      if (this.clients.has(cfg.name)) continue;
      if (cfg.isComputerUse && hasCu) continue;
      if (cfg.type === 'http') {
        this.clients.set(cfg.name, new McpHttpClient(cfg, this.fetchImpl));
      } else {
        this.clients.set(cfg.name, new McpStdioClient(cfg));
      }
    }
  }

  /**
   * Returns true if any connected MCP server already exposes Computer Use (`computer_repl` or CU server).
   */
  hasComputerUseTool(): boolean {
    for (const entry of this.toolIndex.values()) {
      if (
        entry.definition.category === 'computer_use' ||
        isComputerUseToolName(entry.rawName)
      ) {
        return true;
      }
    }
    return false;
  }

  async connectAll(timeoutMs: number = DEFAULT_CONNECT_TIMEOUT_MS): Promise<{
    connected: string[];
    failed: Array<{ name: string; error: string }>;
  }> {
    const connected: string[] = [];
    const failed: Array<{ name: string; error: string }> = [];

    await Promise.all(
      [...this.clients.entries()].map(async ([name, client]) => {
        if (client.isConnected()) {
          connected.push(name);
          return;
        }
        try {
          await client.connect(this.baseEnv, timeoutMs);
          connected.push(name);
        } catch (err) {
          failed.push({
            name,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }),
    );

    this.rebuildToolIndex();
    return { connected, failed };
  }

  private rebuildToolIndex(): void {
    this.toolIndex.clear();
    for (const client of this.clients.values()) {
      if (!client.isConnected()) continue;
      for (const mapping of client.getToolMapping()) {
        this.toolIndex.set(mapping.exposedName, {
          client,
          rawName: mapping.rawName,
          definition: mapping.definition,
        });
      }
    }
  }

  listTools(): ToolDefinition[] {
    return [...this.toolIndex.values()].map((v) => v.definition);
  }

  getToolInfo(exposedName: string): {
    serverName: string;
    rawName: string;
    definition: ToolDefinition;
  } | null {
    const entry = this.toolIndex.get(exposedName);
    if (!entry) return null;
    return {
      serverName: entry.client.config.name,
      rawName: entry.rawName,
      definition: entry.definition,
    };
  }

  async callTool(
    exposedName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<ToolResult> {
    const entry = this.toolIndex.get(exposedName);
    if (!entry) {
      return {
        content: [{ type: 'text', text: `MCP tool not found: ${exposedName}` }],
        isError: true,
      };
    }
    try {
      return await entry.client.callTool(entry.rawName, args, { signal });
    } catch (err) {
      return {
        content: [
          {
            type: 'text',
            text: `MCP tool "${exposedName}" failed: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      };
    }
  }

  getStatus(): McpServerStatus[] {
    return [...this.clients.values()].map((client) => ({
      name: client.config.name,
      transport: client.transport,
      connected: client.isConnected(),
      isComputerUse: Boolean(client.config.isComputerUse),
      toolCount: client.getTools().length,
      error: client.getLastError(),
    }));
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.clients.values()].map((c) => c.close()));
    this.toolIndex.clear();
  }
}
