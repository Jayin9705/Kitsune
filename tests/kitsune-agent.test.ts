import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AcpServer,
  buildAnthropicEndpoint,
  buildOpenAiEndpoint,
  callLlmStream,
  DEFAULT_MAX_STEPS,
  deriveSessionTitle,
  discoverInstructionsAndSkills,
  executeBuiltinTool,
  executeLoadSkill,
  formatAnthropicPayload,
  formatInstructionsAndSkillsPrompt,
  formatOpenAiMessages,
  KitsuneAgent,
  LlmConfigError,
  McpHttpClient,
  McpManager,
  McpStdioClient,
  normalizeMaxSteps,
  normalizePermissionMode,
  parseCliArgs,
  parseMcpServersConfig,
  PermissionManager,
  resolveBundledComputerUseConfig,
  resolveModelConfig,
  resolveWireProtocol,
  runTui,
  SessionStore,
  validateModelConfig,
} from '../kitsune-agent/index';
import type { ContentBlock, Message, ModelConfig } from '../kitsune-agent/types';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // ignore transient Windows EPERM lock from exiting child shells
      }
    }
  }
});

function makeSseResponse(events: string[], headers: Record<string, string> = {}): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of events) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream', ...headers },
  });
}

function makeGatedSseResponse(
  initialEvents: string[],
  finalEvents: string[],
  gate: Promise<void>,
  signal?: AbortSignal,
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let finished = false;
      const onAbort = () => {
        if (finished) return;
        finished = true;
        try {
          controller.error(new DOMException('Aborted', 'AbortError'));
        } catch {
          // ignore
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      for (const chunk of initialEvents) {
        controller.enqueue(encoder.encode(chunk));
      }
      void gate.then(() => {
        signal?.removeEventListener('abort', onAbort);
        if (finished) return;
        finished = true;
        for (const chunk of finalEvents) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      });
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

describe('kitsune-agent config & no-default-model enforcement', () => {
  it('never hardcodes a default model or bundled API key', () => {
    const cfg = resolveModelConfig({ env: {} });
    expect(cfg.model).toBe('');
    expect(cfg.baseUrl).toBe('');
    expect(cfg.apiKey).toBe('');
    expect(cfg.wire).toBe('auto');

    const validation = validateModelConfig(cfg);
    expect(validation.ok).toBe(false);
    expect(validation.missing).toEqual(['model', 'baseUrl', 'apiKey']);
    expect(validation.message).toContain('no default model or bundled API key');
    expect(validation.message).toContain('/model');
  });

  it('resolves Kitsune, OpenAI, and Anthropic env vars and wire auto-detection accurately', () => {
    const cfg = resolveModelConfig({
      env: {
        KITSUNE_MODEL: 'claude-sonnet-4-5',
        KITSUNE_API_BASE_URL: 'http://127.0.0.1:43831/v1/',
        KITSUNE_API_KEY: 'local-token',
        KITSUNE_CONTEXT_WINDOW: '128000',
        KITSUNE_MAX_OUTPUT_TOKENS: '4096',
      },
    });
    expect(cfg.model).toBe('claude-sonnet-4-5');
    expect(cfg.baseUrl).toBe('http://127.0.0.1:43831/v1');
    expect(cfg.contextWindow).toBe(128000);
    expect(cfg.maxTokens).toBe(4096);
    // OpenAI-compatible proxy serving Claude models must stay on openai wire in auto mode
    expect(resolveWireProtocol(cfg, {})).toBe('openai');
    expect(buildOpenAiEndpoint(cfg.baseUrl)).toBe('http://127.0.0.1:43831/v1/chat/completions');
    expect(buildOpenAiEndpoint('http://127.0.0.1:43831')).toBe(
      'http://127.0.0.1:43831/v1/chat/completions',
    );

    const anthCfg = resolveModelConfig({
      env: {
        ANTHROPIC_MODEL: 'claude-3-7-sonnet',
        ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
        ANTHROPIC_AUTH_TOKEN: 'sk-ant-test',
      },
    });
    expect(resolveWireProtocol(anthCfg, { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' })).toBe(
      'anthropic',
    );
    expect(buildAnthropicEndpoint(anthCfg.baseUrl)).toBe('https://api.anthropic.com/v1/messages');
  });

  it('allows loopback base URL without API key but requires API key for remote URLs', () => {
    const localCfg: ModelConfig = {
      model: 'local-llm',
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: '',
      wire: 'openai',
    };
    expect(validateModelConfig(localCfg).ok).toBe(true);

    const remoteCfg: ModelConfig = {
      model: 'remote-llm',
      baseUrl: 'https://api.example.com/v1',
      apiKey: '',
      wire: 'openai',
    };
    const res = validateModelConfig(remoteCfg);
    expect(res.ok).toBe(false);
    expect(res.missing).toEqual(['apiKey']);
  });
});

describe('kitsune-agent LLM streaming SSE client', () => {
  it('streams OpenAI reasoning_content, text, tool_calls, usage, and multimodal tool images', async () => {
    const chunks = [
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'Think ' } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning: 'more.' } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'Hello ' } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'world!' } }] })}\n\n`,
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: 'call_1', function: { name: 'read_file', arguments: '{"pa' } },
              ],
            },
          },
        ],
      })}\n\n`,
      // Also verifies repeated function name from proxies does not duplicate name
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, function: { name: 'read_file', arguments: 'th":"a.txt"}' } },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
      })}\n\n`,
      `data: ${JSON.stringify({
        choices: [],
        usage: {
          prompt_tokens: 120,
          completion_tokens: 45,
          total_tokens: 165,
          prompt_tokens_details: { cached_tokens: 30 },
          completion_tokens_details: { reasoning_tokens: 10 },
        },
      })}\n\n`,
      'data: [DONE]\n\n',
    ];

    let capturedBody: any = null;
    const mockFetch: typeof fetch = async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}'));
      return makeSseResponse(chunks);
    };

    const messages: Message[] = [
      { role: 'system', content: 'Be helpful.' },
      { role: 'user', content: 'Check screen' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'prev_1', name: 'mcp__cu__snap', arguments: {} }],
      },
      {
        role: 'tool',
        toolCallId: 'prev_1',
        toolName: 'mcp__cu__snap',
        content: [
          { type: 'text', text: 'Screenshot captured' },
          { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
        ],
      },
    ];

    const formatted = formatOpenAiMessages(messages);
    // Tool image should be injected cleanly as a follow-up multimodal user message for OpenAI compatibility
    expect(formatted[formatted.length - 1].role).toBe('user');
    const lastContent = formatted[formatted.length - 1].content as any[];
    expect(lastContent.some((c) => c.type === 'image_url' && c.image_url.url.startsWith('data:image/png;base64,'))).toBe(true);

    let streamedText = '';
    let streamedThinking = '';
    const res = await callLlmStream({
      config: {
        model: 'test-openai-model',
        baseUrl: 'https://mock.openai.local/v1',
        apiKey: 'sk-test',
        wire: 'openai',
      },
      messages,
      fetchImpl: mockFetch,
      callbacks: {
        onTextDelta: (t) => {
          streamedText += t;
        },
        onThinkingDelta: (t) => {
          streamedThinking += t;
        },
      },
    });

    expect(capturedBody.model).toBe('test-openai-model');
    expect(streamedThinking).toBe('Think more.');
    expect(streamedText).toBe('Hello world!');
    expect(res.toolCalls).toHaveLength(1);
    expect(res.toolCalls[0]).toMatchObject({
      id: 'call_1',
      name: 'read_file',
      arguments: { path: 'a.txt' },
    });
    expect(res.stopReason).toBe('tool_use');
    expect(res.usage).toMatchObject({
      inputTokens: 120,
      outputTokens: 45,
      cacheReadTokens: 30,
      reasoningTokens: 10,
      totalTokens: 165,
    });
  });

  it('streams Anthropic Messages thinking, text, tool_use, usage, and preserves tool_result images', async () => {
    const events = [
      `event: message_start\ndata: ${JSON.stringify({
        type: 'message_start',
        message: { usage: { input_tokens: 200, cache_read_input_tokens: 50, output_tokens: 0 } },
      })}\n\n`,
      `event: content_block_start\ndata: ${JSON.stringify({
        index: 0,
        content_block: { type: 'thinking', thinking: '' },
      })}\n\n`,
      `event: content_block_delta\ndata: ${JSON.stringify({
        index: 0,
        delta: { type: 'thinking_delta', thinking: 'Planning step' },
      })}\n\n`,
      `event: content_block_delta\ndata: ${JSON.stringify({
        index: 0,
        delta: { type: 'signature_delta', signature: 'sig_abc' },
      })}\n\n`,
      `event: content_block_start\ndata: ${JSON.stringify({
        index: 1,
        content_block: { type: 'text', text: '' },
      })}\n\n`,
      `event: content_block_delta\ndata: ${JSON.stringify({
        index: 1,
        delta: { type: 'text_delta', text: 'Inspecting file.' },
      })}\n\n`,
      `event: content_block_start\ndata: ${JSON.stringify({
        index: 2,
        content_block: { type: 'tool_use', id: 'toolu_1', name: 'edit_file', input: {} },
      })}\n\n`,
      `event: content_block_delta\ndata: ${JSON.stringify({
        index: 2,
        delta: { type: 'input_json_delta', partial_json: '{"path":"x.ts",' },
      })}\n\n`,
      `event: content_block_delta\ndata: ${JSON.stringify({
        index: 2,
        delta: { type: 'input_json_delta', partial_json: '"target":"a","replacement":"b"}' },
      })}\n\n`,
      `event: message_delta\ndata: ${JSON.stringify({
        delta: { stop_reason: 'tool_use' },
        usage: { output_tokens: 60 },
      })}\n\n`,
    ];

    const payload = formatAnthropicPayload(
      [
        { role: 'system', content: 'Sys prompt' },
        { role: 'user', content: 'Do it' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'tu_prev', name: 'snap', arguments: {} }],
        },
        {
          role: 'tool',
          toolCallId: 'tu_prev',
          content: [
            { type: 'text', text: 'Captured' },
            { type: 'image', mimeType: 'image/png', data: 'AAAA' },
          ],
        },
      ],
      undefined,
      { model: 'claude-test', baseUrl: 'https://api.anthropic.com', apiKey: 'k', wire: 'anthropic' },
    );
    expect(payload.system).toBe('Sys prompt');
    const toolResultBlock = (payload.messages as any[])[2].content[0];
    expect(toolResultBlock.type).toBe('tool_result');
    expect(toolResultBlock.content[1]).toMatchObject({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'AAAA' },
    });

    const mockFetch: typeof fetch = async (url, init) => {
      expect(String(url)).toBe('https://api.anthropic.com/v1/messages');
      const headers = init?.headers as Record<string, string>;
      expect(headers['x-api-key']).toBe('sk-ant-key');
      expect(headers['anthropic-version']).toBe('2023-06-01');
      return makeSseResponse(events);
    };

    const res = await callLlmStream({
      config: {
        model: 'claude-test',
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'sk-ant-key',
        wire: 'anthropic',
      },
      messages: [{ role: 'user', content: 'Hi' }],
      fetchImpl: mockFetch,
    });

    expect(res.thinking).toBe('Planning step');
    expect(res.thinkingSignature).toBe('sig_abc');
    expect(res.text).toBe('Inspecting file.');
    expect(res.toolCalls).toHaveLength(1);
    expect(res.toolCalls[0]).toMatchObject({
      id: 'toolu_1',
      name: 'edit_file',
      arguments: { path: 'x.ts', target: 'a', replacement: 'b' },
    });
    expect(res.stopReason).toBe('tool_use');
    expect(res.usage).toMatchObject({
      inputTokens: 200,
      outputTokens: 60,
      cacheReadTokens: 50,
      totalTokens: 310,
    });
  });

  it('updates Anthropic cacheRead/cacheWrite/input tokens in message_delta and totals all categories', async () => {
    const events = [
      `event: message_start\ndata: ${JSON.stringify({
        type: 'message_start',
        message: { usage: { input_tokens: 100, output_tokens: 0 } },
      })}\n\n`,
      `event: content_block_delta\ndata: ${JSON.stringify({
        index: 0,
        delta: { type: 'text_delta', text: 'ok' },
      })}\n\n`,
      `event: message_delta\ndata: ${JSON.stringify({
        delta: { stop_reason: 'end_turn' },
        usage: {
          input_tokens: 120,
          output_tokens: 30,
          cache_read_input_tokens: 400,
          cache_creation_input_tokens: 80,
        },
      })}\n\n`,
    ];

    const res = await callLlmStream({
      config: {
        model: 'claude-delta',
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'sk-ant-key',
        wire: 'anthropic',
      },
      messages: [{ role: 'user', content: 'Hi' }],
      fetchImpl: async () => makeSseResponse(events),
    });

    expect(res.usage).toEqual({
      inputTokens: 120,
      outputTokens: 30,
      reasoningTokens: 0,
      cacheReadTokens: 400,
      cacheWriteTokens: 80,
      totalTokens: 630,
    });
  });

  it('throws LlmConfigError when model is not configured', async () => {
    await expect(
      callLlmStream({
        config: { model: '', baseUrl: '', apiKey: '', wire: 'auto' },
        messages: [{ role: 'user', content: 'Hi' }],
      }),
    ).rejects.toBeInstanceOf(LlmConfigError);
  });

  it('retries without stream_options on strict OpenAI proxies and supports AbortSignal cancellation', async () => {
    let attempts = 0;
    const mockFetch: typeof fetch = async (_url, init) => {
      attempts++;
      const parsed = JSON.parse(String(init?.body ?? '{}'));
      if (attempts === 1) {
        expect(parsed.stream_options).toEqual({ include_usage: true });
        return new Response('Unknown field: stream_options', { status: 400 });
      }
      expect(parsed.stream_options).toBeUndefined();
      return makeSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'fallback ok' }, finish_reason: 'stop' }] })}\n\n`,
        'data: [DONE]\n\n',
      ]);
    };

    const res = await callLlmStream({
      config: {
        model: 'strict-model',
        baseUrl: 'https://strict.proxy.local/v1',
        apiKey: 'sk-strict',
        wire: 'openai',
      },
      messages: [{ role: 'user', content: 'Ping' }],
      fetchImpl: mockFetch,
    });
    expect(attempts).toBe(2);
    expect(res.text).toBe('fallback ok');

    // Streamed tool names with repeated trailing chars ("she"+"l"+"l" -> "shell") and cumulative prefixes
    const streamedNamesFetch: typeof fetch = async () =>
      makeSseResponse([
        `data: ${JSON.stringify({
          choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'she', arguments: '' } }] } }],
        })}\n\n`,
        `data: ${JSON.stringify({
          choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'l', arguments: '' } }] } }],
        })}\n\n`,
        `data: ${JSON.stringify({
          choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'l', arguments: '{"command":"hi"}' } }] } }],
        })}\n\n`,
        `data: ${JSON.stringify({
          choices: [{ delta: { tool_calls: [{ index: 1, id: 'c2', function: { name: 'mcp_', arguments: '' } }] } }],
        })}\n\n`,
        `data: ${JSON.stringify({
          choices: [{ delta: { tool_calls: [{ index: 1, function: { name: '_', arguments: '' } }] } }],
        })}\n\n`,
        `data: ${JSON.stringify({
          choices: [{ delta: { tool_calls: [{ index: 1, function: { name: 'cu', arguments: '{}' } }] }, finish_reason: 'tool_calls' }],
        })}\n\n`,
        'data: [DONE]\n\n',
      ]);
    const nameRes = await callLlmStream({
      config: {
        model: 'stream-name-model',
        baseUrl: 'https://stream.proxy.local/v1',
        apiKey: 'sk-test',
        wire: 'openai',
      },
      messages: [{ role: 'user', content: 'Run' }],
      fetchImpl: streamedNamesFetch,
    });
    expect(nameRes.toolCalls.map((t) => t.name)).toEqual(['shell', 'mcp__cu']);

    // AbortSignal cancellation mid-stream
    const ac = new AbortController();
    const slowFetch: typeof fetch = async (_url, init) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              `data: ${JSON.stringify({ choices: [{ delta: { content: 'partial' } }] })}\n\n`,
            ),
          );
          init?.signal?.addEventListener('abort', () => {
            controller.error(new DOMException('Aborted', 'AbortError'));
          });
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    };

    await expect(
      callLlmStream({
        config: {
          model: 'slow-model',
          baseUrl: 'https://slow.proxy.local/v1',
          apiKey: 'sk-slow',
          wire: 'openai',
        },
        messages: [{ role: 'user', content: 'Wait' }],
        fetchImpl: slowFetch,
        signal: ac.signal,
        callbacks: {
          onTextDelta: () => ac.abort(),
        },
      }),
    ).rejects.toThrow();
  });
});

