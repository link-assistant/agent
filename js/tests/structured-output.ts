import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decode, decodeLine, encode } from 'lino-objects-codec';
import { readOutputSchema } from '../src/cli/output-schema';
import { structuredOutputStep } from '../src/session/structured-output';

const model = 'schema-test';
const schema = {
  type: 'object',
  properties: { verdict: { type: 'string', enum: ['yes', 'no'] } },
  required: ['verdict'],
  additionalProperties: false,
};
const verdict = { verdict: 'yes' };

function replyText(content: string, finish = 'stop') {
  return streamReply({ content }, finish);
}

function replyTool(name: string, args: string) {
  return streamReply(
    {
      tool_calls: [
        {
          index: 0,
          id: `call_${name}`,
          type: 'function',
          function: { name, arguments: args },
        },
      ],
    },
    'tool_calls'
  );
}

function streamReply(
  delta: Record<string, unknown> | Record<string, unknown>[],
  finish: string
) {
  const chunks = Array.isArray(delta) ? delta : [delta];
  return new Response(
    [
      ...chunks.map((chunk, i) => [
        i === 0 ? { role: 'assistant', ...chunk } : chunk,
        null,
      ]),
      [{}, finish],
    ]
      .map(
        ([delta, finish_reason]) =>
          `data: ${JSON.stringify({
            id: 'mock',
            object: 'chat.completion.chunk',
            created: 0,
            model,
            choices: [{ index: 0, delta, finish_reason }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          })}\n\n`
      )
      .join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } }
  );
}

async function runGateway({
  args = ['--json-schema', JSON.stringify(schema)],
  responses,
  native = false,
  tools = true,
  continued = false,
  stdin,
  serverMode = false,
  schemaFile,
}: {
  args?: string[];
  responses: Array<Response | ((url: URL) => Response)>;
  native?: boolean;
  tools?: boolean;
  continued?: boolean;
  stdin?: string;
  serverMode?: boolean;
  schemaFile?: string;
}) {
  const directory = await mkdtemp(join(tmpdir(), 'agent-structured-output-'));
  const requests: Record<string, any>[] = [];
  const linked = args.includes('--conversation-history-as-a-file-link');
  const snapshots: string[] = [];
  let transcript: URL | undefined;
  function historyURL() {
    const url = requests
      .at(-1)
      ?.messages?.[0]?.content?.match(/file:\/\/[^\s]+/)?.[0];
    return url && new URL(url);
  }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (!request.url.endsWith('/v1/chat/completions'))
        return new Response(null, { status: 404 });
      requests.push((await request.json()) as Record<string, any>);
      if (linked && historyURL()) {
        transcript = historyURL();
        snapshots.push(await readFile(transcript!, 'utf8'));
      }
      const response = responses[requests.length - 1];
      if (typeof response === 'function') return response(historyURL());
      return response ?? new Response('Unexpected request', { status: 400 });
    },
  });
  try {
    if (schemaFile)
      await Bun.write(join(directory, 'verdict.schema'), schemaFile);
    await Bun.write(join(directory, 'link-assistant-agent', 'version'), '9');
    await Bun.write(
      join(directory, 'link-assistant-agent', 'models.json'),
      JSON.stringify({
        opencode: { id: 'opencode', name: 'OpenCode', env: [], models: {} },
      })
    );
    const proc = Bun.spawn({
      cmd: [
        process.execPath,
        join(import.meta.dir, '../src/index.js'),
        ...args,
        '--model',
        `schema-gateway/${model}`,
        ...(args[0] === 'run' ? [] : ['--compact-json']),
        ...(linked ? [] : ['--no-summarize-session']),
        '--no-generate-title',
        '--no-retry-on-rate-limits',
        ...(serverMode ? [] : ['--no-server']),
        ...(continued || stdin
          ? ['--no-auto-merge-queued-messages']
          : args[0] === 'run'
            ? []
            : ['--prompt', 'Give a verdict']),
      ],
      cwd: directory,
      stdin: stdin
        ? new TextEncoder().encode(stdin)
        : continued
          ? new TextEncoder().encode('Give a verdict\nGive another verdict\n')
          : 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        ...process.env,
        XDG_CACHE_HOME: directory,
        XDG_CONFIG_HOME: directory,
        XDG_DATA_HOME: directory,
        XDG_STATE_HOME: directory,
        LINK_ASSISTANT_AGENT_CONFIG_CONTENT: JSON.stringify({
          provider: {
            'schema-gateway': {
              npm: '@ai-sdk/openai-compatible',
              options: {
                baseURL: `http://127.0.0.1:${server.port}/v1`,
                apiKey: 'mock-token',
              },
              models: {
                'summary-test': {
                  name: 'summary-test',
                  limit: { context: 128000, output: 4096 },
                },
                [model]: {
                  name: model,
                  reasoning: true,
                  tool_call: tools,
                  structured_output: native,
                  limit: { context: 128000, output: 4096 },
                },
              },
            },
          },
        }),
      },
      timeout: 15_000,
      killSignal: 'SIGKILL',
    });
    const [stdout, stderr, status] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const parse = (data: string) =>
      data
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line));
    const events = parse(stdout);
    return {
      status,
      snapshots,
      history: transcript ? await readFile(transcript, 'utf8') : undefined,
      stdout,
      events,
      stderr,
      context: `${stdout}\n${stderr}`,
      results: events.filter((event) => event.type === 'structured_output'),
      requests,
    };
  } finally {
    await server.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
}

