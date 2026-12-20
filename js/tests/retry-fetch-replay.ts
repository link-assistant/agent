import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { config } from '../src/config/config';
import { RetryFetch } from '../src/provider/retry-fetch';
import { Log } from '../src/util/log';

const url = 'https://example.invalid/';
const post = (body: BodyInit) => new Request(url, { method: 'POST', body });

describe('RetryFetch body replay (#354)', () => {
  const saved = {
    maxRetryDelay: config.maxRetryDelay,
    minRetryInterval: config.minRetryInterval,
    retryTimeout: config.retryTimeout,
    retryOnRateLimits: config.retryOnRateLimits,
    verbose: config.verbose,
  };

  beforeEach(() => {
    Object.assign(config, {
      maxRetryDelay: 0,
      minRetryInterval: 0,
      retryTimeout: 10,
      retryOnRateLimits: true,
    });
  });
  afterEach(() => {
    Object.assign(config, saved);
  });

  test('replays a consumed POST after a socket error', async () => {
    const requests: Request[] = [];
    const bodies: string[] = [];
    const retry = RetryFetch.create({
      baseFetch: (async (request: Request) => {
        requests.push(request);
        bodies.push(await request.text());
        if (requests.length === 1) throw Error('socket closed');
        return new Response('ok');
      }) as typeof fetch,
    });

    const source = post('x');
    expect(await (await retry(source)).text()).toBe('ok');
    expect(bodies).toEqual(['x', 'x']);
    expect(requests[0]).not.toBe(requests[1]);
    expect(source.bodyUsed).toBe(false);
  });

  test('preserves binary bytes, metadata and init across 429 and 503', async () => {
    const bytes = new Uint8Array([0, 255, 7]);
    const source = post(bytes);
    source.headers.set('x-test', 'present');
    const init = { signal: new AbortController().signal };
    const statuses = [429, 503, 200];
    const retry = RetryFetch.wrap((async (request: Request, options) => {
      expect(request.method).toBe('POST');
      expect(request.headers.get('x-test')).toBe('present');
      expect(options).toBe(init);
      expect(request.bodyUsed).toBe(false);
      expect(new Uint8Array(await request.arrayBuffer())).toEqual(bytes);
      return new Response('result', { status: statuses.shift() });
    }) as typeof fetch);
    expect((await retry(source, init)).status).toBe(200);
    expect(statuses).toHaveLength(0);
  });

  test('keeps URL and serialized init compatible with custom fetch', async () => {
    const target = new URL(url);
    const init = { method: 'POST', body: 'serialized' };
    let calls = 0;
    const retry = RetryFetch.wrap((async (input, options) => {
      expect(input).toBe(target);
      expect(options).toBe(init);
      if (++calls === 1) throw Error('socket closed');
      return new Response('ok');
    }) as typeof fetch);
    expect((await retry(target, init)).ok).toBe(true);
    expect(calls).toBe(2);
  });

  test('a reusable init body overrides the original upload stream', async () => {
    const source = post(new ReadableStream());
    const bodies: string[] = [];
    const retry = RetryFetch.create({
      baseFetch: (async (request: Request) => {
        bodies.push(await request.text());
        if (bodies.length === 1) throw Error('socket closed');
        return new Response('ok');
      }) as typeof fetch,
    });
    await retry(source, { body: 'replacement' });
    expect(bodies).toEqual(['replacement', 'replacement']);
  });

  for (const asRequest of [false, true]) {
    test(`sends a stream in ${asRequest ? 'Request' : 'init'} only once`, async () => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('abc'));
          controller.close();
        },
      });
      const failure = Error('socket closed');
      let calls = 0;
      const retry = RetryFetch.create({
        baseFetch: (async (input, init) => {
          calls++;
          const request =
            input instanceof Request ? input : new Request(input, init);
          expect(await request.text()).toBe('abc');
          throw failure;
        }) as typeof fetch,
      });
      const result = asRequest
        ? retry(post(stream))
        : retry(url, { method: 'POST', body: stream });
      await expect(result).rejects.toBe(failure);
      expect(calls).toBe(1);
    });
  }

  for (const status of [429, 503]) {
    test(`returns the original readable ${status} for a one-shot body`, async () => {
      const response = new Response('original', { status });
      let calls = 0;
      const retry = RetryFetch.create({
        baseFetch: (async () => {
          calls++;
          return calls === 1 ? response : new Response('unexpected');
        }) as typeof fetch,
      });
      const result = await retry(url, {
        method: 'POST',
        body: new ReadableStream(),
      });
      expect(calls).toBe(1);
      expect(result).toBe(response);
      expect(await result.text()).toBe('original');
    });
  }

  test('a failed clone cannot mask a dispatch error', async () => {
    const source = post('x');
    const failure = Error('socket closed');
    let calls = 0;
    const retry = RetryFetch.create({
      baseFetch: (async (request: Request) => {
        calls++;
        await request.text();
        source.clone = () => {
          throw Error('cannot clone');
        };
        throw failure;
      }) as typeof fetch,
    });
    await expect(retry(source)).rejects.toBe(failure);
    expect(calls).toBe(1);
  });

  test('traces only dispatch metadata and only in verbose mode', async () => {
    const verbose = process.env.LINK_ASSISTANT_AGENT_VERBOSE;
    delete process.env.LINK_ASSISTANT_AGENT_VERBOSE;
    const logger = Log.create({ service: 'retry-fetch' });
    const trace = spyOn(logger, 'debug').mockImplementation(() => {});
    try {
      let calls = 0;
      const retry = RetryFetch.create({
        baseFetch: (async (request: Request) => {
          calls++;
          await request.text();
          if (calls === 2) throw Error('socket closed');
          return new Response('ok');
        }) as typeof fetch,
      });
      config.verbose = false;
      await retry(post('private'));
      expect(trace).not.toHaveBeenCalled();
      config.verbose = true;
      await retry(post('private'));
      expect(trace.mock.calls).toEqual(
        [1, 2].map((attempt) => [
          'dispatching fetch',
          { attempt, inputType: 'Request', bodyUsed: false },
        ])
      );
    } finally {
      trace.mockRestore();
      if (verbose !== undefined)
        process.env.LINK_ASSISTANT_AGENT_VERBOSE = verbose;
    }
  });
});
