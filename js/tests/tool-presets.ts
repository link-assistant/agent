import { expect, test } from 'bun:test';
import {
  symlink,
  stat,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Instance } from '../src/project/instance';
import { ToolRegistry } from '../src/tool/registry';
import { selectTools, type ToolPreset } from '../src/tool/presets';
import { initConfig, resetConfig } from '../src/config/config';

const tools = (preset: ToolPreset) =>
  selectTools(preset, ToolRegistry.builtins());
const ids = (preset: ToolPreset) =>
  tools(preset)
    .map((t) => t.id)
    .filter((id) => id !== 'invalid');
test('headless presets are independent of protocol and respect capability denials', () => {
  expect(ids('current')).toContain('batch');
  expect(ids('pi')).toEqual(['read', 'bash', 'edit', 'write']);
  expect(ids('codex')).toEqual([
    'exec_command',
    'write_stdin',
    'apply_patch',
    'update_plan',
    'view_image',
    'web_search',
  ]);
  expect(ids('opencode')).toContain('apply_patch');
  expect(ids('opencode')).not.toContain('batch');
  try {
    initConfig([
      'node',
      'test',
      '--tool-preset',
      'codex',
      '--read-only',
      '--disable-tools',
      'read',
    ]);
    for (const id of [
      'exec_command',
      'write_stdin',
      'apply_patch',
      'view_image',
    ])
      expect(ToolRegistry.deniedTools().has(id)).toBe(true);
  } finally {
    resetConfig();
  }
});