test('sends an inline schema as native response_format and emits one validated event before idle', async () => {
  const run = await runGateway({
    native: true,
    tools: false,
    responses: [replyText(JSON.stringify(verdict))],
  });
  expect(run.status, run.context).toBe(0);
  expect(run.requests).toHaveLength(1);
  expect(run.requests[0].response_format).toMatchObject({
    type: 'json_schema',
    json_schema: { schema },
  });
  expect(run.results).toHaveLength(1);
  expect(run.results[0].output).toEqual(verdict);
  expect(run.events.indexOf(run.results[0])).toBeLessThan(
    run.events.findIndex((event) => event.type === 'session_idle')
  );
});

test('runs ordinary tools before forcing the output tool using a schema file over HTTP', async () => {
  const run = await runGateway({
    args: ['--json-schema', 'verdict.schema'],
    schemaFile: JSON.stringify(schema),
    serverMode: true,
    responses: [
      replyTool('todoread', '{}'),
      replyText('Evidence reviewed'),
      replyTool('structured_output', JSON.stringify(verdict)),
    ],
  });
  expect(run.status, run.context).toBe(0);
  expect(run.requests).toHaveLength(3);
  expect(
    run.requests[0].tools.some((tool: any) => tool.function.name === 'todoread')
  ).toBe(true);
  expect(
    run.requests[1].messages.some((message: any) => message.role === 'tool')
  ).toBe(true);
  expect(
    run.requests[2].messages.some((message: any) => message.role === 'tool')
  ).toBe(true);
  expect(run.requests[2].response_format).toBeUndefined();
  expect(run.requests[2].tools).toEqual([
    expect.objectContaining({
      type: 'function',
      function: expect.objectContaining({
        name: 'structured_output',
        parameters: schema,
      }),
    }),
  ]);
  expect(run.requests[2].tool_choice).toEqual({
    type: 'function',
    function: { name: 'structured_output' },
  });
  expect(run.results.map((event) => event.output)).toEqual([verdict]);
});

