// Adapted from link-foundation/js-ai-driven-development-pipeline-template (aebec09).
import { pathToFileURL } from 'node:url';
import { githubApi } from './github-api.mjs';

export async function checkStoredAnalysis(request, repository, id, sha) {
  if (!id || !sha) {
    throw new Error('Missing CodeQL SARIF ID or commit');
  }
  for (let page = 1; ; page++) {
    const rows = await request(
      'GET',
      `/repos/${
        repository
      }/code-scanning/analyses?sarif_id=${encodeURIComponent(
        id
      )}&per_page=100&page=${page}`
    );
    if (!Array.isArray(rows) || (page === 1 && !rows.length)) {
      throw new Error(`Missing stored CodeQL analysis for ${id}`);
    }
    for (const row of rows) {
      if (
        row?.sarif_id !== id ||
        row.commit_sha !== sha ||
        ![null, ''].includes(row.error)
      ) {
        throw new Error(
          `Invalid stored analysis for ${id} at ${sha}: ${
            row?.error || 'unexpected upload or commit'
          }`
        );
      }
    }
    if (rows.length < 100) {
      return;
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const env = process.env;
  await checkStoredAnalysis(
    githubApi({ token: env.GITHUB_TOKEN, apiUrl: env.GITHUB_API_URL }),
    env.GITHUB_REPOSITORY,
    env.SARIF_ID,
    env.GITHUB_SHA
  );
}
