import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_WORKLOG_MODULES,
  createDefaultWorklogSettings,
  type WorklogDocument,
} from '../shared/worklog-types';
import {
  analyzeSessionForWorklog,
  buildDigestMarkdown,
  buildSummarizerPrompt,
  canonicalWorkspaceKey,
  classifyModule,
  computeWorkspaceSlug,
  deleteWorklogEntry,
  directExtractEntry,
  formatLocalDate,
  formatLocalMonth,
  formatLocalTime,
  formatLocalYear,
  isValidDateString,
  normalizeWorkspacePath,
  parseDailyMarkdown,
  parseSummarizerResponse,
  upsertWorklogEntry,
} from '../server/worklog-markdown';
import {
  mountWorklog,
  type WorklogHonoAppLike,
  type WorklogHostLike,
  type WorklogRouteContext,
} from '../server/worklog';

// ============================================================================
// Test Helpers: Minimal In-Memory Hono App + Controllable Mock Host
// ============================================================================

interface MockHttpResponse {
  status: number;
  body: any;
}

function createMockApp() {
  const getRoutes = new Map<string, (c: WorklogRouteContext) => unknown>();
  const postRoutes = new Map<string, (c: WorklogRouteContext) => unknown>();

  const app: WorklogHonoAppLike = {
    get(routePath, handler) {
      getRoutes.set(routePath, handler);
    },
    post(routePath, handler) {
      postRoutes.set(routePath, handler);
    },
  };

  async function request(
    method: 'GET' | 'POST',
    url: string,
    rawBody?: string,
  ): Promise<MockHttpResponse> {
    const parsed = new URL(url, 'http://127.0.0.1:9999');
    const handler = method === 'GET' ? getRoutes.get(parsed.pathname) : postRoutes.get(parsed.pathname);
    if (!handler) {
      return { status: 404, body: { ok: false, error: `No route for ${method} ${parsed.pathname}` } };
    }
    let result: MockHttpResponse = { status: 200, body: null };
    const ctx: WorklogRouteContext = {
      req: {
        query: (name: string) => parsed.searchParams.get(name) ?? undefined,
        text: async () => rawBody ?? '',
      },
      json: (data: unknown, status = 200) => {
        result = { status, body: data };
        return result;
      },
    };
    await handler(ctx);
    return result;
  }

  return { app, request, getRoutes, postRoutes };
}

function createMockHost(wsPath: string, worktreePath?: string) {
  const oneShotSessions = new Set<string>();
  const lastSettledByKey = new Map<string, any>();
  const snapByKey = new Map<string, any>();
  const histories = new Map<string, any[]>();
  const sessionWorkdirs = new Map<string, string>();
  const settledListeners = new Set<(sessionKey: string, taskId: string | null, failure: unknown) => void>();
  const sessionListeners = new Set<(sessionKey: string) => void>();

  const promptCalls: Array<{ req: Record<string, unknown>; opts?: { presetSessionId?: string } }> = [];
  const notedOrigins: Array<{ sessionKey: string; taskId: string; origin: Record<string, unknown> }> = [];
  const canceledInteractions: Array<{ promptId: string; action: string }> = [];
  const deletedSessions: string[] = [];
  const stoppedSessions: string[] = [];

  let nextPromptHandler: (req: Record<string, unknown>, sessionKey: string, taskId: string) => {
    text?: string;
    error?: string;
    interactions?: Array<{ promptId: string }>;
    delayMs?: number;
  } = () => ({
    text: JSON.stringify({
      shouldLog: true,
      module: '页面修改',
      title: '完成工作日志界面改版',
      bullets: ['实现左侧工作区日期树与右侧可视化文档区'],
      files: ['src/worklog/index.tsx'],
    }),
  });

  const sessionsList: any[] = [];

  const host: WorklogHostLike = {
    workdir: wsPath,
    workspaceRoot: wsPath,
    defaultAgent: 'claude',
    oneShotSessions,
    lastSettledByKey,
    agentCards: [
      { id: 'claude', label: 'Claude Code', installed: true },
      { id: 'codex', label: 'Codex', installed: true },
      { id: 'gemini', label: 'Gemini CLI', installed: false },
      { id: 'gui', label: 'GUI', installed: true, hidden: true },
    ],
    cliRows: async () => [
      { id: 'claude', label: 'Claude Code', installed: true, path: '/bin/claude', version: '2.1.0' },
      { id: 'codex', label: 'Codex', installed: true, path: '/bin/codex', version: '0.150.0' },
      { id: 'gemini', label: 'Gemini CLI', installed: false },
    ],
    getCatalog: async (agent: string) => {
      if (agent === 'claude') {
        return {
          models: [
            { id: 'claude-sonnet-4', label: 'Claude Sonnet 4' },
            { id: 'claude-opus-4', label: 'Claude Opus 4' },
          ],
          defaultModel: 'claude-sonnet-4',
          defaultEffort: 'medium',
          effortByModel: {
            'claude-sonnet-4': [{ id: 'low' }, { id: 'medium', default: true }, { id: 'high' }],
            'claude-opus-4': ['medium', 'high'],
          },
        };
      }
      return { models: [], defaultModel: '', effortByModel: {} };
    },
    workspaceRows: () => [
      {
        path: wsPath,
        name: 'DemoRepo',
        exists: true,
        worktrees: worktreePath ? [{ path: worktreePath }] : [],
      },
    ],
    workspaceWorkdirs: (p: string) => {
      if (canonicalWorkspaceKey(p) === canonicalWorkspaceKey(wsPath)) {
        return worktreePath ? [wsPath, worktreePath] : [wsPath];
      }
      return null;
    },
    sessionRows: async (_scope, _q, workdir) => {
      if (!workdir) return [...sessionsList];
      return sessionsList.filter((s) => canonicalWorkspaceKey(s.workdir) === canonicalWorkspaceKey(workdir));
    },
    workdirForSession: async (sessionKey: string) => sessionWorkdirs.get(sessionKey) ?? wsPath,
    getHistoryWithNotes: async (sessionKey: string) => ({ turns: histories.get(sessionKey) ?? [] }),
    snapshotFor: (sessionKey: string) => {
      const snap = snapByKey.get(sessionKey);
      return snap ? { snapshot: snap } : null;
    },
    onTurnSettled: (cb) => {
      settledListeners.add(cb);
      return () => {
        settledListeners.delete(cb);
      };
    },
    onSession: (cb) => {
      sessionListeners.add(cb);
      return () => {
        sessionListeners.delete(cb);
      };
    },
    noteOrigin: (sessionKey, taskId, origin) => {
      notedOrigins.push({ sessionKey, taskId, origin });
    },
    interact: (promptId, action) => {
      canceledInteractions.push({ promptId, action });
    },
    stopSession: (sessionKey) => {
      stoppedSessions.push(sessionKey);
    },
    deleteSession: async (sessionKey) => {
      deletedSessions.push(sessionKey);
      snapByKey.delete(sessionKey);
      lastSettledByKey.delete(sessionKey);
    },
    prompt: async (req, opts) => {
      promptCalls.push({ req, opts });
      const agent = String(req.agent || 'claude');
      const sessionId = opts?.presetSessionId || 'generated';
      const sessionKey = `${agent}:${sessionId}`;
      const taskId = `task-${promptCalls.length}`;
      const outcome = nextPromptHandler(req, sessionKey, taskId);

      const finish = () => {
        const snap = {
          phase: 'done',
          taskId,
          text: outcome.text ?? '',
          error: outcome.error,
          interactions: outcome.interactions ?? [],
        };
        snapByKey.set(sessionKey, snap);
        lastSettledByKey.set(sessionKey, snap);
        for (const cb of sessionListeners) cb(sessionKey);
        for (const cb of settledListeners) cb(sessionKey, taskId, outcome.error ?? null);
      };

      if (outcome.delayMs && outcome.delayMs > 0) {
        if (outcome.interactions?.length) {
          snapByKey.set(sessionKey, {
            phase: 'running',
            taskId,
            text: '',
            interactions: outcome.interactions,
          });
          setTimeout(() => {
            for (const cb of sessionListeners) cb(sessionKey);
          }, 5);
        }
        setTimeout(finish, outcome.delayMs);
      } else {
        setTimeout(finish, 5);
      }

      return { sessionKey, taskId };
    },
  };

  return {
    host,
    histories,
    sessionWorkdirs,
    sessionsList,
    promptCalls,
    notedOrigins,
    canceledInteractions,
    deletedSessions,
    stoppedSessions,
    settledListeners,
    setPromptHandler(fn: typeof nextPromptHandler) {
      nextPromptHandler = fn;
    },
    emitTurnSettled(sessionKey: string, taskId: string | null, failure: unknown = null, snap?: any) {
      if (snap) {
        snapByKey.set(sessionKey, snap);
        lastSettledByKey.set(sessionKey, snap);
      }
      for (const cb of settledListeners) cb(sessionKey, taskId, failure);
    },
  };
}

