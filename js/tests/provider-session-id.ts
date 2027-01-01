import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const model = 'session-test';
const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };

async function withGateway(
  providerID: string,
  sendSessionId: boolean | undefined,
  verify: (gateway: {
    requests: Headers[];
    directory: string;
    run: (messages: string[], args?: string[]) => Promise<string[]>;
  }) => Promise<void>
) {
  const directory = await mkdtemp(join(tmpdir(), 'agent-provider-session-'));
  const requests: Headers[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      if (
        request.method !== 'POST' ||
        new URL(request.url).pathname !== '/v1/chat/completions'
      ) {
        return new Response(null, { status: 404 });
      }
      requests.push(request.headers);
      const chunks = [
        { index: 0, delta: { role: 'assistant', content: 'Hello' } },
        { index: 0, delta: {}, finish_reason: 'stop' },
      ].map((choice) =>
        JSON.stringify({
          id: 'chatcmpl-test',
          object: 'chat.completion.chunk',
          created: 0,
          model,
          choices: [choice],
          usage,
        })
      );
      return new Response(
        chunks.map((chunk) => `data: ${chunk}\n\n`).join('') +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } }
      );
    },
  });

  async function run(messages: string[], args: string[] = []) {
    const input = messages.map((message) => JSON.stringify({ message }));
    const proc = Bun.spawn({
      cmd: [
        process.execPath,
        '--preload',
        join(import.meta.dir, 'fixtures/mock-token-count.ts'),
        join(import.meta.dir, '../src/index.js'),
        '--model',
        `${providerID}/${model}`,
        '--no-server',
        '--no-interactive',
        '--no-auto-merge-queued-messages',
        '--no-summarize-session',
        '--no-generate-title',
        '--no-retry-on-rate-limits',
        '--compact-json',
        ...args,
      ],
      cwd: directory,
      stdin: new TextEncoder().encode(`${input.join('\n')}\n`),
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        ...process.env,
        MODELS_DEV_API_JSON: join(
          import.meta.dir,
          'fixtures/empty-catalogue.json'
        ),
        XDG_CACHE_HOME: join(directory, 'cache'),
        XDG_CONFIG_HOME: join(directory, 'config'),
        XDG_STATE_HOME: join(directory, 'state'),
        XDG_DATA_HOME: directory,
        LINK_ASSISTANT_AGENT_CONFIG_CONTENT: JSON.stringify({
          provider: {
            [providerID]: {
              npm: '@ai-sdk/openai-compatible',
              name: 'Session test gateway',
              options: {
                baseURL: `http://127.0.0.1:${server.port}/v1`,
                apiKey: 'local-test-token',
                headers: { 'x-gateway-test': 'configured' },
                sendSessionId,
              },
              models: {
                [model]: {
                  name: model,
                  limit: { context: 128000, output: 4096 },
                },
              },
            },
          },
        }),
      },
      killSignal: 'SIGKILL',
      timeout: 15_000,
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exitCode, `${stdout}\n${stderr}`).toBe(0);
    const sessionIDs = stdout
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line))
      .filter((event) => event.type === 'session_idle')
      .map((event) => event.sessionID as string);
    expect(sessionIDs, `${stdout}\n${stderr}`).toHaveLength(messages.length);
    return sessionIDs;
  }

  try {
    await verify({ requests, run, directory });
  } finally {
    await server.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
}

test('opted-in gateway receives the native ID on two turns and after resume', async () => {
  await withGateway('session-gateway', true, async ({ requests, run }) => {
    const [sessionID, secondID] = await run(['Hello', 'Follow-up']);
    expect(sessionID).toMatch(/^ses_/);
    expect(secondID).toBe(sessionID);
    const resumed = await run(['Resume'], ['--resume', sessionID, '--no-fork']);
    expect(resumed).toEqual([sessionID]);
    const [forkedID] = await run(['Fork'], ['--resume', sessionID]);
    expect(forkedID).toMatch(/^ses_/);
    expect(forkedID).not.toBe(sessionID);
    expect(
      requests.map((headers) => headers.get('x-opencode-session-id'))
    ).toEqual([sessionID, sessionID, sessionID, forkedID]);
    for (const headers of requests) {
      expect(headers.get('x-gateway-test')).toBe('configured');
      expect(headers.get('x-opencode-session')).toBeNull();
      expect(headers.get('x-opencode-request')).toBeNull();
    }
  });
}, 50_000);

