import { errorText } from '../util/error-text.ts';

function toolItem(part, source) {
  const { id, tool, state } = part;
  const { input = {}, metadata = {}, output, error } = state;
  const failed = state.status === 'error';
  const status = failed
    ? 'failed'
    : state.status === 'completed'
      ? 'completed'
      : 'in_progress';
  if (['bash', 'exec_command', 'write_stdin', 'shell_command'].includes(tool)) {
    return {
      id,
      type: 'command_execution',
      command: input.cmd ?? input.command ?? metadata.command ?? '',
      aggregated_output:
        metadata.output ?? output ?? (failed ? errorText(error) : ''),
      exit_code: metadata.exit ?? null,
      status,
    };
  }
  if (['write', 'edit', 'patch', 'apply_patch', 'multiedit'].includes(tool)) {
    const path = input.filePath ?? input.path;
    return {
      id,
      type: 'file_change',
      status,
      changes:
        metadata.changes ??
        (path
          ? [{ path, kind: metadata.exists === false ? 'add' : 'update' }]
          : []),
    };
  }
  if (tool === 'websearch' || tool === 'web_search') {
    return {
      id,
      type: 'web_search',
      call_id: part.callID,
      query: input.query,
      action: { type: 'search', query: input.query },
    };
  }
  if (tool === 'todowrite' || tool === 'update_plan') {
    return {
      id,
      type: 'todo_list',
      items: (input.todos ?? input.plan ?? []).map((t) => ({
        text: t.content ?? t.step,
        completed: t.status === 'completed',
      })),
    };
  }
  if (source || metadata.server || tool.startsWith('mcp__')) {
    const [, server, name] = tool.split('__');
    return {
      id,
      type: 'mcp_tool_call',
      server: source?.server ?? metadata.server ?? server,
      tool: source?.tool ?? name ?? tool,
      arguments: input,
      status,
      result:
        status === 'completed'
          ? {
              content: [
                { type: 'text', text: output },
                ...(state.attachments ?? []).flatMap(({ url, mime }) =>
                  mime.startsWith('image/') && url.startsWith('data:')
                    ? [
                        {
                          type: 'image',
                          data: url.split(',')[1],
                          mimeType: mime,
                        },
                      ]
                    : []
                ),
              ],
              _meta: metadata._meta,
              structured_content: metadata.structuredContent ?? null,
            }
          : null,
      error: failed ? { message: errorText(error) } : null,
    };
  }
  return { id, type: 'tool_call', tool };
}

export function codexEvents(emit, toolSource) {
  let thread, usage, failed;
  const started = new Set();
  function item(value, done) {
    const type = done
      ? 'item.completed'
      : started.has(value.id)
        ? 'item.updated'
        : 'item.started';
    if (done) {
      started.delete(value.id);
    } else {
      started.add(value.id);
    }
    emit({ type, item: value });
  }
  return {
    begin(sessionID) {
      if (thread !== sessionID) {
        thread = sessionID;
        emit({ type: 'thread.started', thread_id: thread });
      }
      started.clear();
      failed = false;
      usage = {
        input_tokens: 0,
        cached_input_tokens: 0,
        cache_write_input_tokens: 0,
        output_tokens: 0,
        reasoning_output_tokens: 0,
      };
      emit({ type: 'turn.started' });
    },
    output(event) {
      const { part, type } = event;
      if (type === 'step_finish') {
        const tokens = part.tokens ?? {};
        usage.input_tokens +=
          (tokens.input ?? 0) +
          (tokens.cache?.read ?? 0) +
          (tokens.cache?.write ?? 0);
        usage.cached_input_tokens += tokens.cache?.read ?? 0;
        usage.cache_write_input_tokens += tokens.cache?.write ?? 0;
        usage.output_tokens += (tokens.output ?? 0) + (tokens.reasoning ?? 0);
        usage.reasoning_output_tokens += tokens.reasoning ?? 0;
      } else if (
        ['text', 'text_delta', 'reasoning', 'reasoning_delta'].includes(type)
      ) {
        item(
          {
            id: part.id,
            type: part.type === 'reasoning' ? 'reasoning' : 'agent_message',
            text: part.text,
          },
          !type.endsWith('_delta')
        );
      } else if (type === 'tool_use' && part.state.status !== 'pending') {
        const detail = toolItem(part, toolSource?.(part.tool));
        const done = ['completed', 'error'].includes(part.state.status);
        if (detail.type !== 'file_change' || done) {
          item(detail, done);
        }
      } else if (type === 'warning') {
        item(
          {
            id: `warning_${event.timestamp}`,
            type: 'error',
            message: event.message ?? event.warning,
          },
          true
        );
      } else if (type === 'error' && !failed) {
        failed = true;
        const error = { message: event.message ?? errorText(event.error) };
        emit({ type: 'error', ...error });
        emit({ type: 'turn.failed', error });
      } else if (type === 'session_idle' && !failed) {
        emit({ type: 'turn.completed', usage });
      }
    },
  };
}