// ============================================================================
// Suite 1: Pure Markdown, Path, Noise Filter & Digest Helpers
// ============================================================================

describe('worklog-markdown pure helpers', () => {
  it('normalizes Windows and POSIX workspace paths and builds collision-free slugs', () => {
    expect(normalizeWorkspacePath('d:/Projects/Kitsune/')).toBe('D:\\Projects\\Kitsune');
    expect(normalizeWorkspacePath('D:\\Projects\\Kitsune\\\\')).toBe('D:\\Projects\\Kitsune');
    expect(normalizeWorkspacePath('\\\\fileserver\\team\\repo\\')).toBe('\\\\fileserver\\team\\repo');
    expect(normalizeWorkspacePath('/home/dev/kitsune/')).toBe('/home/dev/kitsune');

    // Same Windows path with different case/slashes -> identical canonical key and slug
    expect(canonicalWorkspaceKey('d:/Projects/Kitsune/')).toBe(
      canonicalWorkspaceKey('D:\\projects\\kitsune'),
    );
    expect(computeWorkspaceSlug('d:/Projects/Kitsune/')).toBe(
      computeWorkspaceSlug('D:\\projects\\kitsune'),
    );

    // Different paths with identical folder name -> different hashes (collision-free)
    const slugA = computeWorkspaceSlug('/workspace/a/app');
    const slugB = computeWorkspaceSlug('/workspace/b/app');
    expect(slugA).toMatch(/^app--[0-9a-f]{8}$/);
    expect(slugB).toMatch(/^app--[0-9a-f]{8}$/);
    expect(slugA).not.toBe(slugB);

    // Reserved Windows folder name is safely prefixed
    expect(computeWorkspaceSlug('D:\\tmp\\CON')).toMatch(/^ws-con--[0-9a-f]{8}$/);
  });

  it('validates and formats local dates and times', () => {
    expect(isValidDateString('2026-12-07')).toBe(true);
    expect(isValidDateString('2024-02-29')).toBe(true);
    expect(isValidDateString('2025-02-29')).toBe(false);
    expect(isValidDateString('2026-02-31')).toBe(false);
    expect(isValidDateString('../2026-12-07')).toBe(false);
    expect(isValidDateString('2026-1-7')).toBe(false);

    const d = new Date(2026, 11, 7, 9, 5, 0);
    expect(formatLocalDate(d)).toBe('2026-12-07');
    expect(formatLocalMonth(d)).toBe('2026-12');
    expect(formatLocalYear(d)).toBe('2026');
    expect(formatLocalTime(d)).toBe('09:05');
  });

  it('serializes, parses, upserts with dedupe, preserves custom sections, and deletes cleanly', () => {
    const meta = {
      workspaceName: 'Kitsune',
      workspacePath: 'D:\\repos\\Kitsune',
      date: '2026-12-07',
      updatedAt: '2026-12-07T08:00:00.000Z',
    };

    // Start with an existing file that contains custom preamble, unmanaged bullet, and custom section
    const initial = [
      '---',
      'workspace: "Kitsune"',
      'workspacePath: "D:\\\\repos\\\\Kitsune"',
      'date: "2026-12-07"',
      'updatedAt: "2026-12-07T07:00:00.000Z"',
      'modules:',
      '  - "页面修改"',
      '  - "明日计划"',
      'entries: 0',
      '---',
      '',
      '# 2026-12-07 工作日志 · Kitsune',
      '',
      '> 手写备注：今天重点推进工作日志改版。',
      '',
      '## 页面修改',
      '',
      '- 手写随记：配色对齐原生主题变量',
      '',
      '## 明日计划',
      '',
      '- 跟进集成冒烟测试',
      '',
    ].join('\n');

    const res1 = upsertWorklogEntry(
      initial,
      {
        module: '接口与后端',
        title: '新增工作日志后端服务',
        time: '14:20',
        bullets: ['实现 19 个 REST 路由', '支持会话结束自动触发'],
        files: ['server/worklog.ts', 'server/worklog-markdown.ts'],
        source: 'ai',
        agentId: 'claude',
        modelId: 'claude-sonnet-4',
        sessionKey: 'claude:sess-1',
      },
      meta,
      DEFAULT_WORKLOG_MODULES,
      'update',
    );

    expect(res1.entries).toHaveLength(1);
    expect(res1.markdown).toContain('> 手写备注：今天重点推进工作日志改版。');
    expect(res1.markdown).toContain('- 手写随记：配色对齐原生主题变量');
    expect(res1.markdown).toContain('## 明日计划');
    expect(res1.markdown).toContain('- 跟进集成冒烟测试');
    expect(res1.markdown).toContain('<!-- wl:id=');

    // Module ordering: 页面修改 -> 接口与后端 -> custom 明日计划
    const idxUi = res1.markdown.indexOf('## 页面修改');
    const idxApi = res1.markdown.indexOf('## 接口与后端');
    const idxCustom = res1.markdown.indexOf('## 明日计划');
    expect(idxUi).toBeGreaterThan(-1);
    expect(idxApi).toBeGreaterThan(idxUi);
    expect(idxCustom).toBeGreaterThan(idxApi);

    // Round-trip parse recovers all structured entry fields
    const parsed1 = parseDailyMarkdown(res1.markdown);
    expect(parsed1.frontmatter.workspace).toBe('Kitsune');
    expect(parsed1.frontmatter.entries).toBe(1);
    expect(parsed1.entries[0]).toMatchObject({
      id: res1.entry.id,
      module: '接口与后端',
      title: '新增工作日志后端服务',
      time: '14:20',
      bullets: ['实现 19 个 REST 路由', '支持会话结束自动触发'],
      files: ['server/worklog.ts', 'server/worklog-markdown.ts'],
      source: 'ai',
      agentId: 'claude',
      modelId: 'claude-sonnet-4',
      sessionKey: 'claude:sess-1',
    });

    // Dedupe update moving same sessionKey from 接口与后端 -> ETL修改 removes empty old heading!
    const res2 = upsertWorklogEntry(
      res1.markdown,
      {
        module: 'ETL修改',
        title: '修复订单清洗 SQL 空值过滤',
        time: '15:05',
        bullets: ['调整 dwd_orders 空值判断逻辑'],
        files: ['sql/dwd_orders.sql'],
        source: 'ai',
        agentId: 'claude',
        modelId: 'claude-sonnet-4',
        sessionKey: 'claude:sess-1',
      },
      meta,
      DEFAULT_WORKLOG_MODULES,
      'update',
    );

    expect(res2.entries).toHaveLength(1);
    expect(res2.entry.id).toBe(res1.entry.id);
    expect(res2.markdown).not.toContain('## 接口与后端');
    expect(res2.markdown).toContain('## ETL修改');
    expect(res2.markdown).toContain('## 明日计划');

    // Append mode adds a second entry even with same sessionKey
    const res3 = upsertWorklogEntry(
      res2.markdown,
      {
        module: 'ETL修改',
        title: '补充 ETL 字段映射校验',
        time: '15:30',
        bullets: ['增加字段类型检查'],
        files: ['sql/dwd_orders.sql'],
        source: 'direct',
        sessionKey: 'claude:sess-1',
      },
      meta,
      DEFAULT_WORKLOG_MODULES,
      'append',
    );
    expect(res3.entries).toHaveLength(2);

    // Delete both managed entries -> ETL修改 disappears, custom 明日计划 & 页面修改 stay intact
    const del1 = deleteWorklogEntry(res3.markdown, res3.entries[0].id, meta, DEFAULT_WORKLOG_MODULES);
    expect(del1.deleted).toBe(true);
    expect(del1.entries).toHaveLength(1);

    const del2 = deleteWorklogEntry(del1.markdown, del1.entries[0].id, meta, DEFAULT_WORKLOG_MODULES);
    expect(del2.deleted).toBe(true);
    expect(del2.entries).toHaveLength(0);
    expect(del2.isEmptyBody).toBe(false);
    expect(del2.markdown).not.toContain('## ETL修改');
    expect(del2.markdown).toContain('## 明日计划');
    expect(del2.markdown).toContain('- 手写随记：配色对齐原生主题变量');
  });

  it('filters noise sessions deterministically and extracts direct changelog results accurately', () => {
    // 1. Trivial / empty output
    const trivial = analyzeSessionForWorklog({
      turns: [{ prompt: 'ok', text: '好的。' }],
      filterNoise: true,
      preferFinalResult: true,
    });
    expect(trivial.shouldConsider).toBe(false);

    // 2. Greeting / chitchat
    const greeting = analyzeSessionForWorklog({
      turns: [{ prompt: '你好', text: '你好！请问今天有什么开发任务需要协助处理的？' }],
      filterNoise: true,
      preferFinalResult: true,
    });
    expect(greeting.shouldConsider).toBe(false);

    // 3. Pure code explanation with read-only tools + git status
    const qaLookup = analyzeSessionForWorklog({
      turns: [
        {
          prompt: '帮我查下 server/worklog.ts 是怎么实现路由的，解释一下',
          text: '这个文件定义了多个 HTTP 路由并负责持久化日志配置，主要读取本地配置文件后返回 JSON 响应。',
          toolCalls: [
            { name: 'read_file', input: { path: 'server/worklog.ts' } },
            { name: 'run_command', input: { command: 'git status' } },
          ],
        },
      ],
      filterNoise: true,
      preferFinalResult: true,
    });
    expect(qaLookup.shouldConsider).toBe(false);
    expect(qaLookup.mutatingToolCount).toBe(0);
    expect(qaLookup.readonlyToolCount).toBe(2);

    // 4. Custom ignoreKeywords
    const ignored = analyzeSessionForWorklog({
      turns: [
        {
          prompt: '[草稿] 随便试试新的表单样式',
          text: '已修改 src/pages/Form.tsx 中的按钮样式并完成验证。',
          toolCalls: [{ name: 'edit_file', input: { path: 'src/pages/Form.tsx' } }],
        },
      ],
      filterNoise: true,
      preferFinalResult: true,
      ignoreKeywords: ['[草稿]'],
    });
    expect(ignored.shouldConsider).toBe(false);
    expect(ignored.skipReason).toContain('[草稿]');

    // 5. Real ETL session with mutating tool + preferFinalResult summary section
    const etlAnalysis = analyzeSessionForWorklog({
      workspacePath: 'D:\\repos\\data-platform',
      turns: [
        {
          prompt: '修复订单 ETL 同步脚本的重复数据清洗问题',
          text: [
            '先排查了一下数据表结构和调度参数，发现主键去重窗口漏掉了更新时间排序。',
            '中间又对比了几版 SQL 执行计划。',
            '',
            '## 总结',
            '- 修复 `sql/dwd_orders_etl.sql` 去重窗口逻辑，按 updated_at 倒序保留最新记录',
            '- 补充 Hive 分区幂等写入校验并通过数据核对',
          ].join('\n'),
          toolCalls: [
            { name: 'read_file', input: { path: 'D:\\repos\\data-platform\\sql\\dwd_orders_etl.sql' } },
            { name: 'edit_file', input: { path: 'D:\\repos\\data-platform\\sql\\dwd_orders_etl.sql' } },
          ],
        },
      ],
      filterNoise: true,
      preferFinalResult: true,
    });
    expect(etlAnalysis.shouldConsider).toBe(true);
    expect(etlAnalysis.mutatingToolCount).toBe(1);
    expect(etlAnalysis.touchedFiles).toContain('sql/dwd_orders_etl.sql');
    expect(etlAnalysis.finalResultText).not.toContain('先排查了一下');
    expect(etlAnalysis.finalResultText).toContain('去重窗口逻辑');

    const extracted = directExtractEntry(etlAnalysis, DEFAULT_WORKLOG_MODULES, 'concise');
    expect(extracted.shouldLog).toBe(true);
    expect(extracted.module).toBe('ETL修改');
    expect(extracted.files).toContain('sql/dwd_orders_etl.sql');

    // Module classifier spot-checks
    expect(classifyModule('优化工作流 DAG 编排脚本触发器', ['scripts/workflow-dag.ts'])).toBe('工作流修改');
    expect(classifyModule('重构登录页弹窗与侧边栏样式', ['src/pages/Login.tsx', 'src/styles.css'])).toBe('页面修改');
    expect(classifyModule('升级 vitest 配置并修复构建打包', ['vite.config.ts', 'package.json'])).toBe('构建与配置');
  });

  it('builds strict summarizer prompts and parses noisy LLM outputs reliably', () => {
    const settings = {
      ...createDefaultWorklogSettings(),
      customPrompt: '尽量突出业务影响。',
    };
    const analysis = analyzeSessionForWorklog({
      turns: [
        {
          prompt: '优化侧边栏日期树折叠交互',
          text: '已修改 src/worklog/components/WorklogSidebar.tsx，新增年月节点一键展开与折叠。',
          toolCalls: [{ name: 'edit_file', input: { path: 'src/worklog/components/WorklogSidebar.tsx' } }],
        },
      ],
      filterNoise: true,
      preferFinalResult: true,
    });

    const prompt = buildSummarizerPrompt(analysis, settings, 'Kitsune');
    expect(prompt).toContain('Do not run any tools');
    expect(prompt).toContain('页面修改');
    expect(prompt).toContain('ETL修改');
    expect(prompt).toContain('尽量突出业务影响。');

    // Strips <think> and fenced JSON cleanly
    const parsedOk = parseSummarizerResponse(
      `<think>Let me inspect this carefully...</think>\n\`\`\`json\n{"shouldLog": true, "module": "页面修改", "title": "优化日期树折叠交互", "bullets": ["支持年月节点折叠展开"], "files": ["src/worklog/components/WorklogSidebar.tsx"]}\n\`\`\``,
      DEFAULT_WORKLOG_MODULES,
    );
    expect(parsedOk).toEqual({
      ok: true,
      shouldLog: true,
      module: '页面修改',
      title: '优化日期树折叠交互',
      bullets: ['支持年月节点折叠展开'],
      files: ['src/worklog/components/WorklogSidebar.tsx'],
    });

    // Recognizes shouldLog: false
    const parsedSkip = parseSummarizerResponse(
      '{"shouldLog": false, "reason": "仅咨询原理，无代码变更"}',
      DEFAULT_WORKLOG_MODULES,
    );
    expect(parsedSkip).toEqual({
      ok: true,
      shouldLog: false,
      reason: '仅咨询原理，无代码变更',
    });

    // Fuzzy matches module id -> configured name
    const parsedFuzzy = parseSummarizerResponse(
      '{"shouldLog": true, "module": "etl", "title": "调整数据清洗脚本", "bullets": []}',
      DEFAULT_WORKLOG_MODULES,
    );
    expect(parsedFuzzy.ok && parsedFuzzy.shouldLog && parsedFuzzy.module).toBe('ETL修改');

    // Rejects invalid output cleanly
    const parsedBad = parseSummarizerResponse('sorry I cannot output json', DEFAULT_WORKLOG_MODULES);
    expect(parsedBad.ok).toBe(false);
  });

  it('builds grouped multi-day Markdown digests', () => {
    const docs: WorklogDocument[] = [
      {
        workspacePath: 'D:\\repos\\Kitsune',
        workspaceKey: 'd:\\repos\\kitsune',
        displayName: 'Kitsune',
        date: '2026-12-06',
        filePath: 'f1.md',
        exists: true,
        updatedAt: '2026-12-06T18:00:00Z',
        modules: ['页面修改'],
        entries: [
          {
            id: 'e1',
            module: '页面修改',
            title: '新增工作区选择卡片',
            time: '16:00',
            bullets: ['支持快速切换工作区'],
            files: ['src/worklog/components/WorklogSidebar.tsx'],
            source: 'ai',
          },
        ],
        markdown: '',
        bodyMarkdown: '',
      },
      {
        workspacePath: 'D:\\repos\\Kitsune',
        workspaceKey: 'd:\\repos\\kitsune',
        displayName: 'Kitsune',
        date: '2026-12-07',
        filePath: 'f2.md',
        exists: true,
        updatedAt: '2026-12-07T18:00:00Z',
        modules: ['ETL修改', '页面修改'],
        entries: [
          {
            id: 'e2',
            module: 'ETL修改',
            title: '优化订单表增量同步',
            time: '11:20',
            bullets: ['减少全表扫描耗时'],
            files: ['sql/orders_sync.sql'],
            source: 'direct',
          },
          {
            id: 'e3',
            module: '页面修改',
            title: '增加汇总弹窗',
            time: '15:10',
            bullets: ['支持周报导出与复制'],
            files: ['src/worklog/components/Dialogs.tsx'],
            source: 'manual',
          },
        ],
        markdown: '',
        bodyMarkdown: '',
      },
    ];

    const digest = buildDigestMarkdown({
      workspacePath: 'D:\\repos\\Kitsune',
      displayName: 'Kitsune',
      fromDate: '2026-12-06',
      toDate: '2026-12-07',
      docs,
    });

    expect(digest.daysCount).toBe(2);
    expect(digest.entriesCount).toBe(3);
    expect(digest.modules).toEqual([
      { name: '页面修改', count: 2 },
      { name: 'ETL修改', count: 1 },
    ]);
    expect(digest.markdown).toContain('## 页面修改');
    expect(digest.markdown).toContain('[2026-12-06] 新增工作区选择卡片');
    expect(digest.markdown).toContain('[2026-12-07] 优化订单表增量同步');
  });
});

