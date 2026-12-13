import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  DispatchMissionBoardResponse,
  DispatchProgressResponse,
  DispatchTaskNode,
  DispatchWorkerLiveProgress,
} from '../shared/dispatch-types';
import { DispatchTaskGraph, doesTaskSupersedeFailed, PersistentReportQueue } from '../server/agent-dispatch-graph';
import {
  createAgentDispatchService,
  DISPATCH_TOOL_NAME,
  mountAgentDispatch,
  type AgentDispatchHonoAppLike,
  type AgentDispatchHostLike,
  type AgentDispatchRouteContext,
  type DispatchTurnSnapshotLike,
} from '../server/agent-dispatch';
import {
  agentDispatchApi,
  normalizeDispatchProgress,
  normalizeMissionBoard,
} from '../src/extras/agentDispatchStore';
import { resetExtrasServerCache } from '../src/extras/api';
import {
  AgentDispatchLiveBanner,
  getMissionChecklistProgress,
  isWorkerSuperseded,
  LIVE_COPY,
  shouldShowDispatchLiveBanner,
} from '../src/extras/AgentDispatchLiveBanner';

const tmpDirs: string[] = [];

describe('Persistent dispatch report cleanup', () => {
  it('clears pending and dead-letter reports for the same parent together', () => {
    const homeDir = makeTmpDir('kitsune-report-clear-');
    const queue = new PersistentReportQueue(homeDir, { debounceMs: 0 });
    queue.enqueue('parent', { workerSessionKey: 'worker', targetAlias: 'Codex', payload: { text: 'pending' } });
    const pending = queue.peek('parent')!;
    queue.requeueOrDeadLetter('parent', pending.id, 'failed', 1);
    queue.enqueue('parent', { workerSessionKey: 'worker-2', targetAlias: 'Claude', payload: { text: 'pending too' } });

    queue.clearParent('parent');

    expect(queue.getPending('parent')).toEqual([]);
    expect(queue.getDeadLetters('parent')).toEqual([]);
    const reloaded = new PersistentReportQueue(homeDir, { debounceMs: 0 });
    reloaded.load();
    expect(reloaded.getPending('parent')).toEqual([]);
    expect(reloaded.getDeadLetters('parent')).toEqual([]);
  });
});

function makeTmpDir(prefix = 'kitsune-v127-dispatch-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

async function waitUntil(predicate: () => boolean, timeoutMs = 1500, stepMs = 15): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  }
});

function createMockHost(options?: {
  workdir?: string;
  onPrompt?: (
    req: Record<string, unknown>,
    opts?: { presetSessionId?: string },
  ) => Promise<{ sessionKey: string; taskId?: string; busy?: boolean }> | { sessionKey: string; taskId?: string; busy?: boolean };
}) {
  const workdir = options?.workdir ?? makeTmpDir('kitsune-v127-wd-');
  const snapshots = new Map<string, DispatchTurnSnapshotLike>();
  const lastSettledByKey = new Map<string, DispatchTurnSnapshotLike>();
  const liveTaskIds = new Map<string, string>();
  const userStoppedTurns = new Map<string, string>();
  const settledListeners = new Set<(sessionKey: string, taskId: string | null, failure: unknown) => void>();
  const sessionListeners = new Set<(sessionKey: string) => void>();
  const promptCalls: Array<{ req: Record<string, unknown>; opts?: { presetSessionId?: string } }> = [];
  const stoppedKeys: string[] = [];
  let sessionsChangedCount = 0;
  let taskSeq = 0;

  const emitSession = (sessionKey: string) => {
    for (const fn of [...sessionListeners]) {
      fn(sessionKey);
    }
  };

  const emitSettled = (
    sessionKey: string,
    taskId: string,
    snapUpdate?: Partial<DispatchTurnSnapshotLike>,
    failure: unknown = null,
  ) => {
    const prev = snapshots.get(sessionKey) ?? {};
    const next: DispatchTurnSnapshotLike = {
      ...prev,
      ...snapUpdate,
      taskId,
      phase: 'done',
    };
    snapshots.set(sessionKey, next);
    lastSettledByKey.set(sessionKey, next);
    if (liveTaskIds.get(sessionKey) === taskId) {
      liveTaskIds.delete(sessionKey);
    }
    emitSession(sessionKey);
    for (const fn of [...settledListeners]) {
      fn(sessionKey, taskId, failure);
    }
  };

  const setParentRunning = (sessionKey: string, taskId: string) => {
    liveTaskIds.set(sessionKey, taskId);
    snapshots.set(sessionKey, { taskId, phase: 'streaming', text: 'Synthesizing...' });
    emitSession(sessionKey);
  };

  const host: AgentDispatchHostLike = {
    workdir,
    agentCards: [
      { id: 'antigravity', label: 'Antigravity', installed: true },
      { id: 'claude', label: 'Claude Code', installed: true },
      { id: 'codex', label: 'Codex', installed: true },
      { id: 'vibe', label: 'Mistral Vibe', installed: true },
    ],
    lastSettledByKey,
    userStoppedTurns,
    workdirForSession: async () => workdir,
    syncWorkdirForSession: () => workdir,
    liveTaskId: (key) => liveTaskIds.get(key) ?? null,
    snapshotFor: (key) => {
      const snap = snapshots.get(key);
      return snap ? { snapshot: snap } : null;
    },
    onTurnSettled: (cb) => {
      settledListeners.add(cb);
      return () => settledListeners.delete(cb);
    },
    onSession: (cb) => {
      sessionListeners.add(cb);
      return () => sessionListeners.delete(cb);
    },
    scheduleSessionsChanged: () => {
      sessionsChangedCount += 1;
    },
    stopSession: (sessionKey) => {
      stoppedKeys.push(sessionKey);
      liveTaskIds.delete(sessionKey);
      const prev = snapshots.get(sessionKey);
      if (prev) {
        snapshots.set(sessionKey, { ...prev, phase: 'idle' });
      }
      emitSession(sessionKey);
    },
    prompt: async (req, opts) => {
      promptCalls.push({ req, opts });
      if (options?.onPrompt) {
        return await options.onPrompt(req, opts);
      }
      taskSeq += 1;
      const taskId = `task-${taskSeq}`;
      const sessionKey =
        typeof req.sessionKey === 'string' && req.sessionKey
          ? req.sessionKey
          : `${String(req.agent || 'vibe')}:${opts?.presetSessionId || `sess-${taskSeq}`}`;
      liveTaskIds.set(sessionKey, taskId);
      snapshots.set(sessionKey, { taskId, phase: 'streaming', text: '' });
      emitSession(sessionKey);
      return { sessionKey, taskId };
    },
  };

  return {
    host,
    snapshots,
    lastSettledByKey,
    liveTaskIds,
    userStoppedTurns,
    promptCalls,
    stoppedKeys,
    getSessionsChangedCount: () => sessionsChangedCount,
    emitSession,
    emitSettled,
    setParentRunning,
  };
}

