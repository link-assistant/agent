import { expect, test } from 'bun:test';
import { encodeLine, decodeLine } from 'lino-objects-codec';
import { parseProtocolInput } from '../src/json-standard/input';
import { createProtocolHandler } from '../src/json-standard/protocol';

async function run(protocol: string, input: string, ...flags: string[]) {
  const proc = Bun.spawn(
    [
      process.execPath,
      'src/index.js',
      '--dry-run',
      '--protocol',
      protocol,
      ...flags,
    ],
    {
      cwd: import.meta.dir + '/..',
      stdin: new Blob([input]),
      stdout: 'pipe',
      stderr: 'pipe',
    }
  );
  const [code, out, err] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const frames = out
    .trimEnd()
    .split('\n')
    .map((line) =>
      flags.includes('lino') ? decodeLine({ notation: line }) : JSON.parse(line)
    );
  return { code, frames, err };
}
const lines = (...frames: unknown[]) =>
  frames.map((frame) => JSON.stringify(frame)).join('\n');

test('OpenCode accepts structured parts and emits only native parts through EOF', async () => {
  const { code, frames, err } = await run(
    'opencode',
    lines(
      { parts: [{ type: 'text', text: 'one' }] },
      { parts: [{ type: 'text', text: 'two' }] }
    )
  );
  expect({ code, err }).toEqual({ code: 0, err: '' });
  expect(frames.map((f) => f.type)).toEqual([
    'step_start',
    'text',
    'step_finish',
    'step_start',
    'text',
    'step_finish',
  ]);
  expect(
    frames.filter((f) => f.type === 'text').map((f) => f.part.text)
  ).toEqual(['one', 'two']);
  expect(new Set(frames.map((f) => f.sessionID)).size).toBe(1);
}, 15000);
test('Codex HTTP transport keeps one thread and streams items before each turn ends', async () => {
  const { code, frames, err } = await run(
    'codex',
    lines(
      {
        method: 'turn/start',
        params: { input: [{ type: 'text', text: 'hello' }] },
      },
      { input: 'world' }
    ),
    '--server',
    '--tool-preset',
    'codex'
  );
  expect({ code, err }).toEqual({ code: 0, err: '' });
  expect(frames.map((f) => f.type)).toEqual([
    'thread.started',
    ...Array(2)
      .fill([
        'turn.started',
        'item.started',
        'item.completed',
        'turn.completed',
      ])
      .flat(),
  ]);
  expect(
    frames.filter((f) => f.type === 'item.completed').map((f) => f.item.text)
  ).toEqual(['hello', 'world']);
}, 15000);
test('Pi RPC responds to ids and streams user and assistant lifecycles', async () => {
  const { code, frames, err } = await run(
    'pi',
    lines(
      { type: 'prompt', id: 'q', message: 'hello' },
      { type: 'follow_up', message: 'again' }
    ),
    '--tool-preset',
    'pi'
  );
  expect({ code, err }).toEqual({ code: 0, err: '' });
  expect(frames[0]).toMatchObject({
    id: 'q',
    type: 'response',
    command: 'prompt',
    success: true,
    data: { disposition: 'started' },
  });
  expect(
    frames
      .filter(
        (f) =>
          f.type === 'message_update' &&
          f.assistantMessageEvent.type === 'text_delta'
      )
      .map((f) => f.assistantMessageEvent.delta)
  ).toEqual(['hello', 'again']);
  expect(
    frames
      .filter((f) => f.type === 'agent_end')
      .map((f) => f.messages.map((m) => m.role))
  ).toEqual([['user', 'assistant', 'user', 'assistant']]);
}, 15000);
for (const base of ['opencode', 'codex', 'pi']) {
  test(
    'unified-' +
      base +
      ' carries input extensions and deltas through Links Notation',
    async () => {
      const obj = {
        message: '🪐 "hello"\nnext',
        tools: { read: false },
        extension: { values: [true, 4, 'a'] },
      };
      const { code, frames, err } = await run(
        'unified-' + base,
        encodeLine({ obj }),
        '--wire-format',
        'lino'
      );
      expect({ code, err }).toEqual({ code: 0, err: '' });
      expect(frames.find((f) => f.type === 'input').parsed).toEqual(obj);
      const events = frames.map((f) => f.agent ?? f);
      expect(
        events
          .filter((f) => f.type === 'text_delta')
          .map((f) => f.delta)
          .join('')
      ).toBe(obj.message);
      expect(events.at(-1).type).toBe('session_idle');
    },
    15000
  );
}
test('bad input is reported and the next frame still runs', async () => {
  const { code, frames, err } = await run('unified', '{bad\n{"text":"valid"}');
  expect(code).toBe(1);
  expect(JSON.parse(err).errorType).toBe('ValidationError');
  expect(frames.find((f) => f.type === 'text').part.text).toBe('valid');
}, 15000);
test('Codex input mappings preserve controls, local images and generation options', () => {
  const parsed = parseProtocolInput(
    JSON.stringify({
      method: 'turn/start',
      params: {
        input: [
          { type: 'text', text: 'hi' },
          { type: 'local_image', path: 'a b.png' },
        ],
        model: 'a/b',
        effort: 'low',
        outputSchema: { type: 'object' },
        agentOptions: {
          temperature: 0,
          system: 'compact',
          completion: { maxOutputTokens: 256 },
        },
      },
    })
  );
  expect(parsed.options).toMatchObject({
    model: { providerID: 'a', modelID: 'b' },
    completion: { reasoningEffort: 'low', maxOutputTokens: 256 },
    structuredOutput: { format: 'json', schema: { type: 'object' } },
    temperature: 0,
    system: 'compact',
  });
  expect(parsed.options.parts[1].url).toEndWith('/a%20b.png');
  expect(parseProtocolInput('{"method":"turn/interrupt"}').kind).toBe(
    'interrupt'
  );
  expect(
    parseProtocolInput(
      '{"type":"prompt","message":"hi","images":[{"data":"AA==","mimeType":"image/png"}]}'
    ).options.parts[1].url
  ).toBe('data:image/png;base64,AA==');
});
test('recoverable tool errors, multiple steps and terminal failures stay distinct', () => {
  const frames: any[] = [];
  const h = createProtocolHandler('codex', 's', (e) => frames.push(e));
  h.begin({});
  h.output({
    type: 'tool_use',
    part: {
      id: 't',
      tool: 'bash',
      state: {
        input: { command: 'false' },
        status: 'error',
        error: 'failed',
        metadata: { exit: 1 },
      },
    },
  });
  for (let i = 0; i < 2; i++)
    h.output({
      type: 'step_finish',
      part: {
        tokens: {
          input: 2,
          output: 4,
          reasoning: 2,
          cache: { write: 1, read: 3 },
        },
      },
    });
  h.finish();
  expect(frames[2].item).toMatchObject({
    type: 'command_execution',
    status: 'failed',
    exit_code: 1,
  });
  expect(frames[3]).toMatchObject({
    type: 'turn.completed',
    usage: {
      input_tokens: 12,
      output_tokens: 12,
      cached_input_tokens: 6,
      cache_write_input_tokens: 2,
      reasoning_output_tokens: 4,
    },
  });
  h.begin({});
  h.output({ type: 'error', message: 'lost' });
  h.finish();
  expect(frames.at(-1)).toEqual({
    type: 'turn.failed',
    error: { message: 'lost' },
  });
});

