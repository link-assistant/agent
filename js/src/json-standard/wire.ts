import { encodeLine } from 'lino-objects-codec';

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
let wire: { protocol: Protocol; lino: boolean; verbose: boolean } | undefined;
export function configureWire(
  protocol?: Protocol,
  lino = false,
  verbose = false
) {
  wire = protocol ? { protocol, lino, verbose } : undefined;
}

// The CLI interceptor wraps unstructured stderr as JSON. Encoded errors
// already have a complete envelope and must pass through unchanged.
const stderr = process.stderr.write.bind(process.stderr);
export function writeFrame(record: object, stream = process.stdout) {
  const json = JSON.stringify(record);
  const line =
    (wire?.lino ? encodeLine({ obj: JSON.parse(json) }) : json) + '\n';
  if (stream === process.stderr) stderr(line);
  else stream.write(line);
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
  if (!wire) process.stdout.write(msg);
  else if (wire.verbose && profile(wire.protocol).unified) {
    const entry = JSON.parse(msg);
    if (entry.type === 'config' && entry.config)
      delete entry.config.configContent;
    writeFrame({ type: 'log', entry });
  }
}
