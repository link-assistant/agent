import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { URL } from 'node:url';
import { Identifier } from '../src/id/id.ts';

test('CodeQL regressions in ID generators, the spawn experiment and the badge check', () => {
  const read = (file) =>
    readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
  expect(Identifier.ascending('session')).toMatch(
    /^ses_[0-9a-f]{12}[a-zA-Z0-9]{14}$/
  );
  expect(read('js/src/id/id.ts')).not.toContain('% 62');
  expect(read('js/src/session/agent.js')).not.toContain('Math.random(');
  expect(read('experiments/test-spawned-process.js')).toContain(
    "execFileSync('bun', [testScriptPath])"
  );
  expect(
    read('docs/case-studies/issue-58/template-format-release-notes.mjs')
  ).toContain('![npm version](https://img.shields.io/');
});

test('successful CodeQL execution alone cannot pass missing, malformed or non-clean SARIF', async () => {
  const { checkCodeqlResults } =
    await import('../../scripts/check-codeql-results.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'sarif-'));
  const verify = () => checkCodeqlResults(dir, () => {});
  try {
    expect(verify).toThrow('Missing');
    const run = { tool: { driver: { name: 'CodeQL' } }, results: [] };
    const save = (data) =>
      writeFileSync(
        join(dir, 'audit.sarif'),
        JSON.stringify({ version: '2.1.0', runs: [data] })
      );
    save(run);
    expect(verify()).toBe(1);
    for (const changed of [
      { results: null },
      { results: [{ ruleId: 'example' }] },
      { invocations: [{ executionSuccessful: false }] },
      {
        invocations: [
          {
            executionSuccessful: true,
            toolExecutionNotifications: [
              { level: 'warning', message: { text: 'source missing' } },
            ],
          },
        ],
      },
    ]) {
      save({ ...run, ...changed });
      expect(verify).toThrow();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
