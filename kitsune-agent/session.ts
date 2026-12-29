import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ContentBlock, Message, PermissionMode, SessionMeta } from './types';
import { contentToPlainText } from './types';

type SessionRecord =
  | {
      type: 'meta';
      id: string;
      cwd: string;
      createdAt: number;
      updatedAt: number;
      title?: string;
      model?: string;
      permissionMode?: PermissionMode;
    }
  | {
      type: 'meta_update';
      updatedAt: number;
      title?: string;
      model?: string;
      permissionMode?: PermissionMode;
      lastContextTokens?: number;
      lastEstimatedTokens?: number;
    }
  | {
      type: 'message';
      message: Message;
    }
  | {
      type: 'compaction';
      summary: string;
      keptMessages: Message[];
      timestamp: number;
    };

export function resolveSessionsDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = String(env.KITSUNE_SESSION_DIR || env.KITSUNE_SESSIONS_DIR || '').trim();
  if (explicit) return path.resolve(explicit);
  const dataDir = String(env.KITSUNE_DATA_DIR || env.JAY_HOME || '').trim();
  if (dataDir) return path.join(path.resolve(dataDir), 'kitsune-sessions');
  return path.join(os.homedir(), '.kitsune', 'sessions');
}

export function generateSessionId(): string {
  const ts = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  const rand = crypto.randomBytes(4).toString('hex');
  return `ks_${ts}_${rand}`;
}

function sanitizeSessionId(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x3000 && code <= 0x9fff) cjk++;
  }
  const nonCjk = text.length - cjk;
  return Math.ceil(cjk * 0.75 + nonCjk / 4);
}

export function estimateMessageTokens(msg: Message): number {
  let tokens = 6; // per-message framing overhead
  if (typeof msg.content === 'string') {
    tokens += estimateTextTokens(msg.content);
  } else {
    for (const block of msg.content) {
      if (block.type === 'text') {
        tokens += estimateTextTokens(block.text);
      } else if (block.type === 'image') {
        tokens += 1000; // typical multimodal image token footprint
      }
    }
  }
  if (msg.thinking) tokens += estimateTextTokens(msg.thinking);
  if (msg.toolCalls) {
    for (const tc of msg.toolCalls) {
      tokens += estimateTextTokens(tc.name) + estimateTextTokens(tc.rawArguments ?? JSON.stringify(tc.arguments));
    }
  }
  return tokens;
}

export function estimateMessagesTokens(messages: Message[]): number {
  let total = 0;
  for (const m of messages) total += estimateMessageTokens(m);
  return total;
}

/**
 * Strips bulky base64 image payloads from older messages before saving or compacting
 * when desired, while keeping a clear placeholder.
 */
function summarizeBlockForCompact(blocks: string | ContentBlock[]): string {
  return contentToPlainText(blocks).replace(/\s+/g, ' ').trim();
}

export function buildDeterministicCompactionSummary(olderMessages: Message[]): string {
  const lines: string[] = [
    '[Compacted conversation summary — earlier turns condensed to save context]:',
  ];
  for (const m of olderMessages) {
    if (m.role === 'system') continue;
    const text = summarizeBlockForCompact(m.content);
    if (m.role === 'user') {
      lines.push(`- User: ${text.slice(0, 260)}${text.length > 260 ? '...' : ''}`);
    } else if (m.role === 'assistant') {
      const toolPart =
        m.toolCalls && m.toolCalls.length > 0
          ? ` [tools: ${m.toolCalls.map((t) => t.name).join(', ')}]`
          : '';
      lines.push(`- Assistant${toolPart}: ${text.slice(0, 260)}${text.length > 260 ? '...' : ''}`);
    } else if (m.role === 'tool') {
      lines.push(
        `- Tool(${m.toolName ?? 'tool'}${m.isError ? ', error' : ''}): ${text.slice(0, 180)}${text.length > 180 ? '...' : ''}`,
      );
    }
  }
  const joined = lines.join('\n');
  return joined.length > 6000
    ? `${joined.slice(0, 2000)}\n...[middle of summary truncated]...\n${joined.slice(-4000)}`
    : joined;
}

/**
 * Derives a clean human-readable session title from the first user prompt,
 * stripping Kitsune host XML wrappers (`<agent-dispatch>`, `<kswarm-session>`, `<handover>`).
 */
export function deriveSessionTitle(raw: string): string {
  let cleaned = String(raw ?? '');
  cleaned = cleaned
    .replace(/<agent-dispatch\b[^>]*>[\s\S]*?<\/agent-dispatch>/gi, ' ')
    .replace(/<kswarm-session\b[^>]*>[\s\S]*?<\/kswarm-session>/gi, ' ')
    .replace(/<handover\b[^>]*>[\s\S]*?<\/handover>/gi, ' ')
    .replace(/<session-ref\b[^>]*\/?>/gi, ' ')
    .replace(/<\/?kswarm-goal\b[^>]*>/gi, ' ');
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    cleaned = String(raw ?? '').replace(/\s+/g, ' ').trim();
  }
  return cleaned.slice(0, 72);
}

