import { expect, test } from 'bun:test';
import { publishCrate } from '../../scripts/publish-to-crates.mjs';
import { preflight } from '../../scripts/release-preflight.mjs';

const oidc = {
  ACTIONS_ID_TOKEN_REQUEST_URL: 'https://issuer.invalid/token?job=1',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'runner-secret',
};
const env = {
  ...oidc,
  CARGO_REGISTRY_TOKEN: 'fallback',
  CARGO_TOKEN: 'legacy',
};
const tokens = 'https://crates.io/api/v1/trusted_publishing/tokens';
const response = (status, body) =>
  new Response(JSON.stringify(body), { status });
const accepted = () =>
  response(400, { errors: [{ detail: 'invalid tarball length' }] });

function registry({
  jwt = response(200, { value: 'job-jwt' }),
  exchange = response(200, { token: 'temporary' }),
  probes = [accepted()],
} = {}) {
  const requests = [];
  const fetchFn = async (url, options) => {
    requests.push({ url: String(url), ...options });
    if (options.method === 'DELETE') {
      return new Response(null, { status: 204 });
    }
    if (options.method === 'PUT') {
      return probes.shift();
    }
    return options.method === 'POST' ? exchange : jwt;
  };
  return { requests, fetchFn };
}

test('preflight exchanges OIDC without a repository switch and revokes after the archive-free probe', async () => {
  const { requests, fetchFn } = registry();
  const result = await preflight('crates', env, fetchFn);
  expect(result.verdict).toBe('verified');
  expect(requests.map((r) => r.url)).toEqual([
    'https://issuer.invalid/token?job=1&audience=crates.io',
    tokens,
    'https://crates.io/api/v1/crates/new',
    tokens,
  ]);
  expect(requests[0].headers.Authorization).toBe('Bearer runner-secret');
  expect(JSON.parse(requests[1].body)).toEqual({ jwt: 'job-jwt' });
  expect(requests[2].headers.authorization).toBe('temporary');
  expect(requests[2].body.length).toBe(requests[2].body.readUInt32LE(0) + 4);
  expect(requests[3].method).toBe('DELETE');
  expect(requests[3].headers.Authorization).toBe('Bearer temporary');
  expect(result.message).toContain('OIDC');
});

test('missing credentials and rejected exchange use the preferred fallback with no false errors', async () => {
  for (const options of [
    { jwt: response(401) },
    { jwt: response(200, {}) },
    { exchange: response(400, { detail: 'job-jwt' }) },
    { exchange: response(403) },
    { exchange: response(200, { token: '' }) },
  ]) {
    const { requests, fetchFn } = registry(options);
    const result = await preflight('crates', env, fetchFn);
    expect(result.verdict).toBe('verified');
    expect(result.message).toContain('token fallback');
    expect(result.message).not.toContain('job-jwt');
    expect(requests.at(-1).headers.authorization).toBe('fallback');
  }
});

test('rejected OIDC probe falls back once to CARGO_TOKEN and fails clearly when both are denied', async () => {
  for (const probe of [accepted(), response(403)]) {
    const { requests, fetchFn } = registry({ probes: [response(401), probe] });
    const result = await preflight(
      'crates',
      { ...oidc, CARGO_TOKEN: 'legacy' },
      fetchFn
    );
    expect(result.verdict).toBe(probe.status === 400 ? 'verified' : 'denied');
    expect(result.message).toContain('token fallback');
    expect(
      requests
        .filter((r) => r.method === 'PUT')
        .map((r) => r.headers.authorization)
    ).toEqual(['temporary', 'legacy']);
  }
});

test('missing fallback fails closed and never echoes the remote failure', async () => {
  const { requests, fetchFn } = registry({
    exchange: response(400, { detail: 'job-jwt' }),
  });
  const result = await preflight('crates', oidc, fetchFn);
  expect(result.verdict).toBe('denied');
  expect(result.message).toContain('CARGO_REGISTRY_TOKEN');
  expect(result.message).not.toContain('job-jwt');
  expect(requests).toHaveLength(2);
});

test('ambiguous exchange and probe failures do not switch credentials', async () => {
  for (const options of [
    { exchange: response(503) },
    { probes: [response(429)] },
    { probes: [response(400, { errors: [{ detail: 'validation' }] })] },
  ]) {
    const { requests, fetchFn } = registry(options);
    expect((await preflight('crates', env, fetchFn)).verdict).toBe('unknown');
    expect(requests.some((r) => r.headers.authorization === 'fallback')).toBe(
      false
    );
  }
});

