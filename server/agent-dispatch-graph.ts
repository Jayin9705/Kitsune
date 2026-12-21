import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  formatDispatchModelLabel,
  type DispatchBoardNote,
  type DispatchBoardNoteKind,
  type DispatchDeadLetterSummary,
  type DispatchTaskNode,
  type DispatchVerifyResult,
  type KswarmBoardMember,
  type KswarmBoardPayload,
  type KswarmBoardPlan,
  type KswarmBoardPlanThread,
  type KswarmBoardPost,
  type KswarmSubAgent,
  type KswarmSubAgentTool,
} from '../shared/dispatch-types';
import {
  extractBoardMentions,
  formatSwarmTimestamp,
  parseSwarmTimestamp,
  sanitizeSwarmMemberName,
  summarizeSwarmTaskTitle,
} from './swarm-command';

const REPORTS_FILENAME = 'agent-dispatch-reports.json';
const BOARD_JSONL_FILENAME = 'agent-dispatch-board.jsonl';
const DEFAULT_MAX_BOARD_JSONL_LINES = 2000;
const DEFAULT_SAVE_DEBOUNCE_MS = 120;
const MAX_DEAD_LETTERS_PER_PARENT = 50;
const MAX_NOTES_PER_PARENT = 200;

// ============================================================================
// PersistentReportQueue
// ============================================================================

export interface QueuedWorkerReport<TPayload = Record<string, unknown>> {
  id: string;
  parentSessionKey: string;
  workerSessionKey: string;
  targetAlias: string;
  payload: TPayload;
  attempts: number;
  createdAt: number;
  lastAttemptAt?: number;
  lastError?: string;
}

export interface DeadLetterReport<TPayload = Record<string, unknown>>
  extends DispatchDeadLetterSummary {
  parentSessionKey: string;
  attempts: number;
  payload?: TPayload;
}

export interface EnqueueWorkerReportInput<TPayload = Record<string, unknown>> {
  id?: string;
  workerSessionKey: string;
  targetAlias: string;
  payload: TPayload;
  createdAt?: number;
}

export interface RequeueResult<TPayload = Record<string, unknown>> {
  deadLettered: boolean;
  report?: QueuedWorkerReport<TPayload>;
  deadLetter?: DeadLetterReport<TPayload>;
}

interface PersistedReportsFile<TPayload = Record<string, unknown>> {
  version: 1;
  pendingReportsByParent: Record<string, QueuedWorkerReport<TPayload>[]>;
  deadLettersByParent: Record<string, DeadLetterReport<TPayload>[]>;
}

function generateId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function writeFileAtomically(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    // Windows fallback when destination is briefly locked by antivirus/reader
    try {
      fs.copyFileSync(tmpPath, filePath);
    } finally {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup failure
      }
    }
  }
}

export class PersistentReportQueue<TPayload = Record<string, unknown>> {
  private readonly filePath: string;
  private readonly debounceMs: number;
  private pendingReportsByParent = new Map<string, QueuedWorkerReport<TPayload>[]>();
  private deadLettersByParent = new Map<string, DeadLetterReport<TPayload>[]>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(homeDir: string, options?: { debounceMs?: number }) {
    this.filePath = path.join(homeDir, REPORTS_FILENAME);
    this.debounceMs = Math.max(0, options?.debounceMs ?? DEFAULT_SAVE_DEBOUNCE_MS);
  }

  load(): void {
    this.pendingReportsByParent.clear();
    this.deadLettersByParent.clear();

    if (!fs.existsSync(this.filePath)) {
      return;
    }

    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as Partial<PersistedReportsFile<TPayload>>;
      if (parsed.pendingReportsByParent && typeof parsed.pendingReportsByParent === 'object') {
        for (const [parentKey, list] of Object.entries(parsed.pendingReportsByParent)) {
          if (Array.isArray(list) && list.length > 0) {
            this.pendingReportsByParent.set(parentKey, list.map((item) => ({ ...item })));
          }
        }
      }
      if (parsed.deadLettersByParent && typeof parsed.deadLettersByParent === 'object') {
        for (const [parentKey, list] of Object.entries(parsed.deadLettersByParent)) {
          if (Array.isArray(list) && list.length > 0) {
            this.deadLettersByParent.set(
              parentKey,
              list.slice(-MAX_DEAD_LETTERS_PER_PARENT).map((item) => ({ ...item })),
            );
          }
        }
      }
    } catch {
      // Corrupt or unreadable state file: start clean rather than crashing startup.
    }
  }

  enqueue(
    parentSessionKey: string,
    input: EnqueueWorkerReportInput<TPayload>,
  ): QueuedWorkerReport<TPayload> {
    const report: QueuedWorkerReport<TPayload> = {
      id: input.id?.trim() || generateId('rep'),
      parentSessionKey,
      workerSessionKey: input.workerSessionKey,
      targetAlias: input.targetAlias,
      payload: input.payload,
      attempts: 0,
      createdAt: input.createdAt ?? Date.now(),
    };
    const list = this.pendingReportsByParent.get(parentSessionKey) ?? [];
    list.push(report);
    this.pendingReportsByParent.set(parentSessionKey, list);
    this.scheduleSave();
    return report;
  }

  peek(parentSessionKey: string): QueuedWorkerReport<TPayload> | undefined {
    const list = this.pendingReportsByParent.get(parentSessionKey);
    return list && list.length > 0 ? list[0] : undefined;
  }

  getPending(parentSessionKey: string): QueuedWorkerReport<TPayload>[] {
    const list = this.pendingReportsByParent.get(parentSessionKey);
    return list ? [...list] : [];
  }

  getPendingParents(): string[] {
    return Array.from(this.pendingReportsByParent.keys());
  }

  ack(parentSessionKey: string, id?: string): boolean {
    const list = this.pendingReportsByParent.get(parentSessionKey);
    if (!list || list.length === 0) return false;
    const idx = id ? list.findIndex((item) => item.id === id) : 0;
    if (idx < 0) return false;
    list.splice(idx, 1);
    if (list.length === 0) {
      this.pendingReportsByParent.delete(parentSessionKey);
    }
    this.scheduleSave();
    return true;
  }

  requeueOrDeadLetter(
    parentSessionKey: string,
    id: string,
    error: string,
    maxAttempts = 3,
  ): RequeueResult<TPayload> {
    const list = this.pendingReportsByParent.get(parentSessionKey);
    if (!list || list.length === 0) {
      return { deadLettered: false };
    }
    const idx = list.findIndex((item) => item.id === id);
    if (idx < 0) {
      return { deadLettered: false };
    }

    const [item] = list.splice(idx, 1);
    const limit = Math.max(1, Math.floor(maxAttempts));
    const now = Date.now();
    item.attempts += 1;
    item.lastAttemptAt = now;
    item.lastError = error;

    if (item.attempts >= limit) {
      if (list.length === 0) {
        this.pendingReportsByParent.delete(parentSessionKey);
      }
      const deadLetter: DeadLetterReport<TPayload> = {
        id: item.id,
        parentSessionKey,
        workerSessionKey: item.workerSessionKey,
        targetAlias: item.targetAlias,
        error,
        attempts: item.attempts,
        failedAt: now,
        payload: item.payload,
      };
      const dlList = this.deadLettersByParent.get(parentSessionKey) ?? [];
      dlList.push(deadLetter);
      if (dlList.length > MAX_DEAD_LETTERS_PER_PARENT) {
        dlList.splice(0, dlList.length - MAX_DEAD_LETTERS_PER_PARENT);
      }
      this.deadLettersByParent.set(parentSessionKey, dlList);
      this.scheduleSave();
      return { deadLettered: true, deadLetter };
    }

    // Requeue at the back so other reports for the same parent are not starved.
    list.push(item);
    this.pendingReportsByParent.set(parentSessionKey, list);
    this.scheduleSave();
    return { deadLettered: false, report: item };
  }

  getDeadLetters(parentSessionKey?: string): DeadLetterReport<TPayload>[] {
    if (parentSessionKey) {
      const list = this.deadLettersByParent.get(parentSessionKey);
      return list ? [...list] : [];
    }
    const all: DeadLetterReport<TPayload>[] = [];
    for (const list of this.deadLettersByParent.values()) {
      all.push(...list);
    }
    return all.sort((a, b) => a.failedAt - b.failedAt);
  }

  /** Remove queued reports and dead letters for a parent session. */
  clearParent(parentSessionKey: string): void {
    const hadPending = this.pendingReportsByParent.delete(parentSessionKey);
    const hadDeadLetters = this.deadLettersByParent.delete(parentSessionKey);
    if (hadPending || hadDeadLetters) this.scheduleSave();
  }

  flush(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const payload: PersistedReportsFile<TPayload> = {
      version: 1,
      pendingReportsByParent: Object.fromEntries(this.pendingReportsByParent.entries()),
      deadLettersByParent: Object.fromEntries(this.deadLettersByParent.entries()),
    };
    try {
      writeFileAtomically(this.filePath, JSON.stringify(payload, null, 2));
    } catch {
      // Best-effort persistence; do not crash dispatch loop on disk errors.
    }
  }

  private scheduleSave(): void {
    if (this.debounceMs === 0) {
      this.flush();
      return;
    }
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, this.debounceMs);
    if (typeof this.saveTimer.unref === 'function') {
      this.saveTimer.unref();
    }
  }
}

