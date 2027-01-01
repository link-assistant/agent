import { join } from 'node:path';
import { TextDecoderStream } from 'node:stream/web';

// Match the actual POST, including its body, before stopping. Catalogue GETs
// and events from another layer of the fetch wrappers cannot satisfy it.
export function trackExchange() {
  const calls = new Map();
  return (line) => {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    if (
      event?.type !== 'log' ||
      !/\/chat\/completions(?:[?#]|$)/.test(event.url) ||
      !Number.isInteger(event.callNum)
    ) {
      return;
    }
    const key = JSON.stringify([event.caller, event.callNum, event.url]);
    if (event.message === 'HTTP request' && event.method === 'POST') {
      calls.set(key, [event]);
      return;
    }
    const call = calls.get(key);
    if (!call) {
      return;
    }
    if (event.message === 'HTTP response' && Number.isInteger(event.status)) {
      call[1] = event;
    } else if (
      call[1] &&
      ['HTTP response body', 'HTTP response body (stream)'].includes(
        event.message
      )
    ) {
      return [...call, event];
    }
  };
}

// command-stream discards partial stdout on timeout. A persistent 503 can
// otherwise run through multiple layers of retries long after logging worked.
export async function runVerboseHi(env = {}, timeout = 110_000) {
  const child = Bun.spawn({
    cmd: [
      process.execPath,
      join(import.meta.dir, '../../src/index.js'),
      '--verbose',
      '--compact-json',
      '--no-server',
      '--no-interactive',
      '--no-retry-on-rate-limits',
      '--no-generate-title',
      '--no-summarize-session',
    ],
    env: {
      ...process.env,
      MODELS_DEV_API_JSON: join(
        import.meta.dir,
        '../fixtures/empty-catalogue.json'
      ),
      ...env,
    },
    stdin: new TextEncoder().encode('{"message":"hi"}\n'),
    stdout: 'pipe',
    stderr: 'pipe',
    timeout,
    killSignal: 'SIGKILL',
  });
  const stderr = new Response(child.stderr).text();
  const track = trackExchange();
  let stdout = '';
  let pending = '';
  let exchange;
  try {
    for await (const chunk of child.stdout.pipeThrough(
      new TextDecoderStream()
    )) {
      stdout += chunk;
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        exchange = track(line);
        if (exchange) {
          break;
        }
      }
      if (exchange) {
        break;
      }
    }
  } finally {
    child.kill('SIGKILL');
    await child.exited;
  }
  return { stdout, stderr: await stderr, exchange };
}
