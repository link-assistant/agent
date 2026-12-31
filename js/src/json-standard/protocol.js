import { profile, writeFrame } from './wire.ts';
import { piEvents } from './pi.js';
import { codexEvents } from './codex.js';

// Unified projections carry the original event once, including extension
// fields that have no counterpart in the selected upstream protocol.
export function createProtocolHandler(
  protocol,
  sessionID,
  sink = writeFrame,
  toolSource
) {
  const { base, unified } = profile(protocol);
  const streamed = new Set();
  let source,
    active = false,
    failed = false;
  function emit(frame) {
    if (
      base === 'pi' &&
      source?.type === 'session_idle' &&
      frame.type !== 'agent_end'
    ) {
      sink(frame);
      return;
    }
    if (source && unified && base !== 'opencode') {
      sink({ ...frame, agent: source });
    } else {
      sink(frame);
    }
    source = undefined;
  }
  const adapter =
    base === 'pi'
      ? piEvents(emit)
      : base === 'codex'
        ? codexEvents(emit, toolSource)
        : null;
  function output(event) {
    if (event.type === 'error') {
      if (failed) {
        return;
      }
      failed = true;
    }
    if (event.type === 'session_idle') {
      if (!active) {
        return;
      }
      active = false;
    }
    source = event;
    if (adapter) {
      adapter.output(event);
    } else if (
      !unified &&
      ['text_delta', 'reasoning_delta'].includes(event.type)
    ) {
      // OpenCode emits only the new suffix as a native text/reasoning part.
      const { part, timestamp } = event;
      streamed.add(part.id);
      emit({
        type: part.type,
        timestamp,
        sessionID,
        part: {
          ...part,
          text: event.delta,
          time: { ...part.time, end: timestamp },
        },
      });
    } else if (
      !unified &&
      ['text', 'reasoning'].includes(event.type) &&
      streamed.delete(event.part.id)
    ) {
      return;
    } else if (
      !unified &&
      event.type === 'tool_use' &&
      ['completed', 'error'].includes(event.part.state.status)
    ) {
      const { callID, id, ...part } = event.part;
      emit({ ...event, part: { ...part, id: callID ?? id, partID: id } });
    } else if (
      unified ||
      ['step_start', 'step_finish', 'text', 'reasoning', 'error'].includes(
        event.type
      )
    ) {
      emit(event);
    }
    // The headless permission channel must remain usable in every preset.
    if (source && (unified || event.type === 'permission_request')) {
      sink(event);
    }
    source = undefined;
  }
  return {
    streaming: true,
    output,
    begin(request) {
      if (active && base === 'pi') {
        adapter.steer(request);
        return;
      }
      streamed.clear();
      active = true;
      failed = false;
      adapter?.begin(sessionID, request);
    },
    finish(next) {
      // An explicit Pi follow-up starts another turn within this run.
      if (
        base === 'pi' &&
        !failed &&
        (next?.inputType === 'follow_up' ||
          next?.parsed?.streamingBehavior === 'followUp')
      ) {
        return;
      }
      if (active) {
        output({ type: 'session_idle', sessionID, timestamp: Date.now() });
      }
    },
    steer(request) {
      adapter?.steer?.(request);
    },
    reject(frame, error) {
      if (base !== 'pi' || !frame?.type) {
        return false;
      }
      emit({
        type: 'response',
        id: frame.id,
        command: frame.type,
        success: false,
        error: error.message,
      });
      return true;
    },
    acknowledge(frame, disposition) {
      if (base !== 'pi' || !frame?.type) {
        return;
      }
      if (frame.type === 'clear_queue') {
        emit({
          type: 'response',
          id: frame.id,
          command: frame.type,
          success: true,
          data: disposition,
        });
        return;
      }
      if (['prompt', 'steer', 'follow_up', 'abort'].includes(frame.type)) {
        emit({
          type: 'response',
          id: frame.id,
          command: frame.type,
          success: true,
          ...(frame.type === 'abort' ? {} : { data: { disposition } }),
        });
      }
    },
  };
}