// ============================================================================
// DispatchTaskGraph
// ============================================================================

export interface AddDispatchTaskInput {
  parentSessionKey: string;
  taskId?: string;
  targetAlias: string;
  task: string;
  context?: string;
  dependsOn?: string[];
  claimedFiles?: string[];
  workerSessionKey?: string;
}

export interface SettleDispatchTaskInput {
  status: 'completed' | 'failed' | 'stopped';
  summary?: string;
  error?: string;
  verifyResult?: DispatchVerifyResult | null;
}

const RETRY_SUFFIX_RE = /[-_](?:retry|fallback|reassign)(?:[-_a-z0-9]*)?$/i;
const LEADING_RETRY_PREFIX_RE =
  /^(?:\[(?:retry|reassigned|fallback)\]\s*|(?:retry|re-?run|reassigned|fallback)\s*[:\-—]\s*|(?:重试|改派)\s*[:：\-—]?\s*)/i;

function normalizeClaimedFilePath(filePath: string): string {
  return filePath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '')
    .toLowerCase();
}

function isRetryTaskIdVariant(candidateId: string, baseId: string): boolean {
  if (!baseId || !candidateId || candidateId === baseId) return false;
  for (const sep of ['-', '_']) {
    for (const kw of ['retry', 'fallback', 'reassign']) {
      if (candidateId.startsWith(`${baseId}${sep}${kw}`)) {
        return true;
      }
    }
  }
  return false;
}

