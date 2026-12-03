import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sharedOption } from '../../js/src/config/shared-options.js';

const sourceDir = process.argv[2];
if (!sourceDir) {
  throw new Error('Pass the Hive Mind src directory as the first argument.');
}
const { parseCliArgumentsWithLino } = await import(
  pathToFileURL(resolve(sourceDir, 'cli-arguments.lib.mjs')).href
);

const parse = (argv) =>
  parseCliArgumentsWithLino({
    argv: ['node', 'solve', ...argv],
    commandName: 'solve',
    lenv: { enabled: false },
    createYargsConfig: (yargs) =>
      yargs
        .option('verbose', { ...sharedOption('verbose'), alias: 'v' })
        .option('dry-run', { ...sharedOption('dry-run'), alias: 'n' })
        .option('model', {
          ...sharedOption('model'),
          alias: ['m', 'worker-model'],
        })
        .option('resume', sharedOption('resume')),
  });

const defaults = parse([]);
assert.equal(defaults.verbose, false);
assert.equal(defaults.dryRun, false);
const parsed = parse([
  '-v',
  '-n',
  '--worker-model',
  'formal-ai',
  '-r',
  'ses_legacy',
]);
assert.equal(parsed.verbose, true);
assert.equal(parsed.dryRun, true);
assert.equal(parsed.model, 'formal-ai');
assert.equal(parsed.resume, 'ses_legacy');
console.log(
  'Hive Mind resolved all four shared options through lino-arguments.'
);