test('preserves completion settings when native schema formatting falls back to a tool', async () => {
  const run = await runGateway({
    args: [
      '--json-schema',
      JSON.stringify(schema),
      '--reasoning-effort',
      'medium',
      '--max-output-tokens',
      '256',
    ],
    native: true,
    responses: [
      replyText('Draft answer'),
      Response.json(
        { error: { message: 'response_format json_schema is not supported' } },
        { status: 400 }
      ),
      replyTool('structured_output', JSON.stringify(verdict)),
    ],
  });
  expect(run.status, run.context).toBe(0);
  expect(run.requests).toHaveLength(3);
  for (const request of run.requests) {
    expect(request).toMatchObject({
      reasoning_effort: 'medium',
      max_tokens: 256,
    });
  }
  expect(run.requests[1].response_format.type).toBe('json_schema');
  expect(run.requests[2].tool_choice.function.name).toBe('structured_output');
  expect(run.results.map((event) => event.output)).toEqual([verdict]);
});

test('rejects invalid native output and incomplete final responses', async () => {
  for (const response of [
    replyText('{"verdict":"maybe"}'),
    replyText(JSON.stringify(verdict), 'length'),
  ]) {
    const run = await runGateway({
      native: true,
      tools: false,
      responses: [response],
    });
    expect(run.status, run.context).toBe(1);
    expect(run.stderr).toContain('StructuredOutputError');
    expect(run.results).toBeEmpty();
    expect(run.events.filter((event) => event.type === 'text')).toBeEmpty();
  }
});

test('rejects missing and invalid forced output tool arguments', async () => {
  for (const response of [
    replyText(JSON.stringify(verdict)),
    replyTool('structured_output', '{"verdict":"maybe"}'),
  ]) {
    const run = await runGateway({
      responses: [replyText('Draft answer'), response],
    });
    expect(run.status, run.context).toBe(1);
    expect(run.stderr).toContain('StructuredOutputError');
    expect(run.results).toBeEmpty();
  }
});

test('validates a Links Notation schema and emits equivalent LiNo for every continuous Claude turn', async () => {
  const run = await runGateway({
    args: [
      '--lino-schema',
      'verdict.schema',
      '--json-standard',
      'claude',
      '--reasoning-effort',
      'low',
      '--max-output-tokens',
      '128',
    ],
    schemaFile: encode({ obj: schema }),
    native: true,
    tools: false,
    continued: true,
    serverMode: true,
    responses: [
      replyText(JSON.stringify(verdict)),
      replyText('{"verdict":"no"}'),
    ],
  });
  expect(run.status, run.context).toBe(0);
  expect(run.requests).toHaveLength(2);
  for (const request of run.requests) {
    expect(request).toMatchObject({ reasoning_effort: 'low', max_tokens: 128 });
  }
  expect(run.results.map((event) => event.output)).toEqual([
    verdict,
    { verdict: 'no' },
  ]);
  expect(run.requests[1].messages).toContainEqual({
    role: 'assistant',
    content: '{"verdict":"yes"}',
  });
  for (const event of run.results) {
    expect(event.session_id).toMatch(/^ses_/);
    expect(decode({ notation: event.lino })).toEqual(event.output);
  }
});

test('fails an invalid schema before contacting the provider', async () => {
  const run = await runGateway({
    args: ['--json-schema', '{"type":"imaginary"}'],
    responses: [],
  });
  expect(run.status, run.context).toBe(1);
  expect(run.stderr).toContain('Invalid --json-schema');
  expect(run.requests).toHaveLength(0);
  expect(run.results).toBeEmpty();
  await expect(readOutputSchema('{}', '()')).rejects.toThrow('Use either');
});

test('reads inline Links Notation object and boolean schemas', async () => {
  await expect(
    readOutputSchema(undefined, encode({ obj: schema }))
  ).resolves.toEqual({ format: 'lino', schema });
  await expect(readOutputSchema(undefined, 'true')).resolves.toEqual({
    format: 'lino',
    schema: true,
  });
});

test('wraps non-object results while still validating local references and formats', () => {
  const step = structuredOutputStep(
    {
      format: 'json',
      schema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'array',
        items: { $ref: '#/$defs/tag' },
        $defs: { tag: { type: 'string', format: 'email' } },
      },
    },
    'native'
  );
  expect(
    step.read({
      text: '{"value":["agent@example.com"]}',
      finishReason: 'stop',
      toolCalls: [],
    }).output
  ).toEqual(['agent@example.com']);
  expect(() =>
    step.read({
      text: '{"value":["invalid"]}',
      finishReason: 'stop',
      toolCalls: [],
    })
  ).toThrow();
});