function normalizeTaskTitleForMatch(rawTask: string): string {
  if (typeof rawTask !== 'string') return '';
  const firstLine =
    rawTask
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) =>
        line
          .trim()
          .replace(/^#{1,6}\s+/, '')
          .replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/[*_`~]/g, '')
          .replace(/\s+/g, ' ')
          .trim(),
      )
      .find(Boolean) ?? '';
  return firstLine.replace(LEADING_RETRY_PREFIX_RE, '').trim().toLowerCase();
}

function normalizeTaskPrefixForMatch(rawTask: string): string {
  if (typeof rawTask !== 'string') return '';
  return rawTask
    .replace(/\s+/g, ' ')
    .trim()
    .replace(LEADING_RETRY_PREFIX_RE, '')
    .trim()
    .toLowerCase()
    .slice(0, 160);
}

/**
 * Determines whether a newly dispatched task replaces an earlier `failed` task
 * via (1) full claimed-files coverage, (2) retry/reassign taskId naming pattern,
 * or (3) matching normalized task title/description prefix.
 */
export function doesTaskSupersedeFailed(
  failedTask: Pick<DispatchTaskNode, 'taskId' | 'status' | 'task' | 'claimedFiles'>,
  replacementTask: Pick<DispatchTaskNode, 'taskId' | 'task' | 'dependsOn' | 'claimedFiles'>,
): boolean {
  if (failedTask.status !== 'failed') return false;
  if (replacementTask.taskId && failedTask.taskId === replacementTask.taskId) return false;
  if (
    Array.isArray(replacementTask.dependsOn) &&
    replacementTask.dependsOn.includes(failedTask.taskId)
  ) {
    return false;
  }

  // 1) Same or superset claimedFiles (non-empty failedTask.claimedFiles fully covered)
  const failedFiles = (failedTask.claimedFiles ?? [])
    .map(normalizeClaimedFilePath)
    .filter(Boolean);
  const newFiles = (replacementTask.claimedFiles ?? [])
    .map(normalizeClaimedFilePath)
    .filter(Boolean);
  if (failedFiles.length > 0 && newFiles.length > 0) {
    const newFileSet = new Set(newFiles);
    if (failedFiles.every((f) => newFileSet.has(f))) {
      return true;
    }
  }

  // 2) Retry / reassign taskId naming pattern (e.g. `ui-shell` -> `ui-shell-retry`, `ui-shell_retry_2`)
  const oldId = failedTask.taskId.trim().toLowerCase();
  const newId = replacementTask.taskId.trim().toLowerCase();
  if (oldId && newId) {
    if (isRetryTaskIdVariant(newId, oldId)) {
      return true;
    }
    const baseOld = oldId.replace(RETRY_SUFFIX_RE, '');
    if (baseOld && baseOld !== oldId && (newId === baseOld || isRetryTaskIdVariant(newId, baseOld))) {
      return true;
    }
  }

  // 3) Matching normalized task title or leading task description prefix
  const oldTitle = normalizeTaskTitleForMatch(failedTask.task);
  const newTitle = normalizeTaskTitleForMatch(replacementTask.task);
  if (oldTitle.length >= 6 && oldTitle === newTitle) {
    return true;
  }
  const oldPrefix = normalizeTaskPrefixForMatch(failedTask.task);
  const newPrefix = normalizeTaskPrefixForMatch(replacementTask.task);
  if (oldPrefix.length >= 24 && oldPrefix === newPrefix) {
    return true;
  }

  return false;
}

export class DispatchTaskGraph {
  private tasksByParent = new Map<string, Map<string, DispatchTaskNode>>();

  addTask(input: AddDispatchTaskInput): DispatchTaskNode {
    const parentSessionKey = input.parentSessionKey.trim();
    const taskId = input.taskId?.trim() || generateId('task');
    const dependsOn = Array.from(
      new Set((input.dependsOn ?? []).map((d) => d.trim()).filter(Boolean)),
    );

    if (dependsOn.includes(taskId)) {
      throw new Error(`Dependency cycle detected: task "${taskId}" cannot depend on itself.`);
    }

    let parentMap = this.tasksByParent.get(parentSessionKey);
    if (!parentMap) {
      parentMap = new Map<string, DispatchTaskNode>();
      this.tasksByParent.set(parentSessionKey, parentMap);
    }

    // Guard against silently overwriting an active/queued/blocked node with the same taskId.
    const existingSame = parentMap.get(taskId);
    if (
      existingSame &&
      (existingSame.status === 'running' ||
        existingSame.status === 'pending' ||
        existingSame.status === 'blocked')
    ) {
      throw new Error(
        `Task "${taskId}" already exists with active status "${existingSame.status}".`,
      );
    }

    // Check whether adding taskId -> dependsOn introduces a cycle in the existing graph.
    if (this.wouldCreateCycle(parentMap, taskId, dependsOn)) {
      throw new Error(
        `Dependency cycle detected while adding task "${taskId}" with dependencies [${dependsOn.join(', ')}].`,
      );
    }

    const now = Date.now();
    const allDepsCompleted = this.areDependenciesCompleted(parentMap, dependsOn);
    const node: DispatchTaskNode = {
      taskId,
      parentSessionKey,
      targetAlias: input.targetAlias,
      workerSessionKey: input.workerSessionKey,
      status: dependsOn.length === 0 || allDepsCompleted ? 'pending' : 'blocked',
      dependsOn,
      task: input.task,
      context: input.context,
      claimedFiles: input.claimedFiles ? [...input.claimedFiles] : undefined,
      verifyResult: null,
      createdAt: now,
      updatedAt: now,
    };

    parentMap.set(taskId, node);

    // Automatically mark earlier matching failed tasks as superseded by this replacement task.
    for (const existing of parentMap.values()) {
      if (existing.taskId === taskId || existing.status !== 'failed') continue;
      if (doesTaskSupersedeFailed(existing, node)) {
        existing.status = 'superseded';
        existing.supersededBy = taskId;
        existing.updatedAt = now;
      }
    }

    return { ...node };
  }

  markSuperseded(
    parentSessionKey: string,
    failedTaskId: string,
    supersededByTaskId: string,
  ): DispatchTaskNode | null {
    const parentMap = this.tasksByParent.get(parentSessionKey);
    const node = parentMap?.get(failedTaskId);
    const replacementId = supersededByTaskId.trim();
    if (!node || !replacementId || failedTaskId === replacementId) return null;
    if (node.status !== 'failed') return null;
    node.status = 'superseded';
    node.supersededBy = replacementId;
    node.updatedAt = Date.now();
    return { ...node };
  }

  hasMatchingFailedTask(
    parentSessionKey: string,
    candidate: Pick<DispatchTaskNode, 'taskId' | 'task' | 'dependsOn' | 'claimedFiles'>,
  ): boolean {
    const parentMap = this.tasksByParent.get(parentSessionKey);
    if (!parentMap) return false;
    for (const existing of parentMap.values()) {
      if (existing.status === 'failed' && doesTaskSupersedeFailed(existing, candidate)) {
        return true;
      }
    }
    return false;
  }

  markRunning(
    parentSessionKey: string,
    taskId: string,
    workerSessionKey: string,
    claimedFiles?: string[],
  ): DispatchTaskNode | null {
    const node = this.tasksByParent.get(parentSessionKey)?.get(taskId);
    if (!node) return null;
    node.status = 'running';
    node.workerSessionKey = workerSessionKey;
    if (claimedFiles) {
      node.claimedFiles = [...claimedFiles];
    }
    node.updatedAt = Date.now();
    return { ...node };
  }

  markSettled(
    parentSessionKey: string,
    taskId: string,
    outcome: SettleDispatchTaskInput,
  ): { task: DispatchTaskNode | null; unblockedTasks: DispatchTaskNode[] } {
    const parentMap = this.tasksByParent.get(parentSessionKey);
    const node = parentMap?.get(taskId);
    if (!parentMap || !node) {
      return { task: null, unblockedTasks: [] };
    }

    const now = Date.now();
    node.status = outcome.status;
    node.updatedAt = now;
    if (outcome.summary !== undefined) {
      node.summary = outcome.summary;
    }
    if (outcome.error !== undefined) {
      node.error = outcome.error;
    }
    if (outcome.verifyResult !== undefined) {
      node.verifyResult = outcome.verifyResult;
    }

    const unblockedTasks: DispatchTaskNode[] = [];
    if (outcome.status === 'completed') {
      for (const candidate of parentMap.values()) {
        if (candidate.status !== 'blocked') continue;
        if (candidate.dependsOn.length === 0) continue;
        if (this.areDependenciesCompleted(parentMap, candidate.dependsOn)) {
          candidate.status = 'pending';
          candidate.updatedAt = now;
          unblockedTasks.push({ ...candidate });
        }
      }
    } else if (outcome.status === 'stopped') {
      // Stopped tasks are explicitly aborted (not retry-superseded like `failed`), so cascade
      // `stopped` to transitive `blocked` dependents so they never sit stuck forever.
      const queue = [taskId];
      const visited = new Set<string>([taskId]);
      while (queue.length > 0) {
        const stoppedId = queue.shift()!;
        for (const candidate of parentMap.values()) {
          if (candidate.status !== 'blocked' || visited.has(candidate.taskId)) continue;
          if (!candidate.dependsOn.includes(stoppedId)) continue;
          visited.add(candidate.taskId);
          candidate.status = 'stopped';
          candidate.error = `Upstream task "${stoppedId}" stopped.`;
          candidate.updatedAt = now;
          queue.push(candidate.taskId);
        }
      }
    }

    return {
      task: { ...node },
      unblockedTasks,
    };
  }

  getReadyTasks(parentSessionKey: string): DispatchTaskNode[] {
    const parentMap = this.tasksByParent.get(parentSessionKey);
    if (!parentMap) return [];
    const ready: DispatchTaskNode[] = [];
    for (const node of parentMap.values()) {
      if (node.status === 'pending' && this.areDependenciesCompleted(parentMap, node.dependsOn)) {
        ready.push({ ...node });
      }
    }
    return ready;
  }

  getTasks(parentSessionKey: string): DispatchTaskNode[] {
    const parentMap = this.tasksByParent.get(parentSessionKey);
    if (!parentMap) return [];
    return Array.from(parentMap.values(), (node) => ({ ...node }));
  }

  getTask(parentSessionKey: string, taskId: string): DispatchTaskNode | undefined {
    const node = this.tasksByParent.get(parentSessionKey)?.get(taskId);
    return node ? { ...node } : undefined;
  }

  clearParent(parentSessionKey: string): void {
    this.tasksByParent.delete(parentSessionKey);
  }

  private areDependenciesCompleted(
    parentMap: Map<string, DispatchTaskNode>,
    dependsOn: string[],
  ): boolean {
    if (dependsOn.length === 0) return true;
    for (const depId of dependsOn) {
      let dep = parentMap.get(depId);
      if (!dep) return false;
      if (dep.status === 'completed') continue;
      if (dep.status === 'superseded' && dep.supersededBy) {
        const visited = new Set<string>([depId]);
        while (
          dep &&
          dep.status === 'superseded' &&
          dep.supersededBy &&
          !visited.has(dep.supersededBy)
        ) {
          visited.add(dep.supersededBy);
          dep = parentMap.get(dep.supersededBy);
        }
        if (dep && dep.status === 'completed') continue;
      }
      return false;
    }
    return true;
  }

  private wouldCreateCycle(
    parentMap: Map<string, DispatchTaskNode>,
    newTaskId: string,
    newDependsOn: string[],
  ): boolean {
    // A cycle exists iff starting from any node in newDependsOn we can reach newTaskId
    // by following existing dependsOn edges.
    const visited = new Set<string>();
    const stack = [...newDependsOn];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (current === newTaskId) return true;
      if (visited.has(current)) continue;
      visited.add(current);
      const node = parentMap.get(current);
      if (!node) continue;
      for (const nextDep of node.dependsOn) {
        if (!visited.has(nextDep)) {
          stack.push(nextDep);
        }
      }
    }
    return false;
  }
}

// ============================================================================
// DispatchBlackboard
// ============================================================================

export interface PostBoardNoteInput {
  parentSessionKey: string;
  author: string;
  kind: DispatchBoardNoteKind;
  text: string;
  files?: string[];
  toAliases?: string[];
  all?: boolean;
}

export interface DispatchBlackboardOptions {
  maxNotesPerParent?: number;
  homeDir?: string;
  fileName?: string;
  maxPersistedLines?: number;
}

interface ParentBlackboardState {
  nextSeq: number;
  notes: DispatchBoardNote[];
}

export class DispatchBlackboard {
  private readonly maxNotesPerParent: number;
  private readonly maxPersistedLines: number;
  private readonly filePath: string | null;
  private persistedLineCount = 0;
  private boardsByParent = new Map<string, ParentBlackboardState>();

  constructor(optionsOrMax: number | DispatchBlackboardOptions = MAX_NOTES_PER_PARENT) {
    if (typeof optionsOrMax === 'number') {
      this.maxNotesPerParent = Math.max(1, Math.floor(optionsOrMax));
      this.maxPersistedLines = DEFAULT_MAX_BOARD_JSONL_LINES;
      this.filePath = null;
    } else {
      this.maxNotesPerParent = Math.max(
        1,
        Math.floor(optionsOrMax.maxNotesPerParent ?? MAX_NOTES_PER_PARENT),
      );
      this.maxPersistedLines = Math.max(
        1,
        Math.floor(optionsOrMax.maxPersistedLines ?? DEFAULT_MAX_BOARD_JSONL_LINES),
      );
      this.filePath = optionsOrMax.homeDir
        ? path.join(optionsOrMax.homeDir, optionsOrMax.fileName || BOARD_JSONL_FILENAME)
        : null;
      if (this.filePath) {
        this.load();
      }
    }
  }

  private load(): void {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    let raw = '';
    try {
      raw = fs.readFileSync(this.filePath, 'utf8');
    } catch {
      return;
    }
    const lines = raw.split(/\r?\n/);
    let nonEmptyLines = 0;
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      nonEmptyLines += 1;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const rec = parsed as Record<string, unknown>;
      const parentSessionKey =
        typeof rec.parentSessionKey === 'string' ? rec.parentSessionKey.trim() : '';
      const text = typeof rec.text === 'string' ? rec.text : '';
      const seq = typeof rec.seq === 'number' && Number.isFinite(rec.seq) ? Math.floor(rec.seq) : 0;
      if (!parentSessionKey || !text || seq <= 0) continue;

      let state = this.boardsByParent.get(parentSessionKey);
      if (!state) {
        state = { nextSeq: 1, notes: [] };
        this.boardsByParent.set(parentSessionKey, state);
      }
      if (seq >= state.nextSeq) {
        state.nextSeq = seq + 1;
      }
      const note: DispatchBoardNote = {
        id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : generateId('note'),
        seq,
        parentSessionKey,
        author: typeof rec.author === 'string' && rec.author.trim() ? rec.author.trim() : 'unknown',
        kind:
          rec.kind === 'note' ||
          rec.kind === 'decision' ||
          rec.kind === 'file-claim' ||
          rec.kind === 'alert'
            ? rec.kind
            : 'note',
        text,
        createdAt:
          typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)
            ? rec.createdAt
            : Date.now(),
      };
      if (Array.isArray(rec.files)) {
        const files = rec.files.filter((f): f is string => typeof f === 'string' && f.trim().length > 0);
        if (files.length > 0) note.files = files;
      }
      if (Array.isArray(rec.toAliases)) {
        const aliases = Array.from(
          new Set(
            rec.toAliases
              .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
              .map((a) => a.trim().toLowerCase()),
          ),
        );
        if (aliases.length > 0) note.toAliases = aliases;
      }
      if (rec.all === true) {
        note.all = true;
      }
      state.notes.push(note);
      if (state.notes.length > this.maxNotesPerParent) {
        state.notes.splice(0, state.notes.length - this.maxNotesPerParent);
      }
    }
    this.persistedLineCount = nonEmptyLines;
    if (this.persistedLineCount > this.maxPersistedLines) {
      this.compact();
    }
  }

  private compact(): void {
    if (!this.filePath) return;
    const lines: string[] = [];
    for (const state of this.boardsByParent.values()) {
      for (const note of state.notes) {
        lines.push(JSON.stringify(note));
      }
    }
    const content = lines.length > 0 ? `${lines.join('\n')}\n` : '';
    try {
      writeFileAtomically(this.filePath, content);
      this.persistedLineCount = lines.length;
    } catch {
      // Best-effort persistence; do not crash dispatch loop on disk errors.
    }
  }

  postNote(input: PostBoardNoteInput): DispatchBoardNote {
    const parentSessionKey = input.parentSessionKey.trim();
    let state = this.boardsByParent.get(parentSessionKey);
    if (!state) {
      state = { nextSeq: 1, notes: [] };
      this.boardsByParent.set(parentSessionKey, state);
    }

    const extracted = extractBoardMentions(input.text);
    const toAliases =
      Array.isArray(input.toAliases)
        ? Array.from(
            new Set(
              input.toAliases
                .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
                .map((a) => a.trim().toLowerCase()),
            ),
          )
        : extracted.toAliases;
    const all = input.all === true || (input.all === undefined && extracted.all);

    const note: DispatchBoardNote = {
      id: generateId('note'),
      seq: state.nextSeq++,
      parentSessionKey,
      author: input.author,
      kind: input.kind,
      text: input.text,
      files: input.files && input.files.length > 0 ? [...input.files] : undefined,
      ...(toAliases.length > 0 ? { toAliases } : {}),
      ...(all ? { all: true } : {}),
      createdAt: Date.now(),
    };

    state.notes.push(note);
    if (state.notes.length > this.maxNotesPerParent) {
      state.notes.splice(0, state.notes.length - this.maxNotesPerParent);
    }

    if (this.filePath) {
      try {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        fs.appendFileSync(this.filePath, `${JSON.stringify(note)}\n`, 'utf8');
        this.persistedLineCount += 1;
        if (this.persistedLineCount > this.maxPersistedLines) {
          this.compact();
        }
      } catch {
        // Best-effort persistence; do not crash dispatch loop on disk errors.
      }
    }

    return { ...note };
  }

  readNotes(parentSessionKey: string, sinceSeq?: number): DispatchBoardNote[] {
    const state = this.boardsByParent.get(parentSessionKey);
    if (!state) return [];
    const filtered =
      typeof sinceSeq === 'number' && Number.isFinite(sinceSeq)
        ? state.notes.filter((n) => n.seq > sinceSeq)
        : state.notes;
    return filtered.map((n) => ({ ...n }));
  }

  clearParent(parentSessionKey: string): void {
    const deleted = this.boardsByParent.delete(parentSessionKey);
    if (deleted && this.filePath) {
      this.compact();
    }
  }

  clear(parentSessionKey: string): void {
    this.clearParent(parentSessionKey);
  }
}

// ============================================================================
// KswarmRunStore (AGY-compatible per-run store under <homeDir>/kswarms/)
// ============================================================================

const KSWARMS_DIRNAME = 'kswarms';
const KSWARM_BOARD_TAIL_BYTES = 2 * 1024 * 1024;
const KSWARM_POST_TEXT_CAP = 4000;
const KSWARM_PLAN_CAP_BYTES = 256 * 1024;
const KSWARM_MAX_PLAN_TASKS = 200;
const KSWARM_MAX_PLAN_THREADS = 12;
const KSWARM_PROMPT_CAP = 600;
const KSWARM_HELPER_NAME_RE = /^(?:monitor|narrator)(?:-\d+)?$/;
const KSWARM_DONE_PREFIX_RE = /^(?:@[\w#-]+[\s,:\u2013\u2014-]*)*(?:\*\*|\*|`|_)?\[done\]/i;

export interface KswarmManifestFile {
  version: 1;
  backend: 'local';
  swarm_id: string;
  created_at: string;
  parent_session_key: string;
  title?: string;
  trigger_task_id?: string | null;
}

export interface KswarmMemberState {
  conversation_id: string;
  role: 'coordinator' | 'worker';
  desired_state: 'RUNNING' | 'WAITING' | 'KILLED';
  desired_model: string | null;
  applied_model: string | null;
  model: string | null;
  agent: string;
  workspace_mode: 'inherit' | 'share' | 'branch';
  phase: 'RUNNING' | 'WAITING' | 'KILLED';
  wake_mode: 'working' | 'mentions' | 'anything';
  wait_since: number;
  last_read_seq: number;
  last_nudged_seq: number;
  last_park_blocked_seq: number;
  killed: boolean;
}

export interface KswarmMembersFile {
  title: string;
  members: Record<string, KswarmMemberState>;
}

export interface KswarmMemberLogRecord {
  ts: number;
  event: 'launch' | 'progress' | 'settled' | 'stopped';
  conversation_id: string;
  status: 'running' | 'done' | 'failed';
  done?: boolean;
  unfinished?: boolean;
  agent?: string;
  model?: string | null;
  prompt?: string;
  report?: string;
  error?: string;
  duration_ms?: number;
  started_at?: number;
  ended_at?: number;
  total_tokens?: number;
  tools?: KswarmSubAgentTool[];
  recent_output_lines?: string[];
  changed_files?: Array<{ path: string; added?: number; removed?: number; binary?: boolean }>;
  verify_result?: DispatchVerifyResult | null;
}

export interface KswarmRunSummary {
  swarmId: string;
  parentSessionKey: string;
  title: string;
  createdAtMs: number;
  triggerTaskId: string | null;
  dir: string;
}

export interface KswarmLiveMemberSnapshot {
  status?: 'running' | 'done' | 'failed';
  tools?: KswarmSubAgentTool[];
  durationMs?: number;
  totalTokens?: number;
  textPreview?: string;
  waiting?: boolean;
}

function clampSingleLine(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().replace(/\s+/g, ' ');
  if (!normalized) return null;
  return normalized.length <= maxLen
    ? normalized
    : `${normalized.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function clampText(raw: string, maxLen: number): string {
  return raw.length <= maxLen ? raw : `${raw.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function sanitizeSafeParentKey(parentSessionKey: string): string {
  const clean = parentSessionKey.trim();
  const slug = clean
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'session';
  const hash = crypto.createHash('sha1').update(clean).digest('hex').slice(0, 10);
  return `${slug}--${hash}`;
}

function sanitizeSafeSwarmId(swarmId: string): string | null {
  const clean = String(swarmId || '').trim();
  if (!clean || clean === '.' || clean === '..' || /[\\/]/.test(clean)) return null;
  if (!/^[a-zA-Z0-9._-]+$/.test(clean)) return null;
  return clean;
}

function safeReadJsonFile<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function sanitizePlanObject(raw: unknown): KswarmBoardPlan | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const goalRaw = obj.goal && typeof obj.goal === 'object' ? (obj.goal as Record<string, unknown>) : null;
  const goalTitle = clampSingleLine(goalRaw?.title, 80);
  const goalLine = clampSingleLine(goalRaw?.line, 120);

  const tasks: Record<string, string> = {};
  if (obj.tasks && typeof obj.tasks === 'object' && !Array.isArray(obj.tasks)) {
    for (const [k, v] of Object.entries(obj.tasks as Record<string, unknown>).slice(0, KSWARM_MAX_PLAN_TASKS)) {
      const label = clampSingleLine(v, 120);
      if (k && label) tasks[k] = label;
    }
  }

  const threads: KswarmBoardPlanThread[] = [];
  if (Array.isArray(obj.threads)) {
    for (const [idx, item] of obj.threads.slice(0, KSWARM_MAX_PLAN_THREADS).entries()) {
      if (!item || typeof item !== 'object') continue;
      const t = item as Record<string, unknown>;
      const title = clampSingleLine(t.title, 60);
      if (!title || !Array.isArray(t.tasks)) continue;
      threads.push({
        id: clampSingleLine(t.id, 48) ?? `t${idx}`,
        title,
        goal: clampSingleLine(t.goal, 100),
        tasks: t.tasks
          .filter((x): x is string => typeof x === 'string' && x.length > 0)
          .slice(0, KSWARM_MAX_PLAN_TASKS),
      });
    }
  }

  if (!goalTitle && Object.keys(tasks).length === 0 && threads.length === 0) {
    return null;
  }
  return {
    goal: goalTitle ? { title: goalTitle, line: goalLine } : null,
    tasks,
    threads,
  };
}

function readTailText(filePath: string, maxBytes: number): { text: string; truncated: boolean } {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const truncated = start > 0;
    const len = size - start;
    if (len <= 0) return { text: '', truncated: false };
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    let text = buf.toString('utf8');
    if (truncated) {
      const nl = text.indexOf('\n');
      text = nl >= 0 ? text.slice(nl + 1) : '';
    }
    return { text, truncated };
  } catch {
    return { text: '', truncated: false };
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

export class KswarmRunStore {
  private readonly rootDir: string;
  private readonly runsByParentCache = new Map<string, KswarmRunSummary[]>();

  constructor(homeDir: string) {
    this.rootDir = path.join(homeDir, KSWARMS_DIRNAME);
  }

  getParentDir(parentSessionKey: string): string {
    return path.join(this.rootDir, sanitizeSafeParentKey(parentSessionKey));
  }

  getRunDir(parentSessionKey: string, swarmId: string): string | null {
    const safeId = sanitizeSafeSwarmId(swarmId);
    if (!safeId) return null;
    return path.join(this.getParentDir(parentSessionKey), safeId);
  }

  listParentSessionKeys(): string[] {
    const keys = new Set<string>();
    if (!fs.existsSync(this.rootDir)) return [];
    let parentDirs: fs.Dirent[];
    try {
      parentDirs = fs.readdirSync(this.rootDir, { withFileTypes: true });
    } catch {
      return [];
    }
    for (const pDir of parentDirs) {
      if (!pDir.isDirectory()) continue;
      const pPath = path.join(this.rootDir, pDir.name);
      let runDirs: fs.Dirent[];
      try {
        runDirs = fs.readdirSync(pPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const rDir of runDirs) {
        if (!rDir.isDirectory()) continue;
        const manifest = safeReadJsonFile<KswarmManifestFile>(
          path.join(pPath, rDir.name, 'swarm.json'),
        );
        if (manifest?.parent_session_key) {
          keys.add(manifest.parent_session_key);
        }
      }
    }
    return [...keys];
  }

  listRuns(parentSessionKey: string): KswarmRunSummary[] {
    const cleanParent = parentSessionKey.trim();
    if (!cleanParent) return [];
    const cached = this.runsByParentCache.get(cleanParent);
    if (cached) return cached;

    const pDir = this.getParentDir(cleanParent);
    if (!fs.existsSync(pDir)) {
      return [];
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(pDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const runs: KswarmRunSummary[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(pDir, entry.name);
      const manifest = safeReadJsonFile<KswarmManifestFile>(path.join(dir, 'swarm.json'));
      if (!manifest || !manifest.swarm_id) continue;
      if (manifest.parent_session_key && manifest.parent_session_key !== cleanParent) continue;
      const members = safeReadJsonFile<KswarmMembersFile>(path.join(dir, 'members.json'));
      const parsedCreated = Date.parse(manifest.created_at);
      runs.push({
        swarmId: manifest.swarm_id,
        parentSessionKey: cleanParent,
        title: (members?.title || manifest.title || '').trim(),
        createdAtMs: Number.isFinite(parsedCreated) ? parsedCreated : 0,
        triggerTaskId: manifest.trigger_task_id ?? null,
        dir,
      });
    }
    runs.sort((a, b) => a.createdAtMs - b.createdAtMs);
    this.runsByParentCache.set(cleanParent, runs);
    return runs;
  }

  hasRuns(parentSessionKey: string): boolean {
    return this.listRuns(parentSessionKey).length > 0;
  }

  getLatestSwarmId(parentSessionKey: string): string | null {
    const runs = this.listRuns(parentSessionKey);
    return runs.length > 0 ? runs[runs.length - 1].swarmId : null;
  }

  getRunMeta(parentSessionKey: string, swarmId: string): KswarmRunSummary | null {
    return this.listRuns(parentSessionKey).find((r) => r.swarmId === swarmId) ?? null;
  }

  createRun(params: {
    parentSessionKey: string;
    goal: string;
    coordinatorAgent?: string;
    coordinatorModel?: string | null;
    title?: string;
    triggerTaskId?: string | null;
    swarmId?: string;
  }): KswarmRunSummary {
    const parentSessionKey = params.parentSessionKey.trim();
    const swarmId = sanitizeSafeSwarmId(params.swarmId || '') || crypto.randomUUID();
    const dir = this.getRunDir(parentSessionKey, swarmId)!;
    fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });

    const createdAtMs = Date.now();
    const goalClean = params.goal.trim();
    const title =
      clampSingleLine(params.title || summarizeSwarmTaskTitle(goalClean, 80) || 'Swarm', 80) ||
      'Swarm';
    const goalLine = clampSingleLine(goalClean, 120);

    const manifest: KswarmManifestFile = {
      version: 1,
      backend: 'local',
      swarm_id: swarmId,
      created_at: new Date(createdAtMs).toISOString(),
      parent_session_key: parentSessionKey,
      title,
      ...(params.triggerTaskId ? { trigger_task_id: params.triggerTaskId } : {}),
    };
    writeFileAtomically(path.join(dir, 'swarm.json'), JSON.stringify(manifest, null, 2));

    const coordModel = formatDispatchModelLabel(params.coordinatorModel) || null;
    const members: KswarmMembersFile = {
      title,
      members: {
        coordinator: {
          conversation_id: parentSessionKey,
          role: 'coordinator',
          desired_state: 'RUNNING',
          desired_model: coordModel,
          applied_model: coordModel,
          model: coordModel,
          agent: params.coordinatorAgent || parentSessionKey.split(':')[0] || 'coordinator',
          workspace_mode: 'inherit',
          phase: 'RUNNING',
          wake_mode: 'working',
          wait_since: 0,
          last_read_seq: 0,
          last_nudged_seq: 0,
          last_park_blocked_seq: 0,
          killed: false,
        },
      },
    };
    writeFileAtomically(path.join(dir, 'members.json'), JSON.stringify(members, null, 2));

    const plan: KswarmBoardPlan = {
      goal: { title, line: goalLine },
      tasks: {},
      threads: [],
    };
    writeFileAtomically(path.join(dir, 'plan.json'), JSON.stringify(plan, null, 2));

    const boardPath = path.join(dir, 'board.jsonl');
    if (!fs.existsSync(boardPath)) {
      fs.writeFileSync(boardPath, '', 'utf8');
    }

    const summary: KswarmRunSummary = {
      swarmId,
      parentSessionKey,
      title,
      createdAtMs,
      triggerTaskId: params.triggerTaskId ?? null,
      dir,
    };
    const existing = this.listRuns(parentSessionKey).filter((r) => r.swarmId !== swarmId);
    existing.push(summary);
    existing.sort((a, b) => a.createdAtMs - b.createdAtMs);
    this.runsByParentCache.set(parentSessionKey, existing);
    return summary;
  }

  ensureRun(
    parentSessionKey: string,
    opts?: { swarmId?: string | null; goal?: string; coordinatorAgent?: string; triggerTaskId?: string | null },
  ): KswarmRunSummary {
    const cleanParent = parentSessionKey.trim();
    if (opts?.swarmId) {
      const found = this.getRunMeta(cleanParent, opts.swarmId);
      if (found) return found;
    }
    const runs = this.listRuns(cleanParent);
    if (runs.length > 0) return runs[runs.length - 1];
    return this.createRun({
      parentSessionKey: cleanParent,
      goal: opts?.goal || 'Cross-CLI swarm run',
      coordinatorAgent: opts?.coordinatorAgent,
      triggerTaskId: opts?.triggerTaskId,
    });
  }

  setTriggerTaskId(parentSessionKey: string, swarmId: string, taskId: string): void {
    const cleanTask = taskId.trim();
    if (!cleanTask) return;
    const run = this.getRunMeta(parentSessionKey, swarmId);
    if (!run || run.triggerTaskId) return;
    const manifestPath = path.join(run.dir, 'swarm.json');
    const manifest = safeReadJsonFile<KswarmManifestFile>(manifestPath);
    if (!manifest || manifest.trigger_task_id) return;
    manifest.trigger_task_id = cleanTask;
    try {
      writeFileAtomically(manifestPath, JSON.stringify(manifest, null, 2));
      run.triggerTaskId = cleanTask;
    } catch {
      // ignore disk failure
    }
  }

  private nextBoardSeq(boardPath: string): number {
    if (!fs.existsSync(boardPath)) return 1;
    const { text } = readTailText(boardPath, 64 * 1024);
    let maxSeq = 0;
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed[0] !== '{') continue;
      try {
        const parsed = JSON.parse(trimmed) as { seq?: unknown };
        if (typeof parsed.seq === 'number' && Number.isFinite(parsed.seq) && parsed.seq > maxSeq) {
          maxSeq = Math.floor(parsed.seq);
        }
      } catch {
        // ignore malformed line
      }
    }
    return maxSeq + 1;
  }

  appendBoardPost(params: {
    parentSessionKey: string;
    swarmId?: string | null;
    agent: string;
    text: string;
    kind?: 'brief';
    timeMs?: number;
  }): KswarmBoardPost | null {
    const run = params.swarmId
      ? this.getRunMeta(params.parentSessionKey, params.swarmId)
      : (() => {
          const all = this.listRuns(params.parentSessionKey);
          return all.length > 0 ? all[all.length - 1] : null;
        })();
    if (!run) return null;

    const boardPath = path.join(run.dir, 'board.jsonl');
    const seq = this.nextBoardSeq(boardPath);
    const timeMs = params.timeMs ?? Date.now();
    const time = formatSwarmTimestamp(timeMs);
    const entry: {
      seq: number;
      agent: string;
      text: string;
      time: string;
      kind?: 'brief';
    } = {
      seq,
      agent: params.agent.trim() || 'coordinator',
      text: params.text,
      time,
      ...(params.kind === 'brief' ? { kind: 'brief' } : {}),
    };
    try {
      fs.mkdirSync(run.dir, { recursive: true });
      fs.appendFileSync(boardPath, `${JSON.stringify(entry)}\n`, 'utf8');
    } catch {
      return null;
    }
    return {
      seq,
      agent: entry.agent,
      text: clampText(entry.text, KSWARM_POST_TEXT_CAP),
      time,
      ...(entry.kind === 'brief' ? { brief: true as const } : {}),
      ...(parseSwarmTimestamp(time) !== undefined ? { at: parseSwarmTimestamp(time) } : {}),
    };
  }

  private appendMemberLog(runDir: string, member: string, record: KswarmMemberLogRecord): void {
    const logsDir = path.join(runDir, 'logs');
    try {
      fs.mkdirSync(logsDir, { recursive: true });
      fs.appendFileSync(path.join(logsDir, `${member}.jsonl`), `${JSON.stringify(record)}\n`, 'utf8');
    } catch {
      // ignore disk failure
    }
  }

  private readMemberLogSummary(runDir: string, member: string): {
    prompt?: string;
    report?: string;
    error?: string;
    status?: 'running' | 'done' | 'failed';
    done?: boolean;
    unfinished?: boolean;
    durationMs?: number;
    startedAt?: number;
    endedAt?: number;
    lastTs?: number;
    totalTokens?: number;
    tools: KswarmSubAgentTool[];
  } {
    const logPath = path.join(runDir, 'logs', `${member}.jsonl`);
    const out: {
      prompt?: string;
      report?: string;
      error?: string;
      status?: 'running' | 'done' | 'failed';
      done?: boolean;
      unfinished?: boolean;
      durationMs?: number;
      startedAt?: number;
      endedAt?: number;
      lastTs?: number;
      totalTokens?: number;
      tools: KswarmSubAgentTool[];
    } = { tools: [] };
    if (!fs.existsSync(logPath)) return out;
    const { text } = readTailText(logPath, 512 * 1024);
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed[0] !== '{') continue;
      let rec: KswarmMemberLogRecord;
      try {
        rec = JSON.parse(trimmed) as KswarmMemberLogRecord;
      } catch {
        continue;
      }
      if (typeof rec.ts === 'number' && Number.isFinite(rec.ts)) {
        out.lastTs = rec.ts;
      }
      if (rec.prompt !== undefined) out.prompt = rec.prompt;
      if (rec.report !== undefined) out.report = rec.report;
      if (rec.error !== undefined) out.error = rec.error;
      if (rec.status) out.status = rec.status;
      if (rec.done !== undefined) out.done = rec.done;
      if (rec.unfinished !== undefined) out.unfinished = rec.unfinished;
      if (typeof rec.duration_ms === 'number' && Number.isFinite(rec.duration_ms)) {
        out.durationMs = rec.duration_ms;
      }
      if (typeof rec.started_at === 'number' && Number.isFinite(rec.started_at)) {
        out.startedAt = rec.started_at;
      }
      if (typeof rec.ended_at === 'number' && Number.isFinite(rec.ended_at)) {
        out.endedAt = rec.ended_at;
      }
      if (typeof rec.total_tokens === 'number' && Number.isFinite(rec.total_tokens)) {
        out.totalTokens = rec.total_tokens;
      }
      if (Array.isArray(rec.tools)) {
        out.tools = rec.tools;
      }
    }
    return out;
  }

  private allocateMemberName(members: Record<string, KswarmMemberState>, preferred: string): string {
    const base = sanitizeSwarmMemberName(preferred, 'worker');
    const reserved = new Set(Object.keys(members).map((k) => k.toLowerCase()));
    reserved.add('coordinator');
    if (!reserved.has(base)) return base;
    let idx = 2;
    while (reserved.has(`${base}-${idx}`)) idx += 1;
    return `${base}-${idx}`;
  }

  registerWorker(params: {
    parentSessionKey: string;
    swarmId?: string | null;
    preferredName: string;
    workerSessionKey: string;
    agent: string;
    model: string | null;
    task: string;
    taskId?: string;
    dependsOn?: string[];
    claimedFiles?: string[];
    startedAt?: number;
  }): { swarmId: string; member: string } {
    const run = this.ensureRun(params.parentSessionKey, {
      swarmId: params.swarmId,
      goal: params.task,
    });
    const membersPath = path.join(run.dir, 'members.json');
    const membersFile = safeReadJsonFile<KswarmMembersFile>(membersPath) ?? {
      title: run.title || 'Swarm',
      members: {},
    };
    const member = this.allocateMemberName(membersFile.members, params.preferredName);
    const modelLabel = formatDispatchModelLabel(params.model) || null;
    membersFile.members[member] = {
      conversation_id: params.workerSessionKey,
      role: 'worker',
      desired_state: 'RUNNING',
      desired_model: modelLabel,
      applied_model: modelLabel,
      model: modelLabel,
      agent: params.agent,
      workspace_mode: 'inherit',
      phase: 'RUNNING',
      wake_mode: 'working',
      wait_since: 0,
      last_read_seq: 0,
      last_nudged_seq: 0,
      last_park_blocked_seq: 0,
      killed: false,
    };
    try {
      writeFileAtomically(membersPath, JSON.stringify(membersFile, null, 2));
    } catch {
      // ignore disk failure
    }

    const startedAt = params.startedAt ?? Date.now();
    const label = summarizeSwarmTaskTitle(params.task, 100) || member;
    this.appendBoardPost({
      parentSessionKey: params.parentSessionKey,
      swarmId: run.swarmId,
      agent: 'coordinator',
      text: `@${member} ${params.task.trim()}`,
      kind: 'brief',
      timeMs: startedAt,
    });

    // Update plan.json with concise task label & thread grouping.
    const planPath = path.join(run.dir, 'plan.json');
    const plan = sanitizePlanObject(safeReadJsonFile(planPath)) ?? {
      goal: run.title ? { title: run.title, line: null } : null,
      tasks: {},
      threads: [],
    };
    plan.tasks[member] = label;
    const isVerify = /(?:verify|review|audit|test|qa|check)/i.test(member) ||
      (Array.isArray(params.dependsOn) && params.dependsOn.length > 0);
    const threadId = isVerify ? 't-verify' : 't-work';
    const threadTitle = isVerify ? 'Verify & Review' : 'Parallel Work';
    let thread = plan.threads.find((t) => t.id === threadId);
    if (!thread && plan.threads.length < KSWARM_MAX_PLAN_THREADS) {
      thread = {
        id: threadId,
        title: threadTitle,
        goal: isVerify ? 'Validate worker changes' : 'Execute independent slices',
        tasks: [],
      };
      plan.threads.push(thread);
    }
    if (thread && !thread.tasks.includes(member)) {
      thread.tasks.push(member);
    }
    try {
      writeFileAtomically(planPath, JSON.stringify(plan, null, 2));
    } catch {
      // ignore disk failure
    }

    this.appendMemberLog(run.dir, member, {
      ts: startedAt,
      event: 'launch',
      conversation_id: params.workerSessionKey,
      status: 'running',
      done: false,
      agent: params.agent,
      model: modelLabel,
      prompt: clampText(params.task.trim(), KSWARM_PROMPT_CAP),
      started_at: startedAt,
      tools: [],
    });

    return { swarmId: run.swarmId, member };
  }

  recordWorkerProgress(params: {
    parentSessionKey: string;
    swarmId: string;
    member: string;
    tools?: KswarmSubAgentTool[];
    durationMs?: number;
    totalTokens?: number;
  }): void {
    const run = this.getRunMeta(params.parentSessionKey, params.swarmId);
    if (!run) return;
    const membersFile = safeReadJsonFile<KswarmMembersFile>(path.join(run.dir, 'members.json'));
    const m = membersFile?.members?.[params.member];
    if (!m) return;
    this.appendMemberLog(run.dir, params.member, {
      ts: Date.now(),
      event: 'progress',
      conversation_id: m.conversation_id,
      status: 'running',
      ...(params.tools ? { tools: params.tools.slice(-24) } : {}),
      ...(typeof params.durationMs === 'number' ? { duration_ms: params.durationMs } : {}),
      ...(typeof params.totalTokens === 'number' ? { total_tokens: params.totalTokens } : {}),
    });
  }

  settleWorker(params: {
    parentSessionKey: string;
    swarmId: string;
    member: string;
    status: 'done' | 'failed' | 'killed';
    unfinished?: boolean;
    report?: string | null;
    error?: string | null;
    durationMs?: number;
    endedAt?: number;
    totalTokens?: number;
    tools?: KswarmSubAgentTool[];
    recentOutputLines?: string[];
    changedFiles?: Array<{ path: string; added?: number; removed?: number; binary?: boolean }>;
    verifyResult?: DispatchVerifyResult | null;
    postText?: string | null;
  }): void {
    const run = this.getRunMeta(params.parentSessionKey, params.swarmId);
    if (!run) return;

    const endedAt = params.endedAt ?? Date.now();
    const isKilled = params.status === 'killed';
    const isDone = params.status === 'done';

    const defaultPost = isDone
      ? `@coordinator [done] ${clampSingleLine(params.report || 'Completed', 320) || 'Completed'}`
      : isKilled
        ? `@coordinator [stopped] ${clampSingleLine(params.error || 'Stopped by user', 240) || 'Stopped by user'}`
        : `@coordinator [error] ${clampSingleLine(params.error || params.report || 'Failed', 320) || 'Failed'}`;

    const post = this.appendBoardPost({
      parentSessionKey: params.parentSessionKey,
      swarmId: params.swarmId,
      agent: params.member,
      text: params.postText?.trim() || defaultPost,
      timeMs: endedAt,
    });

    const membersPath = path.join(run.dir, 'members.json');
    const membersFile = safeReadJsonFile<KswarmMembersFile>(membersPath);
    const memberState = membersFile?.members?.[params.member];
    if (membersFile && memberState) {
      memberState.desired_state = isKilled ? 'KILLED' : 'WAITING';
      memberState.phase = isKilled ? 'KILLED' : 'WAITING';
      memberState.wake_mode = 'mentions';
      memberState.killed = isKilled;
      if (post) {
        memberState.wait_since = post.seq;
        memberState.last_read_seq = Math.max(memberState.last_read_seq, post.seq);
      }
      try {
        writeFileAtomically(membersPath, JSON.stringify(membersFile, null, 2));
      } catch {
        // ignore disk failure
      }
    }

    this.appendMemberLog(run.dir, params.member, {
      ts: endedAt,
      event: isKilled ? 'stopped' : 'settled',
      conversation_id: memberState?.conversation_id || '',
      status: isDone ? 'done' : 'failed',
      done: isDone,
      ...(params.unfinished || isKilled ? { unfinished: true } : {}),
      ...(params.report ? { report: clampText(params.report, 2000) } : {}),
      ...(params.error ? { error: clampText(params.error, 1000) } : {}),
      ...(typeof params.durationMs === 'number' ? { duration_ms: params.durationMs } : {}),
      ended_at: endedAt,
      ...(typeof params.totalTokens === 'number' ? { total_tokens: params.totalTokens } : {}),
      ...(params.tools ? { tools: params.tools.slice(-24) } : {}),
      ...(params.recentOutputLines?.length ? { recent_output_lines: params.recentOutputLines } : {}),
      ...(params.changedFiles?.length ? { changed_files: params.changedFiles } : {}),
      ...(params.verifyResult !== undefined ? { verify_result: params.verifyResult } : {}),
    });
  }

  readBoard(parentSessionKey: string, swarmId: string, afterSeq = 0): KswarmBoardPayload | null {
    const runDir = this.getRunDir(parentSessionKey, swarmId);
    if (!runDir || !fs.existsSync(runDir)) return null;

    const membersFile = safeReadJsonFile<KswarmMembersFile>(path.join(runDir, 'members.json'));
    const boardPath = path.join(runDir, 'board.jsonl');
    const boardExists = fs.existsSync(boardPath);
    if (!membersFile && !boardExists) return null;

    const members: KswarmBoardMember[] = [];
    for (const [name, m] of Object.entries(membersFile?.members ?? {})) {
      if (!m || typeof m !== 'object' || m.role === 'coordinator') continue;
      if (!m.conversation_id) continue;
      members.push({
        name,
        killed: m.killed === true,
        helper: KSWARM_HELPER_NAME_RE.test(name),
      });
    }

    const { text, truncated } = boardExists
      ? readTailText(boardPath, KSWARM_BOARD_TAIL_BYTES)
      : { text: '', truncated: false };
    const minSeq = Math.max(0, Number(afterSeq) || 0);
    const posts: KswarmBoardPost[] = [];
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed[0] !== '{') continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (
        typeof parsed.seq !== 'number' ||
        typeof parsed.agent !== 'string' ||
        typeof parsed.text !== 'string'
      ) {
        continue;
      }
      if (parsed.seq <= minSeq) continue;
      const time = typeof parsed.time === 'string' ? parsed.time : null;
      const at = parseSwarmTimestamp(time);
      posts.push({
        seq: parsed.seq,
        agent: parsed.agent,
        text: clampText(parsed.text, KSWARM_POST_TEXT_CAP),
        time,
        ...(parsed.kind === 'brief' ? { brief: true as const } : {}),
        ...(at !== undefined ? { at } : {}),
      });
    }

    let plan: KswarmBoardPlan | null = null;
    const planPath = path.join(runDir, 'plan.json');
    try {
      if (fs.existsSync(planPath) && fs.statSync(planPath).size <= KSWARM_PLAN_CAP_BYTES) {
        plan = sanitizePlanObject(safeReadJsonFile(planPath));
      }
    } catch {
      plan = null;
    }

    return {
      title: typeof membersFile?.title === 'string' && membersFile.title.trim()
        ? membersFile.title.trim()
        : null,
      posts,
      members,
      plan,
      truncated,
    };
  }

  buildSubAgentsForRun(
    parentSessionKey: string,
    swarmId: string,
    liveResolver?: (conversationId: string) => KswarmLiveMemberSnapshot | null,
  ): KswarmSubAgent[] {
    const run = this.getRunMeta(parentSessionKey, swarmId);
    if (!run) return [];
    const membersFile = safeReadJsonFile<KswarmMembersFile>(path.join(run.dir, 'members.json'));
    if (!membersFile?.members) return [];

    const board = this.readBoard(parentSessionKey, swarmId, 0);
    const title = membersFile.title?.trim() || run.title || undefined;
    const out: KswarmSubAgent[] = [];

    for (const [name, m] of Object.entries(membersFile.members)) {
      if (!m || m.role === 'coordinator' || KSWARM_HELPER_NAME_RE.test(name)) continue;
      const logMeta = this.readMemberLogSummary(run.dir, name);
      const live = liveResolver?.(m.conversation_id) ?? null;

      let latestPost: KswarmBoardPost | undefined;
      if (board?.posts) {
        for (let i = board.posts.length - 1; i >= 0; i -= 1) {
          const p = board.posts[i];
          if (p.agent === name && !p.brief) {
            latestPost = p;
            break;
          }
        }
      }

      const logIsFresh =
        logMeta.lastTs !== undefined ? Date.now() - logMeta.lastTs < 15 * 60_000 : true;
      const isRunning =
        live?.status === 'running' ||
        (m.phase === 'RUNNING' &&
          !m.killed &&
          logIsFresh &&
          (logMeta.status === undefined || logMeta.status === 'running'));
      const status: 'running' | 'done' | 'failed' = live?.status
        ? live.status
        : m.killed
          ? 'failed'
          : logMeta.status ?? (m.phase === 'RUNNING' ? 'running' : 'done');
      const done =
        status === 'done'
          ? (logMeta.done ?? (latestPost ? KSWARM_DONE_PREFIX_RE.test(latestPost.text.trim()) : true))
          : false;
      const waiting = Boolean(live?.waiting ?? (!isRunning && status === 'running'));
      const model =
        (typeof m.applied_model === 'string' && m.applied_model) ||
        (typeof m.model === 'string' && m.model) ||
        null;
      const tools = live?.tools && live.tools.length > 0 ? live.tools : logMeta.tools;
      const durationMs = live?.durationMs ?? logMeta.durationMs;
      const totalTokens = live?.totalTokens ?? logMeta.totalTokens;
      const report =
        logMeta.report ??
        (latestPost ? latestPost.text.replace(/^@coordinator\s+/i, '') : undefined);
      const unfinished = logMeta.unfinished || m.killed || undefined;

      out.push({
        id: `kswarm:${swarmId}:${name}`,
        kind: 'kswarm',
        description: name,
        model,
        status,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(logMeta.startedAt !== undefined ? { startedAt: logMeta.startedAt } : {}),
        ...(totalTokens !== undefined ? { totalTokens } : {}),
        tools,
        ...(logMeta.prompt ? { prompt: logMeta.prompt } : {}),
        ...(report ? { report } : {}),
        ...(unfinished ? { unfinished: true } : {}),
        swarm: {
          id: swarmId,
          member: name,
          ...(title ? { title } : {}),
          waiting,
          done,
        },
      });
    }

    return out;
  }

  reconcileInterruptedRuns(): number {
    if (!fs.existsSync(this.rootDir)) return 0;
    let parentDirs: fs.Dirent[];
    try {
      parentDirs = fs.readdirSync(this.rootDir, { withFileTypes: true });
    } catch {
      return 0;
    }

    const now = Date.now();
    const errorMsg = 'Interrupted by server restart';
    let reconciled = 0;

    for (const pDir of parentDirs) {
      if (!pDir.isDirectory()) continue;
      const pPath = path.join(this.rootDir, pDir.name);
      let runDirs: fs.Dirent[];
      try {
        runDirs = fs.readdirSync(pPath, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const rDir of runDirs) {
        if (!rDir.isDirectory()) continue;
        const runDir = path.join(pPath, rDir.name);
        const membersPath = path.join(runDir, 'members.json');
        const membersFile = safeReadJsonFile<KswarmMembersFile>(membersPath);
        if (!membersFile?.members) continue;

        let mutated = false;
        const boardPath = path.join(runDir, 'board.jsonl');
        for (const [name, member] of Object.entries(membersFile.members)) {
          if (!member || typeof member !== 'object') continue;
          if (member.role === 'coordinator') continue;
          if (member.phase !== 'RUNNING') continue;

          member.desired_state = 'KILLED';
          member.phase = 'KILLED';
          member.wake_mode = 'mentions';
          member.killed = true;

          const logMeta = this.readMemberLogSummary(runDir, name);
          const durationMs =
            typeof logMeta.startedAt === 'number' && Number.isFinite(logMeta.startedAt)
              ? Math.max(0, now - logMeta.startedAt)
              : undefined;

          const seq = this.nextBoardSeq(boardPath);
          const time = formatSwarmTimestamp(now);
          try {
            fs.appendFileSync(
              boardPath,
              `${JSON.stringify({ seq, agent: name, text: `@coordinator [stopped] ${errorMsg}`, time })}\n`,
              'utf8',
            );
            member.wait_since = seq;
            member.last_read_seq = Math.max(member.last_read_seq ?? 0, seq);
          } catch {
            // ignore board append failure during startup reconciliation
          }

          this.appendMemberLog(runDir, name, {
            ts: now,
            event: 'stopped',
            conversation_id: member.conversation_id || '',
            status: 'failed',
            done: false,
            unfinished: true,
            error: errorMsg,
            ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
            ended_at: now,
          });

          mutated = true;
          reconciled += 1;
        }

        if (mutated) {
          try {
            writeFileAtomically(membersPath, JSON.stringify(membersFile, null, 2));
          } catch {
            // ignore disk failure
          }
        }
      }
    }

    if (reconciled > 0) {
      this.runsByParentCache.clear();
    }
    return reconciled;
  }

  deleteParent(parentSessionKey: string): void {
    const cleanParent = parentSessionKey.trim();
    if (!cleanParent) return;
    this.runsByParentCache.delete(cleanParent);
    const dir = this.getParentDir(cleanParent);
    if (!fs.existsSync(dir)) return;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
  }
}
