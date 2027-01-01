import { expect, test } from 'bun:test';
import { Evaluator, Lexer, Parser, data } from '@actions/expressions';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { requiredJobs } from '../../scripts/required-jobs.mjs';

const workflow = readFileSync(
  new URL('../../.github/workflows/rust.yml', import.meta.url),
  'utf8'
);
const { jobs } = Bun.YAML.parse(workflow);
const main = 'refs/heads/main';
const preflight = 'release-preflight';

function runs(job, context) {
  const source = jobs[job].if
    .replace(/^\$\{\{|\}\}$/g, '')
    .replace('cancelled()', 'false');
  const { tokens } = new Lexer(source).lex();
  const expr = new Parser(tokens, Object.keys(context), []).parse();
  return (
    new Evaluator(expr, JSON.parse(JSON.stringify(context), data.reviver))
      .evaluate()
      .coerceString() === 'true'
  );
}

test('only main can access credentials and checks mode requires a probe without publishing', () => {
  for (const [event, ref, mode, expected] of [
    ['pull_request', 'refs/pull/362/merge', '', []],
    ['workflow_dispatch', 'refs/heads/branch', 'release', []],
    ['workflow_dispatch', main, 'checks', [preflight]],
    ['workflow_dispatch', main, 'release', [preflight, 'manual-release']],
    ['push', main, '', [preflight, 'auto-release']],
  ]) {
    const success = { result: 'success' };
    const needs = {
      'detect-changes': { outputs: { 'code-changed': 'true' } },
      'changelog-check': success,
      [preflight]: expected.includes(preflight)
        ? success
        : { result: 'skipped' },
      lint: success,
      test: success,
      build: success,
    };
    const context = {
      github: { ref, event_name: event },
      inputs: { release_mode: mode },
      needs,
    };
    const privileged = Object.keys(jobs).filter(
      (job) => jobs[job].permissions?.['id-token'] === 'write'
    );
    expect(privileged.filter((job) => runs(job, context))).toEqual(expected);
    expect(runs('lint', context)).toBe(true);
    const required = requiredJobs(needs, {
      STATUS_POLICY: 'rust',
      GITHUB_REF: ref,
      GITHUB_EVENT_NAME: event,
      RELEASE_MODE: mode,
    });
    expect(privileged.filter((job) => required.includes(job))).toEqual(
      expected
    );
    if (ref === main) {
      needs[preflight] = { result: 'failure' };
      expect(runs('lint', context)).toBe(false);
      expect(runs('manual-release', context)).toBe(false);
      expect(runs('auto-release', context)).toBe(false);
    }
  }
});

test('both publishers and preflight use the shared scripts without a variable gate or standalone auth action', () => {
  expect(workflow).not.toMatch(
    /CRATES_IO_TRUSTED_PUBLISHING|crates-io-auth-action/
  );
  for (const job of [preflight, 'auto-release', 'manual-release']) {
    const steps = jobs[job].steps.filter(
      (step) => step.env?.CARGO_REGISTRY_TOKEN
    );
    expect(steps).toHaveLength(1);
    expect(steps[0].env.CARGO_REGISTRY_TOKEN).toBe(
      '${{ secrets.CARGO_REGISTRY_TOKEN }}'
    );
    expect(steps[0].env.CARGO_TOKEN).toBe('${{ secrets.CARGO_TOKEN }}');
    if (job === preflight) {
      expect(steps[0].env.PREFLIGHT_MODE).toBe('release');
      expect(steps[0].if).toBeUndefined();
      expect(steps[0].run).toBe('node scripts/release-preflight.mjs crates');
    } else {
      expect(steps[0].run).toContain('node scripts/publish-to-crates.mjs');
    }
  }
});
