import { ReadableStream } from 'node:stream/web';
import { expect, test } from 'bun:test';
import { PassThrough } from 'node:stream';
import { createContinuousStdinReader } from '../src/cli/input-queue.js';
import { readBounded } from '../src/util/read-bounded.ts';

test('callback readers release consumed frames and decode split UTF-8 through EOF', async () => {
  const stream = new PassThrough();
  const received = [];
  const reader = createContinuousStdinReader({
    stream,
    retain: false,
    autoMerge: false,
    onMessage: ({ message }) => received.push(message),
  });
  try {
    const bytes = Buffer.from('🚀\nlast');
    stream.write(bytes.subarray(0, 2));
    stream.end(bytes.subarray(2));
    await new Promise((resolve) => stream.once('end', resolve));
    expect(received).toEqual(['🚀', 'last']);
    expect(reader.queue.size()).toBe(0);
  } finally {
    reader.stop();
  }
});

test('bounded body copies transient chunks and releases the reader', async () => {
  const buffer = new Uint8Array(1);
  let n = 0;
  const response = new Response(
    new ReadableStream(
      {
        pull(controller) {
          if (n === 3) {
            return controller.close();
          }
          buffer[0] = ++n;
          controller.enqueue(buffer);
        },
      },
      { highWaterMark: 0 }
    )
  );
  expect([
    ...(await readBounded(response, 3, () => new Error('large'))),
  ]).toEqual([1, 2, 3]);
  expect(response.body.locked).toBe(false);
});

test('discard an oversized split frame once and resume after the newline', async () => {
  const stream = new PassThrough();
  const errors = [],
    messages = [];
  const reader = createContinuousStdinReader({
    stream,
    maxLineLength: 4,
    autoMerge: false,
    onError: (e) => errors.push(e.message),
    onMessage: (m) => messages.push(m.message),
  });
  try {
    stream.write('abcd');
    stream.write('ef');
    stream.end('gh\nok');
    await new Promise((resolve) => stream.once('end', resolve));
    expect(errors).toEqual(['Input frame too large']);
    expect(messages).toEqual(['ok']);
  } finally {
    reader.stop();
  }
});
