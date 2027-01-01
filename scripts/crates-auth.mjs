// Same exchange and cleanup as rust-lang/crates-io-auth-action, without
// marking a recoverable rejection as a GitHub Actions error (#337, #361).
import { DEFAULT_USER_AGENT } from './crates-registry.mjs';

const endpoint = 'https://crates.io/api/v1/trusted_publishing/tokens';
export class CratesAuthError extends Error {}

function request(fetchFn, url, options) {
  return fetchFn(url, {
    ...options,
    redirect: 'error',
    signal: globalThis.AbortSignal.timeout(15000),
  });
}

async function credential(response, field, stage) {
  if (!response.ok) {
    // crates.io uses 400 for a missing or mismatched trusted publisher.
    const message = `${stage} returned HTTP ${response.status}`;
    if ([400, 401, 403].includes(response.status)) {
      throw new CratesAuthError(message);
    }
    throw new Error(message);
  }
  const value = (await response.json())?.[field];
  if (typeof value !== 'string' || !value || /\s/.test(value)) {
    throw new CratesAuthError(`${stage} returned no usable credential`);
  }
  return value;
}

async function exchange(env, fetchFn) {
  if (
    !env.ACTIONS_ID_TOKEN_REQUEST_URL ||
    !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN
  ) {
    throw new CratesAuthError('GitHub OIDC credentials unavailable');
  }
  const url = new globalThis.URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.set('audience', 'crates.io');
  const jwt = await credential(
    await request(fetchFn, url, {
      headers: {
        Authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}`,
      },
    }),
    'value',
    'GitHub OIDC'
  );
  return credential(
    await request(fetchFn, endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': DEFAULT_USER_AGENT,
      },
      body: JSON.stringify({ jwt }),
    }),
    'token',
    'crates.io exchange'
  );
}

async function revoke(token, fetchFn, log) {
  try {
    const response = await request(fetchFn, endpoint, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`,
        'user-agent': DEFAULT_USER_AGENT,
      },
    });
    if (response.ok) {
      return;
    }
  } catch {
    // Never log response bodies or network exceptions containing credentials.
  }
  log(
    '::notice::Could not confirm revocation of the short-lived crates.io token.'
  );
}

// Only an explicit credential rejection may repeat the operation. Never catch
// an upload exception as an exchange failure, even if the registry is down.
export async function withCratesCredential(
  use,
  { env = process.env, fetchFn = fetch, log = console.log } = {}
) {
  if (env.CRATES_AUTH_DEBUG === '1') {
    log('Attempting GitHub OIDC exchange for crates.io.');
  }
  let token;
  let reason;
  try {
    token = await exchange(env, fetchFn);
  } catch (error) {
    if (!(error instanceof CratesAuthError)) {
      // Discard the cause because a network error can contain credentials.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(
        'crates.io OIDC exchange unavailable or malformed. Check GitHub and crates.io availability.'
      );
    }
    reason = error.message;
  }

  if (token) {
    try {
      const result = await use(token);
      if (!result.authRejected) {
        return { ...result, source: 'trusted publishing (OIDC)' };
      }
      reason = 'crates.io rejected the trusted publishing credential';
    } finally {
      await revoke(token, fetchFn, log);
    }
  }

  const fallback = env.CARGO_REGISTRY_TOKEN?.trim() || env.CARGO_TOKEN?.trim();
  if (!fallback || fallback === token) {
    throw new CratesAuthError(
      `${reason}. Configure trusted publishing for rust.yml or set CARGO_REGISTRY_TOKEN/CARGO_TOKEN with publish scope.`
    );
  }
  log(`::notice::${reason}. Using crates.io token fallback.`);
  const result = await use(fallback);
  if (result.authRejected) {
    throw new CratesAuthError(
      'crates.io rejected the token fallback. Check CARGO_REGISTRY_TOKEN/CARGO_TOKEN publish scope and crate ownership.'
    );
  }
  return { ...result, source: 'token fallback' };
}