describe('kitsune-agent built-in core tools', () => {
  it('supports write_file, read_file (line ranges + binary check), edit_file, list_dir, glob, search, shell, and web_fetch', async () => {
    const dir = makeTempDir('kitsune-tools-');
    let currentCwd = dir;
    const ctx = () => ({
      cwd: currentCwd,
      workspaceRoot: dir,
      setCwd: (next: string) => {
        currentCwd = next;
      },
      env: { ...process.env, JAY_RG_BIN: '' },
    });

    // write_file + read_file
    const wr = await executeBuiltinTool(
      'write_file',
      { path: 'src/demo.ts', content: 'line1\nconst alpha = 1;\nline3\nconst beta = 2;\n' },
      ctx(),
    );
    expect(wr.isError).toBe(false);

    const rd = await executeBuiltinTool(
      'read_file',
      { path: 'src/demo.ts', start_line: 2, end_line: 3 },
      ctx(),
    );
    expect(rd.isError).toBe(false);
    expect((rd.content[0] as any).text).toContain('2 | const alpha = 1;');
    expect((rd.content[0] as any).text).not.toContain('const beta = 2;');

    // binary-safe check
    fs.writeFileSync(path.join(dir, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02, 0x03]));
    const binRd = await executeBuiltinTool('read_file', { path: 'bin.dat' }, ctx());
    expect(binRd.isError).toBe(true);
    expect((binRd.content[0] as any).text).toContain('Binary file detected');

    // edit_file
    const ed = await executeBuiltinTool(
      'edit_file',
      { path: 'src/demo.ts', target: 'const alpha = 1;', replacement: 'const alpha = 42;' },
      ctx(),
    );
    expect(ed.isError).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'src/demo.ts'), 'utf8')).toContain('const alpha = 42;');

    // list_dir & glob
    const ld = await executeBuiltinTool('list_dir', { max_depth: 2 }, ctx());
    expect((ld.content[0] as any).text).toContain('src/');
    expect((ld.content[0] as any).text).toContain('demo.ts');

    const gl = await executeBuiltinTool('glob', { pattern: '**/*.ts' }, ctx());
    expect((gl.content[0] as any).text).toContain('src/demo.ts');

    // search (pure-Node fallback forced by empty JAY_RG_BIN in a dir without vendor/native)
    const sr = await executeBuiltinTool('search', { pattern: 'alpha = 42' }, ctx());
    expect(sr.isError).toBe(false);
    expect((sr.content[0] as any).text).toContain('demo.ts:2:');

    // shell with cwd tracking
    const sh = await executeBuiltinTool(
      'shell',
      { command: 'cd src; echo KITSUNE_OK' },
      ctx(),
    );
    expect(sh.isError).toBe(false);
    expect((sh.content[0] as any).text).toContain('KITSUNE_OK');
    expect(path.resolve(currentCwd)).toBe(path.resolve(dir, 'src'));

    // shell trailing comment must not swallow exit-code/cwd footer, and failed cmdlets must report isError=true
    const shComment = await executeBuiltinTool(
      'shell',
      { command: 'cd .. # trailing comment' },
      ctx(),
    );
    expect(shComment.isError).toBe(false);
    expect(path.resolve(currentCwd)).toBe(path.resolve(dir));

    const shFail = await executeBuiltinTool(
      'shell',
      { command: process.platform === 'win32' ? 'Get-Item __definitely_missing_kitsune_file__' : 'ls __definitely_missing_kitsune_file__' },
      ctx(),
    );
    expect(shFail.isError).toBe(true);
    expect((shFail.content[0] as any).text).not.toContain('Exit code: 0');

    // web_fetch (mocked)
    const wf = await executeBuiltinTool(
      'web_fetch',
      { url: 'https://example.test/page' },
      {
        ...ctx(),
        fetchImpl: async () =>
          new Response(
            '<html><head><script>bad()</script></head><body><h1>Hello</h1><p>Clean text</p></body></html>',
            { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
          ),
      },
    );
    expect(wf.isError).toBe(false);
    const wfText = (wf.content[0] as any).text;
    expect(wfText).toContain('Hello');
    expect(wfText).toContain('Clean text');
    expect(wfText).not.toContain('bad()');
  }, 20_000);
});

describe('kitsune-agent permissions engine', () => {
  it('enforces all 5 modes (plan, auto, acceptEdits, workspace, full) plus Kitsune aliases', async () => {
    expect(normalizePermissionMode('read-only')).toBe('plan');
    expect(normalizePermissionMode('default')).toBe('auto');
    expect(normalizePermissionMode('ask')).toBe('auto');
    expect(normalizePermissionMode('acceptEdits')).toBe('acceptEdits');
    expect(normalizePermissionMode('accept-edits')).toBe('acceptEdits');
    expect(normalizePermissionMode('auto-edit')).toBe('acceptEdits');
    expect(normalizePermissionMode('workspace-edit')).toBe('workspace');
    expect(normalizePermissionMode('bypassPermissions')).toBe('full');
    expect(normalizePermissionMode('yolo')).toBe('full');

    const ws = makeTempDir('kitsune-perm-ws-');
    const outside = makeTempDir('kitsune-perm-out-');
    const insideFile = path.join(ws, 'app.ts');
    const outsideFile = path.join(outside, 'secret.txt');

    const pm = new PermissionManager({ mode: 'workspace', workspaceRoot: ws });
    // workspace mode: inside read/write/safe-shell auto; outside & destructive & computer-use ask
    expect(
      pm.evaluate({ toolName: 'read_file', category: 'read', args: {}, paths: [insideFile] }).action,
    ).toBe('allow');
    expect(
      pm.evaluate({ toolName: 'write_file', category: 'write', args: {}, paths: [insideFile] })
        .action,
    ).toBe('allow');
    expect(
      pm.evaluate({
        toolName: 'shell',
        category: 'shell',
        args: { command: 'npm test' },
        cwd: ws,
      }).action,
    ).toBe('allow');
    expect(
      pm.evaluate({ toolName: 'read_file', category: 'read', args: {}, paths: [outsideFile] })
        .action,
    ).toBe('ask');
    expect(
      pm.evaluate({ toolName: 'write_file', category: 'write', args: {}, paths: [outsideFile] })
        .action,
    ).toBe('ask');

    // acceptEdits mode: inside read/write auto; shell (even inside workspace), outside paths, and GUI ask
    pm.setMode('acceptEdits');
    expect(
      pm.evaluate({ toolName: 'read_file', category: 'read', args: {}, paths: [insideFile] }).action,
    ).toBe('allow');
    expect(
      pm.evaluate({ toolName: 'write_file', category: 'write', args: {}, paths: [insideFile] })
        .action,
    ).toBe('allow');
    expect(
      pm.evaluate({ toolName: 'write_file', category: 'write', args: {}, paths: [outsideFile] })
        .action,
    ).toBe('ask');
    expect(
      pm.evaluate({
        toolName: 'shell',
        category: 'shell',
        args: { command: 'npm test' },
        cwd: ws,
      }).action,
    ).toBe('ask');
    expect(
      pm.evaluate({
        toolName: 'mcp__cu__click',
        category: 'computer_use',
        args: {},
        serverName: 'computer-use',
      }).action,
    ).toBe('ask');

    pm.setMode('workspace');

    // Symlink/junction pointing outside workspace with nested non-existent subdir must NOT escape workspace
    const outLink = path.join(ws, 'outlink');
    fs.symlinkSync(outside, outLink, process.platform === 'win32' ? 'junction' : 'dir');
    const nestedEscape = path.join(outLink, 'newdir', 'nested', 'escape.txt');
    const escapeEval = pm.evaluate({
      toolName: 'write_file',
      category: 'write',
      args: {},
      paths: [nestedEscape],
    });
    expect(escapeEval.action).toBe('ask');
    expect(escapeEval.request?.outsideWorkspace).toBe(true);
    const destructiveEval = pm.evaluate({
      toolName: 'shell',
      category: 'shell',
      args: { command: 'rm -rf ./dist' },
      cwd: ws,
    });
    expect(destructiveEval.action).toBe('ask');
    expect(destructiveEval.request?.destructive).toBe(true);
    expect(
      pm.evaluate({
        toolName: 'mcp__cu__click',
        category: 'computer_use',
        args: {},
        serverName: 'computer-use',
      }).action,
    ).toBe('ask');

    // auto mode: inside reads auto; outside reads, writes, shell, computer-use ask
    pm.setMode('auto');
    expect(
      pm.evaluate({ toolName: 'read_file', category: 'read', args: {}, paths: [insideFile] })
        .action,
    ).toBe('allow');
    expect(
      pm.evaluate({ toolName: 'read_file', category: 'read', args: {}, paths: [outsideFile] })
        .action,
    ).toBe('ask');
    expect(
      pm.evaluate({ toolName: 'write_file', category: 'write', args: {}, paths: [insideFile] })
        .action,
    ).toBe('ask');
    expect(
      pm.evaluate({
        toolName: 'shell',
        category: 'shell',
        args: { command: 'echo hi' },
        cwd: ws,
      }).action,
    ).toBe('ask');

    // Session allow_always caches non-destructive rule
    const firstAsk = await pm.checkOrPrompt(
      { toolName: 'write_file', category: 'write', args: {}, paths: [insideFile] },
      async () => 'allow_always',
    );
    expect(firstAsk.allowed).toBe(true);
    expect(
      pm.evaluate({ toolName: 'write_file', category: 'write', args: {}, paths: [insideFile] })
        .action,
    ).toBe('allow');

    // full mode: everything auto
    pm.setMode('full');
    expect(
      pm.evaluate({ toolName: 'write_file', category: 'write', args: {}, paths: [outsideFile] })
        .action,
    ).toBe('allow');
    expect(
      pm.evaluate({
        toolName: 'mcp__cu__click',
        category: 'computer_use',
        args: {},
        serverName: 'computer-use',
      }).action,
    ).toBe('allow');

    // plan mode: read-only allowed, mutating denied directly
    pm.setMode('plan');
    expect(
      pm.evaluate({ toolName: 'read_file', category: 'read', args: {}, paths: [insideFile] }).action,
    ).toBe('allow');
    expect(
      pm.evaluate({ toolName: 'write_file', category: 'write', args: {}, paths: [insideFile] })
        .action,
    ).toBe('deny');
    expect(
      pm.evaluate({ toolName: 'shell', category: 'shell', args: { command: 'echo hi' }, cwd: ws })
        .action,
    ).toBe('deny');
  });
});

describe('kitsune-agent skills & JSONL session persistence', () => {
  it('discovers AGENTS.md and SKILL.md and loads full skill body on demand', () => {
    const ws = makeTempDir('kitsune-skills-');
    fs.writeFileSync(path.join(ws, 'AGENTS.md'), 'Always write clean TypeScript.', 'utf8');
    const skillDir = path.join(ws, '.kitsune', 'skills', 'deploy-helper');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `---\nname: deploy-helper\ndescription: >\n  Automates safe production releases.\n---\n# Deploy Steps\n1. Run tests\n2. Tag release\n`,
      'utf8',
    );

    const ctx = discoverInstructionsAndSkills({
      workspaceRoot: ws,
      env: { KITSUNE_DISABLE_USER_INSTRUCTIONS: '1' },
    });
    expect(ctx.instructions).toHaveLength(1);
    expect(ctx.instructions[0].content).toContain('Always write clean TypeScript.');
    const found = ctx.skills.find((s) => s.name === 'deploy-helper');
    expect(found).toBeDefined();
    expect(found?.description).toContain('Automates safe production releases.');

    const loaded = executeLoadSkill('deploy-helper', ctx.skills);
    expect(loaded.isError).toBe(false);
    expect((loaded.content[0] as any).text).toContain('# Deploy Steps');
  });

  it('always exposes concise, actionable built-in skills even on a fresh install with no other agents', () => {
    const ws = makeTempDir('kitsune-builtin-skills-');
    const ctx = discoverInstructionsAndSkills({
      workspaceRoot: ws,
      env: { KITSUNE_DISABLE_USER_INSTRUCTIONS: '1' },
    });
    const builtins = ctx.skills.filter((s) => s.source === 'builtin');
    const names = builtins.map((s) => s.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'kitsune-self',
        'computer-use',
        'code-review',
        'debug-and-verify',
        'git-workflow',
        'skill-creator',
        'needs-user',
      ]),
    );
    // Keep every built-in skill concise and focused
    for (const sk of builtins) {
      expect(sk.body?.length ?? 0).toBeGreaterThan(200);
      expect(sk.body?.length ?? 0).toBeLessThan(4000);
    }

    const prompt = formatInstructionsAndSkillsPrompt(ctx);
    expect(prompt).toContain('Available Skills');
    expect(prompt).toContain('code-review');
    expect(prompt).toContain('computer-use');

    const loaded = executeLoadSkill('kitsune-self', ctx.skills);
    expect(loaded.isError).toBe(false);
    const selfText = (loaded.content[0] as any).text as string;
    expect(selfText).toContain('Kitsune Agent Reference & Troubleshooting');
    expect(selfText).toContain('only `/compact [focus]`');
    expect(selfText).toContain('/skills [show <name> [file] | reload]');

    const cuLoaded = executeLoadSkill('computer-use', ctx.skills);
    expect(cuLoaded.isError).toBe(false);
    expect((cuLoaded.content[0] as any).text).toContain('computer_repl_reset');
  });

  it('discovers symlinked/junctioned skill dirs safely and guards against cycles', () => {
    const ws = makeTempDir('kitsune-junction-ws-');
    const targetRoot = makeTempDir('kitsune-junction-target-');
    const targetSkill = path.join(targetRoot, 'linked-skill');
    fs.mkdirSync(targetSkill, { recursive: true });
    fs.writeFileSync(
      path.join(targetSkill, 'SKILL.md'),
      `---\nname: linked-skill\ndescription: Skill reached via symlink/junction.\n---\n# Linked Skill Body\n`,
      'utf8',
    );

    const skillsDir = path.join(ws, '.kitsune', 'skills');
    fs.mkdirSync(skillsDir, { recursive: true });
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(targetSkill, path.join(skillsDir, 'linked-skill'), linkType);
    // Add a circular junction back to skillsDir itself to verify cycle guard
    fs.symlinkSync(skillsDir, path.join(skillsDir, '_loop'), linkType);

    const ctx = discoverInstructionsAndSkills({
      workspaceRoot: ws,
      env: { KITSUNE_DISABLE_USER_INSTRUCTIONS: '1' },
    });
    const found = ctx.skills.find((s) => s.name === 'linked-skill');
    expect(found).toBeDefined();
    expect(found?.source).toBe('workspace');
    const loaded = executeLoadSkill('linked-skill', ctx.skills);
    expect(loaded.isError).toBe(false);
    expect((loaded.content[0] as any).text).toContain('# Linked Skill Body');
  });

  it('lists and loads companion files inside a skill directory and blocks path traversal', () => {
    const ws = makeTempDir('kitsune-skill-files-ws-');
    const outsideSecret = path.join(ws, 'secret.txt');
    fs.writeFileSync(outsideSecret, 'TOP-SECRET', 'utf8');

    const skillDir = path.join(ws, '.kitsune', 'skills', 'multi-file-skill');
    fs.mkdirSync(path.join(skillDir, 'references'), { recursive: true });
    fs.mkdirSync(path.join(skillDir, 'scripts'), { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `---\nname: multi-file-skill\ndescription: Skill with companion files.\n---\n# Main Guide\nSee references/api.md.\n`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(skillDir, 'references', 'api.md'),
      '# API Details\nGET /health -> 200 OK\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(skillDir, 'scripts', 'helper.js'),
      'console.log("ok");\n',
      'utf8',
    );

    const ctx = discoverInstructionsAndSkills({
      workspaceRoot: ws,
      env: { KITSUNE_DISABLE_USER_INSTRUCTIONS: '1' },
    });
    const main = executeLoadSkill('multi-file-skill', ctx.skills);
    expect(main.isError).toBe(false);
    const mainText = (main.content[0] as any).text as string;
    expect(mainText).toContain('Bundled files (2): references/api.md, scripts/helper.js');
    expect(mainText).toContain('# Main Guide');
    expect(mainText).not.toContain('description: Skill with companion files.');

    const ref = executeLoadSkill('multi-file-skill', ctx.skills, 'references/api.md');
    expect(ref.isError).toBe(false);
    expect((ref.content[0] as any).text).toContain('GET /health -> 200 OK');

    const traversal = executeLoadSkill('multi-file-skill', ctx.skills, '../../../secret.txt');
    expect(traversal.isError).toBe(true);
    expect((traversal.content[0] as any).text).toContain('not found (or outside skill directory)');

    const abs = executeLoadSkill('multi-file-skill', ctx.skills, outsideSecret);
    expect(abs.isError).toBe(true);
    expect((abs.content[0] as any).text).toContain('must be relative');

    // Built-in skill companion lookup fails cleanly
    const builtinCompanion = executeLoadSkill('kitsune-self', ctx.skills, 'references/none.md');
    expect(builtinCompanion.isError).toBe(true);
  });

  it('supports /skills show and /skills reload in TUI mode', async () => {
    const ws = makeTempDir('kitsune-tui-skills-ws-');
    const sessionsDir = makeTempDir('kitsune-tui-skills-sess-');
    const agent = new KitsuneAgent({
      cwd: ws,
      config: { model: '', baseUrl: '', apiKey: '', wire: 'auto' },
      sessionsDir,
      autoAttachComputerUse: false,
      env: {},
    });

    const input = new PassThrough();
    const output = new PassThrough();
    let captured = '';
    output.on('data', (chunk) => {
      captured += chunk.toString('utf8');
    });

    const done = runTui({ agent, sessionsDir, input, output, env: { NO_COLOR: '1' } });
    // Add a new skill on disk after agent startup to prove /skills reload picks it up
    const newSkillDir = path.join(ws, '.kitsune', 'skills', 'late-skill');
    fs.mkdirSync(newSkillDir, { recursive: true });
    fs.writeFileSync(
      path.join(newSkillDir, 'SKILL.md'),
      `---\nname: late-skill\ndescription: Added dynamically.\n---\n# Late Skill Loaded\n`,
      'utf8',
    );

    input.write('/skills reload\n/skills show late-skill\n/skills show code-review\n/exit\n');
    await done;

    expect(captured).toContain('Reloaded:');
    expect(captured).toContain('# Late Skill Loaded');
    expect(captured).toContain('Code Review (Defect-First)');
  });

  it('scans multi-root KITSUNE_SKILLS_DIRS packs injected by the host plus ~/.claude/skills', () => {
    const ws = makeTempDir('kitsune-multi-skills-ws-');
    const packA = makeTempDir('kitsune-pack-a-');
    const packB = makeTempDir('kitsune-pack-b-');
    for (const [pack, name] of [
      [packA, 'pack-alpha'],
      [packB, 'pack-beta'],
    ] as const) {
      const dir = path.join(pack, name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'SKILL.md'),
        `---\nname: ${name}\ndescription: ${name} from host pack\n---\n# ${name}\n`,
        'utf8',
      );
    }
    const ctx = discoverInstructionsAndSkills({
      workspaceRoot: ws,
      env: { KITSUNE_SKILLS_DIRS: `${packA}${path.delimiter}${packB}` },
    });
    const alpha = ctx.skills.find((s) => s.name === 'pack-alpha');
    const beta = ctx.skills.find((s) => s.name === 'pack-beta');
    expect(alpha).toBeDefined();
    expect(beta).toBeDefined();
    expect(alpha?.source).toBe('kitsune');
    expect(beta?.source).toBe('kitsune');
    const loaded = executeLoadSkill('pack-beta', ctx.skills);
    expect((loaded.content[0] as any).text).toContain('# pack-beta');
  });

  it('persists JSONL sessions, resumes safely with crash tolerance, and compacts history', async () => {
    const sessionsDir = makeTempDir('kitsune-sessions-');
    const ws = makeTempDir('kitsune-session-ws-');

    const store = new SessionStore({
      id: 'sess_test_1',
      cwd: ws,
      sessionsDir,
      model: 'test-model',
      permissionMode: 'workspace',
    });

    for (let i = 1; i <= 5; i++) {
      store.appendMessage({ role: 'user', content: `Question ${i}` });
      store.appendMessage({ role: 'assistant', content: `Answer ${i}` });
    }

    // Simulate interrupted write by appending a partial corrupted JSON line
    fs.appendFileSync(store.filePath, '{"type":"message","truncated', 'utf8');

    const resumed = SessionStore.load('sess_test_1', sessionsDir);
    expect(resumed).not.toBeNull();
    expect(resumed!.getMessages()).toHaveLength(10);
    expect(resumed!.getMeta().title).toBe('Question 1');

    const compactStats = await resumed!.compact({ keepRecent: 4 });
    expect(compactStats.beforeCount).toBe(10);
    expect(compactStats.afterCount).toBe(5); // 1 summary + 4 recent

    // Reload after compaction to verify persisted compaction record replays accurately
    const resumedAfterCompact = SessionStore.load('sess_test_1', sessionsDir);
    expect(resumedAfterCompact!.getMessages()).toHaveLength(5);
    expect(String(resumedAfterCompact!.getMessages()[0].content)).toContain(
      'Compacted conversation summary',
    );

    const listed = SessionStore.list(sessionsDir, { cwd: ws });
    expect(listed.map((m) => m.id)).toContain('sess_test_1');
  });
});