const rejected = {
  status: 101,
  stderr:
    '    Uploading demo v1.0.0\n\u001b[31merror:\u001b[0m failed to publish demo v1.0.0 to registry at https://crates.io\n\nCaused by:\n  the remote server responded with an error (status 403 Forbidden): Invalid authentication token',
};
const success = {
  status: 0,
  stdout: 'job-jwt temporary runner-secret ::error::',
};

function publisher(
  outcomes,
  { credentials = env, exchange, visible = true } = {}
) {
  const { fetchFn, requests } = registry({ exchange });
  const uploads = [];
  const logs = [];
  const publish = () =>
    publishCrate({
      env: credentials,
      fetchFn,
      log: (message) => logs.push(message),
      run(command, args, options) {
        expect(command).toBe('cargo');
        expect(args).toEqual(['publish', '--allow-dirty']);
        expect(options.env.CARGO_TOKEN).toBeUndefined();
        expect(options.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN).toBeUndefined();
        uploads.push(options.env.CARGO_REGISTRY_TOKEN);
        return outcomes.shift();
      },
      verify: () => visible,
      sleepFn: () => {},
    });
  return { publish, uploads, logs, requests };
}

test('Cargo receives only the selected credential, and logs contain no credentials or false annotations', async () => {
  for (const [options, expected] of [
    [{ credentials: oidc }, 'temporary'],
    [{ exchange: response(400, { detail: 'job-jwt' }) }, 'fallback'],
    [{ credentials: { CARGO_TOKEN: 'legacy' } }, 'legacy'],
  ]) {
    const { publish, uploads, logs } = publisher([success], options);
    expect((await publish()).success).toBe(true);
    expect(uploads).toEqual([expected]);
    expect(logs.join('\n')).not.toMatch(
      /temporary|job-jwt|runner-secret|legacy|::error::/
    );
  }
});

test('a definite Cargo authentication failure permits only one secret fallback', async () => {
  for (const failure of [
    rejected,
    {
      status: 101,
      stderr:
        'error: no token found, please run `cargo login`\nor use environment variable CARGO_REGISTRY_TOKEN',
    },
  ]) {
    const { publish, uploads, requests } = publisher([failure, success]);
    expect((await publish()).success).toBe(true);
    expect(uploads).toEqual(['temporary', 'fallback']);
    expect(requests.at(-1).method).toBe('DELETE');
  }
  const both = publisher([
    rejected,
    {
      status: 101,
      stderr: rejected.stderr.replace(
        'Invalid authentication token',
        'authentication failed'
      ),
    },
  ]);
  await expect(both.publish()).rejects.toThrow('rejected the token fallback');
  expect(both.uploads).toEqual(['temporary', 'fallback']);
  const missing = publisher([], { credentials: oidc, exchange: response(403) });
  await expect(missing.publish()).rejects.toThrow('CARGO_REGISTRY_TOKEN');
  expect(missing.uploads).toHaveLength(0);
});

test('no second publish for ambiguous upload, validation, index lag, or version conflict', async () => {
  for (const stderr of [
    'error: failed to get a 200 OK response, got 502',
    'error: timed out after uploading',
    'error: manifest validation failed',
    'error: failed to fetch dependency: 401 Unauthorized',
    rejected.stderr.replace(
      'Invalid authentication token',
      'not an owner of crate'
    ),
    'error: crate version is already uploaded',
  ]) {
    const { publish, uploads, requests } = publisher(
      [{ status: 101, stderr }],
      { visible: false }
    );
    const result = await publish();
    expect(result.success).toBe(false);
    expect(uploads).toEqual(['temporary']);
    expect(requests.at(-1).method).toBe('DELETE');
  }
  const conflict = publisher([
    { status: 101, stderr: 'crate version is already uploaded' },
  ]);
  expect((await conflict.publish()).success).toBe(true);
  expect(conflict.uploads).toHaveLength(1);
  const lag = publisher([success], { visible: false });
  const outcome = await lag.publish();
  expect(outcome.publishCommandSucceeded).toBe(true);
  expect(outcome.success).toBe(false);
  expect(outcome.error.verificationFailed).toBe(true);
  expect(lag.uploads).toHaveLength(1);
});

test('truncated Cargo output cannot trigger authentication fallback', async () => {
  const interrupted = publisher([
    { ...rejected, status: null, signal: 'SIGTERM' },
  ]);
  await expect(interrupted.publish()).rejects.toThrow('Cargo did not complete');
  expect(interrupted.uploads).toEqual(['temporary']);
  expect(interrupted.requests.at(-1).method).toBe('DELETE');
});