function makeWorkerProgress(overrides: Partial<DispatchWorkerLiveProgress>): DispatchWorkerLiveProgress {
  return {
    workerSessionKey: 'codex:w1',
    parentSessionKey: 'antigravity:bb68e1e9',
    targetId: 't-codex',
    targetAlias: 'Codex',
    workerAgent: 'codex',
    workerModel: 'gpt-5-codex',
    inheritedTier: 'full-access',
    status: 'idle',
    phase: 'done',
    turns: 1,
    correctionRounds: 1,
    startedAt: 1000,
    elapsedMs: 15000,
    lastActivityAt: 16000,
    activeTool: null,
    recentTools: [],
    toolCallCount: 4,
    changedFilesCount: 2,
    changedFiles: [{ path: 'neon-bastion/index.html', added: 50, removed: 0 }],
    textPreview: 'Done',
    pendingInteraction: null,
    alert: null,
    alertDetail: null,
    error: null,
    lastCompletedAt: 16000,
    lastStatus: 'completed',
    lastSummary: 'Completed cleanly',
    ...overrides,
  };
}

describe('v1.2.7 Requirement 1: Dispatch panel auto-close lifecycle & server mission signals', () => {
  it('keeps missionActive true across workers, report delivery, and Brain synthesis, then auto-closes via SSE once Brain settles idle and re-opens on a new wave', async () => {
    const homeDir = makeTmpDir('kitsune-v127-lifecycle-');
    const parentKey = 'antigravity:bb68e1e9';
    const mock = createMockHost({ workdir: homeDir });

    const routes = new Map<string, (c: AgentDispatchRouteContext) => unknown>();
    const app: AgentDispatchHonoAppLike = {
      get: (p, h) => routes.set(`GET ${p}`, h),
      post: (p, h) => routes.set(`POST ${p}`, h),
    };

    const { service: svc, dispose } = mountAgentDispatch({
      app,
      host: mock.host,
      homeDir,
      registerGlobalBridge: false,
      sseHeartbeatIntervalMs: 60_000,
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 't-claude', alias: 'Claude Code', agent: 'claude', model: null, effort: null, roleNote: '', enabled: true },
            { id: 't-codex', alias: 'Codex', agent: 'codex', model: null, effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      const sseEvents: DispatchProgressResponse[] = [];
      const unsubSse = svc.subscribeEvents(
        parentKey,
        (event, data) => {
          if (event === 'progress') {
            sseEvents.push(data as DispatchProgressResponse);
          }
        },
        () => {},
      );

      // Initially idle fresh session -> missionActive=false, parentBusy=false
      const initial = svc.getLiveProgress(parentKey);
      expect(initial.runningCount).toBe(0);
      expect(initial.parentBusy).toBe(false);
      expect(initial.pendingDagCount).toBe(0);
      expect(initial.pendingReportCount).toBe(0);
      expect(initial.missionActive).toBe(false);

      // Wave 1: Brain is running turn 1 and dispatches 2 workers
      mock.setParentRunning(parentKey, 'parent-turn-1');
      const d1 = await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Claude Code', task: 'Build core engine', taskId: 'core' }, parentKey);
      const d2 = await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Codex', task: 'Build UI shell', taskId: 'ui' }, parentKey);
      const b1 = JSON.parse(d1.message) as { workerSessionKey: string; taskId: string };
      const b2 = JSON.parse(d2.message) as { workerSessionKey: string; taskId: string };

      const wave1Prog = svc.getLiveProgress(parentKey);
      expect(wave1Prog.runningCount).toBe(2);
      expect(wave1Prog.parentBusy).toBe(true);
      expect(wave1Prog.missionActive).toBe(true);

      // Brain finishes its initial dispatch turn while workers are still running -> MUST stay active!
      mock.emitSettled(parentKey, 'parent-turn-1', { text: 'Waiting on workers' });
      const whileWorkersRun = svc.getLiveProgress(parentKey);
      expect(whileWorkersRun.runningCount).toBe(2);
      expect(whileWorkersRun.parentBusy).toBe(false);
      expect(whileWorkersRun.missionActive).toBe(true);

      // Worker 1 settles -> Wait-All holds report; worker 2 still running -> stays active
      mock.emitSettled(b1.workerSessionKey, b1.taskId, { text: 'Engine ready' });
      await waitUntil(() => (svc.getLiveProgress(parentKey).pendingReportCount ?? 0) >= 1);
      const midWave = svc.getLiveProgress(parentKey);
      expect(midWave.runningCount).toBe(1);
      expect(midWave.pendingReportCount).toBeGreaterThanOrEqual(1);
      expect(midWave.missionActive).toBe(true);

      // Worker 2 settles -> reports buffered awaiting 50ms settle delay -> MUST NOT close prematurely!
      mock.emitSettled(b2.workerSessionKey, b2.taskId, { text: 'UI ready' });
      await waitUntil(() => svc.getLiveProgress(parentKey).runningCount === 0);
      const waitingWakeup = svc.getLiveProgress(parentKey);
      expect(waitingWakeup.runningCount).toBe(0);
      expect(waitingWakeup.pendingReportCount).toBeGreaterThanOrEqual(1);
      expect(waitingWakeup.missionActive).toBe(true);

      // Wait for Wait-All wakeup delivery to Brain -> Brain is now synthesizing!
      await waitUntil(() => Boolean(mock.liveTaskIds.get(parentKey)));
      const parentWakeCall = mock.promptCalls.find(
        (c) => c.req.sessionKey === parentKey && String(c.req.prompt).includes('<dispatch-result'),
      );
      expect(parentWakeCall).toBeDefined();
      const synthTaskId = mock.liveTaskIds.get(parentKey)!;
      expect(synthTaskId).toBeTruthy();

      const duringSynthesis = svc.getLiveProgress(parentKey);
      expect(duringSynthesis.runningCount).toBe(0);
      expect(duringSynthesis.pendingReportCount).toBe(0);
      expect(duringSynthesis.pendingDagCount).toBe(0);
      expect(duringSynthesis.parentBusy).toBe(true);
      expect(duringSynthesis.missionActive).toBe(true);
      expect(duringSynthesis.recentWorkers?.length).toBe(2);

      // Brain finishes synthesis WITHOUT dispatching another round -> AUTO-CLOSE!
      const sseCountBeforeSettle = sseEvents.length;
      mock.emitSettled(parentKey, synthTaskId, { text: 'All done, summary ready!' });

      const afterBrainFinished = svc.getLiveProgress(parentKey);
      expect(afterBrainFinished.runningCount).toBe(0);
      expect(afterBrainFinished.parentBusy).toBe(false);
      expect(afterBrainFinished.pendingDagCount).toBe(0);
      expect(afterBrainFinished.pendingReportCount).toBe(0);
      expect(afterBrainFinished.missionActive).toBe(false);
      // Historical recentWorkers remain intact on server, but missionActive=false keeps panel closed on reload/switch.
      expect(afterBrainFinished.recentWorkers?.length).toBe(2);

      // SSE immediately pushed the close signal!
      const postSettleSse = sseEvents.slice(sseCountBeforeSettle);
      expect(postSettleSse.some((ev) => ev.missionActive === false && ev.parentBusy === false)).toBe(true);

      // Unrelated follow-up Brain turn later (no dispatch) MUST keep missionActive=false!
      mock.setParentRunning(parentKey, 'parent-qa-turn');
      const duringUnrelatedTurn = svc.getLiveProgress(parentKey);
      expect(duringUnrelatedTurn.parentBusy).toBe(true);
      expect(duringUnrelatedTurn.missionActive).toBe(false);
      mock.emitSettled(parentKey, 'parent-qa-turn', { text: 'Just answering a question.' });

      // Wave 2 starts later in the same session -> AUTO-REOPENS cleanly!
      mock.setParentRunning(parentKey, 'parent-wave2-turn');
      const d3 = await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Claude Code', task: 'Add polish pass', taskId: 'polish' }, parentKey);
      const b3 = JSON.parse(d3.message) as { workerSessionKey: string; taskId: string };
      const wave2Prog = svc.getLiveProgress(parentKey);
      expect(wave2Prog.runningCount).toBe(1);
      expect(wave2Prog.missionActive).toBe(true);
      expect(sseEvents[sseEvents.length - 1]?.missionActive).toBe(true);

      // Finish Wave 2 + Brain synthesis -> auto-closes again
      mock.emitSettled(parentKey, 'parent-wave2-turn', { text: 'Dispatched polish' });
      mock.emitSettled(b3.workerSessionKey, b3.taskId, { text: 'Polish complete' });
      await waitUntil(() => Boolean(mock.liveTaskIds.get(parentKey)));
      const wave2SynthId = mock.liveTaskIds.get(parentKey)!;
      expect(wave2SynthId).toBeTruthy();
      mock.emitSettled(parentKey, wave2SynthId, { text: 'Polish verified!' });
      expect(svc.getLiveProgress(parentKey).missionActive).toBe(false);

      unsubSse();
    } finally {
      dispose();
    }
  });

  it('keeps missionActive true for blocked DAG tasks, pending approvals, and dead-letter failures', async () => {
    const homeDir = makeTmpDir('kitsune-v127-pending-');
    const parentKey = 'antigravity:parent-pending-1';
    let failParentDeliveries = false;
    const mock = createMockHost({
      workdir: homeDir,
      onPrompt: async (req, opts) => {
        if (req.sessionKey === parentKey && failParentDeliveries) {
          return { sessionKey: parentKey, busy: true };
        }
        const taskId = `t-${mock.promptCalls.length}`;
        const sk =
          typeof req.sessionKey === 'string' && req.sessionKey
            ? req.sessionKey
            : `${String(req.agent || 'vibe')}:${opts?.presetSessionId || `s-${mock.promptCalls.length}`}`;
        mock.liveTaskIds.set(sk, taskId);
        mock.snapshots.set(sk, { taskId, phase: 'streaming', text: '' });
        return { sessionKey: sk, taskId };
      },
    });

    const svc = createAgentDispatchService({
      host: mock.host,
      homeDir,
      registerGlobalBridge: false,
      maxReportDeliveryAttempts: 2,
      reportRetryDelaysMs: [15, 15],
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 't-claude', alias: 'Claude Code', agent: 'claude', model: null, effort: null, roleNote: '', enabled: true },
            { id: 't-codex', alias: 'Codex', agent: 'codex', model: null, effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      const d1 = await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Claude Code', task: 'Step 1', taskId: 'step-1' }, parentKey);
      const b1 = JSON.parse(d1.message) as { workerSessionKey: string; taskId: string };
      await svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'Codex', task: 'Step 2', taskId: 'step-2', dependsOn: ['step-1'] },
        parentKey,
      );

      // Pending DAG task is reflected in progress
      expect(svc.getLiveProgress(parentKey).pendingDagCount).toBe(1);
      expect(svc.getLiveProgress(parentKey).missionActive).toBe(true);

      // Pending approval interaction on worker keeps panel active
      mock.snapshots.set(b1.workerSessionKey, {
        taskId: b1.taskId,
        phase: 'streaming',
        interactions: [{ promptId: 'p-1', kind: 'approval', title: 'Approve shell command?' }],
      });
      expect(svc.getLiveProgress(parentKey).pendingApprovalCount).toBe(1);
      expect(svc.getLiveProgress(parentKey).missionActive).toBe(true);

      // Clear approval, settle Step 1 with failure (so Step 2 remains blocked AND parent delivery dead-letters)
      failParentDeliveries = true;
      mock.snapshots.set(b1.workerSessionKey, { taskId: b1.taskId, phase: 'streaming', interactions: [] });
      mock.emitSettled(b1.workerSessionKey, b1.taskId, { error: 'Boom' }, 'Boom');
      await waitUntil(() => (svc.getLiveProgress(parentKey).deadLetters?.length ?? 0) >= 1);

      const afterDeadLetter = svc.getLiveProgress(parentKey);
      expect(afterDeadLetter.runningCount).toBe(0);
      expect(afterDeadLetter.pendingDagCount).toBe(1); // step-2 still blocked
      expect(afterDeadLetter.deadLetters?.length).toBe(1);
      expect(afterDeadLetter.missionActive).toBe(true);
    } finally {
      svc.dispose();
    }
  });

  it('auto-closes and emits SSE progress when a user stops the parent Brain turn with buffered reports', async () => {
    const homeDir = makeTmpDir('kitsune-v127-user-stop-');
    const parentKey = 'antigravity:parent-stop-1';
    const mock = createMockHost({ workdir: homeDir });
    const svc = createAgentDispatchService({
      host: mock.host,
      homeDir,
      registerGlobalBridge: false,
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 't-codex', alias: 'Codex', agent: 'codex', model: null, effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      const sseEvents: DispatchProgressResponse[] = [];
      const unsub = svc.subscribeEvents(
        parentKey,
        (event, data) => {
          if (event === 'progress') sseEvents.push(data as DispatchProgressResponse);
        },
        () => {},
      );

      mock.setParentRunning(parentKey, 'parent-running-1');
      const d1 = await svc.callTool(DISPATCH_TOOL_NAME, { target: 'Codex', task: 'Run task' }, parentKey);
      const b1 = JSON.parse(d1.message) as { workerSessionKey: string; taskId: string };

      // Worker finishes while parent is busy -> report buffered
      mock.emitSettled(b1.workerSessionKey, b1.taskId, { text: 'Finished' });
      await waitUntil(() => (svc.getLiveProgress(parentKey).pendingReportCount ?? 0) >= 1);
      expect(svc.getLiveProgress(parentKey).missionActive).toBe(true);

      // User stops the parent Brain turn -> buffered report dropped, missionActive transitions to false & pushes SSE
      mock.userStoppedTurns.set(parentKey, 'parent-running-1');
      mock.emitSettled(parentKey, 'parent-running-1', { error: 'Interrupted by user' }, { stoppedByUser: true });

      const afterStop = svc.getLiveProgress(parentKey);
      expect(afterStop.pendingReportCount).toBe(0);
      expect(afterStop.parentBusy).toBe(false);
      expect(afterStop.missionActive).toBe(false);
      expect(sseEvents.some((ev) => ev.missionActive === false && ev.pendingReportCount === 0)).toBe(true);
      unsub();
    } finally {
      svc.dispose();
    }
  });

  it('evaluates shouldShowDispatchLiveBanner accurately across all visibility transitions', () => {
    const base = {
      hasSessionKey: true,
      activeWorkersCount: 0,
      recentWorkersCount: 2,
      deadLettersCount: 0,
      pendingApprovalCount: 0,
      pendingDagCount: 0,
      pendingReportCount: 0,
      parentBusy: false,
      missionActive: false,
      dismissed: false,
    };

    // Finished mission / historical session -> CLOSED
    expect(shouldShowDispatchLiveBanner(base)).toBe(false);
    // Unrelated follow-up turn after mission finished (parentBusy=true, missionActive=false) -> CLOSED
    expect(shouldShowDispatchLiveBanner({ ...base, parentBusy: true, missionActive: false })).toBe(false);
    // Brain actively synthesizing active mission -> OPEN
    expect(shouldShowDispatchLiveBanner({ ...base, parentBusy: true, missionActive: true })).toBe(true);
    // User manually dismissed during Brain synthesis -> CLOSED until new wave
    expect(shouldShowDispatchLiveBanner({ ...base, parentBusy: true, missionActive: true, dismissed: true })).toBe(false);
    // Active worker running -> OPEN (overrides prior dismiss)
    expect(shouldShowDispatchLiveBanner({ ...base, activeWorkersCount: 1, dismissed: true })).toBe(true);
    // Queued/blocked DAG task -> OPEN even with 0 workers
    expect(shouldShowDispatchLiveBanner({ ...base, recentWorkersCount: 0, pendingDagCount: 1, dismissed: true })).toBe(true);
    // Pending report delivery -> OPEN even while Brain hasn't started yet
    expect(shouldShowDispatchLiveBanner({ ...base, pendingReportCount: 1 })).toBe(true);
    // Pending approval -> OPEN
    expect(shouldShowDispatchLiveBanner({ ...base, pendingApprovalCount: 1 })).toBe(true);
    // Dead letter -> OPEN until manually dismissed
    expect(shouldShowDispatchLiveBanner({ ...base, deadLettersCount: 1, dismissed: false })).toBe(true);
    expect(shouldShowDispatchLiveBanner({ ...base, deadLettersCount: 1, dismissed: true })).toBe(false);
    // Missing sessionKey -> CLOSED
    expect(shouldShowDispatchLiveBanner({ ...base, hasSessionKey: false, activeWorkersCount: 2 })).toBe(false);
  });
});

describe('v1.2.7 Requirement 2: Superseded failed tasks & header/progress consistency (session bb68e1e9)', () => {
  it('marks earlier failed tasks as superseded via claimedFiles, retry taskId, or matching description, and unblocks downstream DAG nodes once replacement completes', () => {
    const graph = new DispatchTaskGraph();
    const p = 'antigravity:bb68e1e9';

    // Exact bb68e1e9 scenario
    graph.addTask({
      parentSessionKey: p,
      taskId: 'game-core',
      targetAlias: 'Claude Code',
      task: 'Implement game engine',
      claimedFiles: ['neon-bastion/js/engine.js'],
    });
    graph.markSettled(p, 'game-core', { status: 'completed', summary: 'Done' });

    graph.addTask({
      parentSessionKey: p,
      taskId: 'audio-fx',
      targetAlias: 'Codex',
      task: 'Implement synth audio',
      claimedFiles: ['neon-bastion/js/audio.js'],
    });
    graph.markSettled(p, 'audio-fx', { status: 'completed', summary: 'Done' });

    graph.addTask({
      parentSessionKey: p,
      taskId: 'ui-shell',
      targetAlias: 'Mistral Vibe',
      task: 'Create UI shell HTML/CSS/main.js',
      claimedFiles: ['neon-bastion/index.html', 'neon-bastion/css/style.css', 'neon-bastion/js/main.js'],
    });
    graph.markSettled(p, 'ui-shell', {
      status: 'failed',
      error: 'Cannot load the Vibe config',
    });

    // Downstream task depends on the failed `ui-shell` -> starts blocked
    const downstream = graph.addTask({
      parentSessionKey: p,
      taskId: 'integration-fix',
      targetAlias: 'Claude Code',
      task: 'Run integration verification',
      dependsOn: ['ui-shell'],
    });
    expect(downstream.status).toBe('blocked');

    // Replacement task with Windows backslashes & mixed case claimedFiles + `-retry` taskId
    graph.addTask({
      parentSessionKey: p,
      taskId: 'ui-shell-retry',
      targetAlias: 'Codex',
      task: 'Reassigned UI shell implementation',
      claimedFiles: ['Neon-Bastion\\index.html', '.\\neon-bastion\\css\\style.css', 'neon-bastion/js/main.js'],
    });

    const supersededNode = graph.getTask(p, 'ui-shell');
    expect(supersededNode?.status).toBe('superseded');
    expect(supersededNode?.supersededBy).toBe('ui-shell-retry');

    // Downstream stays blocked while replacement is running
    graph.markRunning(p, 'ui-shell-retry', 'codex:w4');
    expect(graph.getTask(p, 'integration-fix')?.status).toBe('blocked');

    // Once replacement completes, downstream automatically unblocks!
    const settled = graph.markSettled(p, 'ui-shell-retry', { status: 'completed', summary: 'UI built' });
    expect(settled.unblockedTasks.map((t) => t.taskId)).toEqual(['integration-fix']);
    expect(graph.getTask(p, 'integration-fix')?.status).toBe('pending');
    graph.markSettled(p, 'integration-fix', { status: 'completed', summary: 'Verified' });

    // Progress calculation excludes superseded task: 4/4 = 100%, failed = 0, superseded = 1
    const allTasks = graph.getTasks(p);
    expect(allTasks).toHaveLength(5);
    expect(getMissionChecklistProgress(allTasks)).toEqual({
      total: 4,
      completed: 4,
      active: 0,
      failed: 0,
      superseded: 1,
      percent: 100,
      round: 1,
    });
  });

  it('handles all supersession matching rules, explicit markSuperseded, and avoids false positives', () => {
    const failedBase: Pick<DispatchTaskNode, 'taskId' | 'status' | 'task' | 'claimedFiles'> = {
      taskId: 'ui-shell',
      status: 'failed',
      task: '## Build the Neon Bastion HUD layout',
      claimedFiles: ['src/index.html', 'src/style.css'],
    };

    // 1) Full claimedFiles coverage matches (even with superset + normalized paths)
    expect(
      doesTaskSupersedeFailed(failedBase, {
        taskId: 'completely-new-id',
        task: 'Different description',
        dependsOn: [],
        claimedFiles: ['./SRC\\index.html', 'src/style.css', 'src/extra.ts'],
      }),
    ).toBe(true);

    // Partial claimedFiles subset does NOT falsely supersede
    expect(
      doesTaskSupersedeFailed(failedBase, {
        taskId: 'partial-edit',
        task: 'Only tweak index html title',
        dependsOn: [],
        claimedFiles: ['src/index.html'],
      }),
    ).toBe(false);

    // 2) Retry taskId naming patterns (-retry*, _retry*, chained retry)
    expect(
      doesTaskSupersedeFailed(failedBase, {
        taskId: 'ui-shell-retry',
        task: 'Different wording',
        dependsOn: [],
      }),
    ).toBe(true);
    expect(
      doesTaskSupersedeFailed(failedBase, {
        taskId: 'ui-shell_retry_2',
        task: 'Different wording',
        dependsOn: [],
      }),
    ).toBe(true);
    expect(
      doesTaskSupersedeFailed(
        { ...failedBase, taskId: 'ui-shell-retry' },
        { taskId: 'ui-shell-retry-2', task: 'Second attempt', dependsOn: [] },
      ),
    ).toBe(true);

    // 3) Matching normalized task title (stripping markdown & Retry prefix)
    expect(
      doesTaskSupersedeFailed(failedBase, {
        taskId: 'other-id',
        task: 'Retry: Build the Neon Bastion HUD layout\nExtra notes for Codex',
        dependsOn: [],
      }),
    ).toBe(true);

    // Unrelated task does NOT supersede
    expect(
      doesTaskSupersedeFailed(failedBase, {
        taskId: 'other-id',
        task: 'Write backend authentication middleware',
        dependsOn: [],
      }),
    ).toBe(false);

    // Downstream task depending on failedTask never supersedes its own dependency
    expect(
      doesTaskSupersedeFailed(failedBase, {
        taskId: 'ui-shell-retry',
        task: 'Build the Neon Bastion HUD layout',
        dependsOn: ['ui-shell'],
        claimedFiles: ['src/index.html', 'src/style.css'],
      }),
    ).toBe(false);

    // Completed tasks are NEVER superseded
    expect(
      doesTaskSupersedeFailed(
        { ...failedBase, status: 'completed' },
        { taskId: 'ui-shell-retry', task: failedBase.task, dependsOn: [], claimedFiles: failedBase.claimedFiles },
      ),
    ).toBe(false);

    // Explicit markSuperseded rejects non-failed tasks and succeeds on failed tasks
    const graph = new DispatchTaskGraph();
    graph.addTask({ parentSessionKey: 'p1', taskId: 'a', targetAlias: 'Vibe', task: 'Task A' });
    expect(graph.markSuperseded('p1', 'a', 'b')).toBeNull(); // still pending
    graph.markSettled('p1', 'a', { status: 'failed', error: 'err' });
    const marked = graph.markSuperseded('p1', 'a', 'b');
    expect(marked?.status).toBe('superseded');
    expect(marked?.supersededBy).toBe('b');
  });

  it('auto-supersedes failed DAG tasks through createAgentDispatchService even when retry omits taskId/claimedFiles', async () => {
    const homeDir = makeTmpDir('kitsune-v127-service-sup-');
    const parentKey = 'antigravity:p-sup';
    const mock = createMockHost({ workdir: homeDir });
    const svc = createAgentDispatchService({
      host: mock.host,
      homeDir,
      registerGlobalBridge: false,
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 't-vibe', alias: 'Mistral Vibe', agent: 'vibe', model: null, effort: null, roleNote: '', enabled: true },
            { id: 't-codex', alias: 'Codex', agent: 'codex', model: null, effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      const dFail = await svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'Mistral Vibe', task: 'Implement HUD layout component', taskId: 'hud-ui', claimedFiles: ['src/hud.ts'] },
        parentKey,
      );
      const bFail = JSON.parse(dFail.message) as { workerSessionKey: string; taskId: string };
      mock.emitSettled(bFail.workerSessionKey, bFail.taskId, { error: 'Vibe config error' }, 'Vibe config error');
      await new Promise((r) => setTimeout(r, 15));
      expect(svc.getMissionBoard(parentKey).tasks.find((t) => t.taskId === 'hud-ui')?.status).toBe('failed');

      // Retry without passing taskId or claimedFiles — matched by task description!
      const dRetry = await svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'Codex', task: 'Retry: Implement HUD layout component' },
        parentKey,
      );
      const bRetry = JSON.parse(dRetry.message) as { workerSessionKey: string; taskId: string; dagTaskId?: string };
      expect(bRetry.dagTaskId).toBeTruthy();

      const board = svc.getMissionBoard(parentKey);
      const orig = board.tasks.find((t) => t.taskId === 'hud-ui');
      expect(orig?.status).toBe('superseded');
      expect(orig?.supersededBy).toBe(bRetry.dagTaskId);
    } finally {
      svc.dispose();
    }
  });

  it('normalizes superseded task fields, new progress lifecycle fields, and SSE board events in agentDispatchStore', async () => {
    const board = normalizeMissionBoard(
      {
        parentSessionKey: 'antigravity:p1',
        tasks: [
          {
            taskId: 'ui-shell',
            targetAlias: 'Mistral Vibe',
            status: 'superseded',
            supersededBy: 'ui-shell-retry',
            dependsOn: [],
            task: 'Build UI',
            error: 'config error',
          },
          {
            taskId: 'ui-shell-retry',
            targetAlias: 'Codex',
            status: 'completed',
            dependsOn: [],
            task: 'Build UI',
          },
        ],
        notes: [],
      },
      'antigravity:p1',
    );
    expect(board.tasks[0].status).toBe('superseded');
    expect(board.tasks[0].supersededBy).toBe('ui-shell-retry');

    const progress = normalizeDispatchProgress(
      {
        parentSessionKey: 'antigravity:p1',
        runningCount: 0,
        workers: [],
        recentWorkers: [],
        deadLetters: [],
        parentBusy: false,
        pendingDagCount: 2,
        pendingReportCount: 1,
        missionActive: true,
      },
      'antigravity:p1',
    );
    expect(progress.parentBusy).toBe(false);
    expect(progress.pendingDagCount).toBe(2);
    expect(progress.pendingReportCount).toBe(1);
    expect(progress.missionActive).toBe(true);

    // Verify SSE `event: board` delivery via subscribeProgressEvents onBoard callback
    const originalWindow = globalThis.window;
    const originalFetch = globalThis.fetch;
    const originalEventSource = globalThis.EventSource;
    try {
      (globalThis as Record<string, unknown>).window = {
        jay: {
          getServerInfo: async () => ({ phase: 'ready', url: 'http://127.0.0.1:4899', token: 'tok-board' }),
        },
      };
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ ok: true, parentSessionKey: 'antigravity:p1', runningCount: 0, workers: [] }), {
          status: 200,
        })) as unknown as typeof fetch;

      const sseListeners: Record<string, Array<(ev: MessageEvent) => void>> = {};
      class MockEventSource {
        onmessage: ((ev: MessageEvent) => void) | null = null;
        onopen: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor() {
          setTimeout(() => {
            this.onopen?.();
            for (const fn of sseListeners.board ?? []) {
              fn({
                data: JSON.stringify({
                  ok: true,
                  parentSessionKey: 'antigravity:p1',
                  tasks: [
                    { taskId: 'ui-shell', targetAlias: 'Mistral Vibe', status: 'superseded', supersededBy: 'ui-shell-retry', task: 'UI' },
                  ],
                  notes: [],
                }),
              } as MessageEvent);
            }
          }, 5);
        }
        addEventListener(type: string, fn: (ev: MessageEvent) => void) {
          (sseListeners[type] ||= []).push(fn);
        }
        close() {}
      }
      (globalThis as Record<string, unknown>).EventSource = MockEventSource;

      const boards: DispatchMissionBoardResponse[] = [];
      const unsub = agentDispatchApi.subscribeProgressEvents(
        'antigravity:p1',
        () => {},
        { onBoard: (b) => boards.push(b) },
      );
      await new Promise((r) => setTimeout(r, 30));
      unsub();
      expect(boards).toHaveLength(1);
      expect(boards[0].tasks[0].status).toBe('superseded');
      expect(boards[0].tasks[0].supersededBy).toBe('ui-shell-retry');
    } finally {
      resetExtrasServerCache();
      if (originalWindow === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = originalWindow;
      globalThis.fetch = originalFetch;
      if (originalEventSource === undefined) delete (globalThis as Record<string, unknown>).EventSource;
      else (globalThis as Record<string, unknown>).EventSource = originalEventSource;
    }
  });

  it('renders AgentDispatchLiveBanner accurately via SSR: auto-closes when Brain idle, keeps open during synthesis, renders 4/4 + muted 已改派/Reassigned/再割当, and keeps header & progress bar consistent', () => {
    const parentKey = 'antigravity:bb68e1e9';
    const boardTasks: DispatchTaskNode[] = [
      {
        taskId: 'game-core',
        parentSessionKey: parentKey,
        targetAlias: 'Claude Code',
        workerSessionKey: 'claude:w1',
        status: 'completed',
        dependsOn: [],
        task: 'Implement game engine',
        createdAt: 1,
        updatedAt: 10,
      },
      {
        taskId: 'audio-fx',
        parentSessionKey: parentKey,
        targetAlias: 'Codex',
        workerSessionKey: 'codex:w2',
        status: 'completed',
        dependsOn: [],
        task: 'Implement synth audio',
        createdAt: 2,
        updatedAt: 11,
      },
      {
        taskId: 'ui-shell',
        parentSessionKey: parentKey,
        targetAlias: 'Mistral Vibe',
        workerSessionKey: 'vibe:w3',
        status: 'superseded',
        supersededBy: 'ui-shell-retry',
        dependsOn: [],
        task: 'Build UI shell HTML/CSS/JS',
        error: 'Cannot load Vibe config',
        createdAt: 3,
        updatedAt: 12,
      },
      {
        taskId: 'ui-shell-retry',
        parentSessionKey: parentKey,
        targetAlias: 'Codex',
        workerSessionKey: 'codex:w4',
        status: 'completed',
        dependsOn: [],
        task: 'Build UI shell HTML/CSS/JS',
        createdAt: 4,
        updatedAt: 13,
      },
      {
        taskId: 'integration-fix',
        parentSessionKey: parentKey,
        targetAlias: 'Claude Code',
        workerSessionKey: 'claude:w5',
        status: 'completed',
        dependsOn: [],
        task: 'Run integration fix',
        createdAt: 5,
        updatedAt: 14,
      },
    ];

    const failedSupersededWorker = makeWorkerProgress({
      workerSessionKey: 'vibe:w3',
      targetAlias: 'Mistral Vibe',
      workerAgent: 'vibe',
      taskId: 'ui-shell',
      status: 'error',
      lastStatus: 'error',
      error: 'Cannot load Vibe config',
    });
    const okWorker = makeWorkerProgress({
      workerSessionKey: 'codex:w4',
      targetAlias: 'Codex',
      workerAgent: 'codex',
      taskId: 'ui-shell-retry',
      status: 'idle',
      lastStatus: 'completed',
    });

    expect(isWorkerSuperseded(failedSupersededWorker, boardTasks)).toBe(true);
    expect(isWorkerSuperseded(okWorker, boardTasks)).toBe(false);

    const board: DispatchMissionBoardResponse = {
      ok: true,
      parentSessionKey: parentKey,
      tasks: boardTasks,
      notes: [],
    };

    // 1) Brain finished & idle (historical / completed session) -> renders NULL (auto-closed!)
    const closedHtml = renderToStaticMarkup(
      React.createElement(AgentDispatchLiveBanner, {
        sessionKey: parentKey,
        agentId: 'antigravity',
        locale: 'zh-CN',
        initialProgress: {
          ok: true,
          parentSessionKey: parentKey,
          runningCount: 0,
          workers: [],
          recentWorkers: [okWorker, failedSupersededWorker],
          deadLetters: [],
          pendingApprovalCount: 0,
          pendingDagCount: 0,
          pendingReportCount: 0,
          parentBusy: false,
          missionActive: false,
          updatedAt: 20_000,
        },
        initialBoard: board,
      }),
    );
    expect(closedHtml).toBe('');

    // 2) Brain synthesizing (parentBusy=true, missionActive=true) -> stays OPEN with 4/4 (100%), header=已完成, muted 已改派!
    const synthProgress: DispatchProgressResponse = {
      ok: true,
      parentSessionKey: parentKey,
      runningCount: 0,
      workers: [],
      recentWorkers: [okWorker, failedSupersededWorker],
      deadLetters: [],
      pendingApprovalCount: 0,
      pendingDagCount: 0,
      pendingReportCount: 0,
      parentBusy: true,
      missionActive: true,
      updatedAt: 20_000,
    };

    const checklistZhHtml = renderToStaticMarkup(
      React.createElement(AgentDispatchLiveBanner, {
        sessionKey: parentKey,
        agentId: 'antigravity',
        locale: 'zh-CN',
        initialProgress: synthProgress,
        initialBoard: board,
        initialTab: 'board',
      }),
    );
    expect(checklistZhHtml).toContain('data-kitsune-dispatch-live=""');
    expect(checklistZhHtml).toContain('data-parent-busy="true"');
    expect(checklistZhHtml).toContain('data-mission-active="true"');
    expect(checklistZhHtml).toContain('4/4');
    expect(checklistZhHtml).not.toContain('4/5');
    expect(checklistZhHtml).toContain('width:100%');
    expect(checklistZhHtml).toContain('已完成');
    expect(checklistZhHtml).not.toContain('1 失败');
    expect(checklistZhHtml).toContain('data-dispatch-task-status="superseded"');
    expect(checklistZhHtml).toContain('ad-board-state is-superseded');
    expect(checklistZhHtml).toContain(LIVE_COPY['zh-CN'].taskStatusLabels.superseded); // 已改派

    // English & Japanese localized labels
    const checklistEnHtml = renderToStaticMarkup(
      React.createElement(AgentDispatchLiveBanner, {
        sessionKey: parentKey,
        agentId: 'antigravity',
        locale: 'en',
        initialProgress: synthProgress,
        initialBoard: board,
        initialTab: 'board',
      }),
    );
    expect(checklistEnHtml).toContain('Reassigned');
    expect(checklistEnHtml).toContain('4/4');

    const checklistJaHtml = renderToStaticMarkup(
      React.createElement(AgentDispatchLiveBanner, {
        sessionKey: parentKey,
        agentId: 'antigravity',
        locale: 'ja',
        initialProgress: synthProgress,
        initialBoard: board,
        initialTab: 'board',
      }),
    );
    expect(checklistJaHtml).toContain('再割当');
    expect(checklistJaHtml).toContain('4/4');

    // 3) Overview tab: superseded failed worker renders muted 已改派 (not alarming is-err) & header matches progress!
    const overviewHtml = renderToStaticMarkup(
      React.createElement(AgentDispatchLiveBanner, {
        sessionKey: parentKey,
        agentId: 'antigravity',
        locale: 'zh-CN',
        initialProgress: synthProgress,
        initialBoard: board,
        initialTab: 'workers',
      }),
    );
    expect(overviewHtml).toContain('data-dispatch-worker-superseded="true"');
    expect(overviewHtml).toContain('ad-live-status is-superseded');
    expect(overviewHtml).toContain('已改派');
    expect(overviewHtml).not.toContain('1 失败');
    expect(overviewHtml).toContain('4/4');

    // 4) Non-superseded real failure: header AND progress bar BOTH consistently report 1 失败!
    const realFailBoard: DispatchMissionBoardResponse = {
      ok: true,
      parentSessionKey: parentKey,
      tasks: [
        boardTasks[0],
        {
          ...boardTasks[2],
          status: 'failed',
          supersededBy: undefined,
        },
      ],
      notes: [],
    };
    const realFailHtml = renderToStaticMarkup(
      React.createElement(AgentDispatchLiveBanner, {
        sessionKey: parentKey,
        agentId: 'antigravity',
        locale: 'zh-CN',
        initialProgress: synthProgress,
        initialBoard: realFailBoard,
        initialTab: 'board',
      }),
    );
    expect(realFailHtml).toContain('1/2');
    // Appears in BOTH header metrics and progress strip
    const failBadgeMatches = realFailHtml.match(/1 失败/g) ?? [];
    expect(failBadgeMatches.length).toBeGreaterThanOrEqual(2);
  });
});