for (const format of ['json', 'lino', 'stream-json']) {
  test(`streams completed OpenAI-compatible reasoning separately from text in ${format} (#356)`, async () => {
    const reasoning = 'Check (a: b)\nthen "verify" ✓';
    const run = await runGateway({
      args:
        format === 'json'
          ? ['run', '--format', format, 'Give a verdict']
          : ['--output-format', format],
      serverMode: format === 'lino',
      continued: format === 'lino',
      responses: ['first', 'second'].map((content) =>
        streamReply(
          [
            { reasoning_content: 'Check (a: b)\n' },
            { reasoning_content: 'then "verify" ✓' },
            { content },
          ],
          'stop'
        )
      ),
    });
    expect(run.status, run.context).toBe(0);
    expect(run.requests.length, run.context).toBe(format === 'lino' ? 2 : 1);
    const events = run.stdout
      .trim()
      .split(/\r?\n/)
      .map((notation) =>
        format === 'lino' ? decodeLine({ notation }) : JSON.parse(notation)
      );
    expect(events.every((event) => typeof event.type === 'string')).toBe(true);
    if (format === 'stream-json') {
      expect(
        events
          .filter((event) => event.type === 'message')
          .map((event) => event.content)
      ).toEqual([
        [{ type: 'thinking', thinking: reasoning }],
        [{ type: 'text', text: 'first' }],
      ]);
      return;
    }
    const answers = format === 'lino' ? ['first', 'second'] : ['first'];
    expect(
      events
        .filter((event) =>
          ['step_start', 'reasoning', 'text', 'step_finish'].includes(
            event.type
          )
        )
        .map((event) => event.type)
    ).toEqual(
      answers.flatMap(() => ['step_start', 'reasoning', 'text', 'step_finish'])
    );
    const thoughts = events.filter((event) => event.type === 'reasoning');
    for (const event of thoughts) {
      expect(event).toMatchObject({
        sessionID: expect.stringMatching(/^ses_/),
        timestamp: expect.any(Number),
        part: {
          type: 'reasoning',
          sessionID: event.sessionID,
          text: reasoning,
          time: { start: expect.any(Number), end: expect.any(Number) },
        },
      });
    }
    expect(
      events
        .filter((event) => event.type === 'text')
        .map((event) => event.part.text)
    ).toEqual(answers);
  }, 30000);
}

test('run --format json keeps session resume errors on one line (#356)', async () => {
  const run = await runGateway({
    args: ['run', '--format', 'json', '--resume', 'ses_invalid356', 'Hello'],
    responses: [],
  });
  expect(run.status, run.context).toBe(1);
  const errors = run.stderr.trim().split(/\r?\n/);
  expect(errors).toHaveLength(1);
  expect(JSON.parse(errors[0])).toMatchObject({
    type: 'error',
    errorType: 'SessionNotFound',
  });
}, 30000);

test('headless Pi tools reach the provider and recover from a failed read in a single Codex turn', async () => {
  const run = await runGateway({
    args: ['--protocol', 'unified-codex', '--tool-preset', 'pi'],
    responses: [
      replyTool('read', '{"path":"missing.txt"}'),
      replyText('Recovered'),
    ],
  });
  expect(run.status, run.context).toBe(0);
  const first = run.requests[0];
  expect(first.tools.map((t) => t.function.name).sort()).toEqual([
    'bash',
    'edit',
    'read',
    'write',
  ]);
  expect(first.messages[0]).toEqual({
    role: 'system',
    content:
      'Complete the user task using the available tools. Verify changes and report the result concisely.',
  });
  expect(run.requests).toHaveLength(2);
  expect(run.events.filter((e) => e.type === 'turn.completed')).toHaveLength(1);
  const events = run.events.map((e) => e.agent ?? e);
  expect(
    events.find((e) => e.type === 'tool_use' && e.part.state.status === 'error')
      .part.tool
  ).toBe('read');
  expect(
    events
      .filter((e) => e.type === 'tool_delta')
      .map((e) => e.delta)
      .join('')
  ).toBe('{"path":"missing.txt"}');
  expect(events.find((e) => e.type === 'text').part.text).toBe('Recovered');
}, 20000);

