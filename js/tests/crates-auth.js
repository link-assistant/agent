import { expect, test } from 'bun:test';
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
