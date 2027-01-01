import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { URL } from 'node:url';
import { runVerboseHi, trackExchange } from './lib/verbose-cli.js';
import { describe, test, expect } from 'bun:test';

import {
  hasUnmaskedApiKey,
  inspectVerboseHttpLog,
  readLoggedStatus,
} from './lib/verbose-http-log.js';

/**
 * Unit tests for the verbose HTTP log contract used by
 * tests/integration/verbose-hi.js, which is a release gate in js.yml.
 *
 * The regression they lock in: the integration test asserted `"status": 200`,
 * so a provider-side rate limit (429) or outage (503) reported this repository
 * as broken and blocked the release, even though verbose logging worked
 * perfectly. See https://github.com/link-assistant/agent/issues/287.
 */

function buildLog(status) {
  return [
    '[verbose] HTTP logging active',
    JSON.stringify({
      message: 'HTTP request',
      method: 'POST',
      url: 'https://api.example.com/v1/chat',
      headers: { authorization: 'sk-a...5678' },
      bodyPreview: '{"messages":[{"role":"user","content":"hi"}]}',
    }),
    JSON.stringify({ message: 'HTTP response', status, durationMs: 412 }),
    JSON.stringify({ message: 'HTTP response body (stream)', status }),
  ].join('\n');
}

describe('readLoggedStatus', () => {
  test('reads the status from spaced and compact JSON', () => {
    expect(readLoggedStatus('"status": 200')).toBe(200);
    expect(readLoggedStatus('"status":429')).toBe(429);
  });

  test('returns null when no status was logged', () => {
    expect(readLoggedStatus('nothing here')).toBe(null);
  });
});

describe('hasUnmaskedApiKey', () => {
  test('accepts masked and redacted values', () => {
    expect(hasUnmaskedApiKey('"authorization": "sk-a...5678"')).toBe(false);
    expect(hasUnmaskedApiKey('"x-api-key": "[REDACTED]"')).toBe(false);
  });

  test('flags a full key', () => {
    expect(
      hasUnmaskedApiKey('"authorization": "sk-abcdefghijklmnopqrstuvwxyz"')
    ).toBe(true);
  });

  test('checks bearer credentials across the full captured output', () => {
    const log = `${buildLog(503)}\n"authorization": "Bearer abcdefghijklmnopqrstuvwxyz"`;
    expect(inspectVerboseHttpLog(log).failures).toContain(
      'sensitive headers masked'
    );
  });

  test('accepts a log without any sensitive header', () => {
    expect(hasUnmaskedApiKey('"content-type": "application/json"')).toBe(false);
  });
});

describe('inspectVerboseHttpLog', () => {
  test('passes every check for a successful exchange', () => {
    const result = inspectVerboseHttpLog(buildLog(200));

    expect(result.failures).toEqual([]);
    expect(result.status).toBe(200);
  });

  test('still passes when the provider rate limits the request', () => {
    // The regression this file exists for: a 429 must not fail the gate.
    const result = inspectVerboseHttpLog(buildLog(429));

    expect(result.failures).toEqual([]);
    expect(result.status).toBe(429);
  });

  test('reports which parts of the logging contract are missing', () => {
    const result = inspectVerboseHttpLog('completely silent run');

    expect(result.status).toBe(null);
    expect(result.failures).toContain('HTTP request logged');
    expect(result.failures).toContain('HTTP response logged');
    expect(result.checks['sensitive headers masked']).toBe(true);
  });
});

test('an unrelated GET or a different call cannot complete a logged POST', () => {
  const track = trackExchange();
  const feed = (message, overrides = {}) =>
    track(
      JSON.stringify({
        type: 'log',
        caller: 'global',
        callNum: 1,
        url: 'https://example.test/chat/completions',
        message,
        ...overrides,
      })
    );
  const url = 'https://example.test/session';
  feed('HTTP request', { method: 'POST', url });
  feed('HTTP response', { status: 200, url });
  expect(feed('HTTP response body', { url })).toBeUndefined();
  feed('HTTP request', { method: 'GET' });
  feed('HTTP response', { status: 200 });
  expect(feed('HTTP response body')).toBeUndefined();
  feed('HTTP request', { method: 'POST' });
  feed('HTTP response', { status: 503, callNum: 2 });
  feed('HTTP response', { status: 503, caller: 'provider/kilo' });
  expect(feed('HTTP response body')).toBeUndefined();
  feed('HTTP response', { status: 503 });
  expect(feed('HTTP response body (stream)')[1].status).toBe(503);
});

test('persistent 503 completes the verbose gate before server retries', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verbose-http-'));
  let requests = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      requests++;
      return Response.json({ error: 'Service Unavailable' }, { status: 503 });
    },
  });
  try {
    const { exchange, stdout, stderr } = await runVerboseHi(
      {
        XDG_CACHE_HOME: join(dir, 'cache'),
        XDG_CONFIG_HOME: join(dir, 'config'),
        XDG_DATA_HOME: join(dir, 'data'),
        XDG_STATE_HOME: join(dir, 'state'),
        KILO_API_KEY: 'local-test-token',
        LINK_ASSISTANT_AGENT_DEFAULT_MODEL: '',
        LINK_ASSISTANT_AGENT_CONFIG_CONTENT: JSON.stringify({
          provider: {
            kilo: {
              options: {
                baseURL: new URL('/v1', server.url).href,
                apiKey: 'local-test-token',
              },
            },
          },
        }),
      },
      15_000
    );
    expect(requests).toBe(1);
    expect(exchange?.[1].status).toBe(503);
    expect(inspectVerboseHttpLog(stdout + stderr, exchange)).toMatchObject({
      status: 503,
      failures: [],
    });
    expect(exchange[2].bodyPreview).toContain('Service Unavailable');
  } finally {
    await server.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
}, 20_000);
