// A generic 403 does not identify the repository setting. Report only what
// the compare endpoint proves. Both lockfile audits still run independently.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { describe, githubApi, HttpError } from './github-api.mjs';

export async function graphAvailable(
  request,
  env,
  trace = console.error,
  notice = () => {}
) {
  const pr = env.GITHUB_EVENT_NAME === 'pull_request';
  const base = pr ? env.BASE_SHA : env.GITHUB_BEFORE_SHA;
  const head = pr ? env.HEAD_SHA : env.GITHUB_SHA;
  if (![base, head].every((sha) => /^[0-9a-f]{40}$/.test(sha))) {
    throw new Error('Missing comparison commit for dependency review');
  }
  try {
    const result = await request(
      'GET',
      `/repos/${env.GITHUB_REPOSITORY}/dependency-graph/compare/${base}...${head}`
    );
    if (
      !Array.isArray(result) ||
      !result.every((change) =>
        ['added', 'removed'].includes(change?.change_type)
      )
    ) {
      throw new Error('Malformed dependency comparison');
    }
    return true;
  } catch (error) {
    if (env.DEPENDENCY_GRAPH_DEBUG === '1') {
      trace(`[dependency-graph] ${describe(error)}`);
    }
    if (
      !(error instanceof HttpError) ||
      ![403, 404].includes(error.status) ||
      /rate limit/i.test(error.body)
    ) {
      throw error;
    }
    const message = `Dependency comparison unavailable (HTTP ${error.status}). Verify Actions contents read access and enable Dependency graph under Settings → Code security. Both lockfile audits remain required.`;
    if (!pr) {
      throw new Error(message, { cause: error });
    }
    notice(`::notice::${message}`);
    return false;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const request = githubApi({
    token: process.env.GITHUB_TOKEN,
    apiUrl: process.env.GITHUB_API_URL,
  });
  const available = await graphAvailable(
    request,
    process.env,
    console.error,
    console.log
  );
  appendFileSync(process.env.GITHUB_OUTPUT, `available=${available}\n`);
}