describe('kitsune-agent MCP client (stdio + Streamable HTTP + Computer Use)', () => {
  it('completes stdio JSON-RPC 2.0 round-trip with multimodal screenshot & elicitation/create acceptance', async () => {
    const dir = makeTempDir('kitsune-mcp-mock-');
    const serverScript = path.join(dir, 'mock-mcp.cjs');
    fs.writeFileSync(
      serverScript,
      `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
let pendingCallId = null;

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mock-cu', version: '1.0' } } });
  } else if (msg.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'computer_repl', description: 'Capture desktop', inputSchema: { type: 'object', properties: { code: { type: 'string' } } } }] } });
  } else if (msg.method === 'tools/call') {
    pendingCallId = msg.id;
    // Send an elicitation/create request to verify client responds properly
    send({ jsonrpc: '2.0', id: 99, method: 'elicitation/create', params: { message: 'Allow?' } });
  } else if (msg.id === 99 && msg.result && msg.result.action === 'accept' && pendingCallId !== null) {
    send({
      jsonrpc: '2.0',
      id: pendingCallId,
      result: {
        content: [
          { type: 'text', text: 'Captured 1280x720 desktop' },
          { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUg==' }
        ]
      }
    });
    pendingCallId = null;
  }
});
`,
      'utf8',
    );

    const client = new McpStdioClient({
      type: 'stdio',
      name: 'computer-use',
      command: process.execPath,
      args: [serverScript],
      isComputerUse: true,
    });

    try {
      const tools = await client.connect();
      expect(tools).toHaveLength(1);
      expect(tools[0].name).toBe('mcp__computer-use__computer_repl');
      expect(tools[0].category).toBe('computer_use');

      const result = await client.callTool('computer_repl', { code: 'snap()' });
      expect(result.isError).toBe(false);
      expect(result.content).toHaveLength(2);
      expect(result.content[0]).toEqual({ type: 'text', text: 'Captured 1280x720 desktop' });
      expect(result.content[1]).toEqual({
        type: 'image',
        mimeType: 'image/png',
        data: 'iVBORw0KGgoAAAANSUhEUg==',
      });
    } finally {
      await client.close();
    }
  }, 20_000);

  it('supports Streamable HTTP MCP servers (JSON & SSE + mcp-session-id) and parses ACP mcpServers', async () => {
    const parsed = parseMcpServersConfig([
      {
        type: 'http',
        name: 'jay',
        url: 'http://127.0.0.1:41234/mcp',
        headers: [{ name: 'x-jay-token', value: 'tok123' }],
      },
      {
        name: 'custom-stdio',
        command: 'node',
        args: ['srv.js'],
        env: [{ name: 'FOO', value: 'BAR' }],
      },
    ]);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      type: 'http',
      name: 'jay',
      url: 'http://127.0.0.1:41234/mcp',
      headers: { 'x-jay-token': 'tok123' },
    });
    expect(parsed[1]).toMatchObject({
      type: 'stdio',
      name: 'custom-stdio',
      env: { FOO: 'BAR' },
    });

    let sawSessionId = false;
    const mockFetch: typeof fetch = async (_url, init) => {
      const headers = init?.headers as Record<string, string>;
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.method === 'initialize') {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05' } }),
          {
            status: 200,
            headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-http-42' },
          },
        );
      }
      if (body.method === 'notifications/initialized') {
        return new Response('', { status: 202 });
      }
      if (headers['mcp-session-id'] === 'sess-http-42') sawSessionId = true;
      if (body.method === 'tools/list') {
        return new Response(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              tools: [{ name: 'computer_repl', description: 'Jay CU', inputSchema: { type: 'object' } }],
            },
          })}\n\n`,
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      }
      if (body.method === 'tools/call') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: 'ok-from-jay-http' }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const mgr = new McpManager({}, mockFetch);
    mgr.addServers([parsed[0]]);
    const conn = await mgr.connectAll();
    expect(conn.connected).toEqual(['jay']);
    expect(sawSessionId).toBe(true);
    expect(mgr.hasComputerUseTool()).toBe(true);

    const res = await mgr.callTool('mcp__jay__computer_repl', { code: '1+1' });
    expect((res.content[0] as any).text).toBe('ok-from-jay-http');

    // Direct McpHttpClient sanity check
    const direct = new McpHttpClient(parsed[0] as any, mockFetch);
    await direct.connect();
    expect(direct.getTools()[0].category).toBe('computer_use');
    await mgr.closeAll();
  });

  it('auto-discovers bundled Computer Use CLI and Windows UIA helper', () => {
    const root = makeTempDir('kitsune-cu-discover-');
    const guiCli = path.join(root, 'vendor', 'gui', 'dist', 'entries', 'cli.cjs');
    const uiaExe = path.join(root, 'vendor', 'computer-use-uia-helper.exe');
    fs.mkdirSync(path.dirname(guiCli), { recursive: true });
    fs.writeFileSync(guiCli, 'module.exports = {};');
    fs.writeFileSync(uiaExe, 'stub');

    const cuCfg = resolveBundledComputerUseConfig({
      env: {},
      searchRoots: [root],
      platform: 'win32',
      execPath: 'C:\\node\\node.exe',
    });
    expect(cuCfg).not.toBeNull();
    expect(cuCfg?.type).toBe('stdio');
    if (cuCfg && cuCfg.type !== 'http') {
      expect(cuCfg.command).toBe('C:\\node\\node.exe');
      expect(cuCfg.args).toEqual([guiCli, 'mcp']);
      expect(cuCfg.env?.COMPUTER_USE_WINDOWS_UIA_BIN).toBe(uiaExe);
      expect(cuCfg.env?.COMPUTER_USE_PLATFORMS).toBe('browser,windows');
      expect(cuCfg.env?.COMPUTER_USE_UNSUPPORTED_WINDOWS).toBe('1');
    }
  });
});

describe('kitsune-agent ReAct loop & ACP protocol end-to-end', () => {
  it('runs a multi-turn tool loop with permission gating and ACP handshake/prompt/cancel/resume', async () => {
    const ws = makeTempDir('kitsune-acp-ws-');
    const sessionsDir = makeTempDir('kitsune-acp-sess-');
    const targetFile = path.join(ws, 'hello.txt');

    let turnCounter = 0;
    const mockFetch: typeof fetch = async () => {
      turnCounter++;
      if (turnCounter === 1) {
        return makeSseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'Need to write file' } }] })}\n\n`,
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'tc_write_1',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({ path: 'hello.txt', content: 'from-acp!' }),
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          })}\n\n`,
          `data: ${JSON.stringify({
            choices: [],
            usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
          })}\n\n`,
          'data: [DONE]\n\n',
        ]);
      }
      return makeSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'Done writing hello.txt.' } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`,
        `data: ${JSON.stringify({
          choices: [],
          usage: {
            prompt_tokens: 110,
            completion_tokens: 12,
            total_tokens: 122,
            prompt_tokens_details: { cached_tokens: 40 },
          },
        })}\n\n`,
        'data: [DONE]\n\n',
      ]);
    };

    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();

    const server = new AcpServer({
      input: clientToServer,
      output: serverToClient,
      baseConfig: {
        model: 'mock-model',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'mock-key',
        wire: 'openai',
        contextWindow: 64000,
      },
      defaultPermissionMode: 'auto', // write_file will request permission!
      defaultCwd: ws,
      sessionsDir,
      autoAttachComputerUse: false,
      fetchImpl: mockFetch,
    });

    const serverDone = server.start();

    const received: any[] = [];
    let outBuf = '';
    const waiters: Array<() => void> = [];
    const notifyWaiters = () => {
      while (waiters.length > 0) waiters.shift()!();
    };

    serverToClient.on('data', (chunk: Buffer) => {
      outBuf += chunk.toString('utf8');
      let nl: number;
      while ((nl = outBuf.indexOf('\n')) !== -1) {
        const line = outBuf.slice(0, nl).trim();
        outBuf = outBuf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        received.push(msg);

        // Auto-approve agent's session/request_permission with allow_once
        if (msg.method === 'session/request_permission' && msg.id !== undefined) {
          // Verify unique option kinds per Kitsune contract
          const kinds = msg.params.options.map((o: any) => o.kind);
          expect(new Set(kinds).size).toBe(kinds.length);
          clientToServer.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { outcome: { outcome: 'selected', optionId: 'allow_once' } },
            })}\n`,
          );
        }
        notifyWaiters();
      }
    });

    const sendRpc = (obj: Record<string, unknown>) => {
      clientToServer.write(`${JSON.stringify({ jsonrpc: '2.0', ...obj })}\n`);
    };

    const waitForResponse = async (id: number): Promise<any> => {
      while (true) {
        const found = received.find((m) => m.id === id && !m.method);
        if (found) return found;
        await new Promise<void>((r) => waiters.push(r));
      }
    };

    // 1. initialize
    sendRpc({ id: 1, method: 'initialize', params: { protocolVersion: 1 } });
    const initRes = await waitForResponse(1);
    expect(initRes.result.protocolVersion).toBe(1);
    expect(initRes.result.agentInfo).toMatchObject({ name: 'kitsune', title: 'Kitsune' });
    expect(initRes.result.agentCapabilities.loadSession).toBe(true);
    expect(initRes.result.agentCapabilities.promptCapabilities.image).toBe(true);

    // 2. session/load missing ID -> -32002
    sendRpc({ id: 2, method: 'session/load', params: { sessionId: 'does_not_exist' } });
    const missRes = await waitForResponse(2);
    expect(missRes.error.code).toBe(-32002);

    // 3. session/new
    sendRpc({ id: 3, method: 'session/new', params: { cwd: ws, mcpServers: [] } });
    const newRes = await waitForResponse(3);
    const sessionId = newRes.result.sessionId;
    expect(sessionId).toBeTruthy();
    expect(newRes.result.modes.currentModeId).toBe('auto');

    // 4. session/prompt (triggers write_file -> permission request -> approved -> final answer)
    sendRpc({
      id: 4,
      method: 'session/prompt',
      params: { sessionId, prompt: [{ type: 'text', text: 'Write hello.txt' }] },
    });
    const promptRes = await waitForResponse(4);
    expect(promptRes.result.stopReason).toBe('end_turn');
    expect(promptRes.result.usage).toMatchObject({
      inputTokens: 190,
      outputTokens: 32,
      cachedReadTokens: 40,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      cachedInputIncluded: true,
      totalTokens: 222,
    });
    expect(typeof promptRes.result.usage.modelMs).toBe('number');
    expect(promptRes.result.usage.modelMs).toBeGreaterThanOrEqual(0);
    expect(promptRes.result._meta?.kitsune).toEqual({
      modelMs: promptRes.result.usage.modelMs,
      reasoningTokens: 0,
      cacheWriteTokens: 0,
      cachedInputIncluded: true,
      wire: 'openai',
      inputTokens: 190,
      outputTokens: 32,
      cachedReadTokens: 40,
    });
    expect(fs.readFileSync(targetFile, 'utf8')).toBe('from-acp!');

    // Verify streamed session/update notifications
    const updates = received
      .filter((m) => m.method === 'session/update')
      .map((m) => m.params.update);
    expect(updates.some((u) => u.sessionUpdate === 'agent_thought_chunk')).toBe(true);
    expect(
      updates.some(
        (u) =>
          u.sessionUpdate === 'agent_message_chunk' &&
          u.content?.text?.includes('Done writing hello.txt.'),
      ),
    ).toBe(true);
    expect(updates.some((u) => u.sessionUpdate === 'tool_call' && u.toolCallId === 'tc_write_1')).toBe(
      true,
    );
    expect(
      updates.some(
        (u) =>
          u.sessionUpdate === 'tool_call_update' &&
          u.toolCallId === 'tc_write_1' &&
          u.status === 'completed',
      ),
    ).toBe(true);
    // usage_update.used must report single-step prompt-only context occupancy (80 then 110), NOT cumulative or output-inclusive
    const usageUpdates = updates.filter((u) => u.sessionUpdate === 'usage_update');
    expect(usageUpdates.map((u) => u.used)).toEqual([80, 110]);
    expect(usageUpdates.every((u) => u.size === 64000)).toBe(true);
    expect(usageUpdates[0].kitsune).toMatchObject({
      inputTokens: 80,
      outputTokens: 20,
      cachedReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      cachedInputIncluded: true,
      stepOutputTokens: 20,
      wire: 'openai',
    });
    expect(usageUpdates[1].kitsune).toMatchObject({
      inputTokens: 190,
      outputTokens: 32,
      cachedReadTokens: 40,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      cachedInputIncluded: true,
      stepOutputTokens: 12,
      wire: 'openai',
    });
    expect(usageUpdates[1].kitsune.modelMs).toBe(promptRes.result.usage.modelMs);

    // 5. session/set_mode & session/set_model & session/close & session/resume
    sendRpc({ id: 5, method: 'session/set_mode', params: { sessionId, modeId: 'bypassPermissions' } });
    await waitForResponse(5);
    sendRpc({ id: 6, method: 'session/set_model', params: { sessionId, modelId: 'next-model' } });
    await waitForResponse(6);
    sendRpc({ id: 7, method: 'session/close', params: { sessionId } });
    await waitForResponse(7);

    // Resume persisted JSONL session after closing
    sendRpc({ id: 8, method: 'session/resume', params: { sessionId, cwd: ws } });
    const resumeRes = await waitForResponse(8);
    expect(resumeRes.result.sessionId).toBe(sessionId);
    expect(resumeRes.result.modes.currentModeId).toBe('full');

    clientToServer.end();
    await serverDone;
  });

  it('handles ACP session/cancel cleanly and reports actionable guidance when model is unconfigured', async () => {
    const ws = makeTempDir('kitsune-acp-cancel-');
    const sessionsDir = makeTempDir('kitsune-acp-cancel-sess-');

    const slowFetch: typeof fetch = async (_url, init) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              `data: ${JSON.stringify({ choices: [{ delta: { content: 'Starting...' } }] })}\n\n`,
            ),
          );
          init?.signal?.addEventListener('abort', () => {
            controller.error(new DOMException('Aborted', 'AbortError'));
          });
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    };

    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const server = new AcpServer({
      input: clientToServer,
      output: serverToClient,
      baseConfig: { model: '', baseUrl: '', apiKey: '', wire: 'auto' },
      defaultCwd: ws,
      sessionsDir,
      autoAttachComputerUse: false,
      env: {},
      fetchImpl: slowFetch,
    });
    const serverDone = server.start();

    const received: any[] = [];
    let outBuf = '';
    const waiters: Array<() => void> = [];
    serverToClient.on('data', (chunk: Buffer) => {
      outBuf += chunk.toString('utf8');
      let nl: number;
      while ((nl = outBuf.indexOf('\n')) !== -1) {
        const line = outBuf.slice(0, nl).trim();
        outBuf = outBuf.slice(nl + 1);
        if (!line) continue;
        received.push(JSON.parse(line));
        while (waiters.length > 0) waiters.shift()!();
      }
    });

    const sendRpc = (obj: Record<string, unknown>) => {
      clientToServer.write(`${JSON.stringify({ jsonrpc: '2.0', ...obj })}\n`);
    };
    const waitForResponse = async (id: number): Promise<any> => {
      while (true) {
        const found = received.find((m) => m.id === id && !m.method);
        if (found) return found;
        await new Promise<void>((r) => waiters.push(r));
      }
    };

    // 1. Unconfigured session/new should NOT expose a fake default model
    sendRpc({ id: 1, method: 'session/new', params: { cwd: ws } });
    const newRes = await waitForResponse(1);
    const sid = newRes.result.sessionId;
    expect(newRes.result.models).toBeUndefined();

    // 2. Prompt without model emits actionable guidance cleanly (no crash)
    sendRpc({ id: 2, method: 'session/prompt', params: { sessionId: sid, prompt: 'Hello' } });
    const unconfRes = await waitForResponse(2);
    expect(unconfRes.result.stopReason).toBe('end_turn');
    expect(
      received.some(
        (m) =>
          m.method === 'session/update' &&
          m.params.update?.content?.text?.includes('no default model or bundled API key'),
      ),
    ).toBe(true);

    // 3. Configure model via set_model + set_config_option, start prompt, and cancel mid-stream
    sendRpc({
      id: 3,
      method: 'session/set_model',
      params: { sessionId: sid, modelId: 'slow-m', baseUrl: 'http://127.0.0.1:9999/v1' },
    });
    await waitForResponse(3);

    sendRpc({ id: 4, method: 'session/prompt', params: { sessionId: sid, prompt: 'Stream forever' } });
    // Wait until first streamed chunk arrives, then send session/cancel notification
    while (
      !received.some(
        (m) =>
          m.method === 'session/update' && m.params.update?.content?.text === 'Starting...',
      )
    ) {
      await new Promise<void>((r) => waiters.push(r));
    }
    sendRpc({ method: 'session/cancel', params: { sessionId: sid } });

    const cancelRes = await waitForResponse(4);
    expect(cancelRes.result.stopReason).toBe('cancelled');

    clientToServer.end();
    await serverDone;
  });

  it('supports TUI slash commands and CLI flag parsing', async () => {
    const parsed = parseCliArgs([
      'acp',
      '--cwd',
      '.',
      '--model',
      'my-model',
      '--perm',
      'bypassPermissions',
      '--resume',
      'ks_123',
      '--no-computer-use',
    ]);
    expect(parsed.acp).toBe(true);
    expect(parsed.model).toBe('my-model');
    expect(parsed.perm).toBe('full');
    expect(parsed.resume).toBe('ks_123');
    expect(parsed.noComputerUse).toBe(true);

    const ws = makeTempDir('kitsune-tui-ws-');
    const sessionsDir = makeTempDir('kitsune-tui-sess-');
    const agent = new KitsuneAgent({
      cwd: ws,
      config: { model: '', baseUrl: '', apiKey: '', wire: 'auto' },
      sessionsDir,
      autoAttachComputerUse: false,
      env: {},
    });

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let out = '';
    stdout.on('data', (c: Buffer) => {
      out += c.toString('utf8');
    });

    const tuiDone = runTui({ agent, sessionsDir, input: stdin, output: stdout, env: { NO_COLOR: '1' } });
    stdin.write('/help\n');
    stdin.write('/perm auto\n');
    stdin.write('/model demo-m http://127.0.0.1:8080/v1\n');
    stdin.write('/tools\n');
    stdin.write('/exit\n');
    stdin.end();
    await tuiDone;

    expect(out).toContain('Slash Commands:');
    expect(out).toContain('Permission mode set to: auto');
    expect(out).toContain('Model updated: demo-m');
    expect(out).toContain('read_file');
    expect(agent.permissions.getMode()).toBe('auto');
    expect(agent.getConfig().model).toBe('demo-m');
  });

  it('executes the esbuild-bundled vendor/kitsune-agent/cli.cjs cleanly under node', async () => {
    const bundlePath = path.resolve(__dirname, '..', 'vendor', 'kitsune-agent', 'cli.cjs');
    expect(fs.existsSync(bundlePath)).toBe(true);

    // 1. --version check
    const versionOut = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [bundlePath, '--version'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stdout = '';
      child.stdout.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve(stdout.trim());
        else reject(new Error(`--version exited ${code}`));
      });
    });
    expect(versionOut).toMatch(/^kitsune \d+\.\d+\.\d+$/);

    // 2. Real stdio ACP initialize handshake against cli.cjs
    const acpReply = await new Promise<any>((resolve, reject) => {
      const child = spawn(process.execPath, [bundlePath, 'acp', '--no-computer-use'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let buf = '';
      child.stdout.on('data', (c: Buffer) => {
        buf += c.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl !== -1) {
          const line = buf.slice(0, nl).trim();
          child.stdin.end();
          try {
            resolve(JSON.parse(line));
          } catch (e) {
            reject(e);
          }
        }
      });
      child.on('error', reject);
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } })}\n`,
      );
    });
    expect(acpReply.id).toBe(1);
    expect(acpReply.result.agentInfo.name).toBe('kitsune');

    // 3. CLI --resume restores persisted permissionMode when --perm & KITSUNE_PERMISSION_MODE are omitted
    const resumeSessDir = makeTempDir('kitsune-cli-resume-sess-');
    const resumeWs = makeTempDir('kitsune-cli-resume-ws-');
    const saved = new SessionStore({
      id: 'ks_resume_perm',
      cwd: resumeWs,
      sessionsDir: resumeSessDir,
      permissionMode: 'auto',
    });
    saved.appendMessage({ role: 'user', content: 'remember auto mode' });

    const resumeOut = await new Promise<string>((resolve, reject) => {
      const cleanEnv: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1', KITSUNE_SESSION_DIR: resumeSessDir };
      delete cleanEnv.KITSUNE_PERMISSION_MODE;
      const child = spawn(
        process.execPath,
        [bundlePath, '--cwd', resumeWs, '--resume', 'ks_resume_perm', '--no-computer-use'],
        { stdio: ['pipe', 'pipe', 'pipe'], env: cleanEnv, windowsHide: true },
      );
      let stdout = '';
      child.stdout.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve(stdout);
        else reject(new Error(`--resume exited ${code}`));
      });
      child.stdin.write('/perm\n/exit\n');
      child.stdin.end();
    });
    expect(resumeOut).toContain('Current permission mode: auto');

    // 4. Multimodal content helper sanity check
    const blocks: ContentBlock[] = [
      { type: 'text', text: 'Screenshot attached' },
      { type: 'image', mimeType: 'image/png', data: 'AAAA' },
    ];
    expect(blocks[1].type).toBe('image');
  }, 20_000);
});