test('Pi streams incremental tool arguments and exactly one execution per call', () => {
  const frames: any[] = [];
  const h = createProtocolHandler('pi', 's', (e) => frames.push(e));
  h.begin({ model: { providerID: 'p', modelID: 'm' }, parts: [] });
  const part = {
    id: 't',
    callID: 'c',
    tool: 'read',
    state: { status: 'pending', input: {} },
  };
  h.output({ type: 'tool_use', part });
  h.output({ type: 'tool_delta', part, delta: '{"path":"a"}' });
  for (const status of ['running', 'running', 'completed'])
    h.output({
      type: 'tool_use',
      part: {
        ...part,
        state: { status, input: { path: 'a' }, metadata: { output: 'ok' } },
      },
    });
  h.finish();
  expect(
    frames
      .filter((f) => f.type === 'message_update')
      .map((f) => f.assistantMessageEvent.type)
  ).toEqual(['toolcall_start', 'toolcall_delta', 'toolcall_end']);
  expect(frames.filter((f) => f.type === 'tool_execution_start')).toHaveLength(
    1
  );
  expect(
    frames.findIndex(
      (f) => f.type === 'message_end' && f.message.role === 'assistant'
    )
  ).toBeLessThan(frames.findIndex((f) => f.type === 'tool_execution_start'));
  expect(frames.at(-1).messages.at(-1)).toMatchObject({
    role: 'toolResult',
    toolCallId: 'c',
    isError: false,
  });
});
test('Links Notation validation errors are single records on stderr', async () => {
  const { code, err } = await run(
    'unified',
    encodeLine({ obj: { unknown: 1 } }),
    '--wire-format',
    'lino'
  );
  expect(code).toBe(1);
  expect(decodeLine({ notation: err.trim() })).toMatchObject({
    type: 'error',
    errorType: 'ValidationError',
  });
}, 15000);

