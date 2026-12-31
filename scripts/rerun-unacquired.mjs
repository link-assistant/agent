#!/usr/bin/env node
/**
 * Find the jobs of a workflow run that GitHub never started, and rerun them.
 *
 * When no hosted runner can be acquired (usually macOS arm64 under capacity
 * constraints) GitHub gives up with "The job was not acquired by Runner of
 * type hosted even after multiple attempts". The job ends `cancelled` or
 * `failure` with no runner name and no steps: no code ran, so the result
 * says nothing about the commit.
 *
 * Adapted from link-foundation/js-ai-driven-development-pipeline-template
 * (f9bf9e0). Rerun only confirmed capacity failures and dependent gates,
 * at most twice. Never check out or execute code from the triggering run.
 */
import { readFileSync } from 'node:fs';
import { URLSearchParams, pathToFileURL } from 'node:url';
import { describe, githubApi } from './github-api.mjs';

export const GATE_JOBS = ['Pipeline Status'];
export const MAX_ATTEMPTS = 3;
const PASSED = new Set(['success', 'skipped', 'neutral']);

function neverStarted(job) {
  return (
    (job?.conclusion === 'cancelled' || job?.conclusion === 'failure') &&
    [null, 0].includes(job.runner_id) &&
    [null, ''].includes(job.runner_name) &&
    Array.isArray(job.steps) &&
    job.steps.length === 0
  );
}

// Cancellation alone is ambiguous. Only trust GitHub's check-run message.
export function isUnacquired(job) {
  return (
    neverStarted(job) &&
    Array.isArray(job.annotations) &&
    job.annotations.some(
      ({ message }) =>
        typeof message === 'string' &&
        /^The job was not acquired by Runner of type hosted even after multiple attempts\.?$/i.test(
          message.trim()
        )
    )
  );
}

function failedGateStep(job) {
  if (job.conclusion !== 'failure' || !Array.isArray(job.steps)) {
    return false;
  }
  const failed = job.steps.filter(
    (step) => !['success', 'skipped'].includes(step.conclusion)
  );
  return (
    failed.length === 1 &&
    failed[0].conclusion === 'failure' &&
    failed[0].name ===
      'Fail the run when a required job was cancelled or failed'
  );
}

function aggregateFailure(job) {
  return (
    failedGateStep(job) &&
    Array.isArray(job.annotations) &&
    job.annotations.some(
      ({ message }) =>
        typeof message === 'string' &&
        /^Pipeline failed\. Failing jobs: [a-zA-Z0-9_, -]+$|^Pipeline has cancelled jobs: [a-zA-Z0-9_, -]+\. No newer run replaced them;/.test(
          message
        )
    )
  );
}

function assignedWithoutSteps(job) {
  return (
    ['cancelled', 'failure', 'timed_out'].includes(job.conclusion) &&
    Number.isSafeInteger(job.runner_id) &&
    job.runner_id > 0 &&
    job.runner_group_name === 'GitHub Actions' &&
    /^GitHub Actions \d+$/.test(job.runner_name) &&
    Array.isArray(job.steps) &&
    job.steps.length === 0
  );
}

async function confirmAcquisitionFailures(request, repository, jobs) {
  const results = jobs.map((job) => ({ ...job }));
  for (const job of results.filter(
    (j) => neverStarted(j) || assignedWithoutSteps(j) || failedGateStep(j)
  )) {
    const id = job.check_run_url?.match(/\/check-runs\/(\d+)$/)?.[1];
    job.annotations = [];
    if (!id) {
      continue;
    }
    for (let page = 1; ; page++) {
      if (page > 100) {
        throw new Error('Pagination limit exceeded for annotations');
      }
      job.annotations = await request(
        'GET',
        `/repos/${repository}/check-runs/${id}/annotations?per_page=100&page=${page}`
      );
      if (
        !Array.isArray(job.annotations) ||
        job.annotations.some((item) => typeof item?.message !== 'string')
      ) {
        throw new Error('Malformed check annotations');
      }
      if (
        job.annotations.length < 100 ||
        isUnacquired(job) ||
        aggregateFailure(job)
      ) {
        break;
      }
    }
  }
  return results;
}

/**
 * Split the failed jobs of one attempt.
 * @returns {{unacquired: string[], failed: string[]}} `failed` are the jobs
 *   that block rerunning, including unrelated cancellations.
 */
export function classifyJobs(jobs, { gateJobs = GATE_JOBS } = {}) {
  const unacquired = [];
  const failed = [];
  const assignedTimeouts = [];
  for (const job of jobs) {
    if (isUnacquired(job)) {
      unacquired.push(job.name);
    } else if (
      !PASSED.has(job.conclusion) &&
      (!gateJobs.includes(job.name) || !aggregateFailure(job))
    ) {
      if (
        assignedWithoutSteps(job) &&
        job.annotations?.some(
          (a) =>
            a.annotation_level === 'failure' &&
            /^The job has exceeded the maximum execution time of [\dhms]+\.?$/.test(
              a.message
            )
        )
      ) {
        assignedTimeouts.push(job.name);
      }
      failed.push(job.name);
    }
  }
  return { unacquired, failed, assignedTimeouts };
}

async function completeList(request, path, key) {
  const records = [];
  const ids = new Set();
  let total;
  for (let page = 1; page <= 100; page++) {
    const body = await request('GET', `${path}per_page=100&page=${page}`);
    const batch = body?.[key];
    total ??= body?.total_count;
    checkPage(total, body, batch, records, key);
    for (const item of batch) {
      if (!Number.isSafeInteger(item?.id) || item.id <= 0 || ids.has(item.id)) {
        throw new Error(`Invalid or duplicate id in ${key}`);
      }
      ids.add(item.id);
      records.push(item);
    }
    if (records.length === total) {
      return records;
    }
  }
  throw new Error(`Pagination limit exceeded for ${key}`);
}

