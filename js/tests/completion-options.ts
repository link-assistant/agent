import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import yargs from 'yargs/yargs';
import { buildRunOptions } from '../src/cli/run-options.js';

const cli = join(import.meta.dir, '../src/index.js');

async function runWithProvider(input: {
  npm?: string;
  providerID?: string;
  model?: string;
  reasoning?: boolean;
  context?: number;
  output?: number;
  options?: Record<string, unknown>;
  outputTokens?: number;
  toolCall?: boolean;
  args: string[];
  messages?: string[];
}) {
  const model = input.model ?? 'mock-model';
  const providerID = input.providerID ?? 'completion-test';
  const requests: Record<string, any>[] = [];
  const dir = await mkdtemp(join(tmpdir(), 'agent-completion-options-'));
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.method !== 'POST') return new Response(null, { status: 404 });
      requests.push(await request.json());
      const outputTokens = input.outputTokens ?? 1;
      const toolCall = input.toolCall && requests.length === 1;
      const body = new URL(request.url).pathname.endsWith('/messages')
        ? [
            {
              type: 'message_start',
              message: {
                id: 'msg_mock',
                type: 'message',
                role: 'assistant',
                model,
                content: [],
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 1, output_tokens: 0 },
              },
            },
            {
              type: 'content_block_start',
              index: 0,
              content_block: { type: 'text', text: '' },
            },
            {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'text_delta', text: 'Hello' },
            },
            { type: 'content_block_stop', index: 0 },
            {
              type: 'message_delta',
              delta: { stop_reason: 'end_turn', stop_sequence: null },
              usage: { output_tokens: outputTokens },
            },
            { type: 'message_stop' },
          ]
        : [
            toolCall
              ? {
                  delta: {
                    role: 'assistant',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_mock',
                        type: 'function',
                        function: {
                          name: 'glob',
                          arguments: JSON.stringify({ pattern: '*.txt' }),
                        },
                      },
                    ],
                  },
                  finish_reason: null,
                }
              : {
                  delta: { role: 'assistant', content: 'Hello' },
                  finish_reason: null,
                },
            { delta: {}, finish_reason: toolCall ? 'tool_calls' : 'stop' },
          ].map((choice) => ({
            id: 'chatcmpl-mock',
            object: 'chat.completion.chunk',
            created: 0,
            model,
            choices: [{ index: 0, ...choice }],
            usage: {
              prompt_tokens: 1,
              completion_tokens: outputTokens,
              total_tokens: 1 + outputTokens,
            },
          }));
      return new Response(
        body.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } }
      );
    },
  });

  try {
    const proc = Bun.spawn({
      cmd: [
        process.execPath,
        '--preload',
        join(import.meta.dir, 'fixtures/mock-token-count.ts'),
        cli,
        '--model',
        `${providerID}/${model}`,
        '--no-interactive',
        '--no-auto-merge-queued-messages',
        '--no-summarize-session',
        '--no-generate-title',
        '--no-retry-on-rate-limits',
        '--compact-json',
        ...(input.messages ? [] : ['--prompt', 'Hello']),
        ...input.args,
      ],
      cwd: dir,
      stdin: input.messages
        ? new TextEncoder().encode(
            input.messages
              .map((message) => JSON.stringify({ message }))
              .join('\n') + '\n'
          )
        : 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 15_000,
      killSignal: 'SIGKILL',
      env: {
        ...process.env,
        MODELS_DEV_API_JSON: join(
          import.meta.dir,
          'fixtures/empty-catalogue.json'
        ),
        LINK_ASSISTANT_AGENT_TRACE_STREAM: '1',
        XDG_DATA_HOME: join(dir, 'data'),
        XDG_CACHE_HOME: join(dir, 'cache'),
        XDG_CONFIG_HOME: join(dir, 'config'),
        XDG_STATE_HOME: join(dir, 'state'),
        LINK_ASSISTANT_AGENT_CONFIG_CONTENT: JSON.stringify({
          disabled_providers: ['opencode', 'kilo'],
          provider: {
            [providerID]: {
              npm: input.npm ?? '@ai-sdk/openai-compatible',
              options: {
                baseURL: new URL('/v1', server.url).href,
                apiKey: 'mock-key',
              },
              models: {
                [model]: {
                  name: model,
                  reasoning: input.reasoning ?? true,
                  tool_call: input.toolCall,
                  options: input.options,
                  limit: {
                    context: input.context ?? 128_000,
                    output: input.output ?? 4096,
                  },
                },
              },
            },
          },
        }),
      },
    });
    const [stdout, stderr, status] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(status, `${stdout}\n${stderr}`).toBe(0);
    expect(stderr).toContain('system.ready');
    expect(stderr).not.toContain('tokenizer.load');
    const events = stdout
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line));
    return { requests, events };
  } finally {
    await server.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
}

function parse(...args: string[]) {
  return buildRunOptions(yargs(args))
    .strict()
    .exitProcess(false)
    .fail((message, error) => {
      throw error ?? new Error(message);
    })
    .parseSync();
}

