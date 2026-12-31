import { execFileSync } from 'node:child_process';

// A rerun may see successful pushes newer than its event, including its own SHA.
export function greenBase(workflow, before, head, repo, run = execFileSync) {
  if (!repo || !/^(?!0+$)[a-f0-9]{40}$/.test(before)) {
    return null;
  }
  try {
    const ancestor = (a, b) => {
      try {
        run('git', ['merge-base', '--is-ancestor', a, b], { stdio: 'ignore' });
        return true;
      } catch {
        return false;
      }
    };
    if (!ancestor(before, head)) {
      return null;
    }
    for (let page = 1; page <= 10; page++) {
      const results = JSON.parse(
        run(
          'gh',
          [
            'api',
            `repos/${repo}/actions/workflows/${workflow}.yml/runs?branch=main&event=push&status=success&per_page=100&page=${page}`,
            '--jq',
            '[.workflow_runs[].head_sha]',
          ],
          { encoding: 'utf8' }
        )
      );
      if (!Array.isArray(results)) {
        return null;
      }
      for (const sha of results) {
        if (
          /^[a-f0-9]{40}$/.test(sha) &&
          sha !== head &&
          ancestor(sha, before)
        ) {
          return sha;
        }
      }
      if (results.length < 100) {
        break;
      }
    }
  } catch {
    console.warn('Successful push comparison unavailable');
  }
  return null;
}