export function listJobs(request, { repository, runId, attempt }) {
  return completeList(
    request,
    `/repos/${repository}/actions/runs/${runId}/attempts/${attempt}/jobs?`,
    'jobs'
  );
}

/** Why the run must be left alone, or '' when it can be rerun. */
async function reasonToSkip(request, repository, run, maxAttempts) {
  if (
    run.conclusion !== 'failure' ||
    !Number.isSafeInteger(run.id) ||
    !Number.isSafeInteger(run.workflow_id)
  ) {
    return `the run concluded ${run.conclusion}, not failure`;
  }
  if (run.run_attempt >= maxAttempts) {
    return `attempt ${run.run_attempt} reached the limit of ${maxAttempts}`;
  }
  const current = await request(
    'GET',
    `/repos/${repository}/actions/runs/${run.id}`
  );
  if (
    current.status !== 'completed' ||
    current.run_attempt !== run.run_attempt ||
    current.head_sha !== run.head_sha
  ) {
    return `the run was already rerun (attempt ${current.run_attempt}, ${current.status})`;
  }
  if (
    !run.head_branch ||
    !run.workflow_id ||
    !run.event ||
    !Number.isFinite(Date.parse(run.created_at)) ||
    !run.head_sha ||
    !Number.isSafeInteger(run.run_attempt) ||
    run.run_attempt < 1 ||
    !Number.isSafeInteger(run.run_number)
  ) {
    return 'missing run identity';
  }
  const query = new URLSearchParams({
    branch: run.head_branch,
    event: run.event,
    created: `>=${run.created_at}`,
  });
  const latest = await completeList(
    request,
    `/repos/${repository}/actions/workflows/${run.workflow_id}/runs?${query}&`,
    'workflow_runs'
  );
  return checkLatest(latest, run);
}

/**
 * Decide on and perform the rerun of one completed run.
 * @returns {Promise<{action: 'rerun'|'skip', reason: string, unacquired: string[], failed: string[]}>}
 */
export async function rerunUnacquired({
  request,
  repository,
  run,
  maxAttempts = MAX_ATTEMPTS,
  gateJobs = GATE_JOBS,
  log = console.log,
}) {
  if (process.env.PIPELINE_STATUS_VERBOSE === '1') {
    log(`Inspecting workflow ${run.workflow_id} at ${run.head_sha}`);
  }
  const label = `${run.name ?? 'workflow'} run ${run.id} attempt ${run.run_attempt}`;
  let reason = await reasonToSkip(request, repository, run, maxAttempts);
  let unacquired = [];
  let failed = [];
  if (!reason) {
    const jobs = await listJobs(request, {
      repository,
      runId: run.id,
      attempt: run.run_attempt,
    });
    const checked = await confirmAcquisitionFailures(request, repository, jobs);
    const classification = classifyJobs(checked, { gateJobs });
    ({ unacquired, failed } = classification);
    if (classification.assignedTimeouts.length) {
      log(
        `Assigned hosted runner timed out with no recorded steps. Inspect manually: ${classification.assignedTimeouts.join(
          ', '
        )}`
      );
    }
    if (unacquired.length === 0) {
      reason = 'no confirmed hosted runner acquisition failure';
    } else if (failed.length > 0) {
      reason = `${failed.join(', ')} failed or was cancelled for another reason`;
    }
  }
  if (unacquired.length > 0) {
    log(
      `::notice title=Hosted runner not acquired::${label}: ${unacquired.join(', ')}. GitHub could not provide a runner; no code ran.`
    );
  }
  if (reason) {
    log(`Not rerunning ${label}: ${reason}.`);
    return { action: 'skip', reason, unacquired, failed };
  }
  await request(
    'POST',
    `/repos/${repository}/actions/runs/${run.id}/rerun-failed-jobs`
  );
  log(
    `Reran the failed jobs of ${label} (${unacquired.join(', ')} and their dependents).`
  );
  return { action: 'rerun', reason: '', unacquired, failed };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { workflow_run: run } = JSON.parse(
    readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')
  );
  rerunUnacquired({
    request: githubApi({
      token: process.env.GITHUB_TOKEN,
      apiUrl: process.env.GITHUB_API_URL,
    }),
    repository: process.env.GITHUB_REPOSITORY,
    run,
  }).catch((error) => {
    console.error(describe(error));
    process.exitCode = 1;
  });
}

function checkPage(total, body, batch, records, key) {
  if (
    !Number.isSafeInteger(total) ||
    total < 0 ||
    total !== body?.total_count ||
    !Array.isArray(batch) ||
    batch.length !== Math.min(100, total - records.length)
  ) {
    throw new Error(`Incomplete or inconsistent ${key}`);
  }
}

function checkLatest(latest, run) {
  for (const candidate of latest) {
    if (
      candidate.head_branch !== run.head_branch ||
      candidate.workflow_id !== run.workflow_id ||
      candidate.event !== run.event ||
      !Number.isSafeInteger(candidate.run_number)
    ) {
      return 'ambiguous workflow listing';
    }
    if (candidate.run_number > run.run_number) {
      return `newer run ${candidate.id} of ${run.head_branch} supersedes it`;
    }
  }
  const newest = latest.filter(
    (candidate) => candidate.run_number === run.run_number
  );
  if (
    newest.length !== 1 ||
    newest[0].id !== run.id ||
    newest[0].head_sha !== run.head_sha ||
    newest[0].run_attempt !== run.run_attempt
  ) {
    return 'cannot confirm latest run';
  }
  return '';
}