test('read-only Codex tools and an explicit system override work with a Pi projection', async () => {
  const run = await runGateway({
    args: [
      '--protocol',
      'unified-pi',
      '--tool-preset',
      'codex',
      '--read-only',
      '--system-message',
      'Focus.',
      '--append-system-message',
      'Verify.',
    ],
    responses: [
      streamReply(
        [{ reasoning_content: 'Think' }, { content: 'Done' }],
        'stop'
      ),
    ],
  });
  expect(run.status, run.context).toBe(0);
  const first = run.requests[0];
  expect(first.tools.map((t) => t.function.name).sort()).toEqual([
    'update_plan',
    'view_image',
    'web_search',
  ]);
  expect(first.messages[0]).toEqual({
    role: 'system',
    content: 'Focus.\nVerify.',
  });
  expect(run.events.filter((e) => e.agent?.type === 'reasoning')).toHaveLength(
    1
  );
  expect(run.events.at(-1).messages.at(-1).content).toEqual([
    { type: 'thinking', thinking: 'Think' },
    { type: 'text', text: 'Done' },
  ]);
}, 20000);

test('unified prompt parts deliver text data URLs and per-frame options to the model', async () => {
  const run = await runGateway({
    args: ['--protocol', 'unified-codex'],
    stdin: JSON.stringify({
      method: 'turn/start',
      params: {
        input: [
          { type: 'text', text: 'Check inputs' },
          {
            type: 'file',
            mime: 'text/plain',
            url: 'data:text/plain;base64,Zmlyc3Q=',
          },
          {
            type: 'file',
            mime: 'text/plain',
            url: 'data:text/plain,next%20line',
          },
        ],
        agentOptions: { system: 'short', tools: { bash: false } },
      },
    }),
    responses: [replyText('ok')],
  });
  expect(run.status, run.context).toBe(0);
  const request = run.requests[0];
  const contents = JSON.stringify(request.messages);
  expect(contents).toContain('first');
  expect(contents).toContain('next line');
  expect(contents).toContain('short');
  expect(request.tools.some((tool: any) => tool.function.name === 'bash')).toBe(
    false
  );
});

const linkHistory = '--conversation-history-as-a-file-link';
test('file history rolls the actual HTTP prompt while preserving the full default JSONL including the last reply', async () => {
  const run = await runGateway({
    serverMode: true,
    args: [
      linkHistory,
      '--conversation-history-context-percent',
      '0.01',
      '--system-message',
      'Stay focused.',
    ],
    continued: true,
    responses: [replyText('first answer'), replyText('second answer')],
  });
  expect(run.status, run.context).toBe(0);
  expect(run.requests).toHaveLength(2);
  const [first, second] = run.requests.map((r) => r.messages);
  expect(first[0].role).toBe('system');
  expect(first[0].content).toContain('file://');
  expect(first[0].content).toContain('.unified-opencode.jsonl');
  expect(first[0].content).toContain('Stay focused.');
  expect(second[0]).toEqual(first[0]);
  expect(second.slice(1)).toEqual([
    { role: 'user', content: 'Give another verdict' },
  ]);
  const texts = (file: string) =>
    file
      .trimEnd()
      .split('\n')
      .map(
        (line) => JSON.parse(line).parts.find((p) => p.type === 'text').text
      );
  expect(texts(run.snapshots[0])).toEqual(['Give a verdict']);
  expect(texts(run.snapshots[1])).toEqual([
    'Give a verdict',
    'first answer',
    'Give another verdict',
  ]);
  expect(texts(run.history!)).toEqual([
    'Give a verdict',
    'first answer',
    'Give another verdict',
    'second answer',
  ]);
}, 30000);

