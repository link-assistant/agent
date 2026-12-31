import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';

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
