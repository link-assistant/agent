import z from 'zod';
import { Tool } from './tool';
import { BashTool } from './bash';
import { Instance } from '../project/instance';

interface Command {
  owner: string;
  command: string;
  controller: AbortController;
  output: string;
  result?: Tool.Result;
  done: Promise<void>;
  notify?: () => void;
  write?: (input: string) => Promise<void>;
}

// Keep a bounded set of pipe sessions. The existing shell runner owns
// permission checks, process-tree cancellation, decoding and time limits.
const commands = Instance.state(
  () => new Map<number, Command>(),
  async (jobs) => {
    for (const job of jobs.values()) job.controller.abort();
    await Promise.all(Array.from(jobs.values(), (job) => job.done));
    jobs.clear();
  }
);
let sequence = 0;
const limits = {
  yield_time_ms: z.int().nonnegative().optional(),
  max_output_tokens: z.int().positive().optional(),
};
async function poll(id: number, job: Command, wait = 10000, max = 10000) {
  if (job.notify) throw new Error('Command already has a waiting reader');
  if (!job.result)
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.min(wait, 30000));
      job.notify = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  job.notify = undefined;
  const result = job.result;
  if (result) commands().delete(id);
  const output = job.output.slice(-Math.min(max * 4, 30000));
  job.output = '';
  const metadata = {
    command: job.command,
    output,
    session_id: result ? undefined : id,
    exit: result?.metadata.exit,
  };
  return {
    title: job.command,
    metadata,
    isError: result?.isError,
    output: JSON.stringify({ ...metadata, exit_code: metadata.exit }),
  };
}

export const ExecCommand = Tool.define('exec_command', {
  description:
    'Run a shell command using pipes. Use write_stdin with the returned session_id while it runs.',
  parameters: z.object({
    cmd: z.string().min(1),
    workdir: z.string().optional(),
    tty: z.literal(false).optional(),
    ...limits,
  }),
  async execute(args, ctx) {
    const jobs = commands();
    if (jobs.size >= 16) {
      for (const [id, job] of jobs) {
        if (job.result && !job.notify) {
          jobs.delete(id);
          break;
        }
      }
    }
    if (jobs.size >= 16)
      throw new Error('Collect pending commands with write_stdin first');
    const id = ++sequence;
    const job: Command = {
      owner: ctx.sessionID,
      command: args.cmd,
      controller: new AbortController(),
      output: '',
      done: Promise.resolve(),
    };
    jobs.set(id, job);
    const abort = AbortSignal.any([job.controller.signal, ctx.abort]);
    job.done = BashTool.init()
      .then((tool) =>
        tool.execute(
          { command: args.cmd, timeout: 600000 },
          {
            ...ctx,
            abort,
            metadata: () => {},
            extra: {
              ...ctx.extra,
              pipe: {
                workdir: args.workdir,
                onData(text: string) {
                  job.output = (job.output + text).slice(-30000);
                },
                onInput(write: Command['write']) {
                  job.write = write;
                },
              },
            },
          }
        )
      )
      .then((result) => {
        job.result = result;
        if (result.isError && !job.output) job.output = result.output;
      })
      .catch((error) => {
        job.output = String(error);
        job.result = {
          title: args.cmd,
          metadata: { exit: null },
          output: job.output,
          isError: true,
        };
      })
      .finally(() => {
        job.write = undefined;
        job.notify?.();
      });
    return poll(id, job, args.yield_time_ms, args.max_output_tokens);
  },
});
export const WriteStdin = Tool.define('write_stdin', {
  description:
    'Send text to a running command, or poll for output with empty chars.',
  parameters: z.object({ session_id: z.int(), chars: z.string(), ...limits }),
  async execute(args, ctx) {
    const job = commands().get(args.session_id);
    if (!job || job.owner !== ctx.sessionID)
      throw new Error('Unknown session_id');
    if (args.chars && !job.result) {
      if (!job.write) throw new Error('Command input is not ready yet');
      await job.write(args.chars);
    }
    return poll(
      args.session_id,
      job,
      args.yield_time_ms,
      args.max_output_tokens
    );
  },
});
