import { expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeLine } from 'lino-objects-codec';
import {
  historyRecords,
  removeHistory,
  writeHistory,
  writeCheckpoints,
} from '../src/session/history-file';
import {
  historyOptions,
  historyWindow,
  type HistoryOptions,
} from '../src/session/history-window';
import type { MessageV2 } from '../src/session/message-v2';

const options: HistoryOptions = {
  format: 'jsonl',
  standard: 'unified-opencode',
  mode: 'continuous',
  minMessages: 1,
  contextPercent: 50,
};
const sessionID = 'ses_test';
function message(id: string, text: string, role = 'user') {
  return {
    info: {
      id,
      sessionID,
      role,
      time: { created: 100 },
      ...(role === 'assistant' && {
        providerID: 'mock',
        modelID: 'model',
        mode: 'build',
      }),
    },
    parts: [{ type: 'text', text }],
  } as MessageV2.WithParts;
}
const messages = ['aaaa', 'bbbb', 'cccc', 'dddd', 'eeee'].map((text, i) =>
  message('m' + i, text)
);

test('continuous keeps the largest fitting suffix, with soft minimum, hard maximum and fixed costs', () => {
  // Each message costs five tokens, with ten left after system and tools.
  const result = historyWindow(messages, options, 40, 10);
  expect(result.messages).toEqual(messages.slice(-2));
  expect(result.estimatedInputTokens).toBe(20);
  expect(
    historyWindow(messages, { ...options, minMessages: 3 }, 10, 12).messages
  ).toEqual(messages.slice(-3));
  expect(
    historyWindow(messages, { ...options, maxMessages: 2 }, null, 0).messages
  ).toEqual(messages.slice(-2));
  expect(historyWindow(messages, options, 0, 0).messages).toEqual(messages);
});

test('reset clears the old prefix at the threshold and grows again without resurrecting it', () => {
  const visible = (n: number) =>
    historyWindow(messages.slice(0, n), { ...options, mode: 'reset' }, 30, 0)
      .messages;
  expect(visible(2)).toEqual(messages.slice(0, 2));
  expect(visible(3)).toEqual(messages.slice(2, 3));
  expect(visible(4)).toEqual(messages.slice(2, 4));
  expect(visible(5)).toEqual(messages.slice(4));
  const turns = [
    messages[0],
    message('reply', 'bbbb', 'assistant'),
    messages[2],
  ];
  expect(
    historyWindow(turns, { ...options, mode: 'reset' }, 20, 0).messages
  ).toEqual(turns.slice(-1));
});

test('history requires explicit opt-in and rejects invalid bounds', () => {
  expect(historyOptions({})).toBeUndefined();
  const argv = {
    'conversation-history-as-a-file-link': true,
    'conversation-history-context-percent': 50,
    'conversation-history-min-messages': 2,
  };
  for (const value of [0, -1, 101, NaN]) {
    expect(() =>
      historyOptions({ ...argv, 'conversation-history-context-percent': value })
    ).toThrow('percent');
  }
  expect(() =>
    historyOptions({ ...argv, 'conversation-history-min-messages': 1.5 })
  ).toThrow('min-messages');
  expect(() =>
    historyOptions({ ...argv, 'conversation-history-max-messages': 1 })
  ).toThrow('max-messages');
});

const assistant = message('msg_a', 'done', 'assistant');
assistant.parts.unshift(
  { type: 'reasoning', text: 'thinking' } as MessageV2.ReasoningPart,
  {
    type: 'tool',
    tool: 'read',
    callID: 'call',
    state: {
      status: 'completed',
      input: { filePath: 'notes' },
      output: 'result',
    },
  } as MessageV2.ToolPart
);
const transcript = [message('msg_u', '雪\n"hello"'), assistant];