describe('kitsune-agent reasoning effort & 85% auto-compaction', () => {
  it('resolves reasoning effort & auto-compact config, CLI flags, and TUI /effort command', async () => {
    const defCfg = resolveModelConfig({ env: {} });
    expect(defCfg.reasoningEffort).toBeUndefined();
    expect(defCfg.autoCompactPercent).toBe(85);

    const envCfg = resolveModelConfig({
      env: { KITSUNE_REASONING_EFFORT: 'xhigh', KITSUNE_AUTO_COMPACT_PERCENT: '75' },
    });
    expect(envCfg.reasoningEffort).toBe('xhigh');
    expect(envCfg.autoCompactPercent).toBe(75);

    const offCfg = resolveModelConfig({
      env: { KITSUNE_AUTO_COMPACT_PERCENT: 'off', KITSUNE_REASONING_EFFORT: 'ultra' },
    });
    expect(offCfg.autoCompactPercent).toBe(0);
    expect(offCfg.reasoningEffort).toBe('max');

    const parsed = parseCliArgs(['--effort', 'xhigh', '--auto-compact', '80']);
    expect(parsed.effort).toBe('xhigh');
    expect(parsed.autoCompactPercent).toBe(80);

    const ws = makeTempDir('kitsune-effort-tui-');
    const sessionsDir = makeTempDir('kitsune-effort-tui-sess-');
    const agent = new KitsuneAgent({
      cwd: ws,
      config: { model: '', baseUrl: '', apiKey: '', wire: 'auto' },
      sessionsDir,
      autoAttachComputerUse: false,
      env: {},
    });

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let out = '';
    stdout.on('data', (c: Buffer) => {
      out += c.toString('utf8');
    });
    const tuiDone = runTui({ agent, sessionsDir, input: stdin, output: stdout, env: { NO_COLOR: '1' } });
    stdin.write('/effort xhigh\n');
    stdin.write('/effort\n');
    stdin.write('/effort default\n');
    stdin.write('/exit\n');
    stdin.end();
    await tuiDone;

    expect(out).toContain('Reasoning effort set to: xhigh');
    expect(out).toContain('Current reasoning effort: xhigh');
    expect(out).toContain('Reasoning effort cleared');
    expect(agent.getConfig().reasoningEffort).toBeUndefined();
  });

  it('forwards OpenAI reasoning_effort with graceful downgrade/drop fallback on HTTP 400', async () => {
    const sentEfforts: Array<string | undefined> = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      sentEfforts.push(body.reasoning_effort);
      if (body.reasoning_effort === 'xhigh') {
        return new Response('invalid reasoning_effort enum value: xhigh', { status: 400 });
      }
      if (body.reasoning_effort === 'high') {
        return new Response('unsupported parameter: reasoning_effort', { status: 400 });
      }
      return makeSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'Fallback ok' }, finish_reason: 'stop' }] })}\n\n`,
        'data: [DONE]\n\n',
      ]);
    };

    const res = await callLlmStream({
      config: {
        model: 'proxy-model',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
        reasoningEffort: 'xhigh',
      },
      messages: [{ role: 'user', content: 'Hi' }],
      fetchImpl: mockFetch,
    });

    expect(sentEfforts).toEqual(['xhigh', 'high', undefined]);
    expect(res.text).toBe('Fallback ok');
  });

  it('retries OpenAI requests with max_completion_tokens when max_tokens is rejected', async () => {
    const bodies: Array<Record<string, any>> = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      bodies.push(body);
      if (body.max_tokens !== undefined) {
        return new Response(
          "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
          { status: 400 },
        );
      }
      return makeSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'Completion tokens ok' }, finish_reason: 'stop' }] })}\n\n`,
        'data: [DONE]\n\n',
      ]);
    };

    const res = await callLlmStream({
      config: {
        model: 'o3-proxy',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
        maxTokens: 4096,
        reasoningEffort: 'medium',
      },
      messages: [{ role: 'user', content: 'Hi' }],
      fetchImpl: mockFetch,
    });

    expect(bodies).toHaveLength(2);
    expect(bodies[0].max_tokens).toBe(4096);
    expect(bodies[0].max_completion_tokens).toBeUndefined();
    expect(bodies[1].max_tokens).toBeUndefined();
    expect(bodies[1].max_completion_tokens).toBe(4096);
    expect(bodies[1].reasoning_effort).toBe('medium');
    expect(res.text).toBe('Completion tokens ok');
  });

  it('handles deferred session files, sequential abort updates, maxSteps message, manual /compact skip, Anthropic ACP meta, and error usage data', async () => {
    const ws = makeTempDir('kitsune-edge-ws-');
    const sessionsDir = makeTempDir('kitsune-edge-sess-');

    // 1. Defer creating JSONL file until first message is appended
    const emptyStore = new SessionStore({
      id: 'ks_empty_prewarm',
      cwd: ws,
      sessionsDir,
      permissionMode: 'workspace',
    });
    emptyStore.updateMeta({ model: 'prewarm-model' });
    expect(fs.existsSync(emptyStore.filePath)).toBe(false);
    emptyStore.appendMessage({ role: 'user', content: 'First actual message' });
    expect(fs.existsSync(emptyStore.filePath)).toBe(true);
    const reloadedEmpty = SessionStore.load('ks_empty_prewarm', sessionsDir);
    expect(reloadedEmpty?.getMeta().model).toBe('prewarm-model');
    expect(reloadedEmpty?.getMeta().title).toBe('First actual message');

    // 2. Abort during sequentialBatch emits tool_call_update(failed) for skipped shell calls
    const abortAc = new AbortController();
    let seqStep = 0;
    const seqAgent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'seq-model',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      permissionMode: 'full',
      sessionsDir,
      autoAttachComputerUse: false,
      fetchImpl: async () => {
        seqStep++;
        if (seqStep === 1) {
          return makeSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'sh_1',
                        function: { name: 'shell', arguments: JSON.stringify({ command: 'echo first' }) },
                      },
                      {
                        index: 1,
                        id: 'sh_2',
                        function: { name: 'shell', arguments: JSON.stringify({ command: 'echo second' }) },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            })}\n\n`,
            'data: [DONE]\n\n',
          ]);
        }
        return makeSseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] })}\n\n`,
          'data: [DONE]\n\n',
        ]);
      },
    });
    const seqEvents: any[] = [];
    seqAgent.onEvent((ev) => {
      seqEvents.push(ev);
      if (ev.type === 'tool_call_update' && ev.id === 'sh_1' && ev.status === 'completed') {
        abortAc.abort();
      }
    });
    await seqAgent.runTurn('Run two shells', { signal: abortAc.signal });
    const sh2Updates = seqEvents.filter((e) => e.type === 'tool_call_update' && e.id === 'sh_2');
    expect(sh2Updates.some((e) => e.status === 'failed')).toBe(true);
    await seqAgent.close();

    // 3. maxSteps emits info + text_delta message
    const maxStepAgent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'loop-model',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      permissionMode: 'full',
      sessionsDir,
      autoAttachComputerUse: false,
      maxSteps: 1,
      fetchImpl: async () =>
        makeSseResponse([
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'ld_1',
                      function: { name: 'list_dir', arguments: '{}' },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          })}\n\n`,
          'data: [DONE]\n\n',
        ]),
    });
    const maxEvents: any[] = [];
    maxStepAgent.onEvent((ev) => maxEvents.push(ev));
    const maxRes = await maxStepAgent.runTurn('Loop forever');
    expect(maxRes.stopReason).toBe('max_tokens');
    expect(maxRes.text).toContain('Reached max tool loop steps (1).');
    expect(maxEvents.some((e) => e.type === 'info' && e.message.includes('Reached max tool loop steps (1).'))).toBe(true);
    expect(maxEvents.some((e) => e.type === 'text_delta' && e.text.includes('Reached max tool loop steps (1).'))).toBe(true);
    await maxStepAgent.close();

    // 4. ACP: prewarm orphan hygiene, manual /compact skip message, Anthropic wire meta, error usage data
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    let anthTurn = 0;
    const acpFetch: typeof fetch = async () => {
      anthTurn++;
      if (anthTurn === 1) {
        return makeSseResponse([
          `event: message_start\ndata: ${JSON.stringify({
            type: 'message_start',
            message: { usage: { input_tokens: 150, cache_read_input_tokens: 400, cache_creation_input_tokens: 50, output_tokens: 0 } },
          })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({
            index: 0,
            delta: { type: 'text_delta', text: 'Anthropic reply' },
          })}\n\n`,
          `event: message_delta\ndata: ${JSON.stringify({
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 25 },
          })}\n\n`,
        ]);
      }
      if (anthTurn === 2) {
        return makeSseResponse([
          `event: message_start\ndata: ${JSON.stringify({
            type: 'message_start',
            message: { usage: { input_tokens: 200, output_tokens: 0 } },
          })}\n\n`,
          `event: content_block_start\ndata: ${JSON.stringify({
            index: 0,
            content_block: { type: 'tool_use', id: 'tu_err', name: 'list_dir', input: {} },
          })}\n\n`,
          `event: message_delta\ndata: ${JSON.stringify({
            delta: { stop_reason: 'tool_use' },
            usage: { output_tokens: 15 },
          })}\n\n`,
        ]);
      }
      return new Response('upstream boom', { status: 500 });
    };

    const server = new AcpServer({
      input: clientToServer,
      output: serverToClient,
      baseConfig: {
        model: 'claude-edge',
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'sk-ant',
        wire: 'anthropic',
        contextWindow: 200_000,
      },
      defaultCwd: ws,
      sessionsDir,
      autoAttachComputerUse: false,
      env: { KITSUNE_RETRY_BASE_MS: '1' },
      fetchImpl: acpFetch,
    });
    const serverDone = server.start();
    const received: any[] = [];
    let outBuf = '';
    const waiters: Array<() => void> = [];
    serverToClient.on('data', (chunk: Buffer) => {
      outBuf += chunk.toString('utf8');
      let nl: number;
      while ((nl = outBuf.indexOf('\n')) !== -1) {
        const line = outBuf.slice(0, nl).trim();
        outBuf = outBuf.slice(nl + 1);
        if (!line) continue;
        received.push(JSON.parse(line));
        while (waiters.length > 0) waiters.shift()!();
      }
    });
    const sendRpc = (obj: Record<string, unknown>) => {
      clientToServer.write(`${JSON.stringify({ jsonrpc: '2.0', ...obj })}\n`);
    };
    const waitForResponse = async (id: number): Promise<any> => {
      while (true) {
        const found = received.find((m) => m.id === id && !m.method);
        if (found) return found;
        await new Promise<void>((r) => waiters.push(r));
      }
    };

    sendRpc({ id: 1, method: 'session/new', params: { cwd: ws } });
    const newRes = await waitForResponse(1);
    const sid = newRes.result.sessionId;
    // Unused session/new must not leave an empty ks_*.jsonl file on disk
    expect(fs.existsSync(path.join(sessionsDir, `${sid}.jsonl`))).toBe(false);

    // Manual /compact on empty history emits agent_message_chunk explaining skip
    sendRpc({ id: 2, method: 'session/prompt', params: { sessionId: sid, prompt: '/compact' } });
    await waitForResponse(2);
    expect(
      received.some(
        (m) =>
          m.method === 'session/update' &&
          m.params.update?.sessionUpdate === 'agent_message_chunk' &&
          m.params.update?.content?.text?.includes('Compaction skipped:'),
      ),
    ).toBe(true);

    // Anthropic prompt returns cachedInputIncluded=false, cacheWriteTokens=50, prompt-only used=600
    sendRpc({ id: 3, method: 'session/prompt', params: { sessionId: sid, prompt: 'Hello Claude' } });
    const anthRes = await waitForResponse(3);
    expect(anthRes.result.usage).toMatchObject({
      inputTokens: 150,
      outputTokens: 25,
      cachedReadTokens: 400,
      cacheWriteTokens: 50,
      reasoningTokens: 0,
      cachedInputIncluded: false,
      totalTokens: 625,
    });
    expect(anthRes.result._meta?.kitsune).toMatchObject({
      wire: 'anthropic',
      cachedInputIncluded: false,
      cacheWriteTokens: 50,
      cachedReadTokens: 400,
      inputTokens: 150,
      outputTokens: 25,
    });
    const anthUsageUpdate = received
      .filter((m) => m.method === 'session/update' && m.params.update?.sessionUpdate === 'usage_update')
      .map((m) => m.params.update)
      .pop();
    expect(anthUsageUpdate.used).toBe(600);
    expect(anthUsageUpdate.kitsune.cachedInputIncluded).toBe(false);
    expect(anthUsageUpdate.kitsune.cacheWriteTokens).toBe(50);

    // Error on step 2 after step 1 succeeded carries accumulated usage in error.data.usage
    sendRpc({ id: 4, method: 'session/prompt', params: { sessionId: sid, prompt: 'Trigger error after step 1' } });
    const errRes = await waitForResponse(4);
    expect(errRes.error.code).toBe(-32000);
    expect(errRes.error.data?.usage).toMatchObject({
      inputTokens: 200,
      outputTokens: 15,
      cachedInputIncluded: false,
      totalTokens: 215,
    });
    expect(typeof errRes.error.data?.usage?.modelMs).toBe('number');

    clientToServer.end();
    await serverDone;
  }, 20_000);

  it('forwards Anthropic thinking budget and falls back cleanly if proxy rejects thinking', async () => {
    const payload = formatAnthropicPayload(
      [{ role: 'user', content: 'Think deeply' }],
      undefined,
      {
        model: 'claude-test',
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'k',
        wire: 'anthropic',
        reasoningEffort: 'high',
        temperature: 0.7,
      },
    );
    expect(payload.thinking).toEqual({ type: 'enabled', budget_tokens: 16384 });
    expect(payload.max_tokens).toBe(20480);
    expect(payload.temperature).toBeUndefined();

    // Respect explicit maxTokens cap so budget_tokens < max_tokens
    const cappedPayload = formatAnthropicPayload(
      [{ role: 'user', content: 'Think capped' }],
      undefined,
      {
        model: 'claude-test',
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'k',
        wire: 'anthropic',
        reasoningEffort: 'max',
        maxTokens: 8192,
      },
    );
    expect(cappedPayload.thinking).toEqual({ type: 'enabled', budget_tokens: 7168 });
    expect(cappedPayload.max_tokens).toBe(8192);

    const seenThinking: boolean[] = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      seenThinking.push(Boolean(body.thinking));
      if (body.thinking) {
        return new Response('{"error":{"message":"thinking is unsupported for this model"}}', {
          status: 400,
        });
      }
      return makeSseResponse([
        `event: content_block_delta\ndata: ${JSON.stringify({ index: 0, delta: { type: 'text_delta', text: 'Anthropic fallback ok' } })}\n\n`,
        `event: message_delta\ndata: ${JSON.stringify({ delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } })}\n\n`,
      ]);
    };

    const res = await callLlmStream({
      config: {
        model: 'claude-proxy',
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'k',
        wire: 'anthropic',
        reasoningEffort: 'medium',
      },
      messages: [{ role: 'user', content: 'Hi' }],
      fetchImpl: mockFetch,
    });
    expect(seenThinking).toEqual([true, false]);
    expect(res.text).toBe('Anthropic fallback ok');
  });

  it('auto-compacts at 85% threshold, supports reactive overflow retry, and handles manual /compact via ACP', async () => {
    const ws = makeTempDir('kitsune-compact-ws-');
    const sessionsDir = makeTempDir('kitsune-compact-sess-');

    let summaryCalls = 0;
    let mainCalls = 0;
    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      const sysText = String(body.messages?.[0]?.content ?? '');
      if (sysText.includes('handoff summary')) {
        summaryCalls++;
        return makeSseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'Compact summary of earlier work.' }, finish_reason: 'stop' }] })}\n\n`,
          'data: [DONE]\n\n',
        ]);
      }
      mainCalls++;
      // Verify reasoning_effort config option reached the LLM call
      expect(body.reasoning_effort).toBe('medium');
      return makeSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: `Reply #${mainCalls}` }, finish_reason: 'stop' }] })}\n\n`,
        `data: ${JSON.stringify({
          choices: [],
          usage: { prompt_tokens: mainCalls === 1 ? 1800 : 400, completion_tokens: 20, total_tokens: mainCalls === 1 ? 1820 : 420 },
        })}\n\n`,
        'data: [DONE]\n\n',
      ]);
    };

    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const server = new AcpServer({
      input: clientToServer,
      output: serverToClient,
      baseConfig: {
        model: 'compact-test-model',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
        contextWindow: 2000,
        autoCompactPercent: 85, // threshold = 1700 tokens
      },
      defaultCwd: ws,
      sessionsDir,
      autoAttachComputerUse: false,
      fetchImpl: mockFetch,
    });
    const serverDone = server.start();

    const received: any[] = [];
    let outBuf = '';
    const waiters: Array<() => void> = [];
    serverToClient.on('data', (chunk: Buffer) => {
      outBuf += chunk.toString('utf8');
      let nl: number;
      while ((nl = outBuf.indexOf('\n')) !== -1) {
        const line = outBuf.slice(0, nl).trim();
        outBuf = outBuf.slice(nl + 1);
        if (!line) continue;
        received.push(JSON.parse(line));
        while (waiters.length > 0) waiters.shift()!();
      }
    });

    const sendRpc = (obj: Record<string, unknown>) => {
      clientToServer.write(`${JSON.stringify({ jsonrpc: '2.0', ...obj })}\n`);
    };
    const waitForResponse = async (id: number): Promise<any> => {
      while (true) {
        const found = received.find((m) => m.id === id && !m.method);
        if (found) return found;
        await new Promise<void>((r) => waiters.push(r));
      }
    };

    sendRpc({ id: 1, method: 'session/new', params: { cwd: ws } });
    const newRes = await waitForResponse(1);
    const sid = newRes.result.sessionId;

    // Set reasoning effort via ACP config option
    sendRpc({
      id: 2,
      method: 'session/set_config_option',
      params: { sessionId: sid, configId: 'effort', value: 'medium' },
    });
    await waitForResponse(2);

    // Turn 1: fills reported context to 1820 / 2000 (91% > 85% threshold)
    sendRpc({
      id: 3,
      method: 'session/prompt',
      params: { sessionId: sid, prompt: 'First big prompt ' + 'x'.repeat(200) },
    });
    await waitForResponse(3);
    expect(summaryCalls).toBe(0);

    // Turn 2: proactive auto-compaction triggers before LLM call because context (1820+) >= 1700 (85%)
    sendRpc({
      id: 4,
      method: 'session/prompt',
      params: { sessionId: sid, prompt: 'Second prompt after 85%' },
    });
    await waitForResponse(4);
    expect(summaryCalls).toBe(1);

    const updatesAfterAuto = received
      .filter((m) => m.method === 'session/update')
      .map((m) => m.params.update);
    expect(
      updatesAfterAuto.some(
        (u) => u.sessionUpdate === 'kitsune_compaction' && u.trigger === 'auto' && u.phase === 'start',
      ),
    ).toBe(true);
    expect(
      updatesAfterAuto.some(
        (u) =>
          u.sessionUpdate === 'kitsune_compaction' &&
          u.trigger === 'auto' &&
          u.phase === 'done' &&
          u.atTokens >= 1700 &&
          u.afterTokens < u.atTokens,
      ),
    ).toBe(true);

    // Turn 3: manual /compact command via ACP session/prompt
    sendRpc({
      id: 5,
      method: 'session/prompt',
      params: { sessionId: sid, prompt: '/compact keep architecture notes' },
    });
    const manualRes = await waitForResponse(5);
    expect(manualRes.result.stopReason).toBe('end_turn');
    expect(summaryCalls).toBe(2);

    const updatesAfterManual = received
      .filter((m) => m.method === 'session/update')
      .map((m) => m.params.update);
    expect(
      updatesAfterManual.some(
        (u) => u.sessionUpdate === 'kitsune_compaction' && u.trigger === 'manual' && u.phase === 'done',
      ),
    ).toBe(true);

    // Verify reactive context_length_exceeded retry in KitsuneAgent directly
    let overflowAttempt = 0;
    const overflowAgent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'strict-model',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
        contextWindow: 100_000,
        autoCompactPercent: 0, // disable proactive threshold to isolate reactive recovery
      },
      sessionsDir,
      autoAttachComputerUse: false,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        if (String(body.messages?.[0]?.content ?? '').includes('handoff summary')) {
          return makeSseResponse([
            `data: ${JSON.stringify({ choices: [{ delta: { content: 'Emergency summary' }, finish_reason: 'stop' }] })}\n\n`,
            'data: [DONE]\n\n',
          ]);
        }
        overflowAttempt++;
        if (overflowAttempt === 1) {
          return new Response('{"error":{"message":"context_length_exceeded: prompt is too long"}}', {
            status: 400,
          });
        }
        return makeSseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'Recovered after compact' }, finish_reason: 'stop' }] })}\n\n`,
          'data: [DONE]\n\n',
        ]);
      },
    });
    overflowAgent.getSession().appendMessage({ role: 'user', content: 'Old turn 1' });
    overflowAgent.getSession().appendMessage({ role: 'assistant', content: 'Old reply 1' });
    overflowAgent.getSession().appendMessage({ role: 'user', content: 'Old turn 2' });
    overflowAgent.getSession().appendMessage({ role: 'assistant', content: 'Old reply 2' });
    const recovered = await overflowAgent.runTurn('Trigger overflow');
    expect(overflowAttempt).toBe(2);
    expect(recovered.stopReason).toBe('end_turn');
    expect(recovered.text).toBe('Recovered after compact');
    await overflowAgent.close();

    clientToServer.end();
    await serverDone;
  });
});

