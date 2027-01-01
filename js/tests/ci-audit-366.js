import { requireFormattedRelease } from '../../scripts/release-badge.mjs';
import { checkStoredAnalysis } from '../../scripts/check-stored-analysis.mjs';
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { isPackageVersionPublished } from '../../scripts/npm-registry.mjs';
import { buildAuthFailureGuidance } from '../../scripts/publish-failure-classifier.mjs';
import {
  isAlreadyPublishedError,
  publishWithRetry,
} from '../../scripts/publish-retry.mjs';
import { jsReleaseSummary } from '../../scripts/js-release-summary.mjs';

const name = '@link-assistant/agent';
const version = '0.33.0';
const read = (file) =>
  readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const present = (data) => ({ status: 200, ok: true, json: async () => data });

test('replays run 53120952224 through the recorded npm publication time', async () => {
  let elapsed = 0;
  let publishes = 0;
  const result = await publishWithRetry({
    publish: async () => {
      publishes++;
      return { success: true };
    },
    verify: async () => elapsed >= 1215152,
    sleepFn: async (ms) => {
      elapsed += ms;
    },
  });
  expect(publishes).toBe(1);
  expect(result.success).toBe(true);
  expect(elapsed).toBeLessThan(1300000);
});

test('automatic and instant publish budgets contain the full verification window', async () => {
  let elapsed = 0;
  const result = await publishWithRetry({
    publish: async () => ({ success: true }),
    verify: async () => false,
    sleepFn: async (ms) => {
      elapsed += ms;
    },
  });
  expect(result.success).toBe(false);
  expect(result.error.message).toContain('unknown');
  expect(elapsed).toBeGreaterThanOrEqual(1500000);
  const jobs = read('.github/workflows/js.yml')
    .split(/^ {2}[\w-]+:\s*$/m)
    .filter((job) => job.includes('node scripts/publish-to-npm.mjs'));
  expect(jobs).toHaveLength(2);
  for (const job of jobs) {
    const budget = Number(
      job.match(/budget-warning.sh (\d+) "npm publish"/)[1]
    );
    expect(budget * 1000).toBeGreaterThan(elapsed);
    expect(Number(job.match(/timeout-minutes: (\d+)/)[1]) * 60).toBeGreaterThan(
      budget + 300
    );
  }
});

test('a staged npm conflict verifies without another write', async () => {
  const result = await publishWithRetry({
    publish: async () => ({
      success: false,
      output: 'E409 Cannot publish over previously staged version',
    }),
    verify: async () => true,
    sleepFn: async () => {},
  });
  expect(result.success).toBe(true);
  expect(result.publishAttempts).toBe(1);
  expect(result.publishCommandSucceeded).toBe(false);
});

test('a lost response tolerates propagation without another upload', async () => {
  let probes = 0;
  const result = await publishWithRetry({
    publish: async () => ({
      success: false,
      error: new Error('connection reset'),
    }),
    verify: async () => ++probes === 3,
    sleepFn: async () => {},
  });
  expect(result.success).toBe(true);
  expect(result.publishAttempts).toBe(1);
});

test('a registry outage cannot be reported as a missing version', async () => {
  const result = await publishWithRetry({
    publish: async () => ({ success: true }),
    verify: async () => {
      throw new Error('HTTP 503');
    },
    sleepFn: async () => {},
    verifyOptions: { attempts: 2 },
  });
  expect(result.success).toBe(false);
  expect(result.error.message).toContain('HTTP 503');
  expect(result.publishAttempts).toBe(1);
  expect(
    jsReleaseSummary({
      publishCommandSucceeded: true,
      publishOutcome: 'failure',
    })
  ).toContain('unverified');
});

