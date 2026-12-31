import { expect, test } from 'bun:test';
import { Evaluator, Lexer, Parser, data } from '@actions/expressions';
import { readFileSync, readdirSync } from 'node:fs';
import { URL } from 'node:url';
import { rerunUnacquired } from '../../scripts/rerun-unacquired.mjs';

// Replay #359 using GitHub's actual attempt and check annotations. No network.
const evidence = (path, folder = 'main') =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../dev/log/issues/359/pulls/360/${folder}/${path}.json`,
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
  folder = 'main',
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
      return annotations[id] ?? evidence(`${id}.annotations`, folder);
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

test('replay the JS PR failure after the log-only push', async () => {
  const event = evidence('js-run', 'pr');
  const jobs = evidence('js-attempt', 'pr');
  expect(
    await replay({ event, jobs, current: event, latest: [event], folder: 'pr' })
  ).toEqual([
    `/repos/${repository}/actions/runs/53005554152/rerun-failed-jobs`,
  ]);
});

// Evaluate the workflow itself so a routing regression fails before merge.
function runnerFor(workflow) {
  const url = new URL(
    `../../.github/workflows/${workflow}.yml`,
    import.meta.url
  );
  const { jobs } = Bun.YAML.parse(readFileSync(url, 'utf8'));
  const source = jobs.test['runs-on'].trim().slice(3, -2);
  const { tokens } = new Lexer(source).lex();
  const expr = new Parser(tokens, ['github', 'matrix'], []).parse();
  return (event, attempt, actor = 'github-actions[bot]', os = 'macos-15') => {
    const context = {
      matrix: { os },
      github: {
        event_name: event,
        run_attempt: String(attempt),
        triggering_actor: actor,
      },
    };
    return new Evaluator(
      expr,
      JSON.parse(JSON.stringify(context), data.reviver)
    )
      .evaluate()
      .coerceString();
  };
}

for (const workflow of ['js', 'rust', 'integration-tests']) {
  test(`${workflow} preserves platform checks and switches macOS pools on recovery`, () => {
    const runner = runnerFor(workflow);
    const events =
      workflow === 'integration-tests'
        ? ['workflow_dispatch']
        : ['pull_request', 'push', 'workflow_dispatch'];
    for (const event of events) {
      const pr = event === 'pull_request';
      const first = pr ? 'macos-15-intel' : 'macos-15';
      expect(runner(event, 1, 'user')).toBe(first);
      expect(runner(event, 2, 'user')).toBe(first);
      expect(runner(event, 1)).toBe(first);
      expect(runner(event, 2)).toBe(pr ? 'macos-15' : 'macos-15-intel');
      expect(runner(event, 3)).toBe('macos-26-intel');
      for (const os of ['ubuntu-24.04', 'windows-2025']) {
        expect(runner(event, 2, 'github-actions[bot]', os)).toBe(os);
      }
    }
  });
}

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
