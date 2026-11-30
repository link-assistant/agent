import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const providerDelayMs = 260_000;
const reply = 'Finished the slow provider turn.';

const requestSessionMessage = `
  import { Instance } from './src/project/instance';
  import { ModelsDev } from './src/provider/models';
  import { Server } from './src/server/server';

  // Formal AI is bundled. Keep the regression independent of models.dev.
  ModelsDev.get = async () => ({});

  await Instance.provide({
    directory: process.env.AGENT_TIMEOUT_TEST_DIR,
    fn: async () => {
      const server = Server.listen({ hostname: '127.0.0.1', port: 0 });
      const post = (path, body) => fetch(new URL(path, server.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(285_000),
      });

      try {
        const created = await post('/session', { title: 'Slow provider test' });
        if (!created.ok) throw new Error(await created.text());
        const { id } = await created.json();
        const response = await post('/session/' + id + '/message', {
          model: { providerID: 'formal-ai', modelID: 'formal-ai' },
          parts: [{ type: 'text', text: 'Reply after a long pause.' }],
        });
        if (!response.ok || response.headers.get('content-type') !== 'application/json') {
          throw new Error('Unexpected session message response: ' + response.status);
        }
        process.stdout.write(await response.text());
      } finally {
        await server.stop(true);
        await Instance.dispose();
      }
    },
  });
`;

test('POST /session/:id/message returns JSON after 260 seconds of provider silence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-message-timeout-'));
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    // The stub must outlast the agent's original HTTP idle timeout.
    idleTimeout: 0,
    async fetch(request) {
      if (
        request.method !== 'POST' ||
        new URL(request.url).pathname !== '/v1/chat/completions'
      ) {
        return new Response(null, { status: 404 });
      }
      const { stream } = await request.json();
      if (!stream) return new Response(null, { status: 400 });

      await delay(providerDelayMs, undefined, { ref: false });
      const choices = [
        { delta: { role: 'assistant', content: reply }, finish_reason: null },
        { delta: {}, finish_reason: 'stop' },
      ];
      const body = choices.map(
        (choice) =>
          `data: ${JSON.stringify({
            id: 'slow-completion',
            object: 'chat.completion.chunk',
            created: 0,
            model: 'formal-ai',
            choices: [{ index: 0, ...choice }],
          })}\n\n`
      );
      return new Response(body.join('') + 'data: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    },
  });

  const child = Bun.spawn({
    cmd: [process.execPath, '--eval', requestSessionMessage],
    cwd: join(import.meta.dir, '..', '..'),
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      ...process.env,
      AGENT_TIMEOUT_TEST_DIR: directory,
      XDG_CACHE_HOME: join(directory, 'cache'),
      XDG_CONFIG_HOME: join(directory, 'config'),
      XDG_DATA_HOME: join(directory, 'data'),
      XDG_STATE_HOME: join(directory, 'state'),
      FORMAL_AI_API_KEY: 'local-test-token',
      FORMAL_AI_BASE_URL: new URL('/v1', provider.url).href,
      LINK_ASSISTANT_AGENT_CONFIG: '',
      LINK_ASSISTANT_AGENT_CONFIG_DIR: '',
      LINK_ASSISTANT_AGENT_CONFIG_CONTENT: JSON.stringify({
        disabled_providers: ['opencode'],
      }),
      LINK_ASSISTANT_AGENT_GENERATE_TITLE: 'false',
      LINK_ASSISTANT_AGENT_SUMMARIZE_SESSION: 'false',
      LINK_ASSISTANT_AGENT_STREAM_CHUNK_TIMEOUT_MS: '280000',
      LINK_ASSISTANT_AGENT_STREAM_STEP_TIMEOUT_MS: '280000',
    },
  });
  const deadline = setTimeout(() => child.kill(), 295_000);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (exitCode !== 0 || !stdout) {
      throw new Error(`Agent exited ${exitCode}\n${stderr}`);
    }
    const message = JSON.parse(stdout);
    expect(message.info.role).toBe('assistant');
    expect(message.info.error).toBeUndefined();
    expect(message.parts).toContainEqual(
      expect.objectContaining({ type: 'text', text: reply })
    );
  } finally {
    clearTimeout(deadline);
    await provider.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
}, 300_000);