test('the registry probe checks the exact version and omits the private registry URL', async () => {
  const traces = [];
  const options = {
    registryUrl: 'https://registry.example/private/',
    fetchFn: async (url, init) => {
      expect(new URL(url).pathname).toBe(
        '/private/@link-assistant%2Fagent/0.33.0'
      );
      expect(init.headers['cache-control']).toBe('no-cache');
      expect(init.signal).toBeDefined();
      return present({ name, version });
    },
    trace: (line) => traces.push(line),
    debug: false,
  };
  expect(await isPackageVersionPublished(name, version, options)).toBe(true);
  expect(traces).toHaveLength(0);
  await isPackageVersionPublished(name, version, { ...options, debug: true });
  expect(traces[0]).toContain('200');
  expect(traces[0]).not.toContain('private');
  for (const doc of [
    {},
    { name, version: '0.32.0' },
    { name: 'another', version },
    { versions: { [version]: {} } },
  ]) {
    await expect(
      isPackageVersionPublished(name, version, {
        fetchFn: async () => present(doc),
      })
    ).rejects.toThrow('Invalid npm version');
  }
});

test('both lockfiles resolve the same direct glob, hono, ignore and minimatch versions', () => {
  const npm = JSON.parse(read('js/package-lock.json')).packages;
  const bun = read('js/bun.lock');
  for (const dep of ['glob', 'hono', 'ignore', 'minimatch']) {
    const resolved = npm[`node_modules/${dep}`].version;
    expect(bun).toContain(`["${dep}@${resolved}"`);
  }
});

test('a zero-package status does not turn authentication failure into a conflict', () => {
  expect(
    isAlreadyPublishedError('0 packages are already published.\nnpm error 403')
  ).toBe(false);
  expect(buildAuthFailureGuidance(name)).toContain('js.yml');
  expect(buildAuthFailureGuidance(name)).not.toContain('NPM_TOKEN');
});

test('a failed pre-retry registry read forbids another upload', async () => {
  const result = await publishWithRetry({
    publish: async () => ({
      success: false,
      error: new Error('command failed'),
    }),
    verify: async () => {
      throw new Error('HTTP 503');
    },
    sleepFn: async () => {},
  });
  expect(result.success).toBe(false);
  expect(result.publishAttempts).toBe(1);
  expect(result.error.verificationFailed).toBe(true);
});

test('summaries cannot infer release completion from skipped or cancelled formatting', () => {
  for (const formatOutcome of ['skipped', 'cancelled']) {
    expect(
      jsReleaseSummary({
        published: true,
        publishOutcome: 'success',
        createOutcome: 'success',
        formatOutcome,
      })
    ).toContain('incomplete');
  }
});

test('CodeQL requires the same upload and merge commit on every page', async () => {
  const valid = { sarif_id: 'upload', commit_sha: 'merge', error: '' };
  const check = (request) =>
    checkStoredAnalysis(request, 'org/repo', 'upload', 'merge');
  await check(async () => [valid]);
  for (const rows of [
    [],
    [{}],
    [{ ...valid, sarif_id: 'other' }],
    [{ ...valid, commit_sha: 'base' }],
  ]) {
    await expect(check(async () => rows)).rejects.toThrow();
  }
  await expect(
    check(async (method, path) => {
      expect(method).toBe('GET');
      expect(path).toContain('sarif_id=upload');
      return path.endsWith('page=1')
        ? Array(100).fill(valid)
        : [{ ...valid, error: 'processing failed' }];
    })
  ).rejects.toThrow('processing failed');
  expect(read('.github/workflows/security.yml')).toContain(
    'steps.analyze.outputs.sarif-id'
  );
});

test('both Rust workflows require affirmative registry verification', () => {
  const workflow = read('.github/workflows/rust.yml');
  expect(workflow).not.toContain('steps.publish.outcome');
  expect(
    workflow.match(/steps.publish.outputs.published == 'true'/g)
  ).toHaveLength(4);
  expect(read('scripts/publish-to-crates.mjs')).not.toContain(
    'treating as published'
  );
});

test('release updates must confirm the expected page and badge', () => {
  const page = { id: 42, body: 'notes\n\n---\n\nbadge' };
  requireFormattedRelease(page, '42', 'badge');
  for (const invalid of [
    null,
    { ...page, id: 43 },
    { ...page, body: 'notes' },
  ]) {
    expect(() => requireFormattedRelease(invalid, '42', 'badge')).toThrow();
  }
});
