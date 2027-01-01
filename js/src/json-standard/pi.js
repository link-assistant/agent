import { errorText } from '../util/error-text.ts';

export function piUsage(tokens = {}, cost = 0) {
  const { input = 0, output = 0, reasoning = 0, cache = {} } = tokens;
  const { read = 0, write = 0 } = cache;
  return {
    input,
    output: output + reasoning,
    cacheRead: read,
    cacheWrite: write,
    totalTokens: input + output + reasoning + read + write,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
  };
}

export function piEvents(emit) {
  let messages, message, model, toolResults, indices;
  // The SDK runs tools before step_finish. Pi ends the assistant first.
  // Keep at most one progress snapshot per call while its arguments stream.
  const executing = new Map();
  let turnOpen = false;
  function start(timestamp) {
    if (message) {
      return;
    }
    if (!turnOpen) {
      emit({ type: 'turn_start' });
    }
    turnOpen = true;
    indices = new Map();
    toolResults = [];
    message = {
      role: 'assistant',
      content: [],
      api: 'openai-completions',
      provider: model.providerID,
      model: model.modelID,
      usage: piUsage(),
      stopReason: 'stop',
      timestamp,
    };
    emit({ type: 'message_start', message });
  }
  function update(event) {
    emit({
      type: 'message_update',
      message,
      assistantMessageEvent: { ...event, partial: message },
    });
  }
  function finish() {
    if (!message) {
      return;
    }
    emit({ type: 'message_end', message });
    for (const { call, progress, completed } of executing.values()) {
      emit({ type: 'tool_execution_start', ...call });
      if (progress) {
        emit({
          type: 'tool_execution_update',
          ...call,
          partialResult: progress,
        });
      }
      if (completed) {
        const { result, isError, timestamp } = completed;
        const { toolCallId, toolName } = call;
        emit({
          type: 'tool_execution_end',
          toolCallId,
          toolName,
          result,
          isError,
        });
        const toolResult = {
          role: 'toolResult',
          toolCallId,
          toolName,
          ...result,
          isError,
          timestamp,
        };
        toolResults.push(toolResult);
        emit({ type: 'message_start', message: toolResult });
        emit({ type: 'message_end', message: toolResult });
      }
    }
    messages.push(message, ...toolResults);
    emit({ type: 'turn_end', message, toolResults });
    turnOpen = false;
    message = undefined;
    indices.clear();
    executing.clear();
    toolResults = [];
  }
  return {
    begin(sessionID, request) {
      messages = [];
      turnOpen = false;
      emit({ type: 'agent_start' });
      this.steer(request);
    },
    steer(request) {
      finish();
      turnOpen = true;
      emit({ type: 'turn_start' });
      model = request.model;
      const content = request.parts.flatMap((p) => {
        if (p.type === 'text') {
          return [{ type: 'text', text: p.text }];
        }
        if (
          p.type === 'file' &&
          p.mime.startsWith('image/') &&
          p.url.startsWith('data:')
        ) {
          return [
            { type: 'image', data: p.url.split(',')[1], mimeType: p.mime },
          ];
        }
        return [];
      });
      const user = { role: 'user', content, timestamp: Date.now() };
      messages.push(user);
      emit({ type: 'message_start', message: user });
      emit({ type: 'message_end', message: user });
    },
    output(event) {
      const { type, part, timestamp } = event;
      if (type === 'session_idle') {
        finish();
        emit({ type: 'agent_end', messages });
        messages = [];
        return;
      }
      if (type === 'step_start') {
        finish();
        start(timestamp);
      }
      if (type === 'error') {
        start(timestamp);
        message.stopReason = event.interrupted ? 'aborted' : 'error';
        message.errorMessage = event.message ?? errorText(event.error);
      }
      if (type === 'step_finish') {
        start(timestamp);
        message.usage = piUsage(part.tokens, part.cost);
        if (part.reason === 'length') {
          message.stopReason = 'length';
        }
        // A structured answer may arrive after step_finish. Keep the
        // assistant open until the next step or session_idle.
      }
      if (
        ['text', 'reasoning', 'text_delta', 'reasoning_delta'].includes(type)
      ) {
        start(timestamp);
        const kind = part?.type === 'reasoning' ? 'thinking' : 'text';
        const id = part?.id ?? 'output';
        if (!indices.has(id)) {
          indices.set(id, message.content.length);
          message.content.push({ type: kind, [kind]: '' });
          update({ type: `${kind}_start`, contentIndex: indices.get(id) });
        }
        const contentIndex = indices.get(id);
        const content = part?.text ?? JSON.stringify(event.output);
        message.content[contentIndex][kind] = content;
        update(
          type.endsWith('_delta')
            ? { type: `${kind}_delta`, contentIndex, delta: event.delta }
            : { type: `${kind}_end`, contentIndex, content }
        );
      }
      if (type === 'tool_use' || type === 'tool_delta') {
        start(timestamp);
        const { state, tool: toolName } = part;
        const toolCallId = part.callID ?? part.id;
        const call = { toolCallId, toolName, args: state.input };
        const done = state.status === 'completed' || state.status === 'error';
        if (!indices.has(part.id)) {
          indices.set(part.id, message.content.length);
          message.content.push({
            type: 'toolCall',
            id: toolCallId,
            name: toolName,
            arguments: state.input,
          });
          message.stopReason = 'toolUse';
          update({
            type: 'toolcall_start',
            contentIndex: indices.get(part.id),
          });
        }
        const contentIndex = indices.get(part.id);
        if (type === 'tool_delta') {
          update({ type: 'toolcall_delta', contentIndex, delta: event.delta });
          return;
        }
        if (state.status === 'pending') {
          return;
        }
        if (!executing.has(part.id)) {
          executing.set(part.id, { call });
          const toolCall = message.content[contentIndex];
          toolCall.arguments = state.input;
          update({ type: 'toolcall_end', contentIndex, toolCall });
        }
        const isError = state.status === 'error';
        const content = [
          {
            type: 'text',
            text: isError
              ? errorText(state.error)
              : (state.output ?? state.metadata?.output ?? ''),
          },
        ];
        for (const { url, mime } of state.attachments ?? []) {
          if (mime.startsWith('image/') && url.startsWith('data:')) {
            content.push({
              type: 'image',
              data: url.split(',')[1],
              mimeType: mime,
            });
          }
        }
        const result = { content, details: state.metadata };
        const entry = executing.get(part.id);
        if (done) {
          entry.completed = { result, isError, timestamp };
        } else if (state.metadata) {
          entry.progress = result;
        }
      }
    },
  };
}