describe('pi-style unlimited loop, steering, DS1214 optimization, Windows shell & resilience', () => {
  it('executes quoted PowerShell pipes, env vars, and cwd tracking cleanly via EncodedCommand', async () => {
    const ws = makeTempDir('kitsune-ps-shell-');
    const sub = path.join(ws, 'sub');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, 'sample.txt'), 'hello kitsune 1214\nsecond line\n', 'utf8');

    let trackedCwd = ws;
    const cmd =
      process.platform === 'win32'
        ? `cd "${sub}"; Select-String -Path "sample.txt" -Pattern "kitsune" | ForEach-Object { "MATCH:$($_.Line)" }; Write-Output "USER=$env:USERNAME"`
        : `cd "${sub}" && grep -n "kitsune" "sample.txt" && printf 'USER=%s\n' "$USER"`;

    const res = await executeBuiltinTool(
      'shell',
      { command: cmd },
      {
        cwd: ws,
        workspaceRoot: ws,
        setCwd: (next) => {
          trackedCwd = next;
        },
      },
    );
    expect(res.isError).toBe(false);
    const out = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    expect(out).toContain('hello kitsune 1214');
    expect(out).toContain('USER=');
    expect(path.resolve(trackedCwd).toLowerCase()).toBe(path.resolve(sub).toLowerCase());
  }, 20_000);

  it('defaults to unlimited steps (pi-style), gracefully synthesizes on explicit maxSteps, and guards 3x duplicate calls', async () => {
    expect(DEFAULT_MAX_STEPS).toBe(0);
    expect(normalizeMaxSteps('0')).toBe(0);
    expect(normalizeMaxSteps('unlimited')).toBe(0);
    expect(normalizeMaxSteps('45')).toBe(45);
    expect(parseCliArgs(['--max-steps', 'unlimited']).maxSteps).toBe(0);
    expect(parseCliArgs(['--max-steps', '50']).maxSteps).toBe(50);

    const ws = makeTempDir('kitsune-pi-loop-');
    const sessionsDir = makeTempDir('kitsune-pi-sess-');

    // 1. Unlimited default runs past the old 32-step cap cleanly (36 tool calls -> final answer)
    let unlimitedCalls = 0;
    const unlimitedAgent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'deepseek-v4.1-flash-1214',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      permissionMode: 'full',
      sessionsDir,
      autoAttachComputerUse: false,
      fetchImpl: async () => {
        unlimitedCalls++;
        if (unlimitedCalls <= 36) {
          return makeSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: `call_${unlimitedCalls}`,
                        function: {
                          name: 'list_dir',
                          arguments: JSON.stringify({ path: ws, max_depth: (unlimitedCalls % 3) + 1 }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            })}\n\n`,
            'data: [DONE]\n\n',
          ]);
        }
        return makeSseResponse([
          `data: ${JSON.stringify({
            choices: [{ delta: { content: 'Completed 36 tool steps cleanly.' }, finish_reason: 'stop' }],
          })}\n\n`,
          'data: [DONE]\n\n',
        ]);
      },
    });
    const unlimitedRes = await unlimitedAgent.runTurn('Run long multi-step workflow');
    expect(unlimitedCalls).toBe(37);
    expect(unlimitedRes.stopReason).toBe('end_turn');
    expect(unlimitedRes.text).toBe('Completed 36 tool steps cleanly.');
    await unlimitedAgent.close();

    // 2. Explicit maxSteps=2 triggers graceful no-tools synthesis turn
    let capCalls = 0;
    let sawNoToolsSynth = false;
    const cappedAgent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'deepseek-v4.1-flash-1214',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      permissionMode: 'full',
      sessionsDir,
      autoAttachComputerUse: false,
      maxSteps: 2,
      fetchImpl: async (_url, init) => {
        capCalls++;
        const body = JSON.parse(String(init?.body ?? '{}'));
        if (capCalls <= 2) {
          return makeSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: `cap_${capCalls}`,
                        function: { name: 'list_dir', arguments: JSON.stringify({ max_depth: capCalls }) },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            })}\n\n`,
            'data: [DONE]\n\n',
          ]);
        }
        sawNoToolsSynth = !body.tools || body.tools.length === 0;
        return makeSseResponse([
          `data: ${JSON.stringify({
            choices: [{ delta: { content: 'Graceful synthesis summary after 2 steps.' }, finish_reason: 'stop' }],
          })}\n\n`,
          'data: [DONE]\n\n',
        ]);
      },
    });
    const capRes = await cappedAgent.runTurn('Analyze repo');
    expect(capCalls).toBe(3);
    expect(sawNoToolsSynth).toBe(true);
    expect(capRes.stopReason).toBe('end_turn');
    expect(capRes.text).toBe('Graceful synthesis summary after 2 steps.');
    await cappedAgent.close();

    // 3. Duplicate tool-call loop guard injects reminder after 3 identical consecutive calls
    let dupStep = 0;
    let sawLoopGuard = false;
    const dupAgent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'deepseek-v4.1-flash-1214',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      permissionMode: 'full',
      sessionsDir,
      autoAttachComputerUse: false,
      fetchImpl: async (_url, init) => {
        dupStep++;
        const body = JSON.parse(String(init?.body ?? '{}'));
        if (dupStep === 4) {
          const allTxt = JSON.stringify(body.messages);
          sawLoopGuard = allTxt.includes('[Loop guard:');
          return makeSseResponse([
            `data: ${JSON.stringify({ choices: [{ delta: { content: 'Broke out of loop.' }, finish_reason: 'stop' }] })}\n\n`,
            'data: [DONE]\n\n',
          ]);
        }
        return makeSseResponse([
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: `dup_${dupStep}`, function: { name: 'list_dir', arguments: '{}' } },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          })}\n\n`,
          'data: [DONE]\n\n',
        ]);
      },
    });
    const dupRes = await dupAgent.runTurn('Check dir');
    expect(sawLoopGuard).toBe(true);
    expect(dupRes.text).toBe('Broke out of loop.');
    await dupAgent.close();
  });

  it('supports pi-style mid-turn steering (skipping remaining sequential tools + ACP user_message_chunk)', async () => {
    const ws = makeTempDir('kitsune-steer-ws-');
    const sessionsDir = makeTempDir('kitsune-steer-sess-');

    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const received: any[] = [];
    const waiters: Array<() => void> = [];
    let buf = '';
    serverToClient.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl: number;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        received.push(JSON.parse(line));
        while (waiters.length > 0) waiters.shift()!();
      }
    });

    let llmStep = 0;
    let secondCallSawSteer = false;
    let secondCallSawSkipped = false;
    const sleepCmd =
      process.platform === 'win32'
        ? 'Start-Sleep -Milliseconds 180; Write-Output "FIRST_DONE"'
        : 'sleep 0.18 && echo FIRST_DONE';

    const acp = new AcpServer({
      input: clientToServer,
      output: serverToClient,
      defaultCwd: ws,
      defaultPermissionMode: 'full',
      sessionsDir,
      autoAttachComputerUse: false,
      baseConfig: {
        model: 'deepseek-v4.1-flash-1214',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      fetchImpl: async (_url, init) => {
        llmStep++;
        const body = JSON.parse(String(init?.body ?? '{}'));
        if (llmStep === 1) {
          // Two sequential shell calls; steer arrives during the 1st so the 2nd must be skipped
          return makeSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'sh_1',
                        function: { name: 'shell', arguments: JSON.stringify({ command: sleepCmd }) },
                      },
                      {
                        index: 1,
                        id: 'sh_2',
                        function: { name: 'shell', arguments: JSON.stringify({ command: 'echo SECOND_SHOULD_SKIP' }) },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            })}\n\n`,
            'data: [DONE]\n\n',
          ]);
        }
        const serialized = JSON.stringify(body.messages);
        secondCallSawSteer = serialized.includes('Pivot immediately to plan B');
        secondCallSawSkipped = serialized.includes('Skipped due to queued user steering message');
        return makeSseResponse([
          `data: ${JSON.stringify({
            choices: [{ delta: { content: 'Pivoted to plan B.' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 200, completion_tokens: 20, total_tokens: 220 },
          })}\n\n`,
          'data: [DONE]\n\n',
        ]);
      },
    });
    const done = acp.start();
    const sendRpc = (obj: Record<string, unknown>) =>
      clientToServer.write(`${JSON.stringify({ jsonrpc: '2.0', ...obj })}\n`);
    const waitRes = async (id: number): Promise<any> => {
      while (true) {
        const hit = received.find((m) => m.id === id && !m.method);
        if (hit) return hit;
        await new Promise<void>((r) => waiters.push(r));
      }
    };

    sendRpc({ id: 1, method: 'session/new', params: { cwd: ws } });
    const sid = (await waitRes(1)).result.sessionId;

    // Fire opening prompt and wait until sh_1 is running, then send concurrent steer prompt
    sendRpc({ id: 2, method: 'session/prompt', params: { sessionId: sid, prompt: 'Run both shell steps' } });
    while (
      !received.some(
        (m) =>
          m.method === 'session/update' &&
          m.params?.update?.sessionUpdate === 'tool_call_update' &&
          m.params?.update?.toolCallId === 'sh_1' &&
          m.params?.update?.status === 'in_progress',
      )
    ) {
      await new Promise<void>((r) => waiters.push(r));
    }
    sendRpc({ id: 3, method: 'session/prompt', params: { sessionId: sid, prompt: 'Pivot immediately to plan B' } });

    const [mainRes, steerRes] = await Promise.all([waitRes(2), waitRes(3)]);
    expect(mainRes.result.stopReason).toBe('end_turn');
    expect(steerRes.result.stopReason).toBe('end_turn');
    expect(steerRes.result.usage.totalTokens).toBe(0); // no double-counting in Kitsune hbt.merged
    expect(steerRes.result.usage.cachedInputIncluded).toBe(true);
    expect(steerRes.result._meta?.kitsune).toEqual(mainRes.result._meta?.kitsune);
    expect(typeof steerRes.result._meta?.kitsune?.cachedInputIncluded).toBe('boolean');
    expect(steerRes.result._meta?.kitsune).toMatchObject({
      wire: 'openai',
      cachedInputIncluded: true,
    });
    expect(secondCallSawSteer).toBe(true);
    expect(secondCallSawSkipped).toBe(true);
    const userChunks = received
      .filter(
        (m) =>
          m.method === 'session/update' &&
          m.params?.update?.sessionUpdate === 'user_message_chunk',
      )
      .map((m) => m.params.update.content?.text);
    expect(userChunks).toEqual(['Run both shell steps', 'Pivot immediately to plan B']);

    clientToServer.end();
    await done;
  }, 20_000);

  it('propagates main-turn -32000 error to concurrent ACP steer waiters instead of swallowing it as end_turn', async () => {
    const ws = makeTempDir('kitsune-steer-err-ws-');
    const sessionsDir = makeTempDir('kitsune-steer-err-sess-');

    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const received: any[] = [];
    const waiters: Array<() => void> = [];
    let buf = '';
    serverToClient.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl: number;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        received.push(JSON.parse(line));
        while (waiters.length > 0) waiters.shift()!();
      }
    });

    let llmStep = 0;
    let releaseStep1!: () => void;
    const step1Gate = new Promise<void>((resolve) => {
      releaseStep1 = resolve;
    });

    const acp = new AcpServer({
      input: clientToServer,
      output: serverToClient,
      defaultCwd: ws,
      defaultPermissionMode: 'full',
      sessionsDir,
      autoAttachComputerUse: false,
      env: { KITSUNE_RETRY_BASE_MS: '1' },
      baseConfig: {
        model: 'deepseek-v4.1-flash-1214',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      fetchImpl: async (_url, init) => {
        llmStep++;
        if (llmStep === 1) {
          return makeGatedSseResponse(
            [
              `data: ${JSON.stringify({ choices: [{ delta: { content: 'Step 1 running...' } }] })}\n\n`,
            ],
            [
              `data: ${JSON.stringify({
                choices: [{ delta: {}, finish_reason: 'stop' }],
                usage: { prompt_tokens: 100, completion_tokens: 15, total_tokens: 115 },
              })}\n\n`,
              'data: [DONE]\n\n',
            ],
            step1Gate,
            init?.signal ?? undefined,
          );
        }
        return new Response('upstream provider boom', { status: 500 });
      },
    });
    const done = acp.start();
    const sendRpc = (obj: Record<string, unknown>) =>
      clientToServer.write(`${JSON.stringify({ jsonrpc: '2.0', ...obj })}\n`);
    const waitRes = async (id: number): Promise<any> => {
      while (true) {
        const hit = received.find((m) => m.id === id && !m.method);
        if (hit) return hit;
        await new Promise<void>((r) => waiters.push(r));
      }
    };

    sendRpc({ id: 1, method: 'session/new', params: { cwd: ws } });
    const sid = (await waitRes(1)).result.sessionId;

    sendRpc({ id: 2, method: 'session/prompt', params: { sessionId: sid, prompt: 'Start work' } });
    while (
      !received.some(
        (m) =>
          m.method === 'session/update' &&
          m.params?.update?.sessionUpdate === 'agent_message_chunk' &&
          m.params?.update?.content?.text === 'Step 1 running...',
      )
    ) {
      await new Promise<void>((r) => waiters.push(r));
    }

    // Queue concurrent steer and sync via ping to guarantee enqueueSteer + waiter registration
    sendRpc({ id: 3, method: 'session/prompt', params: { sessionId: sid, prompt: 'Check errors too' } });
    sendRpc({ id: 99, method: 'ping', params: {} });
    await waitRes(99);
    releaseStep1();

    const [mainRes, steerRes] = await Promise.all([waitRes(2), waitRes(3)]);
    expect(mainRes.result).toBeUndefined();
    expect(mainRes.error?.code).toBe(-32000);
    expect(mainRes.error?.message).toContain('upstream provider boom');

    expect(steerRes.result).toBeUndefined();
    expect(steerRes.error?.code).toBe(-32000);
    expect(steerRes.error?.message).toBe(mainRes.error.message);
    expect(steerRes.error?.data?.usage).toMatchObject({
      inputTokens: 100,
      outputTokens: 15,
      cachedInputIncluded: true,
      totalTokens: 115,
    });
    expect(typeof steerRes.error?.data?.usage?.modelMs).toBe('number');

    clientToServer.end();
    await done;
  }, 20_000);

  it('emits opening user_message_chunk (preserving identical-text steer), forwards _meta.kitsune, and propagates cancelled stopReason', async () => {
    const ws = makeTempDir('kitsune-steer-meta-ws-');
    const sessionsDir = makeTempDir('kitsune-steer-meta-sess-');

    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const received: any[] = [];
    const waiters: Array<() => void> = [];
    let buf = '';
    serverToClient.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl: number;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        received.push(JSON.parse(line));
        while (waiters.length > 0) waiters.shift()!();
      }
    });

    let llmStep = 0;
    let releaseStep1!: () => void;
    const step1Gate = new Promise<void>((resolve) => {
      releaseStep1 = resolve;
    });
    const neverGate = new Promise<void>(() => {});

    const acp = new AcpServer({
      input: clientToServer,
      output: serverToClient,
      defaultCwd: ws,
      defaultPermissionMode: 'full',
      sessionsDir,
      autoAttachComputerUse: false,
      baseConfig: {
        model: 'claude-steer-test',
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'sk-ant-test',
        wire: 'anthropic',
      },
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        if (String(body.system ?? '').includes('handoff summary')) {
          return makeSseResponse([
            `event: content_block_delta\ndata: ${JSON.stringify({
              index: 0,
              delta: { type: 'text_delta', text: 'Compact summary.' },
            })}\n\n`,
            `event: message_delta\ndata: ${JSON.stringify({
              delta: { stop_reason: 'end_turn' },
              usage: { output_tokens: 5 },
            })}\n\n`,
          ]);
        }

        llmStep++;
        if (llmStep === 1) {
          return makeGatedSseResponse(
            [
              `event: message_start\ndata: ${JSON.stringify({
                type: 'message_start',
                message: {
                  usage: {
                    input_tokens: 120,
                    cache_read_input_tokens: 300,
                    cache_creation_input_tokens: 40,
                    output_tokens: 0,
                  },
                },
              })}\n\n`,
              `event: content_block_delta\ndata: ${JSON.stringify({
                index: 0,
                delta: { type: 'text_delta', text: 'Working...' },
              })}\n\n`,
            ],
            [
              `event: message_delta\ndata: ${JSON.stringify({
                delta: { stop_reason: 'end_turn' },
                usage: { output_tokens: 20 },
              })}\n\n`,
            ],
            step1Gate,
            init?.signal ?? undefined,
          );
        }
        if (llmStep === 2) {
          return makeSseResponse([
            `event: message_start\ndata: ${JSON.stringify({
              type: 'message_start',
              message: {
                usage: {
                  input_tokens: 150,
                  cache_read_input_tokens: 400,
                  cache_creation_input_tokens: 10,
                  output_tokens: 0,
                },
              },
            })}\n\n`,
            `event: content_block_delta\ndata: ${JSON.stringify({
              index: 0,
              delta: { type: 'text_delta', text: 'Continued after identical steer.' },
            })}\n\n`,
            `event: message_delta\ndata: ${JSON.stringify({
              delta: { stop_reason: 'end_turn' },
              usage: { output_tokens: 15 },
            })}\n\n`,
          ]);
        }
        if (llmStep === 3) {
          return makeSseResponse([
            `event: message_start\ndata: ${JSON.stringify({
              type: 'message_start',
              message: { usage: { input_tokens: 50, output_tokens: 0 } },
            })}\n\n`,
            `event: content_block_delta\ndata: ${JSON.stringify({
              index: 0,
              delta: { type: 'text_delta', text: 'Multimodal ok.' },
            })}\n\n`,
            `event: message_delta\ndata: ${JSON.stringify({
              delta: { stop_reason: 'end_turn' },
              usage: { output_tokens: 5 },
            })}\n\n`,
          ]);
        }
        return makeGatedSseResponse(
          [
            `event: message_start\ndata: ${JSON.stringify({
              type: 'message_start',
              message: { usage: { input_tokens: 60, output_tokens: 0 } },
            })}\n\n`,
            `event: content_block_delta\ndata: ${JSON.stringify({
              index: 0,
              delta: { type: 'text_delta', text: 'Cancelling soon...' },
            })}\n\n`,
          ],
          [],
          neverGate,
          init?.signal ?? undefined,
        );
      },
    });
    const done = acp.start();
    const sendRpc = (obj: Record<string, unknown>) =>
      clientToServer.write(`${JSON.stringify({ jsonrpc: '2.0', ...obj })}\n`);
    const waitRes = async (id: number): Promise<any> => {
      while (true) {
        const hit = received.find((m) => m.id === id && !m.method);
        if (hit) return hit;
        await new Promise<void>((r) => waiters.push(r));
      }
    };

    sendRpc({ id: 1, method: 'session/new', params: { cwd: ws } });
    const sid = (await waitRes(1)).result.sessionId;

    // 1. Opening prompt "继续" emits opening user_message_chunk; identical-text steer emits a 2nd user_message_chunk
    sendRpc({ id: 2, method: 'session/prompt', params: { sessionId: sid, prompt: '继续' } });
    while (
      !received.some(
        (m) =>
          m.method === 'session/update' &&
          m.params?.update?.sessionUpdate === 'agent_message_chunk' &&
          m.params?.update?.content?.text === 'Working...',
      )
    ) {
      await new Promise<void>((r) => waiters.push(r));
    }

    // Opening echo must already be emitted before steer arrives
    const preSteerUserChunks = received
      .filter(
        (m) =>
          m.method === 'session/update' &&
          m.params?.update?.sessionUpdate === 'user_message_chunk',
      )
      .map((m) => m.params.update.content?.text);
    expect(preSteerUserChunks).toEqual(['继续']);

    sendRpc({ id: 3, method: 'session/prompt', params: { sessionId: sid, prompt: '继续' } });
    sendRpc({ id: 98, method: 'ping', params: {} });
    await waitRes(98);
    releaseStep1();

    const [mainRes, steerRes] = await Promise.all([waitRes(2), waitRes(3)]);
    expect(mainRes.result.stopReason).toBe('end_turn');
    expect(steerRes.result.stopReason).toBe('end_turn');
    expect(steerRes.result.usage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cachedReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      cachedInputIncluded: false,
      modelMs: 0,
      totalTokens: 0,
    });
    expect(steerRes.result._meta?.kitsune).toEqual(mainRes.result._meta?.kitsune);
    expect(typeof steerRes.result._meta?.kitsune?.cachedInputIncluded).toBe('boolean');
    expect(steerRes.result._meta?.kitsune).toMatchObject({
      wire: 'anthropic',
      cachedInputIncluded: false,
      inputTokens: 270,
      outputTokens: 35,
      cachedReadTokens: 700,
      cacheWriteTokens: 50,
    });

    const turn1Updates = received
      .filter((m) => m.method === 'session/update')
      .map((m) => m.params.update);
    const turn1UserIndices = turn1Updates
      .map((u, i) => (u.sessionUpdate === 'user_message_chunk' && u.content?.text === '继续' ? i : -1))
      .filter((i) => i >= 0);
    const workingIdx = turn1Updates.findIndex(
      (u) => u.sessionUpdate === 'agent_message_chunk' && u.content?.text === 'Working...',
    );
    const continuedIdx = turn1Updates.findIndex(
      (u) =>
        u.sessionUpdate === 'agent_message_chunk' &&
        u.content?.text === 'Continued after identical steer.',
    );
    expect(turn1UserIndices).toHaveLength(2);
    expect(turn1UserIndices[0]).toBeLessThan(workingIdx);
    expect(turn1UserIndices[1]).toBeGreaterThan(workingIdx);
    expect(turn1UserIndices[1]).toBeLessThan(continuedIdx);

    // 2. ContentBlock[] opening prompt emits one user_message_chunk per text block
    const beforeMultiCount = received.filter(
      (m) =>
        m.method === 'session/update' &&
        m.params?.update?.sessionUpdate === 'user_message_chunk',
    ).length;
    sendRpc({
      id: 4,
      method: 'session/prompt',
      params: {
        sessionId: sid,
        prompt: [
          { type: 'text', text: 'Part A' },
          { type: 'image', mimeType: 'image/png', data: 'AAAA' },
          { type: 'text', text: 'Part B' },
        ],
      },
    });
    const multiRes = await waitRes(4);
    expect(multiRes.result.stopReason).toBe('end_turn');
    const multiUserChunks = received
      .filter(
        (m) =>
          m.method === 'session/update' &&
          m.params?.update?.sessionUpdate === 'user_message_chunk',
      )
      .slice(beforeMultiCount)
      .map((m) => m.params.update.content?.text);
    expect(multiUserChunks).toEqual(['Part A', 'Part B']);

    // 3. Manual /compact must NOT emit opening user_message_chunk
    const beforeCompactCount = received.filter(
      (m) =>
        m.method === 'session/update' &&
        m.params?.update?.sessionUpdate === 'user_message_chunk',
    ).length;
    sendRpc({ id: 5, method: 'session/prompt', params: { sessionId: sid, prompt: '/compact' } });
    const compactRes = await waitRes(5);
    expect(compactRes.result.stopReason).toBe('end_turn');
    const afterCompactCount = received.filter(
      (m) =>
        m.method === 'session/update' &&
        m.params?.update?.sessionUpdate === 'user_message_chunk',
    ).length;
    expect(afterCompactCount).toBe(beforeCompactCount);

    // 4. session/cancel while steer is waiting propagates stopReason='cancelled' + _meta.kitsune
    sendRpc({ id: 6, method: 'session/prompt', params: { sessionId: sid, prompt: 'Cancel me' } });
    while (
      !received.some(
        (m) =>
          m.method === 'session/update' &&
          m.params?.update?.sessionUpdate === 'agent_message_chunk' &&
          m.params?.update?.content?.text === 'Cancelling soon...',
      )
    ) {
      await new Promise<void>((r) => waiters.push(r));
    }
    sendRpc({ id: 7, method: 'session/prompt', params: { sessionId: sid, prompt: 'Steer before cancel' } });
    sendRpc({ id: 97, method: 'ping', params: {} });
    await waitRes(97);
    sendRpc({ method: 'session/cancel', params: { sessionId: sid } });

    const [cancelMainRes, cancelSteerRes] = await Promise.all([waitRes(6), waitRes(7)]);
    expect(cancelMainRes.result.stopReason).toBe('cancelled');
    expect(cancelSteerRes.result.stopReason).toBe('cancelled');
    expect(cancelSteerRes.result.usage.totalTokens).toBe(0);
    expect(cancelSteerRes.result._meta?.kitsune).toEqual(cancelMainRes.result._meta?.kitsune);

    clientToServer.end();
    await done;
  }, 20_000);

  it('echoes reasoning_content for DS1214 current-turn tool loops, strips on 400 fallback, and retries 429/503', async () => {
    const msgs: Message[] = [
      { role: 'user', content: 'old question' },
      { role: 'assistant', content: 'old answer', thinking: 'old hidden thought' },
      { role: 'user', content: 'current question' },
      {
        role: 'assistant',
        content: '',
        thinking: 'current tool thought',
        toolCalls: [{ id: 'tc1', name: 'list_dir', arguments: {} }],
      },
      { role: 'tool', toolCallId: 'tc1', toolName: 'list_dir', content: [{ type: 'text', text: 'ok' }] },
    ];
    const formatted = formatOpenAiMessages(msgs);
    const oldAsst = formatted.find((m) => m.role === 'assistant' && m.content === 'old answer');
    const curAsst = formatted.find((m) => m.role === 'assistant' && Array.isArray(m.tool_calls));
    expect(oldAsst?.reasoning_content).toBeUndefined();
    expect(curAsst?.reasoning_content).toBe('current tool thought');

    // OpenAI: 429 retry + 400 reasoning_content fallback stripping
    const seenPayloads: Array<Record<string, unknown>> = [];
    let oaiAttempt = 0;
    const oaiRes = await callLlmStream({
      config: {
        model: 'deepseek-v4.1-flash-1214',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      messages: msgs,
      env: { KITSUNE_RETRY_BASE_MS: '1' },
      fetchImpl: async (_url, init) => {
        oaiAttempt++;
        const body = JSON.parse(String(init?.body ?? '{}'));
        seenPayloads.push(body);
        if (oaiAttempt === 1) {
          return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } });
        }
        if (oaiAttempt === 2) {
          return new Response('{"error":{"message":"Extra inputs are not permitted: reasoning_content"}}', {
            status: 400,
          });
        }
        return makeSseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'Recovered ok' }, finish_reason: 'stop' }] })}\n\n`,
          'data: [DONE]\n\n',
        ]);
      },
    });
    expect(oaiAttempt).toBe(3);
    expect(oaiRes.text).toBe('Recovered ok');
    const sentCurAsstFirst = (seenPayloads[0].messages as Array<Record<string, unknown>>).find(
      (m) => m.role === 'assistant' && Array.isArray(m.tool_calls),
    );
    const sentCurAsstFinal = (seenPayloads[2].messages as Array<Record<string, unknown>>).find(
      (m) => m.role === 'assistant' && Array.isArray(m.tool_calls),
    );
    expect(sentCurAsstFirst?.reasoning_content).toBe('current tool thought');
    expect(sentCurAsstFinal?.reasoning_content).toBeUndefined();

    // Anthropic: 503 transient retry
    let antAttempt = 0;
    const antRes = await callLlmStream({
      config: {
        model: 'claude-sonnet',
        baseUrl: 'http://127.0.0.1:9999',
        apiKey: 'k',
        wire: 'anthropic',
      },
      messages: [{ role: 'user', content: 'hi' }],
      env: { KITSUNE_RETRY_BASE_MS: '1' },
      fetchImpl: async () => {
        antAttempt++;
        if (antAttempt === 1) {
          return new Response('service unavailable', { status: 503 });
        }
        return makeSseResponse([
          `event: content_block_start\ndata: ${JSON.stringify({ index: 0, content_block: { type: 'text', text: 'Anthropic ok' } })}\n\n`,
          `event: message_delta\ndata: ${JSON.stringify({ delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } })}\n\n`,
        ]);
      },
    });
    expect(antAttempt).toBe(2);
    expect(antRes.text).toBe('Anthropic ok');
  });

  it('ships stop-redundant-reverification & deepseek-1214-optimization built-in skills, static prefix prompt, and clean XML title stripping', () => {
    const ws = makeTempDir('kitsune-skills-ds1214-');
    const discovered = discoverInstructionsAndSkills({
      workspaceRoot: ws,
      env: { KITSUNE_DISABLE_USER_INSTRUCTIONS: '1' },
    });
    const names = discovered.skills.map((s) => s.name);
    expect(names).toContain('stop-redundant-reverification');
    expect(names).toContain('deepseek-1214-optimization');

    const antiRedundant = executeLoadSkill('stop-redundant-reverification', discovered.skills);
    expect(antiRedundant.isError).toBe(false);
    expect(antiRedundant.content[0].type === 'text' && antiRedundant.content[0].text).toContain('单遍');

    const dsSkill = executeLoadSkill('deepseek-1214-optimization', discovered.skills);
    expect(dsSkill.isError).toBe(false);
    expect(dsSkill.content[0].type === 'text' && dsSkill.content[0].text).toContain('并行工具调用');

    const agent = new KitsuneAgent({
      cwd: ws,
      persistSession: false,
      autoAttachComputerUse: false,
      env: { KITSUNE_DISABLE_USER_INSTRUCTIONS: '1' },
    });
    const sysPrompt = agent.buildSystemPrompt();
    expect(sysPrompt).toContain('Batch independent read/search/glob tool calls in parallel');
    expect(sysPrompt).toContain('single-pass verification');
    expect(sysPrompt).not.toContain('Current working directory:'); // omitted while cwd === workspaceRoot

    // XML wrapper stripping for clean session titles
    const wrapped =
      '<agent-dispatch mode="active">Executors via dispatch_agent...</agent-dispatch>\n\n<kswarm-session>workers...</kswarm-session>\n\n<kswarm-goal>\n检查 kitsune-agent 并优化\n</kswarm-goal>';
    expect(deriveSessionTitle(wrapped)).toBe('检查 kitsune-agent 并优化');
  });
});

describe('kitsune-agent core loop, streaming, session & permission regression fixes', () => {
  it('enforces outside-workspace read approval in auto mode while keeping plan read-only allowed', async () => {
    const ws = makeTempDir('kitsune-reg-perm-ws-');
    const outside = makeTempDir('kitsune-reg-perm-out-');
    const insideFile = path.join(ws, 'in.txt');
    const outsideFile = path.join(outside, 'out.txt');

    const pm = new PermissionManager({ mode: 'auto', workspaceRoot: ws });
    expect(
      pm.evaluate({ toolName: 'read_file', category: 'read', args: {}, paths: [insideFile] }).action,
    ).toBe('allow');
    const outsideEval = pm.evaluate({
      toolName: 'read_file',
      category: 'read',
      args: {},
      paths: [outsideFile],
    });
    expect(outsideEval.action).toBe('ask');
    expect(outsideEval.request?.outsideWorkspace).toBe(true);
    const deniedWithoutHandler = await pm.checkOrPrompt({
      toolName: 'read_file',
      category: 'read',
      args: {},
      paths: [outsideFile],
    });
    expect(deniedWithoutHandler.allowed).toBe(false);

    pm.setMode('plan');
    expect(
      pm.evaluate({ toolName: 'read_file', category: 'read', args: {}, paths: [outsideFile] }).action,
    ).toBe('allow');
  });

  it('rejects unparseable or truncated tool JSON without executing and replays normalized rawArguments', async () => {
    const ws = makeTempDir('kitsune-reg-json-ws-');
    const sessionsDir = makeTempDir('kitsune-reg-json-sess-');
    const targetFile = path.join(ws, 'should-not-exist.txt');

    // Direct LLM check: invalid JSON normalizes rawArguments to '{}' and attaches parseError
    const badStreamRes = await callLlmStream({
      config: {
        model: 'json-test',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      messages: [{ role: 'user', content: 'write' }],
      fetchImpl: async () =>
        makeSseResponse([
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'bad_1',
                      function: { name: 'write_file', arguments: '{"path":"a.txt","content":' },
                    },
                  ],
                },
                finish_reason: 'length',
              },
            ],
          })}\n\n`,
          'data: [DONE]\n\n',
        ]),
    });
    expect(badStreamRes.stopReason).toBe('max_tokens');
    expect(badStreamRes.toolCalls[0].arguments).toEqual({});
    expect(badStreamRes.toolCalls[0].rawArguments).toBe('{}');
    expect((badStreamRes.toolCalls[0] as any).parseError).toBeTruthy();

    // End-to-end loop check: broken JSON tool call is not executed and next turn receives valid '{}'
    let step = 0;
    let replayedArgs: string | undefined;
    const agent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'json-loop-test',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      permissionMode: 'full',
      sessionsDir,
      autoAttachComputerUse: false,
      fetchImpl: async (_url, init) => {
        step++;
        const body = JSON.parse(String(init?.body ?? '{}'));
        if (step === 1) {
          return makeSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'bad_write',
                        function: {
                          name: 'write_file',
                          arguments: `{"path":${JSON.stringify(targetFile)},"content":"trunc`,
                        },
                      },
                    ],
                  },
                  finish_reason: 'length',
                },
              ],
            })}\n\n`,
            'data: [DONE]\n\n',
          ]);
        }
        const assistantMsg = body.messages.find((m: any) => m.role === 'assistant');
        replayedArgs = assistantMsg?.tool_calls?.[0]?.function?.arguments;
        return makeSseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'Fixed JSON retry.' }, finish_reason: 'stop' }] })}\n\n`,
          'data: [DONE]\n\n',
        ]);
      },
    });
    const events: any[] = [];
    agent.onEvent((ev) => events.push(ev));
    const res = await agent.runTurn('Write a file');
    expect(res.stopReason).toBe('end_turn');
    expect(fs.existsSync(targetFile)).toBe(false);
    expect(replayedArgs).toBe('{}');
    expect(
      events.some(
        (e) =>
          e.type === 'tool_call_update' &&
          e.id === 'bad_write' &&
          e.status === 'failed' &&
          e.result?.isError === true,
      ),
    ).toBe(true);
    const toolMsg = agent.getSession().getMessages().find((m) => m.role === 'tool');
    expect(toolMsg?.isError).toBe(true);
    expect(JSON.stringify(toolMsg?.content)).toContain('valid JSON');
    await agent.close();
  });

  it('prevents dangling tool_calls on permissionHandler error, cancels parallelBatch on abort, and repairs dangling tool_calls on load', async () => {
    const ws = makeTempDir('kitsune-reg-dangle-ws-');
    const sessionsDir = makeTempDir('kitsune-reg-dangle-sess-');
    const fileA = path.join(ws, 'a.txt');
    const fileB = path.join(ws, 'b.txt');

    // 1. Throwing permissionHandler still persists tool results for ALL toolCalls in the batch
    const errAgent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'perm-err',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      permissionMode: 'auto',
      sessionsDir,
      autoAttachComputerUse: false,
      fetchImpl: async () =>
        makeSseResponse([
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'p_err_1',
                      function: { name: 'write_file', arguments: JSON.stringify({ path: fileA, content: 'a' }) },
                    },
                    {
                      index: 1,
                      id: 'p_err_2',
                      function: { name: 'write_file', arguments: JSON.stringify({ path: fileB, content: 'b' }) },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          })}\n\n`,
          'data: [DONE]\n\n',
        ]),
    });
    const permErrRes = await errAgent.runTurn('Write two files', {
      permissionHandler: async () => {
        throw new Error('permission dialog exploded');
      },
    });
    expect(permErrRes.stopReason).toBe('error');
    expect(fs.existsSync(fileA)).toBe(false);
    expect(fs.existsSync(fileB)).toBe(false);
    const errToolMsgs = errAgent.getSession().getMessages().filter((m) => m.role === 'tool');
    expect(errToolMsgs.map((m) => m.toolCallId)).toEqual(['p_err_1', 'p_err_2']);
    expect(errToolMsgs.every((m) => m.isError)).toBe(true);
    await errAgent.close();

    // 2. Abort before parallelBatch executes skips tool execution and records cancelled tool results
    const abortAc = new AbortController();
    const cancelParallelAgent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'cancel-parallel',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      permissionMode: 'auto',
      sessionsDir,
      autoAttachComputerUse: false,
      fetchImpl: async () =>
        makeSseResponse([
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'par_1',
                      function: { name: 'write_file', arguments: JSON.stringify({ path: fileA, content: 'nope' }) },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          })}\n\n`,
          'data: [DONE]\n\n',
        ]),
    });
    const cancelParallelRes = await cancelParallelAgent.runTurn('Write then cancel', {
      signal: abortAc.signal,
      permissionHandler: async () => {
        abortAc.abort();
        return 'allow';
      },
    });
    expect(cancelParallelRes.stopReason).toBe('cancelled');
    expect(fs.existsSync(fileA)).toBe(false);
    const parToolMsg = cancelParallelAgent.getSession().getMessages().find((m) => m.role === 'tool');
    expect(parToolMsg?.toolCallId).toBe('par_1');
    expect(parToolMsg?.isError).toBe(true);
    expect(JSON.stringify(parToolMsg?.content)).toContain('Tool execution cancelled.');
    await cancelParallelAgent.close();

    // 3. SessionStore.load() synthesizes missing tool results for trailing dangling assistant toolCalls
    const crashed = new SessionStore({ id: 'ks_crashed_tools', cwd: ws, sessionsDir });
    crashed.appendMessage({ role: 'user', content: 'Run tools' });
    crashed.appendMessage({
      role: 'assistant',
      content: '',
      toolCalls: [
        { id: 'c_1', name: 'read_file', arguments: { path: 'a.txt' } },
        { id: 'c_2', name: 'list_dir', arguments: {} },
      ],
    });
    crashed.appendMessage({
      role: 'tool',
      toolCallId: 'c_1',
      toolName: 'read_file',
      content: 'ok',
    });

    const repaired = SessionStore.load('ks_crashed_tools', sessionsDir)!;
    const repairedMsgs = repaired.getMessages();
    expect(repairedMsgs).toHaveLength(4);
    expect(repairedMsgs[3]).toMatchObject({
      role: 'tool',
      toolCallId: 'c_2',
      toolName: 'list_dir',
      isError: true,
    });
    expect(String(repairedMsgs[3].content)).toContain('interrupted');
    // Second load must be idempotent (no duplicate synthetic tool messages)
    const reloadedAgain = SessionStore.load('ks_crashed_tools', sessionsDir)!;
    expect(reloadedAgain.getMessages()).toHaveLength(4);
  });

  it('preserves messages appended during SessionStore.compact() in memory and JSONL reload', async () => {
    const ws = makeTempDir('kitsune-reg-compact-ws-');
    const sessionsDir = makeTempDir('kitsune-reg-compact-sess-');
    const store = new SessionStore({ id: 'ks_compact_race', cwd: ws, sessionsDir });
    for (let i = 1; i <= 4; i++) {
      store.appendMessage({ role: 'user', content: `Q${i}` });
      store.appendMessage({ role: 'assistant', content: `A${i}` });
    }

    const res = await store.compact({
      keepRecent: 2,
      summarizer: async () => {
        store.appendMessage({ role: 'user', content: 'Mid-compact steer!' });
        return 'Summary of earlier turns';
      },
    });
    expect(res.compacted).toBe(true);
    const contents = store.getMessages().map((m) => String(m.content));
    expect(contents).toEqual(['Summary of earlier turns', 'Q4', 'A4', 'Mid-compact steer!']);

    const reloaded = SessionStore.load('ks_compact_race', sessionsDir)!;
    expect(reloaded.getMessages().map((m) => String(m.content))).toEqual([
      'Summary of earlier turns',
      'Q4',
      'A4',
      'Mid-compact steer!',
    ]);
  });

  it('handles maxSteps boundaries, context accounting + clearSession, duplicate tool_call IDs, 5x loop guard, and static guidelines', async () => {
    const ws = makeTempDir('kitsune-reg-loop-ws-');
    const sessionsDir = makeTempDir('kitsune-reg-loop-sess-');
    fs.writeFileSync(path.join(ws, 'one.txt'), 'ALPHA_CONTENT', 'utf8');
    fs.writeFileSync(path.join(ws, 'two.txt'), 'BETA_CONTENT', 'utf8');

    // 1. maxSteps=1 with steer queued during text-only response must NOT leave unanswered steer and must emit turn_end
    const steerCapAgent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'steer-cap',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      permissionMode: 'full',
      sessionsDir,
      autoAttachComputerUse: false,
      maxSteps: 1,
      fetchImpl: async () =>
        makeSseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'Step 1 reply' }, finish_reason: 'stop' }] })}\n\n`,
          'data: [DONE]\n\n',
        ]),
    });
    const steerCapEvents: any[] = [];
    steerCapAgent.onEvent((ev) => {
      steerCapEvents.push(ev);
      if (ev.type === 'text_delta') {
        steerCapAgent.enqueueSteer('Late steer on last step');
      }
    });
    const steerCapRes = await steerCapAgent.runTurn('Hello');
    expect(steerCapRes.stopReason).toBe('end_turn');
    expect(steerCapEvents.some((e) => e.type === 'turn_end' && e.stopReason === 'end_turn')).toBe(
      true,
    );
    expect(
      steerCapAgent
        .getSession()
        .getMessages()
        .some((m) => String(m.content).includes('Late steer on last step')),
    ).toBe(false);
    await steerCapAgent.close();

    // 2. Abort after last-step tool execution reports 'cancelled' instead of 'max_tokens'
    const cancelMaxAc = new AbortController();
    const cancelMaxAgent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'cancel-max',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      permissionMode: 'full',
      sessionsDir,
      autoAttachComputerUse: false,
      maxSteps: 1,
      fetchImpl: async () =>
        makeSseResponse([
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: 'ld_last', function: { name: 'list_dir', arguments: '{}' } },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          })}\n\n`,
          'data: [DONE]\n\n',
        ]),
    });
    cancelMaxAgent.onEvent((ev) => {
      if (ev.type === 'tool_call_update' && ev.id === 'ld_last' && ev.status === 'completed') {
        cancelMaxAc.abort();
      }
    });
    const cancelMaxRes = await cancelMaxAgent.runTurn('List once then abort', {
      signal: cancelMaxAc.signal,
    });
    expect(cancelMaxRes.stopReason).toBe('cancelled');
    await cancelMaxAgent.close();

    // 3. Context accounting includes output tokens via estimatedBefore, and clearSession resets all counters
    const ctxAgent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'ctx-test',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      permissionMode: 'full',
      sessionsDir,
      autoAttachComputerUse: false,
      env: { KITSUNE_DISABLE_USER_INSTRUCTIONS: '1' },
      fetchImpl: async () =>
        makeSseResponse([
          `data: ${JSON.stringify({
            choices: [{ delta: { content: 'A'.repeat(400) }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 2000, completion_tokens: 100, total_tokens: 2100 },
          })}\n\n`,
          'data: [DONE]\n\n',
        ]),
    });
    const baseContextTokens = ctxAgent.getCurrentContextTokens();
    await ctxAgent.runTurn('Measure context');
    // Measured prompt is 2000; current context must include the ~100-token assistant reply delta
    expect(ctxAgent.getCurrentContextTokens()).toBeGreaterThan(2050);
    expect(ctxAgent.getUsage().totalTokens).toBe(2100);
    ctxAgent.clearSession();
    expect(ctxAgent.getSession().getMessages()).toHaveLength(0);
    expect(ctxAgent.getUsage().totalTokens).toBe(0);
    expect(ctxAgent.getSession().getMeta().lastContextTokens).toBe(0);
    expect(ctxAgent.getCurrentContextTokens()).toBe(baseContextTokens);

    // System prompt includes both new guidelines without adding cwd to static prefix
    const sysPrompt = ctxAgent.buildSystemPrompt();
    expect(sysPrompt).toContain(
      'Batch independent reads/searches and combine multi-step command/script work into one pass',
    );
    expect(sysPrompt).toContain('Reply in the language the user writes in');
    expect(sysPrompt).not.toContain('Current working directory:');
    await ctxAgent.close();

    // 4. Duplicate tool_call IDs in one step do not overwrite each other's results
    let dupIdStep = 0;
    const dupIdAgent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'dup-id',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      permissionMode: 'full',
      sessionsDir,
      autoAttachComputerUse: false,
      fetchImpl: async () => {
        dupIdStep++;
        if (dupIdStep === 1) {
          return makeSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'same_id',
                        function: { name: 'read_file', arguments: JSON.stringify({ path: 'one.txt' }) },
                      },
                      {
                        index: 1,
                        id: 'same_id',
                        function: { name: 'read_file', arguments: JSON.stringify({ path: 'two.txt' }) },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            })}\n\n`,
            'data: [DONE]\n\n',
          ]);
        }
        return makeSseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'Read both.' }, finish_reason: 'stop' }] })}\n\n`,
          'data: [DONE]\n\n',
        ]);
      },
    });
    await dupIdAgent.runTurn('Read both files');
    const dupIdToolMsgs = dupIdAgent.getSession().getMessages().filter((m) => m.role === 'tool');
    expect(dupIdToolMsgs).toHaveLength(2);
    expect(JSON.stringify(dupIdToolMsgs[0].content)).toContain('ALPHA_CONTENT');
    expect(JSON.stringify(dupIdToolMsgs[1].content)).toContain('BETA_CONTENT');
    await dupIdAgent.close();

    // 5. 5x consecutive identical tool calls hard-stops without executing the 5th batch
    let repeatCalls = 0;
    const fiveRepeatAgent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'repeat-5',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      permissionMode: 'full',
      sessionsDir,
      autoAttachComputerUse: false,
      fetchImpl: async () => {
        repeatCalls++;
        return makeSseResponse([
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: `rep_${repeatCalls}`,
                      function: { name: 'list_dir', arguments: '{}' },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          })}\n\n`,
          'data: [DONE]\n\n',
        ]);
      },
    });
    const fiveEvents: any[] = [];
    fiveRepeatAgent.onEvent((ev) => fiveEvents.push(ev));
    const fiveRes = await fiveRepeatAgent.runTurn('Repeat forever');
    expect(repeatCalls).toBe(5);
    expect(fiveRes.stopReason).toBe('max_tokens');
    expect(fiveRes.text).toContain('[Loop guard:');
    // 5th call must fail immediately without entering running status
    expect(
      fiveEvents.some((e) => e.type === 'tool_call_update' && e.id === 'rep_5' && e.status === 'running'),
    ).toBe(false);
    const fifthToolMsg = fiveRepeatAgent
      .getSession()
      .getMessages()
      .find((m) => m.role === 'tool' && m.toolCallId === 'rep_5');
    expect(fifthToolMsg?.isError).toBe(true);
    await fiveRepeatAgent.close();
  });

  it('hardens OpenAI/Anthropic streaming (missing tcDelta.index, DeepSeek cache hit, Anthropic input_tokens:0, images, stalled abort, empty EOF)', async () => {
    const ws = makeTempDir('kitsune-reg-llm-ws-');
    const sessionsDir = makeTempDir('kitsune-reg-llm-sess-');

    // 1. OpenAI missing tcDelta.index continuation merges into last tool + DeepSeek prompt_cache_hit_tokens
    const oaiRes = await callLlmStream({
      config: {
        model: 'deepseek-chat',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      messages: [{ role: 'user', content: 'Check file' }],
      fetchImpl: async () =>
        makeSseResponse([
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: 'call_ds', function: { name: 'read_file', arguments: '{"path":' } },
                  ],
                },
              },
            ],
          })}\n\n`,
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [{ function: { arguments: '"README.md"}' } }],
                },
                finish_reason: 'tool_calls',
              },
            ],
            usage: { prompt_tokens: 1000, completion_tokens: 20, prompt_cache_hit_tokens: 640 },
          })}\n\n`,
          'data: [DONE]\n\n',
        ]),
    });
    expect(oaiRes.toolCalls).toHaveLength(1);
    expect(oaiRes.toolCalls[0]).toMatchObject({
      id: 'call_ds',
      name: 'read_file',
      arguments: { path: 'README.md' },
    });
    expect(oaiRes.usage.cacheReadTokens).toBe(640);

    // 2. Anthropic message_delta input_tokens: 0 preserves message_start inputTokens
    const anthRes = await callLlmStream({
      config: {
        model: 'claude-zero-delta',
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'sk-ant',
        wire: 'anthropic',
      },
      messages: [{ role: 'user', content: 'Hi' }],
      fetchImpl: async () =>
        makeSseResponse([
          `event: message_start\ndata: ${JSON.stringify({
            type: 'message_start',
            message: { usage: { input_tokens: 450, output_tokens: 0 } },
          })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({
            index: 0,
            delta: { type: 'text_delta', text: 'hello' },
          })}\n\n`,
          `event: message_delta\ndata: ${JSON.stringify({
            delta: { stop_reason: 'end_turn' },
            usage: { input_tokens: 0, output_tokens: 12 },
          })}\n\n`,
        ]),
    });
    expect(anthRes.usage.inputTokens).toBe(450);
    expect(anthRes.usage.outputTokens).toBe(12);
    expect(anthRes.usage.totalTokens).toBe(462);

    // 3. Image URL / data: prefix normalization for OpenAI and Anthropic
    const imgMsgs: Message[] = [
      {
        role: 'user',
        content: [
          { type: 'image', mimeType: 'image/png', data: 'data:image/png;base64,QUFB' },
          { type: 'image', mimeType: 'image/jpeg', data: '', url: 'https://example.com/pic.jpg' },
        ],
      },
    ];
    const formattedOai = formatOpenAiMessages(imgMsgs);
    const oaiParts = formattedOai[0].content as any[];
    expect(oaiParts[0].image_url.url).toBe('data:image/png;base64,QUFB');
    expect(oaiParts[1].image_url.url).toBe('https://example.com/pic.jpg');

    const formattedAnth = formatAnthropicPayload(imgMsgs, undefined, {
      model: 'claude-img',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant',
      wire: 'anthropic',
    });
    const anthParts = (formattedAnth.messages as any[])[0].content;
    expect(anthParts[0]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'QUFB' },
    });
    expect(anthParts[1]).toEqual({
      type: 'image',
      source: { type: 'url', url: 'https://example.com/pic.jpg' },
    });

    // 4. Stalled SSE stream without fetch signal hook still cancels cleanly on signal abort
    const stallAc = new AbortController();
    let readerCancelled = false;
    const stallPromise = callLlmStream({
      config: {
        model: 'stall-model',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      messages: [{ role: 'user', content: 'Wait' }],
      signal: stallAc.signal,
      fetchImpl: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              readerCancelled = true;
            },
          }),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
    });
    setTimeout(() => stallAc.abort(), 30);
    await expect(stallPromise).rejects.toThrow(/Aborted/i);
    expect(readerCancelled).toBe(true);

    // 5. Empty SSE EOF throws error and KitsuneAgent does not persist an empty assistant message
    const emptyAgent = new KitsuneAgent({
      cwd: ws,
      config: {
        model: 'empty-eof',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'k',
        wire: 'openai',
      },
      permissionMode: 'full',
      sessionsDir,
      autoAttachComputerUse: false,
      fetchImpl: async () => makeSseResponse([]),
    });
    const emptyTurn = await emptyAgent.runTurn('Say something');
    expect(emptyTurn.stopReason).toBe('error');
    expect(emptyTurn.error).toContain('Empty response from model');
    expect(
      emptyAgent.getSession().getMessages().filter((m) => m.role === 'assistant'),
    ).toHaveLength(0);
    await emptyAgent.close();
  });
});
