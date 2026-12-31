import { pathToFileURL, URL } from 'node:url';
import { decodeLine } from 'lino-objects-codec';
import { parseStreamJsonInput } from '../cli/input-queue.js';

function inputPart(part) {
  if (typeof part === 'string') {
    return { type: 'text', text: part };
  }
  switch (part.type) {
    case 'input_text':
    case 'text':
      return { ...part, type: 'text' };
    case 'localImage':
    case 'local_image':
    case 'local_audio':
      return {
        type: 'file',
        url: pathToFileURL(part.path).href,
        mime: Bun.file(part.path).type,
      };
    case 'image':
    case 'audio':
    case 'input_image': {
      const url =
        part.url ??
        part.image_url ??
        (part.data && part.mimeType
          ? `data:${part.mimeType};base64,${part.data}`
          : null);
      if (!url) {
        throw new Error('Expected media URL or data and mimeType');
      }
      return {
        type: 'file',
        url,
        mime:
          part.mimeType ??
          /^data:([^;]+)/.exec(url)?.[1] ??
          Bun.file(new URL(url).pathname).type,
      };
    }
    case 'skill':
      return {
        type: 'file',
        filename: part.name,
        mime: 'text/plain',
        url: pathToFileURL(part.path).href,
      };
    case 'mention':
      return { type: 'text', text: `${part.name} (${part.path})` };
    default:
      return part;
  }
}

export function parseProtocolInput(line, format = 'json', plain = true) {
  let frame;
  if (format === 'lino') {
    frame = decodeLine({ notation: line });
  } else if (plain && !/^[{["]/.test(line)) {
    frame = { message: line };
  } else {
    frame = JSON.parse(line);
  }
  if (typeof frame === 'string') {
    frame = { message: frame };
  }
  if (Array.isArray(frame)) {
    frame = { input: frame };
  }
  if (!frame || typeof frame !== 'object') {
    throw new Error('Expected a prompt frame');
  }
  try {
    return normalize(frame, line, format);
  } catch (error) {
    error.frame = frame;
    throw error;
  }
}

function normalize(frame, line, format) {
  const data = frame.method ? (frame.params ?? {}) : frame;
  const type = frame.method ?? frame.type;
  const envelope = { raw: line, parsed: frame, format, inputType: type };
  if (type === 'clear_queue') {
    return { ...envelope, kind: 'clear_queue' };
  }
  if (['interrupt', 'abort', 'turn/interrupt'].includes(type)) {
    return { ...envelope, kind: 'interrupt' };
  }
  if (type === 'system' || type === 'permission_response') {
    return { ...parseStreamJsonInput(JSON.stringify(frame)), ...envelope };
  }
  const isPart = [
    'text',
    'input_text',
    'local_image',
    'localImage',
    'image',
    'input_image',
    'audio',
    'local_audio',
    'skill',
    'mention',
    'file',
    'subtask',
    'agent',
  ].includes(type);
  if (
    type &&
    !isPart &&
    ![
      'prompt',
      'steer',
      'follow_up',
      'user',
      'user_prompt',
      'message',
      'turn/start',
      'turn/steer',
    ].includes(type)
  ) {
    throw new Error(`Unsupported input frame: ${type}`);
  }
  const content =
    data.parts ??
    data.input ??
    data.message?.content ??
    data.message ??
    data.content ??
    data.prompt ??
    (isPart ? data : data.text);
  const parts = (
    Array.isArray(content) ? content : content === undefined ? [] : [content]
  ).map(inputPart);
  for (const image of data.images ?? []) {
    parts.push(inputPart({ ...image, type: 'image' }));
  }
  if (
    !parts.length ||
    parts.some(
      (p) =>
        !p ||
        !['agent', 'subtask', 'file', 'text'].includes(p.type) ||
        (p.type === 'text' && typeof p.text !== 'string')
    )
  ) {
    throw new Error('Expected text or prompt parts');
  }
  const options = { ...data, ...data.agentOptions, parts };
  if (typeof options.model === 'string') {
    const [providerID, ...rest] = options.model.split('/');
    options.model = rest.length
      ? { providerID, modelID: rest.join('/') }
      : { modelID: providerID };
  }
  if (options.outputSchema !== undefined) {
    options.structuredOutput = { format: 'json', schema: options.outputSchema };
  }
  const reasoningEffort = options.reasoningEffort ?? options.effort;
  if (
    reasoningEffort ||
    options.maxOutputTokens !== undefined ||
    (data.completion && data.agentOptions?.completion)
  ) {
    options.completion = {
      ...data.completion,
      ...options.completion,
      ...(reasoningEffort && { reasoningEffort }),
      ...(options.maxOutputTokens !== undefined && {
        maxOutputTokens: options.maxOutputTokens,
      }),
    };
  }
  return {
    ...envelope,
    kind: 'message',
    message: parts
      .filter((p) => p.type === 'text')
      .map((p) => p.text)
      .join('\n'),
    options,
  };
}
