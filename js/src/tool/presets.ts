import z from 'zod';
import path from 'node:path';
import { Tool } from './tool';
import { BashTool } from './bash';
import { ReadTool } from './read';
import { WriteTool } from './write';
import { TodoWriteTool } from './todo';
import { PatchTool } from './patch';
import { WebSearchTool } from './websearch';
import { ExecCommand, WriteStdin } from './exec';
import { Instance } from '../project/instance';
import { FileTime } from '../file/time';
import { Bom } from '../util/bom';
import { Permission } from '../permission';
import { Bus } from '../bus';
import { File } from '../file';

export const presetNames = ['current', 'opencode', 'codex', 'pi'] as const;
export type ToolPreset = (typeof presetNames)[number];

// Keep authorization in terms of the underlying capability, including aliases.
export const capabilities: Record<string, string> = {
  exec_command: 'bash',
  write_stdin: 'bash',
  apply_patch: 'patch',
  view_image: 'read',
  update_plan: 'todowrite',
  web_search: 'websearch',
};

const file = z.string().min(1);
const positive = z.int().positive().optional();

const piRead = Tool.define('read', {
  description: 'Read a file or image. Line offsets start at 1.',
  parameters: z.object({ path: file, offset: positive, limit: positive }),
  async execute(args, ctx) {
    return (await ReadTool.init()).execute(
      {
        filePath: args.path,
        offset: (args.offset ?? 1) - 1,
        limit: args.limit,
      },
      ctx
    );
  },
});
const piWrite = Tool.define('write', {
  description: 'Create or replace a file.',
  parameters: z.object({ path: file, content: z.string() }),
  async execute(args, ctx) {
    return (await WriteTool.init()).execute(
      { filePath: args.path, content: args.content },
      ctx
    );
  },
});
const piBash = Tool.define('bash', {
  description: 'Run a shell command. Timeout in seconds.',
  parameters: z.object({
    command: z.string(),
    timeout: z.number().positive().optional(),
  }),
  async execute(args, ctx) {
    return (await BashTool.init()).execute(
      {
        command: args.command,
        timeout: args.timeout && Math.ceil(args.timeout * 1000),
      },
      ctx
    );
  },
});

const change = z.object({ oldText: z.string().min(1), newText: z.string() });
const piEdit = Tool.define('edit', {
  description:
    'Replace unique, non-overlapping spans in the original file in one write.',
  parameters: z.object({
    path: file,
    edits: z.array(change).min(1).optional(),
    oldText: change.shape.oldText.optional(),
    newText: z.string().optional(),
  }),
  async execute(args, ctx) {
    const edits = args.edits ?? [change.parse(args)];
    const filePath = path.resolve(Instance.directory, args.path);
    await Permission.check({
      type: 'edit',
      title: filePath,
      sessionID: ctx.sessionID,
      messageID: ctx.messageID,
      callID: ctx.callID,
      metadata: { filePath },
    });
    return FileTime.withLock(filePath, async () => {
      const { text, bom } = await Bom.readFile(filePath);
      // Match in LF space and splice in original byte order to preserve mixed endings.
      const normalized = text.replaceAll('\r\n', '\n');
      const spans = edits
        .map(({ oldText, newText }) => {
          const needle = oldText.replaceAll('\r\n', '\n');
          const start = normalized.indexOf(needle);
          if (start < 0 || normalized.indexOf(needle, start + 1) !== -1)
            throw new Error('oldText must match exactly once');
          return { start, end: start + needle.length, newText };
        })
        .sort((a, b) => a.start - b.start);
      let offset = 0,
        raw = 0;
      function advance(to: number) {
        while (offset < to) {
          raw += text.startsWith('\r\n', raw) ? 2 : 1;
          offset++;
        }
        return raw;
      }
      const output: string[] = [];
      for (const span of spans) {
        if (span.start < offset) throw new Error('Overlapping edits');
        output.push(text.slice(raw, advance(span.start)));
        const end = advance(span.end);
        const ending = text.includes('\r\n') ? '\r\n' : '\n';
        output.push(span.newText.replace(/\r?\n/g, ending));
        raw = end;
      }
      output.push(text.slice(raw));
      ctx.abort.throwIfAborted();
      await Bun.write(filePath, Bom.join(output.join(''), bom));
      FileTime.read(ctx.sessionID, filePath);
      await Bus.publish(File.Event.Edited, { file: filePath });
      return {
        title: args.path,
        output: 'Applied ' + spans.length + ' edits.',
        metadata: { filePath },
      };
    });
  },
});

const plan = Tool.define('update_plan', {
  description:
    'Update the ordered task plan. Mark at most one step in progress.',
  parameters: z.object({
    explanation: z.string().optional(),
    plan: z.array(
      z.object({
        step: z.string(),
        status: z.enum(['pending', 'in_progress', 'completed']),
      })
    ),
  }),
  async execute({ plan }, ctx) {
    if (plan.filter((p) => p.status === 'in_progress').length > 1)
      throw new Error('Only one step may be in progress');
    return (await TodoWriteTool.init()).execute(
      {
        todos: plan.map(({ step, status }, index) => ({
          id: String(index + 1),
          content: step,
          status,
          priority: 'medium',
        })),
      },
      ctx
    );
  },
});

const image = Tool.define('view_image', {
  description: 'Inspect a local image by path.',
  parameters: z.object({
    path: file,
    detail: z.enum(['original', 'auto', 'high', 'low']).optional(),
  }),
  async execute({ path }, ctx) {
    return (await ReadTool.init()).execute({ filePath: path }, ctx);
  },
});
const patch = Tool.define('apply_patch', {
  description:
    'Apply *** Begin Patch through *** End Patch with *** Add File:, *** Delete File: or *** Update File: and @@ context hunks.',
  parameters: z.object({
    input: z.string().optional(),
    patchText: z.string().optional(),
  }),
  async execute(args, ctx) {
    return (await PatchTool.init()).execute(
      { patchText: args.input ?? args.patchText ?? '' },
      ctx
    );
  },
});

export function selectTools(
  preset: ToolPreset,
  tools: Tool.Info[]
): Tool.Info[] {
  if (preset === 'current') return tools;
  const internal = tools.filter((t) => t.id === 'invalid');
  if (preset === 'pi') return [...internal, piRead, piBash, piEdit, piWrite];
  if (preset === 'codex')
    return [
      ...internal,
      ExecCommand,
      WriteStdin,
      patch,
      plan,
      image,
      { ...WebSearchTool, id: 'web_search' },
    ];
  if (preset === 'opencode')
    return [
      ...tools.filter(
        (t) => !['batch', 'todoread', 'codesearch', 'list'].includes(t.id)
      ),
      patch,
    ];
  throw new Error('Unknown tool preset ' + preset);
}
