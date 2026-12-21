import { transformSync } from 'esbuild';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DispatchProgressResponse, DispatchWorkerLiveProgress } from '../shared/dispatch-types';
import { AgentDispatchLiveBanner, summarizeTaskTitle } from '../src/extras/AgentDispatchLiveBanner';
import { normalizeDispatchProgress } from '../src/extras/agentDispatchStore';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const liveVendorDir = path.join(root, 'vendor');
const liveRendererDir = path.join(liveVendorDir, 'renderer');

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function copyFileIfExists(src: string, dst: string): void {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function makeRunningWorker(overrides: Partial<DispatchWorkerLiveProgress> = {}): DispatchWorkerLiveProgress {
  return {
    workerSessionKey: 'vibe:w1',
    parentSessionKey: 'claude:p1',
    targetId: 't-1',
    targetAlias: 'verify-audit',
    workerAgent: 'vibe',
    workerModel: 'deepseek-chat',
    inheritedTier: 'read-only',
    status: 'running',
    phase: 'running',
    turns: 1,
    correctionRounds: 0,
    startedAt: 1_700_000_000_000,
    elapsedMs: 12_000,
    lastActivityAt: 1_700_000_012_000,
    activeTool: {
      name: 'run_command',
      status: 'running',
      summary: 'Running npx vitest tests/verify-gate.test.ts --reporter=verbose',
    },
    recentTools: [
      {
        name: 'read_file',
        status: 'done',
        summary: 'server/agent-dispatch-verify.ts lines 1-200',
      },
      {
        name: 'run_command',
        status: 'running',
        summary: 'Running npx vitest tests/verify-gate.test.ts --reporter=verbose',
      },
    ],
    toolCallCount: 2,
    changedFilesCount: 0,
    changedFiles: [],
    textPreview: '',
    pendingInteraction: null,
    alert: null,
    alertDetail: null,
    error: null,
    recentOutputLines: [],
    ...overrides,
  };
}

function makeProgress(overrides: Partial<DispatchProgressResponse> = {}): DispatchProgressResponse {
  return {
    ok: true,
    parentSessionKey: 'claude:p1',
    runningCount: 1,
    workers: [makeRunningWorker()],
    recentWorkers: [],
    deadLetters: [],
    pendingApprovalCount: 0,
    parentBusy: true,
    pendingDagCount: 0,
    pendingReportCount: 0,
    missionActive: true,
    updatedAt: 1_700_000_012_000,
    ...overrides,
  };
}

function setupSandboxVendor(): string {
  const sandboxVendor = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-kswarm-ui-'));
  const sandboxRenderer = path.join(sandboxVendor, 'renderer');

  copyFileIfExists(path.join(liveVendorDir, 'manifest.json'), path.join(sandboxVendor, 'manifest.json'));
  copyFileIfExists(path.join(liveRendererDir, 'integrity.json'), path.join(sandboxRenderer, 'integrity.json'));

  const filesToCopy = [
    'assets/react-vendor-NrB_b0s1.js',
    'assets/triage-pending-lCQ0IVcJ.js',
    'assets/browser-shell-ySQ-EQV8.js',
    'assets/media-stream-jQAMA3zy.js',
    'assets/desktop-app-CxaLn7oG.js',
    'assets/reading-zoom-qwdZ1T5c.js',
    'assets/i18n-ja-D3POLEzl.js',
    'assets/index-BcOibvcg.js',
    'assets/triage-live-board-DcMj1ZyG.js',
    'assets/back-link-CjrrYOzb.js',
    'assets/settings-modal-CejBoFnQ.js',
    'assets/locked-section-Dwrh7pYh.js',
    'assets/index-Y0VoBNNF.css',
    'assets/worklog-ui.js',
  ];
  for (const rel of filesToCopy) {
    copyFileIfExists(path.join(liveRendererDir, rel), path.join(sandboxRenderer, rel));
  }
  return sandboxVendor;
}

describe('kswarm UI patches & background-job chat-stream filter', () => {
  it('filters dispatch:*/dispatch-dag:*/dispatch-handoff:* at Fhe, Khe, gI/gfe, and Ob while preserving real jobs, Zfe, XO, and idempotency', () => {
    if (!fs.existsSync(liveRendererDir)) return;

    const sandboxVendor = setupSandboxVendor();
    const sandboxAssets = path.join(sandboxVendor, 'renderer', 'assets');

    try {
      const runPatch = (args: string[] = []) =>
        spawnSync(process.execPath, [path.join(root, 'scripts', 'patch-ui.mjs'), ...args], {
          cwd: root,
          env: { ...process.env, KITSUNE_VENDOR_DIR: sandboxVendor },
          encoding: 'utf8',
        });

      const pass1 = runPatch();
      expect(pass1.status, pass1.stderr || pass1.stdout).toBe(0);

      const trackedFiles = [
        'back-link-CjrrYOzb.js',
        'triage-pending-lCQ0IVcJ.js',
        'index-Y0VoBNNF.css',
        'kitsune-extras-ui.js',
      ];
      const hashesAfterPass1 = new Map(
        trackedFiles.map((file) => [file, sha256File(path.join(sandboxAssets, file))]),
      );

      // Pass 2 must be strictly idempotent
      const pass2 = runPatch();
      expect(pass2.status, pass2.stderr || pass2.stdout).toBe(0);
      expect(pass2.stdout).toContain('filesChanged=0');
      for (const file of trackedFiles) {
        expect(sha256File(path.join(sandboxAssets, file))).toBe(hashesAfterPass1.get(file));
      }

      const verify = runPatch(['--verify']);
      expect(verify.status, verify.stderr || verify.stdout).toBe(0);

      const blSrc = fs.readFileSync(path.join(sandboxAssets, 'back-link-CjrrYOzb.js'), 'utf8');
      const tpSrc = fs.readFileSync(path.join(sandboxAssets, 'triage-pending-lCQ0IVcJ.js'), 'utf8');
      const cssSrc = fs.readFileSync(path.join(sandboxAssets, 'index-Y0VoBNNF.css'), 'utf8');

      // Syntax check modified bundles
      expect(() => transformSync(blSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(tpSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(cssSrc, { loader: 'css' })).not.toThrow();

      // Verify _isKdJob definition + exact behavioral filtering across all job kinds
      expect(blSrc).toContain('/*kitsune-bg-filter-v1*/_isKdJob=');
      const predMatch = blSrc.match(/\/\*kitsune-bg-filter-v1\*\/_isKdJob=(e=>[^,]+),Fhe=d\.memo\(/);
      expect(predMatch).not.toBeNull();
      const isKdJob = new Function(`return (${predMatch![1]});`)() as (job: { id?: unknown } | null) => boolean;

      const dispatchJobs = [
        { id: 'dispatch:vibe:w1', kind: 'local_agent', status: 'running', description: 'Worker 1' },
        { id: 'dispatch-dag:task-1', kind: 'local_agent', status: 'running', description: 'DAG task' },
        { id: 'dispatch-handoff:claude:p1', kind: 'local_agent', status: 'running', description: 'Handoff' },
      ];
      const realJobs = [
        { id: 'toolu_abc123', kind: 'local_agent', status: 'running', description: 'Real Task tool' },
        { id: 'bash-42', kind: 'local_bash', status: 'running', description: 'npm test' },
        { id: 'agy-swarm:s1:worker', kind: 'local_agent', status: 'running', description: 'AGY worker' },
        { id: 'kswarm:s1:audit', kind: 'local_agent', status: 'running', description: 'KSwarm worker' },
      ];
      for (const job of dispatchJobs) {
        expect(isKdJob(job), job.id).toBe(true);
      }
      for (const job of realJobs) {
        expect(isKdJob(job), job.id).toBe(false);
      }
      expect(isKdJob(null)).toBe(false);
      expect(isKdJob({})).toBe(false);

      // Verify all 3 chat-stream display sites + Ob Fhe gate filter !_isKdJob(x)
      expect(blSrc).toContain('I=tu(n).filter(x=>!_isKdJob(x)),T=Ik(I);if(!I.length||!T)return null;');
      expect(blSrc).toContain('const b=tu(s).filter(x=>!_isKdJob(x)),v=Ik(b);if(!b.length||!v)return null;');
      expect(blSrc).toContain(
        'I=tu(p).filter(x=>!_isKdJob(x)),T=!A||A.kind==="idle"?M8(b,{agent:e,transport:k?.transport,startedAt:n,backgroundBusy:I.length>0}):null,$=I.length>0?Ik(I):null,',
      );
      expect(blSrc).toContain('q=D&&tu(w).some(x=>!_isKdJob(x))&&zp({snap:T,stopped:$,upstreamNote:k});');

      // Simulate Fhe / Khe / gI filtering on dispatch-only vs mixed job lists
      const mixed = [...dispatchJobs, ...realJobs];
      expect(dispatchJobs.filter((x) => !isKdJob(x))).toHaveLength(0);
      expect(mixed.filter((x) => !isKdJob(x)).map((x) => x.id)).toEqual(realJobs.map((x) => x.id));
      expect(dispatchJobs.some((x) => !isKdJob(x))).toBe(false);
      expect(mixed.some((x) => !isKdJob(x))).toBe(true);

      // Verify composer Stop button (Zfe) and sidebar running dot (tWe / XO) remain untouched
      expect(blSrc).toContain('function Zfe({sessionKey:e,backgroundStoppable:n,backgroundJobs:s,');
      expect(blSrc).toContain('Ns=IU(et,kc),oa=d.useMemo(()=>tu(Ns).length>0,[Ns]),');
      expect(blSrc).toContain('Qi=Zfe({sessionKey:U,backgroundStoppable:Ji,backgroundJobs:Ns,stopping:zs,busy:Zn,echo:!!jt});');
      expect(tpSrc).toContain('function tWe(e){return e?.length?e.every(t=>t.status==="running")?e:e.filter(t=>t.status==="running"):Q_t}');
      expect(tpSrc).toContain('function XO(e){return e.runState==="running"||e.phase==="streaming"||e.phase==="queued"||nWe(e)?"running":');

      // Verify built-in AGY Swarm card (gSe / $es / its / Q8) supports /kswarm with authentic v1.2.10 styling
      expect(tpSrc).toContain('/*kitsune-kswarm-title-v3*/');
      expect(tpSrc).toContain('/*kitsune-kswarm-modal-title-v1*/');
      expect(tpSrc).toContain('/*kitsune-kswarm-record-sig-v1*/');
      expect(tpSrc).toContain('/*kitsune-kswarm-record-title-v3*/');
      expect(tpSrc).toContain('/*kitsune-kswarm-live-overlay-v3*/');
      expect(tpSrc).toContain('/*kitsune-kswarm-live-tabs-v1*/');
      expect(tpSrc).toContain('/*kitsune-kswarm-live-settled-v3*/');
      expect(tpSrc).toContain('/*kitsune-kswarm-folded-window-v1*/');
      expect(tpSrc).toContain('o.jsx(its,{swarmId:we,title:Be.title,t:s,isKswarm:_ks},`swarm:${we}`)');
      expect(tpSrc).toContain('_nm=C?.subAgents?.length?C.subAgents:n');
      expect(tpSrc).toContain(
        'from:_ks?null:e.startedAt,to:t||_ks?null:e.updatedAt',
      );
      expect(tpSrc).toContain(
        'from:_ks?null:e.startedAt,to:_ks?null:e.updatedAt',
      );

      // Verify authentic upstream v1.2.10 Swarm classes preserved & NO broken dock/compact hacks
      expect(tpSrc).toContain('max-w-[740px]');
      expect(tpSrc).toContain('className:"relative z-10 flex shrink-0 items-center gap-1.5 self-center pl-1",children:[(l>0||i>0)&&o.jsx("span",');
      expect(tpSrc).not.toContain('max-w-[min(860px,100%)]');
      expect(tpSrc).not.toContain('/*kitsune-kswarm-row-gap-v1*/');
      expect(tpSrc).not.toContain('self-center pl-2.5');
      expect(tpSrc).not.toContain('ad-kswarm-bottom-dock');
      expect(tpSrc).not.toContain('ad-kswarm-bottom-progress');
      expect(tpSrc).not.toContain('compact:cp');
      expect(tpSrc).not.toContain('_ksTurnSlot');
      expect(tpSrc).not.toContain('__kitsuneKswarmDock');
      expect(tpSrc).not.toContain('/*kitsune-kswarm-autoexpand-v1*/');
      expect(tpSrc).not.toContain('/*kitsune-kswarm-compact-sig-v1*/');
      expect(tpSrc).not.toContain('/*kitsune-kswarm-compact-bar-v1*/');
      expect(tpSrc).not.toContain('/*kitsune-kswarm-compact-poll-v1*/');

      // Verify back-link restores v2 mount (no SwarmCard docking) and keeps unclipped KSwarm stream window
      expect(blSrc).toContain('/*kitsune-dispatch-live-v2*/');
      expect(blSrc).toContain('/*kitsune-kswarm-stream-window-v1*/');
      expect(blSrc).not.toContain('/*kitsune-dispatch-live-v3*/');
      expect(blSrc).not.toContain('SwarmCard:nq,tFn:n');
      expect(blSrc).not.toContain('__kitsuneKswarmDock');

      // Verify index CSS has NO KSwarm bottom-dock or [data-swarm-card] overrides
      expect(cssSrc).not.toContain('.ad-kswarm-bottom-dock');
      expect(cssSrc).not.toContain('.ad-kswarm-bottom-progress');
      expect(cssSrc).not.toContain('[data-swarm-card]');

      const gseStart = tpSrc.indexOf('function gSe(');
      const gseEnd = tpSrc.indexOf('function its(', gseStart);
      expect(gseStart).toBeGreaterThan(-1);
      expect(gseEnd).toBeGreaterThan(gseStart);
      const gseSlice = tpSrc.slice(gseStart, gseEnd);
      expect(gseSlice).not.toContain('antigravity');
      expect(gseSlice).not.toContain('agy-swarm:');
      expect(gseSlice).toContain('max-w-[740px]');
      expect(gseSlice).not.toContain('total:String(n.length)');
      expect(gseSlice).toContain('total:String(_nm.length)');
      expect(gseSlice).toContain('C=sts(e,m||h&&x!=="members"||M&&!s||(_isKInit&&_kp),_kp)');
      expect(gseSlice).toContain('e.startsWith("kswarm:")||_nm.some(ve=>ve?.kind==="kswarm"))?"KSwarm":"Swarm"');
      expect(gseSlice).toContain('p.useEffect(()=>{s&&f(!0)},[s])');
    } finally {
      fs.rmSync(sandboxVendor, { recursive: true, force: true });
    }
  });
});

describe('AgentDispatchLiveBanner /kswarm hiding, title cleanup & detail UX', () => {
  it('preserves isSwarm and swarmId in normalizeDispatchProgress', () => {
    const swarm = normalizeDispatchProgress(
      {
        parentSessionKey: 'claude:p1',
        workers: [],
        isSwarm: true,
        swarmId: 'kswarm-abc',
      },
      'claude:p1',
    );
    expect(swarm.isSwarm).toBe(true);
    expect(swarm.swarmId).toBe('kswarm-abc');

    const cleared = normalizeDispatchProgress(
      {
        parentSessionKey: 'claude:p1',
        workers: [],
        isSwarm: false,
        swarmId: null,
      },
      'claude:p1',
    );
    expect(cleared.isSwarm).toBe(false);
    expect(cleared.swarmId).toBeNull();

    const normal = normalizeDispatchProgress({ parentSessionKey: 'claude:p1', workers: [] }, 'claude:p1');
    expect(normal.isSwarm).toBeUndefined();
    expect(normal.swarmId).toBeUndefined();
  });

  it('returns null when isSwarm is true (keeps collaboration drawer hidden for /kswarm) and renders normally for regular dispatch', () => {
    const hiddenHtml = renderToStaticMarkup(
      React.createElement(AgentDispatchLiveBanner, {
        sessionKey: 'claude:p1',
        agentId: 'claude',
        locale: 'zh-CN',
        initialProgress: makeProgress({ isSwarm: true, swarmId: 'kswarm-123' }),
      }),
    );
    expect(hiddenHtml).toBe('');

    const visibleHtml = renderToStaticMarkup(
      React.createElement(AgentDispatchLiveBanner, {
        sessionKey: 'claude:p1',
        agentId: 'claude',
        locale: 'zh-CN',
        initialProgress: makeProgress({ isSwarm: false, swarmId: null }),
      }),
    );
    expect(visibleHtml).toContain('data-kitsune-dispatch-live=""');
    expect(visibleHtml).toContain('协同 · 多智能体任务');
  });

  it('strips leading Chinese and English role preambles in summarizeTaskTitle without breaking existing cases', () => {
    expect(
      summarizeTaskTitle('你是 Kitsune 项目的只读代码审查员。工作目录：D:\\foo\n排查 verify-gate 失败根因'),
    ).toBe('排查 verify-gate 失败根因');
    expect(
      summarizeTaskTitle('你是负责后端测试的工程师。\n工作目录: D:\\repo\n修复 agent-dispatch 超时问题'),
    ).toBe('修复 agent-dispatch 超时问题');
    expect(
      summarizeTaskTitle('工作目录：D:\\foo.bar\n检查背景任务过滤'),
    ).toBe('检查背景任务过滤');
    expect(
      summarizeTaskTitle(
        'You are a read-only code reviewer for Kitsune. Working directory: D:\\foo\nInvestigate verify-gate failure root cause',
      ),
    ).toBe('Investigate verify-gate failure root cause');
    expect(
      summarizeTaskTitle('Working dir: /tmp/my.repo\n- Add unit tests for background filter'),
    ).toBe('Add unit tests for background filter');
    expect(
      summarizeTaskTitle('Role: Reviewer. CWD: D:\\foo\nAudit back-link patches'),
    ).toBe('Audit back-link patches');

    // Fall back safely when the entire prompt is only a preamble sentence
    expect(summarizeTaskTitle('你是只读审查员。')).toBe('你是只读审查员。');
    expect(summarizeTaskTitle('You are fixing the login bug')).toBe('You are fixing the login bug');

    // Preserve markdown/HTML/numbered behavior
    expect(summarizeTaskTitle('## **Mission:** Implement the registry sync')).toBe(
      'Mission: Implement the registry sync',
    );
    expect(summarizeTaskTitle('<task>  **Read the large prompt wall** </task>')).toBe(
      'Read the large prompt wall',
    );
    expect(summarizeTaskTitle('1. ship the numbered task')).toBe('ship the numbered task');
  });

  it('wires scrollIntoView guard, rich tool summaries for tool-only workers, and expanded CSS bounds', () => {
    const bannerSrc = fs.readFileSync(
      path.join(root, 'src', 'extras', 'AgentDispatchLiveBanner.tsx'),
      'utf8',
    );
    const cssSrc = fs.readFileSync(path.join(root, 'src', 'extras', 'extras.css'), 'utf8');

    // Dynamic isSwarm sync + reset + guard (no bottom dock, restored !dispatchEnabled SSE guard)
    expect(bannerSrc).toContain('setIsSwarm(Boolean(res.isSwarm));');
    expect(bannerSrc).toContain('setIsSwarm(false);');
    expect(bannerSrc).toContain('if (isSwarm) return null;');
    expect(bannerSrc).toContain('if (!cleanKey || !dispatchEnabled) {');
    expect(bannerSrc).not.toContain('__kitsuneKswarmDock');
    expect(bannerSrc).not.toContain('ad-kswarm-bottom-dock');
    expect(bannerSrc).not.toContain('SwarmCard');
    expect(cssSrc).not.toContain('.ad-kswarm-bottom-dock');
    expect(cssSrc).not.toContain('.ad-kswarm-bottom-progress');
    expect(cssSrc).not.toContain('[data-swarm-card]');

    // Safe auto-scroll for expanded .ad-worker-details (direct container scroll + fallback)
    expect(bannerSrc).toContain("el.closest<HTMLElement>('.ad-live-scroll-area')");
    expect(bannerSrc).toContain('container.scrollTop += Math.min(deltaDown, maxDown);');
    expect(bannerSrc).toContain("typeof el.scrollIntoView === 'function'");
    expect(bannerSrc).toContain("scrollIntoView({ block: 'nearest', behavior: 'auto' })");

    // 8 recent tools with short verb + summary when recentOutputLines is empty
    expect(bannerSrc).toContain('recentTools.slice(-8).map(');
    expect(bannerSrc).toContain('className="ad-live-tool-verb"');
    expect(bannerSrc).toContain('className="ad-live-tool-sum"');

    // Expanded CSS viewport bounds & multi-line wrapping
    expect(cssSrc).toContain('max-height: min(460px, 55vh);');
    expect(cssSrc).not.toContain('max-height: min(320px, 42vh);');
    expect(cssSrc).toContain('-webkit-line-clamp: 4;');
    expect(cssSrc).toContain('word-break: break-word;');
    expect(cssSrc).toMatch(/\.ad-live-tail\s*\{\s*max-height:\s*180px;/);
    expect(cssSrc).toContain('.ad-live-tool-verb {');
    expect(cssSrc).toContain('.ad-live-tool-sum {');
  });
});
