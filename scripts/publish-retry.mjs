/**
 * Publish orchestration helpers that keep the two failure domains separate:
 *
 * - the publish command itself failing (retryable: run `changeset publish` again)
 * - post-publish verification missing because the npm registry has not
 *   propagated yet (NOT retryable by republishing: the only correct response is
 *   to look again)
 *
 * A single verification check a couple of seconds after a successful publish
 * samples a race: when it misses, republishing fails with "cannot publish over
 * the previously published versions" and a successful release is reported as a
 * failure.
 */

// 2 + 4 + 8 + 16 + (50 * 30) seconds = 25.5 minutes. In #366 npm
// recorded the version 20m15s after Changesets reported a successful upload.
export const DEFAULT_VERIFY_ATTEMPTS = 54;
export const DEFAULT_VERIFY_INITIAL_DELAY = 2000;
export const DEFAULT_VERIFY_MAX_DELAY = 30000;

/**
 * Default sleep implementation.
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function sleep(ms) {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

/**
 * Patterns that mean "this exact version is already on the registry".
 * Such an error is a cue to verify, not to fail.
 */
const ALREADY_PUBLISHED_PATTERNS = [
  // npm / changesets
  'epublishconflict',
  'cannot publish over the previously published version',
  'cannot publish over previously published version',
  'you cannot publish over the previously published versions',
  'previously staged version',
  // cargo / crates.io
  'already exists on crates.io index',
  'crate already uploaded',
  'already exists on the registry',
  'crate version is already uploaded',
];

/**
 * Check whether publish output indicates the version is already published.
 * @param {string} output
 * @param {string[]} [extraPatterns] - Additional lowercase substrings to match
 * @returns {boolean}
 */
export function isAlreadyPublishedError(output, extraPatterns = []) {
  const lowerOutput = String(output || '').toLowerCase();
  // Changesets also prints "0 packages are already published" on failures.
  if (
    /\balready published\b/.test(
      lowerOutput.replace(/\b0 packages are already published/g, '')
    )
  ) {
    return true;
  }
  return [...ALREADY_PUBLISHED_PATTERNS, ...extraPatterns].some((pattern) =>
    lowerOutput.includes(pattern)
  );
}

/**
 * Poll the registry until the version becomes visible, using exponential
 * backoff. Returns true as soon as the version is found.
 * @param {object} options
 * @param {Function} options.verify - async () => boolean
 * @param {number} [options.attempts]
 * @param {number} [options.initialDelay]
 * @param {number} [options.maxDelay]
 * @param {Function} [options.sleepFn]
 * @param {Function} [options.log]
 * @returns {Promise<boolean>}
 */
export async function waitForVersionOnRegistry({
  verify,
  attempts = DEFAULT_VERIFY_ATTEMPTS,
  initialDelay = DEFAULT_VERIFY_INITIAL_DELAY,
  maxDelay = DEFAULT_VERIFY_MAX_DELAY,
  sleepFn = sleep,
  log = () => {},
}) {
  let delay = initialDelay;
  let waited = 0;
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await sleepFn(delay);
    waited += delay;
    let found = false;
    try {
      found = await verify();
      lastError = undefined;
    } catch (error) {
      lastError = error;
      log(`Verification attempt ${attempt} errored: ${error.message}`);
    }
    if (found) {
      log(`Verification succeeded on attempt ${attempt}`);
      return true;
    }
    if (!lastError) {
      log(
        `Verification attempt ${attempt} of ${attempts}: version not visible after ${waited / 1000}s of polling`
      );
    }
    delay = Math.min(delay * 2, maxDelay);
  }
  if (lastError) {
    throw lastError;
  }
  return false;
}

/**
 * Decide whether a publish invocation should move on to verification.
 * @param {object} outcome
 * @param {boolean} outcome.success
 * @param {Error} [outcome.error]
 * @param {string} [outcome.output]
 * @param {Function} outcome.log
 * @returns {boolean}
 */
