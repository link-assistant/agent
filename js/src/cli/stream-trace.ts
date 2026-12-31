import { writeSync } from 'node:fs';
import { formatEventLine } from './event-format';

// Trace only the transport lifecycle, never prompts, tool arguments or results.
// Write directly so a stuck stdout queue cannot hide the last completed stage.
const enabled = process.env.LINK_ASSISTANT_AGENT_TRACE_STREAM === '1';
export function traceStream(stage: string, size?: number) {
  if (!enabled) return;
  const entry = {
    type: 'log',
    service: 'stream',
    stage,
    size,
    timestamp: Date.now(),
  };
  writeSync(2, formatEventLine(JSON.stringify(entry) + '\n'));
}
