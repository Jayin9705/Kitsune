import fs from 'node:fs';
import path from 'node:path';
import type {
  DispatchBoardNote,
  DispatchBoardNoteKind,
  DispatchDeadLetterSummary,
  DispatchTaskNode,
  DispatchVerifyResult,
} from '../shared/dispatch-types';

const REPORTS_FILENAME = 'agent-dispatch-reports.json';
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
}

interface ParentBlackboardState {
  nextSeq: number;
  notes: DispatchBoardNote[];
}

export class DispatchBlackboard {
  private readonly maxNotesPerParent: number;
  private boardsByParent = new Map<string, ParentBlackboardState>();

  constructor(maxNotesPerParent = MAX_NOTES_PER_PARENT) {
    this.maxNotesPerParent = Math.max(1, Math.floor(maxNotesPerParent));
  }

  postNote(input: PostBoardNoteInput): DispatchBoardNote {
    const parentSessionKey = input.parentSessionKey.trim();
    let state = this.boardsByParent.get(parentSessionKey);
    if (!state) {
      state = { nextSeq: 1, notes: [] };
      this.boardsByParent.set(parentSessionKey, state);
    }

    const note: DispatchBoardNote = {
      id: generateId('note'),
      seq: state.nextSeq++,
      parentSessionKey,
      author: input.author,
      kind: input.kind,
      text: input.text,
      files: input.files && input.files.length > 0 ? [...input.files] : undefined,
      createdAt: Date.now(),
    };

    state.notes.push(note);
    if (state.notes.length > this.maxNotesPerParent) {
      state.notes.splice(0, state.notes.length - this.maxNotesPerParent);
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
    this.boardsByParent.delete(parentSessionKey);
  }
}
