import { writeAuxiliary } from '../json-standard/wire';
/**
 * CLI Output Module
 *
 * Centralized output handling for the Agent CLI.
 * Ensures consistent JSON formatting and proper stream routing:
 * - stdout: Normal output (status, events, data, logs, warnings)
 * - stderr: Errors only
 *
 * All output includes a `type` field for easy parsing.
 */

import { formatEventLine } from './event-format';
import { EOL } from 'os';
import { config } from '../config/config';

/**
 * Output types for JSON messages
 */
export type OutputType =
  | 'status'
  | 'error'
  | 'warning'
  | 'log'
  | 'step_start'
  | 'step_finish'
  | 'text'
  | 'reasoning'
  | 'tool_use'
  | 'result'
  | 'init'
  | 'message'
  | 'tool_result'
  | 'input'
  // Routing attestation emitted once per run, see cli/model-resolution.ts (#295)
  | 'model_resolved';

/**
 * Base interface for all output messages
 */
export interface OutputMessage {
  type: OutputType;
  [key: string]: unknown;
}

/**
 * Global compact JSON setting (can be set once at startup)
 * Initialized lazily from config.compactJson which checks LINK_ASSISTANT_AGENT_COMPACT_JSON env var
 */
let globalCompactJson: boolean | null = null;

/**
 * Set the global compact JSON setting
 */
export function setCompactJson(compact: boolean): void {
  globalCompactJson = compact;
  // Also update the config so other modules stay in sync
  config.compactJson = compact;
}

/**
 * Get the current compact JSON setting
 */
export function isCompactJson(): boolean {
  if (globalCompactJson !== null) return globalCompactJson;
  return config.compactJson;
}

/**
 * Safe JSON replacer that handles cyclic references and non-serializable values.
 * Returns a replacer function that tracks seen objects to detect cycles.
 *
 * @see https://github.com/link-assistant/agent/issues/200
 */
function createSafeReplacer(): (key: string, value: unknown) => unknown {
  const seen = new WeakSet();
  return (_key: string, value: unknown) => {
    if (typeof value === 'object' && value !== null) {
      if (seen.has(value)) {
        return '[Circular]';
      }
      seen.add(value);
    }
    // Convert Error objects to plain objects
    if (value instanceof Error) {
      return {
        name: value.name,
        message: value.message,
        stack: value.stack,
        ...(value.cause ? { cause: value.cause } : {}),
      };
    }
    // Handle BigInt (not JSON-serializable by default)
    if (typeof value === 'bigint') {
      return value.toString();
    }
    return value;
  };
}

/**
 * Format a message as JSON string.
 * Handles cyclic references and non-serializable values safely.
 *
 * @param message - The message object to format
 * @param compact - Override the global compact setting
 * @see https://github.com/link-assistant/agent/issues/200
 */
export function formatJson(message: OutputMessage, compact?: boolean): string {
  const useCompact = compact ?? isCompactJson();
  try {
    return useCompact
      ? JSON.stringify(message, createSafeReplacer())
      : JSON.stringify(message, createSafeReplacer(), 2);
  } catch (_e) {
    // Last resort fallback - should never happen with safe replacer
    const fallback: OutputMessage = {
      type: message.type ?? 'error',
      message: 'Failed to serialize output',
      serializationError: _e instanceof Error ? _e.message : String(_e),
    };
    return useCompact
      ? JSON.stringify(fallback)
      : JSON.stringify(fallback, null, 2);
  }
}

/**
 * Write a message to stdout (for normal output)
 * @param message - The message object to output
 * @param compact - Override the global compact setting
 */
export function writeStdout(message: OutputMessage, compact?: boolean): void {
  if (writeAuxiliary(message)) return;
  const json = formatJson(message, compact);
  process.stdout.write(formatEventLine(json + EOL));
}

/**
 * Write a message to stderr (for errors only)
 * @param message - The message object to output
 * @param compact - Override the global compact setting
 */
export function writeStderr(message: OutputMessage, compact?: boolean): void {
  if (writeAuxiliary(message, true)) return;
  const json = formatJson(message, compact);
  process.stderr.write(json + EOL);
}

/**
 * Output a message to stdout (for normal output)
 * - stdout: All output except errors (status, events, data, logs, warnings)
 *
 * @param message - The message object to output
 * @param compact - Override the global compact setting
 */
export function output(message: OutputMessage, compact?: boolean): void {
  writeStdout(message, compact);
}

/**
 * Output a status message to stdout
 */
export function outputStatus(
  status: Omit<OutputMessage, 'type'> & {
    type?: 'status' | 'error' | 'warning';
  },
  compact?: boolean
): void {
  const message: OutputMessage = {
    type: status.type || 'status',
    ...status,
  };
  output(message, compact);
}

/**
 * Output an error message to stderr
 */
export function outputError(
  error: {
    errorType?: string;
    message: string;
    hint?: string;
    stack?: string;
    [key: string]: unknown;
  },
  compact?: boolean
): void {
  const message: OutputMessage = {
    type: 'error',
    ...error,
  };
  writeStderr(message, compact);
}

/**
 * Output a warning message to stdout
 */
export function outputWarning(
  warning: {
    message: string;
    hint?: string;
    [key: string]: unknown;
  },
  compact?: boolean
): void {
  const message: OutputMessage = {
    type: 'warning',
    ...warning,
  };
  writeStdout(message, compact);
}

/**
 * Output a log message to stdout
 * This uses the flattened format: { "type": "log", "level": "...", ... }
 */
export function outputLog(
  log: {
    level: 'debug' | 'info' | 'warn' | 'error';
    message?: string;
    timestamp?: string;
    [key: string]: unknown;
  },
  compact?: boolean
): void {
  const message: OutputMessage = {
    type: 'log',
    ...log,
  };
  writeStdout(message, compact);
}

/**
 * Output user input confirmation to stdout
 */
export function outputInput(
  input: {
    raw: string;
    parsed?: unknown;
    format?: 'json' | 'text' | 'stream-json';
    [key: string]: unknown;
  },
  compact?: boolean
): void {
  const message: OutputMessage = {
    type: 'input',
    timestamp: new Date().toISOString(),
    ...input,
  };
  writeStdout(message, compact);
}

/**
 * Output a help/informational message to stdout
 * Used for CLI help text display (not an error condition)
 */
export function outputHelp(
  help: {
    message: string;
    hint?: string;
    [key: string]: unknown;
  },
  compact?: boolean
): void {
  const message: OutputMessage = {
    type: 'status',
    ...help,
  };
  writeStdout(message, compact);
}

// Re-export for backward compatibility
export { output as write };
