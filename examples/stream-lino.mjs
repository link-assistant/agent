// Run from a checkout with dependencies installed in js/.
// node examples/stream-lino.mjs pi
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';

const require = createRequire(new URL('../js/package.json', import.meta.url));
const { encodeLine, decodeLine } = await import(
  pathToFileURL(require.resolve('lino-objects-codec')).href
);
const [protocol = 'opencode', bun = 'bun'] = process.argv.slice(2);
const child = spawn(
  bun,
  [
    'src/index.js',
    '--dry-run',
    '--no-server',
    '--protocol',
    protocol,
    '--wire-format',
    'lino',
  ],
  {
    cwd: new URL('../js/', import.meta.url),
    stdio: ['pipe', 'pipe', 'inherit'],
  }
);
const closed = once(child, 'close');
const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
const send = (message) =>
  child.stdin.write(encodeLine({ obj: { message } }) + '\n');
const answers = [];

try {
  if (process.env.DEBUG_DUPLEX) console.error('client.start', process.version);
  send('one');
  for await (const line of lines) {
    const frame = decodeLine({ notation: line });
    if (process.env.DEBUG_DUPLEX) console.error(frame.type);
    const answer =
      frame.type === 'text'
        ? frame.part.text
        : frame.type === 'item.completed'
          ? frame.item.text
          : frame.type === 'agent_end'
            ? frame.messages.at(-1).content[0].text
            : undefined;
    if (!answer) continue;
    answers.push(answer);
    if (answers.length === 1) send('two');
    if (answers.length === 2) child.stdin.end();
  }
  if (process.env.DEBUG_DUPLEX) console.error('client.eof');
  const [code] = await closed;
  if (code !== 0) throw new Error('Agent exited with code ' + code);
  console.log(JSON.stringify(answers));
} finally {
  lines.close();
  if (child.exitCode === null) child.kill();
}
