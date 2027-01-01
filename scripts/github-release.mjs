/** GitHub release operations whose failures must not become successful skips. */

// Compare heading text directly: SemVer build metadata contains regex operators
// such as '+', and a prefix match can confuse 1.0.1 with 1.0.10.
export function extractReleaseNotes(changelog, version) {
  let collecting = false;
  const notes = [];
  for (const line of changelog.split(/\r?\n/)) {
    if (/^##(?:[ \t]|$)/.test(line)) {
      if (collecting) {
        break;
      }
      const heading = line.match(
        /^##[ \t]+(?:\[([^\]]+)\]|(\S+))(?:[ \t].*)?$/
      );
      collecting = Boolean(heading && (heading[1] ?? heading[2]) === version);
    } else if (collecting) {
      notes.push(line);
    }
  }
  return collecting ? notes.join('\n').trim() : null;
}

// An API error is not a missing release. A draft or a prerelease cannot
// satisfy a stable release, even when its body has the expected badge.
export function requirePublicRelease(release, tag) {
  if (!Number.isSafeInteger(release?.id) || release.id <= 0) {
    throw new Error('GitHub release response has no valid release ID');
  }
  if (
    release.tag_name !== tag ||
    release.draft !== false ||
    typeof release.prerelease !== 'boolean' ||
    (release.prerelease && !/v\d+\.\d+\.\d+-/.test(tag))
  ) {
    throw new Error(
      `Expected a public GitHub release for ${tag}. Check the tag, draft and prerelease settings before retrying.`
    );
  }
  return release;
}

export async function readPublicRelease(read, tag) {
  try {
    return requirePublicRelease(await read(), tag);
  } catch (error) {
    const diagnostic = [error.message, error.stderr, error.result?.stderr].join(
      '\n'
    );
    if (/\(HTTP 404\)/.test(diagnostic)) {
      return null;
    }
    throw error;
  }
}

export async function createOrFindRelease({ create, read, tag }) {
  let created;
  try {
    created = await create();
  } catch (error) {
    // A generic 422 can also mean invalid input. Only an exact public
    // release confirms the previous write landed.
    try {
      requirePublicRelease(await read(), tag);
      return false;
    } catch {
      throw error;
    }
  }
  requirePublicRelease(created, tag);
  return true;
}

export async function findReleaseId(read, tag) {
  const release = await readPublicRelease(read, tag);
  return release ? String(release.id) : null;
}
