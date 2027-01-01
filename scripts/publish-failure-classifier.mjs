/**
 * Classify npm publish failures and build actionable guidance.
 *
 * Some publish failures are permanent: retrying a 404/401/403 (or any auth /
 * registry-configuration error) produces the same error every time and only
 * delays a clear, actionable message. The most common case is the FIRST publish
 * of a brand-new package via npm OIDC trusted publishing, which returns E404
 * because npm cannot bootstrap a new package with trusted publishing alone — a
 * trusted publisher can only be configured for a package that already exists.
 *
 * Addresses issue:
 * - link-foundation/js-ai-driven-development-pipeline-template#77
 */

// Failures caused by authentication / registry configuration. Retrying these is
// pointless and only hides the real cause behind a generic
// "Failed to publish after N attempts" message.
export const NON_RETRYABLE_PATTERNS = [
  'npm error 404',
  'npm error 401',
  'npm error 403',
  'e404',
  'e401',
  'e403',
  'access token expired',
  'eneedauth',
  'you must be logged in',
  'unable to authenticate',
];

/**
 * Determine whether a detected failure is caused by authentication / registry
 * configuration (and therefore should not be retried).
 * @param {string} output - Combined stdout and stderr (and/or error message)
 * @returns {boolean}
 */
export function isNonRetryableFailure(output) {
  const lowerOutput = String(output || '').toLowerCase();
  return NON_RETRYABLE_PATTERNS.some((pattern) =>
    lowerOutput.includes(pattern)
  );
}

/**
 * Build an actionable, human-readable explanation for an authentication /
 * registry-configuration publish failure (most commonly an E404 on the very
 * first publish of a brand-new package via OIDC trusted publishing).
 * @param {string} packageName - The package that failed to publish
 * @returns {string}
 */
export function buildAuthFailureGuidance(packageName) {
  return [
    '',
    '=== NPM PUBLISH AUTHENTICATION / REGISTRY FAILURE ===',
    '',
    `Failed to publish ${packageName}. This is an authentication or registry`,
    'configuration error, not a transient one, so it was not retried.',
    '',
    'Verify the package trusted publisher maps to this repository and js.yml.',
    'Confirm Allowed actions → npm publish for direct publication.',
    'For a new package, publish the initial version with an authorized npm account,',
    'then configure trusted publishing before rerunning this OIDC-only workflow.',
    '',
    'See: https://docs.npmjs.com/trusted-publishers',
    '',
  ].join('\n');
}
/** Retain command-stream's captured diagnostics when errexit rejects. */
export function publishCommandOutput(result, error) {
  return [
    error?.message,
    error?.stdout,
    error?.stderr,
    result?.stdout,
    result?.stderr,
  ]
    .filter(Boolean)
    .join('\n');
}