test('history maps reasoning and paired tool calls to Codex and Pi and preserves unified source records', () => {
  const records = (standard: HistoryOptions['standard']) =>
    Array.from(historyRecords(transcript, standard, '/test')) as any[];
  const codex = records('codex');
  expect(codex.map((row) => row.payload.type)).toEqual([
    'message',
    'reasoning',
    'function_call',
    'function_call_output',
    'message',
  ]);
  expect(codex[0].payload.content[0].type).toBe('input_text');
  expect(codex[2].payload).toMatchObject({
    name: 'read',
    call_id: 'call',
    arguments: '{"filePath":"notes"}',
  });
  expect(codex[3].payload).toMatchObject({ call_id: 'call', output: 'result' });
  expect(codex[4].payload.content[0].type).toBe('output_text');
  const pi = records('pi');
  expect(pi[0]).toMatchObject({ type: 'session', version: 3, id: sessionID });
  expect(pi[1].parentId).toBeNull();
  expect(pi[2].parentId).toBe(pi[1].id);
  expect(pi[2].message.content[1]).toMatchObject({
    type: 'toolCall',
    id: 'call',
  });
  expect(pi[3].message).toMatchObject({
    role: 'toolResult',
    toolCallId: 'call',
  });
  expect(pi[3].parentId).toBe(pi[2].id);
  for (const standard of ['unified-pi', 'unified-codex'] as const)
    expect(
      records(standard)
        .map((r) => r.agent)
        .filter(Boolean)
    ).toEqual(transcript);
  expect(records('opencode')[1].info.agent).toBe('build');
  for (const standard of ['unified', 'unified-opencode'] as const)
    expect(records(standard)).toEqual(transcript);
});

test('private snapshots replace previous records, round trip every encoding and reject path traversal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'history-'));
  try {
    for (const format of ['json', 'jsonl', 'lino'] as const) {
      const file = await writeHistory(dir, sessionID, dir, messages, {
        ...options,
        format,
      });
      expect(
        await writeHistory(dir, sessionID, dir, transcript, {
          ...options,
          format,
        })
      ).toBe(file);
      const data = await readFile(file, 'utf8');
      const rows =
        format === 'json'
          ? JSON.parse(data)
          : data
              .trimEnd()
              .split('\n')
              .map((notation) =>
                format === 'lino'
                  ? decodeLine({ notation })
                  : JSON.parse(notation)
              );
      expect(rows).toEqual(transcript);
      if (process.platform !== 'win32')
        expect((await stat(file)).mode & 0o777).toBe(0o600);
    }
    await expect(
      writeHistory(dir, 'ses/../../bad', dir, [], options)
    ).rejects.toThrow('Invalid');
    expect(await readdir(dir)).toHaveLength(3);
    const large = [message('long', '雪'.repeat(66000)), ...transcript];
    const other = await writeHistory(dir, 'ses_test2', dir, large, {
      ...options,
      format: 'json',
    });
    await removeHistory(dir, sessionID);
    expect(await readdir(dir)).toHaveLength(1);
    expect(JSON.parse(await readFile(other, 'utf8'))).toEqual(large);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('reverting past the last saved checkpoint clears only this session’s index', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'checkpoints-'));
  try {
    const records = [
      { number: 1, messageID: 'msg_1', created: 1, summary: 'one\ntwo' },
    ];
    const file = await writeCheckpoints(dir, sessionID, records);
    const other = await writeCheckpoints(dir, 'ses_other', records);
    expect(JSON.parse(await readFile(file!, 'utf8'))).toEqual(records[0]);
    if (process.platform !== 'win32')
      expect((await stat(file!)).mode & 0o777).toBe(0o600);
    await expect(writeCheckpoints(dir, 'ses/../../bad', [])).rejects.toThrow(
      'Invalid'
    );
    expect(await writeCheckpoints(dir, sessionID, [])).toBeUndefined();
    expect(await Bun.file(file!).exists()).toBe(false);
    expect(await Bun.file(other!).exists()).toBe(true);
    await removeHistory(dir, 'ses_other');
    expect(await readdir(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
