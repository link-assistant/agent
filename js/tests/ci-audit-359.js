import { requiredJobs } from '../../scripts/required-jobs.mjs';
import { greenBase } from '../../scripts/green-base.mjs';
import { codeChanged } from '../../scripts/detect-ci-changes.mjs';
import { validatePackReport } from '../../scripts/check-npm-tarball-size.mjs';
import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';

import { graphAvailable } from '../../scripts/check-dependency-graph.mjs';
import { HttpError } from '../../scripts/github-api.mjs';
import { parseNpmResult } from '../../scripts/check-npm-freshness.mjs';

const read = (file) =>
  readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8').replaceAll(
    '\r\n',
    '\n'
  );

test('Cargo audit enforces warnings and both experiment binaries have a crate graph', () => {
  expect(read('.github/workflows/security.yml')).toContain(
    'cargo audit --file Cargo.lock --deny warnings'
  );
  const lock = read('rust/Cargo.lock');
  expect(lock).not.toContain('name = "chrono"');
  expect(lock).not.toContain('name = "pin-project-lite"\nversion = "0.2.17"');
  const experiments = read('experiments/issue-335/bash-web/rust/Cargo.toml');
  for (const bin of ['pipe_deadlock', 'truncate_panic']) {
    expect(experiments).toContain(`path = "${bin}.rs"`);
  }
});

test('the built-in Secretlint preset needs no deprecated package', () => {
  const workflow = read('.github/workflows/js.yml');
  expect(workflow).toMatch(/-p secretlint@\d+\.\d+\.\d+ secretlint/);
  expect(workflow).not.toContain('-p @secretlint/');
  expect(read('.secretlintrc.json')).toContain(
    '@secretlint/secretlint-rule-preset-recommend'
  );
});

test('both lockfiles exclude obsolete parser peers and affected transitive pins', () => {
  const npm = JSON.parse(read('js/package-lock.json')).packages;
  const bun = read('js/bun.lock');
  for (const [name, version] of [
    ['cross-spawn', '7.0.6'],
    ['semver', '7.7.4'],
    ['web-tree-sitter', '0.25.10'],
  ]) {
    expect(
      Object.entries(npm).some(
        ([path, entry]) =>
          path.endsWith(`node_modules/${name}`) && entry.version === version
      )
    ).toBe(false);
    expect(bun).not.toContain(`["${name}@${version}"`);
  }
  expect(npm['node_modules/@opentui/core']).toBeUndefined();
});

test('dependency comparison distinguishes access issues from invalid or transient replies', async () => {
  const env = {
    GITHUB_EVENT_NAME: 'pull_request',
    BASE_SHA: 'a'.repeat(40),
    HEAD_SHA: 'b'.repeat(40),
  };
  expect(await graphAvailable(() => [], env)).toBe(true);
  await expect(graphAvailable(() => ({}), env)).rejects.toThrow('Malformed');
  const denied = () => {
    throw new HttpError(403, 'Forbidden', {
      requestId: 'trace-359',
      body: 'private',
    });
  };
  const traces = [];
  const trace = (message) => traces.push(message);
  expect(await graphAvailable(denied, env, trace)).toBe(false);
  expect(traces).toHaveLength(0);
  await graphAvailable(denied, { ...env, DEPENDENCY_GRAPH_DEBUG: '1' }, trace);
  expect(traces[0]).toContain('trace-359');
  expect(traces[0]).not.toContain('private');
  await expect(
    graphAvailable(() => {
      throw new HttpError(403, 'Forbidden', {
        body: 'API rate limit exceeded',
      });
    }, env)
  ).rejects.toThrow('HTTP 403');
  await expect(
    graphAvailable(denied, {
      GITHUB_EVENT_NAME: 'push',
      GITHUB_BEFORE_SHA: env.BASE_SHA,
      GITHUB_SHA: env.HEAD_SHA,
    })
  ).rejects.toThrow('enable Dependency graph');
  for (const status of [429, 500]) {
    await expect(
      graphAvailable(() => {
        throw new HttpError(status);
      }, env)
    ).rejects.toThrow(`HTTP ${status}`);
  }
});

test('empty or failed npm responses cannot silently confirm freshness', () => {
  expect(parseNpmResult('outdated', { status: 0, stdout: '{}' })).toEqual({});
  for (const stdout of ['', '{}', '[]', 'null']) {
    expect(() => parseNpmResult('outdated', { status: 1, stdout })).toThrow();
  }
  expect(() =>
    parseNpmResult('view', { status: 1, stdout: '"1.0.0"' })
  ).toThrow();
});

test('the last successful ancestor covers failures missed by the last push', () => {
  const [before, head, green, diverged] = ['a', 'b', 'c', 'd'].map((letter) =>
    letter.repeat(40)
  );
  const run = (command, args) => {
    if (command === 'gh') {
      return JSON.stringify([head, diverged, green]);
    }
    if (args.includes(diverged)) {
      throw new Error('unrelated');
    }
  };
  expect(greenBase('rust', before, head, 'owner/repo', run)).toBe(green);
  expect(
    greenBase('js', before, head, 'owner/repo', () => {
      throw new Error('force push');
    })
  ).toBeNull();
  expect(
    codeChanged(['experiments/issue-322/verify-bash-parser.mjs'], 'js')
  ).toBe(true);
});

test('full validation, draft and release gates distinguish required jobs from legitimate skips', () => {
  const needs = { 'detect-changes': { outputs: { 'code-changed': 'true' } } };
  for (const policy of ['js', 'rust']) {
    const pr = { STATUS_POLICY: policy, GITHUB_EVENT_NAME: 'pull_request' };
    const heavy = policy === 'js' ? 'package-install' : 'build';
    expect(requiredJobs(needs, pr)).toContain(heavy);
    expect(requiredJobs(needs, { ...pr, DRAFT_CHECK: 'true' })).not.toContain(
      heavy
    );
    expect(requiredJobs(needs, { ...pr, DRAFT_CHECK: 'true' })).toContain(
      'test'
    );
    expect(() => requiredJobs({}, pr)).toThrow('code-changed');
    const main = {
      ...pr,
      GITHUB_REF: 'refs/heads/main',
      GITHUB_EVENT_NAME: 'push',
    };
    expect(requiredJobs(needs, main)).toContain(
      policy === 'js' ? 'release' : 'auto-release'
    );
    expect(
      requiredJobs(needs, {
        ...main,
        GITHUB_EVENT_NAME: 'workflow_dispatch',
        RELEASE_MODE: 'checks',
      })
    ).not.toContain(policy === 'js' ? 'instant-release' : 'manual-release');
  }
});

test('compressed size gate fails on missing, malformed or oversized package evidence', () => {
  const pack = { size: 10, files: [{ path: 'main.js', size: 20 }] };
  expect(validatePackReport([pack], 10)).toEqual([pack]);
  expect(() => validatePackReport([pack], 9)).toThrow('main.js');
  for (const result of [[], [{}], [{ ...pack, files: [] }]]) {
    expect(() => validatePackReport(result)).toThrow();
  }
});

test('both full pipelines budget the archive that would be published', () => {
  expect(read('.github/workflows/js.yml')).toContain(
    'node scripts/check-npm-tarball-size.mjs'
  );
  const rust = read('.github/workflows/rust.yml');
  expect(rust).toContain('cargo package --locked --no-verify');
  expect(rust).toContain('bytes == 0 || bytes > 10 * 1024 * 1024');
});
