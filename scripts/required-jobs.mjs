// A skipped job is green on GitHub. Allow only skips explained by the event,
// the selected package and the checks requested for this revision.
import { pathToFileURL } from 'node:url';

export function requiredJobs(needs, env) {
  const policy = env.STATUS_POLICY;
  const event = env.GITHUB_EVENT_NAME;
  const pr = event === 'pull_request';
  const main = env.GITHUB_REF === 'refs/heads/main';
  if (policy === 'security') {
    return [
      'npm-audit',
      'cargo-audit',
      'codeql',
      ...(['pull_request', 'push'].includes(event)
        ? ['dependency-review']
        : []),
    ];
  }
  if (!['js', 'rust'].includes(policy)) {
    return Object.keys(needs);
  }
  const js = policy === 'js';
  const jobs = ['detect-changes'];
  if (pr) {
    jobs.push(js ? 'changeset-check' : 'changelog-check');
  }
  const changed = needs['detect-changes']?.outputs?.['code-changed'];
  if (!['true', 'false'].includes(changed)) {
    throw new Error('Missing or invalid code-changed selection');
  }
  if (changed === 'false') {
    return jobs;
  }
  if (js || (main && ['push', 'workflow_dispatch'].includes(event))) {
    jobs.push('release-preflight');
  }
  jobs.push('lint', 'test');
  if (env.DRAFT_CHECK !== 'true') {
    jobs.push(...(js ? ['verbose-integration', 'package-install'] : ['build']));
  }
  if (main && event === 'push') {
    jobs.push(js ? 'release' : 'auto-release');
  }
  if (event === 'workflow_dispatch') {
    if (js && env.RELEASE_MODE === 'changeset-pr') {
      jobs.push('changeset-pr');
    }
    if (main && env.RELEASE_MODE === (js ? 'instant' : 'release')) {
      jobs.push(js ? 'instant-release' : 'manual-release');
    }
  }
  return jobs;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const needs = JSON.parse(process.env.NEEDS_JSON);
  const missed = requiredJobs(needs, process.env).filter(
    (job) => needs[job]?.result !== 'success'
  );
  if (missed.length) {
    console.error(`::error::Required jobs did not run: ${missed.join(', ')}`);
    process.exitCode = 1;
  }
}