describe('v1.2.7 Requirement 3: Keep Brain dialogue active while workers run & cascade Stop button', () => {
  it('projects active workers, queued DAG tasks, and flicker-free handoff into parent backgroundJobs without blocking wakeups, then clears cleanly on Brain synthesis and idle', async () => {
    const homeDir = makeTmpDir('kitsune-v127-bgjobs-');
    const parentKey = 'antigravity:brain-active-1';
    const mock = createMockHost({ workdir: homeDir });
    const svc = createAgentDispatchService({
      host: mock.host,
      homeDir,
      registerGlobalBridge: false,
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 't-claude', alias: 'Claude Code', agent: 'claude', model: 'claude-sonnet-4', effort: null, roleNote: '', enabled: true },
            { id: 't-codex', alias: 'Codex', agent: 'codex', model: 'gpt-5-codex', effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      // Fresh idle parent -> no synthetic backgroundJobs
      expect(svc.getBackgroundJobsForParent(parentKey)).toBeNull();

      // Brain dispatches 2 parallel workers + 1 blocked downstream DAG task
      mock.setParentRunning(parentKey, 'brain-turn-1');
      const d1 = await svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'Claude Code', task: 'Implement core engine', taskId: 'core' },
        parentKey,
      );
      const d2 = await svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'Codex', task: 'Implement renderer', taskId: 'renderer' },
        parentKey,
      );
      await svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'Claude Code', task: 'Integration pass', taskId: 'verify', dependsOn: ['core', 'renderer'] },
        parentKey,
      );
      const b1 = JSON.parse(d1.message) as { workerSessionKey: string; taskId: string };
      const b2 = JSON.parse(d2.message) as { workerSessionKey: string; taskId: string };

      // Brain ends its initial dispatch turn while workers are still running!
      mock.emitSettled(parentKey, 'brain-turn-1', { text: '已派发给 Claude Code 与 Codex' });
      expect(mock.getSessionsChangedCount()).toBeGreaterThan(0);

      // Update tool call on worker 1 to verify progress reflection
      mock.snapshots.set(b1.workerSessionKey, {
        taskId: b1.taskId,
        phase: 'streaming',
        toolCalls: [{ id: 'tc-1', name: 'edit_file', status: 'running', summary: 'Editing engine.ts' }],
      });

      const activeJobs = svc.getBackgroundJobsForParent(parentKey);
      expect(activeJobs).not.toBeNull();
      expect(activeJobs).toHaveLength(3); // 2 running workers + 1 blocked DAG task
      expect(activeJobs!.every((j) => j.kind === 'local_agent' && j.status === 'running')).toBe(true);
      const w1Job = activeJobs!.find((j) => j.id === `dispatch:${b1.workerSessionKey}`);
      expect(w1Job?.description).toContain('Claude Code');
      expect(w1Job?.model).toBe('claude-sonnet-4');
      expect(w1Job?.progress?.toolUses).toBe(1);
      expect(w1Job?.progress?.lastTool).toContain('edit_file');

      // Settle both workers -> downstream DAG task 'verify' auto-launches!
      mock.emitSettled(b1.workerSessionKey, b1.taskId, { text: 'Core done' });
      mock.emitSettled(b2.workerSessionKey, b2.taskId, { text: 'Renderer done' });

      // Wait for DAG task 'verify' to launch on Claude Code
      await waitUntil(() =>
        svc.getMissionBoard(parentKey).tasks.some((t) => t.taskId === 'verify' && t.status === 'running'),
      );
      const verifyNode = svc.getMissionBoard(parentKey).tasks.find((t) => t.taskId === 'verify')!;
      expect(verifyNode.workerSessionKey).toBeTruthy();
      const verifyWorkerKey = verifyNode.workerSessionKey!;
      const verifyTaskId = mock.liveTaskIds.get(verifyWorkerKey)!;
      expect(svc.getBackgroundJobsForParent(parentKey)?.length).toBeGreaterThanOrEqual(1);

      // Settle final worker 'verify' -> during the 50ms Wait-All delay before Brain wakes,
      // a flicker-free handoff job keeps Brain visibly active!
      mock.emitSettled(verifyWorkerKey, verifyTaskId, { text: 'All verified' });
      await waitUntil(() => (svc.getLiveProgress(parentKey).pendingReportCount ?? 0) >= 1);
      const handoffJobs = svc.getBackgroundJobsForParent(parentKey);
      expect(handoffJobs).not.toBeNull();
      expect(handoffJobs).toHaveLength(1);
      expect(handoffJobs![0].id).toBe(`dispatch-handoff:${parentKey}`);
      expect(handoffJobs![0].kind).toBe('local_agent');
      expect(handoffJobs![0].status).toBe('running');

      // Wait for Brain wakeup (<dispatch-result>) -> Brain is now actively streaming synthesis!
      await waitUntil(() => Boolean(mock.liveTaskIds.get(parentKey)));
      const synthTaskId = mock.liveTaskIds.get(parentKey)!;
      // Once Brain itself is streaming with 0 running workers & 0 pending DAG, synthetic job clears
      expect(svc.getBackgroundJobsForParent(parentKey)).toBeNull();
      expect(svc.getLiveProgress(parentKey).missionActive).toBe(true);

      // Brain finishes synthesis -> both backgroundJobs AND missionActive clear cleanly!
      mock.emitSettled(parentKey, synthTaskId, { text: '全部任务已完成！' });
      expect(svc.getBackgroundJobsForParent(parentKey)).toBeNull();
      expect(svc.getLiveProgress(parentKey).missionActive).toBe(false);
    } finally {
      svc.dispose();
    }
  });

  it('cascades parent Stop button via onParentStopped to halt all active workers, cancel pending DAG tasks, drop buffered reports, and close the dock', async () => {
    const homeDir = makeTmpDir('kitsune-v127-parent-stop-');
    const parentKey = 'antigravity:brain-stop-1';
    const mock = createMockHost({ workdir: homeDir });
    const svc = createAgentDispatchService({
      host: mock.host,
      homeDir,
      registerGlobalBridge: false,
    });

    try {
      await svc.saveConfig({
        agent: 'antigravity',
        config: {
          enabled: true,
          triggerMode: 'active',
          reuseSession: true,
          customPrompt: '',
          targets: [
            { id: 't-claude', alias: 'Claude Code', agent: 'claude', model: null, effort: null, roleNote: '', enabled: true },
            { id: 't-codex', alias: 'Codex', agent: 'codex', model: null, effort: null, roleNote: '', enabled: true },
          ],
        },
      });

      const sseEvents: DispatchProgressResponse[] = [];
      const unsub = svc.subscribeEvents(
        parentKey,
        (event, data) => {
          if (event === 'progress') sseEvents.push(data as DispatchProgressResponse);
        },
        () => {},
      );

      // Ordinary idle session -> onParentStopped is a clean no-op
      expect(svc.onParentStopped('antigravity:unrelated')).toBe(false);

      // Dispatch 2 parallel workers + 1 blocked DAG task, then Brain settles idle
      mock.setParentRunning(parentKey, 'brain-turn-1');
      const d1 = await svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'Claude Code', task: 'Long task A', taskId: 'task-a' },
        parentKey,
      );
      const d2 = await svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'Codex', task: 'Long task B', taskId: 'task-b' },
        parentKey,
      );
      await svc.callTool(
        DISPATCH_TOOL_NAME,
        { target: 'Claude Code', task: 'Blocked task C', taskId: 'task-c', dependsOn: ['task-a'] },
        parentKey,
      );
      const b1 = JSON.parse(d1.message) as { workerSessionKey: string; taskId: string };
      const b2 = JSON.parse(d2.message) as { workerSessionKey: string; taskId: string };
      mock.emitSettled(parentKey, 'brain-turn-1', { text: 'Waiting on workers' });

      // Stopping a worker key via onParentStopped must be a clean no-op (not cascade parent)
      expect(svc.onParentStopped(b1.workerSessionKey)).toBe(false);
      expect(svc.getLiveProgress(parentKey).runningCount).toBe(2);

      // Worker 1 finishes (buffered in Wait-All while worker 2 still runs)
      mock.emitSettled(b1.workerSessionKey, b1.taskId, { text: 'A done' });
      await waitUntil(() => (svc.getLiveProgress(parentKey).pendingReportCount ?? 0) >= 1);

      const sessionsCountBefore = mock.getSessionsChangedCount();
      const promptCountBefore = mock.promptCalls.length;

      // User clicks the composer Stop ■ button on the Brain chat!
      expect(svc.onParentStopped(parentKey)).toBe(true);

      // Worker 2 was stopped via host.stopSession, DAG task C was cancelled, buffered report dropped
      expect(mock.stoppedKeys).toContain(b2.workerSessionKey);
      expect(svc.getLiveProgress(parentKey).runningCount).toBe(0);
      expect(svc.getLiveProgress(parentKey).pendingDagCount).toBe(0);
      expect(svc.getLiveProgress(parentKey).pendingReportCount).toBe(0);
      expect(svc.getLiveProgress(parentKey).missionActive).toBe(false);
      expect(svc.getBackgroundJobsForParent(parentKey)).toBeNull();
      expect(mock.getSessionsChangedCount()).toBeGreaterThan(sessionsCountBefore);
      expect(sseEvents.some((ev) => ev.missionActive === false && ev.runningCount === 0)).toBe(true);

      const board = svc.getMissionBoard(parentKey);
      expect(board.tasks.find((t) => t.taskId === 'task-b')?.status).toBe('stopped');
      expect(board.tasks.find((t) => t.taskId === 'task-c')?.status).toBe('stopped');

      // Wait past delivery delay to ensure NO spurious wakeup prompt is ever sent to Brain
      await new Promise((r) => setTimeout(r, 120));
      expect(mock.promptCalls.length).toBe(promptCountBefore);

      // Calling onParentStopped again is now a clean no-op
      expect(svc.onParentStopped(parentKey)).toBe(false);
      unsub();
    } finally {
      svc.dispose();
    }
  });
});
