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