async function workspace(fn: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(tmpdir(), 'agent-presets-'));
  try {
    await Instance.provide({
      directory,
      fn: async () => {
        try {
          await fn(directory);
        } finally {
          await Instance.dispose();
        }
      },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
async function invoke(
  preset: ToolPreset,
  id: string,
  args: object,
  sessionID = 'ses_test'
) {
  const tool = await tools(preset)
    .find((t) => t.id === id)!
    .init();
  return tool.execute(args, {
    sessionID,
    messageID: 'msg_test',
    agent: 'build',
    abort: new AbortController().signal,
    metadata() {},
  });
}

test('Pi edits are disjoint, preserve BOM and CRLF, and reject ambiguous edits before writing', () =>
  workspace(async (dir) => {
    const name = path.join(dir, 'a');
    await writeFile(name, '\ufeffone\r\ntwo\r\nthree\r\n');
    const edit = (edits: object[]) =>
      invoke('pi', 'edit', { path: 'a', edits });
    await edit([
      { oldText: 'three', newText: 'one' },
      { oldText: 'one', newText: 'one\nmore' },
    ]);
    const expected = '\ufeffone\r\nmore\r\ntwo\r\none\r\n';
    expect(await readFile(name, 'utf8')).toBe(expected);
    await expect(edit([{ oldText: 'one', newText: 'x' }])).rejects.toThrow(
      /exactly once/
    );
    await expect(
      edit([
        { oldText: 'more', newText: 'x' },
        { oldText: 'more\ntwo', newText: 'y' },
      ])
    ).rejects.toThrow(/Overlapping/);
    expect(await readFile(name, 'utf8')).toBe(expected);
  }));
test('Codex patch handles adds, context, EOF, failed preflight and deletion', () =>
  workspace(async (dir) => {
    const patch = (body: string) =>
      invoke('codex', 'apply_patch', {
        input: '*** Begin Patch\n' + body + '\n*** End Patch',
      });
    const name = path.join(dir, 'a');
    await patch('*** Add File: a\n+first\n+last');
    await patch('*** Update File: a\n@@\n first\n-last\n+end\n*** End of File');
    await expect(
      patch('*** Delete File: a\n*** Delete File: missing')
    ).rejects.toThrow();
    await expect(patch('*** Add File: a\n+bad')).rejects.toThrow();
    expect(await readFile(name, 'utf8')).toBe('first\nend\n');
    if (process.platform !== 'win32') {
      await symlink('missing', path.join(dir, 'link'));
      await expect(
        patch('*** Delete File: a\n*** Add File: link\n+bad')
      ).rejects.toThrow(/already exists/);
      expect(await Bun.file(path.join(dir, 'missing')).exists()).toBe(false);
      expect(await Bun.file(name).exists()).toBe(true);
    }
    await expect(
      patch('*** Delete File: a\n*** Add File: b\nmissing plus')
    ).rejects.toThrow(/Invalid/);
    await expect(
      patch('*** Update File: a\n@@\n-first\ninvalid line')
    ).rejects.toThrow(/Invalid/);
    await expect(
      patch('*** Delete File: a\n*** Wrong File: c')
    ).rejects.toThrow(/Invalid/);
    expect(await readFile(name, 'utf8')).toBe('first\nend\n');
    await patch('*** Delete File: a');
    expect(await Bun.file(name).exists()).toBe(false);
  }));
test.skipIf(process.platform === 'win32')(
  'Codex pipe session accepts input only from its owner and is collected on exit',
  () =>
    workspace(async () => {
      const start = await invoke('codex', 'exec_command', {
        cmd: 'read -r v; printf "answer=%s" "$v"',
        yield_time_ms: 150,
      });
      const { session_id } = JSON.parse(start.output);
      expect(session_id).toBeNumber();
      const input = { session_id, chars: 'hello\n', yield_time_ms: 1500 };
      await expect(
        invoke('codex', 'write_stdin', input, 'ses_other')
      ).rejects.toThrow(/Unknown/);
      const end = await invoke('codex', 'write_stdin', input);
      expect(JSON.parse(end.output)).toMatchObject({
        exit_code: 0,
        output: 'answer=hello',
      });
      await expect(invoke('codex', 'write_stdin', input)).rejects.toThrow(
        /Unknown/
      );
    }),
  6000
);

test('patch uses the approved snapshot and moves unchanged bytes without adding a newline', () =>
  workspace(async (dir) => {
    const from = path.join(dir, 'original');
    await writeFile(from, '\ufeffhead\r\ntail');
    const patch = (body: string) =>
      invoke('codex', 'apply_patch', {
        input: '*** Begin Patch\n' + body + '\n*** End Patch',
      });
    await patch('*** Update File: original\n*** Move to: moved');
    const file = path.join(dir, 'moved');
    expect(await readFile(file, 'utf8')).toBe('\ufeffhead\r\ntail');
    await patch('*** Update File: moved\n@@\n head\n-tail\n+updated');
    expect(await readFile(file, 'utf8')).toBe('\ufeffhead\r\nupdated\r\n');
  }));

test('tools catalogue honors the environment preset and explicit overrides', async () => {
  const catalogue = async (...args: string[]) => {
    const child = Bun.spawn(
      [process.execPath, 'src/index.js', 'tools', ...args],
      {
        cwd: import.meta.dir + '/..',
        env: { ...process.env, LINK_ASSISTANT_AGENT_TOOL_PRESET: 'pi' },
        stdout: 'pipe',
      }
    );
    const text = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    return text;
  };
  const pi = await catalogue();
  expect(pi).toContain('agent.tool.bash:');
  expect(pi).not.toContain('agent.tool.websearch:');
  const codex = await catalogue('--tool-preset', 'codex');
  expect(codex).toContain('agent.tool.exec_command:');
  expect(codex).not.toContain('agent.tool.bash:');
}, 15000);

test('patch moves preserve non-UTF-8 bytes and executable permissions', () =>
  workspace(async (dir) => {
    const from = path.join(dir, 'original');
    const to = path.join(dir, 'moved');
    const bytes = Buffer.from([0xff, 0x00, 0x80, 0x0a]);
    await writeFile(from, bytes, { mode: 0o700 });
    const mode = (await stat(from)).mode;
    await invoke('codex', 'apply_patch', {
      input:
        '*** Begin Patch\n*** Update File: original\n*** Move to: moved\n*** End Patch',
    });
    expect(await readFile(to)).toEqual(bytes);
    expect((await stat(to)).mode).toBe(mode);
    expect(await Bun.file(from).exists()).toBe(false);
  }));
