import { expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { URL } from 'node:url';
import { rerunUnacquired } from '../../scripts/rerun-unacquired.mjs';

// Replay #359 using GitHub's actual attempt and check annotations. No network.
const evidence = (path) =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../dev/log/issues/359/pulls/360/main/${path}.json`,
        import.meta.url
      )
    )
  );
const run = evidence('run');
const attempt = evidence('rust-attempt');
const mac = attempt.find((job) => job.name === 'Test (macos-15)');
const gate = attempt.find((job) => job.name === 'Pipeline Status');
const repository = 'link-assistant/agent';

async function replay({
  jobs = attempt,
  latest = [run],
  current = run,
  event = run,
  annotations = {},
  count = jobs.length,
} = {}) {
  const posts = [];
  const request = (method, path) => {
    if (method === 'POST') {
      posts.push(path);
      return {};
    }
    if (path.includes('/annotations?')) {
      const id = path.split('/').at(-2);
      return annotations[id] ?? evidence(`${id}.annotations`);
    }
    if (path.includes('/jobs?')) {
      return { total_count: count, jobs };
    }
    if (path.includes('/workflows/')) {
      return { total_count: latest.length, workflow_runs: latest };
    }
    return current;
  };
  await rerunUnacquired({ request, repository, run: event, log: () => {} });
  return posts;
}

test('replay Rust run 52954800489 including its dependent status failure', async () => {
  expect(await replay()).toEqual([
    `/repos/${repository}/actions/runs/${run.id}/rerun-failed-jobs`,
  ]);
});

test('no replay for a stale, exhausted, ambiguous or incomplete run', async () => {
  for (const input of [
    { current: { ...run, run_attempt: 2 } },
    { event: { ...run, run_attempt: 3 } },
    { event: { ...run, conclusion: 'cancelled' } },
    { latest: [] },
    { latest: [run, { ...run, id: 2, run_number: run.run_number + 1 }] },
    { annotations: { [mac.id]: [] } },
    { annotations: { [gate.id]: [] } },
    { jobs: [{ ...mac, runner_id: 32, runner_name: 'assigned' }] },
    { jobs: [{ ...mac, steps: [{ name: 'test', conclusion: 'failure' }] }] },
    {
      jobs: [
        ...attempt,
        {
          id: 42,
          name: 'lint',
          conclusion: 'failure',
          steps: [{ name: 'lint', conclusion: 'failure' }],
        },
      ],
    },
    {
      jobs: [
        mac,
        { ...gate, steps: [{ name: 'Checkout', conclusion: 'failure' }] },
      ],
    },
  ]) {
    expect(await replay(input)).toEqual([]);
  }
  await expect(replay({ annotations: { [mac.id]: {} } })).rejects.toThrow(
    'Malformed'
  );
  await expect(
    replay({
      annotations: { [mac.id]: Array(100).fill({ message: 'no match' }) },
    })
  ).rejects.toThrow('Pagination limit');
  await expect(replay({ count: attempt.length + 1 })).rejects.toThrow(
    'Incomplete'
  );
});

test('trusted recovery covers every other workflow and never checks out PR code', () => {
  const dir = new URL('../../.github/workflows/', import.meta.url);
  const read = (file) =>
    readFileSync(new URL(file, dir), 'utf8').replaceAll('\r\n', '\n');
  const recovery = read('rerun-unacquired.yml');
  const names = readdirSync(dir)
    .filter((f) => f.endsWith('.yml'))
    .map((f) => read(f).split('\n')[0].slice(6));
  for (const name of names) {
    expect(recovery.includes(`      - ${name}\n`)).toBe(
      name !== 'Rerun unacquired jobs'
    );
  }
  expect(recovery).not.toContain('workflow_run.head');
  expect(recovery.match(/ref: \$\{\{ github.sha \}\}/g)).toHaveLength(2);
  expect(recovery).toContain('persist-credentials: false');
});
