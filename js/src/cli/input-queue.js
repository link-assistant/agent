import { traceStream } from './stream-trace.ts';
import { StringDecoder } from 'node:string_decoder';
/**
 * Input queue for managing continuous stdin input.
 * Supports queuing of multiple messages and auto-merging of rapidly arriving lines.
 */
export class InputQueue {
  constructor(options = {}) {
    this.queue = [];
    this.parseFrame = options.parseFrame;
    this.retain = options.retain !== false;
    this.inputFormat = options.inputFormat || 'text';
    this.autoMerge = options.autoMerge !== false; // enabled by default
    this.mergeDelayMs = options.mergeDelayMs || 50; // delay to wait for more lines
    this.pendingLines = [];
    this.pendingLength = 0;
    this.mergeTimer = null;
    this.onMessage = options.onMessage || (() => {});
    this.onError = options.onError || (() => {});
    this.interactive = options.interactive !== false; // enabled by default
  }

  /**
   * Parse input and determine if it's JSON or plain text
   * @param {string} input - Raw input string
   * @returns {object} - Parsed message object
   */
  parseInput(input) {
    const trimmed = input.trim();
    if (!trimmed) {
      return null;
    }

    if (this.parseFrame) {
      return this.parseFrame(trimmed);
    }
    if (this.inputFormat === 'stream-json') {
      return parseStreamJsonInput(trimmed);
    }

    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (_e) {
      // Not JSON, treat as plain text message
      return { message: trimmed };
    }

    // If it has a message field, use it directly
    if (typeof parsed === 'object' && parsed !== null) {
      // Permission approval reply (issue #271) — normalize to a `kind` frame
      // so it is routed to Permission.respond, mirroring stream-json mode.
      if (parsed.type === 'permission_response') {
        const permissionID = parsed.permissionID ?? parsed.permission_id;
        const response = parsed.response;
        if (typeof permissionID !== 'string' || !permissionID) {
          throw new Error(
            'Invalid permission_response: expected string "permissionID"'
          );
        }
        if (
          response !== 'once' &&
          response !== 'always' &&
          response !== 'reject'
        ) {
          throw new Error(
            'Invalid permission_response: "response" must be "once", "always" or "reject"'
          );
        }
        return {
          kind: 'permission_response',
          permissionID,
          response,
          raw: trimmed,
          parsed,
        };
      }
      return parsed;
    }
    // Otherwise wrap it
    return { message: JSON.stringify(parsed) };
  }

  /**
   * Add a line to the queue, potentially merging with pending lines
   * @param {string} line - Input line
   */
  addLine(line) {
    if (this.parseFrame || this.inputFormat === 'stream-json') {
      this.queueLine(line);
      return;
    }

    if (!this.interactive && !line.trim().startsWith('{')) {
      // In non-interactive mode, only accept JSON
      return;
    }

    if (this.autoMerge) {
      // Add to pending lines and schedule merge
      if (
        this.pendingLines.length >= 4096 ||
        this.pendingLength + line.length > 16 * 1024 * 1024
      ) {
        this.flush();
      }
      this.pendingLines.push(line);
      this.pendingLength += line.length + 1;
      this.scheduleMerge();
    } else {
      // No merging, queue immediately
      this.queueLine(line);
    }
  }

  /**
   * Schedule a merge of pending lines after a short delay
   */
  scheduleMerge() {
    if (this.mergeTimer) {
      clearTimeout(this.mergeTimer);
    }
    this.mergeTimer = setTimeout(() => {
      this.flushPendingLines();
    }, this.mergeDelayMs);
  }

  /**
   * Flush pending lines into a single merged message
   */
  flushPendingLines() {
    if (this.pendingLines.length === 0) {
      return;
    }

    const mergedText = this.pendingLines.join('\n');
    this.pendingLines = [];
    this.pendingLength = 0;
    this.mergeTimer = null;

    this.queueLine(mergedText);
  }

  /**
   * Immediately flush any pending lines (for shutdown)
   */
  flush() {
    if (this.mergeTimer) {
      clearTimeout(this.mergeTimer);
      this.mergeTimer = null;
    }
    this.flushPendingLines();
  }

  /**
   * Get next message from the queue
   * @returns {object|null} - Next message or null if queue is empty
   */
  dequeue() {
    return this.queue.shift() || null;
  }

  /**
   * Check if queue has messages
   * @returns {boolean}
   */
  hasMessages() {
    return this.queue.length > 0;
  }

  /**
   * Notify listener of new message
   * @param {object} message - The message object
   */
  notifyMessage(message) {
    if (this.onMessage) {
      this.onMessage(message);
    }
  }

  /**
   * Notify listener of an input parse error
   * @param {Error} error - Parse error
   * @param {string} line - Raw input line
   */
  notifyError(error, line, frame) {
    if (this.onError) {
      this.onError(error, line, frame);
    }
  }

  /**
   * Parse and enqueue one complete input line
   * @param {string} line - Raw input line
   */
  queueLine(line) {
    let parsed;
    try {
      parsed = this.parseInput(line);
      if (parsed) {
        if (this.retain) {
          this.queue.push(parsed);
        }
        this.notifyMessage(parsed);
      }
    } catch (error) {
      this.notifyError(error, line, parsed?.parsed ?? error.frame);
    }
  }

  /**
   * Get queue size
   * @returns {number}
   */
  size() {
    return this.queue.length;
  }
}