// ============================================================================
// Suite 2: Full Service, All 19 Routes, Auto Hook, Security & Isolation
// ============================================================================

describe('worklog backend service and 19 REST endpoints', () => {
  let tmpRoot: string;
  let homeDir: string;
  let wsDir: string;
  let worktreeDir: string;
  let mounted: ReturnType<typeof mountWorklog> | null = null;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-worklog-test-'));
    homeDir = path.join(tmpRoot, 'home');
    wsDir = path.join(tmpRoot, 'DemoRepo');
    worktreeDir = path.join(tmpRoot, 'DemoRepo-wt');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(wsDir, { recursive: true });
    fs.mkdirSync(worktreeDir, { recursive: true });
  });

  afterEach(() => {
    mounted?.dispose();
    mounted = null;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('mounts all 19 routes and supports config, tracking, CRUD, search, agents, models, sessions, and digest', async () => {
    const mockApp = createMockApp();
    const mockHost = createMockHost(wsDir, worktreeDir);
    const atomCalls: Array<Record<string, unknown>> = [];

    mounted = mountWorklog({
      app: mockApp.app,
      host: mockHost.host,
      homeDir,
      debounceMs: 40,
      atomRunner: {
        call: async (req) => {
          atomCalls.push(req);
          return {
            ok: true,
            frames: [
              {
                type: 'catalog',
                agent: req.args?.agent,
                models: [{ id: 'codex-o4-mini', label: 'Codex o4-mini' }],
                defaultModel: 'codex-o4-mini',
                defaultEffort: 'high',
                effortByModel: { 'codex-o4-mini': ['medium', 'high'] },
              },
            ],
          };
        },
      },
    });

    // Verify all 19 /api/worklog/* routes + 2 /api/title-gen/* routes + 4 /api/model-share/* routes + 12 /api/agent-dispatch/* routes + 7 /api/plugin-panels* routes (44 total) registered
    const allRoutePaths = [...mockApp.getRoutes.keys(), ...mockApp.postRoutes.keys()];
    expect(allRoutePaths.filter((p) => p.startsWith('/api/worklog/')).length).toBe(19);
    expect(allRoutePaths.filter((p) => p.startsWith('/api/title-gen/')).length).toBe(2);
    expect(allRoutePaths.filter((p) => p.startsWith('/api/model-share/')).length).toBe(4);
    expect(allRoutePaths.filter((p) => p.startsWith('/api/agent-dispatch/')).length).toBe(12);
    expect(allRoutePaths.filter((p) => p === '/api/plugin-panels' || p.startsWith('/api/plugin-panels/')).length).toBe(7);
    expect(mockApp.getRoutes.size + mockApp.postRoutes.size).toBe(44);

    // 1. GET /state & 2. GET /config
    const st0 = await mockApp.request('GET', '/api/worklog/state');
    expect(st0.status).toBe(200);
    expect(st0.body.workspaces.length).toBeGreaterThanOrEqual(1);

    const cfg0 = await mockApp.request('GET', '/api/worklog/config');
    expect(cfg0.status).toBe(200);
    expect(cfg0.body.config.version).toBe(1);

    // 3. POST /workspace/track (plain-text JSON body, zero preflight)
    const extraWs = path.join(tmpRoot, 'ExtraProj');
    fs.mkdirSync(extraWs, { recursive: true });
    const trackRes = await mockApp.request(
      'POST',
      '/api/worklog/workspace/track',
      JSON.stringify({ workspacePath: extraWs, displayName: '外部项目' }),
    );
    expect(trackRes.status).toBe(200);
    expect(trackRes.body.ok).toBe(true);
    expect(trackRes.body.workspace.displayName).toBe('外部项目');
    expect(trackRes.body.workspace.tracked).toBe(true);

    // 4. POST /config (update defaults + per-workspace override with storageMode: workspace)
    const cfgUpdate = await mockApp.request(
      'POST',
      '/api/worklog/config',
      JSON.stringify({
        defaults: { detailStyle: 'standard', agentId: 'claude', modelId: 'claude-sonnet-4' },
        workspace: {
          workspacePath: extraWs,
          useCustomSettings: true,
          storageMode: 'workspace',
          mode: 'direct_extract',
        },
      }),
    );
    expect(cfgUpdate.status).toBe(200);
    expect(cfgUpdate.body.config.defaults.detailStyle).toBe('standard');
    expect(cfgUpdate.body.config.workspaces[normalizeWorkspacePath(extraWs)].storageMode).toBe('workspace');

    // 5. POST /entry/add on central workspace + workspace-local workspace
    const add1 = await mockApp.request(
      'POST',
      '/api/worklog/entry/add',
      JSON.stringify({
        workspacePath: wsDir,
        date: '2026-12-07',
        module: '页面修改',
        title: '重构工作日志界面',
        bullets: ['替换原生事项菜单为工作日志'],
        files: ['src/worklog/index.tsx'],
      }),
    );
    expect(add1.status).toBe(200);
    expect(add1.body.ok).toBe(true);
    expect(add1.body.doc.entries).toHaveLength(1);
    expect(fs.existsSync(add1.body.doc.filePath)).toBe(true);

    const addLocal = await mockApp.request(
      'POST',
      '/api/worklog/entry/add',
      JSON.stringify({
        workspacePath: extraWs,
        date: '2026-12-07',
        module: '工作流修改',
        title: '新增发布流水线脚本',
        bullets: ['自动校验产物完整性'],
      }),
    );
    expect(addLocal.status).toBe(200);
    expect(addLocal.body.doc.filePath).toBe(
      path.join(extraWs, '.worklog', '2026', '2026-12', '2026-12-07.md'),
    );

    // 6. GET /tree
    const treeRes = await mockApp.request(
      'GET',
      `/api/worklog/tree?workspace=${encodeURIComponent(wsDir)}`,
    );
    expect(treeRes.status).toBe(200);
    expect(treeRes.body.trees).toHaveLength(1);
    expect(treeRes.body.trees[0].totalDays).toBe(1);
    expect(treeRes.body.trees[0].totalEntries).toBe(1);
    expect(treeRes.body.trees[0].years[0].months[0].days[0].date).toBe('2026-12-07');

    // 7. GET /doc
    const docRes = await mockApp.request(
      'GET',
      `/api/worklog/doc?workspace=${encodeURIComponent(wsDir)}&date=2026-12-07`,
    );
    expect(docRes.status).toBe(200);
    expect(docRes.body.exists).toBe(true);
    expect(docRes.body.entries[0].title).toBe('重构工作日志界面');

    // 8. POST /doc/save (adds custom section and preserves it)
    const editedMd = `${docRes.body.markdown}\n## 自定义备注\n\n- 手动补充验收要点\n`;
    const saveRes = await mockApp.request(
      'POST',
      '/api/worklog/doc/save',
      JSON.stringify({ workspacePath: wsDir, date: '2026-12-07', markdown: editedMd }),
    );
    expect(saveRes.status).toBe(200);
    expect(saveRes.body.doc.markdown).toContain('## 自定义备注');
    expect(saveRes.body.doc.modules).toContain('自定义备注');

    // 9. GET /search
    const searchHit = await mockApp.request(
      'GET',
      `/api/worklog/search?q=${encodeURIComponent('工作日志界面')}&workspace=${encodeURIComponent(wsDir)}`,
    );
    expect(searchHit.status).toBe(200);
    expect(searchHit.body.hits).toHaveLength(1);
    expect(searchHit.body.hits[0].module).toBe('页面修改');

    const searchByModule = await mockApp.request(
      'GET',
      `/api/worklog/search?module=${encodeURIComponent('ETL修改')}&workspace=${encodeURIComponent(wsDir)}`,
    );
    expect(searchByModule.body.hits).toHaveLength(0);

    // 10. POST /digest (including saveAsFile)
    const digestRes = await mockApp.request(
      'POST',
      '/api/worklog/digest',
      JSON.stringify({
        workspacePath: wsDir,
        fromDate: '2026-12-01',
        toDate: '2026-12-07',
        saveAsFile: true,
      }),
    );
    expect(digestRes.status).toBe(200);
    expect(digestRes.body.digest.entriesCount).toBe(1);
    expect(digestRes.body.savedPath).toBeTruthy();
    expect(fs.existsSync(digestRes.body.savedPath)).toBe(true);

    // 11. POST /entry/delete & 12. POST /doc/delete
    const delEntry = await mockApp.request(
      'POST',
      '/api/worklog/entry/delete',
      JSON.stringify({
        workspacePath: wsDir,
        date: '2026-12-07',
        entryId: add1.body.entry.id,
      }),
    );
    expect(delEntry.status).toBe(200);
    expect(delEntry.body.doc.entries).toHaveLength(0);
    // Custom section kept file alive
    expect(delEntry.body.doc.exists).toBe(true);

    const delDoc = await mockApp.request(
      'POST',
      '/api/worklog/doc/delete',
      JSON.stringify({ workspacePath: wsDir, date: '2026-12-07' }),
    );
    expect(delDoc.status).toBe(200);
    expect(fs.existsSync(add1.body.doc.filePath)).toBe(false);

    // 13. GET /agents & 14. GET /models (normal + refresh via atomRunner)
    const agentsRes = await mockApp.request('GET', '/api/worklog/agents');
    expect(agentsRes.status).toBe(200);
    const claudeAgent = agentsRes.body.agents.find((a: any) => a.id === 'claude');
    expect(claudeAgent).toMatchObject({ id: 'claude', installed: true, version: '2.1.0' });

    const modelsRes = await mockApp.request('GET', '/api/worklog/models?agent=claude');
    expect(modelsRes.status).toBe(200);
    expect(modelsRes.body.models).toHaveLength(2);
    expect(modelsRes.body.effortByModel['claude-sonnet-4']).toEqual(['low', 'medium', 'high']);

    const refreshRes = await mockApp.request('GET', '/api/worklog/models?agent=codex&refresh=1');
    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.models[0].id).toBe('codex-o4-mini');
    expect(atomCalls).toHaveLength(1);
    expect(atomCalls[0]).toMatchObject({ atom: 'getCatalog', args: { agent: 'codex', refresh: true } });

    // Remove tracked workspace cleanly
    const remCfg = await mockApp.request(
      'POST',
      '/api/worklog/config',
      JSON.stringify({ removeWorkspace: extraWs }),
    );
    expect(remCfg.status).toBe(200);
    expect(remCfg.body.config.workspaces[normalizeWorkspacePath(extraWs)]).toBeUndefined();
  });

  it('runs isolated one-shot AI summarization, auto-cancels interactions, handles fallback & backfill & test-model', async () => {
    const mockApp = createMockApp();
    const mockHost = createMockHost(wsDir);
    const suppressed: string[] = [];
    const marked: string[] = [];
    const unmarked: string[] = [];

    mounted = mountWorklog({
      app: mockApp.app,
      host: mockHost.host,
      homeDir,
      debounceMs: 30,
      suppressTitle: (k) => suppressed.push(k),
      markSideQuestion: (k) => marked.push(k),
      unmarkSideQuestion: (k) => unmarked.push(k),
    });

    // Seed two sessions: one real dev change, one pure Q&A noise
    mockHost.sessionsList.push(
      {
        sessionKey: 'claude:dev-1',
        agent: 'claude',
        sessionId: 'dev-1',
        title: '新增报表导出接口',
        workdir: wsDir,
        updatedAt: new Date().toISOString(),
        runState: 'idle',
      },
      {
        sessionKey: 'claude:qa-1',
        agent: 'claude',
        sessionId: 'qa-1',
        title: '解释下目录结构',
        workdir: wsDir,
        updatedAt: new Date().toISOString(),
        runState: 'idle',
      },
    );
    mockHost.sessionWorkdirs.set('claude:dev-1', wsDir);
    mockHost.sessionWorkdirs.set('claude:qa-1', wsDir);

    mockHost.histories.set('claude:dev-1', [
      {
        taskId: 't1',
        prompt: '在后端新增报表导出接口并补单测',
        text: '已新增 `server/export.ts` 导出接口，并在 `tests/export.test.ts` 中补充了 5 个测试用例且全部通过。',
        toolCalls: [{ name: 'write_file', input: { path: path.join(wsDir, 'server', 'export.ts') } }],
        updatedAt: new Date(2026, 11, 7, 10, 15, 0).toISOString(),
      },
    ]);
    mockHost.histories.set('claude:qa-1', [
      {
        taskId: 't2',
        prompt: '帮我解释一下项目目录结构是什么',
        text: '该项目包含 electron、server、src 和 shared 四个主要目录，分别负责桌面外壳与业务逻辑。',
        toolCalls: [{ name: 'list_dir', input: { path: wsDir } }],
        updatedAt: new Date(2026, 11, 7, 10, 20, 0).toISOString(),
      },
    ]);

    // Simulate an interactive prompt during AI summarization -> must be auto-canceled!
    mockHost.setPromptHandler(() => ({
      delayMs: 25,
      interactions: [{ promptId: 'perm-1' }],
      text: JSON.stringify({
        shouldLog: true,
        module: '接口与后端',
        title: '新增报表导出接口',
        bullets: ['实现 server/export.ts 导出逻辑并补充单测'],
        files: ['server/export.ts', 'tests/export.test.ts'],
      }),
    }));

    // GET /sessions before backfill
    const sessBefore = await mockApp.request(
      'GET',
      `/api/worklog/sessions?workspace=${encodeURIComponent(wsDir)}`,
    );
    expect(sessBefore.status).toBe(200);
    expect(sessBefore.body.sessions).toHaveLength(2);
    expect(sessBefore.body.sessions.every((s: any) => s.status === 'pending')).toBe(true);

    // POST /backfill processes both: dev-1 logged via AI, qa-1 skipped by Stage-1 noise gate!
    const backfillRes = await mockApp.request(
      'POST',
      '/api/worklog/backfill',
      JSON.stringify({ workspacePath: wsDir, days: 2 }),
    );
    expect(backfillRes.status).toBe(200);
    expect(backfillRes.body.processed).toBe(2);
    expect(backfillRes.body.logged).toBe(1);
    expect(backfillRes.body.skipped).toBe(1);
    expect(backfillRes.body.failed).toBe(0);

    // Verify full one-shot isolation contract!
    expect(mockHost.promptCalls).toHaveLength(1);
    expect(mockHost.promptCalls[0].req.workdir).toBe(path.join(homeDir, 'worklog', '_runner'));
    expect(suppressed).toHaveLength(1);
    expect(marked).toHaveLength(1);
    expect(unmarked).toEqual(marked);
    expect(mockHost.notedOrigins).toHaveLength(1);
    expect(mockHost.notedOrigins[0].origin).toEqual({ kind: 'worklog', authorRole: 'system' });
    expect(mockHost.canceledInteractions).toEqual([{ promptId: 'perm-1', action: 'cancel' }]);
    expect(mockHost.deletedSessions).toHaveLength(1);
    expect(mockHost.host.oneShotSessions?.size).toBe(0);

    // GET /sessions now reflects logged + skipped statuses
    const sessAfter = await mockApp.request(
      'GET',
      `/api/worklog/sessions?workspace=${encodeURIComponent(wsDir)}`,
    );
    const devRow = sessAfter.body.sessions.find((s: any) => s.sessionKey === 'claude:dev-1');
    const qaRow = sessAfter.body.sessions.find((s: any) => s.sessionKey === 'claude:qa-1');
    expect(devRow.status).toBe('logged');
    expect(devRow.lastModule).toBe('接口与后端');
    expect(qaRow.status).toBe('skipped');

    // AI failure degrades cleanly to rule-fallback when fallbackToDirectExtract = true
    mockHost.setPromptHandler(() => ({ error: 'model rate limit exceeded' }));
    const fallbackRes = await mockApp.request(
      'POST',
      '/api/worklog/summarize',
      JSON.stringify({
        workspacePath: wsDir,
        sessionKey: 'claude:dev-1',
        force: true,
        date: '2026-12-07',
      }),
    );
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.body.status).toBe('logged');
    expect(fallbackRes.body.entry.source).toBe('rule-fallback');

    // POST /test-model success & failure
    mockHost.setPromptHandler(() => ({ text: 'OK' }));
    const testOk = await mockApp.request(
      'POST',
      '/api/worklog/test-model',
      JSON.stringify({ agentId: 'claude', modelId: 'claude-sonnet-4' }),
    );
    expect(testOk.status).toBe(200);
    expect(testOk.body.ok).toBe(true);
    expect(testOk.body.reply).toBe('OK');

    mockHost.setPromptHandler(() => ({ error: 'invalid api key' }));
    const testFail = await mockApp.request(
      'POST',
      '/api/worklog/test-model',
      JSON.stringify({ agentId: 'claude', modelId: 'claude-sonnet-4' }),
    );
    expect(testFail.status).toBe(200);
    expect(testFail.body.ok).toBe(false);
    expect(testFail.body.error).toContain('invalid api key');

    // GET /activity returns newest-first records
    const actRes = await mockApp.request('GET', '/api/worklog/activity?limit=10');
    expect(actRes.status).toBe(200);
    expect(actRes.body.activeJobs).toBe(0);
    expect(actRes.body.items.length).toBeGreaterThanOrEqual(4);
  });

  it('auto-summarizes via host.onTurnSettled with debounce, worktree resolution, and loop protection', async () => {
    const mockApp = createMockApp();
    const mockHost = createMockHost(wsDir, worktreeDir);

    mounted = mountWorklog({
      app: mockApp.app,
      host: mockHost.host,
      homeDir,
      debounceMs: 40,
    });

    // Session running inside a git worktree of DemoRepo
    const sk = 'codex:wt-session';
    mockHost.sessionWorkdirs.set(sk, worktreeDir);
    mockHost.histories.set(sk, [
      {
        taskId: 'wt-task-1',
        prompt: '修复暗色主题下按钮对比度',
        text: '已修改 `src/worklog/worklog.css` 按钮变量并验证暗色/亮色主题一致。',
        toolCalls: [{ name: 'edit_file', input: { path: path.join(worktreeDir, 'src', 'worklog', 'worklog.css') } }],
        updatedAt: new Date(2026, 11, 7, 16, 30, 0).toISOString(),
      },
    ]);

    mockHost.setPromptHandler(() => ({
      text: JSON.stringify({
        shouldLog: true,
        module: '页面修改',
        title: '修复暗色主题按钮对比度',
        bullets: ['统一使用 Kitsune 原生主题色变量'],
        files: ['src/worklog/worklog.css'],
      }),
    }));

    // 1. Failure turn must be ignored
    mockHost.emitTurnSettled(sk, 'wt-task-err', new Error('aborted'));

    // 2. One-shot session must be ignored
    mockHost.host.oneShotSessions?.add('codex:oneshot-1');
    mockHost.emitTurnSettled('codex:oneshot-1', 't-os', null);

    // 3. Rapid double settlement debounces to ONE summarization call
    mockHost.emitTurnSettled(sk, 'wt-task-1', null);
    mockHost.emitTurnSettled(sk, 'wt-task-1', null);

    await vi.waitFor(
      async () => {
        const doc = mounted!.service.getDoc(wsDir, '2026-12-07');
        expect(doc.exists).toBe(true);
        expect(doc.entries).toHaveLength(1);
      },
      { timeout: 1500 },
    );

    // Resolved worktree session into parent workspace DemoRepo, with only 1 prompt call (no recursion!)
    expect(mockHost.promptCalls).toHaveLength(1);
    const doc = mounted.service.getDoc(wsDir, '2026-12-07');
    expect(doc.entries[0].title).toBe('修复暗色主题按钮对比度');
    expect(doc.entries[0].sessionKey).toBe(sk);

    // Dispose unsubscribes from host.onTurnSettled cleanly
    mounted.dispose();
    expect(mockHost.settledListeners.size).toBe(0);
  });

  it('falls back gracefully to shared/agents.json when host is absent and blocks invalid inputs / path traversal', async () => {
    const mockApp = createMockApp();
    mounted = mountWorklog({
      app: mockApp.app,
      host: null,
      homeDir,
    });

    // Agents fallback
    const agentsRes = await mockApp.request('GET', '/api/worklog/agents');
    expect(agentsRes.status).toBe(200);
    expect(agentsRes.body.agents.some((a: any) => a.id === 'claude')).toBe(true);

    // Security checks: invalid date, path traversal, relative path, invalid JSON, inverted digest dates
    const badDate = await mockApp.request(
      'GET',
      `/api/worklog/doc?workspace=${encodeURIComponent(wsDir)}&date=../etc/passwd`,
    );
    expect(badDate.status).toBe(400);

    const impossibleDate = await mockApp.request(
      'GET',
      `/api/worklog/doc?workspace=${encodeURIComponent(wsDir)}&date=2026-02-30`,
    );
    expect(impossibleDate.status).toBe(400);

    const traversalWs = await mockApp.request(
      'POST',
      '/api/worklog/workspace/track',
      JSON.stringify({ workspacePath: path.join(wsDir, '..', 'escape') }),
    );
    // Note: path.join resolves '..'; test literal traversal string directly:
    expect(traversalWs.status).toBe(200);
    const rawTraversal = await mockApp.request(
      'POST',
      '/api/worklog/workspace/track',
      JSON.stringify({ workspacePath: 'D:\\repos\\safe\\..\\secret' }),
    );
    expect(rawTraversal.status).toBe(400);

    const relWs = await mockApp.request(
      'POST',
      '/api/worklog/workspace/track',
      JSON.stringify({ workspacePath: 'relative/dir' }),
    );
    expect(relWs.status).toBe(400);

    const badJson = await mockApp.request('POST', '/api/worklog/config', '{broken-json');
    expect(badJson.status).toBe(400);

    const badRange = await mockApp.request(
      'POST',
      '/api/worklog/digest',
      JSON.stringify({
        workspacePath: wsDir,
        fromDate: '2026-12-10',
        toDate: '2026-12-05',
      }),
    );
    expect(badRange.status).toBe(400);
  });

  it('serializes concurrent atom getCatalog calls, limits !refresh fallback to lazy agents, and caches/dedupes listAgents', async () => {
    const mockApp = createMockApp();
    const mockHost = createMockHost(wsDir);

    let cliRowsCalls = 0;
    mockHost.host.cliRows = async () => {
      cliRowsCalls += 1;
      await new Promise((r) => setTimeout(r, 25));
      return [
        { id: 'claude', label: 'Claude Code', installed: true, version: '2.1.0' },
        { id: 'antigravity', label: 'Antigravity', installed: true, version: '1.0.0' },
      ];
    };
    mockHost.host.getCatalog = async () => ({ models: [], defaultModel: '', effortByModel: {} });

    let activeAtomCalls = 0;
    let maxConcurrentAtomCalls = 0;
    const atomCalls: Array<{ agent: string; refresh: boolean; timeoutMs?: number }> = [];

    mounted = mountWorklog({
      app: mockApp.app,
      host: mockHost.host,
      homeDir,
      agentsCacheTtlMs: 80,
      atomRunner: {
        call: async (req) => {
          activeAtomCalls += 1;
          maxConcurrentAtomCalls = Math.max(maxConcurrentAtomCalls, activeAtomCalls);
          const agent = String(req.args?.agent ?? '');
          const refresh = Boolean(req.args?.refresh);
          atomCalls.push({ agent, refresh, timeoutMs: req.timeoutMs });
          await new Promise((r) => setTimeout(r, 30));
          activeAtomCalls -= 1;
          return {
            ok: true,
            frames: [
              {
                type: 'catalog',
                agent,
                models: [{ id: `${agent}-m1`, label: `${agent} Model 1` }],
                defaultModel: `${agent}-m1`,
              },
            ],
          };
        },
      },
    });

    // 1. Concurrent listAgents calls share one in-flight cliRows probe
    const [a1, a2, a3] = await Promise.all([
      mockApp.request('GET', '/api/worklog/agents'),
      mockApp.request('GET', '/api/worklog/agents'),
      mockApp.request('GET', '/api/worklog/agents'),
    ]);
    expect(a1.status).toBe(200);
    expect(a2.status).toBe(200);
    expect(a3.status).toBe(200);
    expect(cliRowsCalls).toBe(1);

    // Immediate follow-up hits TTL cache (still 1 cliRows call)
    const aCached = await mockApp.request('GET', '/api/worklog/agents');
    expect(aCached.status).toBe(200);
    expect(cliRowsCalls).toBe(1);

    // After TTL expiry, next call re-probes cliRows
    await new Promise((r) => setTimeout(r, 100));
    const aFresh = await mockApp.request('GET', '/api/worklog/agents');
    expect(aFresh.status).toBe(200);
    expect(cliRowsCalls).toBe(2);

    // 2. Non-lazy agent (claude) with empty host.getCatalog must NOT invoke atomRunner on !refresh
    const nonLazyRes = await mockApp.request('GET', '/api/worklog/models?agent=claude');
    expect(nonLazyRes.status).toBe(200);
    expect(nonLazyRes.body.models).toEqual([]);
    expect(atomCalls).toHaveLength(0);

    // 3. Concurrent lazy-agent & refresh calls MUST serialize through __atom_catalog__ (never overlap!)
    const [m1, m2, m3] = await Promise.all([
      mockApp.request('GET', '/api/worklog/models?agent=antigravity'),
      mockApp.request('GET', '/api/worklog/models?agent=codex'),
      mockApp.request('GET', '/api/worklog/models?agent=claude&refresh=1'),
    ]);
    expect(m1.status).toBe(200);
    expect(m2.status).toBe(200);
    expect(m3.status).toBe(200);
    expect(m1.body.models[0].id).toBe('antigravity-m1');
    expect(m2.body.models[0].id).toBe('codex-m1');
    expect(m3.body.models[0].id).toBe('claude-m1');
    expect(maxConcurrentAtomCalls).toBe(1);
    expect(atomCalls).toHaveLength(3);
    expect(atomCalls.find((c) => c.agent === 'antigravity')).toMatchObject({
      refresh: false,
      timeoutMs: 5000,
    });
    expect(atomCalls.find((c) => c.agent === 'codex')).toMatchObject({
      refresh: false,
      timeoutMs: 5000,
    });
    expect(atomCalls.find((c) => c.agent === 'claude')).toMatchObject({
      refresh: true,
      timeoutMs: 12_000,
    });
  });
});