export class SessionStore {
  readonly id: string;
  readonly filePath: string;
  private meta: SessionMeta;
  private messages: Message[];
  private readonly persist: boolean;
  private headerWritten: boolean;

  constructor(opts: {
    id?: string;
    cwd: string;
    sessionsDir?: string;
    model?: string;
    permissionMode?: PermissionMode;
    title?: string;
    lastContextTokens?: number;
    lastEstimatedTokens?: number;
    persist?: boolean;
    initialMessages?: Message[];
    createdAt?: number;
    updatedAt?: number;
  }) {
    this.id = sanitizeSessionId(opts.id ?? generateSessionId());
    this.persist = opts.persist ?? true;
    const dir = opts.sessionsDir ?? resolveSessionsDir();
    this.filePath = path.join(dir, `${this.id}.jsonl`);
    this.messages = opts.initialMessages ? [...opts.initialMessages] : [];

    const now = Date.now();
    this.meta = {
      id: this.id,
      cwd: path.resolve(opts.cwd),
      createdAt: opts.createdAt ?? now,
      updatedAt: opts.updatedAt ?? now,
      title: opts.title,
      model: opts.model,
      permissionMode: opts.permissionMode,
      lastContextTokens: opts.lastContextTokens,
      lastEstimatedTokens: opts.lastEstimatedTokens,
      messageCount: this.messages.length,
      estimatedTokens: estimateMessagesTokens(this.messages),
    };

    this.headerWritten = this.persist && fs.existsSync(this.filePath);
  }

  private ensureHeader(): void {
    if (!this.persist || this.headerWritten) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.appendFileSync(
      this.filePath,
      `${JSON.stringify({
        type: 'meta',
        id: this.meta.id,
        cwd: this.meta.cwd,
        createdAt: this.meta.createdAt,
        updatedAt: this.meta.updatedAt,
        title: this.meta.title,
        model: this.meta.model,
        permissionMode: this.meta.permissionMode,
      })}\n`,
      'utf8',
    );
    this.headerWritten = true;
  }

  private writeRecord(record: SessionRecord): void {
    if (!this.persist) return;
    this.ensureHeader();
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.appendFileSync(this.filePath, `${JSON.stringify(record)}\n`, 'utf8');
  }

  getMeta(): SessionMeta {
    return {
      ...this.meta,
      messageCount: this.messages.length,
      estimatedTokens: estimateMessagesTokens(this.messages),
    };
  }

  getMessages(): Message[] {
    return this.messages;
  }

  updateMeta(patch: {
    title?: string;
    model?: string;
    permissionMode?: PermissionMode;
    lastContextTokens?: number;
    lastEstimatedTokens?: number;
  }): void {
    this.meta.updatedAt = Date.now();
    if (patch.title !== undefined) this.meta.title = patch.title;
    if (patch.model !== undefined) this.meta.model = patch.model;
    if (patch.permissionMode !== undefined) this.meta.permissionMode = patch.permissionMode;
    if (patch.lastContextTokens !== undefined) this.meta.lastContextTokens = patch.lastContextTokens;
    if (patch.lastEstimatedTokens !== undefined) {
      this.meta.lastEstimatedTokens = patch.lastEstimatedTokens;
    }
    if (this.headerWritten || this.messages.length > 0) {
      this.writeRecord({
        type: 'meta_update',
        updatedAt: this.meta.updatedAt,
        ...patch,
      });
    }
  }

  appendMessage(message: Message): void {
    const stamped: Message = { ...message, timestamp: message.timestamp ?? Date.now() };
    this.messages.push(stamped);
    this.meta.updatedAt = stamped.timestamp!;
    this.meta.messageCount = this.messages.length;
    this.meta.estimatedTokens = estimateMessagesTokens(this.messages);

    if (!this.meta.title && stamped.role === 'user') {
      const cleanTitle = deriveSessionTitle(contentToPlainText(stamped.content));
      if (cleanTitle) {
        this.meta.title = cleanTitle;
        if (this.headerWritten) {
          this.writeRecord({
            type: 'meta_update',
            updatedAt: this.meta.updatedAt,
            title: this.meta.title,
          });
        }
      }
    }

    this.writeRecord({ type: 'message', message: stamped });
  }

  clearMessages(): void {
    this.messages = [];
    this.meta.updatedAt = Date.now();
    this.meta.messageCount = 0;
    this.meta.estimatedTokens = 0;
    this.meta.lastContextTokens = 0;
    this.meta.lastEstimatedTokens = 0;
    this.writeRecord({
      type: 'compaction',
      summary: '',
      keptMessages: [],
      timestamp: this.meta.updatedAt,
    });
  }