test('reset preserves an exact prefix between resets and projects Codex independently of Pi stdin', async () => {
  const run = await runGateway({
    args: [
      linkHistory,
      '--protocol',
      'pi',
      '--conversation-history-mode',
      'reset',
      '--conversation-history-max-messages',
      '4',
      '--conversation-history-format',
      'json',
      '--conversation-history-standard',
      'codex',
      '--prompt-preset',
      'empty',
    ],
    stdin: ['one', 'two', 'three', 'four']
      .map((message) => JSON.stringify({ type: 'prompt', message }) + '\n')
      .join(''),
    responses: ['A', 'B', 'C', 'D'].map((text) => replyText(text)),
  });
  expect(run.status, run.context).toBe(0);
  expect(run.requests).toHaveLength(4);
  const [one, two, three, four] = run.requests.map((r) => r.messages);
  expect(two.slice(0, one.length)).toEqual(one);
  expect(three).toEqual([one[0], { role: 'user', content: 'three' }]);
  expect(four.slice(0, three.length)).toEqual(three);
  expect(
    JSON.parse(run.history!).map((r) => r.payload.content[0].text)
  ).toEqual(['one', 'A', 'two', 'B', 'three', 'C', 'four', 'D']);
}, 30000);

test('file history keeps a complete call/result pair across tool steps and writes Pi Links Notation', async () => {
  const run = await runGateway({
    args: [
      linkHistory,
      '--conversation-history-max-messages',
      '1',
      '--conversation-history-format',
      'lino',
      '--conversation-history-standard',
      'pi',
      '--tool-preset',
      'pi',
    ],
    responses: [
      replyTool('read', '{"path":"missing.txt"}'),
      replyText('Recovered'),
    ],
  });
  expect(run.status, run.context).toBe(0);
  expect(run.requests).toHaveLength(2);
  const [call, result] = run.requests[1].messages.slice(-2);
  expect(call.tool_calls[0].id).toBe(result.tool_call_id);
  const rows = run
    .history!.trimEnd()
    .split('\n')
    .map((notation) => decodeLine({ notation }));
  expect(rows.map((r) => r.message?.role ?? r.type)).toEqual([
    'session',
    'user',
    'assistant',
    'toolResult',
    'assistant',
  ]);
  expect(rows[3].message.isError).toBe(true);
}, 30000);

test('file history reports provider overflow without requesting a compaction', async () => {
  const run = await runGateway({
    args: [linkHistory],
    responses: [
      Response.json(
        {
          error: {
            message: 'maximum context length is 100 tokens',
            code: 'context_length_exceeded',
          },
        },
        { status: 400 }
      ),
    ],
  });
  expect(run.status, run.context).toBe(1);
  expect(run.requests).toHaveLength(1);
  expect(run.history).toContain('ContextOverflowError');
}, 30000);

test('the read tool can retrieve a request evicted from the live window', async () => {
  const run = await runGateway({
    args: [
      linkHistory,
      '--conversation-history-max-messages',
      '1',
      '--conversation-history-format',
      'json',
    ],
    stdin: 'Remember the word kumquat\nWhat was the word?\n',
    responses: [
      replyText('OK'),
      (url) =>
        replyTool('read', JSON.stringify({ filePath: fileURLToPath(url) })),
      replyText('kumquat'),
    ],
  });
  expect(run.status, run.context).toBe(0);
  expect(JSON.stringify(run.requests[1].messages)).not.toContain('kumquat');
  const result = run.requests[2].messages.at(-1);
  expect(result.role).toBe('tool');
  expect(result.content).toContain('Remember the word kumquat');
}, 30000);

const saveCheckpoints = '--save-compaction-checkpoints';
const runningSummary = '--conversation-summary';
const autoCompact = '--auto-compaction';
const same = ['--compaction-models', '(same)'];

