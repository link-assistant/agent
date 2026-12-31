import { traceStream } from '../cli/stream-trace';
import { formatEventLine } from '../cli/event-format';

export const protocols = [
  'opencode',
  'codex',
  'pi',
  'unified',
  'unified-opencode',
  'unified-codex',
  'unified-pi',
] as const;
export type Protocol = (typeof protocols)[number];
export function profile(protocol: Protocol) {
  return {
    base:
      protocol === 'unified' ? 'opencode' : protocol.replace('unified-', ''),
    unified: protocol.startsWith('unified'),
  };
}

// One CLI invocation owns stdout. Library callers pass a sink to the adapter.
let wire: { protocol: Protocol; verbose: boolean } | undefined;
export function configureWire(protocol: Protocol, verbose = false) {
  wire = { protocol, verbose };
}

let drain: Promise<void> | undefined;
export function waitForOutput() {
  return drain;
}

export function writeFrame(record: object, stream = process.stdout) {
  const json = JSON.stringify(record) + '\n';
  traceStream('frame.write', json.length);
  // stderr is already encoded by the CLI interceptor.
  if (
    !stream.write(stream === process.stderr ? json : formatEventLine(json)) &&
    stream === process.stdout &&
    stream.writableNeedDrain &&
    !drain
  ) {
    traceStream('stdout.blocked');
    drain = new Promise<void>((resolve) => {
      stream.once('drain', () => {
        traceStream('stdout.drain');
        drain = undefined;
        resolve();
      });
    });
  }
}

// Keep diagnostics and startup records out of upstream-only event streams.
export function writeAuxiliary(
  record: { type: string; message?: unknown },
  error = false
) {
  if (!wire) return false;
  const { base, unified } = profile(wire.protocol);
  if (unified) writeFrame(record, error ? process.stderr : process.stdout);
  else if (error || record.type === 'error') {
    const message = String(record.message ?? 'Unknown error');
    writeFrame(
      base === 'pi'
        ? { type: 'response', command: 'error', success: false, error: message }
        : base === 'codex'
          ? { type: 'error', message }
          : record,
      process.stderr
    );
  }
  return true;
}

export function writeDiagnostic(msg: string) {
  if (!wire) process.stdout.write(formatEventLine(msg));
  else if (wire.verbose && profile(wire.protocol).unified) {
    const entry = JSON.parse(msg);
    if (entry.type === 'config' && entry.config)
      delete entry.config.configContent;
    writeFrame({ type: 'log', entry });
  }
}