test('completion flags validate choices and positive safe integers', () => {
  expect(parse()).not.toHaveProperty('maxOutputTokens');
  expect(
    parse('--reasoning-effort', 'medium', '--max-output-tokens', '123')
  ).toMatchObject({ reasoningEffort: 'medium', maxOutputTokens: 123 });
  for (const invalid of [
    '0',
    '-1',
    '1.5',
    'Infinity',
    'NaN',
    '9007199254740992',
  ]) {
    expect(() => parse(`--max-output-tokens=${invalid}`)).toThrow(
      'positive integer'
    );
  }
  expect(() => parse('--max-output-tokens')).toThrow();
  expect(() => parse('--reasoning-effort')).toThrow();
  expect(() => parse('--reasoning-effort', 'extreme')).toThrow();
});

test('direct prompt sends the user settings even near the context limit', async () => {
  const { requests } = await runWithProvider({
    context: 1200,
    options: { reasoningEffort: 'high', max_tokens: 100 },
    args: [
      '--no-server',
      '--reasoning-effort',
      'low',
      '--max-output-tokens',
      '17',
    ],
  });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    reasoning_effort: 'low',
    max_tokens: 17,
  });
}, 20_000);

test('server stdin mode sends both options on every turn and respects the model ceiling', async () => {
  const { requests } = await runWithProvider({
    npm: '@openrouter/ai-sdk-provider',
    output: 100,
    messages: ['Hello', 'Follow-up'],
    args: [
      '--server',
      '--reasoning-effort',
      'medium',
      '--max-output-tokens',
      '200',
    ],
  });
  expect(requests).toHaveLength(2);
  for (const request of requests) {
    expect(request).toMatchObject({
      reasoning: { effort: 'medium' },
      max_tokens: 100,
    });
  }
}, 20_000);

test('Anthropic thinking fits inside the requested total output cap', async () => {
  const { requests, events } = await runWithProvider({
    npm: '@ai-sdk/anthropic',
    model: 'claude-sonnet-4-5',
    args: [
      '--server',
      '--reasoning-effort',
      'high',
      '--max-output-tokens',
      '1500',
    ],
  });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    thinking: { type: 'enabled', budget_tokens: 1024 },
    max_tokens: 1500,
  });
  expect(events).toContainEqual(
    expect.objectContaining({
      type: 'warning',
      code: 'completion_option_adjusted',
      option: 'reasoning-effort',
    })
  );
}, 20_000);

test('adaptive Anthropic models receive the requested effort without a fixed thinking budget', async () => {
  const { requests } = await runWithProvider({
    npm: '@ai-sdk/anthropic',
    model: 'claude-sonnet-4-6',
    options: { thinking: { type: 'enabled', budgetTokens: 4096 } },
    args: [
      '--no-server',
      '--reasoning-effort',
      'medium',
      '--max-output-tokens',
      '250',
    ],
  });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    thinking: { type: 'adaptive' },
    output_config: { effort: 'medium' },
    max_tokens: 250,
  });
  expect(requests[0].thinking).not.toHaveProperty('budget_tokens');
}, 20_000);

test('Alibaba effort overrides a configured thinking toggle and budget', async () => {
  const { requests } = await runWithProvider({
    npm: '@ai-sdk/alibaba',
    providerID: 'alibaba',
    model: 'qwen3-max',
    options: { enableThinking: false, thinkingBudget: 10 },
    args: ['--no-server', '--reasoning-effort', 'high'],
  });
  expect(requests).toHaveLength(1);
  expect(requests[0].enable_thinking).toBe(true);
  expect(requests[0].thinking_budget).toBeGreaterThan(10);
}, 20_000);

test('a follow-up request after a tool call preserves both options', async () => {
  const { requests } = await runWithProvider({
    toolCall: true,
    args: [
      '--no-server',
      '--reasoning-effort',
      'medium',
      '--max-output-tokens',
      '200',
    ],
  });
  expect(requests).toHaveLength(2);
  for (const request of requests) {
    expect(request).toMatchObject({
      reasoning_effort: 'medium',
      max_tokens: 200,
    });
  }
  expect(requests[1].messages).toContainEqual(
    expect.objectContaining({ role: 'tool', tool_call_id: 'call_mock' })
  );
}, 20_000);

test('unsupported effort and a provider exceeding the cap produce Claude JSON warnings', async () => {
  const { requests, events } = await runWithProvider({
    reasoning: false,
    outputTokens: 4,
    messages: ['Hello'],
    args: [
      '--no-server',
      '--output-format',
      'stream-json',
      '--reasoning-effort',
      'high',
      '--max-output-tokens',
      '3',
    ],
  });
  expect(requests).toHaveLength(1);
  expect(requests[0]).not.toHaveProperty('reasoning_effort');
  expect(requests[0].max_tokens).toBe(3);
  for (const [option, requested] of [
    ['reasoning-effort', 'high'],
    ['max-output-tokens', 3],
  ]) {
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'warning',
        code: 'completion_option_ignored',
        session_id: expect.stringMatching(/^ses_/),
        option,
        requested,
      })
    );
  }
  expect(events).toContainEqual(
    expect.objectContaining({ type: 'result', status: 'success' })
  );
}, 20_000);

test('omitting both flags preserves configured reasoning and default output limits', async () => {
  const { requests, events } = await runWithProvider({
    options: { reasoningEffort: 'high' },
    args: ['--no-server'],
  });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    reasoning_effort: 'high',
    max_tokens: 4096,
  });
  expect(events.filter((event) => event.type === 'warning')).toHaveLength(0);
}, 20_000);