  /**
   * Compacts older conversation turns into a single concise summary message,
   * preserving the most recent `keepRecent` messages without splitting tool_call/tool pairs.
   */
  async compact(opts?: {
    keepRecent?: number;
    aggressive?: boolean;
    summarizer?: (olderMessages: Message[]) => Promise<string>;
    signal?: AbortSignal;
  }): Promise<{
    compacted: boolean;
    beforeCount: number;
    afterCount: number;
    beforeTokens: number;
    afterTokens: number;
    summary: string;
  }> {
    let keepRecent = Math.max(1, opts?.keepRecent ?? 6);
    const beforeCount = this.messages.length;
    const beforeTokens = estimateMessagesTokens(this.messages);

    if (this.messages.length <= keepRecent && opts?.aggressive && this.messages.length > 2) {
      keepRecent = Math.max(1, Math.min(2, this.messages.length - 1));
    }

    if (this.messages.length <= keepRecent) {
      return {
        compacted: false,
        beforeCount,
        afterCount: beforeCount,
        beforeTokens,
        afterTokens: beforeTokens,
        summary: '',
      };
    }

    // Never start the kept slice in the middle of a tool-result sequence
    let splitIdx = this.messages.length - keepRecent;
    while (splitIdx > 0 && this.messages[splitIdx]?.role === 'tool') {
      splitIdx--;
    }
    if (splitIdx <= 0) {
      if (opts?.aggressive && this.messages.length > 1) {
        // Emergency fallback: compact everything except the latest user message (or latest turn)
        let lastUserIdx = -1;
        for (let i = this.messages.length - 1; i >= 1; i--) {
          if (this.messages[i]?.role === 'user') {
            lastUserIdx = i;
            break;
          }
        }
        if (lastUserIdx > 0) {
          splitIdx = lastUserIdx;
        }
      }
      if (splitIdx <= 0) {
        return {
          compacted: false,
          beforeCount,
          afterCount: beforeCount,
          beforeTokens,
          afterTokens: beforeTokens,
          summary: '',
        };
      }
    }

    const older = this.messages.slice(0, splitIdx);
    const kept = this.messages.slice(splitIdx);

    let summary: string;
    if (opts?.summarizer) {
      try {
        summary = (await opts.summarizer(older)).trim();
        if (!summary) {
          summary = buildDeterministicCompactionSummary(older);
        }
      } catch (err) {
        if (opts.signal?.aborted) throw err;
        summary = buildDeterministicCompactionSummary(older);
      }
    } else {
      summary = buildDeterministicCompactionSummary(older);
    }

    const appendedAfter = this.messages.slice(beforeCount);
    const keptWithAppended = [...kept, ...appendedAfter];

    const summaryMsg: Message = {
      role: 'user',
      content: summary,
      timestamp: Date.now(),
    };
    this.messages = [summaryMsg, ...keptWithAppended];
    this.meta.updatedAt = Date.now();
    this.meta.messageCount = this.messages.length;
    this.meta.estimatedTokens = estimateMessagesTokens(this.messages);

    this.writeRecord({
      type: 'compaction',
      summary,
      keptMessages: keptWithAppended,
      timestamp: this.meta.updatedAt,
    });

    return {
      compacted: true,
      beforeCount,
      afterCount: this.messages.length,
      beforeTokens,
      afterTokens: this.meta.estimatedTokens,
      summary,
    };
  }

  /** `readOnly` skips crash repair, which appends to a file another process may still be writing. */
  static load(
    sessionId: string,
    sessionsDir?: string,
    opts?: { readOnly?: boolean },
  ): SessionStore | null {
    const dir = sessionsDir ?? resolveSessionsDir();
    const safeId = sanitizeSessionId(sessionId);
    const filePath = path.join(dir, `${safeId}.jsonl`);
    if (!fs.existsSync(filePath)) return null;

    const raw = fs.readFileSync(filePath, 'utf8');
    // If an interrupted write left a partial line without trailing newline,
    // terminate it so future append-only writes never concatenate onto the broken line.
    if (!opts?.readOnly && raw.length > 0 && !raw.endsWith('\n')) {
      try {
        fs.appendFileSync(filePath, '\n', 'utf8');
      } catch {
        // Ignore read-only filesystem error
      }
    }
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);

    let cwd = process.cwd();
    let createdAt = Date.now();
    let updatedAt = createdAt;
    let title: string | undefined;
    let model: string | undefined;
    let permissionMode: PermissionMode | undefined;
    let lastContextTokens: number | undefined;
    let lastEstimatedTokens: number | undefined;
    let messages: Message[] = [];

