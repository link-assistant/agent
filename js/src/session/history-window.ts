import { Token } from '../util/token';
import type { HistoryFile } from './history-file';
import type { MessageV2 } from './message-v2';

export type HistoryOptions = HistoryFile & {
  mode: 'continuous' | 'reset';
  contextPercent: number;
  minMessages: number;
  maxMessages?: number;
};

export function historyOptions(
  argv: Record<string, any>
): HistoryOptions | undefined {
  if (!argv['conversation-history-as-a-file-link']) return;
  const contextPercent = argv['conversation-history-context-percent'];
  const minMessages = argv['conversation-history-min-messages'];
  const maxMessages = argv['conversation-history-max-messages'];
  if (!(contextPercent > 0 && contextPercent <= 100))
    throw new Error(
      '--conversation-history-context-percent must be greater than 0 and at most 100'
    );
  if (!Number.isSafeInteger(minMessages) || minMessages < 1)
    throw new Error(
      '--conversation-history-min-messages must be a positive integer'
    );
  if (
    maxMessages !== undefined &&
    (!Number.isSafeInteger(maxMessages) || maxMessages < minMessages)
  )
    throw new Error(
      '--conversation-history-max-messages must be an integer at least as large as the minimum'
    );
  return {
    mode: argv['conversation-history-mode'],
    format: argv['conversation-history-format'],
    standard: argv['conversation-history-standard'],
    contextPercent,
    minMessages,
    maxMessages,
  };
}

// One stored assistant message owns both the calls and their results. Cut
// before SDK conversion so a result never outlives the call it answers.
function estimateMessage(message: MessageV2.WithParts) {
  let tokens = 4;
  for (const part of message.parts) {
    if (part.type === 'text' || part.type === 'reasoning')
      tokens += Token.estimate(part.text);
    if (part.type === 'file' || part.type === 'tool')
      tokens += Token.estimate(JSON.stringify(part));
  }
  return tokens;
}

export function historyWindow(
  messages: MessageV2.WithParts[],
  options: HistoryOptions,
  context: number | null | undefined,
  fixedTokens: number
) {
  const budget =
    context && context > 0
      ? Math.floor((context * options.contextPercent) / 100) - fixedTokens
      : Infinity;
  const max = options.maxMessages ?? Infinity;
  let start = messages.length;
  let tokens = 0;
  if (options.mode === 'continuous') {
    while (start > 0 && messages.length - start < max) {
      const next = estimateMessage(messages[start - 1]);
      if (
        tokens + next > budget &&
        messages.length - start >= options.minMessages
      )
        break;
      start--;
      tokens += next;
    }
  } else {
    // Replay the same boundaries after resume/fork without storing a cursor.
    // Reset the history to the link, then append the input that needs a reply.
    start = 0;
    for (let i = 0; i < messages.length; i++) {
      const next = estimateMessage(messages[i]);
      if (tokens + next >= budget || i - start >= max) {
        // A completed reply can itself fill the window. The next user
        // starts fresh, without a dangling assistant from the old turn.
        const completed =
          messages[i].info.role === 'assistant' &&
          messages[i + 1]?.info.role === 'user';
        start = completed ? i + 1 : i;
        tokens = completed ? 0 : next;
      } else tokens += next;
    }
  }
  return {
    messages: messages.slice(start),
    estimatedInputTokens: fixedTokens + tokens,
  };
}