function shouldVerify({ success, error, output, log }) {
  if (success) {
    return true;
  }
  // The server may have committed the upload before the connection failed.
  if (
    !error?.nonRetryable &&
    /ECONNRESET|ETIMEDOUT|EPIPE|socket hang up|premature close|E50[024]|connection reset|fetch failed/i.test(
      [error?.code, error?.message, output].join(' ')
    )
  ) {
    log('Publish response lost. Verifying without another upload.');
    return true;
  }
  if (!isAlreadyPublishedError(output || error?.message || '')) {
    return false;
  }
  log('Publish reported the version is already published, verifying registry.');
  return true;
}

/**
 * Build the result of the verification stage. A verification miss is terminal:
 * the publish path must not be re-entered, because the package may already be
 * live and republishing would fail with a conflict.
 * @param {boolean} verified
 * @returns {{success: boolean, error: Error|null}}
 */
function verificationOutcome(verified, registryLabel, cause) {
  if (verified) {
    return { success: true, error: null };
  }
  const error = new Error(
    `Publication state unknown on ${registryLabel}: ${cause?.message ?? 'verification polling exhausted'}`,
    { cause }
  );
  error.nonRetryable = true;
  error.verificationFailed = true;
  return { success: false, error };
}

/**
 * Run the publish command with retries, then verify with bounded polling.
 *
 * The publish command is retried only when the publish itself failed. Once a
 * publish reports success (or reports an "already published" conflict), the
 * flow moves to verification and never re-enters the publish path.
 *
 * Verification is still required: a publish that falsely claims success still
 * fails the release.
 *
 * @param {object} options
 * @param {Function} options.publish - async () => ({ success, error, output })
 * @param {Function} options.verify - async () => boolean
 * @param {number} [options.maxRetries]
 * @param {number} [options.retryDelay]
 * @param {Function} [options.sleepFn]
 * @param {Function} [options.log]
 * @param {object} [options.verifyOptions]
 * @returns {Promise<{success: boolean, error: Error|null, publishAttempts: number, publishCommandSucceeded: boolean}>}
 */
export async function publishWithRetry({
  publish,
  verify,
  maxRetries = 3,
  retryDelay = 10000,
  sleepFn = sleep,
  log = () => {},
  verifyOptions = {},
  registryLabel = 'npm',
}) {
  let publishAttempts = 0;
  let lastError = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    log(`Publish attempt ${attempt} of ${maxRetries}...`);
    publishAttempts++;
    const { success, error, output } = await publish();

    if (shouldVerify({ success, error, output, log })) {
      let verified;
      let cause;
      try {
        verified = await waitForVersionOnRegistry({
          verify,
          sleepFn,
          log,
          ...verifyOptions,
        });
      } catch (failure) {
        cause = failure;
      }
      return {
        ...verificationOutcome(verified, registryLabel, cause),
        publishAttempts,
        publishCommandSucceeded: success,
      };
    }

    lastError = error;

    if (error?.nonRetryable) {
      return {
        success: false,
        error,
        publishAttempts,
        publishCommandSucceeded: false,
      };
    }

    if (attempt < maxRetries) {
      log(
        `Publish failed: ${error?.message}, waiting ${retryDelay / 1000}s before retry...`
      );
      await sleepFn(retryDelay);
      // A lost response can hide a successful upload. Never repeat a write
      // while the registry is unreachable or already serving this version.
      try {
        if (await verify()) {
          return {
            success: true,
            error: null,
            publishAttempts,
            publishCommandSucceeded: false,
          };
        }
      } catch (cause) {
        return {
          ...verificationOutcome(false, registryLabel, cause),
          publishAttempts,
          publishCommandSucceeded: false,
        };
      }
    }
  }

  return {
    success: false,
    error:
      lastError || new Error(`Failed to publish after ${maxRetries} attempts`),
    publishAttempts,
    publishCommandSucceeded: false,
  };
}