test.each([
  ['omitted', undefined],
  ['false', false],
] as const)(
  'custom gateway with sendSessionId=%s gets no session headers',
  async (_label, option) => {
    await withGateway('session-gateway', option, async ({ requests, run }) => {
      await run(['Hello']);
      expect(requests).toHaveLength(1);
      expect(requests[0].get('x-opencode-session-id')).toBeNull();
      expect(requests[0].get('x-opencode-session')).toBeNull();
      expect(requests[0].get('x-opencode-request')).toBeNull();
    });
  },
  20_000
);

test('hosted OpenCode provider still receives its original session and request headers', async () => {
  await withGateway('opencode', undefined, async ({ requests, run }) => {
    const [sessionID] = await run(['Hello']);
    expect(sessionID).toMatch(/^ses_/);
    expect(requests).toHaveLength(1);
    expect(requests[0].get('x-opencode-session')).toBe(sessionID);
    expect(requests[0].get('x-opencode-request')).toMatch(/^msg_/);
    expect(requests[0].get('x-opencode-session-id')).toBeNull();
  });
}, 20_000);

test('file history includes pre-opt-in messages on resume and isolates forks', async () => {
  await withGateway('session-gateway', true, async ({ directory, run }) => {
    const file = (id: string) =>
      join(
        directory,
        'link-assistant-agent',
        'history',
        id + '.unified-opencode.jsonl'
      );
    const [id] = await run(['Earlier']);
    expect(await Bun.file(file(id)).exists()).toBe(false);
    const args = ['--conversation-history-as-a-file-link', '--resume', id];
    await run(['Continue'], [...args, '--no-fork']);
    const previous = await readFile(file(id), 'utf8');
    expect(previous.trim().split('\n')).toHaveLength(4);
    expect(previous).toContain('Earlier');
    const [fork] = await run(['Branch'], args);
    const copy = await readFile(file(fork), 'utf8');
    expect(copy.trim().split('\n')).toHaveLength(6);
    expect(copy).toContain('Earlier');
    expect(copy).toContain('Continue');
    expect(copy).toContain('Branch');
    expect(await readFile(file(id), 'utf8')).toBe(previous);
  });
}, 50000);

test('saved checkpoints rebuild across resume and fork using each branch’s own message IDs', async () => {
  await withGateway('session-gateway', true, async ({ directory, run }) => {
    const args = [
      '--conversation-history-as-a-file-link',
      '--auto-compaction',
      '--save-compaction-checkpoints',
      '--compaction-models',
      '(same)',
      '--conversation-history-max-messages',
      '1',
    ];
    const index = async (id: string) =>
      (
        await readFile(
          join(
            directory,
            'link-assistant-agent',
            'history',
            id + '.checkpoints.jsonl'
          ),
          'utf8'
        )
      )
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
    const [id] = await run(['Earlier', 'Next'], args);
    const initial = await index(id);
    expect(initial).toHaveLength(1);
    await run(['Continue'], [...args, '--resume', id, '--no-fork']);
    const resumed = await index(id);
    expect(resumed).toHaveLength(2);
    expect(resumed[0]).toEqual(initial[0]);
    const [fork] = await run(['Branch'], [...args, '--resume', id]);
    const copy = await index(fork);
    expect(copy).toHaveLength(3);
    expect(copy[0].summary).toEqual(initial[0].summary);
    expect(copy[0].messageID).not.toEqual(initial[0].messageID);
    expect(await index(id)).toEqual(resumed);
  });
}, 50000);
