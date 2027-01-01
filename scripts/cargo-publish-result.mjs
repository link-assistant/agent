/**
 * Classify the outcome of a `cargo publish` invocation.
 *
 * Why this is not a substring scan over the whole output: the previous
 * implementation searched `cargo publish --verbose` output for the substrings
 * `'error: '` and `'error[E'` *before* looking at the exit code, and did so even
 * when cargo had exited 0. Verbose cargo output routinely contains those
 * substrings (dependency build diagnostics, test names, doc examples), so a
 * successful publish could be classified as a failure and retried — the exact
 * false-positive class this repository's release job kept hitting.
 *
 * Unlike `changeset publish`, `cargo publish` reports failure through its exit
 * code reliably, so the exit code is the primary signal and text matching is
 * only used to recognise the "already uploaded" case and to mark
 * a rejected credential as eligible for fallback.
 */

import { stripVTControlCharacters } from 'node:util';
import { isAlreadyPublishedError } from './publish-retry.mjs';

// Only trust Cargo's direct registry rejection. A dependency download,
// build diagnostic or arbitrary 403 (e.g. ownership) is insufficient.
function rejectedCredential(stderr) {
  const diagnostic = stripVTControlCharacters(stderr || '').trim();
  if (
    /(?:^|\n)error: (?:no (?:upload )?token found|token rejected), please run `cargo login(?: --registry crates-io)?`(?:\s+or use environment variable CARGO_REGISTRY_TOKEN)?$/.test(
      diagnostic
    )
  ) {
    return true;
  }
  const cause = diagnostic.match(
    /(?:^|\n)error: failed to publish [^\n]+ to registry at [^\n]+\n\s*Caused by:\s+the remote server responded with an error \(status (401 Unauthorized|403 Forbidden)\): ([^\n]+)$/i
  );
  if (!cause) {
    return false;
  }
  return (
    cause[1].startsWith('401') ||
    [
      'Invalid authentication token',
      'authentication failed',
      'this action requires authentication',
      'this token does not have the required permissions to perform this action',
    ].includes(cause[2]) ||
    /^The provided access token is not valid for crate `[^`]+`$/.test(cause[2])
  );
}

/**
 * Turn a raw cargo publish result into the shape publishWithRetry expects.
 * @param {object} result
 * @param {number} result.code - Process exit code
 * @param {string} [result.stdout]
 * @param {string} [result.stderr]
 * @returns {{success: boolean, error: Error|null, output: string, authRejected?: boolean}}
 */
export function classifyCargoPublish({ code, stdout = '', stderr = '' }) {
  const output = `${stdout}\n${stderr}`;

  if (code === 0) {
    return { success: true, error: null, output };
  }

  // A non-zero exit caused by the version already being on the registry is not
  // a failure: the caller only has to verify.
  if (isAlreadyPublishedError(output)) {
    const error = new Error('Crate version is already uploaded');
    return { success: false, error, output };
  }

  const error = new Error(
    `cargo publish exited with code ${code}. Check the version on crates.io before rerunning the release.`
  );
  error.nonRetryable = true;
  return {
    success: false,
    error,
    output,
    authRejected: rejectedCredential(stderr),
  };
}