    for (const line of lines) {
      let rec: SessionRecord;
      try {
        rec = JSON.parse(line) as SessionRecord;
      } catch {
        // Ignore truncated last line from an interrupted write
        continue;
      }
      if (rec.type === 'meta') {
        cwd = rec.cwd || cwd;
        createdAt = rec.createdAt || createdAt;
        updatedAt = rec.updatedAt || updatedAt;
        if (rec.title) title = rec.title;
        if (rec.model) model = rec.model;
        if (rec.permissionMode) permissionMode = rec.permissionMode;
      } else if (rec.type === 'meta_update') {
        if (rec.updatedAt) updatedAt = rec.updatedAt;
        if (rec.title !== undefined) title = rec.title;
        if (rec.model !== undefined) model = rec.model;
        if (rec.permissionMode !== undefined) permissionMode = rec.permissionMode;
        if (rec.lastContextTokens !== undefined) lastContextTokens = rec.lastContextTokens;
        if (rec.lastEstimatedTokens !== undefined) lastEstimatedTokens = rec.lastEstimatedTokens;
      } else if (rec.type === 'message' && rec.message) {
        messages.push(rec.message);
        if (rec.message.timestamp) updatedAt = rec.message.timestamp;
      } else if (rec.type === 'compaction') {
        messages = rec.summary
          ? [{ role: 'user', content: rec.summary, timestamp: rec.timestamp }, ...rec.keptMessages]
          : [...rec.keptMessages];
        lastContextTokens = undefined;
        lastEstimatedTokens = undefined;
        if (rec.timestamp) updatedAt = rec.timestamp;
      }
    }

    // Repair dangling tool_calls at the tail of the session (e.g. crash before tool results were written)
    if (!opts?.readOnly && messages.length > 0) {
      let lastNonToolIdx = messages.length - 1;
      while (lastNonToolIdx >= 0 && messages[lastNonToolIdx]?.role === 'tool') {
        lastNonToolIdx--;
      }
      const tailAssistant = lastNonToolIdx >= 0 ? messages[lastNonToolIdx] : undefined;
      if (
        tailAssistant &&
        tailAssistant.role === 'assistant' &&
        tailAssistant.toolCalls &&
        tailAssistant.toolCalls.length > 0
      ) {
        const answeredCounts = new Map<string, number>();
        for (let i = lastNonToolIdx + 1; i < messages.length; i++) {
          const id = messages[i]?.toolCallId;
          if (id) answeredCounts.set(id, (answeredCounts.get(id) ?? 0) + 1);
        }
        const repairedToolMessages: Message[] = [];
        for (const tc of tailAssistant.toolCalls) {
          const remaining = answeredCounts.get(tc.id) ?? 0;
          if (remaining > 0) {
            answeredCounts.set(tc.id, remaining - 1);
          } else {
            repairedToolMessages.push({
              role: 'tool',
              toolCallId: tc.id,
              toolName: tc.name,
              content: 'Tool execution interrupted before completion.',
              isError: true,
              timestamp: updatedAt,
            });
          }
        }
        if (repairedToolMessages.length > 0) {
          messages.push(...repairedToolMessages);
          try {
            const payload = repairedToolMessages
              .map((message) => JSON.stringify({ type: 'message', message }))
              .join('\n');
            fs.appendFileSync(filePath, `${payload}\n`, 'utf8');
          } catch {
            // Keep repaired tool results in memory even if the session file is read-only
          }
        }
      }
    }

    return new SessionStore({
      id: safeId,
      cwd,
      sessionsDir: dir,
      model,
      permissionMode,
      title,
      lastContextTokens,
      lastEstimatedTokens,
      persist: true,
      initialMessages: messages,
      createdAt,
      updatedAt,
    });
  }

  static list(sessionsDir?: string, opts?: { cwd?: string; limit?: number }): SessionMeta[] {
    const dir = sessionsDir ?? resolveSessionsDir();
    if (!fs.existsSync(dir)) return [];

    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => f.slice(0, -6));

    const results: SessionMeta[] = [];
    const filterCwd = opts?.cwd
      ? process.platform === 'win32'
        ? path.resolve(opts.cwd).toLowerCase()
        : path.resolve(opts.cwd)
      : null;

    for (const id of files) {
      const loaded = SessionStore.load(id, dir, { readOnly: true });
      if (!loaded) continue;
      const meta = loaded.getMeta();
      if (filterCwd) {
        const metaCwd =
          process.platform === 'win32'
            ? path.resolve(meta.cwd).toLowerCase()
            : path.resolve(meta.cwd);
        if (metaCwd !== filterCwd) continue;
      }
      results.push(meta);
    }

    results.sort((a, b) => b.updatedAt - a.updatedAt);
    return opts?.limit ? results.slice(0, opts.limit) : results;
  }
}
