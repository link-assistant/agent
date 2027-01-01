/** The footer written by format-release-notes.mjs. */
export function npmVersionBadge(packageName, version) {
  return `[![npm version](https://img.shields.io/badge/npm-${version}-blue.svg)](https://www.npmjs.com/package/${packageName}/v/${version})`;
}

export function hasFormattedNpmBadge(body, badge) {
  return body.trimEnd().endsWith(`\n\n---\n\n${badge}`);
}

export function requireFormattedRelease(release, id, badge) {
  if (
    String(release?.id) !== String(id) ||
    typeof release?.body !== 'string' ||
    !hasFormattedNpmBadge(release.body, badge)
  ) {
    throw new Error(
      'GitHub did not confirm the expected release and npm badge'
    );
  }
}