test('steering joins the active loop while follow-ups wait, and abort leaves stdin usable', async () => {
  const { frames } = await run(
    'pi',
    lines(
      { type: 'prompt', message: 'first' },
      { type: 'follow_up', message: 'last' },
      { type: 'steer', message: 'second' }
    ),
    '--no-server'
  );
  const ends = frames.filter((f) => f.type === 'agent_end');
  expect(
    ends.map((f) =>
      f.messages.filter((m) => m.role === 'user').map((m) => m.content[0].text)
    )
  ).toEqual([['first', 'second', 'last']]);
  expect(frames.filter((f) => f.type === 'turn_end')).toHaveLength(3);
  const interrupted = await run(
    'pi',
    lines(
      { type: 'prompt', message: 'first' },
      { type: 'abort', id: 'stop' },
      { type: 'prompt', message: 'second' }
    )
  );
  expect(interrupted.err).toBe('');
  expect(
    interrupted.frames.find((f) => f.type === 'agent_end').messages.at(-1)
  ).toMatchObject({
    stopReason: 'aborted',
    errorMessage: expect.stringContaining('Turn interrupted'),
  });
  expect(interrupted.frames.find((f) => f.id === 'stop').success).toBe(true);
  expect(
    interrupted.frames
      .filter((f) => f.type === 'agent_end')
      .at(-1)
      .messages.at(-1).content[0].text
  ).toBe('second');
}, 15000);
test('Pi clears pending requests and correlates validation errors by id', async () => {
  const { frames } = await run(
    'pi',
    lines(
      { type: 'prompt', id: 'bad', message: 42 },
      { type: 'prompt', message: 'first' },
      { type: 'steer', message: 'later' },
      { type: 'clear_queue', id: 'clear' }
    )
  );
  expect(frames.find((f) => f.id === 'bad')).toMatchObject({
    command: 'prompt',
    success: false,
  });
  expect(frames.find((f) => f.id === 'clear').data).toEqual({
    steering: ['later'],
    followUp: [],
  });
  expect(frames.filter((f) => f.type === 'agent_end')).toHaveLength(1);
}, 15000);

test('native MCP and Pi results preserve tool provenance, structured data and images', () => {
  const part = {
    id: 'p',
    callID: 'c',
    tool: 'my_server_tool_a',
    state: {
      status: 'completed',
      input: {},
      output: 'ok',
      metadata: { structuredContent: { count: 2 } },
      attachments: [{ mime: 'image/png', url: 'data:image/png;base64,AA==' }],
    },
  };
  const image = { type: 'image', data: 'AA==', mimeType: 'image/png' };
  for (const protocol of ['pi', 'codex']) {
    const frames: any[] = [];
    const handler = createProtocolHandler(
      protocol,
      's',
      (event) => frames.push(event),
      () => ({ server: 'my_server', tool: 'tool_a' })
    );
    handler.begin({ model: { providerID: 'p', modelID: 'm' }, parts: [] });
    handler.output({ type: 'tool_use', part });
    handler.finish();
    if (protocol === 'codex') {
      expect(
        frames.find((f) => f.type === 'item.completed').item
      ).toMatchObject({
        type: 'mcp_tool_call',
        server: 'my_server',
        tool: 'tool_a',
        result: {
          structured_content: { count: 2 },
          content: [{ type: 'text', text: 'ok' }, image],
        },
      });
    } else {
      expect(
        frames
          .find((f) => f.type === 'tool_execution_end')
          .result.content.at(-1)
      ).toEqual(image);
    }
  }
});

for (const protocol of ['opencode', 'codex', 'pi']) {
  test(
    protocol + ' flushes an answer while stdin is still open',
    async () => {
      const proc = Bun.spawn(
        [
          process.execPath,
          'src/index.js',
          '--dry-run',
          '--no-server',
          '--protocol',
          protocol,
          '--wire-format',
          'lino',
        ],
        {
          cwd: import.meta.dir + '/..',
          stdin: 'pipe',
          stdout: 'pipe',
          stderr: 'pipe',
        }
      );
      const stderr = new Response(proc.stderr).text();
      try {
        const send = async (message: string) => {
          proc.stdin.write(encodeLine({ obj: { message } }) + '\n');
          await proc.stdin.flush();
        };
        await send('one');
        const received: string[] = [];
        const decoder = new TextDecoder();
        let buffer = '';
        for await (const data of proc.stdout) {
          buffer += decoder.decode(data, { stream: true });
          const records = buffer.split('\n');
          buffer = records.pop()!;
          for (const line of records) {
            const frame: any = decodeLine({ notation: line });
            const answer =
              frame.type === 'text'
                ? frame.part.text
                : frame.type === 'item.completed'
                  ? frame.item.text
                  : frame.type === 'agent_end'
                    ? frame.messages.at(-1).content[0].text
                    : undefined;
            if (!answer) continue;
            received.push(answer);
            if (received.length === 1) {
              await send('two');
              await proc.stdin.end();
            }
          }
        }
        expect(await proc.exited).toBe(0);
        expect(await stderr).toBe('');
        expect(received).toEqual(['one', 'two']);
      } finally {
        if (proc.exitCode === null) proc.kill();
        await proc.exited;
      }
    },
    15000
  );
}
