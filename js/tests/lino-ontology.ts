import { test, expect } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeConfig } from 'lino-arguments';
import { sharedOption } from '../src/config/shared-options';
import { Identifier } from '../src/id/id';
import { formatDuplets, parseDuplets, readValue } from '../src/lino/duplets';
import { buildToolCatalogue } from '../src/tool/catalogue';

test('publishes the built-in prompts, schema constraints, and tool availability as duplets', async () => {
  const notation = await buildToolCatalogue();
  expect(notation).toBe(
    await Bun.file(
      new URL('../src/tool/catalogue.lino', import.meta.url)
    ).text()
  );
  const links = parseDuplets(notation);
  expect(parseDuplets(formatDuplets(links))).toEqual(links);
  const toolNames = [...links.values()]
    .filter(([source]) => source === 'agent.tool')
    .map(([, target]) => target);
  expect(toolNames).toHaveLength(17);
  expect(links.get('agent.tool.patch.availability')).toEqual([
    'agent.tool-availability',
    'agent.tool.internal',
  ]);
  expect(links.get('agent.tool.bash.read-only')).toEqual([
    'agent.tool-read-only',
    'agent.denied',
  ]);
  const todoReadPrompt = await Bun.file(
    new URL('../src/tool/todoread.txt', import.meta.url)
  ).text();
  expect(readValue(links, 'agent.tool.todoread.prompt')).toBe(
    todoReadPrompt.replaceAll('\r\n', '\n')
  );
  expect(readValue(links, 'agent.tool.task.parameters')).toMatchObject({
    type: 'object',
    required: ['description', 'prompt', 'subagent_type'],
    properties: { session_id: { type: 'string' } },
  });
});

test('shareable definitions preserve lino-arguments resolution and the resume alias', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'shared-lino-config-'));
  try {
    const parse = (argv: string[], env: Record<string, string>) =>
      makeConfig({
        cwd,
        argv: ['node', 'solve', ...argv],
        env: { values: env },
        yargs: ({ yargs, getenv }) =>
          yargs
            .option('verbose', {
              ...sharedOption('verbose'),
              default: getenv('VERBOSE', false),
            })
            .option('resume', sharedOption('resume'))
            .option('model', sharedOption('model'))
            .option('dry-run', sharedOption('dry-run')),
      });

    expect(parse([], {}).verbose).toBe(false);
    await writeFile(join(cwd, '.lenv'), 'VERBOSE: true\n');
    expect(parse([], {}).verbose).toBe(true);
    expect(parse([], { VERBOSE: 'false' }).verbose).toBe(false);
    expect(
      parse(
        ['--verbose', '-r', 'ses_legacy', '--model', 'formal-ai', '--dry-run'],
        { VERBOSE: 'false' }
      )
    ).toMatchObject({
      verbose: true,
      resume: 'ses_legacy',
      model: 'formal-ai',
      dryRun: true,
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('record addresses depend on immutable structure and distinct occurrences stay distinct', () => {
  expect(Identifier.address('part', 'msg_parent', 'input', '0')).toMatch(
    /^prt_[a-f0-9]{64}$/
  );
  expect(Identifier.address('part', 'msg_parent', 'input', '0')).toBe(
    Identifier.address('part', 'msg_parent', 'input', '0')
  );
  expect(Identifier.address('part', 'msg_parent', 'input', '0')).not.toBe(
    Identifier.address('part', 'msg_other', 'input', '0')
  );
  expect(Identifier.occurrence('message', 'ses_parent', 'user')).not.toBe(
    Identifier.occurrence('message', 'ses_parent', 'user')
  );
});

test('migration, cross-session links, history, fork, revert, and deletion use the normal session APIs', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-lino-test-'));
  try {
    const experiment = new URL(
      '../../experiments/issue-347/session-roundtrip.ts',
      import.meta.url
    );
    const process = Bun.spawn([Bun.which('bun')!, fileURLToPath(experiment)], {
      cwd: directory,
      env: {
        ...Bun.env,
        XDG_DATA_HOME: join(directory, 'data'),
        XDG_CACHE_HOME: join(directory, 'cache'),
        XDG_CONFIG_HOME: join(directory, 'config'),
        XDG_STATE_HOME: join(directory, 'state'),
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [, stdout, stderr] = await Promise.all([
      process.exited,
      new Response(process.stdout).text(),
      new Response(process.stderr).text(),
    ]);
    expect(process.exitCode, stdout + stderr).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