function extractContentText(content) {
  if (typeof content === 'string') {
    return content;
  }

  if (Array.isArray(content)) {
    const parts = [];
    for (const part of content) {
      if (typeof part === 'string') {
        parts.push(part);
      } else if (part && typeof part === 'object') {
        if (typeof part.text === 'string') {
          parts.push(part.text);
        } else if (typeof part.content === 'string') {
          parts.push(part.content);
        }
      }
    }
    return parts.length > 0 ? parts.join('\n') : null;
  }

  if (content && typeof content === 'object') {
    if (typeof content.text === 'string') {
      return content.text;
    }
    if ('content' in content) {
      return extractContentText(content.content);
    }
  }

  return null;
}

function extractFrameText(frame) {
  if (typeof frame.message === 'string') {
    return frame.message;
  }

  if (frame.message && typeof frame.message === 'object') {
    const messageText = extractContentText(frame.message.content);
    if (messageText !== null) {
      return messageText;
    }
    if (typeof frame.message.text === 'string') {
      return frame.message.text;
    }
  }

  const contentText = extractContentText(frame.content);
  if (contentText !== null) {
    return contentText;
  }

  if (typeof frame.text === 'string') {
    return frame.text;
  }

  return null;
}

/**
 * Parse one Claude-compatible stream-json input frame.
 * @param {string} input - One JSONL frame
 * @returns {object} Normalized queue message
 */
export function parseStreamJsonInput(input) {
  let frame;
  try {
    frame = JSON.parse(input);
  } catch (error) {
    throw new Error(
      `Invalid stream-json input frame: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error }
    );
  }

  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) {
    throw new Error('Invalid stream-json input frame: expected JSON object');
  }

  const type = frame.type;

  if (type === 'interrupt') {
    return {
      kind: 'interrupt',
      raw: input,
      parsed: frame,
      format: 'stream-json',
      inputType: type,
    };
  }

  if (type === 'system') {
    const system = extractFrameText(frame);
    if (system === null) {
      throw new Error(
        'Invalid stream-json system frame: expected content text'
      );
    }
    return {
      kind: 'system',
      system,
      raw: input,
      parsed: frame,
      format: 'stream-json',
      inputType: type,
    };
  }

  // Permission approval reply (issue #271). Resolves a pending
  // `permission_request` emitted by the agent. `response` is one of
  // `once` | `always` | `reject`.
  if (type === 'permission_response') {
    const permissionID = frame.permissionID ?? frame.permission_id;
    const response = frame.response;
    if (typeof permissionID !== 'string' || !permissionID) {
      throw new Error(
        'Invalid permission_response frame: expected string "permissionID"'
      );
    }
    if (response !== 'once' && response !== 'always' && response !== 'reject') {
      throw new Error(
        'Invalid permission_response frame: "response" must be "once", "always" or "reject"'
      );
    }
    return {
      kind: 'permission_response',
      permissionID,
      response,
      raw: input,
      parsed: frame,
      format: 'stream-json',
      inputType: type,
    };
  }

  if (type === 'user' || type === 'user_prompt' || type === undefined) {
    const message = extractFrameText(frame);
    if (message === null) {
      throw new Error(
        'Invalid stream-json user frame: expected message content text'
      );
    }
    return {
      kind: 'message',
      message,
      raw: input,
      parsed: frame,
      format: 'stream-json',
      inputType: type || 'message',
    };
  }

  throw new Error(`Unsupported stream-json input frame type: ${String(type)}`);
}

/**
 * Create a continuous stdin reader that queues input lines
 * @param {object} options - Options for the reader
 * @returns {object} - Reader with queue and control methods
 */
export function createContinuousStdinReader(options = {}) {
  const inputQueue = new InputQueue(options);
  const stream = options.stream ?? process.stdin;
  const decoder = new StringDecoder('utf8');
  let isRunning = true;
  let lineBuffer = '';
  let discarding = false;
  const maxLine = options.maxLineLength ?? 16 * 1024 * 1024;

  let timer;
  const handleData = (chunk) => {
    traceStream('stdin.data', chunk.length);
    clearTimeout(timer);
    if (!isRunning) {
      return;
    }

    const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
    let offset = 0;
    while (offset < text.length && isRunning) {
      const newline = text.indexOf('\n', offset);
      const end = newline === -1 ? text.length : newline;
      if (!discarding) {
        if (lineBuffer.length + end - offset > maxLine) {
          discarding = true;
          lineBuffer = '';
          inputQueue.notifyError(new Error('Input frame too large'), '');
        } else {
          lineBuffer += text.slice(offset, end);
        }
      }
      if (newline === -1) {
        break;
      }
      if (lineBuffer.trim()) {
        inputQueue.addLine(lineBuffer);
      }
      lineBuffer = '';
      discarding = false;
      offset = end + 1;
    }
  };

  const handleEnd = () => {
    traceStream('stdin.end');
    clearTimeout(timer);
    if (!isRunning) {
      return;
    }
    if (!discarding) {
      lineBuffer += decoder.end();
    }
    if (lineBuffer.trim()) {
      inputQueue.addLine(lineBuffer);
    }
    lineBuffer = '';
    inputQueue.flush();
    isRunning = false;
    options.onEnd?.();
  };

  const handleError = (error) => {
    inputQueue.notifyError(error, '');
    handleEnd();
  };

  if (typeof options.timeout === 'number') {
    timer = setTimeout(handleEnd, options.timeout);
  }
  traceStream('stdin.listen');
  stream.on('data', handleData);
  stream.on('end', handleEnd);
  stream.on('error', handleError);

  return {
    queue: inputQueue,
    stop: () => {
      clearTimeout(timer);
      isRunning = false;
      inputQueue.flush();
      stream.removeListener('data', handleData);
      stream.removeListener('end', handleEnd);
      stream.removeListener('error', handleError);
    },
    isRunning: () => isRunning,
  };
}