function overviewReply(content: string) {
  return Response.json({
    id: 'overview',
    object: 'chat.completion',
    created: 0,
    model,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
}

function contextError() {
  return Response.json(
    {
      error: {
        message: 'maximum context length is 100 tokens',
        code: 'context_length_exceeded',
      },
    },
    { status: 400 }
  );
}

test('linked auto-compaction saves two checkpoints, updates only at boundaries and reads an older checkpoint', async () => {
  const run = await runGateway({
    args: [
      linkHistory,
      autoCompact,
      saveCheckpoints,
      runningSummary,
      '--conversation-history-max-messages',
      '3',
      '--system-message',
      'Stay focused.',
      '--compaction-models',
      '(schema-gateway/summary-test same)',
    ],
    stdin: 'one\ntwo\nthree\nfour\nfive\n',
    responses: [
      replyText('original answer'),
      replyText('second'),
      replyText('checkpoint alpha'),
      overviewReply('overview A'),
      replyText('third'),
      replyText('fourth'),
      replyText('checkpoint beta'),
      overviewReply('overview B'),
      (url) =>
        replyTool(
          'read',
          JSON.stringify({
            filePath: fileURLToPath(url).replace(
              '.unified-opencode.jsonl',
              '.checkpoints.jsonl'
            ),
            offset: 0,
            limit: 1,
          })
        ),
      replyText('retrieved'),
    ],
  });
  expect(run.status, run.context).toBe(0);
  expect(run.requests.map((r) => r.model)).toEqual([
    model,
    model,
    'summary-test',
    'summary-test',
    model,
    model,
    'summary-test',
    'summary-test',
    model,
    model,
  ]);
  const bodies = run.requests.map((r) => JSON.stringify(r.messages));
  expect(bodies[2]).toContain('original answer');
  expect(bodies[2]).not.toContain('three');
  expect(run.requests[4].messages.at(-1).content).toBe('three');
  expect(bodies[3]).toContain('checkpoint alpha');
  expect(bodies[4]).toContain('Stay focused.');
  expect(bodies[4]).toContain('overview A');
  expect(bodies[4]).toContain('checkpoint alpha');
  expect(bodies[4]).not.toContain('original answer');
  expect(bodies[5]).toContain('overview A');
  expect(bodies[7]).toContain('overview A');
  expect(bodies[7]).toContain('checkpoint beta');
  expect(bodies[7]).not.toContain('original answer');
  expect(bodies[8]).toContain('overview B');
  expect(bodies[8]).toContain('.checkpoints.jsonl');
  expect(bodies[8]).not.toContain('checkpoint alpha');
  const result = run.requests[9].messages.at(-1);
  expect(result.role).toBe('tool');
  expect(result.content).toContain('checkpoint alpha');
  expect(result.content).not.toContain('checkpoint beta');
  const rows = run
    .history!.trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  expect(
    rows.filter((r) => r.info.checkpoint).map((r) => r.info.conversationSummary)
  ).toEqual(['overview A', 'overview B']);
  expect(run.history).toContain('original answer');
  expect(run.history).toContain('retrieved');
}, 30000);

test('linked reset can compact before dropping a turn without opting into either saved feature', async () => {
  const run = await runGateway({
    serverMode: true,
    args: [
      linkHistory,
      autoCompact,
      ...same,
      '--conversation-history-mode',
      'reset',
      '--conversation-history-max-messages',
      '1',
    ],
    continued: true,
    responses: [
      replyText('first'),
      replyText('short recap'),
      replyText('done'),
    ],
  });
  expect(run.status, run.context).toBe(0);
  expect(run.requests).toHaveLength(3);
  expect(JSON.stringify(run.requests[2].messages)).toContain('short recap');
  expect(run.history).not.toContain('"checkpoint":');
  expect(run.history).not.toContain('conversationSummary');
}, 30000);

test('default overflow recovery adds no history link, checkpoint index or overview request', async () => {
  const run = await runGateway({
    args: same,
    responses: [contextError(), replyText('ordinary recap'), replyText('done')],
  });
  expect(run.status, run.context).toBe(0);
  expect(run.requests).toHaveLength(3);
  const prompt = JSON.stringify(run.requests[2].messages);
  expect(prompt).toContain('ordinary recap');
  expect(prompt).not.toContain('file://');
  expect(prompt).not.toContain('.checkpoints.jsonl');
  expect(prompt).not.toContain('Conversation summary through');
}, 30000);

test('provider overflow generates a running summary without requiring a transcript or checkpoint index', async () => {
  const run = await runGateway({
    args: [runningSummary, ...same],
    responses: [
      contextError(),
      replyText('checkpoint only'),
      overviewReply('running state'),
      replyText('done'),
    ],
  });
  expect(run.status, run.context).toBe(0);
  expect(run.requests).toHaveLength(4);
  const prompt = JSON.stringify(run.requests[3].messages);
  expect(prompt).toContain('running state');
  expect(prompt).not.toContain('.checkpoints.jsonl');
  expect(prompt).not.toContain('file://');
}, 30000);

test('checkpoint recall works without a transcript or running summary', async () => {
  const run = await runGateway({
    args: [saveCheckpoints, ...same],
    responses: [
      contextError(),
      replyText('first checkpoint'),
      replyText('done'),
    ],
  });
  expect(run.status, run.context).toBe(0);
  expect(run.requests).toHaveLength(3);
  expect(run.requests[2].messages[0].content).toContain('.checkpoints.jsonl');
  expect(run.requests[2].messages[0].content).not.toContain(
    'Full conversation history'
  );
}, 30000);

test('disabling auto-compaction does not implicitly enable it for either summary option', async () => {
  const run = await runGateway({
    args: ['--no-auto-compaction', saveCheckpoints, runningSummary, ...same],
    responses: [contextError()],
  });
  expect(run.status, run.context).toBe(1);
  expect(run.requests).toHaveLength(1);
}, 30000);

test('failed linked compaction does not advance the index or running summary', async () => {
  const run = await runGateway({
    args: [linkHistory, autoCompact, saveCheckpoints, runningSummary, ...same],
    responses: [contextError(), contextError()],
  });
  expect(run.status, run.context).toBe(1);
  expect(run.requests).toHaveLength(2);
  expect(run.history).toContain('Conversation history too large to compact');
  expect(run.history).not.toContain('"checkpoint":');
  expect(run.history).not.toContain('conversationSummary');
}, 30000);

test('a failed overview refresh keeps the previous summary and the new checkpoint', async () => {
  const run = await runGateway({
    args: [
      linkHistory,
      autoCompact,
      runningSummary,
      saveCheckpoints,
      ...same,
      '--conversation-history-max-messages',
      '1',
    ],
    stdin: 'one\ntwo\nthree\n',
    responses: [
      replyText('first'),
      replyText('first recap'),
      overviewReply('previous state'),
      replyText('second'),
      replyText('second recap'),
      contextError(),
      replyText('finished'),
    ],
  });
  expect(run.status, run.context).toBe(0);
  expect(run.requests).toHaveLength(7);
  const prompt = JSON.stringify(run.requests.at(-1)!.messages);
  expect(prompt).toContain('previous state');
  expect(prompt).toContain('second recap');
  expect(run.history!.match(/"checkpoint":true/g)).toHaveLength(2);
  expect(run.history!.match(/"conversationSummary":/g)).toHaveLength(1);
}, 30000);

test('an incomplete compaction cannot become a checkpoint or generate an overview', async () => {
  const run = await runGateway({
    args: [linkHistory, autoCompact, runningSummary, saveCheckpoints, ...same],
    responses: [contextError(), replyText('unfinished', 'length')],
  });
  expect(run.status, run.context).toBe(1);
  expect(run.requests).toHaveLength(2);
  expect(run.history).toContain(
    'Compaction did not produce a complete checkpoint summary'
  );
  expect(run.history).not.toContain('"checkpoint":');
}, 30000);
